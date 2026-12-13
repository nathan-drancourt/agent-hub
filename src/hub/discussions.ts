import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listSkills } from '../agents/perso.js';
import type { AgentSheet } from '../agents/sheet.js';
import {
  deleteDiscussion,
  discussionId,
  historyOf,
  isDiscussion,
  isSessionId,
  safePath,
  saveDiscussion,
  transcriptPath,
  workDir,
} from '../discussions/store.js';
import type { RunRepo } from '../runs/repo.js';
import type { RunState } from '../runs/state.js';
import { ApiError, parse } from './errors.js';

export type DiscussionsDeps = { dir: string; claudeHome: string };

const FICHIER_MAX = 30 * 1024 * 1024;
const SESSION_MAX = 300 * 1024 * 1024;

/** Un tour est en cours ou en attente : ni renvoi ni suppression. */
const OCCUPEE: RunState[] = ['queued', 'running', 'waiting_user', 'quota_paused'];

const meta = z.strictObject({ titre: z.string().trim().min(1).max(80), ecraser: z.boolean().optional() });
const slugParams = z.object({ slug: z.string() });

/** Écrit un flux dans un fichier, en entier ou pas du tout. */
async function ecrire(flux: Readable, cible: string, max: number): Promise<void> {
  fs.mkdirSync(path.dirname(cible), { recursive: true });
  const temporaire = `${cible}.tmp`;
  let taille = 0;
  const limite = new Transform({
    transform(bloc: Buffer, _encodage, suite) {
      taille += bloc.length;
      if (taille > max) suite(new ApiError(413, 'Fichier trop volumineux'));
      else suite(null, bloc);
    },
  });
  try {
    await pipeline(flux, limite, fs.createWriteStream(temporaire));
    fs.renameSync(temporaire, cible);
  } finally {
    fs.rmSync(temporaire, { force: true });
  }
}

export function registerDiscussions(
  app: FastifyInstance,
  { dir, claudeHome, repo, sheets, changed }: DiscussionsDeps & {
    repo: RunRepo;
    sheets: Map<string, AgentSheet>;
    /** Prévient les écrans ouverts que la liste des agents a changé. */
    changed: () => void;
  },
): void {
  /** Envois commencés : sans cela, aucun fichier n'est accepté. */
  const ouverts = new Map<string, z.infer<typeof meta>>();

  const identifiant = (params: unknown): string => {
    const id = discussionId(parse(slugParams, params).slug);
    if (id === null) throw new ApiError(400, 'Nom de discussion invalide');
    return id;
  };
  const libre = (id: string, ecraser: boolean): void => {
    const runs = repo.list().filter((r) => r.agentId === id);
    if (runs.some((r) => OCCUPEE.includes(r.state))) {
      throw new ApiError(409, 'Claude travaille sur cette discussion : réessaie quand il aura fini');
    }
    if (!ecraser && runs.some((r) => repo.events(r.id).some((e) => e.payload.hub === true))) {
      throw new ApiError(409, 'Tu as répondu à cette discussion depuis le Hub : la renvoyer effacerait ces échanges');
    }
  };
  const envoi = (id: string) => {
    const ouvert = ouverts.get(id);
    if (!ouvert) throw new ApiError(409, 'Envoi non commencé');
    return ouvert;
  };

  app.put('/api/discussions/:slug', async (req) => {
    const id = identifiant(req.params);
    const saisie = parse(meta, req.body);
    libre(id, saisie.ecraser === true);
    ouverts.set(id, saisie);
    return { id };
  });

  app.delete('/api/discussions/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    if (!isDiscussion(id) || !sheets.has(id)) throw new ApiError(404, 'Discussion introuvable');
    libre(id, true);
    deleteDiscussion(dir, claudeHome, id);
    repo.removeAgent(id);
    sheets.delete(id);
    changed();
    return { id };
  });

  // Contexte à part : les fichiers arrivent en flux, sans passer par la mémoire.
  void app.register(async (flux) => {
    flux.removeAllContentTypeParsers();
    flux.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

    flux.put('/api/discussions/:slug/files', async (req) => {
      const id = identifiant(req.params);
      envoi(id);
      const { path: relatif } = parse(z.object({ path: z.string() }), req.query);
      if (!safePath(relatif)) throw new ApiError(400, `Chemin refusé : ${relatif}`);
      await ecrire(req.body as Readable, path.join(workDir(dir, id), relatif), FICHIER_MAX);
      return { path: relatif };
    });

    // Dernière étape : la discussion n'apparaît qu'une fois complète.
    flux.put('/api/discussions/:slug/transcript', async (req, reply) => {
      const id = identifiant(req.params);
      const { titre, ecraser } = envoi(id);
      const { session } = parse(z.object({ session: z.string() }), req.query);
      if (!isSessionId(session)) throw new ApiError(400, 'Session invalide');
      const cible = transcriptPath(claudeHome, dir, id, session);
      await ecrire(req.body as Readable, cible, SESSION_MAX);
      const historique = await historyOf(
        readline.createInterface({ input: fs.createReadStream(cible), crlfDelay: Infinity }),
      );
      libre(id, ecraser === true);
      const fiche = saveDiscussion(dir, id, titre, listSkills(claudeHome));
      sheets.set(id, fiche);
      repo.removeAgent(id);
      changed();
      const run = repo.createImported(id, session, historique);
      ouverts.delete(id);
      return reply.code(201).send({ id, runId: run.id });
    });
  });
}
