import { ConflictException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import {
  AnnualTaxFiling,
  DossierTaxRegime,
  FiscalParameterCode,
  TaxLossCarryforward,
} from '../database/entities';
import type { DossiersService } from '../dossiers/dossiers.service';
import type { FiscalSettingsService } from '../fiscal-settings/fiscal-settings.service';
import { AnnualTaxService } from './annual-tax.service';

const PARAMETERS: Partial<Record<FiscalParameterCode, string>> = {
  [FiscalParameterCode.IsTauxStandard]: '0.15000',
  [FiscalParameterCode.IsMinimumTaux]: '0.00200',
  [FiscalParameterCode.IsMinimumPlancher]: '500.000',
  [FiscalParameterCode.ForfaitaireSeuilBas]: '40000.000',
  [FiscalParameterCode.ForfaitaireMontantBas]: '150.000',
  [FiscalParameterCode.ForfaitaireSeuilHaut]: '100000.000',
  [FiscalParameterCode.ForfaitaireMontantHaut]: '250.000',
};

function setup(options: {
  revenue: string;
  expenses: string;
  withholding?: string;
  carryforwards?: Array<Partial<TaxLossCarryforward>>;
  taxRegime?: DossierTaxRegime;
  alreadyFinalized?: boolean;
}) {
  const created: Array<{ entity: unknown; data: Record<string, unknown> }> = [];
  const manager = {
    create: (entity: unknown, data: Record<string, unknown>) => {
      created.push({ entity, data });
      return data;
    },
    save: jest.fn(() => Promise.resolve()),
    getRepository: () => ({
      createQueryBuilder: () => {
        const builder = {
          where: () => builder,
          andWhere: () => builder,
          orderBy: () => builder,
          getMany: () => Promise.resolve(options.carryforwards ?? []),
        };
        return builder;
      },
    }),
  };
  const dataSource = {
    manager,
    transaction: (work: (m: typeof manager) => unknown) => work(manager),
    query: jest.fn((sql: string) =>
      Promise.resolve(
        sql.includes('withholding_amount')
          ? [{ total: options.withholding ?? '0' }]
          : [{ revenue: options.revenue, expenses: options.expenses }],
      ),
    ),
  } as unknown as DataSource;
  const dossiers = {
    getAccessibleEntity: jest.fn().mockResolvedValue({
      id: 'dos',
      legalName: 'MEDINA DISTRIBUTION SARL',
      taxIdentifier: '1234567/A/M/000',
      rneNumber: 'B123',
      legalForm: 'SARL',
      taxRegime: options.taxRegime ?? DossierTaxRegime.Real,
      activitySector: 'Commerce',
      isTotallyExporting: false,
      fiscalYearStartMonth: 1,
      fiscalYearStartDay: 1,
    }),
  } as unknown as DossiersService;
  const fiscalSettings = {
    resolveParameter: jest.fn((_org: string, code: FiscalParameterCode) =>
      Promise.resolve(
        PARAMETERS[code] ? { code, value: PARAMETERS[code] } : null,
      ),
    ),
  } as unknown as FiscalSettingsService;
  const filings = {
    existsBy: jest.fn().mockResolvedValue(options.alreadyFinalized ?? false),
  } as unknown as Repository<AnnualTaxFiling>;
  const service = new AnnualTaxService(
    dataSource,
    {} as Repository<TaxLossCarryforward>,
    filings,
    dossiers,
    fiscalSettings,
  );
  return { service, manager, created };
}

describe('AnnualTaxService annual corporate tax draft', () => {
  it('derives the taxable result, applies the loss carry-forward and deducts the credits', async () => {
    const { service } = setup({
      revenue: '200000.000',
      expenses: '150000.000',
      withholding: '150.000',
      carryforwards: [{ remainingAmount: '10000.000' }],
    });

    const report = await service.calculate('org', 'dos', 'user', 2026, {
      reintegrations: [{ label: 'Amendes', amount: '2000.000' }],
      deductions: [{ label: 'Dividendes reçus', amount: '1000.000' }],
      acomptesVerses: '1000.000',
    });

    expect(report.period).toEqual({
      year: 2026,
      startsOn: '2026-01-01',
      endsOn: '2026-12-31',
    });
    expect(report.accounting.accountingResult).toBe('50000.000');
    expect(report.fiscal).toMatchObject({
      regime: 'IS',
      fiscalResultBeforeCarryforward: '51000.000',
      carryforwardApplied: '10000.000',
      fiscalResult: '41000.000',
      corporateTaxRate: '0.15000',
      grossCorporateTax: '6150.000',
      minimumTax: '500.000',
      baseTax: '6150.000',
      netTaxDue: '5000.000',
    });
    expect(report.regularisation).toMatchObject({
      retenueALaSourceSubie: '150.000',
      sens: 'DU',
    });
    // Three provisional instalments of 30 % in the following year.
    expect(
      report.installments.map((item) => [item.dueOn, item.amount]),
    ).toEqual([
      ['2027-06-25', '1500.000'],
      ['2027-09-25', '1500.000'],
      ['2027-12-25', '1500.000'],
    ]);
  });

  it('keeps the minimum tax when the corporate tax is lower', async () => {
    const { service } = setup({
      revenue: '300000.000',
      expenses: '298000.000',
    });

    const report = await service.calculate('org', 'dos', 'user', 2026);

    // 2,000 x 15 % = 300 < max(300,000 x 0.2 %, 500) = 600.
    expect(report.fiscal).toMatchObject({
      grossCorporateTax: '300.000',
      minimumTax: '600.000',
      baseTax: '600.000',
      netTaxDue: '600.000',
    });
  });

  it('records a deficit as a four-year carry-forward when the year is finalized', async () => {
    const { service, manager, created } = setup({
      revenue: '100000.000',
      expenses: '130000.000',
    });

    const report = await service.finalize('org', 'dos', 'user', 2026);

    expect(report.fiscal).toMatchObject({
      fiscalResult: '-30000.000',
      grossCorporateTax: '0.000',
      netTaxDue: '500.000',
    });
    expect(created).toEqual(
      expect.arrayContaining([
        {
          entity: TaxLossCarryforward,
          data: expect.objectContaining({
            originYear: 2026,
            originalAmount: '30000.000',
            remainingAmount: '30000.000',
            expiresAfterYear: 2030,
          }) as unknown,
        },
        {
          entity: AnnualTaxFiling,
          data: expect.objectContaining({
            periodYear: 2026,
            netTaxDue: '500.000',
            finalizedByUserId: 'user',
          }) as unknown,
        },
      ]),
    );
    expect(manager.save).toHaveBeenCalledTimes(2);
  });

  it('consumes the oldest carry-forward first when the year is finalized', async () => {
    const older = { remainingAmount: '4000.000' } as TaxLossCarryforward;
    const newer = { remainingAmount: '9000.000' } as TaxLossCarryforward;
    const { service } = setup({
      revenue: '50000.000',
      expenses: '40000.000',
      carryforwards: [older, newer],
    });

    const report = await service.finalize('org', 'dos', 'user', 2026);

    expect(report.fiscal.carryforwardApplied).toBe('10000.000');
    expect(older.remainingAmount).toBe('0.000');
    expect(newer.remainingAmount).toBe('3000.000');
  });

  it('refuses to finalize the same year twice', async () => {
    const { service } = setup({
      revenue: '0',
      expenses: '0',
      alreadyFinalized: true,
    });
    await expect(
      service.finalize('org', 'dos', 'user', 2026),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('applies the flat-rate amounts and warns above the regime ceiling', async () => {
    const eligible = setup({
      revenue: '60000.000',
      expenses: '20000.000',
      taxRegime: DossierTaxRegime.FlatRate,
    });
    const report = await eligible.service.calculate('org', 'dos', 'user', 2026);
    expect(report.fiscal).toMatchObject({
      regime: 'FORFAITAIRE',
      grossCorporateTax: '0.000',
      forfaitaireTax: '250.000',
      netTaxDue: '250.000',
    });

    const above = setup({
      revenue: '120000.000',
      expenses: '20000.000',
      taxRegime: DossierTaxRegime.FlatRate,
    });
    const aboveReport = await above.service.calculate(
      'org',
      'dos',
      'user',
      2026,
    );
    expect(aboveReport.fiscal.forfaitaireTax).toBe('0.000');
    expect(aboveReport.warning).toContain('plafond du régime forfaitaire');
  });
});
