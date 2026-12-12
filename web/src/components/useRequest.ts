import { useState } from 'react';

/**
 * Une action envoyée au Hub : en attente jusqu'à sa réponse, avec son refus en français. Après un succès l'attente
 * dure : c'est le nouvel état du lancement, annoncé par le Hub, qui remplace les boutons.
 */
export function useRequest() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const send = (action: () => Promise<unknown>): void => {
    setPending(true);
    setFailure(null);
    action().then(undefined, (err: unknown) => {
      setFailure(err instanceof Error ? err.message : String(err));
      setPending(false);
    });
  };
  return { pending, failure, send };
}
