import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { AgentSheet } from '../agents/sheet.js';
import type { Bus, HubEvent } from '../bus.js';
import type { Runner } from '../runner/runner.js';
import type { Run, RunRepo } from '../runs/repo.js';
import { IllegalTransition, type RunState } from '../runs/state.js';

export type ServerDeps = {
  runner: Runner;
  repo: RunRepo;
  bus: Bus;
  sheets: Map<string, AgentSheet>;
  /** Noms d’hôte acceptés (minuscules, sans port) dans `Host` et `Origin` ; absent : pas de contrôle. */
  hosts?: ReadonlySet<string>;
  /** Journal des erreurs internes ; stderr par défaut (journald en production). */
  log?: (message: string, err: unknown) => void;
};

/** Ce que l'interface reçoit d'une fiche : ni permissions, ni dossiers, ni scripts. */
export type AgentView = Pick<AgentSheet, 'id' | 'nom' | 'couleur' | 'skills' | 'entrees' | 'livrable' | 'planification'>;

const toView = ({ id, nom, couleur, skills, entrees, livrable, planification }: AgentSheet): AgentView => ({
  id,
  nom,
  couleur,
  skills,
  entrees,
  livrable,
  planification,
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

/** Erreur d'API : statut HTTP et message français renvoyé tel quel dans `{ erreur }`. */
class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const invalid = () => new ApiError(400, 'Requête invalide');

/** Message français d'une erreur 4xx de Fastify, qui garde son statut d'origine. */
function clientErrorMessage(status: number): string {
  if (status === 413) return 'Requête trop volumineuse';
  if (status === 415) return 'Type de contenu non pris en charge';
  return 'Requête invalide';
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const res = schema.safeParse(value);
  if (!res.success) throw invalid();
  return res.data;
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

export function buildServer(deps: ServerDeps): FastifyInstance {
  const { runner, repo, bus, sheets } = deps;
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
  const readText = (body: unknown): string => {
    const { text } = parse(textBody, body);
    if (text.trim() === '') throw new ApiError(400, 'Le texte est vide');
    return text;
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

    api.get('/api/agents', async (): Promise<AgentView[]> => [...sheets.values()].map(toView));

    api.post('/api/runs', async (req, reply) => {
      const { agentId, input } = parse(createBody, req.body);
      const sheet = sheets.get(agentId);
      if (!sheet) throw new ApiError(404, `Agent inconnu : ${agentId}`);
      checkInput(sheet, input);
      return reply.code(201).send(runner.enqueue(agentId, input));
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

    api.post('/api/runs/:id/answer', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      return runner.answer(id, readText(req.body));
    });

    api.post('/api/runs/:id/retouch', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      return runner.retouch(id, readText(req.body));
    });

    api.post('/api/runs/:id/cancel', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      return runner.cancel(id);
    });

    api.post('/api/runs/:id/validate', async (req) => {
      const { id } = parse(idParams, req.params);
      if (sheets.get(findRun(id).agentId)?.livrable === 'deploiement') {
        throw new ApiError(409, 'Validation des déploiements pas encore disponible');
      }
      return runner.validate(id);
    });

    api.post('/api/runs/:id/reject', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      return runner.reject(id);
    });

    api.post('/api/runs/:id/retry', async (req) => {
      const { id } = parse(idParams, req.params);
      findRun(id);
      return runner.retry(id);
    });
  });

  return app;
}
