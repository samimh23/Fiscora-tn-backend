import {
  buildTeamContext,
  frenchDate,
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

  it('formats dates the French way', () => {
    expect(frenchDate('2026-11-25')).toBe('25/11/2026');
    expect(frenchDate(new Date('2026-12-02T10:00:00Z'))).toBe('02/12/2026');
    expect(frenchDate(null)).toBe('');
  });
});
