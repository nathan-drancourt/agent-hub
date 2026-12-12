import type { AgentView } from '../../src/hub/server.js';
import type { Run } from '../../src/runs/repo.js';
import type { RunState } from '../../src/runs/state.js';
import type { Ev } from './store.js';

export type RoomState = 'question' | 'travaille' | 'pret' | 'erreur' | 'pause' | 'file' | 'planifie' | 'repos';

/** Du plus prioritaire au moins prioritaire. */
const ROOM_PRIORITY: [RunState, RoomState][] = [
  ['waiting_user', 'question'],
  ['running', 'travaille'],
  ['delivered', 'pret'],
  ['error', 'erreur'],
  ['quota_paused', 'pause'],
  ['queued', 'file'],
];

export function roomState(agent: AgentView, runs: Run[]): RoomState {
  const states = new Set(runs.filter((r) => r.agentId === agent.id).map((r) => r.state));
  const found = ROOM_PRIORITY.find(([state]) => states.has(state));
  if (found) return found[1];
  return agent.planification === null ? 'repos' : 'planifie';
}

const TODO_ORDER: RunState[] = ['waiting_user', 'delivered', 'error'];

/** Lancements qui attendent une action : questions, livrables puis erreurs, le plus récent d'abord. */
export function todo(runs: Run[]): Run[] {
  return runs
    .filter((r) => TODO_ORDER.includes(r.state))
    .sort((a, b) => TODO_ORDER.indexOf(a.state) - TODO_ORDER.indexOf(b.state) || b.updatedAt - a.updatedAt);
}

const TEXT_MAX = 120;

const EXCERPT_MAX = 200;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Texte d'une carte « À traiter » : un livrable peut être très long, la carte n'en montre que le début. */
export function excerpt(run: Run): string {
  if (run.state === 'error') return clip(run.error ?? 'Le lancement a échoué', EXCERPT_MAX);
  const text = clip(run.outcomeText ?? '', EXCERPT_MAX);
  return run.state === 'waiting_user' ? `« ${text} »` : text;
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

export const basename = (file: string): string => file.split(/[\\/]/).at(-1)!;

function toolLine(name: string, input: Record<string, unknown>): string {
  const file = asText(input.file_path);
  if (name === 'Skill' && asText(input.skill)) return `Skill ${asText(input.skill)} chargé`;
  if (name === 'Read' && file) return `Lecture de ${basename(file)}`;
  if ((name === 'Write' || name === 'Edit') && file) return `Écriture de ${basename(file)}`;
  if (name === 'Glob' || name === 'Grep') return 'Recherche';
  if (name === 'Bash') {
    const script = /^node\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(asText(input.command));
    return script ? `Script ${basename((script[1] ?? script[2] ?? script[3])!)}` : 'Commande';
  }
  return `Outil ${name}`;
}

/** Ligne du fil pour un événement ; null s'il ne s'affiche pas. */
export function eventLine({ kind, payload }: Ev): string | null {
  switch (kind) {
    case 'init':
      return 'Démarrage';
    case 'tool':
      return toolLine(asText(payload.name), (payload.input ?? {}) as Record<string, unknown>);
    case 'tool_result':
      return payload.isError === true ? 'Refusé ou en échec' : null;
    case 'text': {
      const first = asText(payload.text).trim().split('\n')[0]!.trim();
      if (first === '') return null;
      // Les marqueurs de fin de tour sont une consigne entre le Hub et claude, pas du texte à lire.
      if (first.startsWith('<<LIVRABLE>>')) return 'Livrable rédigé';
      if (first.startsWith('<<QUESTION>>')) return 'Question posée';
      return clip(first, TEXT_MAX);
    }
    case 'system': {
      const error = asText(payload.runnerError) || asText(payload.afterRunError);
      return error ? `Erreur : ${error}` : null;
    }
    default:
      return null;
  }
}

export function quotaBanner(runs: Run[]): string | null {
  const paused = runs.filter((r) => r.state === 'quota_paused');
  if (paused.length === 0) return null;
  const times = paused.flatMap((r) => (r.resumeAt === null ? [] : [r.resumeAt]));
  if (times.length === 0) return 'Abonnement en pause';
  const at = new Date(Math.min(...times)).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return `Abonnement en pause · reprise vers ${at}`;
}

/** Les lancements d'un agent, le plus récent d'abord. */
export function agentRuns(agentId: string, runs: Run[]): Run[] {
  return runs.filter((r) => r.agentId === agentId).sort((a, b) => b.createdAt - a.createdAt);
}

const STATE_LABELS: Record<RunState, string> = {
  queued: 'En file',
  running: 'En cours',
  waiting_user: 'Question',
  delivered: 'Livrable prêt',
  validated: 'Validé',
  rejected: 'Rejeté',
  error: 'Erreur',
  quota_paused: 'En pause',
  cancelled: 'Annulé',
};

/** État d'un lancement en clair ; en cours, avec la durée du tour tirée de son journal. */
export function stateLabel(run: Run, events: Ev[], now: number): string {
  const label = STATE_LABELS[run.state];
  if (run.state !== 'running') return label;
  const started = events.findLast((e) => e.kind === 'init')?.ts;
  const minutes = started === undefined ? 0 : Math.floor((now - started) / 60_000);
  return minutes > 0 ? `${label} · ${minutes} min` : label;
}

/** Ce qui a été demandé : le texte saisi et les noms des pièces jointes (jamais leur chemin sur le serveur). */
export function requestSummary(run: Run, agent: AgentView | undefined): { text: string; files: string[] } {
  const values = (type: 'texte' | 'fichier') =>
    (agent?.entrees ?? []).filter((e) => e.type === type).flatMap((e) => (run.input[e.cle] ? [run.input[e.cle]!] : []));
  return { text: values('texte').join(' · '), files: values('fichier').map(basename) };
}
