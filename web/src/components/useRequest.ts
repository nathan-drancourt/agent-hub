import { createContext, useContext, useState } from 'react';
import type { Run } from '../../../src/runs/repo.js';

/** Où ranger le lancement renvoyé par une action : fourni par la racine, qui tient le Hub. */
export const ApplyResponse = createContext<(run: Run) => void>(() => {});

/**
 * Une action envoyée au Hub : en attente jusqu'à sa réponse, avec son refus en français. Sa réponse porte le nouvel
 * état du lancement, rangé aussitôt : c'est lui qui remplace les boutons, même si le direct n'en dit rien.
 */
export function useRequest() {
  const apply = useContext(ApplyResponse);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const send = (action: () => Promise<Run>): void => {
    setPending(true);
    setFailure(null);
    action().then(apply, (err: unknown) => {
      setFailure(err instanceof Error ? err.message : String(err));
      setPending(false);
    });
  };
  return { pending, failure, send };
}
