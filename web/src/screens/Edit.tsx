import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import type { CustomInput } from '../../../src/agents/perso.js';
import type { AgentView } from '../../../src/hub/server.js';
import { api } from '../api.js';
import type { State } from '../store.js';

const COLORS: [string, string][] = [
  ['#3fb950', 'vert'],
  ['#0a66c2', 'bleu'],
  ['#a371f7', 'violet'],
  ['#f78166', 'corail'],
  ['#e3b341', 'jaune'],
  ['#39c5cf', 'turquoise'],
];
const MAX_ENTRIES = 6;

type Entry = CustomInput['entrees'][number];

const emptyInput = (): CustomInput => ({
  nom: '',
  couleur: COLORS[0]![0],
  skills: [],
  entrees: [{ libelle: 'Ta demande', type: 'texte' }],
  livrable: 'texte',
});

const fromAgent = (agent: AgentView): CustomInput => ({
  nom: agent.nom,
  couleur: agent.couleur,
  skills: agent.skills,
  entrees: agent.entrees.map((e) => ({ libelle: e.libelle, type: e.type === 'fichier' ? 'fichier' : 'texte' })),
  livrable: agent.livrable === 'fichier' ? 'fichier' : 'texte',
});

function Form({ agent, onSaved }: { agent: AgentView | null; onSaved: (agents: AgentView[]) => void }) {
  const [input, setInput] = useState(() => (agent ? fromAgent(agent) : emptyInput()));
  const [skills, setSkills] = useState<string[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    api.skills().then(setSkills, (err: Error) => {
      setSkills([]);
      setFailure(err.message);
    });
  }, []);

  const set = (patch: Partial<CustomInput>) => setInput((current) => ({ ...current, ...patch }));
  const setEntry = (index: number, patch: Partial<Entry>) =>
    set({ entrees: input.entrees.map((e, i) => (i === index ? { ...e, ...patch } : e)) });

  const send = (action: Promise<{ agents: AgentView[] }>) => {
    setBusy(true);
    setFailure(null);
    action.then(
      ({ agents }) => {
        onSaved(agents);
        location.replace('#/');
      },
      (err: Error) => {
        setFailure(err.message);
        setBusy(false);
      },
    );
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send(api.saveAgent(agent?.id ?? null, input));
  };

  // Un skill coché puis disparu du Hub reste affiché, pour pouvoir le décocher.
  const choices = [...new Set([...(skills ?? []), ...input.skills])].sort();
  const incomplete = input.nom.trim() === '' || input.entrees.some((e) => e.libelle.trim() === '');

  return (
    <form onSubmit={onSubmit}>
      <fieldset className="launch-fields" disabled={busy}>
        <div className="card">
          <label className="field">
            Nom
            <input type="text" maxLength={40} value={input.nom} onChange={(e) => set({ nom: e.target.value })} />
          </label>
          <fieldset className="agent-chips">
            <legend>Couleur</legend>
            {COLORS.map(([color, name]) => (
              <label key={color} className="agent-chip" style={{ '--agent': color } as CSSProperties}>
                <input type="radio" name="couleur" checked={input.couleur === color} onChange={() => set({ couleur: color })} />
                {name}
              </label>
            ))}
          </fieldset>
        </div>

        <div className="card">
          <h2 className="section-title">Skills</h2>
          {skills === null && <p className="hint">Chargement des skills…</p>}
          {skills !== null && choices.length === 0 && <p className="hint">Aucun skill sur le Hub.</p>}
          {choices.map((skill) => (
            <label key={skill} className="option">
              <input
                type="checkbox"
                checked={input.skills.includes(skill)}
                onChange={(e) =>
                  set({ skills: e.target.checked ? [...input.skills, skill] : input.skills.filter((s) => s !== skill) })
                }
              />
              {skill}
            </label>
          ))}
        </div>

        <div className="card">
          <h2 className="section-title">Ce que l’agent te demande</h2>
          {input.entrees.map((entry, i) => (
            <div key={i} className="entry">
              <input
                type="text"
                maxLength={80}
                aria-label={`Question ${i + 1}`}
                value={entry.libelle}
                onChange={(e) => setEntry(i, { libelle: e.target.value })}
              />
              <select
                aria-label={`Réponse à la question ${i + 1}`}
                value={entry.type}
                onChange={(e) => setEntry(i, { type: e.target.value as Entry['type'] })}
              >
                <option value="texte">Texte</option>
                <option value="fichier">Fichier</option>
              </select>
              {input.entrees.length > 1 && (
                <button
                  type="button"
                  className="cross"
                  aria-label={`Retirer la question ${i + 1}`}
                  onClick={() => set({ entrees: input.entrees.filter((_, j) => j !== i) })}
                />
              )}
            </div>
          ))}
          {input.entrees.length < MAX_ENTRIES && (
            <button
              type="button"
              className="button"
              onClick={() => set({ entrees: [...input.entrees, { libelle: '', type: 'texte' }] })}
            >
              Ajouter une question
            </button>
          )}
        </div>

        <div className="card">
          <h2 className="section-title">Ce qu’il te rend</h2>
          {(['texte', 'fichier'] as const).map((kind) => (
            <label key={kind} className="option">
              <input type="radio" name="livrable" checked={input.livrable === kind} onChange={() => set({ livrable: kind })} />
              {kind === 'texte' ? 'Un texte à copier' : 'Un fichier à télécharger'}
            </label>
          ))}
        </div>
      </fieldset>

      {failure !== null && (
        <p className="failure launch-note" role="alert">
          {failure}
        </p>
      )}
      <button type="submit" className="button primary launch" disabled={busy || incomplete}>
        {agent ? 'Enregistrer' : 'Créer l’agent'}
      </button>
      {agent && (
        <button
          type="button"
          className={`button stop delete-agent${armed ? ' armed' : ''}`}
          disabled={busy}
          // Deux touchers : le premier arme, le second supprime.
          onClick={() => (armed ? send(api.deleteAgent(agent.id)) : setArmed(true))}
          onBlur={() => setArmed(false)}
        >
          {armed ? 'Confirmer la suppression' : 'Supprimer l’agent'}
        </button>
      )}
    </form>
  );
}

/** Créer un agent (`id` nul) ou modifier un agent créé ici. */
export function Edit({ state, id, onSaved }: { state: State; id: string | null; onSaved: (agents: AgentView[]) => void }) {
  const agent = id === null ? null : state.agents.find((a) => a.id === id && a.modifiable);
  useEffect(() => {
    scrollTo(0, 0);
  }, []);
  return (
    <>
      <header className="bar launch-bar">
        <h1>{id === null ? 'Nouvel agent' : 'Modifier l’agent'}</h1>
        <a className="cross" href="#/" aria-label="Fermer" />
      </header>
      {agent === undefined ? (
        <p className="empty">{state.loaded ? 'Agent introuvable' : 'Chargement…'}</p>
      ) : (
        <Form key={id ?? ''} agent={agent} onSaved={onSaved} />
      )}
    </>
  );
}
