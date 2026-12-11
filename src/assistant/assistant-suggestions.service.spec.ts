import { AssistantService } from './assistant.service';

const owner = [
  'documents.view',
  'declarations.view',
  'users.view',
  'tasks.view',
  'tasks.assign',
  'dossiers.assign',
  'time_tracking.view',
  'business_invoices.view',
  'third_parties.view',
  'payments.view',
  'financial_statements.view',
];

const purchase = (id: string, supplier: string) => ({
  document_id: id,
  original_name: `${id}.pdf`,
  category: 'FACTURES_ACHATS',
  period_year: 2026,
  period_month: 11,
  normalized_data: {
    document_number: id.toUpperCase(),
    issue_date: '2026-11-05',
    total_incl_tax: '119.000',
    currency: 'TND',
    supplier: { name: supplier },
    customer: { name: 'SAFRAN CONSEIL SARL' },
  },
});

function setup(options: { role?: string; permissions?: string[] } = {}) {
  const query = jest.fn((sql: string) => {
    if (sql.includes('GROUP BY i.type'))
      return Promise.resolve([
        { type: 'VENTE', name: 'Hôtel Dar Yasmine' },
        { type: 'ACHAT', name: 'MYTEK' },
      ]);
    if (sql.includes('NOT EXISTS') && sql.includes('business_invoices other'))
      return Promise.resolve([{ number: 'FV-2026-013' }]);
    if (sql.includes('financial_statement_snapshots'))
      return Promise.resolve([{ year: 2025 }]);
    if (sql.includes('document_extraction_jobs job'))
      return Promise.resolve([
        purchase('fa-1', 'Tunisianet'),
        purchase('fa-2', 'Tunisianet'),
        purchase('fa-3', 'Garage Hamdi'),
      ]);
    return Promise.resolve([]);
  });
  const memberships = {
    findOne: jest.fn().mockResolvedValue({
      organization: { isActive: true },
      user: { fullName: 'Sami Mahjoub' },
      role: {
        name: options.role ?? 'Propriétaire',
        rolePermissions: (options.permissions ?? owner).map(
          (permissionName) => ({ permissionName }),
        ),
      },
    }),
    find: jest
      .fn()
      .mockResolvedValue([
        { role: { name: 'Collaborateur' } },
        { role: { name: 'Propriétaire' } },
        { role: { name: 'Portail client' } },
      ]),
  };
  const dossiers = {
    getAccessibleEntity: jest
      .fn()
      .mockResolvedValue({ id: 'dossier', legalName: 'SAFRAN CONSEIL SARL' }),
    getAssignments: jest
      .fn()
      .mockResolvedValue([{ fullName: 'Ahmed Ben Ali', isActive: true }]),
  };
  const tasks = {
    listCabinet: jest.fn(
      (_org: string, _user: string, q: { overdue?: boolean }) =>
        Promise.resolve({ items: [], total: q.overdue ? 2 : 1 }),
    ),
  };
  const productivity = {
    listTimeEntries: jest.fn().mockResolvedValue([{ durationMinutes: 90 }]),
  };
  const service = new AssistantService(
    {
      get: jest.fn((name: string) =>
        name === 'AI_ASSISTANT_ENABLED' ? 'true' : undefined,
      ),
    } as never,
    { query } as never,
    dossiers as never,
    {} as never,
    memberships as never,
    {} as never,
    undefined,
    tasks as never,
    productivity as never,
  );
  return { service, query, dossiers, tasks, productivity, memberships };
}

describe('assistant suggestions from the file’s data', () => {
  it('builds questions from the open file and the firm', async () => {
    const t = setup();
    const { suggestions } = await t.service.suggestions(
      'org',
      'user',
      'dossier',
      'en',
    );
    expect(suggestions.map((item) => item.question)).toEqual([
      'How much do we owe MYTEK?',
      'Which tasks are late?',
      'How much did we spend with Tunisianet?',
      'Show the details of invoice FV-2026-013',
      'How do I upload an invoice and have the AI read it?',
      'Who works on this file?',
      'What documents do we have?',
      'How much does Hôtel Dar Yasmine owe us?',
      'How many hours did we spend on this file this month?',
      'What is the total incl. tax of approved invoices?',
    ]);
    expect(t.dossiers.getAccessibleEntity).toHaveBeenCalledWith(
      'org',
      'dossier',
      'user',
    );
  });

  it('reads nothing the user may not see', async () => {
    const t = setup({ permissions: ['tasks.view'] });
    const { suggestions } = await t.service.suggestions(
      'org',
      'user',
      'dossier',
      'fr',
    );
    expect(suggestions.map((item) => item.question)).toEqual([
      'Quelles tâches sont en retard ?',
      'Combien avons-nous acheté chez Tunisianet ?',
      'Quels documents avons-nous ?',
      'Quel est le total TTC des factures validées ?',
      'Comment créer et affecter une tâche ?',
      'Comment traiter ma journée dans Fiscora ?',
    ]);
    const sql = t.query.mock.calls.map(([text]) => text).join('\n');
    expect(sql).not.toContain('business_invoices');
    expect(sql).not.toContain('financial_statement_snapshots');
    expect(t.dossiers.getAssignments).not.toHaveBeenCalled();
    expect(t.productivity.listTimeEntries).not.toHaveBeenCalled();
    expect(t.memberships.find).not.toHaveBeenCalled();
  });

  it('never suggests team questions to a client portal account', async () => {
    const t = setup({ role: 'Portail client' });
    const { suggestions } = await t.service.suggestions(
      'org',
      'user',
      'dossier',
      'fr',
    );
    expect(suggestions.some((item) => item.topic === 'TEAM')).toBe(false);
    expect(t.tasks.listCabinet).not.toHaveBeenCalled();
  });

  it('keeps the other suggestions when one lookup fails', async () => {
    const t = setup();
    t.tasks.listCabinet.mockRejectedValue(new Error('tasks down'));
    const { suggestions } = await t.service.suggestions(
      'org',
      'user',
      'dossier',
      'en',
    );
    expect(suggestions[0].question).toBe('How much do we owe MYTEK?');
    expect(suggestions.some((item) => item.question.includes('late'))).toBe(
      false,
    );
  });

  it('suggests team questions and guides without a client file', async () => {
    const t = setup();
    const { suggestions } = await t.service.suggestions(
      'org',
      'user',
      undefined,
      'en',
    );
    expect(suggestions.map((item) => item.topic)).toEqual([
      'TEAM',
      'TEAM',
      'HELP',
      'HELP',
    ]);
    expect(t.dossiers.getAccessibleEntity).not.toHaveBeenCalled();
  });

  it.each(['fr', 'en', 'ar'] as const)(
    'sends each %s suggestion to the part of the assistant that answers it',
    async (language) => {
      const t = setup();
      const { suggestions } = await t.service.suggestions(
        'org',
        'user',
        'dossier',
        language,
      );
      const service = t.service as unknown as Record<string, jest.Mock>;
      const team = jest
        .spyOn(service, 'answerTeamQuestion')
        .mockResolvedValue({ answer: 'team' });
      const help = jest
        .spyOn(service, 'answerProductHelp')
        .mockResolvedValue({ answer: 'help' });
      const dossier = jest
        .spyOn(service, 'ask')
        .mockResolvedValue({ answer: 'dossier' });
      for (const { question, topic } of suggestions) {
        const result = (await t.service.askContextual(
          'org',
          'user',
          question,
          '/assistant',
          'dossier',
        )) as { answer: string };
        const expected =
          topic === 'TEAM' ? 'team' : topic === 'HELP' ? 'help' : 'dossier';
        expect([question, result.answer]).toEqual([question, expected]);
      }
      expect(team).toHaveBeenCalled();
      expect(help).toHaveBeenCalled();
      expect(dossier).toHaveBeenCalled();
    },
  );
});
