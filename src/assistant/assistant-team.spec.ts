import { AssistantService } from './assistant.service';

const ownerPermissions = [
  'users.view',
  'tasks.view',
  'tasks.assign',
  'dossiers.assign',
  'time_tracking.view',
];

function setup(
  options: {
    role?: string;
    permissions?: string[];
    previousCitations?: unknown[] | null;
    answer?: string;
  } = {},
) {
  const query = jest.fn((sql: string) => {
    if (sql.includes('INSERT INTO accounting.ai_chat_turns'))
      return Promise.resolve([{ id: 'turn' }]);
    if (sql.includes('SELECT citations FROM accounting.ai_chat_turns'))
      return Promise.resolve(
        options.previousCitations === undefined
          ? []
          : [{ citations: options.previousCitations }],
      );
    return Promise.resolve([]);
  });
  const memberships = {
    findOne: jest.fn().mockResolvedValue({
      organization: { isActive: true },
      user: { fullName: 'Sami Mahjoub' },
      role: {
        name: options.role ?? 'Propriétaire',
        rolePermissions: (options.permissions ?? ownerPermissions).map(
          (permissionName) => ({ permissionName }),
        ),
      },
    }),
    find: jest.fn().mockResolvedValue([
      { user: { fullName: 'Ahmed Ben Ali' }, role: { name: 'Collaborateur' } },
      { user: { fullName: 'Sami Mahjoub' }, role: { name: 'Propriétaire' } },
      { user: { fullName: 'Client Safran' }, role: { name: 'Portail client' } },
    ]),
  };
  const dossiers = {
    getAccessibleEntity: jest
      .fn()
      .mockResolvedValue({ id: 'dossier', legalName: 'SAFRAN CONSEIL SARL' }),
    getAssignments: jest.fn().mockResolvedValue([
      {
        fullName: 'Ahmed Ben Ali',
        assignmentRole: 'RESPONSABLE',
        cabinetRole: 'Collaborateur',
        isActive: true,
      },
    ]),
  };
  const answerTeamQuestion = jest.fn().mockResolvedValue({
    text:
      options.answer ??
      'Yes: Ahmed Ben Ali has 1 open task, late since 07/12/2026 [S3].',
    model: 'gemini-2.5-flash',
    usage: null,
  });
  const vertex = {
    answerTeamQuestion,
    answerProductHelp: jest.fn(),
    embed: jest.fn(),
    routeLiveFinancialQuestion: jest.fn(),
  };
  const tasks = {
    listCabinet: jest.fn((_org: string, _user: string, q: { status: string }) =>
      Promise.resolve({
        items:
          q.status === 'EN_COURS'
            ? [
                {
                  title: 'Rapprochement bancaire',
                  dossierId: 'dossier',
                  dossierName: 'SAFRAN CONSEIL SARL',
                  assigneeName: 'Ahmed Ben Ali',
                  dueOn: '2026-12-07',
                  status: 'EN_COURS',
                  priority: 'NORMALE',
                  isOverdue: true,
                  checklistCompleted: 0,
                  checklistTotal: 0,
                  completedAtUtc: null,
                },
              ]
            : [],
      }),
    ),
  };
  const file = (dossierId: string, dossierName: string) => ({
    dossierId,
    dossierName,
    approvedHours: '4.00',
    billableHours: '4.00',
    budgetHours: '10.00',
    estimatedRevenueNet: '500.000',
    billedRevenueNet: '0.000',
    collectedRevenueNet: '0.000',
    allocatedEmployerCost: '120.000',
    estimatedMargin: '380.000',
    estimatedMarginRate: '76.00',
    marginOnBilled: '-120.000',
    missingContractFee: false,
    missingCostRateCount: 0,
    workers: [
      {
        fullName: 'Ahmed Ben Ali',
        approvedHours: '4.00',
        allocatedEmployerCost: '120.000',
        allocatedEstimatedRevenue: '500.000',
        estimatedMargin: '380.000',
      },
    ],
  });
  const productivity = {
    profitability: jest.fn(
      (_org: string, _user: string, range: { from: string; to: string }) =>
        Promise.resolve({
          period: { ...range, monthsTouched: 1 },
          basis: {
            revenue: 'Honoraires nets hors TVA',
            estimate: 'Honoraires HT convenus.',
            cost: 'Coût employeur standard',
            warning: 'Ne pas évaluer une personne sur ces seuls chiffres.',
          },
          totals: {},
          dossiers: [
            file('dossier', 'SAFRAN CONSEIL SARL'),
            file('other', 'AUTRE CLIENT SARL'),
          ],
          members: [],
        }),
    ),
    listTimeEntries: jest.fn().mockResolvedValue([
      {
        fullName: 'Ahmed Ben Ali',
        workDate: '2026-12-08',
        durationMinutes: 90,
        status: 'SOUMIS',
        taskTitle: 'Rapprochement bancaire',
        description: null,
      },
    ]),
  };
  const service = new AssistantService(
    {
      get: jest.fn((name: string) =>
        name === 'AI_ASSISTANT_ENABLED' ? 'true' : undefined,
      ),
    } as never,
    { query } as never,
    dossiers as never,
    vertex as never,
    memberships as never,
    {} as never,
    undefined,
    tasks as never,
    productivity as never,
  );
  return { service, query, memberships, dossiers, vertex, tasks, productivity };
}

describe('team and task questions in the assistant', () => {
  it('answers "do i have a worker?" from the team, file and task records', async () => {
    const t = setup();
    const result = await t.service.askContextual(
      'org',
      'user',
      'do i have a worker ?',
      '/assistant',
      'dossier',
    );
    expect(result).toMatchObject({ id: 'turn', scope: 'TEAM_TASKS' });
    const [question, context, , language] = t.vertex.answerTeamQuestion.mock
      .calls[0] as [string, string, string, string];
    expect(question).toBe('do i have a worker ?');
    expect(language).toBe('en');
    expect(context).toContain('Ahmed Ben Ali — Collaborateur');
    expect(context).toContain('Sami Mahjoub — Propriétaire (vous)');
    // Portal clients are not part of the firm's team.
    expect(context).not.toContain('Client Safran');
    expect(context).toContain('EN RETARD');
    expect(context).toContain('1 h 30');
    // Only the source the answer cites is listed, renumbered S1.
    expect(result.answer).toBe(
      'Yes: Ahmed Ben Ali has 1 open task, late since 07/12/2026 [S1].',
    );
    expect(
      result.citations.map((item) => [item.label, item.sourceName, item.kind]),
    ).toEqual([['S1', 'Tâches ouvertes', 'TASKS']]);
    expect(t.vertex.embed).not.toHaveBeenCalled();
    expect(t.vertex.answerProductHelp).not.toHaveBeenCalled();
    const insert = t.query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO accounting.ai_chat_turns'),
    );
    expect(insert).toBeDefined();
  });

  it('reads tasks with the Tasks page rules and hides what the user may not see', async () => {
    const t = setup({ role: 'Collaborateur', permissions: ['tasks.view'] });
    await t.service.askContextual(
      'org',
      'worker-user',
      'Which tasks are late?',
      '/assistant',
      'dossier',
    );
    // The task service applies "own tasks only" for this user.
    expect(t.tasks.listCabinet).toHaveBeenCalledWith(
      'org',
      'worker-user',
      expect.objectContaining({ status: 'A_FAIRE' }),
    );
    expect(t.memberships.find).not.toHaveBeenCalled();
    expect(t.dossiers.getAssignments).not.toHaveBeenCalled();
    expect(t.productivity.listTimeEntries).not.toHaveBeenCalled();
    const [, context] = t.vertex.answerTeamQuestion.mock.calls[0] as [
      string,
      string,
    ];
    expect(context).toContain(
      'Non visible avec les droits de l’utilisateur : la liste des membres du cabinet, les affectations du dossier, le temps saisi.',
    );
  });

  it('answers "is the cost justified?" with the file’s fees, cost and margin', async () => {
    const t = setup({
      permissions: [...ownerPermissions, 'profitability.view'],
    });
    await t.service.askContextual(
      'org',
      'user',
      'does it cost justfied ?',
      '/assistant',
      'dossier',
    );
    // This month, like the Profitability page, then the year to date.
    const ranges = t.productivity.profitability.mock.calls.map(
      ([, , range]) => range,
    );
    expect(ranges).toHaveLength(2);
    expect(ranges[0].from).toMatch(/^\d{4}-\d{2}-01$/);
    expect(ranges[1].from).toMatch(/^\d{4}-01-01$/);
    const [, context] = t.vertex.answerTeamQuestion.mock.calls[0] as [
      string,
      string,
    ];
    expect(context).toContain('Rentabilité');
    expect(context).toContain('Seuls les temps approuvés comptent.');
    expect(context).toContain('coût employeur 120.000 TND');
    expect(context).toContain('marge estimée 380.000 TND (76.00 %)');
    // Only the open client file.
    expect(context).toContain('SAFRAN CONSEIL SARL : 4.00 h approuvées');
    expect(context).not.toContain('AUTRE CLIENT SARL');
  });

  it('keeps profitability for those allowed to see the Profitability page', async () => {
    const t = setup({ role: 'Collaborateur', permissions: ['tasks.view'] });
    await t.service.askContextual(
      'org',
      'worker-user',
      'Is this file profitable?',
      '/assistant',
      'dossier',
    );
    expect(t.productivity.profitability).not.toHaveBeenCalled();
    const [, context] = t.vertex.answerTeamQuestion.mock.calls[0] as [
      string,
      string,
    ];
    expect(context).toContain('la rentabilité');
    expect(context).not.toContain('marge estimée');
  });

  it('reads no profitability for other team questions', async () => {
    const t = setup({
      permissions: [...ownerPermissions, 'profitability.view'],
    });
    await t.service.askContextual(
      'org',
      'user',
      'Which tasks are late?',
      '/assistant',
      'dossier',
    );
    expect(t.productivity.profitability).not.toHaveBeenCalled();
  });

  it('never answers team questions for a client portal account', async () => {
    const t = setup({
      role: 'Portail client',
      permissions: ['tasks.view', 'users.view'],
    });
    await t.service
      .askContextual('org', 'client-user', 'do i have a worker ?', '/portail')
      .catch(() => undefined);
    expect(t.vertex.answerTeamQuestion).not.toHaveBeenCalled();
  });

  it('keeps a short follow-up on team data after a team answer', async () => {
    const t = setup({ previousCitations: [{ kind: 'TASKS' }] });
    const result = await t.service.askContextual(
      'org',
      'user',
      'and Ahmed?',
      '/assistant',
      'dossier',
    );
    expect(result).toMatchObject({ scope: 'TEAM_TASKS' });
  });

  it('lists no source when the team data has no answer', async () => {
    const t = setup({
      answer:
        'The provided data do not contain any information about Leila [S1] [S3].',
    });
    const result = await t.service.askContextual(
      'org',
      'user',
      'Does my colleague Leila have tasks?',
      '/assistant',
      'dossier',
    );
    expect(result.citations).toEqual([]);
    expect(result.answer).not.toMatch(/\[S\d+\]/);
  });
});
