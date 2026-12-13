import { useId, useState, type FormEvent } from 'react';
import type { Run } from '../../../src/runs/repo.js';
import { useRequest } from './useRequest.js';

/** Brouillons non envoyés : refermer la saisie ou quitter l'écran ne les perd pas. */
const drafts = new Map<string, string>();

/** Saisie d'une réponse ou d'une retouche. Le texte reste en place si le Hub refuse. */
export function ReplyBox({
  label,
  submit,
  send,
  draftKey,
  autoFocus,
}: {
  label: string;
  submit: string;
  send: (text: string) => Promise<Run>;
  /** Désigne le tour auquel répond le brouillon. */
  draftKey: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(() => drafts.get(draftKey) ?? '');
  const write = (value: string) => {
    drafts.set(draftKey, value);
    setText(value);
  };
  const request = useRequest();
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    request.send(async () => {
      const run = await send(text.trim());
      drafts.delete(draftKey);
      return run;
    });
  };
  return (
    <form className="reply" onSubmit={onSubmit}>
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={3} value={text} autoFocus={autoFocus} onChange={(e) => write(e.target.value)} />
      {request.failure !== null && (
        <p className="failure" role="alert">
          {request.failure}
        </p>
      )}
      <button type="submit" className="button primary" disabled={request.pending || text.trim() === ''}>
        {submit}
      </button>
    </form>
  );
}
