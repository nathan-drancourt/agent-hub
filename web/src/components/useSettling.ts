import { useEffect, useState } from 'react';

/** Durée pendant laquelle des boutons ignorent les appuis après avoir changé. */
const SETTLE_MS = 500;

/**
 * Vrai juste après un changement de `key` : un bouton vient de prendre la place d'un autre sous le doigt, et le
 * second appui d'un double appui déclencherait une action jamais vue (valider, arrêter).
 */
export function useSettling(key: string): boolean {
  const [settled, setSettled] = useState({ key, done: false });
  // Recalé pendant le rendu : aucune image où les nouveaux boutons seraient déjà actifs.
  if (settled.key !== key) setSettled({ key, done: false });
  useEffect(() => {
    const timer = setTimeout(() => setSettled({ key, done: true }), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return settled.key !== key || !settled.done;
}
