import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { JwtUser } from '../common/auth.types';
import { CurrentUser } from '../common/current-user.decorator';
import { RequirePermission } from '../common/permission.decorator';
import { PermissionGuard } from '../common/permission.guard';
import { PermissionNames } from '../database/permissions';
import { BusinessInvoicesService } from './business-invoices.service';
import { SaveBusinessInvoiceDto, SignTeifDto } from './dto';

@ApiTags('Factures d’achat et de vente')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), PermissionGuard)
@Controller(
  'api/organizations/:organizationId/dossiers/:dossierId/business-invoices',
)
export class BusinessInvoicesController {
  constructor(private readonly service: BusinessInvoicesService) {}

  @Get()
  @RequirePermission(PermissionNames.BusinessInvoicesView)
  list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.list(organizationId, dossierId, user.userId);
  }

  @Get(':invoiceId')
  @RequirePermission(PermissionNames.BusinessInvoicesView)
  get(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.get(organizationId, dossierId, invoiceId, user.userId);
  }

  @Get(':invoiceId/match')
  @RequirePermission(PermissionNames.BusinessInvoicesView)
  matchReceipt(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.matchReceipt(
      organizationId,
      dossierId,
      invoiceId,
      user.userId,
    );
  }

  @Get(':invoiceId/withholding-certificate')
  @RequirePermission(PermissionNames.BusinessInvoicesView)
  async withholdingCertificate(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
    @Res() response: Response,
  ) {
    const buffer = await this.service.withholdingCertificatePdf(
      organizationId,
      dossierId,
      invoiceId,
      user.userId,
    );
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="certificat-retenue-${invoiceId}.pdf"`,
    );
    response.send(buffer);
  }

  @Get(':invoiceId/teif')
  @RequirePermission(PermissionNames.BusinessInvoicesView)
  async teif(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
    @Res() response: Response,
  ) {
    const { fileName, xml } = await this.service.teifExport(
      organizationId,
      dossierId,
      invoiceId,
      user.userId,
    );
    response.setHeader('Content-Type', 'application/xml; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${fileName}"`,
    );
    response.send(xml);
  }

  /**
   * Signs the TEIF file with the company certificate sent in this request.
   * The certificate and its password are used in memory and never stored.
   */
  @Post(':invoiceId/teif/signed')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('certificate', { limits: { fileSize: 100_000, files: 1 } }),
  )
  @RequirePermission(PermissionNames.BusinessInvoicesManage)
  async signedTeif(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
    @Body() dto: SignTeifDto,
    @Res() response: Response,
    @UploadedFile() certificate?: Express.Multer.File,
  ) {
    const { fileName, xml } = await this.service.signedTeifExport(
      organizationId,
      dossierId,
      invoiceId,
      user.userId,
      certificate?.buffer,
      dto.password,
    );
    response.setHeader('Content-Type', 'application/xml; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${fileName}"`,
    );
    response.send(xml);
  }

  @Post()
  @RequirePermission(PermissionNames.BusinessInvoicesManage)
  create(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @CurrentUser() user: JwtUser,
    @Body() dto: SaveBusinessInvoiceDto,
  ) {
    return this.service.save(organizationId, dossierId, null, user.userId, dto);
  }

  @Put(':invoiceId')
  @RequirePermission(PermissionNames.BusinessInvoicesManage)
  update(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
    @Body() dto: SaveBusinessInvoiceDto,
  ) {
    return this.service.save(
      organizationId,
      dossierId,
      invoiceId,
      user.userId,
      dto,
    );
  }

  @Delete(':invoiceId')
  @HttpCode(204)
  @RequirePermission(PermissionNames.BusinessInvoicesManage)
  remove(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.remove(
      organizationId,
      dossierId,
      invoiceId,
      user.userId,
    );
  }

  @Post(':invoiceId/validate')
  @RequirePermission(PermissionNames.BusinessInvoicesValidate)
  validate(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.validate(
      organizationId,
      dossierId,
      invoiceId,
      user.userId,
    );
  }

  @Post(':invoiceId/post')
  @RequirePermission(PermissionNames.AccountingPost)
  post(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.post(organizationId, dossierId, invoiceId, user.userId);
  }
}
