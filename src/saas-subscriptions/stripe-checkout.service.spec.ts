import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import type { DataSource } from 'typeorm';
import type { JwtUser } from '../common/auth.types';
import { SaasBillingCycle } from '../database/entities';
import { StripeCheckoutService } from './stripe-checkout.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const WEBHOOK_SECRET = 'whsec_unit_test_secret';

function paidSession(overrides: Partial<Stripe.Checkout.Session> = {}) {
  return {
    id: 'cs_test_a1b2c3d4e5f6',
    payment_status: 'paid',
    amount_total: 4470,
    currency: 'eur',
    metadata: {
      organizationId: ORG,
      planCode: 'PRO',
      billingCycle: 'MENSUEL',
      amountTnd: '149.000',
      actorUserId: '22222222-2222-4222-8222-222222222222',
    },
    ...overrides,
  } as Stripe.Checkout.Session;
}

function setup(
  options: { alreadyApplied?: boolean; env?: Record<string, string> } = {},
) {
  const sql: string[] = [];
  const query = jest.fn((text: string) => {
    sql.push(text);
    if (text.includes('"current_period_start_utc" AS "start"'))
      return Promise.resolve([{ start: '2026-11-29', end: '2026-12-29' }]);
    if (
      text.includes('FROM "accounting"."saas_plans"') &&
      text.includes('"is_public"')
    )
      return Promise.resolve([
        {
          code: 'PRO',
          name: 'Professionnel',
          monthly_price_tnd: '149.000',
          annual_price_tnd: '1490.000',
        },
      ]);
    if (text.includes('FROM "accounting"."organization_subscriptions"'))
      return Promise.resolve([{ id: 'sub-1' }]);
    if (text.includes('WHERE "payment_reference"'))
      return Promise.resolve(options.alreadyApplied ? [{ id: 'inv-0' }] : []);
    if (text.includes('FROM "accounting"."saas_plans"'))
      return Promise.resolve([{ id: 'plan-pro' }]);
    // TypeORM returns [rows, affected] for an UPDATE on PostgreSQL.
    if (text.includes('UPDATE "accounting"."organization_subscriptions"'))
      return Promise.resolve([[], 1]);
    if (text.includes('INSERT INTO "accounting"."saas_subscription_invoices"'))
      return Promise.resolve([{ id: 'inv-1' }]);
    return Promise.resolve([]);
  });
  const manager = { query };
  const dataSource = {
    query,
    transaction: (work: (m: typeof manager) => unknown) => work(manager),
  } as unknown as DataSource;
  const config = new ConfigService({
    STRIPE_SECRET_KEY: 'sk_test_unit',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_CURRENCY: 'EUR',
    STRIPE_RATE_PER_TND: '0.3',
    APP_PUBLIC_URL: 'https://app.fiscora.me/',
    ...options.env,
  });
  const service = new StripeCheckoutService(config, dataSource);
  const create = jest.fn().mockResolvedValue({
    id: 'cs_test_new',
    url: 'https://checkout.stripe.com/c/pay/cs_test_new',
  });
  const retrieve = jest.fn().mockResolvedValue(paidSession());
  const real = (service as unknown as { stripe: Stripe }).stripe;
  // Keep the real webhook verifier; replace only the network calls.
  if (real)
    Object.defineProperty(real, 'checkout', {
      value: { sessions: { create, retrieve } },
    });
  return { service, query, sql, create, retrieve, real };
}

describe('StripeCheckoutService', () => {
  const actor = { userId: '22222222-2222-4222-8222-222222222222' } as JwtUser;

  it('creates a hosted payment page with the TND price converted at the configured rate', async () => {
    const { service, create } = setup();

    const result = await service.createCheckout(actor, ORG, {
      planCode: 'pro',
      billingCycle: SaasBillingCycle.Monthly,
    });

    expect(result).toEqual({
      sessionId: 'cs_test_new',
      url: 'https://checkout.stripe.com/c/pay/cs_test_new',
    });
    const [params] = create.mock.calls[0] as [
      Stripe.Checkout.SessionCreateParams,
    ];
    expect(params.mode).toBe('payment');
    // 149.000 TND x 0.3 = 44.70 EUR, expressed in cents.
    expect(params.line_items?.[0].price_data).toMatchObject({
      currency: 'eur',
      unit_amount: 4470,
      product_data: { description: '149.000 TND' },
    });
    expect(params.metadata).toMatchObject({
      organizationId: ORG,
      planCode: 'PRO',
      billingCycle: 'MENSUEL',
      amountTnd: '149.000',
    });
    expect(params.success_url).toBe(
      'https://app.fiscora.me/abonnement?paiement=succes&session_id={CHECKOUT_SESSION_ID}',
    );
  });

  it('activates the plan and records one paid invoice for a paid session', async () => {
    const { service, sql, query } = setup();

    await expect(service.applyPaidSession(paidSession())).resolves.toBe(
      'ACTIVATED',
    );

    expect(
      sql.some((text) =>
        text.includes('UPDATE "accounting"."organization_subscriptions"'),
      ),
    ).toBe(true);
    const invoiceCall = query.mock.calls.find(([text]) =>
      text.includes('INSERT INTO "accounting"."saas_subscription_invoices"'),
    ) as unknown as [string, unknown[]];
    expect(invoiceCall[1]).toEqual(
      expect.arrayContaining(['149.000', 'PAYEE', 'cs_test_a1b2c3d4e5f6']),
    );
    // The invoice carries the new subscription period, never an empty one.
    expect(invoiceCall[1].slice(3, 5)).toEqual(['2026-11-29', '2026-12-29']);
    expect(sql.some((text) => text.includes('"audit_logs"'))).toBe(true);
  });

  it('applies a session only once and ignores unpaid sessions', async () => {
    const applied = setup({ alreadyApplied: true });
    await expect(applied.service.applyPaidSession(paidSession())).resolves.toBe(
      'ALREADY_APPLIED',
    );
    expect(
      applied.sql.some((text) =>
        text.includes('INSERT INTO "accounting"."saas_subscription_invoices"'),
      ),
    ).toBe(false);

    const unpaid = setup();
    await expect(
      unpaid.service.applyPaidSession(
        paidSession({ payment_status: 'unpaid' }),
      ),
    ).resolves.toBe('PENDING');
    expect(unpaid.query).not.toHaveBeenCalled();
  });

  it('refuses to confirm a session that belongs to another firm', async () => {
    const { service } = setup();
    await expect(
      service.confirm(
        '33333333-3333-4333-8333-333333333333',
        'cs_test_a1b2c3d4e5f6',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('accepts a correctly signed webhook and rejects a forged one', async () => {
    const { service, real } = setup();
    const payload = JSON.stringify({
      id: 'evt_test_1',
      object: 'event',
      type: 'checkout.session.completed',
      data: { object: paidSession() },
    });
    const header = real.webhooks.generateTestHeaderString({
      payload,
      secret: WEBHOOK_SECRET,
    });

    await expect(
      service.handleWebhook(Buffer.from(payload), header),
    ).resolves.toEqual({ received: true, status: 'ACTIVATED' });

    const forged = real.webhooks.generateTestHeaderString({
      payload,
      secret: 'whsec_attacker',
    });
    await expect(
      service.handleWebhook(Buffer.from(payload), forged),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reports that online payment is unavailable without a secret key', async () => {
    const { service } = setup({ env: { STRIPE_SECRET_KEY: '' } });
    await expect(
      service.createCheckout(actor, ORG, {
        planCode: 'PRO',
        billingCycle: SaasBillingCycle.Monthly,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
