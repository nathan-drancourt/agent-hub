import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentSheet } from '../agents/sheet.js';
import type { Config } from '../config.js';
import type { Run, RunRepo } from '../runs/repo.js';
import { buildClaudeArgs, buildInitialPrompt, parseOutcome } from './command.js';
import { permissionEnv } from './permissions.js';
import { StreamAccumulator } from './stream.js';
import { IllegalTransition } from '../runs/state.js';

export type Spawner = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
) => ChildProcessWithoutNullStreams;

export type Hooks = {
  beforeRun(run: Run, sheet: AgentSheet): Promise<void>;
  afterRun(run: Run, sheet: AgentSheet): Promise<void>;
};

export type RunnerDeps = {
  repo: RunRepo;
  sheets: Map<string, AgentSheet>;
  config: Config;
  spawn: Spawner;
  hooks?: Hooks;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
};

const TICK_INTERVAL_MS = 15_000;
const RETRY_PROMPT = 'La tentative précédente a échoué. Reprends là où tu en étais.';
/** Délai laissé à claude pour s'arrêter après SIGTERM, avant SIGKILL. */
const KILL_GRACE_MS = 10_000;

/** Seules variables transmises à claude : jamais de clé API ni la configuration du Hub. */
const CHILD_ENV = [
  'HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ', 'USER', 'LOGNAME', 'SHELL',
  'CLAUDE_CODE_OAUTH_TOKEN', 'GIT_TERMINAL_PROMPT',
  // Windows (tests) : nécessaires au démarrage de node.
  ...(process.platform === 'win32'
    ? ['SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT', 'ComSpec']
    : []),
];

/**
 * Environnement de claude : liste blanche, plus la configuration du hook de permission propre à la
 * fiche (jamais héritée du processus du Hub).
 */
export function childEnv(sheet: AgentSheet): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CHILD_ENV) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return { ...env, ...permissionEnv(sheet) };
}

const NO_HOOKS: Hooks = { beforeRun: async () => {}, afterRun: async () => {} };

/** Un lancement qui occupe une place : `beforeRun` en cours, processus vivant ou `afterRun` en cours. */
type Slot = {
  child: ChildProcessWithoutNullStreams | null;
  /** Vrai dès que l'issue du tour est décidée (fin normale, délai, annulation) : une seule transition. */
  settled: boolean;
  /** Vrai dès que le processus s'est fermé : plus rien à tuer. */
  closed: boolean;
};

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Découpe un flux texte en lignes, en gardant la ligne incomplète jusqu'au morceau suivant. */
function lineSplitter(onLine: (line: string) => void) {
  let rest = '';
  return {
    push(chunk: string) {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop()!;
      for (const p of parts) onLine(p.replace(/\r$/, ''));
    },
    flush() {
      if (rest !== '') onLine(rest.replace(/\r$/, ''));
      rest = '';
    },
  };
}

export class Runner {
  private readonly repo: RunRepo;
  private readonly sheets: Map<string, AgentSheet>;
  private readonly config: Config;
  private readonly spawn: Spawner;
  private readonly hooks: Hooks;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly slots = new Map<string, Slot>();
  private idleWaiters: (() => void)[] = [];
  private stopped = false;

  constructor(deps: RunnerDeps) {
    this.repo = deps.repo;
    this.sheets = deps.sheets;
    this.config = deps.config;
    this.spawn = deps.spawn;
    this.hooks = deps.hooks ?? NO_HOOKS;
    this.now = deps.now;
    this.setTimer = deps.setTimer;
    const periodic = () => {
      if (this.stopped) return;
      this.tick();
      this.setTimer(periodic, TICK_INTERVAL_MS);
    };
    this.setTimer(periodic, TICK_INTERVAL_MS);
  }

  enqueue(agentId: string, input: Record<string, string>): Run {
    const sheet = this.sheets.get(agentId);
    if (!sheet) throw new Error(`Agent inconnu : ${agentId}`);
    const run = this.repo.create(agentId, input, buildInitialPrompt(sheet, input));
    this.tick();
    return run;
  }

  answer(runId: string, text: string): Run {
    const run = this.repo.apply(runId, 'answer', { pendingPrompt: text });
    this.tick();
    return run;
  }

  retouch(runId: string, text: string): Run {
    const run = this.repo.apply(runId, 'retouch', { pendingPrompt: text });
    this.tick();
    return run;
  }

  validate(runId: string): Run {
    return this.repo.apply(runId, 'validate');
  }

  reject(runId: string): Run {
    return this.repo.apply(runId, 'reject');
  }

  /** Relance demandée par l'utilisateur, après une erreur ou sans attendre la fin d'une pause de quota. */
  retry(runId: string): Run {
    const current = this.repo.get(runId);
    if (!current) throw new Error(`Lancement introuvable : ${runId}`);
    // La table autorise aussi `requeue` depuis running (redémarrage du serveur) : pas pour l'utilisateur.
    if (current.state !== 'error' && current.state !== 'quota_paused') {
      throw new IllegalTransition(current.state, 'requeue');
    }
    // Après une erreur avec session, on reprend en rappelant le dernier message ; sinon le prompt reste tel quel.
    // Un rappel déjà présent n'est pas empilé par une nouvelle relance.
    const resume =
      current.state === 'error' && current.sessionId !== null && !current.pendingPrompt?.startsWith(RETRY_PROMPT);
    const reminder = current.pendingPrompt ? `\n\nPour rappel, mon dernier message : ${current.pendingPrompt}` : '';
    const run = this.repo.apply(runId, 'requeue', resume ? { pendingPrompt: RETRY_PROMPT + reminder } : {});
    this.tick();
    return run;
  }

  cancel(runId: string): Run {
    const slot = this.slots.get(runId);
    if (slot && !slot.settled) {
      slot.settled = true;
      if (slot.child) this.terminate(slot.child, slot);
    }
    const run = this.repo.apply(runId, 'cancel');
    this.tick();
    return run;
  }

  /** Arrête le tick périodique de 15 s : plus aucun passage n'est programmé. */
  stop(): void {
    this.stopped = true;
  }

  /** Arme la reprise d'un lancement en pause de quota, à `resumeAt` (tout de suite si l'heure est passée). */
  scheduleQuotaResume(run: Run): void {
    const delay = Math.max(0, (run.resumeAt ?? this.now()) - this.now());
    this.setTimer(() => {
      // Une relance manuelle suivie d'une nouvelle pause laisse ce minuteur périmé : il ne fait rien.
      const current = this.repo.get(run.id);
      if (current?.state !== 'quota_paused' || current.resumeAt !== run.resumeAt) return;
      this.repo.apply(run.id, 'requeue');
      this.tick();
    }, delay);
  }

  tick(): void {
    if (this.stopped || this.slots.size >= this.config.maxConcurrent) return;
    const queued = this.repo.list({ states: ['queued'] }).reverse();
    for (const run of queued) {
      if (this.slots.size >= this.config.maxConcurrent) break;
      // La liste peut être périmée : un tick imbriqué a pu prendre ce lancement ou changer son état.
      if (this.slots.has(run.id) || this.repo.get(run.id)?.state !== 'queued') continue;
      const slot: Slot = { child: null, settled: false, closed: false };
      this.slots.set(run.id, slot);
      void this.execute(run, slot);
    }
  }

  idle(): Promise<void> {
    if (this.slots.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Occupe la place du lancement et la libère toujours, même sur une erreur inattendue. */
  private async execute(queued: Run, slot: Slot): Promise<void> {
    try {
      // Si un processus a été lancé, c'est sa fin (onEnd) qui libère la place.
      if (await this.launch(queued, slot)) return;
    } catch (err) {
      slot.settled = true;
      this.recordRunnerError(queued.id, err);
    }
    this.release(queued.id, slot);
  }

  /** Lance le tour ; renvoie vrai si un processus `claude` tourne désormais pour ce lancement. */
  private async launch(queued: Run, slot: Slot): Promise<boolean> {
    const sheet = this.sheets.get(queued.agentId);
    if (!sheet) {
      slot.settled = true;
      this.repo.apply(queued.id, 'start');
      this.repo.apply(queued.id, 'fail', { error: `Agent inconnu : ${queued.agentId}` });
      return false;
    }
    try {
      await this.hooks.beforeRun(queued, sheet);
    } catch (err) {
      if (!slot.settled) {
        slot.settled = true;
        this.repo.apply(queued.id, 'start');
        this.repo.apply(queued.id, 'fail', { error: message(err) });
      }
      return false;
    }
    // Annulé pendant beforeRun : on ne lance rien.
    if (slot.settled) return false;

    const run = this.repo.apply(queued.id, 'start');
    const cwd = sheet.livrable === 'deploiement' ? path.join(this.config.workRoot, run.agentId, run.id) : sheet.dossier;
    const env = childEnv(sheet);

    let child: ChildProcessWithoutNullStreams;
    try {
      if (sheet.livrable === 'deploiement') fs.mkdirSync(cwd, { recursive: true });
      if (sheet.ecriture !== null) fs.mkdirSync(sheet.ecriture, { recursive: true });
      child = this.spawn(this.config.claudeBin, buildClaudeArgs(sheet, run.sessionId), { cwd, env });
    } catch (err) {
      slot.settled = true;
      this.repo.apply(run.id, 'fail', { error: message(err) });
      return false;
    }
    slot.child = child;

    const acc = new StreamAccumulator();
    let sessionId = run.sessionId;
    const stdout = lineSplitter((line) => {
      for (const e of acc.push(line)) this.repo.appendEvent(run.id, e);
      // Enregistrée dès qu'elle est connue : un tour interrompu ou trop long reste reprenable.
      const seen = acc.result().sessionId;
      if (seen !== null && seen !== sessionId) {
        sessionId = seen;
        this.repo.setSession(run.id, seen);
      }
    });
    const stderr = lineSplitter((line) => {
      if (line.trim() !== '') this.repo.appendEvent(run.id, { kind: 'stderr', payload: { line } });
    });

    let ended = false;
    const onEnd = async (code: number | null, spawnError: Error | null) => {
      if (ended) return;
      ended = true;
      slot.closed = true;
      try {
        stdout.flush();
        stderr.flush();
        if (!slot.settled) {
          slot.settled = true;
          this.conclude(run.id, acc, code, spawnError);
        }
      } catch (err) {
        this.recordRunnerError(run.id, err);
      }
      // Toujours après un processus lancé, quelle que soit l'issue (fin, délai, annulation) :
      // claude a pu modifier des fichiers que afterRun doit pousser.
      try {
        await this.hooks.afterRun(this.repo.get(run.id)!, sheet);
      } catch (err) {
        this.safeAppend(run.id, { afterRunError: message(err) });
      }
      this.release(run.id, slot);
    };
    child.on('error', (err) => void onEnd(null, err));
    child.on('close', (code) => void onEnd(code, null));

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => stdout.push(chunk));
    child.stderr.on('data', (chunk: string) => stderr.push(chunk));
    // Le processus peut se terminer avant d'avoir lu son entrée : EPIPE sans conséquence.
    child.stdin.on('error', () => {});
    child.stdin.write(run.pendingPrompt ?? '');
    child.stdin.end();

    this.setTimer(() => {
      if (slot.settled) return;
      slot.settled = true;
      this.terminate(child, slot);
      try {
        this.repo.apply(run.id, 'fail', { error: `Délai dépassé (${sheet.delaiMaxMinutes} min)` });
      } catch (err) {
        this.recordRunnerError(run.id, err);
      }
    }, sheet.delaiMaxMinutes * 60_000);
    return true;
  }

  /** SIGTERM, puis SIGKILL si le processus ne s'est toujours pas fermé après le délai de grâce. */
  private terminate(child: ChildProcessWithoutNullStreams, slot: Slot): void {
    child.kill('SIGTERM');
    this.setTimer(() => {
      if (!slot.closed) child.kill('SIGKILL');
    }, KILL_GRACE_MS);
  }

  /** Décide l'issue d'un tour terminé normalement. */
  private conclude(runId: string, acc: StreamAccumulator, code: number | null, spawnError: Error | null): void {
    const res = acc.result();
    const sessionId = res.sessionId ?? undefined;
    if (res.quotaHit) {
      const paused = this.repo.apply(runId, 'quota', {
        sessionId,
        resumeAt: this.now() + this.config.quotaRetryMinutes * 60_000,
      });
      this.scheduleQuotaResume(paused);
      return;
    }
    if (spawnError) {
      this.repo.apply(runId, 'fail', { sessionId, error: `Impossible de lancer claude : ${spawnError.message}` });
      return;
    }
    if (code !== 0 || res.isError) {
      const error = res.isError && res.finalText ? res.finalText : `claude s'est arrêté avec le code ${code}`;
      this.repo.apply(runId, 'fail', { sessionId, error });
      return;
    }
    const outcome = parseOutcome(res.finalText ?? '');
    this.repo.apply(runId, outcome.kind === 'question' ? 'question' : 'deliver', { sessionId, outcomeText: outcome.text });
  }

  /** Erreur imprévue du Runner : journalisée, et le lancement passe en erreur s'il est resté en cours ou en file. */
  private recordRunnerError(runId: string, err: unknown): void {
    this.safeAppend(runId, { runnerError: message(err) });
    try {
      const state = this.repo.get(runId)?.state;
      if (state === 'queued') this.repo.apply(runId, 'start');
      if (state === 'queued' || state === 'running') this.repo.apply(runId, 'fail', { error: message(err) });
    } catch (again) {
      this.safeAppend(runId, { runnerError: message(again) });
    }
  }

  private safeAppend(runId: string, payload: Record<string, unknown>): void {
    try {
      this.repo.appendEvent(runId, { kind: 'system', payload });
    } catch {
      // Base indisponible : rien de plus à faire sans risquer une erreur non rattrapée.
    }
  }

  /** Libère la place du lancement, démarre la suite de la file et réveille `idle()` si tout est calme. */
  private release(runId: string, slot: Slot): void {
    if (this.slots.get(runId) !== slot) return;
    this.slots.delete(runId);
    this.tick();
    if (this.slots.size === 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }
}
