import type { Repository } from 'typeorm';
import {
  ClientDossier,
  FiscalParameterCode,
  JournalEntryStatus,
} from '../database/entities';
import type { DossiersService } from '../dossiers/dossiers.service';
import { QualityAssuranceService } from './quality-assurance.service';

type Signals = Partial<{
  missing: number;
  unprocessed: number;
  notScanned: number;
  infected: number;
  overdueTasks: number;
  overdueObligations: number;
  draftEntries: number;
  pendingEntries: number;
  rejectedEntries: number;
  imbalancedEntries: number;
  unmatchedBank: number;
  unpostedInvoices: number;
  openDeclarations: number;
  activeEmployees: number;
  validatedPayroll: number;
}>;

const COMPLETE_DOSSIER = {
  taxIdentifier: '1234567/A/M/000',
  rneNumber: 'B123',
  activitySector: 'Commerce',
  employeeCount: 0,
  cnssEmployerNumber: null,
};

function setup(
  dossiers: Record<string, Partial<ClientDossier>>,
  signals: Record<string, Signals>,
) {
  const value = (dossierId: string, key: keyof Signals) =>
    Promise.resolve(signals[dossierId]?.[key] ?? 0);
  const counter = (pick: (where: Record<string, unknown>) => keyof Signals) =>
    ({
      count: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        value(where.dossierId as string, pick(where)),
      ),
    }) as never;

  const entries = {
    count: jest.fn(({ where }: { where: Record<string, unknown> }) =>
      value(
        where.dossierId as string,
        where.status === JournalEntryStatus.Draft
          ? 'draftEntries'
          : where.status === JournalEntryStatus.PendingReview
            ? 'pendingEntries'
            : 'rejectedEntries',
      ),
    ),
    createQueryBuilder: () => {
      let dossierId = '';
      const builder = {
        where: () => builder,
        andWhere: (_sql: string, params?: { dossierId?: string }) => {
          if (params?.dossierId) dossierId = params.dossierId;
          return builder;
        },
        getCount: () => value(dossierId, 'imbalancedEntries'),
      };
      return builder;
    },
  };
  const service = new QualityAssuranceService(
    {
      getAccessibleEntity: jest.fn((_org: string, id: string) =>
        Promise.resolve({ id, legalName: dossiers[id].legalName }),
      ),
      list: jest.fn().mockResolvedValue({
        items: Object.entries(dossiers).map(([id, dossier]) => ({
          id,
          legalName: dossier.legalName,
        })),
      }),
    } as unknown as DossiersService,
    {
      findOneBy: jest.fn(({ id }: { id: string }) =>
        Promise.resolve(dossiers[id]),
      ),
    } as unknown as Repository<ClientDossier>,
    counter((where) =>
      where.processingStatus
        ? 'unprocessed'
        : typeof where.malwareScanStatus === 'string'
          ? 'infected'
          : 'notScanned',
    ),
    counter(() => 'missing'),
    counter(() => 'overdueTasks'),
    counter(() => 'overdueObligations'),
    entries as never,
    counter(() => 'unmatchedBank'),
    {
      // Every fiscal parameter is configured for the current period.
      count: jest
        .fn()
        .mockResolvedValue(Object.values(FiscalParameterCode).length),
    } as never,
    counter(() => 'openDeclarations'),
    counter(() => 'unpostedInvoices'),
    counter(() => 'activeEmployees'),
    counter(() => 'validatedPayroll'),
  );
  return service;
}

describe('QualityAssuranceService dossier quality review', () => {
  it('gives a complete, up-to-date dossier a score of 100 without findings', async () => {
    const service = setup(
      { clean: { ...COMPLETE_DOSSIER, legalName: 'CLEAN SARL' } },
      {},
    );

    const report = await service.getDossierReport('org', 'clean', 'user');

    expect(report.findings).toEqual([]);
    expect(report.score).toBe(100);
  });

  it('reports overdue tasks, unmatched bank lines, entries awaiting review and payroll gaps', async () => {
    const service = setup(
      {
        late: {
          ...COMPLETE_DOSSIER,
          legalName: 'LATE SARL',
          employeeCount: 3,
          cnssEmployerNumber: null,
        },
      },
      {
        late: { overdueTasks: 2, unmatchedBank: 3, pendingEntries: 1 },
      },
    );

    const report = await service.getDossierReport('org', 'late', 'user');

    expect(
      report.findings.map((finding) => [
        finding.code,
        finding.severity,
        finding.count,
      ]),
    ).toEqual([
      ['DOSSIER_CNSS_MISSING', 'BLOCKER', undefined],
      ['TASKS_OVERDUE', 'BLOCKER', 2],
      ['ACCOUNTING_PENDING_REVIEW', 'WARNING', 1],
      ['BANK_UNMATCHED_TRANSACTIONS', 'WARNING', 3],
      ['PAYROLL_EMPLOYEE_REGISTER_EMPTY', 'WARNING', undefined],
    ]);
    // 100 - 2 blockers x 18 - 3 warnings x 8.
    expect(report.counts).toEqual({ BLOCKER: 2, WARNING: 3, INFO: 0 });
    expect(report.score).toBe(40);
  });

  it('treats infected documents and unbalanced entries as blockers', async () => {
    const service = setup(
      { risky: { ...COMPLETE_DOSSIER, legalName: 'RISKY SARL' } },
      { risky: { infected: 1, imbalancedEntries: 2, notScanned: 4 } },
    );

    const report = await service.getDossierReport('org', 'risky', 'user');

    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'DOCUMENT_MALWARE_DETECTED',
          severity: 'BLOCKER',
          count: 1,
        }),
        expect.objectContaining({
          code: 'ACCOUNTING_IMBALANCED_ENTRIES',
          severity: 'BLOCKER',
          count: 2,
        }),
        expect.objectContaining({
          code: 'DOCUMENTS_SCAN_PENDING',
          severity: 'INFO',
          count: 4,
        }),
      ]),
    );
    expect(report.score).toBe(100 - 2 * 18 - 2);
  });

  it('lists the cabinet dossiers from the weakest score and averages them', async () => {
    const service = setup(
      {
        clean: { ...COMPLETE_DOSSIER, legalName: 'CLEAN SARL' },
        late: { ...COMPLETE_DOSSIER, legalName: 'LATE SARL' },
      },
      { late: { overdueObligations: 1, unpostedInvoices: 2 } },
    );

    const summary = await service.getSummary('org', 'user');

    expect(summary.dossiers.map((report) => report.dossier.legalName)).toEqual([
      'LATE SARL',
      'CLEAN SARL',
    ]);
    // LATE: 100 - 18 - 8 = 74; average of 74 and 100.
    expect(summary.totals).toEqual({
      dossiersChecked: 2,
      averageScore: 87,
      BLOCKER: 1,
      WARNING: 1,
      INFO: 0,
    });
  });
});
