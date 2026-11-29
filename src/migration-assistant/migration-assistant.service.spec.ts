import { BadRequestException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import {
  AccountingJournal,
  JournalEntry,
  JournalEntryLine,
  LedgerAccount,
  LedgerAccountType,
  NormalBalance,
  ThirdParty,
} from '../database/entities';
import type { DossiersService } from '../dossiers/dossiers.service';
import { MigrationImportKind } from './dto';
import { MigrationAssistantService } from './migration-assistant.service';

function csv(text: string) {
  return {
    originalname: 'export-sage.csv',
    buffer: Buffer.from(String.fromCharCode(0xfeff) + text, 'utf8'),
  } as Express.Multer.File;
}

function setup(existingAccounts: Array<Partial<LedgerAccount>> = []) {
  const savedAccounts: Array<Partial<LedgerAccount>> = [];
  const accounts = {
    findOneBy: jest.fn((where: { normalizedCode: string }) =>
      Promise.resolve(
        existingAccounts.find(
          (account) => account.normalizedCode === where.normalizedCode,
        ) ?? null,
      ),
    ),
    create: (data: Partial<LedgerAccount>) => data,
    save: jest.fn((account: Partial<LedgerAccount>) => {
      savedAccounts.push(account);
      return Promise.resolve(account);
    }),
  } as unknown as Repository<LedgerAccount>;
  const created: Array<{ entity: unknown; data: Record<string, unknown> }> = [];
  const manager = {
    findOne: jest.fn().mockResolvedValue(null),
    create: (entity: unknown, data: Record<string, unknown>) => {
      created.push({ entity, data });
      return data;
    },
    save: jest.fn((value: Record<string, unknown>) =>
      Promise.resolve(Array.isArray(value) ? value : { ...value, id: 'new' }),
    ),
  };
  const dataSource = {
    transaction: (work: (m: typeof manager) => unknown) => work(manager),
  } as unknown as DataSource;
  const dossiers = {
    getAccessibleEntity: jest.fn().mockResolvedValue({}),
  } as unknown as DossiersService;
  const service = new MigrationAssistantService(
    dataSource,
    accounts,
    {} as Repository<AccountingJournal>,
    {} as Repository<ThirdParty>,
    dossiers,
  );
  return { service, savedAccounts, created };
}

describe('MigrationAssistantService', () => {
  it('previews a Sage/Ciel chart of accounts and reports incomplete rows', async () => {
    const { service } = setup();

    const preview = await service.preview(
      'org',
      'dos',
      'user',
      MigrationImportKind.Accounts,
      csv('Numéro;Intitulé\n401100;Fournisseurs locaux\n512000;\n\n'),
    );

    expect(preview).toMatchObject({ rows: 2, validRows: 1 });
    expect(preview.warnings).toEqual(['ligne 3: libellé compte manquant']);
    expect(preview.sample[0]).toEqual({
      numero: '401100',
      intitule: 'Fournisseurs locaux',
    });
  });

  it('creates new accounts with their NC 01 class and updates existing ones', async () => {
    const existing = {
      normalizedCode: '411000',
      name: 'Ancien libellé',
      description: null,
    } as Partial<LedgerAccount>;
    const { service, savedAccounts } = setup([existing]);

    const result = await service.import(
      'org',
      'dos',
      'user',
      MigrationImportKind.Accounts,
      {},
      csv(
        'Compte,Libellé\n411000,Clients\n101000,Capital social\n706000,Prestations de services\n,Sans code',
      ),
    );

    expect(result).toMatchObject({
      rows: 4,
      created: 2,
      updated: 1,
      skipped: 1,
    });
    expect(existing.name).toBe('Clients');
    expect(savedAccounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: '101000',
          type: LedgerAccountType.Equity,
          normalBalance: NormalBalance.Credit,
        }),
        expect.objectContaining({
          code: '706000',
          type: LedgerAccountType.Revenue,
          normalBalance: NormalBalance.Credit,
        }),
      ]),
    );
  });

  it('imports a balanced opening balance as one draft entry in the AN journal', async () => {
    const { service, created } = setup([
      { id: 'bank', normalizedCode: '532000' },
      { id: 'capital', normalizedCode: '101000' },
      { id: 'supplier', normalizedCode: '401000' },
    ]);

    const result = await service.import(
      'org',
      'dos',
      'user',
      MigrationImportKind.OpeningBalances,
      { openingDate: '2026-01-01' },
      csv(
        [
          'Compte;Débit;Crédit;Solde;Libellé',
          '532000;"12 500,250";;;Banque',
          '101000;;10 000,000;;Capital',
          '401000;;;(2 500,250);Fournisseurs',
          '999999;5,000;;;Compte inconnu',
        ].join('\n'),
      ),
    );

    expect(result).toMatchObject({ created: 1, importedLines: 3, skipped: 1 });
    expect(result.warnings).toEqual(['ligne 5: compte 999999 introuvable']);
    const entry = created.find((item) => item.entity === JournalEntry)?.data;
    expect(entry).toMatchObject({
      entryDate: '2026-01-01',
      pieceReference: 'AN-2026',
      totalDebit: '12500.250',
      totalCredit: '12500.250',
    });
    expect(
      created.find((item) => item.entity === AccountingJournal)?.data,
    ).toMatchObject({ code: 'AN' });
    expect(
      created
        .filter((item) => item.entity === JournalEntryLine)
        .map((item) => [
          item.data.accountId,
          item.data.debit,
          item.data.credit,
        ]),
    ).toEqual([
      ['bank', '12500.250', '0.000'],
      ['capital', '0.000', '10000.000'],
      ['supplier', '0.000', '2500.250'],
    ]);
  });

  it('rejects an unbalanced opening balance without writing anything', async () => {
    const { service, created } = setup([
      { id: 'bank', normalizedCode: '532000' },
      { id: 'capital', normalizedCode: '101000' },
    ]);

    await expect(
      service.import(
        'org',
        'dos',
        'user',
        MigrationImportKind.OpeningBalances,
        { openingDate: '2026-01-01' },
        csv('Compte;Débit;Crédit\n532000;1000;\n101000;;900'),
      ),
    ).rejects.toThrow(
      new BadRequestException(
        'Balance non équilibrée : débit 1000.000 / crédit 900.000.',
      ),
    );
    expect(created).toHaveLength(0);
  });

  it('refuses a file that is neither CSV nor XLSX', async () => {
    const { service } = setup();
    await expect(
      service.preview('org', 'dos', 'user', MigrationImportKind.Accounts, {
        originalname: 'balance.pdf',
        buffer: Buffer.from('x'),
      } as Express.Multer.File),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
