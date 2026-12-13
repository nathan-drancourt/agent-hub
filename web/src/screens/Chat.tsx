import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Run } from '../../../src/runs/repo.js';
import { api } from '../api.js';
import { ReplyBox } from '../components/ReplyBox.js';
import { useRequest } from '../components/useRequest.js';
import { eventLine, quotaBanner } from '../derive.js';
import type { Ev } from '../store.js';

/** Les marqueurs de fin de tour sont une consigne entre le Hub et claude, pas du texte à lire. */
const clean = (text: unknown): string => (typeof text === 'string' ? text.replace(/^<<(QUESTION|LIVRABLE)>>/gm, '').trim() : '');

/** Une discussion envoyée depuis le PC : les messages, puis la saisie, comme dans une messagerie. */
export function Chat({ run, events }: { run: Run; events: Ev[] }) {
  const request = useRequest();
  const [armed, setArmed] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const messages = events.flatMap((e) => {
    if (e.kind !== 'user' && e.kind !== 'text') return [];
    const text = clean(e.payload.text);
    return text === '' ? [] : [{ id: e.id, mine: e.kind === 'user', text }];
  });
  const busy = run.state === 'running' || run.state === 'queued';
  const activity = run.state === 'running' ? events.findLast((e) => e.kind === 'tool') : undefined;
  const last = messages.at(-1)?.id;

  useLayoutEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [last, run.state]);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 5_000);
    return () => clearTimeout(timer);
  }, [armed]);

  const reply = run.state === 'waiting_user' ? api.answer : api.retouch;
  return (
    <div className="chat">
      {messages.length === 0 && <p className="empty">Aucun message à afficher.</p>}
      <ol className="chat-messages" aria-label="Discussion">
        {messages.map((m) => (
          <li key={m.id} className={m.mine ? 'mine' : 'theirs'}>
            {m.text}
          </li>
        ))}
      </ol>

      {busy && (
        <p className="hint" role="status">
          {run.state === 'queued' ? 'En file…' : 'Claude écrit…'}
          {activity && ` ${eventLine(activity) ?? ''}`}
        </p>
      )}
      {run.state === 'error' && (
        <p className="failure" role="alert">
          {run.error ?? 'La réponse a échoué'}
        </p>
      )}
      {run.state === 'quota_paused' && <p className="banner quota">{quotaBanner([run])}</p>}
      {request.failure !== null && (
        <p className="failure" role="alert">
          {request.failure}
        </p>
      )}
      {(busy || run.state === 'error' || run.state === 'quota_paused') && (
        <div className="chat-actions">
          {run.state !== 'running' && run.state !== 'queued' && (
            <button type="button" className="button primary" disabled={request.pending} onClick={() => request.send(() => api.retry(run.id))}>
              Relancer
            </button>
          )}
          <button type="button" className="button stop" disabled={request.pending} onClick={() => request.send(() => api.cancel(run.id))}>
            Arrêter
          </button>
        </div>
      )}
      {(run.state === 'delivered' || run.state === 'waiting_user') && (
        <ReplyBox
          key={`${run.id}:${run.updatedAt}`}
          draftKey={`chat:${run.id}`}
          label="Ton message"
          submit="Envoyer"
          send={(text) => reply(run.id, text)}
        />
      )}
      {!busy && (
        <button
          type="button"
          className={`button stop chat-delete${armed ? ' armed' : ''}`}
          // Deux touchers : le premier arme, le second supprime.
          onClick={() => {
            if (!armed) return setArmed(true);
            api.deleteDiscussion(run.agentId).then(
              () => location.replace('#/'),
              (err: Error) => alert(err.message),
            );
          }}
        >
          {armed ? 'Confirmer la suppression' : 'Supprimer la discussion'}
        </button>
      )}
      <div ref={end} />
    </div>
  );
}
