import type { AgentSheet } from '../agents/sheet.js';
import type { Bus } from '../bus.js';
import type { Run } from '../runs/repo.js';
import { TERMINAL, type RunState } from '../runs/state.js';

export type Post = (url: string, body: string, headers: Record<string, string>) => Promise<void>;

const LONGUEUR_MAX = 200;

const tronquer = (texte: string | null): string => Array.from(texte ?? '').slice(0, LONGUEUR_MAX).join('');

const deuxChiffres = (n: number): string => String(n).padStart(2, '0');

function heureLocale(epochMs: number | null): string {
  // quota_paused a toujours un resumeAt ; repli défensif plutôt qu'une exception dans le listener.
  if (epochMs === null) return '--:--';
  const d = new Date(epochMs);
  return `${deuxChiffres(d.getHours())}:${deuxChiffres(d.getMinutes())}`;
}

const MESSAGES: Partial<Record<RunState, (nom: string, run: Run) => { titre: string; corps: string }>> = {
  waiting_user: (nom, run) => ({ titre: `${nom} a une question`, corps: tronquer(run.outcomeText) }),
  delivered: (nom, run) => ({ titre: `${nom} : livrable prêt`, corps: tronquer(run.outcomeText) }),
  error: (nom, run) => ({ titre: `${nom} : erreur`, corps: run.error ?? '' }),
  quota_paused: (nom, run) => ({
    titre: `${nom} en pause`,
    corps: `Limite d'abonnement atteinte, reprise vers ${heureLocale(run.resumeAt)}`,
  }),
};

/** Encode une valeur d'en-tête non ASCII en RFC 2047 (=?UTF-8?B?...?=), accepté par ntfy. */
export function encodeHeader(valeur: string): string {
  return /^[\x20-\x7e]*$/.test(valeur) ? valeur : `=?UTF-8?B?${Buffer.from(valeur, 'utf8').toString('base64')}?=`;
}

/** POST vers ntfy. Les messages d'erreur ne contiennent jamais l'URL (elle peut porter un sujet privé ou des identifiants). */
export const postParDefaut: Post = async (url, body, headers) => {
  const encodes = Object.fromEntries(Object.entries(headers).map(([cle, valeur]) => [cle, encodeHeader(valeur)]));
  let reponse: Response;
  try {
    reponse = await fetch(url, { method: 'POST', body, headers: encodes });
  } catch (err) {
    const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
    const suffixe = typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code) ? ` (${code})` : '';
    throw new Error(`Échec de l'envoi ntfy${suffixe}`);
  }
  if (!reponse.ok) throw new Error(`ntfy a répondu ${reponse.status}`);
};

function journaliser(err: unknown, ntfyUrl: string): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error('ntfy :', message.split(ntfyUrl).join('<url ntfy>'));
}

/** Envoie une notification ntfy à l'entrée d'un run dans waiting_user, delivered, error ou quota_paused. */
export function attachNotifier(
  bus: Bus,
  sheets: Map<string, AgentSheet>,
  ntfyUrl: string | null,
  post: Post = postParDefaut,
  publicUrl: string | null = null,
): void {
  if (ntfyUrl === null) return;
  // Dernier état vu par run : on ne notifie qu'à l'entrée dans un état, pas à chaque émission du même état.
  const dernierEtat = new Map<string, RunState>();

  bus.on('run', (run: Run) => {
    try {
      const precedent = dernierEtat.get(run.id);
      if (TERMINAL.has(run.state)) dernierEtat.delete(run.id);
      else dernierEtat.set(run.id, run.state);
      const message = MESSAGES[run.state];
      if (!message || precedent === run.state) return;
      const nom = sheets.get(run.agentId)?.nom ?? run.agentId;
      const { titre, corps } = message(nom, run);
      // Toucher la notification ouvre le lancement dans l'interface.
      const headers: Record<string, string> = { Title: titre };
      if (publicUrl !== null) headers.Click = `${publicUrl}/#/run/${run.id}`;
      post(ntfyUrl, corps, headers).catch((err: unknown) => journaliser(err, ntfyUrl));
    } catch (err) {
      journaliser(err, ntfyUrl);
    }
  });
}
