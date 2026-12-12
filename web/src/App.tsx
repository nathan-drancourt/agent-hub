import { quotaBanner } from './derive.js';
import { useHub } from './useHub.js';

export function App() {
  const { state } = useHub();
  const quota = quotaBanner(Object.values(state.runs));
  return (
    <main>
      {!state.connected && (
        <p className="banner offline" role="status">
          Hors connexion
        </p>
      )}
      {quota !== null && <p className="banner quota">{quota}</p>}
      <h1>Mes agents</h1>
    </main>
  );
}
