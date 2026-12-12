import { useState, type CSSProperties } from 'react';
import type { AgentView } from '../../../src/hub/server.js';
import type { Run } from '../../../src/runs/repo.js';
import { api } from '../api.js';
import { todo } from '../derive.js';

const KINDS = {
  waiting_user: { tone: 'question', label: 'question' },
  delivered: { tone: 'pret', label: 'livrable' },
  error: { tone: 'erreur', label: 'erreur' },
} as const;

type Kind = keyof typeof KINDS;

function excerpt(run: Run): string {
  if (run.state === 'error') return run.error ?? 'Le lancement a échoué';
  const text = run.outcomeText ?? '';
  return run.state === 'waiting_user' ? `« ${text} »` : text;
}

/** Action directe sur la carte ; la carte disparaît quand le Hub annonce le nouvel état. */
function ActionButton({ label, tone, action }: { label: string; tone: string; action: () => Promise<unknown> }) {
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
      <button type="button" className={`button ${tone}`} disabled={pending} onClick={run}>
        {label}
      </button>
    </>
  );
}

function TodoCard({ run, agent }: { run: Run; agent: AgentView | undefined }) {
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
        <a className="button" href={href}>
          Répondre
        </a>
      )}
      {run.state === 'delivered' &&
        // La validation d'un déploiement n'existe pas encore côté Hub.
        (agent?.livrable === 'deploiement' ? (
          <a className="button" href={href}>
            Voir
          </a>
        ) : (
          <ActionButton label="Valider" tone="go" action={() => api.validate(run.id)} />
        ))}
      {run.state === 'error' && <ActionButton label="Relancer" tone="" action={() => api.retry(run.id)} />}
    </li>
  );
}

/** La bande « À traiter » : questions, livrables et erreurs, à faire défiler du doigt. */
export function TodoStrip({ agents, runs }: { agents: AgentView[]; runs: Run[] }) {
  const items = todo(runs);
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="a-traiter">
      <h2 id="a-traiter" className="section-title urgent">
        À traiter · {items.length}
      </h2>
      <ul className="todo-strip">
        {items.map((run) => (
          <TodoCard key={run.id} run={run} agent={agents.find((a) => a.id === run.agentId)} />
        ))}
      </ul>
    </section>
  );
}
