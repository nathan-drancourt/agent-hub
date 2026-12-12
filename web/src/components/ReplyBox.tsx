import { useId, useState, type FormEvent } from 'react';
import { useRequest } from './useRequest.js';

/** Saisie d'une réponse ou d'une retouche. Le texte reste en place si le Hub refuse. */
export function ReplyBox({
  label,
  submit,
  send,
  autoFocus,
}: {
  label: string;
  submit: string;
  send: (text: string) => Promise<unknown>;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const request = useRequest();
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    request.send(() => send(text.trim()));
  };
  return (
    <form className="reply" onSubmit={onSubmit}>
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={3} value={text} autoFocus={autoFocus} onChange={(e) => setText(e.target.value)} />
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
