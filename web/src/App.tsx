import { useSyncExternalStore } from 'react';
import { parseRoute } from './route.js';
import { Home } from './screens/Home.js';
import { useHub } from './useHub.js';

const onHashChange = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};

export function App() {
  const { state } = useHub();
  const route = parseRoute(useSyncExternalStore(onHashChange, () => location.hash));
  return (
    <main>
      {!state.connected && (
        <p className="banner offline" role="status">
          Hors connexion
        </p>
      )}
      {route.page === 'home' ? (
        <Home state={state} />
      ) : (
        <>
          <a className="back" href="#/">
            <span aria-hidden="true">‹ </span>Accueil
          </a>
          <p className="empty">Cet écran arrive bientôt.</p>
        </>
      )}
    </main>
  );
}
