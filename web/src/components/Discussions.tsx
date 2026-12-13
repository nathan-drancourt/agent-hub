import type { CSSProperties } from 'react';
import type { AgentView } from '../../../src/hub/server.js';
import type { Run } from '../../../src/runs/repo.js';
import { agentRuns, stateLabel } from '../derive.js';

/** Les discussions envoyées depuis le PC, la plus récemment active d'abord. */
export function Discussions({ agents, runs }: { agents: AgentView[]; runs: Run[] }) {
  const items = agents
    .filter((a) => a.conversation)
    .map((agent) => ({ agent, run: agentRuns(agent.id, runs)[0] }))
    .sort((a, b) => (b.run?.updatedAt ?? 0) - (a.run?.updatedAt ?? 0));
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="discussions">
      <h2 id="discussions" className="section-title">
        Discussions
      </h2>
      <ul className="discussions">
        {items.map(({ agent, run }) => (
          <li key={agent.id}>
            <a href={`#/agent/${encodeURIComponent(agent.id)}`} style={{ '--agent': agent.couleur } as CSSProperties}>
              <span className="discussion-title">{agent.nom}</span>
              {run && run.state !== 'delivered' && <span className="pill">{stateLabel(run, [], 0)}</span>}
              {run?.outcomeText && <span className="discussion-last">{run.outcomeText.slice(0, 160)}</span>}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
