import { ConflictException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import {
  Employee,
  FiscalParameterCode,
  PayrollRun,
  PayrollRunStatus,
} from '../database/entities';
import type { DossiersService } from '../dossiers/dossiers.service';
import type { FiscalSettingsService } from '../fiscal-settings/fiscal-settings.service';
import { PayrollService } from './payroll.service';

type Saved = Record<string, unknown>;

function employee(overrides: Partial<Employee>): Employee {
  return {
    id: 'emp',
    fullName: 'Salarié',
    grossSalary: '1000.000',
    hireDate: '2025-01-01',
    isHigherEducationGraduate: false,
    employerSupportEligible: false,
    employerSupportStartDate: null,
    ...overrides,
  } as Employee;
}

function setup(staff: Employee[], existing = false) {
  const saved: { run?: Saved; lines?: Saved[] } = {};
  const manager = {
    create: (_entity: unknown, data: Saved) => ({ ...data }),
    save: jest.fn((value: Saved | Saved[]) => {
      if (Array.isArray(value)) saved.lines = value;
      else saved.run = { ...value, id: 'run-1' };
      return Promise.resolve(Array.isArray(value) ? value : saved.run);
    }),
    findOneOrFail: jest.fn(() =>
      Promise.resolve({ ...saved.run, lines: saved.lines }),
    ),
  };
  const dataSource = {
    transaction: (work: (m: typeof manager) => unknown) => work(manager),
  } as unknown as DataSource;
  const employees = {
    find: jest.fn().mockResolvedValue(staff),
  } as unknown as Repository<Employee>;
  const runs = {
    existsBy: jest.fn().mockResolvedValue(existing),
    findOneBy: jest.fn(),
    save: jest.fn((run: PayrollRun) => Promise.resolve(run)),
  };
  const dossiers = {
    getAccessibleEntity: jest.fn().mockResolvedValue({}),
  } as unknown as DossiersService;
  const fiscalSettings = {
    resolveParameter: jest.fn((_org: string, code: FiscalParameterCode) =>
      Promise.resolve({
        code,
        value:
          code === FiscalParameterCode.CnssEmployeeRsna ? '0.09180' : '0.16570',
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        sourceLabel: 'CNSS',
        sourceUrl: null,
      }),
    ),
    annualIncomeTax: jest.fn().mockResolvedValue({
      amount: 3000000n,
      brackets: [],
    }),
  };
  const service = new PayrollService(
    dataSource,
    employees,
    runs as unknown as Repository<PayrollRun>,
    dossiers,
    fiscalSettings as unknown as FiscalSettingsService,
  );
  return { service, saved, runs, fiscalSettings };
}

describe('PayrollService payroll run', () => {
  it('computes CNSS, income tax, net pay and employer cost for each employee', async () => {
    const { service, saved } = setup([
      employee({ id: 'a', fullName: 'Amel', grossSalary: '2000.000' }),
      employee({
        id: 'b',
        fullName: 'Bilel',
        grossSalary: '1500.000',
        isHigherEducationGraduate: true,
        employerSupportEligible: true,
        employerSupportStartDate: '2026-01-01',
      }),
    ]);

    await service.generate('org', 'dos', 'user', {
      periodYear: 2026,
      periodMonth: 9,
      employeeRate: '0.0918',
      employerRate: '0.1657',
      incomeTaxRate: '0.2',
    });

    expect(saved.lines).toEqual([
      expect.objectContaining({
        employeeId: 'a',
        grossSalary: '2000.000',
        employeeCnss: '183.600',
        incomeTax: '363.280',
        netSalary: '1453.120',
        employerCnssGross: '331.400',
        employerSupportRate: '0.00000',
        employerCnss: '331.400',
      }),
      // First year of the 2026 employer-contribution support: fully covered.
      expect.objectContaining({
        employeeId: 'b',
        employeeCnss: '137.700',
        incomeTax: '272.460',
        netSalary: '1089.840',
        employerCnssGross: '248.550',
        employerSupportRate: '1.00000',
        employerSupportAmount: '248.550',
        employerCnss: '0.000',
      }),
    ]);
    expect(saved.run).toMatchObject({
      status: PayrollRunStatus.Draft,
      totalGross: '3500.000',
      totalNet: '2542.960',
      totalEmployerCost: '3831.400',
      totalEmployerSupport: '248.550',
    });
  });

  it('applies the annual progressive scale and the configured CNSS rates by default', async () => {
    const { service, saved, fiscalSettings } = setup([
      employee({ id: 'a', grossSalary: '2000.000' }),
    ]);

    await service.generate('org', 'dos', 'user', {
      periodYear: 2026,
      periodMonth: 9,
    });

    // Taxable 1,816.400 per month is annualized before the scale is applied.
    expect(fiscalSettings.annualIncomeTax).toHaveBeenCalledWith(
      'org',
      21796800n,
      '2026-09-30',
    );
    expect(saved.lines?.[0]).toMatchObject({
      incomeTax: '250.000',
      netSalary: '1566.400',
    });
    expect(saved.run).toMatchObject({
      employeeRate: '0.09180',
      employerRate: '0.16570',
      parameterSnapshot: expect.objectContaining({
        incomeTax: { method: 'BAREME_PROGRESSIF_ANNUALISE', brackets: [] },
      }) as unknown,
    });
  });

  it('reduces the employer support by one step for each completed year', async () => {
    const { service, saved } = setup([
      employee({
        id: 'b',
        grossSalary: '1000.000',
        isHigherEducationGraduate: true,
        employerSupportEligible: true,
        employerSupportStartDate: '2026-01-01',
      }),
    ]);

    await service.generate('org', 'dos', 'user', {
      periodYear: 2028,
      periodMonth: 3,
      employeeRate: '0.0918',
      employerRate: '0.1657',
      incomeTaxRate: '0.2',
    });

    // Two completed years since January 2026: 60 % support.
    expect(saved.lines?.[0]).toMatchObject({
      employerSupportRate: '0.60000',
      employerCnssGross: '165.700',
      employerSupportAmount: '99.420',
      employerCnss: '66.280',
    });
  });

  it('refuses a second run for the same period', async () => {
    const { service } = setup([employee({})], true);
    await expect(
      service.generate('org', 'dos', 'user', {
        periodYear: 2026,
        periodMonth: 9,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('validates a draft run once and refuses to validate it again', async () => {
    const { service, runs } = setup([]);
    const run = { id: 'run-1', status: PayrollRunStatus.Draft } as PayrollRun;
    runs.findOneBy.mockResolvedValue(run);

    await expect(
      service.validate('org', 'dos', 'run-1', 'user'),
    ).resolves.toMatchObject({ status: PayrollRunStatus.Validated });
    await expect(
      service.validate('org', 'dos', 'run-1', 'user'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
