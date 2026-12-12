import type { CSSProperties } from 'react';
import type { roomState } from '../derive.js';

/** Bulle au-dessus du personnage ; « travaille » n'en a pas, on le voit taper. */
const BUBBLES: Partial<Record<ReturnType<typeof roomState>, string>> = {
  question: '?',
  pret: '✓',
  erreur: '⚠',
  pause: '⏸',
  file: '…',
  planifie: '🕗',
  repos: '💤',
};

/** Le personnage d'un agent à son bureau, dessiné en CSS. Décoratif : l'état est dit par le texte autour. */
export function Character({ color, state }: { color: string; state: ReturnType<typeof roomState> }) {
  const bubble = BUBBLES[state];
  return (
    <span className="scene" data-state={state} style={{ '--agent': color } as CSSProperties} aria-hidden="true">
      <span className="floor" />
      <span className="chair" />
      <span className="guy">
        <span className="head" />
        <span className="torso" />
      </span>
      <span className="desk" />
      <span className="monitor">
        <span className="code" />
      </span>
      <span className="keyboard" />
      <span className="hand" />
      <span className="hand right" />
      {bubble !== undefined && <span className="bubble">{bubble}</span>}
    </span>
  );
}
