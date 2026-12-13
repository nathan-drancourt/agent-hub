import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { customInput, deleteCustom, isCustom, listSkills, saveCustom } from '../agents/perso.js';
import type { AgentSheet } from '../agents/sheet.js';
import type { Bus, HubEvent } from '../bus.js';
import { isDiscussion } from '../discussions/store.js';
import type { Runner } from '../runner/runner.js';
import type { Run, RunRepo } from '../runs/repo.js';
import { IllegalTransition, type RunState } from '../runs/state.js';
import { registerDiscussions, type DiscussionsDeps } from './discussions.js';
import { ApiError, invalid, parse } from './errors.js';
import {
  listDeliverables,
  readDeliverable,
  saveUpload,
  UnsupportedFileType,
  UPLOAD_MAX_BYTES,
  uploadPath,
} from './files.js';

export type ServerDeps = {
  runner: Runner;
  repo: RunRepo;
  bus: Bus;
  sheets: Map<string, AgentSheet>;
  /** Agents créés depuis l'interface ; absent : pas de création. */
  perso?: { dir: string; claudeHome: string; refresh(): Promise<void> };
  /** Discussions envoyées depuis le PC ; absent : pas d'envoi. */
  discussions?: DiscussionsDeps;
  /** Dossier des pièces jointes. */
  filesDir: string;
  /** Interface construite, servie à la racine ; absente ou introuvable : API seule. */
  webDir?: string | null;
  /** Noms d’hôte acceptés (minuscules, sans port) dans `Host` et `Origin` ; absent : pas de contrôle. */
  hosts?: ReadonlySet<string>;
  /** Journal des erreurs internes ; stderr par défaut (journald en production). */
  log?: (message: string, err: unknown) => void;
};

/** Ce que l'interface reçoit d'une fiche : ni permissions, ni dossiers, ni scripts. */
export type AgentView = Pick<AgentSheet, 'id' | 'nom' | 'couleur' | 'skills' | 'entrees' | 'livrable' | 'planification'> & {
  /** Créé depuis l'interface, donc modifiable et supprimable. */
  modifiable: boolean;
  /** Discussion envoyée depuis le PC : elle s'affiche comme une messagerie. */
  conversation: boolean;
};

const toView = ({ id, nom, couleur, skills, entrees, livrable, planification }: AgentSheet): AgentView => ({
  id,
  nom,
  couleur,
  skills,
  entrees,
  livrable,
  planification,
  modifiable: isCustom(id),
  conversation: isDiscussion(id),
});

/** Nom d'hôte d'un en-tête `Host`, en minuscules et sans port ; null si l'en-tête est mal formé. */
function hostName(header: string | undefined): string | null {
  return /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d+)?$/i.exec(header ?? '')?.[1]?.toLowerCase() ?? null;
}

/** Nom d'hôte d'un en-tête `Origin` http(s) ; null pour `null` ou tout autre schéma. */
function originName(header: string): string | null {
  const match = /^https?:\/\/([^/]+)$/i.exec(header);
  return match ? hostName(match[1]) : null;
}

/** Clé par état : TypeScript exige qu'aucun état ne manque. */
const RUN_STATES: Record<RunState, true> = {
  queued: true,
  running: true,
  waiting_user: true,
  delivered: true,
  validated: true,
  rejected: true,
  error: true,
  quota_paused: true,
  cancelled: true,
};

const createBody = z.object({ agentId: z.string().min(1), input: z.record(z.string(), z.string()) });
const textBody = z.object({ text: z.string() });
const idParams = z.object({ id: z.string() });

/** Un lancement dans l'un de ces états a encore besoin de la fiche de son agent. */
const EN_COURS: RunState[] = ['queued', 'running', 'waiting_user', 'quota_paused', 'delivered'];

/** Message français d'une erreur 4xx de Fastify, qui garde son statut d'origine. */
function clientErrorMessage(status: number): string {
  if (status === 413) return 'Requête trop volumineuse';
  if (status === 415) return 'Type de contenu non pris en charge';
  return 'Requête invalide';
}

/** `Content-Disposition` d'un téléchargement : nom de repli en ASCII et nom exact (RFC 5987). */
function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const exact = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${exact}`;
}

/** Vérifie que l'entrée correspond exactement aux `entrees` déclarées par la fiche. */
function checkInput(sheet: AgentSheet, input: Record<string, string>): void {
  const declared = new Set(sheet.entrees.map((e) => e.cle));
  for (const key of Object.keys(input)) {
    if (!declared.has(key)) throw new ApiError(400, `Entrée invalide : ${key}`);
  }
  for (const entry of sheet.entrees) {
    const value = input[entry.cle];
    const ok =
      value !== undefined &&
      value.trim() !== '' &&
      (entry.type !== 'choix' || (entry.options ?? []).includes(value));
    if (!ok) throw new ApiError(400, `Entrée invalide : ${entry.cle}`);
  }
}

/** Remplace l'identifiant de chaque entrée « fichier » par le chemin absolu de la pièce jointe. */
function resolveFiles(sheet: AgentSheet, input: Record<string, string>, filesDir: string): Record<string, string> {
  const resolved = { ...input };
  for (const { cle, type } of sheet.entrees) {
    if (type !== 'fichier') continue;
    const file = uploadPath(filesDir, input[cle]!);
    if (file === null) throw new ApiError(400, `Entrée invalide : ${cle}`);
    resolved[cle] = file;
  }
  return resolved;
}

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { runner, repo, bus, sheets, filesDir } = deps;
  const log = deps.log ?? ((message: string, err: unknown) => console.error(message, err));
  const app = Fastify({
    logger: false,
    // Erreurs du routeur (URL mal encodée, paramètre trop long) : sans cette option, Fastify répond en anglais.
    frameworkErrors: (err, _req, reply: FastifyReply) => {
      const status = err.code === 'FST_ERR_MAX_PARAM_LENGTH' ? 414 : 400;
      void reply.code(status).send({ erreur: 'Requête invalide' });
    },
  });

  app.setErrorHandler((err: unknown, _req, reply: FastifyReply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ erreur: err.message });
    if (err instanceof IllegalTransition) {
      return reply.code(409).send({ erreur: `Ce lancement n'attend pas cette action (état : ${err.from})` });
    }
    const status = (err as { statusCode?: unknown }).statusCode;
    // Erreurs de Fastify lui-même (JSON cassé, type de contenu refusé…) : statut d'origine, message français.
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send({ erreur: clientErrorMessage(status) });
    }
    log('Erreur interne du hub', err);
    return reply.code(500).send({ erreur: 'Erreur interne du serveur' });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ erreur: 'Route introuvable' }));

  // Un seul couple d'écouteurs du Bus pour tout le serveur, diffusé à chaque socket ouverte.
  const sockets = new Set<WebSocket>();
  const broadcast = (message: unknown) => {
    try {
      const data = JSON.stringify(message);
      for (const socket of sockets) {
        try {
          socket.send(data);
        } catch {
          // Socket en cours de fermeture : le message est perdu pour elle seule.
        }
      }
    } catch {
      // Le Bus est synchrone, après la validation en base : l'écouteur ne doit jamais lever.
    }
  };
  const onRun = (run: Run) => broadcast({ type: 'run', run });
  const onEvent = ({ runId, ...event }: HubEvent & { runId: string; id: number; ts: number }) =>
    broadcast({ type: 'event', runId, event });
  bus.on('run', onRun);
  bus.on('event', onEvent);
  app.addHook('onClose', async () => {
    bus.off('run', onRun);
    bus.off('event', onEvent);
  });

  const findRun = (id: string): Run => {
    const run = repo.get(id);
    if (!run) throw new ApiError(404, 'Lancement introuvable');
    return run;
  };
  /** Dossier où chercher les fichiers livrés d'un lancement ; null si son agent n'en livre pas. */
  const deliverables = (run: Run): string | null => {
    const sheet = sheets.get(run.agentId);
    return sheet?.livrable === 'fichier' ? sheet.ecriture : null;
  };
  const conversation = (run: Run): boolean => isDiscussion(run.agentId);
  /** Une discussion se poursuit : elle ne se valide ni ne se rejette. */
  const refuserSurDiscussion = (run: Run) => {
    if (conversation(run)) throw new ApiError(409, 'Une discussion ne se valide pas : réponds-lui');
  };
  /** Le message envoyé depuis le Hub rejoint le fil de la discussion. */
  const noter = (run: Run, text: string): Run => {
    if (conversation(run)) repo.appendEvent(run.id, { kind: 'user', payload: { text, hub: true } });
    return run;
  };
  const readText = (body: unknown): string => {
    const { text } = parse(textBody, body);
    if (text.trim() === '') throw new ApiError(400, 'Le texte est vide');
    return text;
  };

  const { perso } = deps;
  const views = (): AgentView[] => [...sheets.values()].map(toView);
  /** La création n'est possible que si le serveur a un dossier où ranger les fiches. */
  const custom = () => {
    if (!perso) throw new ApiError(404, 'Route introuvable');
    return perso;
  };
  /** Fiche que l'interface a le droit de modifier ou de supprimer. */
  const editable = (id: string): AgentSheet => {
    if (!isCustom(id) && sheets.has(id)) throw new ApiError(403, 'Cet agent est livré avec le Hub : il ne se modifie pas');
    const sheet = sheets.get(id);
    if (!sheet) throw new ApiError(404, `Agent inconnu : ${id}`);
    return sheet;
  };
  /** Écrit la fiche, la met en service tout de suite et prévient les écrans ouverts. */
  const store = (id: string | null, body: unknown) => {
    const { dir, claudeHome } = custom();
    const saisie = parse(customInput, body);
    const present = new Set(listSkills(claudeHome));
    const absent = saisie.skills.find((s) => !present.has(s));
    if (absent !== undefined) throw new ApiError(400, `Skill absent du Hub : ${absent}`);
    const sheet = saveCustom(dir, id, saisie, new Set(sheets.keys()));
    sheets.set(sheet.id, sheet);
    broadcast({ type: 'agents', agents: views() });
    return { id: sheet.id, agents: views() };
  };

  void app.register(websocket);
  // Contre le DNS rebinding et les requêtes d'autres sites ; couvre aussi l'upgrade WebSocket.
  const { hosts } = deps;
  if (hosts) {
    // Après le plugin websocket : son hook doit passer avant, sinon la socket d'un upgrade refusé reste ouverte
    // et bloque la fermeture du serveur.
    app.after(() => {
      app.addHook('onRequest', async (req) => {
        const allowed = (name: string | null) => name !== null && hosts.has(name);
        const { host, origin } = req.headers;
        if (!allowed(hostName(host)) || (origin !== undefined && !allowed(originName(origin)))) {
          throw new ApiError(403, 'Hôte non autorisé');
        }
      });
    });
  }
  void app.register(async (api) => {
    api.get('/ws', { websocket: true }, (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => sockets.delete(socket));
    });

    api.get('/api/agents', async (): Promise<AgentView[]> => views());

    // Le Hub ne tire ~/.claude qu'avant un lancement : sans ceci, un skill tout juste envoyé n'apparaîtrait pas.
    api.get('/api/skills', async () => {
      const { claudeHome, refresh } = custom();
      try {
        await refresh();
      } catch (err) {
        log('Skills non rafraîchis', err);
      }
      return listSkills(claudeHome);
    });

    api.post('/api/agents', async (req, reply) => reply.code(201).send(store(null, req.body)));

    api.put('/api/agents/:id', async (req) => {
      const { id } = parse(idParams, req.params);
      return store(editable(id).id, req.body);
    });

    api.delete('/api/agents/:id', async (req) => {
      const { id } = parse(idParams, req.params);
      editable(id);
      const { dir } = custom();
      if (repo.list({ states: EN_COURS }).some((run) => run.agentId === id)) {
        throw new ApiError(409, 'Cet agent a un lancement en cours : termine-le ou annule-le d’abord');
      }
      deleteCustom(dir, id);
      sheets.delete(id);
      broadcast({ type: 'agents', agents: views() });
      return { id, agents: views() };
    });

    api.post('/api/runs', async (req, reply) => {
      const { agentId, input } = parse(createBody, req.body);
      const sheet = sheets.get(agentId);
      if (!sheet) throw new ApiError(404, `Agent inconnu : ${agentId}`);
      checkInput(sheet, input);
      return reply.code(201).send(runner.enqueue(agentId, resolveFiles(sheet, input, filesDir)));
    });

    api.get('/api/runs', async (req) => {
      const { state } = parse(z.object({ state: z.string().optional() }), req.query);
      if (state === undefined) return repo.list();
      const states = state.split(',');
      for (const s of states) {
        if (!Object.hasOwn(RUN_STATES, s)) throw new ApiError(400, `État inconnu : ${s}`);
      }
      return repo.list({ states: states as RunState[] });
    });

    api.get('/api/runs/:id', async (req) => {
      const { id } = parse(idParams, req.params);
      const { after } = parse(z.object({ after: z.string().regex(/^\d+$/).optional() }), req.query);
      const run = findRun(id);
      return { run, events: repo.events(id, after === undefined ? 0 : Number(after)) };
    });

    api.get('/api/runs/:id/files', async (req) => {
      const { id } = parse(idParams, req.params);
      const run = findRun(id);
      const dir = deliverables(run);
      return dir === null ? [] : listDeliverables(dir, run.createdAt);
    });

    api.get('/api/runs/:id/files/download', async (req, reply) => {
      const { id } = parse(idParams, req.params);
      const run = findRun(id);
      const { name } = parse(z.object({ name: z.string() }), req.query);
      const dir = deliverables(run);
      const data = dir === null ? null : readDeliverable(dir, run.createdAt, name);
      if (data === null) throw new ApiError(404, 'Fichier introuvable');
      // Jamais affiché par le navigateur : un livrable HTML s'exécuterait avec l'origine du Hub.
      return reply
        .header('content-disposition', attachment(name.split('/').at(-1)!))
        .header('x-content-type-options', 'nosniff')
        .type('application/octet-stream')
        .send(data);
    });

    api.post('/api/runs/:id/answer', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      const text = readText(req.body);
      return noter(runner.answer(id, text), text);
    });

    api.post('/api/runs/:id/retouch', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      const text = readText(req.body);
      return noter(runner.retouch(id, text), text);
    });

    api.post('/api/runs/:id/cancel', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      const run = runner.cancel(id);
      // Arrêter une réponse ne ferme pas la discussion.
      return conversation(run) ? repo.apply(id, 'reopen') : run;
    });

    api.post('/api/runs/:id/validate', async (req) => {
      const { id } = parse(idParams, req.params);
      const run = findRun(id);
      refuserSurDiscussion(run);
      if (sheets.get(run.agentId)?.livrable === 'deploiement') {
        throw new ApiError(409, 'Validation des déploiements pas encore disponible');
      }
      return runner.validate(id);
    });

    api.post('/api/runs/:id/reject', async (req) => {
      const { id } = parse(idParams, req.params);
      refuserSurDiscussion(findRun(id));
      return runner.reject(id);
    });

    api.post('/api/runs/:id/retry', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      return runner.retry(id);
    });
  });

  if (deps.discussions) {
    const { discussions } = deps;
    void app.register(async (routes) => {
      registerDiscussions(routes, {
        ...discussions,
        repo,
        sheets,
        changed: () => broadcast({ type: 'agents', agents: views() }),
      });
    });
  }

  // Contexte à part : seul l'envoi de pièces jointes accepte des octets bruts, et rien d'autre.
  void app.register(async (files) => {
    files.removeAllContentTypeParsers();
    files.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: UPLOAD_MAX_BYTES },
      (_req, body, done) => done(null, body),
    );
    files.post('/api/files', async (req, reply) => {
      const { name } = parse(z.object({ name: z.string().min(1) }), req.query);
      if (!Buffer.isBuffer(req.body)) throw invalid();
      try {
        return reply.code(201).send(saveUpload(filesDir, name, req.body));
      } catch (err) {
        if (err instanceof UnsupportedFileType) {
          throw new ApiError(400, 'Type de fichier non pris en charge (PDF, texte ou image)');
        }
        throw err;
      }
    });
  });

  // Après la garde d'origine, qui couvre donc aussi l'interface. Un fichier absent donne le 404 JSON.
  const { webDir } = deps;
  if (webDir) {
    if (fs.existsSync(webDir)) void app.register(fastifyStatic, { root: path.resolve(webDir), dotfiles: 'ignore' });
    else log('Dossier de l’interface introuvable, seule l’API est servie', webDir);
  }

  return app;
}
