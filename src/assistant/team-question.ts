import type { Citation } from './assistant.service';
import { isStrongHowTo, normalizeHelpText } from './product-help';

/*
 * Questions about the firm's own people and work: who is on the team, who
 * works on a client file, who has which task, what is late, what time was
 * logged. They are answered from Fiscora's records, read-only and limited to
 * what the asking user may already see in the app.
 */

// Matched on normalized text: lower case, no accents, punctuation as spaces.
const TASKS =
  /\b(tasks?|to ?dos?|workload|taches?|charge de travail)\b|\bwhat (should|must|do|can) (i|we) (do|work on) (today|this week|now|next)\b|\b(que|quoi) (dois je|faire) [^?]{0,20}\b(aujourd hui|cette semaine)\b/;

const PEOPLE =
  /\b(workers?|co ?workers?|team ?mates?|team members?|my team|our team|the team|staff|colleagues?|collaborat(or|ors|eur|eurs|rice|rices)|interns?|stagiaires?|equipe|collegues?)\b/;

const WHO_WORKS =
  /\b(who (is |are |s )?(work(s|ing)?|handl(es|ing)|manag(es|ing)|in charge|responsible|assigned)|which (team member|colleague|collaborator)|responsible (for|of) (this|the) (file|client|dossier)|qui (travaille|s occupe|gere|est (responsable|affecte|affectee|en charge))|responsable du dossier|en charge du dossier)\b/;

const TIME_LOGGED =
  /\b(timer|time (spent|logged|tracked|entries|entry|sheet)|(logg?ed|tracked|recorded) (any |some |the |our |my )?(time|hours?)|worked (on|today|this week|this month)|temps (passe|saisi|de travail))\b|\bhours?\b.{0,25}\b(work(ed)?|logg?(ed)?|spen[dt]|track(ed)?)\b|\bheures?\b.{0,25}\b(travaill\w*|saisi\w*|pass\w*)\b/;

/** The client company's employees and payroll are not the firm's team. */
const NOT_THE_FIRM =
  /\b(salary|salaries|salaire|salaires|payslips?|bulletins?|payroll|paie|cnss|wages?|net pay|brut|personnel costs?|staff (costs?|expenses?|charges?)|charges de personnel)\b|\b(client|company|societe|entreprise)( s)? (workers?|employees?|staff|salaries)\b|\b(workers?|employees?|staff|salaries) (of|de|du|de la) (the |l |la )?(client|company|societe|entreprise)\b|\bhow many (workers|employees) (does|do|did)\b/;

/*
 * "Is this file profitable?", "was Worker1's time worth the fee?": the firm's
 * own margin on its client files, as the Profitability page shows it.
 */
const PROFITABILITY =
  /\b(profitab\w*|unprofitable|rentab\w*|non rentable)\b|\bmargins?\b.{0,30}\b(files?|dossiers?|workers?|members?|time|fees?|firm|cabinet)\b|\b(files?|dossiers?|workers?|members?|firm|cabinet)\b.{0,30}\bmargins?\b|\bmarges?\b.{0,30}\b(dossiers?|cabinet|collaborat\w*)\b|\b(costs?|time|hours?|work|fees?)\b.{0,25}\b(justi?f\w*|worth)\b|\bworth (it|the (fees?|cost|money|time))\b|\b(cost rates?|our fees?|fees? (vs|versus|against|compared)|nos honoraires|honoraires (du|de ce) (dossier|cabinet|client))\b|\b(losing|lose|making|make|earn(ing)?) money (on|with)\b/;

/** "Is the company profitable?" is about the client's own results. */
const CLIENT_RESULTS =
  /\b(company|societe|entreprise|business|net (profit|income)|gross (profit|margin)|resultat|profit and loss|income statement)\b/;
const FIRM_SIDE =
  /\b(files?|dossiers?|workers?|members?|team|fees?|honoraires?|our time|cabinet|firm|worth|justi?f\w*)\b/;

export function isProfitabilityQuestion(question: string) {
  const text = normalizeHelpText(question);
  if (!PROFITABILITY.test(text)) return false;
  return !CLIENT_RESULTS.test(text) || FIRM_SIDE.test(text);
}

// Arabic is matched on the question as typed.
const ARABIC_TEAM =
  /مهمة|مهام|المهام|فريق|زميل|زملاء|موظفي المكتب|من يعمل|المسؤول عن الملف|الوقت المسجل|ساعات العمل/;
const ARABIC_NOT_THE_FIRM = /راتب|رواتب|أجور|الأجر/;

export function isTeamQuestion(question: string) {
  const text = normalizeHelpText(question);
  // "How do I assign a task?", "Comment affecter une tâche ?" are about using
  // the app: the guides answer them.
  if (isStrongHowTo(question) || /^comment\b/.test(text)) return false;
  if (TASKS.test(text) || /مهمة|مهام|المهام/.test(question)) return true;
  if (NOT_THE_FIRM.test(text) || ARABIC_NOT_THE_FIRM.test(question))
    return false;
  return (
    isProfitabilityQuestion(question) ||
    PEOPLE.test(text) ||
    WHO_WORKS.test(text) ||
    TIME_LOGGED.test(text) ||
    ARABIC_TEAM.test(question)
  );
}

/**
 * "And Ahmed?", "is he late?": a short follow-up that only makes sense after
 * the previous answer. It stays on team data when that answer was about it.
 */
export function isTeamFollowUpCandidate(question: string) {
  const trimmed = question.trim();
  if (trimmed.length > 80 || isStrongHowTo(trimmed)) return false;
  const text = normalizeHelpText(trimmed);
  return (
    /^(and|et|what about|how about|ok and|also|aussi|same for|pareil pour)\b/.test(
      text,
    ) ||
    /^و/.test(trimmed) ||
    (trimmed.length <= 60 &&
      /\b(he|she|him|her|his|they|them|il|elle|lui|eux)\b/.test(text))
  );
}

/** The previous answer came from team, task or time data. */
export function wasTeamAnswer(citations: Array<{ kind?: string }> | null) {
  return (citations ?? []).some((citation) =>
    ['TEAM', 'TASKS', 'TIME'].includes(citation.kind ?? ''),
  );
}

export interface TeamTaskFact {
  title: string;
  dossierId: string;
  dossierName: string | null;
  assigneeName: string | null;
  dueOn: string;
  status: string;
  priority: string;
  isOverdue: boolean;
  checklistCompleted: number;
  checklistTotal: number;
  completedAtUtc: Date | string | null;
}

export interface TeamTimeFact {
  fullName: string | null;
  workDate: string;
  durationMinutes: number;
  status: string;
  taskTitle: string | null;
  description: string | null;
}

export interface TeamProfitabilityFile {
  name: string;
  approvedHours: string;
  billableHours: string;
  budgetHours: string;
  estimatedRevenueNet: string;
  billedRevenueNet: string;
  collectedRevenueNet: string;
  allocatedEmployerCost: string;
  estimatedMargin: string;
  estimatedMarginRate: string;
  marginOnBilled: string;
  missingContractFee: boolean;
  missingCostRateCount: number;
  workers: Array<{
    fullName: string;
    approvedHours: string;
    allocatedEmployerCost: string;
    allocatedEstimatedRevenue: string;
    estimatedMargin: string;
  }>;
}

export interface TeamProfitabilityPeriod {
  from: string;
  to: string;
  files: TeamProfitabilityFile[];
}

/** What the asking user may see; null means not visible with their rights. */
export interface TeamFacts {
  today: string;
  asker: { name: string; role: string };
  dossier: { id: string; name: string } | null;
  members: Array<{ name: string; role: string }> | null;
  fileTeam: Array<{
    name: string;
    assignmentRole: string;
    cabinetRole: string;
  }> | null;
  openTasks: TeamTaskFact[] | null;
  doneTasks: TeamTaskFact[] | null;
  time: { from: string; to: string; entries: TeamTimeFact[] } | null;
  /** Only read for profitability questions; null means not visible. */
  profitability?: {
    periods: TeamProfitabilityPeriod[];
    basis: {
      revenue: string;
      estimate: string;
      cost: string;
      warning: string;
    } | null;
  } | null;
}

const STATUS: Record<string, string> = {
  A_FAIRE: 'À faire',
  EN_COURS: 'En cours',
  PRETE_POUR_REVISION: 'Prête pour révision',
  TERMINEE: 'Terminée',
  ANNULEE: 'Annulée',
};
const PRIORITY: Record<string, string> = {
  BASSE: 'Basse',
  NORMALE: 'Normale',
  HAUTE: 'Haute',
  URGENTE: 'Urgente',
};
const ASSIGNMENT: Record<string, string> = {
  RESPONSABLE: 'Responsable du dossier',
  SUPPORT: 'En support',
  CLIENT: 'Contact client (portail)',
};
const TIME_STATUS: Record<string, string> = {
  BROUILLON: 'Brouillon',
  SOUMIS: 'Soumis',
  APPROUVE: 'Approuvé',
  REJETE: 'Rejeté',
};

/** 2026-12-10 → 10/12/2026 */
export function frenchDate(value: Date | string | null | undefined) {
  if (!value) return '';
  const iso =
    value instanceof Date ? value.toISOString() : String(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

function daysBetween(from: string, to: string) {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours} h ${String(rest).padStart(2, '0')}`;
}

function taskLine(task: TeamTaskFact, today: string, done = false) {
  const parts = [
    `« ${task.title} »`,
    `dossier ${task.dossierName ?? 'inconnu'}`,
    task.assigneeName ? `affectée à ${task.assigneeName}` : 'non affectée',
    `échéance ${frenchDate(task.dueOn)}`,
    `statut ${STATUS[task.status] ?? task.status}`,
    `priorité ${PRIORITY[task.priority] ?? task.priority}`,
  ];
  if (task.checklistTotal)
    parts.push(`checklist ${task.checklistCompleted}/${task.checklistTotal}`);
  if (done && task.completedAtUtc)
    parts.push(`terminée le ${frenchDate(task.completedAtUtc)}`);
  if (!done && task.isOverdue) {
    const late = daysBetween(task.dueOn, today);
    parts.push(`EN RETARD de ${late} jour(s)`);
  } else if (!done) {
    const left = daysBetween(today, task.dueOn);
    if (left >= 0 && left <= 7)
      parts.push(
        left === 0 ? 'à rendre aujourd’hui' : `à rendre dans ${left} jour(s)`,
      );
  }
  return `- ${parts.join(' · ')}`;
}

function perPersonSummary(tasks: TeamTaskFact[]) {
  const people = new Map<
    string,
    { open: number; late: number; review: number }
  >();
  for (const task of tasks) {
    const name = task.assigneeName ?? 'Non affectée';
    const row = people.get(name) ?? { open: 0, late: 0, review: 0 };
    row.open += 1;
    if (task.isOverdue) row.late += 1;
    if (task.status === 'PRETE_POUR_REVISION') row.review += 1;
    people.set(name, row);
  }
  return [...people.entries()]
    .sort((left, right) => right[1].open - left[1].open)
    .map(
      ([name, row]) =>
        `${name} : ${row.open} ouverte(s), dont ${row.late} en retard et ${row.review} prête(s) pour révision`,
    )
    .join(' ; ');
}

const MAX_OPEN = 60;
const MAX_DONE = 20;
const MAX_TIME = 40;
const MAX_PROFIT_FILES = 15;

function money(value: string) {
  return `${value} TND`;
}

function profitabilityLines(file: TeamProfitabilityFile) {
  const parts = [
    `${file.approvedHours} h approuvées (dont ${file.billableHours} h facturables, budget ${file.budgetHours} h)`,
    file.missingContractFee
      ? 'honoraires du contrat non renseignés'
      : `honoraires estimés ${money(file.estimatedRevenueNet)} HT`,
    `facturé ${money(file.billedRevenueNet)} HT`,
    `encaissé ${money(file.collectedRevenueNet)} HT`,
    `coût employeur ${money(file.allocatedEmployerCost)}`,
    `marge estimée ${money(file.estimatedMargin)} (${file.estimatedMarginRate} %)`,
    `marge sur facturé ${money(file.marginOnBilled)}`,
  ];
  if (file.missingCostRateCount)
    parts.push(
      `${file.missingCostRateCount} collaborateur(s) sans taux de coût : coût sous-estimé`,
    );
  return [
    `- ${file.name} : ${parts.join(' · ')}`,
    ...file.workers.map(
      (worker) =>
        `  · ${worker.fullName} : ${worker.approvedHours} h approuvées, coût employeur ${money(worker.allocatedEmployerCost)}, honoraires affectés ${money(worker.allocatedEstimatedRevenue)}, marge estimée ${money(worker.estimatedMargin)}`,
    ),
  ];
}

/**
 * The read-only facts as numbered sources for the model, each with the page
 * that shows it. Blocks the user may not see are named as unavailable, so the
 * answer says so instead of guessing.
 */
export function buildTeamContext(facts: TeamFacts): {
  context: string;
  citations: Citation[];
} {
  const blocks: Array<{
    sourceId: string;
    name: string;
    path: string;
    kind: 'TEAM' | 'TASKS' | 'TIME';
    lines: string[];
  }> = [];
  const unavailable: string[] = [];
  const dossierQuery = facts.dossier
    ? `?dossierId=${encodeURIComponent(facts.dossier.id)}`
    : '';

  if (facts.members) {
    blocks.push({
      sourceId: 'team',
      name: 'Équipe du cabinet',
      path: '/equipe',
      kind: 'TEAM',
      lines: facts.members.length
        ? facts.members.map(
            (member) =>
              `- ${member.name} — ${member.role}${member.name === facts.asker.name ? ' (vous)' : ''}`,
          )
        : ['- Aucun membre actif.'],
    });
  } else unavailable.push('la liste des membres du cabinet');

  if (facts.dossier) {
    if (facts.fileTeam) {
      blocks.push({
        sourceId: 'file-team',
        name: 'Équipe du dossier',
        path: `/dossiers${dossierQuery}`,
        kind: 'TEAM',
        lines: [
          `Dossier : ${facts.dossier.name}`,
          ...(facts.fileTeam.length
            ? facts.fileTeam.map(
                (person) =>
                  `- ${person.name} — ${ASSIGNMENT[person.assignmentRole] ?? person.assignmentRole} (rôle au cabinet : ${person.cabinetRole})`,
              )
            : ['- Personne n’est affecté à ce dossier.']),
        ],
      });
    } else unavailable.push('les affectations du dossier');
  }

  if (facts.openTasks) {
    const tasks = facts.openTasks;
    blocks.push({
      sourceId: 'open-tasks',
      name: 'Tâches ouvertes',
      path: '/taches',
      kind: 'TASKS',
      lines: tasks.length
        ? [
            `${tasks.length} tâche(s) ouverte(s) visible(s) pour vous dans tout le cabinet.`,
            `Par personne : ${perPersonSummary(tasks)}.`,
            ...tasks
              .slice(0, MAX_OPEN)
              .map((task) => taskLine(task, facts.today)),
            ...(tasks.length > MAX_OPEN
              ? [`- … et ${tasks.length - MAX_OPEN} autre(s) tâche(s).`]
              : []),
          ]
        : ['Aucune tâche ouverte visible pour vous.'],
    });
  } else unavailable.push('les tâches');

  if (facts.doneTasks?.length) {
    blocks.push({
      sourceId: 'done-tasks',
      name: 'Tâches terminées (30 derniers jours)',
      path: '/taches',
      kind: 'TASKS',
      lines: facts.doneTasks
        .slice(0, MAX_DONE)
        .map((task) => taskLine(task, facts.today, true)),
    });
  }

  if (facts.dossier) {
    if (facts.time) {
      const totals = new Map<string, number>();
      for (const entry of facts.time.entries) {
        const name = entry.fullName ?? 'Inconnu';
        totals.set(name, (totals.get(name) ?? 0) + entry.durationMinutes);
      }
      blocks.push({
        sourceId: 'time',
        name: 'Temps saisi ce mois-ci',
        path: `/temps${dossierQuery}`,
        kind: 'TIME',
        lines: [
          `Dossier ${facts.dossier.name}, du ${frenchDate(facts.time.from)} au ${frenchDate(facts.time.to)}.`,
          ...(facts.time.entries.length
            ? [
                `Total par personne : ${[...totals.entries()]
                  .map(([name, minutes]) => `${name} : ${duration(minutes)}`)
                  .join(' ; ')}.`,
                ...facts.time.entries
                  .slice(0, MAX_TIME)
                  .map((entry) =>
                    [
                      `- ${frenchDate(entry.workDate)}`,
                      entry.fullName ?? 'Inconnu',
                      duration(entry.durationMinutes),
                      TIME_STATUS[entry.status] ?? entry.status,
                      ...(entry.taskTitle
                        ? [`tâche « ${entry.taskTitle} »`]
                        : []),
                      ...(entry.description ? [entry.description] : []),
                    ].join(' · '),
                  ),
              ]
            : ['Aucun temps saisi sur cette période.']),
        ],
      });
    } else unavailable.push('le temps saisi');
  }

  if (facts.profitability !== undefined) {
    if (facts.profitability) {
      const { periods, basis } = facts.profitability;
      blocks.push({
        sourceId: 'profitability',
        name: 'Rentabilité',
        path: '/rentabilite',
        kind: 'TIME',
        lines: [
          'Seuls les temps approuvés comptent.',
          ...(basis
            ? [
                `Revenu : ${basis.revenue}. Estimation : ${basis.estimate} Coût : ${basis.cost}.`,
                `Attention : ${basis.warning}`,
              ]
            : []),
          ...periods.flatMap((period) => [
            `Période du ${frenchDate(period.from)} au ${frenchDate(period.to)} :`,
            ...(period.files.length
              ? [
                  ...period.files
                    .slice(0, MAX_PROFIT_FILES)
                    .flatMap((file) => profitabilityLines(file)),
                  ...(period.files.length > MAX_PROFIT_FILES
                    ? [
                        `- … et ${period.files.length - MAX_PROFIT_FILES} autre(s) dossier(s).`,
                      ]
                    : []),
                ]
              : ['- Aucun dossier visible pour vous.']),
          ]),
        ],
      });
    } else unavailable.push('la rentabilité');
  }

  const header = [
    `Date du jour : ${frenchDate(facts.today)}`,
    `Question posée par : ${facts.asker.name} (${facts.asker.role})`,
    ...(facts.dossier ? [`Dossier ouvert : ${facts.dossier.name}`] : []),
    ...(unavailable.length
      ? [
          `Non visible avec les droits de l’utilisateur : ${unavailable.join(', ')}.`,
        ]
      : []),
  ].join('\n');
  const citations: Citation[] = blocks.map((block, index) => ({
    label: `S${index + 1}`,
    chunkId: `team:${block.sourceId}`,
    sourceId: block.sourceId,
    sourceName: block.name,
    pageNumber: null,
    kind: block.kind,
    path: block.path,
  }));
  const context = [
    header,
    ...blocks.map(
      (block, index) =>
        `[S${index + 1}] ${block.name}\n${block.lines.join('\n')}`,
    ),
  ].join('\n\n');
  return { context, citations };
}
