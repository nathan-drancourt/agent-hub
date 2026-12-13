import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { loadCustom } from './agents/perso.js';
import { loadSheets } from './agents/sheet.js';
import { Bus } from './bus.js';
import { loadConfig, type Config } from './config.js';
import { openDb } from './db.js';
import { PREFIXE as DISCUSSION } from './discussions/store.js';
import { buildServer } from './hub/server.js';
import { attachNotifier } from './notify/ntfy.js';
import { Runner, type Spawner } from './runner/runner.js';
import { RunRepo } from './runs/repo.js';
import { makeSyncHooks, syncPull, type GitExec } from './sync/claude-home.js';

export type StartOverrides = {
  spawn?: Spawner;
  git?: GitExec;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
};

export type Hub = { app: FastifyInstance; runner: Runner; stop(): Promise<void> };

const RESTART_PROMPT = 'Le serveur a redémarré pendant ton tour. Reprends là où tu en étais.';

const defaultSpawn: Spawner = (cmd, args, opts) => nodeSpawn(cmd, args, { ...opts, shell: false });

/** Noms sous lesquels le Hub est joignable : adresse d'écoute, boucle locale et adresse publique. */
function allowedHosts({ host, publicUrl }: Config): Set<string> {
  // Une adresse IPv6 s'écrit entre crochets dans `Host`.
  const listen = host.includes(':') ? `[${host}]` : host.toLowerCase();
  const hosts = new Set([listen, 'localhost', '127.0.0.1']);
  if (publicUrl !== null) hosts.add(new URL(publicUrl).hostname);
  return hosts;
}

/** Reprend les lancements laissés en cours ou en pause de quota par le processus précédent. */
function recover(repo: RunRepo, runner: Runner, now: () => number): void {
  for (const run of repo.list({ states: ['running'] })) {
    // La session est enregistrée dès la ligne d'init de claude : sans elle, on relance le tour tel quel.
    // Avec elle, on reprend en rappelant le dernier message (réponse ou retouche peut-être pas encore reçue).
    const reminder = run.pendingPrompt ? `\n\nPour rappel, mon dernier message : ${run.pendingPrompt}` : '';
    const patch = run.sessionId === null ? {} : { pendingPrompt: RESTART_PROMPT + reminder };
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
  const sheets = new Map([
    ...loadSheets(config.agentsDir),
    ...loadCustom(config.persoDir, (message, err) => console.error(message, err)),
    ...loadCustom(config.discussionsDir, (message, err) => console.error(message, err), DISCUSSION),
  ]);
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
    const secrets = [env.CLAUDE_CODE_OAUTH_TOKEN, env.NTFY_URL].filter((s) => s !== undefined);
    const runner = new Runner({
      repo,
      sheets,
      config,
      spawn: overrides.spawn ?? defaultSpawn,
      hooks: makeSyncHooks(config.claudeHome, overrides.git, secrets),
      now,
      setTimer,
    });
    attachNotifier(bus, sheets, config.ntfyUrl, undefined, config.publicUrl);
    const { filesDir, webDir } = config;
    const perso = {
      dir: config.persoDir,
      claudeHome: config.claudeHome,
      refresh: () => syncPull(config.claudeHome, overrides.git, secrets),
    };
    const discussions = { dir: config.discussionsDir, claudeHome: config.claudeHome };
    const hosts = allowedHosts(config);
    const app = buildServer({ runner, repo, bus, sheets, filesDir, webDir, perso, discussions, hosts });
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

/** Vrai si ce module est le programme lancé, même à travers un lien symbolique. */
function isEntryPoint(): boolean {
  if (process.argv[1] === undefined) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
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
