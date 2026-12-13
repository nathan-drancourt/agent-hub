import { Office } from '../components/Office.js';
import { TodoStrip } from '../components/TodoStrip.js';
import { quotaBanner } from '../derive.js';
import type { State } from '../store.js';

/** Accueil : ce qui attend une action, puis le bureau d'agents. */
export function Home({ state }: { state: State }) {
  const runs = Object.values(state.runs);
  const active = runs.filter((r) => r.state === 'running').length;
  const quota = quotaBanner(runs);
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
      <TodoStrip agents={state.agents} runs={runs} />
      <Office agents={state.agents} runs={runs} loaded={state.loaded} />
      <a className="button new-agent" href="#/nouvel-agent">
        Nouvel agent
      </a>
      <a className="fab" href="#/lancer" aria-label="Lancer un agent">
        <span aria-hidden="true" />
      </a>
    </>
  );
}
