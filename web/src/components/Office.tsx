import type { AgentView } from '../../../src/hub/server.js';
import type { Run } from '../../../src/runs/repo.js';
import { roomState, type RoomState } from '../derive.js';
import { Character } from './Character.js';

const LABELS: Record<RoomState, string> = {
  question: 'une question',
  travaille: 'au travail',
  pret: 'prêt',
  erreur: 'en erreur',
  pause: 'en pause',
  file: 'en file',
  planifie: 'planifié',
  repos: 'au repos',
};

/** Le bureau : une pièce par agent, qui mène à son détail. */
export function Office({ agents, runs, loaded }: { agents: AgentView[]; runs: Run[]; loaded: boolean }) {
  return (
    <section aria-labelledby="bureau">
      <h2 id="bureau" className="section-title">
        Le bureau
      </h2>
      {agents.length === 0 && <p className="empty">{loaded ? 'Aucun agent pour l’instant' : 'Chargement du bureau…'}</p>}
      <ul className="office">
        {agents.map((agent) => {
          const state = roomState(agent, runs);
          // Un agent planifié affiche son prochain rendez-vous plutôt que le mot « planifié ».
          const label = state === 'planifie' ? `${LABELS.planifie} : ${agent.planification}` : LABELS[state];
          return (
            <li key={agent.id}>
              <a
                className="room"
                href={`#/agent/${encodeURIComponent(agent.id)}`}
                data-state={state}
                aria-label={`${agent.nom}, ${label}`}
              >
                <span className="room-name">{agent.nom}</span>
                <span className="room-status">{label}</span>
                <Character color={agent.couleur} state={state} />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
