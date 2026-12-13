import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FormEvent,
} from 'react';
import type { AgentView } from '../../../src/hub/server.js';
import { ApplyResponse } from '../components/useRequest.js';
import { dictate, dictationSupported } from '../dictation.js';
import { drafts, UPLOAD_ACCEPT } from '../drafts.js';
import type { State } from '../store.js';

type Entry = AgentView['entrees'][number];

const LAST_AGENT = 'dernier-agent';

const lastAgent = (): string | null => {
  try {
    return localStorage.getItem(LAST_AGENT);
  } catch {
    return null;
  }
};

const rememberAgent = (id: string): void => {
  try {
    localStorage.setItem(LAST_AGENT, id);
  } catch {
    // Sans stockage, l'écran s'ouvre sur le premier agent.
  }
};

/**
 * Remplace l'adresse : essayer les agents n'allonge pas le retour arrière. L'événement est émis tout de suite,
 * sinon React remettrait un instant la pastille précédente en attendant celui du navigateur.
 */
const choose = (agentId: string): void => {
  history.replaceState(history.state, '', `#/lancer?agent=${encodeURIComponent(agentId)}`);
  dispatchEvent(new HashChangeEvent('hashchange'));
};

/** Une pièce jointe : le bouton 📎, puis son nom, qui se touche pour la remplacer. */
function FileField({ agentId, entry }: { agentId: string; entry: Entry }) {
  const draft = drafts.get(agentId);
  const file = draft.files[entry.cle];
  const upload = draft.uploads[entry.cle];
  const sending = upload?.sending;
  const attached = file !== undefined || sending !== undefined;
  return (
    <>
      <div className={attached ? 'attachment' : 'attach'}>
        <label className={attached ? 'attachment-name' : 'button'}>
          <span aria-hidden="true">📎</span>
          {attached ? (
            <span className="attachment-text">
              <span className="attachment-label">{entry.libelle}</span>
              <span className="attachment-file">{sending === undefined ? file!.name : `Envoi de ${sending}…`}</span>
            </span>
          ) : (
            entry.libelle
          )}
          <input
            type="file"
            accept={UPLOAD_ACCEPT}
            aria-label={entry.libelle}
            onChange={(event) => {
              const picked = event.target.files?.[0];
              // Vidé : rechoisir le même fichier après un échec doit le renvoyer.
              event.target.value = '';
              if (picked) drafts.attach(agentId, entry.cle, picked);
            }}
          />
        </label>
        {attached && (
          <button
            type="button"
            className="cross"
            aria-label={sending === undefined ? `Retirer ${file!.name}` : 'Annuler l’envoi'}
            onClick={() => drafts.detach(agentId, entry.cle)}
          />
        )}
      </div>
      {upload?.failure !== undefined && (
        <p className="failure" role="alert">
          {upload.failure}
        </p>
      )}
    </>
  );
}

/** Une zone de texte et, quand le navigateur sait écouter, son bouton « Dicter ». */
function TextField({
  agentId,
  entry,
  listening,
  onDictate,
}: {
  agentId: string;
  entry: Entry;
  listening: boolean;
  onDictate: () => void;
}) {
  const id = useId();
  return (
    <>
      <div className="field">
        <label htmlFor={id}>{entry.libelle}</label>
        <textarea
          id={id}
          rows={5}
          value={drafts.get(agentId).values[entry.cle] ?? ''}
          onChange={(event) => drafts.write(agentId, entry.cle, event.target.value)}
        />
      </div>
      {dictationSupported() && (
        <button type="button" className={`button dictate${listening ? ' listening' : ''}`} onClick={onDictate}>
          <span aria-hidden="true">🎤</span>
          {listening ? 'J’écoute… arrêter' : 'Dicter'}
        </button>
      )}
    </>
  );
}

const choiceValue = (entry: Entry, saved: string | undefined): string =>
  (entry.options ?? []).find((option) => option === saved) ?? entry.options?.[0] ?? '';

function ChoiceField({ agentId, entry }: { agentId: string; entry: Entry }) {
  const id = useId();
  const value = choiceValue(entry, drafts.get(agentId).values[entry.cle]);
  return (
    <div className="choice" role="radiogroup" aria-labelledby={id}>
      <span id={id} className="choice-name">
        {entry.libelle}
      </span>
      {(entry.options ?? []).map((option) => (
        <label key={option} className="option">
          <input
            type="radio"
            name={id}
            checked={option === value}
            onChange={() => drafts.write(agentId, entry.cle, option)}
          />
          {option}
        </label>
      ))}
    </div>
  );
}

/** La demande pour un agent, telle que sa fiche la décrit. */
function LaunchForm({ agent }: { agent: AgentView }) {
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(agent.id));
  const apply = useContext(ApplyResponse);
  const [listening, setListening] = useState<string | null>(null);
  const [dictationFailure, setDictationFailure] = useState<string | null>(null);
  const stopDictation = useRef<() => void>(() => {});
  useEffect(() => () => stopDictation.current(), []);

  const toggleDictation = (key: string) => {
    stopDictation.current();
    if (listening === key) return;
    setListening(key);
    setDictationFailure(null);
    stopDictation.current = dictate(
      (text) => drafts.append(agent.id, key, text),
      (failure) => {
        setListening((current) => (current === key ? null : current));
        setDictationFailure(failure);
      },
    );
  };

  const fields = agent.entrees.filter((e) => e.type !== 'choix');
  const choices = agent.entrees.filter((e) => e.type === 'choix');
  const input = Object.fromEntries(
    agent.entrees.map((entry) => {
      const saved = draft.values[entry.cle];
      if (entry.type === 'texte') return [entry.cle, (saved ?? '').trim()];
      if (entry.type === 'choix') return [entry.cle, choiceValue(entry, saved)];
      return [entry.cle, draft.files[entry.cle]?.id ?? ''];
    }),
  );
  const missing = agent.entrees.filter((e) => input[e.cle] === '').map((e) => e.libelle);
  // Une pièce en cours d'envoi remplacerait trop tard celle qui partirait.
  const sending = fields.some((e) => draft.uploads[e.cle]?.sending !== undefined);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const submittedFrom = location.hash;
    drafts.launch(agent.id, input, (run) => {
      apply(run);
      // Remplacé, pas empilé : le retour arrière ne ramène pas sur une demande déjà partie. Si on est allé voir
      // ailleurs entre-temps (autre écran ou autre agent), on y reste.
      if (location.hash === submittedFrom) location.replace(`#/run/${encodeURIComponent(run.id)}`);
    });
  };

  return (
    <form onSubmit={onSubmit}>
      <fieldset className="launch-fields" disabled={draft.launching}>
        {fields.length > 0 && (
          <div className="card">
            {fields.map((entry) =>
              entry.type === 'texte' ? (
                <TextField
                  key={entry.cle}
                  agentId={agent.id}
                  entry={entry}
                  listening={listening === entry.cle}
                  onDictate={() => toggleDictation(entry.cle)}
                />
              ) : (
                <FileField key={entry.cle} agentId={agent.id} entry={entry} />
              ),
            )}
            {dictationFailure !== null && (
              <p className="failure" role="alert">
                {dictationFailure}
              </p>
            )}
            {fields.some((e) => e.type === 'fichier') && <p className="hint">Pièces jointes : PDF, texte ou image, 10 Mo au plus.</p>}
          </div>
        )}
        {choices.length > 0 && (
          <div className="card">
            <h2 className="section-title">Options de l’agent</h2>
            {choices.map((entry) => (
              <ChoiceField key={entry.cle} agentId={agent.id} entry={entry} />
            ))}
          </div>
        )}
      </fieldset>
      {draft.failure !== null && (
        <p className="failure launch-note" role="alert">
          {draft.failure}
        </p>
      )}
      {missing.length > 0 && <p className="hint launch-note">Il manque : {missing.join(', ')}</p>}
      <button
        type="submit"
        className="button primary launch"
        // Pendant la dictée aussi : la dernière phrase n'est pas encore arrivée.
        disabled={draft.launching || sending || listening !== null || missing.length > 0}
      >
        {draft.launching ? 'Lancement…' : 'Lancer'}
      </button>
      {agent.skills.length > 0 && <p className="hint">Skills utilisés : {agent.skills.join(', ')}</p>}
    </form>
  );
}

/** Lancement : choisir l'agent, dire ce qu'on veut, joindre, lancer. */
export function Launch({ state, agent: wanted }: { state: State; agent: string | null }) {
  const agents = state.agents.filter((a) => !a.conversation);
  const find = (id: string | null) => agents.find((a) => a.id === id);
  const agent = find(wanted) ?? find(lastAgent()) ?? agents[0];
  const agentId = agent?.id;

  // Entre accolades : `scrollTo` rend une promesse dans Chromium, que React prendrait pour un nettoyage.
  useEffect(() => {
    scrollTo(0, 0);
  }, []);
  useEffect(() => {
    if (agentId !== undefined) rememberAgent(agentId);
  }, [agentId]);

  return (
    <>
      <header className="bar launch-bar">
        <h1>Lancer un agent</h1>
        <a className="cross" href="#/" aria-label="Fermer" />
      </header>
      {!agent ? (
        <p className="empty">{state.loaded ? 'Aucun agent configuré' : 'Chargement…'}</p>
      ) : (
        <>
          <fieldset className="agent-chips">
            <legend>Agent</legend>
            {agents.map((a) => (
              <label key={a.id} className="agent-chip" style={{ '--agent': a.couleur } as CSSProperties}>
                <input
                  type="radio"
                  name="agent"
                  checked={a.id === agent.id}
                  onChange={() => choose(a.id)}
                />
                {a.nom}
              </label>
            ))}
          </fieldset>
          <LaunchForm key={agent.id} agent={agent} />
        </>
      )}
    </>
  );
}
