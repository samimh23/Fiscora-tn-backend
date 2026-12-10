import { Module } from '@nestjs/common';
import { ProductivityModule } from '../productivity/productivity.module';
import { TasksModule } from '../tasks/tasks.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { PermissionGuard } from '../common/permission.guard';
import { OrganizationMembership } from '../database/entities';
import { DossiersModule } from '../dossiers/dossiers.module';
import { DocumentsModule } from '../documents/documents.module';
import { FinancialStatementsModule } from '../financial-statements/financial-statements.module';
import { LiveFinancialService } from './live-financial.service';
import {
  AssistantController,
  ContextualAssistantController,
} from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AssistantIndexingService } from './assistant-indexing.service';
import { AssistantReranker } from './reranker';
import { VertexAiClient } from './vertex-ai.client';

@Module({
  imports: [
    AuthModule,
    DossiersModule,
    DocumentsModule,
    FinancialStatementsModule,
    TasksModule,
    ProductivityModule,
    TypeOrmModule.forFeature([OrganizationMembership]),
  ],
  controllers: [AssistantController, ContextualAssistantController],
  providers: [
    AssistantService,
    AssistantIndexingService,
    LiveFinancialService,
    VertexAiClient,
    AssistantReranker,
    PermissionGuard,
  ],
})
export class AssistantModule {}
