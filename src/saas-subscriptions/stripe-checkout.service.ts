import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import Stripe from 'stripe';
import { DataSource } from 'typeorm';
import type { JwtUser } from '../common/auth.types';
import {
  SaasBillingCycle,
  SaasInvoiceStatus,
  SaasSubscriptionStatus,
} from '../database/entities';
import type { CreateStripeCheckoutDto } from './dto';

type Row = Record<string, unknown>;

export type CheckoutOutcome =
  'ACTIVATED' | 'ALREADY_APPLIED' | 'PENDING' | 'IGNORED';

/**
 * Online subscription payment through Stripe Checkout.
 *
 * Fiscora prices plans in TND, which Stripe cannot settle, so the hosted
 * payment page charges the converted amount in STRIPE_CURRENCY at the
 * configured STRIPE_RATE_PER_TND. The plan is activated only after Stripe
 * reports the session as paid, through the signed webhook or a server-side
 * confirmation, and each session is applied at most once.
 */
@Injectable()
export class StripeCheckoutService {
  private readonly stripe: Stripe | null;

  constructor(
    private readonly config: ConfigService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {
    const key = this.config.get<string>('STRIPE_SECRET_KEY');
    this.stripe = key ? new Stripe(key) : null;
  }

  async createCheckout(
    actor: JwtUser,
    organizationId: string,
    dto: CreateStripeCheckoutDto,
  ) {
    const stripe = this.client();
    const planCode = dto.planCode.trim().toUpperCase();
    const [plan] = await this.dataSource.query<Row[]>(
      `
        SELECT "code", "name", "monthly_price_tnd", "annual_price_tnd"
        FROM "accounting"."saas_plans"
        WHERE "code" = $1 AND "is_active" = true AND "is_public" = true
      `,
      [planCode],
    );
    if (!plan) throw new NotFoundException('Offre active introuvable.');
    const annual = dto.billingCycle === SaasBillingCycle.Annual;
    const amountTnd = Number(
      annual ? plan.annual_price_tnd : plan.monthly_price_tnd,
    );
    if (!(amountTnd > 0))
      throw new BadRequestException('Cette offre n’a pas de prix payable.');
    const currency = this.currency();
    const unitAmount = Math.round(amountTnd * this.rate() * 100);
    const appUrl = (
      this.config.get<string>('APP_PUBLIC_URL') ?? 'http://127.0.0.1:5173'
    ).replace(/\/+$/, '');

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      client_reference_id: organizationId,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency,
            unit_amount: unitAmount,
            product_data: {
              name: `Fiscora ${String(plan.name)} — ${annual ? 'annual' : 'monthly'} plan`,
              description: `${amountTnd.toFixed(3)} TND`,
            },
          },
        },
      ],
      metadata: {
        organizationId,
        planCode,
        billingCycle: dto.billingCycle,
        amountTnd: amountTnd.toFixed(3),
        actorUserId: actor.userId,
      },
      success_url: `${appUrl}/abonnement?paiement=succes&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/abonnement?paiement=annule`,
    });
    if (!session.url)
      throw new ServiceUnavailableException(
        'Stripe n’a pas renvoyé de page de paiement.',
      );
    return { sessionId: session.id, url: session.url };
  }

  /** Called when the user comes back from Stripe; checks the session with Stripe itself. */
  async confirm(organizationId: string, sessionId: string) {
    const session = await this.client().checkout.sessions.retrieve(sessionId);
    if (session.metadata?.organizationId !== organizationId)
      throw new NotFoundException('Paiement introuvable pour ce cabinet.');
    return { status: await this.applyPaidSession(session) };
  }

  async handleWebhook(rawBody: Buffer | undefined, signature?: string) {
    const secret = this.config.get<string>('STRIPE_WEBHOOK_SECRET');
    if (!secret || secret.startsWith('whsec_REPLACE'))
      throw new ServiceUnavailableException('Webhook Stripe non configuré.');
    if (!rawBody || !signature)
      throw new BadRequestException('Signature Stripe manquante.');
    let event: Stripe.Event;
    try {
      event = this.client().webhooks.constructEvent(rawBody, signature, secret);
    } catch {
      throw new BadRequestException('Signature Stripe invalide.');
    }
    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      return {
        received: true,
        status: await this.applyPaidSession(event.data.object),
      };
    }
    return { received: true, status: 'IGNORED' as CheckoutOutcome };
  }

  async applyPaidSession(
    session: Pick<
      Stripe.Checkout.Session,
      'id' | 'payment_status' | 'metadata' | 'amount_total' | 'currency'
    >,
  ): Promise<CheckoutOutcome> {
    if (session.payment_status !== 'paid') return 'PENDING';
    const metadata = session.metadata ?? {};
    const { organizationId, planCode, billingCycle, amountTnd, actorUserId } =
      metadata;
    if (!organizationId || !planCode || !billingCycle || !amountTnd)
      return 'IGNORED';
    const annual = billingCycle === String(SaasBillingCycle.Annual);

    return this.dataSource.transaction(async (manager) => {
      const [subscription] = await manager.query<Row[]>(
        `
          SELECT "id" FROM "accounting"."organization_subscriptions"
          WHERE "organization_id" = $1::uuid FOR UPDATE
        `,
        [organizationId],
      );
      if (!subscription) throw new NotFoundException('Abonnement introuvable.');
      const [existing] = await manager.query<Row[]>(
        `
          SELECT "id" FROM "accounting"."saas_subscription_invoices"
          WHERE "payment_reference" = $1
        `,
        [session.id],
      );
      if (existing) return 'ALREADY_APPLIED';
      const [plan] = await manager.query<Row[]>(
        `SELECT "id" FROM "accounting"."saas_plans" WHERE "code" = $1`,
        [planCode],
      );
      if (!plan) throw new NotFoundException('Offre introuvable.');

      await manager.query(
        `
          UPDATE "accounting"."organization_subscriptions"
          SET "plan_id" = $2::uuid, "status" = $3, "billing_cycle" = $4,
              "trial_ends_at_utc" = NULL, "grace_ends_at_utc" = NULL,
              "current_period_start_utc" = now(),
              "current_period_end_utc" = now() + $5::interval,
              "cancel_at_period_end" = false, "updated_at_utc" = now()
          WHERE "id" = $1::uuid
        `,
        [
          subscription.id,
          plan.id,
          SaasSubscriptionStatus.Active,
          annual ? SaasBillingCycle.Annual : SaasBillingCycle.Monthly,
          annual ? '1 year' : '1 month',
        ],
      );
      // Read the new period back: an UPDATE through TypeORM returns [rows, count], not rows.
      const [period] = await manager.query<Row[]>(
        `
          SELECT "current_period_start_utc" AS "start",
                 "current_period_end_utc" AS "end"
          FROM "accounting"."organization_subscriptions"
          WHERE "id" = $1::uuid
        `,
        [subscription.id],
      );
      const number = `FSC-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-9)}`;
      const [invoice] = await manager.query<Row[]>(
        `
          INSERT INTO "accounting"."saas_subscription_invoices"
            ("number", "organization_id", "subscription_id", "period_start_utc",
             "period_end_utc", "amount_tnd", "due_at_utc", "status",
             "paid_at_utc", "payment_reference")
          VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, now(), $7, now(), $8)
          RETURNING "id"
        `,
        [
          number,
          organizationId,
          subscription.id,
          period.start,
          period.end,
          amountTnd,
          SaasInvoiceStatus.Paid,
          session.id,
        ],
      );
      await manager.query(
        `
          INSERT INTO "accounting"."audit_logs"
            ("organization_id", "actor_user_id", "action", "entity_type", "entity_id", "details_json")
          VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb)
        `,
        [
          organizationId,
          actorUserId || null,
          'subscription.online_payment.paid',
          'SaasSubscriptionInvoice',
          String(invoice.id),
          JSON.stringify({
            provider: 'stripe',
            sessionId: session.id,
            planCode,
            billingCycle,
            amountTnd,
            amountCharged: session.amount_total,
            currency: session.currency,
          }),
        ],
      );
      return 'ACTIVATED';
    });
  }

  private client() {
    if (!this.stripe)
      throw new ServiceUnavailableException(
        'Le paiement en ligne n’est pas configuré.',
      );
    return this.stripe;
  }

  private currency() {
    return (this.config.get<string>('STRIPE_CURRENCY') || 'eur').toLowerCase();
  }

  private rate() {
    const rate = Number(
      this.config.get<string>('STRIPE_RATE_PER_TND') ?? '0.3',
    );
    if (!(rate > 0))
      throw new ServiceUnavailableException('Taux de conversion invalide.');
    return rate;
  }
}
