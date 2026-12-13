import { Discussions } from '../components/Discussions.js';
import { Office } from '../components/Office.js';
import { TodoStrip } from '../components/TodoStrip.js';
import { quotaBanner } from '../derive.js';
import type { State } from '../store.js';

/** Accueil : ce qui attend une action, puis le bureau d'agents. */
export function Home({ state }: { state: State }) {
  const runs = Object.values(state.runs);
  const active = runs.filter((r) => r.state === 'running').length;
  const quota = quotaBanner(runs);
  const agents = state.agents.filter((a) => !a.conversation);
  // Une réponse arrivée dans une discussion n'est pas un livrable à valider : elle se lit dans sa liste.
  const conversations = new Set(state.agents.filter((a) => a.conversation).map((a) => a.id));
  const todoRuns = runs.filter((r) => r.state !== 'delivered' || !conversations.has(r.agentId));
  return (
    <>
      <header className="bar">
        <h1>Mes agents</h1>
        {active > 0 && (
          <span className="pill active">
            {active} actif{active > 1 ? 's' : ''}
          </span>
        )}
      </header>
      {quota !== null && <p className="banner quota">{quota}</p>}
      <TodoStrip agents={state.agents} runs={todoRuns} />
      <Office agents={agents} runs={runs} loaded={state.loaded} />
      <Discussions agents={state.agents} runs={runs} />
      <a className="button new-agent" href="#/nouvel-agent">
        Nouvel agent
      </a>
      <a className="fab" href="#/lancer" aria-label="Lancer un agent">
        <span aria-hidden="true" />
      </a>
    </>
  );
}
