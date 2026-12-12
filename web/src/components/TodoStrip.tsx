import { useState, type CSSProperties, type MouseEvent } from 'react';
import type { AgentView } from '../../../src/hub/server.js';
import type { Run } from '../../../src/runs/repo.js';
import { api } from '../api.js';
import { excerpt, todo } from '../derive.js';
import { useSettling } from './useSettling.js';

const KINDS = {
  waiting_user: { tone: 'question', label: 'question' },
  delivered: { tone: 'pret', label: 'livrable' },
  error: { tone: 'erreur', label: 'erreur' },
} as const;

type Kind = keyof typeof KINDS;

/** Action directe sur la carte ; la carte disparaît quand le Hub annonce le nouvel état. */
function ActionButton({
  label,
  tone,
  settling,
  action,
}: {
  label: string;
  tone: string;
  settling: boolean;
  action: () => Promise<unknown>;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = () => {
    setPending(true);
    setFailure(null);
    action().then(undefined, (err: unknown) => {
      setFailure(err instanceof Error ? err.message : String(err));
      setPending(false);
    });
  };
  return (
    <>
      {failure !== null && (
        <p className="todo-failure" role="alert">
          {failure}
        </p>
      )}
      <button
        type="button"
        className={`button ${tone}`}
        disabled={pending}
        // Et non `disabled` : la carte ne doit pas clignoter pendant ce court délai.
        aria-disabled={settling}
        onClick={run}
      >
        {label}
      </button>
    </>
  );
}

function TodoCard({ run, agent, settling }: { run: Run; agent: AgentView | undefined; settling: boolean }) {
  const { tone, label } = KINDS[run.state as Kind];
  const href = `#/run/${encodeURIComponent(run.id)}`;
  return (
    <li className="todo-card" data-state={tone} style={{ '--agent': agent?.couleur } as CSSProperties}>
      <a className="todo-body" href={href}>
        <span className="todo-head">
          <span className="todo-agent">{agent?.nom ?? run.agentId}</span>
          <span className="pill">{label}</span>
        </span>
        <span className="todo-text">{excerpt(run)}</span>
      </a>
      {run.state === 'waiting_user' && (
        <a className="button" href={href} aria-disabled={settling}>
          Répondre
        </a>
      )}
      {run.state === 'delivered' &&
        // La validation d'un déploiement n'existe pas encore côté Hub.
        (agent?.livrable === 'deploiement' ? (
          <a className="button" href={href} aria-disabled={settling}>
            Voir
          </a>
        ) : (
          <ActionButton
            key={run.updatedAt}
            label="Valider"
            tone="go"
            settling={settling}
            action={() => api.validate(run.id)}
          />
        ))}
      {run.state === 'error' && (
        <ActionButton
          key={run.updatedAt}
          label="Relancer"
          tone=""
          settling={settling}
          action={() => api.retry(run.id)}
        />
      )}
    </li>
  );
}

/** La bande « À traiter » : questions, livrables et erreurs, à faire défiler du doigt. */
export function TodoStrip({ agents, runs }: { agents: AgentView[]; runs: Run[] }) {
  const items = todo(runs);
  const settling = useSettling(items.map((r) => `${r.id}:${r.state}`).join());
  if (items.length === 0) return null;
  const ignoreWhileSettling = (event: MouseEvent) => {
    if (!settling) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <section aria-labelledby="a-traiter">
      <h2 id="a-traiter" className="section-title urgent">
        À traiter · {items.length}
      </h2>
      <ul className="todo-strip" onClickCapture={ignoreWhileSettling}>
        {items.map((run) => (
          <TodoCard key={run.id} run={run} agent={agents.find((a) => a.id === run.agentId)} settling={settling} />
        ))}
      </ul>
    </section>
  );
}
