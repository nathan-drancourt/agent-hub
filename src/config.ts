import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export type Config = {
  host: string;
  port: number;
  dbPath: string;
  agentsDir: string;
  /** Agents créés depuis l'interface : hors du dossier du Hub, que les mises à jour remplacent. */
  persoDir: string;
  /** Discussions envoyées depuis le PC. */
  discussionsDir: string;
  workRoot: string;
  claudeHome: string;
  /** Pièces jointes, hors du dépôt ~/.claude. */
  filesDir: string;
  claudeBin: string;
  /** Interface construite à servir ; null s'il n'y en a pas. */
  webDir: string | null;
  maxConcurrent: 1 | 2;
  ntfyUrl: string | null;
  /** Adresse publique de l’interface (liens des notifications), sans barre finale. */
  publicUrl: string | null;
  quotaRetryMinutes: number;
};

const entier = (nom: string, min: number, max: number, defaut: number) =>
  z
    .string()
    .regex(/^\d+$/, `${nom} doit être un entier`)
    .transform(Number)
    .pipe(z.number().int().min(min, `${nom} doit valoir au moins ${min}`).max(max, `${nom} doit valoir au plus ${max}`))
    .optional()
    .transform((v) => v ?? defaut);

const texte = (defaut: string) =>
  z
    .string()
    .min(1)
    .optional()
    .transform((v) => v ?? defaut);

/** `web/` à côté du code : `dist/web` une fois construit, absent en développement. */
function builtWeb(): string | null {
  const dir = fileURLToPath(new URL('./web', import.meta.url));
  return fs.existsSync(dir) ? dir : null;
}

const schema = z.object({
  HOST: z.string({ error: 'HOST est obligatoire (127.0.0.1 derrière le proxy HTTPS)' }).min(1, 'HOST est obligatoire (127.0.0.1 derrière le proxy HTTPS)'),
  PORT: entier('PORT', 0, 65535, 8787),
  DB_PATH: texte('/var/lib/agent-hub/hub.db'),
  AGENTS_DIR: texte('./agents'),
  AGENTS_PERSO_DIR: texte('/var/lib/agent-hub/perso'),
  DISCUSSIONS_DIR: texte('/var/lib/agent-hub/discussions'),
  WORK_ROOT: texte('/srv/work'),
  CLAUDE_HOME: texte(path.join(os.homedir(), '.claude')),
  CLAUDE_BIN: texte('claude'),
  FILES_DIR: texte('/var/lib/agent-hub/files'),
  WEB_DIR: z.string().min(1).optional(),
  MAX_CONCURRENT: entier('MAX_CONCURRENT', 1, 2, 1),
  NTFY_URL: z.url({ error: 'NTFY_URL doit être une URL valide' }).optional(),
  PUBLIC_URL: z
    .url({ protocol: /^https?$/, error: 'PUBLIC_URL doit être une URL http ou https' })
    .transform((v) => {
      // Identifiants, paramètres et ancre écartés : on y ajoute `/#/run/<id>`.
      const url = new URL(v);
      return url.origin + url.pathname.replace(/\/+$/, '');
    })
    .optional(),
  QUOTA_RETRY_MINUTES: entier('QUOTA_RETRY_MINUTES', 1, 24 * 60, 30),
});

export function loadConfig(env: Record<string, string | undefined>): Config {
  const res = schema.safeParse(env);
  if (!res.success) {
    const details = res.error.issues.map((i) => `${i.path.join('.')} : ${i.message}`).join(' ; ');
    throw new Error(`Configuration invalide : ${details}`);
  }
  const e = res.data;
  return {
    host: e.HOST,
    port: e.PORT,
    dbPath: e.DB_PATH,
    agentsDir: e.AGENTS_DIR,
    persoDir: e.AGENTS_PERSO_DIR,
    discussionsDir: e.DISCUSSIONS_DIR,
    workRoot: e.WORK_ROOT,
    claudeHome: e.CLAUDE_HOME,
    filesDir: e.FILES_DIR,
    claudeBin: e.CLAUDE_BIN,
    webDir: e.WEB_DIR === undefined ? builtWeb() : path.resolve(e.WEB_DIR),
    maxConcurrent: e.MAX_CONCURRENT as 1 | 2,
    ntfyUrl: e.NTFY_URL ?? null,
    publicUrl: e.PUBLIC_URL ?? null,
    quotaRetryMinutes: e.QUOTA_RETRY_MINUTES,
  };
}
