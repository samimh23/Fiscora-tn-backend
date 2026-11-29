import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { JwtUser } from '../common/auth.types';
import { CurrentUser } from '../common/current-user.decorator';
import { PermissionGuard } from '../common/permission.guard';
import { PlatformAdminGuard } from '../common/platform-admin.guard';
import { RequirePermission } from '../common/permission.decorator';
import { PermissionNames } from '../database/permissions';
import {
  CreateSaasInvoiceDto,
  CreateSaasPlanDto,
  CreateStripeCheckoutDto,
  RecordSaasPaymentDto,
  UpdateOrganizationSubscriptionDto,
  UpdateSaasPlanDto,
} from './dto';
import { SaasSubscriptionsService } from './saas-subscriptions.service';
import { StripeCheckoutService } from './stripe-checkout.service';

@ApiTags('Abonnements Fiscora - administration')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), PlatformAdminGuard)
@Controller('api/platform-admin')
export class PlatformSaasSubscriptionsController {
  constructor(private readonly service: SaasSubscriptionsService) {}

  @Get('subscription-plans')
  plans() {
    return this.service.plans();
  }

  @Post('subscription-plans')
  createPlan(@CurrentUser() user: JwtUser, @Body() dto: CreateSaasPlanDto) {
    return this.service.createPlan(user, dto);
  }

  @Patch('subscription-plans/:planId')
  updatePlan(
    @CurrentUser() user: JwtUser,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Body() dto: UpdateSaasPlanDto,
  ) {
    return this.service.updatePlan(user, planId, dto);
  }

  @Get('subscriptions')
  subscriptions() {
    return this.service.subscriptions();
  }

  @Patch('subscriptions/:organizationId')
  updateSubscription(
    @CurrentUser() user: JwtUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() dto: UpdateOrganizationSubscriptionDto,
  ) {
    return this.service.updateSubscription(user, organizationId, dto);
  }

  @Get('subscription-invoices')
  invoices() {
    return this.service.invoices();
  }

  @Post('subscriptions/:organizationId/invoices')
  createInvoice(
    @CurrentUser() user: JwtUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() dto: CreateSaasInvoiceDto,
  ) {
    return this.service.createInvoice(user, organizationId, dto);
  }

  @Post('subscription-invoices/:invoiceId/payments')
  recordPayment(
    @CurrentUser() user: JwtUser,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() dto: RecordSaasPaymentDto,
  ) {
    return this.service.recordPayment(user, invoiceId, dto);
  }
}

@ApiTags('Mon abonnement Fiscora')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), PermissionGuard)
@Controller('api/organizations/:organizationId/subscription')
export class OrganizationSubscriptionController {
  constructor(
    private readonly service: SaasSubscriptionsService,
    private readonly checkouts: StripeCheckoutService,
  ) {}

  @Get()
  @RequirePermission(PermissionNames.OrganizationManage)
  subscription(@Param('organizationId', ParseUUIDPipe) organizationId: string) {
    return this.service.organizationSubscription(organizationId);
  }

  @Get('usage')
  @RequirePermission(PermissionNames.OrganizationManage)
  usage(@Param('organizationId', ParseUUIDPipe) organizationId: string) {
    return this.service.organizationUsage(organizationId);
  }

  @Get('invoices')
  @RequirePermission(PermissionNames.OrganizationManage)
  invoices(@Param('organizationId', ParseUUIDPipe) organizationId: string) {
    return this.service.invoices(organizationId);
  }

  @Get('plans')
  @RequirePermission(PermissionNames.OrganizationManage)
  plans() {
    return this.service.plans(true);
  }

  @Post('checkout')
  @RequirePermission(PermissionNames.OrganizationManage)
  checkout(
    @CurrentUser() user: JwtUser,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() dto: CreateStripeCheckoutDto,
  ) {
    return this.checkouts.createCheckout(user, organizationId, dto);
  }

  @Post('checkout/:sessionId/confirm')
  @RequirePermission(PermissionNames.OrganizationManage)
  confirmCheckout(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('sessionId') sessionId: string,
  ) {
    if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(sessionId))
      throw new BadRequestException('Session de paiement invalide.');
    return this.checkouts.confirm(organizationId, sessionId);
  }
}

/** Stripe calls this endpoint; the signature replaces user authentication. */
@ApiTags('Paiement en ligne')
@Controller('api/stripe')
export class StripeWebhookController {
  constructor(private readonly checkouts: StripeCheckoutService) {}

  @Post('webhook')
  @HttpCode(200)
  webhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    return this.checkouts.handleWebhook(request.rawBody, signature);
  }
}
