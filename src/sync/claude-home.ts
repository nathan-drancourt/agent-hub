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

/** Lance `git` sans shell ; un code de sortie non nul est renvoyé, jamais levé. */
const defaultGit: GitExec = args =>
  new Promise(resolve => {
    execFile('git', args, { shell: false }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

export async function syncPull(dir: string, git: GitExec = defaultGit): Promise<void> {
  const res = await git(['-C', dir, 'pull', '--ff-only']);
  if (res.code !== 0) throw new SyncError(PULL_FAILED);
}

export async function syncPush(dir: string, message: string, git: GitExec = defaultGit): Promise<void> {
  const status = await git(['-C', dir, 'status', '--porcelain']);
  if (status.code !== 0) throw new SyncError(PUSH_FAILED);
  if (status.stdout.trim() === '') return;
  const steps = [
    ['-C', dir, 'add', '-A'],
    ['-C', dir, '-c', 'user.name=agent-hub', '-c', 'user.email=agent-hub@localhost', 'commit', '-m', message],
    ['-C', dir, 'push'],
  ];
  for (const args of steps) {
    const res = await git(args);
    if (res.code !== 0) throw new SyncError(PUSH_FAILED);
  }
}

export function makeSyncHooks(dir: string, git: GitExec = defaultGit): Hooks {
  return {
    beforeRun: async (_run: Run, _sheet: AgentSheet) => syncPull(dir, git),
    afterRun: async (run: Run, _sheet: AgentSheet) => syncPush(dir, `agent-hub: ${run.agentId} ${run.id}`, git),
  };
}
