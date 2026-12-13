// Ce qu'on prépare avant de lancer un agent, avec les requêtes en cours. Tout vit hors des composants : quitter
// l'écran ne perd ni la saisie, ni une pièce en cours d'envoi, et n'autorise pas un second lancement.
import type { Run } from '../../src/runs/repo.js';
import { api, type Api } from './api.js';
import { isClientError } from './store.js';

// Copies des limites de `src/hub/files.ts`, impossible à importer dans le navigateur ; un test les compare.
export const UPLOAD_LIMIT = 10 * 1024 * 1024;
export const UPLOAD_ACCEPT = '.pdf,.md,.txt,.png,.jpg,.jpeg';

export type Attachment = { id: string; name: string };
export type Upload = { sending: string; failure?: never } | { failure: string; sending?: never };

export type Draft = {
  /** Textes et choix, par clé d'entrée. */
  values: Record<string, string>;
  /** Pièces déjà envoyées au Hub, par clé d'entrée. */
  files: Record<string, Attachment>;
  uploads: Record<string, Upload>;
  launching: boolean;
  /** Refus du dernier lancement. */
  failure: string | null;
};

const storageKey = (agentId: string) => `brouillon:${agentId}`;

const EMPTY: Draft = { values: {}, files: {}, uploads: {}, launching: false, failure: null };

/** Le stockage peut manquer ou refuser d'écrire (navigation privée, quota) : la mémoire suffit alors. */
function restore(agentId: string): Draft {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(agentId)) ?? 'null') as Partial<Draft> | null;
    return { ...EMPTY, values: saved?.values ?? {}, files: saved?.files ?? {} };
  } catch {
    return EMPTY;
  }
}

function persist(agentId: string, { values, files }: Draft): void {
  try {
    if (Object.keys(values).length + Object.keys(files).length === 0) localStorage.removeItem(storageKey(agentId));
    else localStorage.setItem(storageKey(agentId), JSON.stringify({ values, files }));
  } catch {
    // Voir `restore`.
  }
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Sans refus net du Hub, rien ne dit que la demande n'est pas arrivée : relancer pourrait la doubler. */
const launchFailure = (err: unknown): string =>
  isClientError(err)
    ? message(err)
    : `${message(err)}. La demande est peut-être partie : regarde l’accueil avant de relancer.`;

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _removed, ...rest } = record;
  return rest;
};

export function createDrafts(hub: Pick<Api, 'create' | 'upload'>) {
  const drafts = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  /** Numéro du dernier choix de fichier par entrée : la réponse d'un envoi remplacé ou retiré est ignorée. */
  const picks = new Map<string, number>();

  const get = (agentId: string): Draft => {
    let draft = drafts.get(agentId);
    if (!draft) drafts.set(agentId, (draft = restore(agentId)));
    return draft;
  };
  const set = (agentId: string, change: (draft: Draft) => Partial<Draft>): void => {
    const next = { ...get(agentId), ...change(get(agentId)) };
    drafts.set(agentId, next);
    persist(agentId, next);
    for (const listener of listeners) listener();
  };
  const pick = (agentId: string, key: string): (() => boolean) => {
    const slot = `${agentId}\n${key}`;
    const mine = (picks.get(slot) ?? 0) + 1;
    picks.set(slot, mine);
    return () => picks.get(slot) === mine;
  };
  const setUpload = (agentId: string, key: string, upload: Upload) =>
    set(agentId, (d) => ({ uploads: { ...d.uploads, [key]: upload } }));
  const write = (agentId: string, key: string, value: string) =>
    set(agentId, (d) => ({ values: { ...d.values, [key]: value } }));

  return {
    get,
    write,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Ajoute à la suite du texte saisi : la dictée ne remplace rien. */
    append(agentId: string, key: string, text: string): void {
      const known = get(agentId).values[key] ?? '';
      write(agentId, key, known === '' ? text : `${known.trimEnd()} ${text}`);
    },
    /** Envoie la pièce dès qu'elle est choisie ; en cas de refus, la précédente reste jointe. */
    attach(agentId: string, key: string, file: File): void {
      const current = pick(agentId, key);
      if (file.size > UPLOAD_LIMIT) {
        setUpload(agentId, key, { failure: 'Fichier trop lourd (10 Mo au plus)' });
        return;
      }
      setUpload(agentId, key, { sending: file.name });
      hub.upload(file).then(
        ({ id, name }) => {
          if (!current()) return;
          set(agentId, (d) => ({ files: { ...d.files, [key]: { id, name } }, uploads: without(d.uploads, key) }));
        },
        (err: unknown) => {
          if (current()) setUpload(agentId, key, { failure: message(err) });
        },
      );
    },
    /** Retire la pièce jointe, ou abandonne l'envoi en cours en gardant la précédente. */
    detach(agentId: string, key: string): void {
      const sending = get(agentId).uploads[key]?.sending !== undefined;
      pick(agentId, key);
      set(agentId, (d) => ({ uploads: without(d.uploads, key), files: sending ? d.files : without(d.files, key) }));
    },
    /** Sans effet tant qu'un lancement de cet agent est en cours. Réussi, il vide le brouillon. */
    launch(agentId: string, input: Record<string, string>, created: (run: Run) => void): void {
      if (get(agentId).launching) return;
      set(agentId, () => ({ launching: true, failure: null }));
      hub.create(agentId, input).then(
        (run) => {
          set(agentId, () => EMPTY);
          created(run);
        },
        (err: unknown) => set(agentId, () => ({ launching: false, failure: launchFailure(err) })),
      );
    },
  };
}

export const drafts = createDrafts(api);
