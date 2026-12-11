import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { JwtUser } from '../common/auth.types';
import { CurrentUser } from '../common/current-user.decorator';
import { RequirePermission } from '../common/permission.decorator';
import { PermissionGuard } from '../common/permission.guard';
import { PermissionNames } from '../database/permissions';
import {
  AskAssistantDto,
  AssistantFeedbackDto,
  AssistantHistoryQueryDto,
  AssistantSuggestionsQueryDto,
} from './assistant.dto';
import { AssistantService } from './assistant.service';

@ApiTags('Assistant Fiscora')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), PermissionGuard)
@RequirePermission(PermissionNames.DocumentsValidate)
@Controller('api/organizations/:organizationId/dossiers/:dossierId/assistant')
export class AssistantController {
  constructor(private readonly service: AssistantService) {}

  @Get('index-status')
  indexStatus(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.indexStatus(organizationId, dossierId, user.userId);
  }

  @Get('history')
  @RequirePermission(PermissionNames.OrganizationView)
  history(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @CurrentUser() user: JwtUser,
    @Query() query: AssistantHistoryQueryDto,
  ) {
    return this.service.history(organizationId, dossierId, user.userId, query);
  }

  @Post('reindex')
  reindex(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @CurrentUser() user: JwtUser,
  ) {
    return this.service.reindex(organizationId, dossierId, user.userId);
  }

  @Post('ask')
  ask(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('dossierId', ParseUUIDPipe) dossierId: string,
    @CurrentUser() user: JwtUser,
    @Body() dto: AskAssistantDto,
  ) {
    return this.service.ask(
      organizationId,
      dossierId,
      user.userId,
      dto.question,
      dto.conversationStartedAt,
    );
  }
}

@ApiTags('Assistant Fiscora')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), PermissionGuard)
@RequirePermission(PermissionNames.OrganizationView)
@Controller('api/organizations/:organizationId/assistant')
export class ContextualAssistantController {
  constructor(private readonly service: AssistantService) {}

  @Post('ask')
  ask(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() user: JwtUser,
    @Body() dto: AskAssistantDto,
  ) {
    return this.service.askContextual(
      organizationId,
      user.userId,
      dto.question,
      dto.currentPath,
      dto.dossierId,
      dto.conversationStartedAt,
    );
  }

  /** Questions to click, built from what the user may see in the open file. */
  @Get('suggestions')
  suggestions(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() user: JwtUser,
    @Query() query: AssistantSuggestionsQueryDto,
  ) {
    return this.service.suggestions(
      organizationId,
      user.userId,
      query.dossierId,
      query.language,
    );
  }

  /** Rate one of my own answers: 👍 / 👎 with an optional comment. */
  @Post('turns/:turnId/feedback')
  feedback(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('turnId', ParseUUIDPipe) turnId: string,
    @CurrentUser() user: JwtUser,
    @Body() dto: AssistantFeedbackDto,
  ) {
    return this.service.rateTurn(
      organizationId,
      user.userId,
      turnId,
      dto.rating,
      dto.comment,
    );
  }
}
