import {
  buildTeamContext,
  frenchDate,
  isProfitabilityQuestion,
  isTeamFollowUpCandidate,
  isTeamQuestion,
  wasTeamAnswer,
  type TeamFacts,
  type TeamTaskFact,
} from './team-question';

describe('questions about the firm’s team and work', () => {
  it.each([
    'do i have a worker ?',
    'Did my worker have a work for him',
    'Which tasks are late?',
    'How many tasks does Ahmed have?',
    'What should I do today?',
    'Who works on this file?',
    'Who is responsible for this file?',
    'Is anyone in my team free this week?',
    'How many hours did we spend on this file this month?',
    'Did Ahmed log time today? timer',
    "who's working on this file",
    'Who’s working on this file?',
    'Has anyone logged time on this file this week?',
    'Who logged hours on this file?',
    'Qui s’occupe de ce dossier ?',
    'Quelles tâches sont en retard ?',
    'Mon équipe a-t-elle du travail cette semaine ?',
    'Combien d’heures avons-nous passées sur ce dossier ?',
    'من يعمل على هذا الملف؟',
    'ما هي المهام المتأخرة؟',
  ])('"%s" is answered from team data', (question) => {
    expect(isTeamQuestion(question)).toBe(true);
  });

  it.each([
    // How-to questions stay with the guides.
    'How do I assign a task to my worker?',
    'How do I invite a team member?',
    'How do I approve my worker time?',
    'Comment affecter une tâche à un collaborateur ?',
    // The client company's people and payroll are not the firm's team.
    'What are the staff costs in 2024?',
    'How many employees does the client have?',
    'What is the salary of the manager?',
    'Combien de salariés a la société ?',
    // Documents and the books.
    'Which invoices are overdue?',
    'How much do we owe Nour Bureautique?',
    'When is the Hôtel Dar Yasmine invoice due?',
    'Which person signed the invoice?',
    'Which invoices were logged in March?',
    'Which account is assigned to this supplier?',
    'What items are on the Nour Bureautique invoice?',
    'Quelle est la date d’émission du document TTEL-2026-01-1920 ?',
  ])('"%s" is not a team question', (question) => {
    expect(isTeamQuestion(question)).toBe(false);
  });

  it.each([
    'does it cost justfied ?',
    'Is the cost of Worker1 justified?',
    'Is this file profitable?',
    'Was our time worth the fee on this client?',
    'What is the margin on this file?',
    'Are we losing money on this client?',
    'Which files are the most profitable?',
    'Is the company profitable for our firm?',
    'Ce dossier est-il rentable ?',
    'Quelle est la marge du cabinet sur ce dossier ?',
  ])('"%s" is a profitability question for the firm', (question) => {
    expect(isProfitabilityQuestion(question)).toBe(true);
    expect(isTeamQuestion(question)).toBe(true);
  });

  it.each([
    // The client's own results come from its books.
    'Is the company profitable this year?',
    'What is our gross margin in 2026?',
    'What is the net profit for 2026?',
    'Show me the profit and loss',
    'La société est-elle rentable ?',
    // A lawyer's fee invoice is a document of the client file.
    'How many fee invoices do we have?',
    'Combien de factures d’honoraires avons-nous ?',
  ])('"%s" is not about the firm’s profitability', (question) => {
    expect(isProfitabilityQuestion(question)).toBe(false);
    expect(isTeamQuestion(question)).toBe(false);
  });

  it('keeps short follow-ups on team data only after a team answer', () => {
    expect(isTeamFollowUpCandidate('and Ahmed?')).toBe(true);
    expect(isTeamFollowUpCandidate('Et pour Leila ?')).toBe(true);
    expect(isTeamFollowUpCandidate('is he late?')).toBe(true);
    expect(isTeamFollowUpCandidate('How do I assign a task?')).toBe(false);
    expect(
      isTeamFollowUpCandidate(
        'What items are on the Nour Bureautique invoice, with their unit prices?',
      ),
    ).toBe(false);
    expect(wasTeamAnswer([{ kind: 'TASKS' }])).toBe(true);
    expect(wasTeamAnswer([{ kind: 'DOCUMENT' }])).toBe(false);
    expect(wasTeamAnswer(null)).toBe(false);
  });
});

describe('team facts as sources', () => {
  const task = (overrides: Partial<TeamTaskFact>): TeamTaskFact => ({
    title: 'Déclaration mensuelle — 11/2026',
    dossierId: 'dossier',
    dossierName: 'SAFRAN CONSEIL SARL',
    assigneeName: 'Ahmed Ben Ali',
    dueOn: '2026-12-15',
    status: 'A_FAIRE',
    priority: 'HAUTE',
    isOverdue: false,
    checklistCompleted: 2,
    checklistTotal: 5,
    completedAtUtc: null,
    ...overrides,
  });
  const facts: TeamFacts = {
    today: '2026-12-10',
    asker: { name: 'Sami Mahjoub', role: 'Propriétaire' },
    dossier: { id: 'dossier', name: 'SAFRAN CONSEIL SARL' },
    members: [
      { name: 'Ahmed Ben Ali', role: 'Collaborateur' },
      { name: 'Sami Mahjoub', role: 'Propriétaire' },
    ],
    fileTeam: [
      {
        name: 'Ahmed Ben Ali',
        assignmentRole: 'RESPONSABLE',
        cabinetRole: 'Collaborateur',
      },
    ],
    openTasks: [
      task({}),
      task({
        title: 'Rapprochement bancaire',
        dueOn: '2026-12-07',
        status: 'EN_COURS',
        isOverdue: true,
      }),
      task({ title: 'Relance pièces', assigneeName: null, checklistTotal: 0 }),
    ],
    doneTasks: [
      task({
        title: 'Saisie des achats',
        status: 'TERMINEE',
        completedAtUtc: '2026-12-02T10:00:00Z',
      }),
    ],
    time: {
      from: '2026-12-01',
      to: '2026-12-10',
      entries: [
        {
          fullName: 'Ahmed Ben Ali',
          workDate: '2026-12-08',
          durationMinutes: 150,
          status: 'SOUMIS',
          taskTitle: 'Rapprochement bancaire',
          description: 'Pointage du relevé',
        },
        {
          fullName: 'Ahmed Ben Ali',
          workDate: '2026-12-09',
          durationMinutes: 240,
          status: 'APPROUVE',
          taskTitle: null,
          description: null,
        },
      ],
    },
  };

  it('numbers each kind of fact with the page that shows it', () => {
    const { citations } = buildTeamContext(facts);
    expect(
      citations.map((item) => [
        item.label,
        item.sourceName,
        item.kind,
        item.path,
      ]),
    ).toEqual([
      ['S1', 'Équipe du cabinet', 'TEAM', '/equipe'],
      ['S2', 'Équipe du dossier', 'TEAM', '/dossiers?dossierId=dossier'],
      ['S3', 'Tâches ouvertes', 'TASKS', '/taches'],
      ['S4', 'Tâches terminées (30 derniers jours)', 'TASKS', '/taches'],
      ['S5', 'Temps saisi ce mois-ci', 'TIME', '/temps?dossierId=dossier'],
    ]);
  });

  it('states today, who asks, lateness and totals in readable French', () => {
    const { context } = buildTeamContext(facts);
    expect(context).toContain('Date du jour : 10/12/2026');
    expect(context).toContain('Sami Mahjoub — Propriétaire (vous)');
    expect(context).toContain(
      'Ahmed Ben Ali — Responsable du dossier (rôle au cabinet : Collaborateur)',
    );
    expect(context).toContain(
      'Ahmed Ben Ali : 2 ouverte(s), dont 1 en retard et 0 prête(s) pour révision',
    );
    expect(context).toContain('Non affectée : 1 ouverte(s)');
    expect(context).toMatch(
      /« Rapprochement bancaire » · .* · échéance 07\/12\/2026 · statut En cours · .* · EN RETARD de 3 jour\(s\)/,
    );
    expect(context).toContain('à rendre dans 5 jour(s)');
    expect(context).toContain('checklist 2/5');
    expect(context).toContain('terminée le 02/12/2026');
    expect(context).toContain('Total par personne : Ahmed Ben Ali : 6 h 30.');
    expect(context).toContain('08/12/2026 · Ahmed Ben Ali · 2 h 30 · Soumis');
  });

  it('says which facts the user may not see instead of leaving them out silently', () => {
    const { context, citations } = buildTeamContext({
      ...facts,
      members: null,
      fileTeam: null,
      time: null,
    });
    expect(citations.map((item) => item.sourceName)).toEqual([
      'Tâches ouvertes',
      'Tâches terminées (30 derniers jours)',
    ]);
    expect(context).toContain(
      'Non visible avec les droits de l’utilisateur : la liste des membres du cabinet, les affectations du dossier, le temps saisi.',
    );
  });

  const profitability: NonNullable<TeamFacts['profitability']> = {
    basis: {
      revenue: 'Honoraires nets hors TVA émis et encaissés sur la période',
      estimate: 'Honoraires HT convenus, proratisés par mois.',
      cost: 'Coût employeur standard affecté selon les temps approuvés',
      warning:
        'Ces indicateurs ne doivent pas être utilisés seuls pour évaluer une personne.',
    },
    periods: [
      {
        from: '2026-12-01',
        to: '2026-12-31',
        files: [
          {
            name: 'SAFRAN CONSEIL SARL',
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
            missingCostRateCount: 1,
            workers: [
              {
                fullName: 'Ahmed Ben Ali',
                approvedHours: '4.00',
                allocatedEmployerCost: '120.000',
                allocatedEstimatedRevenue: '500.000',
                estimatedMargin: '380.000',
              },
            ],
          },
        ],
      },
    ],
  };

  it('adds fees, cost and margin as a Profitability source when asked', () => {
    const { context, citations } = buildTeamContext({
      ...facts,
      profitability,
    });
    expect(citations.at(-1)).toMatchObject({
      sourceName: 'Rentabilité',
      kind: 'TIME',
      path: '/rentabilite',
    });
    expect(context).toContain('Seuls les temps approuvés comptent.');
    expect(context).toContain('Période du 01/12/2026 au 31/12/2026 :');
    expect(context).toContain(
      '- SAFRAN CONSEIL SARL : 4.00 h approuvées (dont 4.00 h facturables, budget 10.00 h) · honoraires estimés 500.000 TND HT · facturé 0.000 TND HT · encaissé 0.000 TND HT · coût employeur 120.000 TND · marge estimée 380.000 TND (76.00 %)',
    );
    expect(context).toContain('1 collaborateur(s) sans taux de coût');
    expect(context).toContain(
      '  · Ahmed Ben Ali : 4.00 h approuvées, coût employeur 120.000 TND, honoraires affectés 500.000 TND, marge estimée 380.000 TND',
    );
  });

  it('leaves profitability out unless asked, and names it when not allowed', () => {
    expect(buildTeamContext(facts).context).not.toContain('Rentabilité');
    const { context, citations } = buildTeamContext({
      ...facts,
      profitability: null,
    });
    expect(citations.map((item) => item.sourceName)).not.toContain(
      'Rentabilité',
    );
    expect(context).toContain(
      'Non visible avec les droits de l’utilisateur : la rentabilité.',
    );
  });

  it('formats dates the French way', () => {
    expect(frenchDate('2026-11-25')).toBe('25/11/2026');
    expect(frenchDate(new Date('2026-12-02T10:00:00Z'))).toBe('02/12/2026');
    expect(frenchDate(null)).toBe('');
  });
});
