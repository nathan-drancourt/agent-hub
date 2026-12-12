import { execFile } from 'node:child_process';
import type { AgentSheet } from '../agents/sheet.js';
import type { Hooks } from '../runner/runner.js';
import type { Run } from '../runs/repo.js';

export type GitExec = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export class SyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncError';
  }
}

const PULL_FAILED = 'Synchro de ~/.claude impossible : conflit ou réseau';
const PUSH_FAILED = 'Synchro de ~/.claude impossible : envoi refusé';
const SECRET_FOUND = 'Synchro de ~/.claude impossible : un secret a été détecté';

const IDENTITY = ['-c', 'user.name=agent-hub', '-c', 'user.email=agent-hub@localhost'];
const GIT_TIMEOUT_MS = 120_000;
const GIT_MAX_BUFFER = 10 * 1024 * 1024;
/** En dessous, une valeur « secrète » est trop courte pour être recherchée sans faux positifs. */
const SECRET_MIN_LENGTH = 12;
const SSH_COMMAND = 'ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4';

/**
 * Lance `git` sans shell ; un code de sortie non nul est renvoyé, jamais levé.
 * Ne reste jamais bloqué : aucune invite (git ou ssh) et arrêt forcé au bout du délai, compté comme un échec.
 */
export const createGit = (timeoutMs = GIT_TIMEOUT_MS): GitExec => args =>
  new Promise(resolve => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    env.GIT_SSH_COMMAND ??= SSH_COMMAND;
    const options = { shell: false, timeout: timeoutMs, killSignal: 'SIGKILL' as const, maxBuffer: GIT_MAX_BUFFER, env };
    execFile('git', args, options, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

const defaultGit: GitExec = createGit();

export async function syncPull(dir: string, git: GitExec = defaultGit): Promise<void> {
  const fetch = await git(['-C', dir, 'fetch']);
  if (fetch.code !== 0) throw new SyncError(PULL_FAILED);
  // Sans commit local à rejouer, une avance rapide donne le même résultat que le rebase et tolère les fichiers
  // restés modifiés (tour interrompu, secret détecté) que le rebase refuserait à chaque tour.
  if ((await countCommits(dir, '@{u}..HEAD', git, PULL_FAILED)) === 0) {
    const merge = await git(['-C', dir, 'merge', '--ff-only', '@{u}']);
    if (merge.code !== 0) throw new SyncError(PULL_FAILED);
    return;
  }
  const rebase = await git(['-C', dir, ...IDENTITY, 'rebase', '@{u}']);
  if (rebase.code !== 0) {
    await git(['-C', dir, 'rebase', '--abort']);
    throw new SyncError(PULL_FAILED);
  }
}

/** Nombre de commits d'une plage git, par exemple `@{u}..HEAD` (commits pas encore envoyés). */
async function countCommits(dir: string, range: string, git: GitExec, failure: string): Promise<number> {
  const res = await git(['-C', dir, 'rev-list', '--count', range]);
  if (res.code !== 0) throw new SyncError(failure);
  return Number(res.stdout.trim());
}

/** Indexe tout et commite, sauf si l'index contient un des secrets : il est alors vidé. */
async function commitAll(dir: string, message: string, git: GitExec, secrets: string[]): Promise<void> {
  const run = async (args: string[]) => {
    const res = await git(['-C', dir, ...args]);
    if (res.code !== 0) throw new SyncError(PUSH_FAILED);
    return res.stdout;
  };
  await run(['add', '-A']);
  const searched = secrets.filter(s => s.length >= SECRET_MIN_LENGTH);
  if (searched.length > 0) {
    // --text : les fichiers binaires sont fouillés aussi.
    const diff = await run(['diff', '--cached', '--text', '--no-ext-diff', '--no-textconv']);
    if (searched.some(s => diff.includes(s))) {
      await run(['reset', '-q']);
      throw new SyncError(SECRET_FOUND);
    }
  }
  await run([...IDENTITY, 'commit', '-m', message]);
}

export async function syncPush(
  dir: string,
  message: string,
  git: GitExec = defaultGit,
  secrets: string[] = [],
): Promise<void> {
  const status = await git(['-C', dir, 'status', '--porcelain']);
  if (status.code !== 0) throw new SyncError(PUSH_FAILED);
  if (status.stdout.trim() !== '') await commitAll(dir, message, git, secrets);
  // Rien à commiter : un envoi refusé à un tour précédent est retenté.
  else if ((await countCommits(dir, '@{u}..HEAD', git, PUSH_FAILED)) === 0) return;
  const push = await git(['-C', dir, 'push']);
  if (push.code !== 0) throw new SyncError(PUSH_FAILED);
}

export function makeSyncHooks(dir: string, git: GitExec = defaultGit, secrets: string[] = []): Hooks {
  return {
    beforeRun: async (_run: Run, _sheet: AgentSheet) => syncPull(dir, git),
    afterRun: async (run: Run, _sheet: AgentSheet) =>
      syncPush(dir, `agent-hub: ${run.agentId} ${run.id}`, git, secrets),
  };
}
