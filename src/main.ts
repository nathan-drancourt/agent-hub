import { spawn as nodeSpawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { loadSheets } from './agents/sheet.js';
import { Bus } from './bus.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { buildServer } from './hub/server.js';
import { attachNotifier } from './notify/ntfy.js';
import { Runner, type Spawner } from './runner/runner.js';
import { RunRepo } from './runs/repo.js';
import { makeSyncHooks, type GitExec } from './sync/claude-home.js';

export type StartOverrides = {
  spawn?: Spawner;
  git?: GitExec;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
};

export type Hub = { app: FastifyInstance; runner: Runner; stop(): Promise<void> };

const RESTART_PROMPT = 'Le serveur a redémarré pendant ton tour. Reprends là où tu en étais.';

const defaultSpawn: Spawner = (cmd, args, opts) => nodeSpawn(cmd, args, { ...opts, shell: false });

/** Reprend les lancements laissés en cours ou en pause de quota par le processus précédent. */
function recover(repo: RunRepo, runner: Runner, now: () => number): void {
  for (const run of repo.list({ states: ['running'] })) {
    // Sans session (arrêt avant la ligne d'init de claude), rien à reprendre : on relance le tour tel quel.
    const patch = run.sessionId === null ? {} : { pendingPrompt: RESTART_PROMPT };
    repo.apply(run.id, 'requeue', patch);
  }
  for (const run of repo.list({ states: ['quota_paused'] })) {
    if (run.resumeAt === null || run.resumeAt <= now()) repo.apply(run.id, 'requeue');
    else runner.scheduleQuotaResume(run);
  }
  runner.tick();
}

export async function start(env: Record<string, string | undefined>, overrides: StartOverrides = {}): Promise<Hub> {
  const config = loadConfig(env);
  const sheets = loadSheets(config.agentsDir);
  const db = openDb(config.dbPath);
  let stopped = false;
  const now = overrides.now ?? Date.now;
  const setTimer =
    overrides.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        if (!stopped) fn();
      }, ms);
      t.unref();
      return t;
    });

  try {
    const bus = new Bus();
    const repo = new RunRepo(db, bus, now);
    const runner = new Runner({
      repo,
      sheets,
      config,
      spawn: overrides.spawn ?? defaultSpawn,
      hooks: makeSyncHooks(config.claudeHome, overrides.git),
      now,
      setTimer,
    });
    attachNotifier(bus, sheets, config.ntfyUrl);
    const app = buildServer({ runner, repo, bus, sheets });
    try {
      await app.listen({ host: config.host, port: config.port });
    } catch (err) {
      runner.stop();
      await app.close();
      throw err;
    }
    recover(repo, runner, now);

    const stop = async (): Promise<void> => {
      stopped = true;
      runner.stop();
      await app.close();
      db.close();
    };
    return { app, runner, stop };
  } catch (err) {
    stopped = true;
    if (db.open) db.close();
    throw err;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start(process.env).then(
    (hub) => {
      const { address, port } = hub.app.server.address() as AddressInfo;
      console.log(`Agent Hub à l'écoute sur http://${address}:${port}`);
      const shutdown = () => {
        hub.stop().then(
          () => process.exit(0),
          () => process.exit(0),
        );
      };
      process.once('SIGTERM', shutdown);
      process.once('SIGINT', shutdown);
    },
    (err: unknown) => {
      console.error(`Démarrage impossible : ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
