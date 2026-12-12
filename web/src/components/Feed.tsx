import { useLayoutEffect, useRef } from 'react';
import type { RunState } from '../../../src/runs/state.js';
import { eventLine } from '../derive.js';
import type { Ev } from '../store.js';

/** Un agent bavard produit des milliers d'événements : le téléphone n'en garde que la fin à l'écran. */
const MAX_LINES = 200;

/** Écart au bas du fil en deçà duquel il continue de suivre le direct. */
const FOLLOW_PX = 32;

function tone(event: Ev, line: string): string {
  if (event.kind === 'tool') return 'outil';
  if (event.kind === 'tool_result' || line.startsWith('Erreur')) return 'echec';
  return event.kind === 'text' ? 'parole' : 'jalon';
}

function emptyText(state: RunState): string {
  if (state === 'queued') return 'En file : le fil commencera avec le lancement.';
  if (state === 'running') return 'Démarrage…';
  return 'Aucune activité à afficher.';
}

/** Le fil d'activité : chaque action de l'agent, la dernière en bas, suivie tant qu'on ne remonte pas. */
export function Feed({ events, state }: { events: Ev[]; state: RunState }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lines = events
    .flatMap((event) => {
      const text = eventLine(event);
      return text === null ? [] : [{ id: event.id, text, tone: tone(event, text) }];
    })
    .slice(-MAX_LINES);
  const last = lines.at(-1)?.id;

  useLayoutEffect(() => {
    const el = box.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [last]);

  return (
    <div
      ref={box}
      className="feed"
      tabIndex={lines.length > 0 ? 0 : undefined}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_PX;
      }}
    >
      {lines.length === 0 ? (
        <p className="empty">{emptyText(state)}</p>
      ) : (
        <ol className="feed-lines" aria-label="Fil d’activité" data-live={state === 'running' || undefined}>
          {lines.map((line) => (
            <li key={line.id} data-tone={line.tone}>
              {line.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
