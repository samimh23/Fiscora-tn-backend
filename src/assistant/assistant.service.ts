import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { tidyCitations } from './citation-tidy';
import { DataSource, QueryRunner, Repository } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { OrganizationMembership, WorkTaskStatus } from '../database/entities';
import { PermissionNames, SystemRoleNames } from '../database/permissions';
import { ProductivityService } from '../productivity/productivity.service';
import { ProfitabilityQueryDto, TimeEntryQueryDto } from '../productivity/dto';
import { TaskQueryDto } from '../tasks/dto';
import { TasksService } from '../tasks/tasks.service';
import {
  buildTeamContext,
  isProfitabilityQuestion,
  isTeamFollowUpCandidate,
  isTeamQuestion,
  wasTeamAnswer,
  type TeamTaskFact,
} from './team-question';
import { DossiersService } from '../dossiers/dossiers.service';
import {
  type AccountingKnowledgeChunk,
  type ApprovedExtractionForIndex,
  buildAccountingChunks,
  outdatedIndexedDocuments,
  type StoredChunkHash,
} from './accounting-rag';
import {
  aggregateFinancialQuestion,
  detectFinancialQuestion,
} from './financial-question';
import { VertexAiClient } from './vertex-ai.client';
import { LiveFinancialService } from './live-financial.service';
import {
  asksPartialPayments,
  isLiveFinancialCandidate,
  isLiveFinancialFollowUp,
} from './live-financial-intent';
import {
  buildProductHelpContext,
  orderedProductHelp,
  permittedProductHelp,
  findProductHelp,
  isProductHelpQuestion,
  type ProductHelpEntry,
  type ProductHelpMatch,
} from './product-help';
import { withFrenchSearchHints } from './english-query';
import type { AssistantHistoryQueryDto } from './assistant.dto';
import {
  isEntityFollowUp,
  resolveFollowUp,
  type PreviousAssistantTurn,
} from './conversation-follow-up';
import { sourcePages } from './source-evidence';
import {
  analyzeQuestion,
  hasFilters,
  namesDocumentReference,
  NO_FILTERS,
  type QueryAnalysis,
  type RetrievalFilters,
} from './query-filters';
import { AssistantReranker, diversify } from './reranker';
import {
  answerListing,
  answerPartyTotal,
  detectListingQuestion,
  mayAskPartyTotal,
} from './party-question';
import {
  answerInWrongLanguage,
  type AnswerLanguage,
  detectQuestionLanguage,
  MESSAGES,
} from './assistant-language';
import {
  buildSuggestions,
  SUGGESTION_TEXT,
  type SuggestionFacts,
} from './assistant-suggestions';
import {
  findNamedDocuments,
  mayNameADocument,
  type NamedDocument,
} from './document-name-reference';
import {
  amountWarning,
  normalizeCitations,
  unsupportedAmounts,
} from './answer-verification';
import {
  uniqueFinancialDocuments,
  type InvoiceIdentity,
} from './financial-source-deduplication';

interface KnowledgeChunkRow {
  id: string;
  source_id: string;
  source_name: string;
  page_number: number | null;
  content: string;
  metadata: Record<string, unknown>;
  distance: number;
  text_score: number;
  code_score?: number;
  fuzzy_score?: number;
  relevance_score: number;
  evidence?: unknown;
}

/** Chunks sent to the answer model. */
const CONTEXT_CHUNKS = 8;
/** Candidates gathered by the hybrid search before reranking. */
const CANDIDATE_POOL = 30;
/** Most chunks one document may take in the context, unless it was pinned. */
const CHUNKS_PER_DOCUMENT = 3;
/** The best-matching document keeps more passages (a whole invoice). */
const BEST_DOCUMENT_CHUNKS = 5;
/** Passages read when one document clearly answers the question. */
const WHOLE_DOCUMENT_CHUNKS = 6;

interface ExistingChunkRow {
  source_id: string;
  chunk_index: number;
  content_hash: string;
}

interface IndexStatusRow {
  pending: string;
  processing: string;
  failed: string;
  indexed: string;
  last_processed_at_utc: Date | null;
}

interface StructuredSourceCountRow {
  count: string;
}

interface BusinessInvoiceFinancialRow extends InvoiceIdentity {
  id: string;
  number: string;
  invoice_date: string;
  kind: 'FACTURE' | 'AVOIR';
  currency_code: string;
  net_amount: string;
  vat_amount: string;
  fodec_amount: string;
  stamp_duty: string;
  gross_amount: string;
  net_payable: string;
  source_document_id: string | null;
}

interface ChatTurnRow {
  id: string;
  created_at_utc: Date;
  question: string;
  answer: string;
  citations: Citation[] | null;
  model_name: string;
  feedback_rating?: number | null;
  feedback_comment?: string | null;
}

export interface Citation {
  label: string;
  chunkId: string;
  sourceId: string;
  sourceName: string;
  pageNumber: number | null;
  kind?:
    | 'DOCUMENT'
    | 'BUSINESS_INVOICE'
    | 'PRODUCT_HELP'
    | 'PAYMENT'
    | 'FINANCIAL_REPORT'
    | 'PARTY_BALANCE'
    | 'TEAM'
    | 'TASKS'
    | 'TIME';
  path?: string;
  excerpt?: string;
  pages?: number[];
}

export interface AssistantAction {
  label: string;
  path: string;
}

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  private readonly embeddingDimensions: number;

  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    private readonly dossiers: DossiersService,
    private readonly vertex: VertexAiClient,
    @InjectRepository(OrganizationMembership)
    private readonly memberships: Repository<OrganizationMembership>,
    private readonly liveFinancial: LiveFinancialService,
    @Optional() private readonly reranker?: AssistantReranker,
    @Optional() private readonly tasks?: TasksService,
    @Optional() private readonly productivity?: ProductivityService,
  ) {
    this.embeddingDimensions = Number(
      this.config.get<string>('VERTEX_AI_EMBEDDING_DIMENSIONS') ?? '768',
    );
  }

  async askContextual(
    organizationId: string,
    userId: string,
    question: string,
    currentPath?: string,
    dossierId?: string,
    conversationStartedAt?: string,
  ) {
    this.ensureEnabled();
    const membership = await this.memberships.findOne({
      where: { organizationId, userId, isActive: true },
      relations: {
        organization: true,
        user: true,
        role: { rolePermissions: true },
      },
    });
    if (!membership?.organization.isActive) {
      throw new BadRequestException(
        'Votre accès à cette organisation n’est pas actif.',
      );
    }
    const permissions = new Set(
      membership.role.rolePermissions.map((item) => item.permissionName),
    );
    if (dossierId) {
      await this.dossiers.getAccessibleEntity(
        organizationId,
        dossierId,
        userId,
      );
    }
    // "Does my worker have tasks?", "who works on this file?": the firm's own
    // records, read with the same rights as the Team, Tasks and Time pages.
    if (
      (isTeamQuestion(question) ||
        (dossierId &&
          isTeamFollowUpCandidate(question) &&
          (await this.previousTurnWasTeam(
            organizationId,
            dossierId,
            userId,
            conversationStartedAt,
          )))) &&
      membership.role.name !== SystemRoleNames.ClientPortal &&
      [
        PermissionNames.UsersView,
        PermissionNames.TasksView,
        PermissionNames.DossiersAssign,
        PermissionNames.TimeTrackingView,
        PermissionNames.ProfitabilityView,
      ].some((permission) => permissions.has(permission))
    ) {
      return this.answerTeamQuestion(
        organizationId,
        userId,
        membership,
        permissions,
        question,
        dossierId,
        conversationStartedAt,
      );
    }
    // "How much do we owe X?" is a data question, not a how-to guide.
    if (
      dossierId &&
      (isLiveFinancialCandidate(question) || isLiveFinancialFollowUp(question))
    ) {
      return this.ask(
        organizationId,
        dossierId,
        userId,
        question,
        conversationStartedAt,
      );
    }
    const helpMatches = findProductHelp(
      withFrenchSearchHints(question),
      currentPath,
      permissions,
    );
    if (
      isProductHelpQuestion(question, helpMatches, {
        dossierSelected: Boolean(dossierId),
      })
    ) {
      return this.answerProductHelp(
        question,
        currentPath,
        dossierId,
        helpMatches,
        organizationId,
        userId,
        conversationStartedAt,
        permittedProductHelp(permissions),
      );
    }
    if (dossierId) {
      return this.ask(
        organizationId,
        dossierId,
        userId,
        question,
        conversationStartedAt,
      );
    }
    if (helpMatches.length) {
      return this.answerProductHelp(
        question,
        currentPath,
        dossierId,
        helpMatches,
        organizationId,
        userId,
        conversationStartedAt,
        permittedProductHelp(permissions),
      );
    }
    throw new BadRequestException(
      'Je n’ai pas trouvé de guide correspondant. Précisez la page ou choisissez un dossier pour interroger ses données validées.',
    );
  }

  /**
   * Questions to click, built from what this user may see in the open client
   * file and the firm. Every fact is read with the same rights as its page.
   */
  async suggestions(
    organizationId: string,
    userId: string,
    dossierId: string | undefined,
    language: AnswerLanguage,
  ) {
    if ((this.config.get<string>('AI_ASSISTANT_ENABLED') ?? 'false') !== 'true')
      return { suggestions: [] };
    const membership = await this.memberships.findOne({
      where: { organizationId, userId, isActive: true },
      relations: { organization: true, role: { rolePermissions: true } },
    });
    if (!membership?.organization.isActive) return { suggestions: [] };
    const permissions = new Set(
      membership.role.rolePermissions.map((item) => item.permissionName),
    );
    if (dossierId) {
      await this.dossiers.getAccessibleEntity(
        organizationId,
        dossierId,
        userId,
      );
    }
    const can = (...names: string[]) =>
      names.every((name) => permissions.has(name));
    const firmMember = membership.role.name !== SystemRoleNames.ClientPortal;
    const today = new Date().toISOString().slice(0, 10);
    // A failed lookup only removes its suggestion.
    const read = async <T>(enabled: unknown, load: () => Promise<T>) => {
      if (!enabled) return null;
      try {
        return await load();
      } catch (error) {
        this.logger.warn(
          `Suggestion data unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
    };
    const taskCount = (query: Partial<TaskQueryDto>) =>
      this.tasks!.listCabinet(
        organizationId,
        userId,
        Object.assign(new TaskQueryDto(), { page: 1, pageSize: 1, ...query }),
      ).then((result) => result.total);

    const [
      balances,
      invoice,
      statementYear,
      documents,
      lateTasks,
      fileTeam,
      timeEntries,
      members,
    ] = await Promise.all([
      read(
        dossierId &&
          can(
            PermissionNames.BusinessInvoicesView,
            PermissionNames.ThirdPartiesView,
          ),
        () =>
          this.dataSource.query<Array<{ type: string; name: string | null }>>(
            `SELECT i.type, COALESCE(party.name, i.third_party_name) AS name
             FROM accounting.business_invoices i
             LEFT JOIN accounting.third_parties party ON party.id = i.third_party_id
             WHERE i.organization_id = $1 AND i.dossier_id = $2
               AND i.kind = 'FACTURE' AND i.status = 'COMPTABILISEE'
               AND i.outstanding_amount > 0
             GROUP BY i.type, COALESCE(party.name, i.third_party_name)
             ORDER BY SUM(i.outstanding_amount) DESC
             LIMIT 20`,
            [organizationId, dossierId],
          ),
      ),
      // The most overdue unpaid invoice, else the latest; its number must
      // name one invoice only.
      read(
        dossierId &&
          can(
            PermissionNames.BusinessInvoicesView,
            PermissionNames.PaymentsView,
          ),
        () =>
          this.dataSource.query<Array<{ number: string }>>(
            `SELECT i.number
             FROM accounting.business_invoices i
             WHERE i.organization_id = $1 AND i.dossier_id = $2
               AND i.kind = 'FACTURE' AND i.status IN ('VALIDEE', 'COMPTABILISEE')
               AND length(trim(i.number)) BETWEEN 1 AND 40
               AND NOT EXISTS (
                 SELECT 1 FROM accounting.business_invoices other
                 WHERE other.organization_id = i.organization_id
                   AND other.dossier_id = i.dossier_id
                   AND UPPER(other.number) = UPPER(i.number) AND other.id <> i.id)
             ORDER BY
               CASE WHEN i.outstanding_amount > 0 AND i.due_date < $3::date THEN 0 ELSE 1 END,
               CASE WHEN i.outstanding_amount > 0 AND i.due_date < $3::date THEN i.due_date END,
               i.invoice_date DESC NULLS LAST, i.id
             LIMIT 1`,
            [organizationId, dossierId, today],
          ),
      ),
      read(dossierId && can(PermissionNames.FinancialStatementsView), () =>
        this.dataSource.query<Array<{ year: number | null }>>(
          `SELECT GREATEST(
             (SELECT MAX(period_year) FROM accounting.financial_statement_snapshots
              WHERE organization_id = $1 AND dossier_id = $2 AND status = 'DEFINITIF'),
             (SELECT EXTRACT(YEAR FROM MAX(entry_date))::int FROM accounting.journal_entries
              WHERE organization_id = $1 AND dossier_id = $2
                AND status IN ('COMPTABILISEE', 'EXTOURNEE'))
           ) AS year`,
          [organizationId, dossierId],
        ),
      ),
      read(dossierId, () =>
        this.approvedExtractions(organizationId, dossierId!),
      ),
      read(
        firmMember && this.tasks && can(PermissionNames.TasksView),
        async () => {
          const late = await taskCount({ overdue: true });
          if (late) return { late, open: late };
          const open = await Promise.all(
            [
              WorkTaskStatus.Todo,
              WorkTaskStatus.InProgress,
              WorkTaskStatus.ReadyForReview,
            ].map((status) => taskCount({ status })),
          );
          return { late: 0, open: open.reduce((sum, item) => sum + item, 0) };
        },
      ),
      read(dossierId && firmMember && can(PermissionNames.DossiersAssign), () =>
        this.dossiers
          .getAssignments(organizationId, dossierId!)
          .then((items) => items.filter((item) => item.isActive).length),
      ),
      read(
        dossierId &&
          firmMember &&
          this.productivity &&
          can(PermissionNames.TimeTrackingView),
        () =>
          this.productivity!.listTimeEntries(
            organizationId,
            dossierId!,
            userId,
            Object.assign(new TimeEntryQueryDto(), {
              from: `${today.slice(0, 7)}-01`,
              to: today,
            }),
          ).then((entries) => entries.length),
      ),
      read(firmMember && can(PermissionNames.UsersView), () =>
        this.memberships
          .find({
            where: { organizationId, isActive: true },
            relations: { role: true },
          })
          .then(
            (items) =>
              items.filter(
                (item) => item.role.name !== SystemRoleNames.ClientPortal,
              ).length,
          ),
      ),
    ]);

    const invoices = (documents ?? []).filter(
      (row) =>
        ['FACTURES_ACHATS', 'FACTURES_VENTES'].includes(row.category) &&
        row.normalized_data.total_incl_tax !== undefined &&
        row.normalized_data.total_incl_tax !== null,
    );
    const facts: SuggestionFacts = {
      dossierSelected: Boolean(dossierId),
      firmMember,
      supplierOwed: balances?.find((row) => row.type === 'ACHAT')?.name,
      customerOwing: balances?.find((row) => row.type === 'VENTE')?.name,
      invoiceNumber: invoice?.[0]?.number,
      statementYear: statementYear?.[0]?.year ?? null,
      documentSupplier: this.suggestedDocumentSupplier(
        documents ?? [],
        language,
      ),
      validatedDocuments: documents?.length ?? 0,
      validatedInvoices: invoices.length,
      lateTasks: lateTasks?.late ?? 0,
      openTasks: lateTasks?.open ?? 0,
      fileTeam: fileTeam ?? 0,
      timeEntries: timeEntries ?? 0,
      teamMembers: members ?? 0,
    };
    return { suggestions: buildSuggestions(facts, language, permissions) };
  }

  /** The supplier with the most validated purchase invoices whose exact total the assistant can give. */
  private suggestedDocumentSupplier(
    rows: ApprovedExtractionForIndex[],
    language: AnswerLanguage,
  ) {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.category !== 'FACTURES_ACHATS') continue;
      const supplier = row.normalized_data.supplier;
      const name =
        supplier && typeof supplier === 'object' && !Array.isArray(supplier)
          ? (supplier as Record<string, unknown>).name
          : null;
      if (typeof name !== 'string' || !name.trim()) continue;
      const clean = name.replace(/\s+/g, ' ').trim();
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
    const ranked = [...counts.entries()].sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
    );
    for (const [name] of ranked.slice(0, 5)) {
      const question = SUGGESTION_TEXT[language].documentSupplier(name);
      if (answerPartyTotal(rows, question, language)) return name;
    }
    return null;
  }

  async reindex(organizationId: string, dossierId: string, userId: string) {
    this.ensureEnabled();
    await this.dossiers.getAccessibleEntity(organizationId, dossierId, userId);
    const reindexStartedAt = new Date();
    const approved = await this.approvedExtractions(organizationId, dossierId);
    const prepared: Array<{
      row: ApprovedExtractionForIndex;
      index: number;
      chunk: AccountingKnowledgeChunk;
      content: string;
      contentHash: string;
      embedding: number[];
    }> = [];

    const existing = await this.dataSource.query<ExistingChunkRow[]>(
      `SELECT source_id, chunk_index, content_hash
       FROM accounting.ai_knowledge_chunks
       WHERE organization_id = $1 AND dossier_id = $2
         AND source_type = 'REVIEWED_EXTRACTION'`,
      [organizationId, dossierId],
    );
    const existingHashes = new Map(
      existing.map((item) => [
        `${item.source_id}:${item.chunk_index}`,
        item.content_hash.trim(),
      ]),
    );
    const candidates: Array<{
      row: ApprovedExtractionForIndex;
      index: number;
      chunk: AccountingKnowledgeChunk;
      content: string;
      contentHash: string;
    }> = [];
    let reusedChunks = 0;
    for (const row of approved) {
      for (const [index, chunk] of buildAccountingChunks(row).entries()) {
        const contentHash = createHash('sha256')
          .update(chunk.content)
          .digest('hex');
        if (existingHashes.get(`${row.document_id}:${index}`) === contentHash) {
          reusedChunks += 1;
          continue;
        }
        candidates.push({
          row,
          index,
          chunk,
          content: chunk.content,
          contentHash,
        });
      }
    }
    for (let offset = 0; offset < candidates.length; offset += 8) {
      const batch = candidates.slice(offset, offset + 8);
      const embeddings = await Promise.all(
        batch.map((item) =>
          this.vertex.embed(item.content, 'RETRIEVAL_DOCUMENT'),
        ),
      );
      batch.forEach((item, index) =>
        prepared.push({ ...item, embedding: embeddings[index] }),
      );
    }
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const sourceIds = approved.map((row) => row.document_id);
      if (sourceIds.length) {
        await queryRunner.query(
          `DELETE FROM accounting.ai_knowledge_chunks
           WHERE organization_id = $1 AND dossier_id = $2
             AND source_type = 'REVIEWED_EXTRACTION'
             AND NOT (source_id = ANY($3::text[]))`,
          [organizationId, dossierId, sourceIds],
        );
      } else {
        await queryRunner.query(
          `DELETE FROM accounting.ai_knowledge_chunks
           WHERE organization_id = $1 AND dossier_id = $2
             AND source_type = 'REVIEWED_EXTRACTION'`,
          [organizationId, dossierId],
        );
      }
      for (const row of approved) {
        const chunkCount = buildAccountingChunks(row).length;
        await queryRunner.query(
          `DELETE FROM accounting.ai_knowledge_chunks
           WHERE organization_id = $1 AND dossier_id = $2
             AND source_type = 'REVIEWED_EXTRACTION'
             AND source_id = $3 AND chunk_index >= $4`,
          [organizationId, dossierId, row.document_id, chunkCount],
        );
      }
      for (const item of prepared) {
        await this.insertChunk(queryRunner, organizationId, dossierId, item);
      }
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
    await this.dataSource.query(
      `UPDATE accounting.ai_indexing_jobs
       SET status = 'INDEXED', processed_at_utc = now(),
         lease_expires_at_utc = NULL, worker_id = NULL, last_error = NULL,
         updated_at_utc = now()
       WHERE organization_id = $1 AND dossier_id = $2
         AND coalesce(updated_at_utc, created_at_utc) <= $3`,
      [organizationId, dossierId, reindexStartedAt],
    );
    return {
      documentsIndexed: approved.length,
      chunksIndexed: reusedChunks + prepared.length,
      chunksEmbedded: prepared.length,
      chunksReused: reusedChunks,
    };
  }

  async indexStatus(organizationId: string, dossierId: string, userId: string) {
    this.ensureEnabled();
    await this.dossiers.getAccessibleEntity(organizationId, dossierId, userId);
    const [rows, structuredRows] = await Promise.all([
      this.dataSource.query<IndexStatusRow[]>(
        `SELECT
           count(*) FILTER (WHERE status = 'PENDING')::text AS pending,
           count(*) FILTER (WHERE status = 'PROCESSING')::text AS processing,
           count(*) FILTER (WHERE status = 'FAILED')::text AS failed,
           count(*) FILTER (WHERE status = 'INDEXED')::text AS indexed,
           max(processed_at_utc) AS last_processed_at_utc
         FROM accounting.ai_indexing_jobs
         WHERE organization_id = $1 AND dossier_id = $2`,
        [organizationId, dossierId],
      ),
      this.dataSource.query<StructuredSourceCountRow[]>(
        `SELECT count(*)::text AS count
         FROM accounting.business_invoices
         WHERE organization_id = $1 AND dossier_id = $2
           AND status IN ('VALIDEE', 'COMPTABILISEE')`,
        [organizationId, dossierId],
      ),
    ]);
    const row = rows[0];
    return {
      pending: Number(row?.pending ?? 0),
      processing: Number(row?.processing ?? 0),
      failed: Number(row?.failed ?? 0),
      indexed: Number(row?.indexed ?? 0),
      structuredInvoices: Number(structuredRows[0]?.count ?? 0),
      lastProcessedAtUtc: row?.last_processed_at_utc ?? null,
    };
  }

  async history(
    organizationId: string,
    dossierId: string,
    userId: string,
    query: AssistantHistoryQueryDto,
  ) {
    this.ensureEnabled();
    await this.dossiers.getAccessibleEntity(organizationId, dossierId, userId);
    const limit = query.limit ?? 20;
    const rows = await this.dataSource.query<ChatTurnRow[]>(
      `SELECT id, created_at_utc, question, answer, citations, model_name,
         feedback_rating, feedback_comment
       FROM accounting.ai_chat_turns
       WHERE organization_id = $1 AND dossier_id = $2 AND user_id = $3
         AND ($4::timestamptz IS NULL OR created_at_utc >= $4)
         AND (
           $5::timestamptz IS NULL
           OR (created_at_utc, id) < ($5::timestamptz, $6::uuid)
         )
       ORDER BY created_at_utc DESC, id DESC
       LIMIT $7`,
      [
        organizationId,
        dossierId,
        userId,
        query.after ?? null,
        query.beforeCreatedAt ?? null,
        query.beforeId ?? null,
        limit + 1,
      ],
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const oldest = page.at(-1);
    return {
      items: page.reverse().map((row) => ({
        id: row.id,
        createdAtUtc: row.created_at_utc,
        question: row.question,
        answer: row.answer,
        citations: row.citations ?? [],
        model: row.model_name,
        feedback: row.feedback_rating
          ? {
              rating: row.feedback_rating,
              comment: row.feedback_comment ?? null,
            }
          : null,
        scope: (row.citations ?? []).some(
          (citation) => citation.kind === 'PRODUCT_HELP',
        )
          ? 'PRODUCT_HELP'
          : (row.citations ?? []).some((citation) =>
                ['TEAM', 'TASKS', 'TIME'].includes(citation.kind ?? ''),
              )
            ? 'TEAM_TASKS'
            : this.answerScope(row.model_name),
        actions: (row.citations ?? [])
          .filter(
            (citation) => citation.kind === 'PRODUCT_HELP' && citation.path,
          )
          .slice(0, 2)
          .map((citation) => ({
            label: `Ouvrir « ${citation.sourceName} »`,
            path: citation.path!,
          })),
      })),
      nextCursor:
        hasMore && oldest
          ? {
              beforeCreatedAt: oldest.created_at_utc,
              beforeId: oldest.id,
            }
          : null,
    };
  }

  /**
   * Stores a user's 👍 / 👎 on one of their own answers (0 removes it), so the
   * real questions that fail can be reviewed and added to the evaluation.
   */
  async rateTurn(
    organizationId: string,
    userId: string,
    turnId: string,
    rating: number,
    comment?: string,
  ) {
    this.ensureEnabled();
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `UPDATE accounting.ai_chat_turns
       SET feedback_rating = $4,
         feedback_comment = $5,
         feedback_at_utc = CASE WHEN $4::smallint IS NULL THEN NULL ELSE now() END
       WHERE id = $1 AND organization_id = $2 AND user_id = $3
       RETURNING id`,
      [
        turnId,
        organizationId,
        userId,
        rating === 0 ? null : rating,
        rating === 0 ? null : comment?.trim() || null,
      ],
    );
    if (!rows.length) {
      throw new NotFoundException('Réponse introuvable.');
    }
    return {
      id: turnId,
      feedback:
        rating === 0 ? null : { rating, comment: comment?.trim() || null },
    };
  }

  /**
   * After a deploy that changes the indexed text, queue the confirmed documents
   * whose stored index is out of date, and drop entries of documents that no
   * longer exist. The indexing worker then refreshes them: nobody has to click
   * "Rebuild the index".
   */
  async queueOutdatedIndexes(maxDossiers = 500) {
    const dossiers = await this.dataSource.query<
      Array<{ organization_id: string; dossier_id: string }>
    >(
      `SELECT DISTINCT organization_id, dossier_id
       FROM accounting.ai_knowledge_chunks
       WHERE source_type = 'REVIEWED_EXTRACTION'
       UNION
       SELECT DISTINCT organization_id, dossier_id
       FROM accounting.document_extraction_jobs
       WHERE status = 'VALIDEE' AND normalized_data IS NOT NULL
       LIMIT $1`,
      [maxDossiers],
    );
    let queued = 0;
    for (const {
      organization_id: organizationId,
      dossier_id: dossierId,
    } of dossiers) {
      const approved = await this.approvedExtractions(
        organizationId,
        dossierId,
      );
      const stored = await this.dataSource.query<StoredChunkHash[]>(
        `SELECT source_id, chunk_index, content_hash
         FROM accounting.ai_knowledge_chunks
         WHERE organization_id = $1 AND dossier_id = $2
           AND source_type = 'REVIEWED_EXTRACTION'`,
        [organizationId, dossierId],
      );
      await this.dataSource.query(
        `DELETE FROM accounting.ai_knowledge_chunks
         WHERE organization_id = $1 AND dossier_id = $2
           AND source_type = 'REVIEWED_EXTRACTION'
           AND NOT (source_id = ANY($3::text[]))`,
        [organizationId, dossierId, approved.map((row) => row.document_id)],
      );
      for (const documentId of outdatedIndexedDocuments(approved, stored)) {
        await this.dataSource.query(
          `INSERT INTO accounting.ai_indexing_jobs (
             organization_id, dossier_id, document_id, operation, status,
             attempt_count, available_at_utc
           ) VALUES ($1, $2, $3, 'INDEX', 'PENDING', 0, now())
           ON CONFLICT (document_id) DO UPDATE SET
             operation = 'INDEX', status = 'PENDING', attempt_count = 0,
             available_at_utc = now(), lease_expires_at_utc = NULL,
             worker_id = NULL, last_error = NULL, processed_at_utc = NULL,
             updated_at_utc = now()
           WHERE accounting.ai_indexing_jobs.status <> 'PROCESSING'`,
          [organizationId, dossierId, documentId],
        );
        queued += 1;
      }
    }
    return queued;
  }

  async indexDocument(
    organizationId: string,
    dossierId: string,
    documentId: string,
  ) {
    const row = (
      await this.approvedExtractions(organizationId, dossierId, documentId)
    )[0];
    if (!row) {
      await this.removeDocumentFromIndex(organizationId, dossierId, documentId);
      return { chunksIndexed: 0, chunksEmbedded: 0 };
    }

    const chunks = buildAccountingChunks(row);
    const existing = await this.dataSource.query<ExistingChunkRow[]>(
      `SELECT source_id, chunk_index, content_hash
       FROM accounting.ai_knowledge_chunks
       WHERE organization_id = $1 AND dossier_id = $2
         AND source_type = 'REVIEWED_EXTRACTION' AND source_id = $3`,
      [organizationId, dossierId, documentId],
    );
    const existingHashes = new Map(
      existing.map((item) => [item.chunk_index, item.content_hash.trim()]),
    );
    const candidates = chunks
      .map((chunk, index) => {
        const contentHash = createHash('sha256')
          .update(chunk.content)
          .digest('hex');
        return { row, index, chunk, content: chunk.content, contentHash };
      })
      .filter((item) => existingHashes.get(item.index) !== item.contentHash);
    const prepared: Array<{
      row: ApprovedExtractionForIndex;
      index: number;
      chunk: AccountingKnowledgeChunk;
      content: string;
      contentHash: string;
      embedding: number[];
    }> = [];
    for (let offset = 0; offset < candidates.length; offset += 8) {
      const batch = candidates.slice(offset, offset + 8);
      const embeddings = await Promise.all(
        batch.map((item) =>
          this.vertex.embed(item.content, 'RETRIEVAL_DOCUMENT'),
        ),
      );
      batch.forEach((item, index) =>
        prepared.push({ ...item, embedding: embeddings[index] }),
      );
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await queryRunner.query(
        `DELETE FROM accounting.ai_knowledge_chunks
         WHERE organization_id = $1 AND dossier_id = $2
           AND source_type = 'REVIEWED_EXTRACTION' AND source_id = $3
           AND chunk_index >= $4`,
        [organizationId, dossierId, documentId, chunks.length],
      );
      for (const item of prepared) {
        await this.insertChunk(queryRunner, organizationId, dossierId, item);
      }
      await this.removeReplacedDocumentChunks(
        queryRunner,
        organizationId,
        dossierId,
        documentId,
      );
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
    return {
      chunksIndexed: chunks.length,
      chunksEmbedded: prepared.length,
    };
  }

  async removeDocumentFromIndex(
    organizationId: string,
    dossierId: string,
    documentId: string,
  ) {
    const result: unknown = await this.dataSource.query(
      `DELETE FROM accounting.ai_knowledge_chunks
       WHERE organization_id = $1 AND dossier_id = $2
         AND source_type = 'REVIEWED_EXTRACTION' AND source_id = $3`,
      [organizationId, dossierId, documentId],
    );
    return result;
  }

  async ask(
    organizationId: string,
    dossierId: string,
    userId: string,
    question: string,
    conversationStartedAt?: string,
  ) {
    this.ensureEnabled();
    await this.dossiers.getAccessibleEntity(organizationId, dossierId, userId);
    const requestedAt = new Date();
    const originalQuestion = question;
    const language = detectQuestionLanguage(originalQuestion);
    let sourceId: string | undefined;
    let invoiceReference: string | undefined;
    let retrievalContext: string | undefined;
    if (isEntityFollowUp(question)) {
      const turns = await this.dataSource.query<PreviousAssistantTurn[]>(
        `SELECT question, answer, citations FROM accounting.ai_chat_turns
         WHERE organization_id = $1 AND dossier_id = $2 AND user_id = $3
           AND ($4::timestamptz IS NULL OR created_at_utc >= $4)
         ORDER BY created_at_utc DESC, id DESC LIMIT 1`,
        [organizationId, dossierId, userId, conversationStartedAt ?? null],
      );
      const followUp = resolveFollowUp(question, turns[0]);
      if (followUp.clarification) {
        const id = await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          originalQuestion,
          MESSAGES[language].followUpWhich,
          [],
          'clarification-v1',
          null,
          requestedAt,
        );
        return {
          id,
          answer: MESSAGES[language].followUpWhich,
          citations: [],
          model: 'clarification-v1',
          scope: 'CLARIFICATION',
        };
      }
      question = followUp.question;
      sourceId = followUp.sourceId;
      invoiceReference = followUp.invoiceNumber;
      retrievalContext = followUp.retrievalContext;
    }
    // "how much VAT for test 5": the user names a file, so read that file.
    if (!sourceId && !invoiceReference && mayNameADocument(originalQuestion)) {
      const documents = await this.validatedDocumentNames(
        organizationId,
        dossierId,
      );
      const reference = findNamedDocuments(originalQuestion, documents);
      if (reference.matches.length === 1) {
        sourceId = reference.matches[0].id;
        question = `${question}\nDocument concerné : ${reference.matches[0].original_name.slice(0, 200)}`;
      } else if (!reference.matches.length && reference.missing) {
        const answer = MESSAGES[language].fileNotFound(
          reference.missing,
          documents
            .slice(0, 12)
            .map((document) => document.original_name)
            .join(', '),
        );
        const id = await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          originalQuestion,
          answer,
          [],
          'clarification-v1',
          null,
          requestedAt,
        );
        return {
          id,
          answer,
          citations: [],
          model: 'clarification-v1',
          scope: 'CLARIFICATION',
        };
      }
    }
    // A document's extracted amount_due is not a current settlement balance.
    // Resolve the converted invoice by its source, then let the read-only live
    // tool re-check permissions and read fresh facts instead of using RAG.
    if (
      sourceId &&
      /\b(remaining|outstanding|unpaid|paid|payments?|settle|solde|impay|reglements?|paiements?|reste)\b/i.test(
        question,
      )
    ) {
      const invoices = await this.dataSource.query<Array<{ number: string }>>(
        `SELECT number FROM accounting.business_invoices
         WHERE organization_id = $1 AND dossier_id = $2 AND source_document_id = $3
           AND status IN ('VALIDEE', 'COMPTABILISEE') LIMIT 2`,
        [organizationId, dossierId, sourceId],
      );
      if (invoices.length === 1) {
        question = `Concernant la facture ${invoices[0].number} : ${originalQuestion}`;
        invoiceReference = invoices[0].number;
        sourceId = undefined;
      } else {
        const answer = MESSAGES[language].invoiceReferenceNeeded;
        const id = await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          originalQuestion,
          answer,
          [],
          'clarification-v1',
          null,
          requestedAt,
        );
        return {
          id,
          answer,
          citations: [],
          model: 'clarification-v1',
          scope: 'CLARIFICATION',
        };
      }
    }
    const listingIntent = sourceId ? null : detectListingQuestion(question);
    // Lists, rankings and per-party totals need every approved document.
    const wantsExactAnswer =
      !sourceId && (listingIntent !== null || mayAskPartyTotal(question));
    const allDocuments = wantsExactAnswer
      ? await this.approvedExtractions(organizationId, dossierId)
      : [];
    const aggregation = !wantsExactAnswer
      ? null
      : listingIntent
        ? answerListing(allDocuments, listingIntent, language)
        : answerPartyTotal(allDocuments, question, language);
    if (aggregation) {
      const citations: Citation[] = aggregation.rows.map((row, index) => ({
        label: `S${index + 1}`,
        chunkId: `deterministic:DOCUMENT:${row.document_id}`,
        sourceId: row.document_id,
        sourceName: row.original_name,
        pageNumber: null,
        kind: 'DOCUMENT',
        path: `/documents?dossierId=${encodeURIComponent(dossierId)}&documentId=${encodeURIComponent(row.document_id)}`,
      }));
      const model = 'deterministic-listing-v1';
      const id = await this.recordTurn(
        organizationId,
        dossierId,
        userId,
        originalQuestion,
        aggregation.answer,
        citations,
        model,
        null,
        requestedAt,
      );
      return {
        id,
        answer: aggregation.answer,
        citations,
        model,
        scope: 'ACCOUNTING_CALCULATION',
      };
    }
    const clarificationContext = isLiveFinancialFollowUp(question)
      ? await this.recentConversationContext(
          organizationId,
          dossierId,
          userId,
          conversationStartedAt,
        )
      : undefined;
    if (
      !sourceId &&
      (isLiveFinancialCandidate(question) || clarificationContext)
    ) {
      const routed = await this.vertex.routeLiveFinancialQuestion(
        question,
        clarificationContext,
      );
      // "Do we have partial payments?": the open invoices, only those partly
      // paid. Decided here, never left to the model.
      const route =
        asksPartialPayments(question) &&
        !invoiceReference &&
        (routed.operation === 'NONE' || routed.operation === 'BALANCES')
          ? {
              ...routed,
              operation: 'BALANCES' as const,
              ...(routed.operation === 'NONE'
                ? { year: null, unsupportedPeriod: false }
                : {}),
              settlement: 'PARTIALLY_PAID' as const,
            }
          : routed;
      if (
        invoiceReference &&
        (route.operation !== 'INVOICE_DETAILS' ||
          route.invoiceNumber?.toLocaleLowerCase() !==
            invoiceReference.toLocaleLowerCase())
      ) {
        const answer = MESSAGES[language].invoiceLookupFailed(invoiceReference);
        const id = await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          originalQuestion,
          answer,
          [],
          'clarification-v1',
          null,
          requestedAt,
        );
        return {
          id,
          answer,
          citations: [],
          model: 'clarification-v1',
          scope: 'CLARIFICATION',
        };
      }
      const result =
        route.operation === 'NONE'
          ? null
          : await this.liveFinancial.answer(
              organizationId,
              dossierId,
              userId,
              route,
              language,
            );
      // No business invoice has this number: answer from the validated
      // documents (the invoice and the bank statement that paid it).
      if (result && !result.searchDocuments) {
        const model = 'live-financial-readonly-v1';
        const id = await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          originalQuestion,
          result.answer,
          result.citations,
          model,
          null,
          requestedAt,
        );
        return { id, ...result, model, scope: 'LIVE_FINANCIAL' };
      }
      // Never let an unsupported party-filtered total become a dossier-wide sum.
      if (
        !result?.searchDocuments &&
        detectFinancialQuestion(question) &&
        (route.partyName ||
          route.invoiceNumber ||
          /\b(supplier|customer|fournisseur|client)\b/i.test(question))
      ) {
        const answer = MESSAGES[language].partyTotalUnavailable;
        const model = 'live-financial-readonly-v1';
        const id = await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          originalQuestion,
          answer,
          [],
          model,
          null,
          requestedAt,
        );
        return { id, answer, citations: [], model, scope: 'LIVE_FINANCIAL' };
      }
    }
    const intent = detectFinancialQuestion(question);
    // A question naming one document ("total TTC du document FV-2026-013")
    // must read that document, never a dossier-wide sum.
    if (intent && !sourceId && !namesDocumentReference(question)) {
      const financialSources = await this.financialSources(
        organizationId,
        dossierId,
      );
      const aggregation = aggregateFinancialQuestion(
        financialSources,
        intent,
        language,
      );
      if (aggregation) {
        const citations: Citation[] = aggregation.rows.map((row, index) => ({
          label: `S${index + 1}`,
          chunkId: `deterministic:${row.source_kind ?? 'DOCUMENT'}:${row.document_id}`,
          sourceId: row.document_id,
          sourceName: row.original_name,
          pageNumber: null,
          kind: row.source_kind ?? 'DOCUMENT',
          path:
            row.source_path ??
            `/documents?dossierId=${encodeURIComponent(dossierId)}`,
        }));
        const labels = citations.map((item) => `[${item.label}]`).join(' ');
        const answer = `${aggregation.answer} ${labels}`.trim();
        const id = await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          originalQuestion,
          answer,
          citations,
          'deterministic-accounting-v1',
          null,
          requestedAt,
        );
        return {
          id,
          answer,
          citations,
          model: 'deterministic-accounting-v1',
          scope: 'ACCOUNTING_CALCULATION',
        };
      }
    }
    const retrievalText = retrievalContext
      ? `${retrievalContext}\n${question}`
      : question;
    const analysis = analyzeQuestion(retrievalText);
    if (retrievalContext) {
      // The current question's month or kind of document wins over the previous one.
      const current = analyzeQuestion(question).filters;
      const previous = analyzeQuestion(retrievalContext).filters;
      analysis.filters = {
        year: current.year ?? previous.year,
        month: current.month ?? previous.month,
        category: current.category ?? previous.category,
      };
    }
    const embedding = await this.vertex.embed(retrievalText, 'RETRIEVAL_QUERY');
    const queryVector = this.vector(embedding);
    const filters = sourceId ? NO_FILTERS : analysis.filters;
    let pool = await this.retrieveCandidates(
      organizationId,
      dossierId,
      retrievalText,
      queryVector,
      sourceId,
      analysis,
      filters,
    );
    // Filters are hints: when they match nothing, search the whole dossier.
    if (!pool.length && hasFilters(filters)) {
      pool = await this.retrieveCandidates(
        organizationId,
        dossierId,
        retrievalText,
        queryVector,
        sourceId,
        analysis,
        NO_FILTERS,
      );
    }
    if (!pool.length) {
      throw new BadRequestException(MESSAGES[language].noIndexedSource);
    }
    const maxDistance = Number(
      this.config.get<string>('AI_ASSISTANT_MAX_VECTOR_DISTANCE') ?? '0.8',
    );
    const lexicalMatch = (chunk: KnowledgeChunkRow) =>
      Number(chunk.text_score ?? 0) > 0 ||
      Number(chunk.code_score ?? 0) > 0 ||
      Number(chunk.fuzzy_score ?? 0) > 0;
    if (
      pool.every((chunk) => Number(chunk.distance) > maxDistance) &&
      !pool.some(lexicalMatch)
    ) {
      throw new BadRequestException(MESSAGES[language].lowConfidence);
    }
    const chunks = await this.selectContext(retrievalText, pool, !!sourceId, {
      organizationId,
      dossierId,
    });
    const citations: Citation[] = chunks.map((chunk, index) => {
      const pages = sourcePages(
        chunk.metadata ?? {},
        chunk.evidence,
        chunk.page_number,
      );
      return {
        label: `S${index + 1}`,
        chunkId: chunk.id,
        sourceId: chunk.source_id,
        sourceName: chunk.source_name,
        pageNumber: pages.length === 1 ? pages[0] : null,
        pages,
        kind: 'DOCUMENT',
        path: `/documents?dossierId=${encodeURIComponent(dossierId)}&documentId=${encodeURIComponent(chunk.source_id)}`,
        excerpt: chunk.content.slice(0, 800),
      };
    });
    const context = chunks
      .map(
        (chunk, index) =>
          `[S${index + 1}] ${chunk.source_name}\n${chunk.content}`,
      )
      .join('\n\n');
    const conversationContext = await this.recentConversationContext(
      organizationId,
      dossierId,
      userId,
      conversationStartedAt,
    );
    let result = await this.vertex.answer(
      question,
      context,
      conversationContext,
      language,
    );
    // Gemini sometimes answers in French when the question is in English or
    // Arabic (its instructions and the sources are French): retry once.
    if (language !== 'fr' && answerInWrongLanguage(result.text, language))
      result = await this.vertex.answer(
        question,
        context,
        conversationContext,
        language,
        true,
      );
    // One source per document, numbered in the order the answer cites them;
    // an answer that found nothing lists no source as its backing.
    const tidy = tidyCitations(normalizeCitations(result.text), citations);
    // Every amount stated must exist in the passages the model was given.
    const answer =
      tidy.text +
      amountWarning(unsupportedAmounts(tidy.text, context), language);
    const id = await this.recordTurn(
      organizationId,
      dossierId,
      userId,
      originalQuestion,
      answer,
      tidy.citations,
      result.model,
      result.usage,
      requestedAt,
    );
    return {
      id,
      answer,
      citations: tidy.citations,
      model: result.model,
      scope: 'DOCUMENT',
    };
  }

  private async answerProductHelp(
    question: string,
    currentPath: string | undefined,
    dossierId: string | undefined,
    matches: ProductHelpMatch[],
    organizationId: string,
    userId: string,
    conversationStartedAt?: string,
    catalog: ProductHelpEntry[] = [],
  ) {
    const requestedAt = new Date();
    const guides = orderedProductHelp(matches, catalog);
    const allCitations: Citation[] = guides.map((entry, index) => ({
      label: `S${index + 1}`,
      chunkId: `product-help:${entry.id}`,
      sourceId: entry.id,
      sourceName: entry.title,
      pageNumber: null,
      kind: 'PRODUCT_HELP',
      path: this.resolveHelpPath(entry.path, currentPath, dossierId),
    }));
    const conversationContext = dossierId
      ? await this.recentConversationContext(
          organizationId,
          dossierId,
          userId,
          conversationStartedAt,
        )
      : undefined;
    const result = await this.vertex.answerProductHelp(
      question,
      buildProductHelpContext(matches, catalog),
      currentPath,
      conversationContext,
      detectQuestionLanguage(question),
    );
    // Show only the guides the answer relies on, not the whole catalog,
    // numbered S1, S2… in the order the answer cites them.
    const { text: answer, citations } = tidyCitations(
      normalizeCitations(result.text),
      allCitations,
      { citedOnly: true },
    );
    const actions: AssistantAction[] = citations
      .slice(0, 2)
      .map((citation) => ({
        label: `Ouvrir « ${citation.sourceName} »`,
        path: citation.path!,
      }));
    const id = dossierId
      ? await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          question,
          answer,
          citations,
          result.model,
          result.usage,
          requestedAt,
        )
      : `product-help:${randomUUID()}`;
    return {
      id,
      answer,
      citations,
      actions,
      model: result.model,
      scope: 'PRODUCT_HELP',
    };
  }

  private async previousTurnWasTeam(
    organizationId: string,
    dossierId: string,
    userId: string,
    conversationStartedAt?: string,
  ) {
    const turns = await this.dataSource.query<
      Array<{ citations: Citation[] | null }>
    >(
      `SELECT citations FROM accounting.ai_chat_turns
       WHERE organization_id = $1 AND dossier_id = $2 AND user_id = $3
         AND ($4::timestamptz IS NULL OR created_at_utc >= $4)
       ORDER BY created_at_utc DESC, id DESC LIMIT 1`,
      [organizationId, dossierId, userId, conversationStartedAt ?? null],
    );
    return wasTeamAnswer(turns[0]?.citations ?? null);
  }

  private async answerTeamQuestion(
    organizationId: string,
    userId: string,
    membership: OrganizationMembership,
    permissions: ReadonlySet<string>,
    question: string,
    dossierId?: string,
    conversationStartedAt?: string,
  ) {
    const requestedAt = new Date();
    const today = requestedAt.toISOString().slice(0, 10);
    const dossier = dossierId
      ? await this.dossiers.getAccessibleEntity(
          organizationId,
          dossierId,
          userId,
        )
      : null;

    const members = permissions.has(PermissionNames.UsersView)
      ? (
          await this.memberships.find({
            where: { organizationId, isActive: true },
            relations: { user: true, role: true },
            order: { user: { fullName: 'ASC' } },
          })
        )
          .filter((item) => item.role.name !== SystemRoleNames.ClientPortal)
          .map((item) => ({ name: item.user.fullName, role: item.role.name }))
      : null;

    const fileTeam =
      dossierId && permissions.has(PermissionNames.DossiersAssign)
        ? (await this.dossiers.getAssignments(organizationId, dossierId))
            .filter((item) => item.isActive)
            .map((item) => ({
              name: item.fullName,
              assignmentRole: item.assignmentRole,
              cabinetRole: item.cabinetRole,
            }))
        : null;

    let openTasks: TeamTaskFact[] | null = null;
    let doneTasks: TeamTaskFact[] | null = null;
    if (this.tasks && permissions.has(PermissionNames.TasksView)) {
      // The Tasks page rules apply: without assign or review rights, a member
      // only sees their own tasks.
      const list = async (status: WorkTaskStatus, dueFrom?: string) =>
        (
          await this.tasks!.listCabinet(
            organizationId,
            userId,
            Object.assign(new TaskQueryDto(), {
              status,
              pageSize: 100,
              ...(dueFrom ? { dueFrom } : {}),
            }),
          )
        ).items;
      const monthAgo = new Date(requestedAt.getTime() - 30 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const [todo, inProgress, review, done] = await Promise.all([
        list(WorkTaskStatus.Todo),
        list(WorkTaskStatus.InProgress),
        list(WorkTaskStatus.ReadyForReview),
        list(WorkTaskStatus.Completed, monthAgo),
      ]);
      openTasks = [...todo, ...inProgress, ...review].sort((left, right) =>
        left.dueOn.localeCompare(right.dueOn),
      );
      doneTasks = done
        .filter(
          (task) =>
            !task.completedAtUtc ||
            new Date(task.completedAtUtc).toISOString().slice(0, 10) >=
              monthAgo,
        )
        .sort((left, right) =>
          String(right.completedAtUtc ?? '').localeCompare(
            String(left.completedAtUtc ?? ''),
          ),
        );
    }

    const monthStart = `${today.slice(0, 7)}-01`;
    const time =
      dossierId &&
      this.productivity &&
      permissions.has(PermissionNames.TimeTrackingView)
        ? {
            from: monthStart,
            to: today,
            entries: (
              await this.productivity.listTimeEntries(
                organizationId,
                dossierId,
                userId,
                Object.assign(new TimeEntryQueryDto(), {
                  from: monthStart,
                  to: today,
                }),
              )
            ).map((entry) => ({
              fullName: entry.fullName,
              workDate: entry.workDate,
              durationMinutes: entry.durationMinutes,
              status: entry.status,
              taskTitle: entry.taskTitle,
              description: entry.description,
            })),
          }
        : null;

    // Fees, employer cost and margin, as the Profitability page shows them:
    // read only when asked, with that page's permission.
    const profitability = !isProfitabilityQuestion(question)
      ? undefined
      : this.productivity && permissions.has(PermissionNames.ProfitabilityView)
        ? await this.profitabilityFacts(
            organizationId,
            userId,
            today,
            dossierId,
          )
        : null;

    const { context, citations } = buildTeamContext({
      today,
      asker: {
        name: membership.user?.fullName ?? 'Utilisateur',
        role: membership.role.name,
      },
      dossier: dossier ? { id: dossier.id, name: dossier.legalName } : null,
      members,
      fileTeam,
      openTasks,
      doneTasks,
      time,
      profitability,
    });
    const conversationContext = dossierId
      ? await this.recentConversationContext(
          organizationId,
          dossierId,
          userId,
          conversationStartedAt,
        )
      : undefined;
    const result = await this.vertex.answerTeamQuestion(
      question,
      context,
      conversationContext,
      detectQuestionLanguage(question),
    );
    const { text: answer, citations: cited } = tidyCitations(
      normalizeCitations(result.text),
      citations,
      { citedOnly: true },
    );
    const id = dossierId
      ? await this.recordTurn(
          organizationId,
          dossierId,
          userId,
          question,
          answer,
          cited,
          result.model,
          result.usage,
          requestedAt,
        )
      : `team:${randomUUID()}`;
    return {
      id,
      answer,
      citations: cited,
      actions: [],
      model: result.model,
      scope: 'TEAM_TASKS',
    };
  }

  /** This month, like the Profitability page, then the year to date. */
  private async profitabilityFacts(
    organizationId: string,
    userId: string,
    today: string,
    dossierId?: string,
  ) {
    const [year, month] = today.split('-').map(Number);
    const monthEnd = new Date(Date.UTC(year, month, 0))
      .toISOString()
      .slice(0, 10);
    const ranges = [
      { from: `${today.slice(0, 7)}-01`, to: monthEnd },
      ...(month > 1 ? [{ from: `${year}-01-01`, to: today }] : []),
    ];
    const results = await Promise.all(
      ranges.map((range) =>
        this.productivity!.profitability(
          organizationId,
          userId,
          Object.assign(new ProfitabilityQueryDto(), range),
        ),
      ),
    );
    type FileRow = Extract<
      (typeof results)[number],
      { basis: unknown }
    >['dossiers'][number];
    return {
      // No accessible file gives an empty result without the basis.
      basis:
        results
          .map((result) => ('basis' in result ? result.basis : null))
          .find(Boolean) ?? null,
      periods: results.map((result) => ({
        from: result.period.from,
        to: result.period.to,
        files: (result.dossiers as FileRow[])
          .filter((file) => !dossierId || file.dossierId === dossierId)
          .map((file) => ({
            name: file.dossierName,
            approvedHours: file.approvedHours,
            billableHours: file.billableHours,
            budgetHours: file.budgetHours,
            estimatedRevenueNet: file.estimatedRevenueNet,
            billedRevenueNet: file.billedRevenueNet,
            collectedRevenueNet: file.collectedRevenueNet,
            allocatedEmployerCost: file.allocatedEmployerCost,
            estimatedMargin: file.estimatedMargin,
            estimatedMarginRate: file.estimatedMarginRate,
            marginOnBilled: file.marginOnBilled,
            missingContractFee: file.missingContractFee,
            missingCostRateCount: file.missingCostRateCount,
            workers: file.workers.map((worker) => ({
              fullName: worker.fullName,
              approvedHours: worker.approvedHours,
              allocatedEmployerCost: worker.allocatedEmployerCost,
              allocatedEstimatedRevenue: worker.allocatedEstimatedRevenue,
              estimatedMargin: worker.estimatedMargin,
            })),
          })),
      })),
    };
  }

  private async recentConversationContext(
    organizationId: string,
    dossierId: string,
    userId: string,
    conversationStartedAt?: string,
  ) {
    const rows = await this.dataSource.query<
      Array<{ question: string; answer: string }>
    >(
      `SELECT question, answer
       FROM accounting.ai_chat_turns
       WHERE organization_id = $1 AND dossier_id = $2 AND user_id = $3
         AND ($4::timestamptz IS NULL OR created_at_utc >= $4)
       ORDER BY created_at_utc DESC, id DESC
       LIMIT 8`,
      [organizationId, dossierId, userId, conversationStartedAt ?? null],
    );
    if (!rows.length) return undefined;
    return rows
      .reverse()
      .map(
        (row, index) =>
          `Tour ${index + 1}\nUtilisateur: ${row.question.slice(0, 1200)}\nAssistant: ${row.answer.slice(0, 1800)}`,
      )
      .join('\n\n');
  }

  private answerScope(model: string) {
    if (model === 'live-financial-readonly-v1') return 'LIVE_FINANCIAL';
    if (
      model === 'deterministic-accounting-v1' ||
      model === 'deterministic-listing-v1'
    )
      return 'ACCOUNTING_CALCULATION';
    if (model === 'clarification-v1') return 'CLARIFICATION';
    return 'DOCUMENT';
  }

  private resolveHelpPath(
    path: string,
    currentPath?: string,
    dossierId?: string,
  ) {
    if (!path.includes(':dossierId')) return path;
    const pathDossierId = currentPath?.match(
      /^\/(?:portail\/)?dossiers\/([^/?]+)/,
    )?.[1];
    const resolvedId = pathDossierId ?? dossierId;
    if (resolvedId) return path.replace(':dossierId', resolvedId);
    return path.startsWith('/portail/') ? '/portail/dossiers' : '/dossiers';
  }

  private async financialSources(
    organizationId: string,
    dossierId: string,
  ): Promise<ApprovedExtractionForIndex[]> {
    const [documents, invoices] = await Promise.all([
      this.approvedExtractions(organizationId, dossierId),
      this.businessInvoiceFinancialSources(organizationId, dossierId),
    ]);
    const unconvertedDocuments = uniqueFinancialDocuments(documents, invoices);
    const invoiceSources: ApprovedExtractionForIndex[] = invoices.map(
      (invoice) => {
        const issueDate = String(invoice.invoice_date);
        const period = /^(\d{4})-(\d{2})/.exec(issueDate);
        return {
          document_id: invoice.id,
          original_name: `Facture ${invoice.number}`,
          category: 'Facture métier',
          period_year: period ? Number(period[1]) : null,
          period_month: period ? Number(period[2]) : null,
          source_kind: 'BUSINESS_INVOICE',
          source_path: `/factures?dossierId=${encodeURIComponent(dossierId)}`,
          normalized_data: {
            document_type: invoice.kind === 'AVOIR' ? 'credit_note' : 'invoice',
            // Purchases and sales are totalled apart.
            business_invoice_type: invoice.type,
            document_number: invoice.number,
            issue_date: issueDate,
            currency: invoice.currency_code,
            subtotal_excl_tax: invoice.net_amount,
            tax_amount: invoice.vat_amount,
            fodec_amount: invoice.fodec_amount,
            stamp_tax: invoice.stamp_duty,
            total_incl_tax: invoice.gross_amount,
            amount_due: invoice.net_payable,
          },
        };
      },
    );
    return [...unconvertedDocuments, ...invoiceSources];
  }

  private businessInvoiceFinancialSources(
    organizationId: string,
    dossierId: string,
  ) {
    return this.dataSource.query<BusinessInvoiceFinancialRow[]>(
      `SELECT id, number, invoice_date::text AS invoice_date, kind, type, third_party_name,
         third_party_tax_identifier, currency_code, net_amount,
         vat_amount, fodec_amount, stamp_duty, gross_amount, net_payable, source_document_id
       FROM accounting.business_invoices
       WHERE organization_id = $1 AND dossier_id = $2
         AND status IN ('VALIDEE', 'COMPTABILISEE')
       ORDER BY invoice_date DESC, created_at_utc DESC`,
      [organizationId, dossierId],
    );
  }

  private async recordTurn(
    organizationId: string,
    dossierId: string,
    userId: string,
    question: string,
    answer: string,
    citations: Citation[],
    model: string,
    usage: Record<string, unknown> | null,
    requestedAt: Date,
  ) {
    const inserted = await this.dataSource.query<Array<{ id: string }>>(
      `
        INSERT INTO accounting.ai_chat_turns (
          organization_id, dossier_id, user_id, question, answer,
          citations, model_name, usage, created_at_utc
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9)
        RETURNING id
      `,
      [
        organizationId,
        dossierId,
        userId,
        question,
        answer,
        JSON.stringify(citations),
        model,
        usage ? JSON.stringify(usage) : null,
        requestedAt,
      ],
    );
    return inserted[0].id;
  }

  private async insertChunk(
    queryRunner: QueryRunner,
    organizationId: string,
    dossierId: string,
    item: {
      row: ApprovedExtractionForIndex;
      index: number;
      chunk: AccountingKnowledgeChunk;
      content: string;
      contentHash: string;
      embedding: number[];
    },
  ) {
    const metadata = item.chunk.metadata;
    await queryRunner.query(
      `
        INSERT INTO accounting.ai_knowledge_chunks (
          organization_id, dossier_id, source_type, source_id, source_name,
          chunk_index, content, content_hash, metadata, embedding
        ) VALUES ($1, $2, 'REVIEWED_EXTRACTION', $3, $4, $5, $6, $7,
          $8::jsonb, $9::vector)
        ON CONFLICT (organization_id, dossier_id, source_type, source_id, chunk_index)
        DO UPDATE SET content = EXCLUDED.content,
          content_hash = EXCLUDED.content_hash,
          metadata = EXCLUDED.metadata,
          embedding = EXCLUDED.embedding,
          updated_at_utc = now()
      `,
      [
        organizationId,
        dossierId,
        item.row.document_id,
        item.row.original_name,
        item.index,
        item.content,
        item.contentHash,
        JSON.stringify(metadata),
        this.vector(item.embedding),
      ],
    );
  }

  private removeReplacedDocumentChunks(
    queryRunner: QueryRunner,
    organizationId: string,
    dossierId: string,
    documentId: string,
  ) {
    return queryRunner.query(
      `WITH RECURSIVE ancestors AS (
         SELECT replaces_document_id AS id
         FROM accounting.accounting_documents WHERE id = $3
         UNION ALL
         SELECT document.replaces_document_id
         FROM accounting.accounting_documents document
         INNER JOIN ancestors ON document.id = ancestors.id
         WHERE document.replaces_document_id IS NOT NULL
       )
       DELETE FROM accounting.ai_knowledge_chunks chunk
       WHERE chunk.organization_id = $1 AND chunk.dossier_id = $2
         AND chunk.source_type = 'REVIEWED_EXTRACTION'
         AND chunk.source_id IN (
           SELECT id::text FROM ancestors WHERE id IS NOT NULL
         )`,
      [organizationId, dossierId, documentId],
    );
  }

  /**
   * Hybrid search over the approved chunks of one dossier. Four rankings are
   * fused with reciprocal rank fusion: meaning (embeddings), French words
   * (stemmed, accents ignored, any word may match), exact codes such as
   * document numbers, and fuzzy words that survive typos.
   */
  private retrieveCandidates(
    organizationId: string,
    dossierId: string,
    retrievalText: string,
    queryVector: string,
    sourceId: string | undefined,
    analysis: QueryAnalysis,
    filters: RetrievalFilters,
  ) {
    return this.dataSource.query<KnowledgeChunkRow[]>(
      `
        WITH queries AS (
          SELECT
            replace(plainto_tsquery('french', accounting.immutable_unaccent($3::text))::text, ' & ', ' | ')::tsquery AS words,
            CASE WHEN cardinality($6::text[]) = 0 THEN NULL
              ELSE replace(plainto_tsquery('simple', array_to_string($6::text[], ' '))::text, ' & ', ' | ')::tsquery
            END AS codes
        ),
        scored AS (
          SELECT chunk.id, chunk.source_id, chunk.source_name, chunk.page_number, chunk.content, chunk.metadata,
            job.normalized_data -> '_evidence' AS evidence,
            embedding <=> $4::vector AS distance,
            ts_rank_cd(chunk.search_vector_fr, queries.words, 32) AS text_score,
            CASE WHEN queries.codes IS NULL THEN 0
              ELSE ts_rank_cd(chunk.search_vector, queries.codes, 32)
            END AS code_score
          FROM accounting.ai_knowledge_chunks chunk
          CROSS JOIN queries
          INNER JOIN accounting.accounting_documents document
            ON document.id::text = chunk.source_id
            AND document.organization_id = chunk.organization_id
            AND document.dossier_id = chunk.dossier_id
          INNER JOIN accounting.document_extraction_jobs job ON job.document_id = document.id
            AND job.organization_id = chunk.organization_id AND job.dossier_id = chunk.dossier_id
          WHERE chunk.organization_id = $1 AND chunk.dossier_id = $2
            AND document.deleted_at_utc IS NULL AND job.status = 'VALIDEE'
            AND chunk.source_type = 'REVIEWED_EXTRACTION'
            AND job.normalized_data IS NOT NULL
            AND ($5::text IS NULL OR chunk.source_id = $5)
            AND ($8::int IS NULL OR document.period_year = $8)
            AND ($9::int IS NULL OR document.period_month = $9)
            AND ($10::text IS NULL OR document.category = $10)
        ),
        vector_ranked AS (
          SELECT id, row_number() OVER (ORDER BY distance ASC) AS rank
          FROM scored ORDER BY distance ASC LIMIT 20
        ),
        text_ranked AS (
          SELECT id, row_number() OVER (ORDER BY text_score DESC) AS rank
          FROM scored WHERE text_score > 0 ORDER BY text_score DESC LIMIT 20
        ),
        code_ranked AS (
          SELECT id, row_number() OVER (ORDER BY code_score DESC) AS rank
          FROM scored WHERE code_score > 0 ORDER BY code_score DESC LIMIT 20
        ),
        -- Typo-tolerant matching is costly per chunk, so it only re-scores the
        -- best candidates by meaning and by words (any one correct word is enough
        -- to be a candidate) instead of the whole dossier.
        fuzzy_pool AS (
          SELECT id FROM (SELECT id FROM scored ORDER BY distance ASC LIMIT 60) by_meaning
          UNION
          SELECT id FROM (
            SELECT id FROM scored WHERE text_score > 0 ORDER BY text_score DESC LIMIT 60
          ) by_words
        ),
        fuzzy_scored AS (
          SELECT scored.id, COALESCE((
            SELECT sum(similarity) FROM (
              SELECT word_similarity(
                term,
                accounting.immutable_unaccent(lower(scored.source_name || ' ' || scored.content))
              ) AS similarity
              FROM unnest($7::text[]) term
            ) terms WHERE similarity >= 0.6
          ), 0) AS fuzzy_score
          FROM scored INNER JOIN fuzzy_pool ON fuzzy_pool.id = scored.id
          WHERE cardinality($7::text[]) > 0
        ),
        fuzzy_ranked AS (
          SELECT id, row_number() OVER (ORDER BY fuzzy_score DESC) AS rank
          FROM fuzzy_scored WHERE fuzzy_score > 0 ORDER BY fuzzy_score DESC LIMIT 20
        ),
        fused AS (
          SELECT id, SUM(score) AS relevance_score
          FROM (
            SELECT id, 1.0 / (60 + rank) AS score FROM vector_ranked
            UNION ALL
            SELECT id, 1.0 / (60 + rank) AS score FROM text_ranked
            UNION ALL
            SELECT id, 1.0 / (60 + rank) AS score FROM code_ranked
            UNION ALL
            SELECT id, 1.0 / (60 + rank) AS score FROM fuzzy_ranked
          ) ranked
          GROUP BY id
        )
        SELECT scored.*, COALESCE(fuzzy_scored.fuzzy_score, 0) AS fuzzy_score,
          fused.relevance_score
        FROM fused INNER JOIN scored ON scored.id = fused.id
        LEFT JOIN fuzzy_scored ON fuzzy_scored.id = fused.id
        ORDER BY fused.relevance_score DESC, scored.distance ASC
        LIMIT $11
      `,
      [
        organizationId,
        dossierId,
        // English questions also search with the French words they stand for.
        withFrenchSearchHints(retrievalText),
        queryVector,
        sourceId ?? null,
        analysis.codes,
        analysis.terms,
        filters.year,
        filters.month,
        filters.category,
        CANDIDATE_POOL,
      ],
    );
  }

  /**
   * Picks the chunks the answer model reads: reranked by Vertex AI when it is
   * switched on and answers in time, otherwise in hybrid-search order; then at
   * most a few chunks per document so several documents can be compared.
   */
  private async selectContext(
    retrievalText: string,
    pool: KnowledgeChunkRow[],
    pinnedToOneDocument: boolean,
    dossier?: { organizationId: string; dossierId: string },
  ) {
    let ordered = pool;
    const scores = this.reranker
      ? await this.reranker.rerank(
          retrievalText,
          pool.map((chunk) => ({
            id: chunk.id,
            title: chunk.source_name,
            content: chunk.content,
          })),
          pool.length,
        )
      : null;
    if (scores) {
      const minimum = Number(
        this.config.get<string>('RAG_RERANK_MIN_SCORE') ?? '',
      );
      if (
        Number.isFinite(minimum) &&
        minimum > 0 &&
        scores[0].score < minimum
      ) {
        throw new BadRequestException(
          'Les sources validées ne permettent pas de répondre avec suffisamment de confiance.',
        );
      }
      const byId = new Map(pool.map((chunk) => [chunk.id, chunk]));
      const reranked = scores.map((score) => byId.get(score.id)!);
      const seen = new Set(reranked.map((chunk) => chunk.id));
      // Chunks the ranker did not return keep their hybrid order at the end.
      ordered = [...reranked, ...pool.filter((chunk) => !seen.has(chunk.id))];
    }
    if (!pinnedToOneDocument && ordered.length > 1 && dossier) {
      // When one document dominates the top results, the answer is usually
      // somewhere in that document: read all of it (an invoice is 3-6
      // passages) instead of only the passages that happened to rank well.
      const best = ordered[0].source_id;
      const dominant =
        ordered.slice(0, 3).filter((chunk) => chunk.source_id === best)
          .length >= 2;
      if (dominant) {
        const whole = await this.documentChunks(
          dossier.organizationId,
          dossier.dossierId,
          best,
        );
        if (whole.length) {
          const wholeIds = new Set(whole.map((chunk) => chunk.id));
          const others = ordered.filter(
            (chunk) => chunk.source_id !== best && !wholeIds.has(chunk.id),
          );
          return [
            ...whole,
            ...diversify(
              others,
              Math.max(0, CONTEXT_CHUNKS - whole.length),
              CHUNKS_PER_DOCUMENT,
            ),
          ];
        }
      }
    }
    return diversify(
      ordered,
      CONTEXT_CHUNKS,
      pinnedToOneDocument ? CONTEXT_CHUNKS : CHUNKS_PER_DOCUMENT,
      pinnedToOneDocument ? CONTEXT_CHUNKS : BEST_DOCUMENT_CHUNKS,
    );
  }

  /** Names of the validated documents, to recognise "test 5" or "scan.pdf". */
  private validatedDocumentNames(organizationId: string, dossierId: string) {
    return this.dataSource.query<NamedDocument[]>(
      `SELECT document.id::text AS id, document.original_name
       FROM accounting.accounting_documents document
       INNER JOIN accounting.document_extraction_jobs job
         ON job.document_id = document.id
       WHERE document.organization_id = $1 AND document.dossier_id = $2
         AND document.deleted_at_utc IS NULL AND job.status = 'VALIDEE'
         AND job.normalized_data IS NOT NULL
       ORDER BY document.original_name
       LIMIT 2000`,
      [organizationId, dossierId],
    );
  }

  /** Every passage of one approved document, in reading order. */
  private documentChunks(
    organizationId: string,
    dossierId: string,
    sourceId: string,
  ) {
    return this.dataSource.query<KnowledgeChunkRow[]>(
      `
        SELECT chunk.id, chunk.source_id, chunk.source_name, chunk.page_number,
          chunk.content, chunk.metadata,
          job.normalized_data -> '_evidence' AS evidence,
          0 AS distance, 0 AS text_score, 0 AS relevance_score
        FROM accounting.ai_knowledge_chunks chunk
        INNER JOIN accounting.accounting_documents document
          ON document.id::text = chunk.source_id
          AND document.organization_id = chunk.organization_id
          AND document.dossier_id = chunk.dossier_id
        INNER JOIN accounting.document_extraction_jobs job ON job.document_id = document.id
        WHERE chunk.organization_id = $1 AND chunk.dossier_id = $2
          AND chunk.source_id = $3
          AND chunk.source_type = 'REVIEWED_EXTRACTION'
          AND document.deleted_at_utc IS NULL AND job.status = 'VALIDEE'
        ORDER BY chunk.chunk_index
        LIMIT $4
      `,
      [organizationId, dossierId, sourceId, WHOLE_DOCUMENT_CHUNKS],
    );
  }

  private approvedExtractions(
    organizationId: string,
    dossierId: string,
    documentId: string | null = null,
  ) {
    return this.dataSource.query<ApprovedExtractionForIndex[]>(
      `
        SELECT job.document_id, document.original_name, document.category,
          document.period_year, document.period_month, job.normalized_data
        FROM accounting.document_extraction_jobs job
        INNER JOIN accounting.accounting_documents document
          ON document.id = job.document_id
        WHERE job.organization_id = $1
          AND job.dossier_id = $2
          AND job.status = 'VALIDEE'
          AND job.normalized_data IS NOT NULL
          AND document.deleted_at_utc IS NULL
          AND ($3::uuid IS NULL OR document.id = $3)
          AND NOT EXISTS (
            WITH RECURSIVE replacements AS (
              SELECT replacement.id, replacement.deleted_at_utc
              FROM accounting.accounting_documents replacement
              WHERE replacement.replaces_document_id = document.id
              UNION ALL
              SELECT replacement.id, replacement.deleted_at_utc
              FROM accounting.accounting_documents replacement
              INNER JOIN replacements previous
                ON replacement.replaces_document_id = previous.id
            )
            SELECT 1
            FROM replacements
            INNER JOIN accounting.document_extraction_jobs replacement_job
              ON replacement_job.document_id = replacements.id
            WHERE replacements.deleted_at_utc IS NULL
              AND replacement_job.status = 'VALIDEE'
              AND replacement_job.normalized_data IS NOT NULL
          )
        ORDER BY job.reviewed_at_utc DESC NULLS LAST, job.created_at_utc DESC
      `,
      [organizationId, dossierId, documentId],
    );
  }

  private vector(values: number[]) {
    if (values.length !== this.embeddingDimensions) {
      throw new ServiceUnavailableException(
        `Dimension d’embedding invalide: ${values.length}, attendu ${this.embeddingDimensions}.`,
      );
    }
    if (!values.every(Number.isFinite)) {
      throw new ServiceUnavailableException(
        'Vertex AI a retourné un vecteur invalide.',
      );
    }
    return `[${values.join(',')}]`;
  }

  private ensureEnabled() {
    if (
      (this.config.get<string>('AI_ASSISTANT_ENABLED') ?? 'false') !== 'true'
    ) {
      throw new ServiceUnavailableException(
        'L’assistant Fiscora n’est pas activé.',
      );
    }
  }
}
