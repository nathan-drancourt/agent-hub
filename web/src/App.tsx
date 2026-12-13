import { useSyncExternalStore } from 'react';
import { ApplyResponse } from './components/useRequest.js';
import { parseRoute } from './route.js';
import { Detail } from './screens/Detail.js';
import { Home } from './screens/Home.js';
import { useHub } from './useHub.js';

const onHashChange = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};

export function App() {
  const { state, loadEvents, closeEvents, applyResponse } = useHub();
  const route = parseRoute(useSyncExternalStore(onHashChange, () => location.hash));
  return (
    <ApplyResponse value={applyResponse}>
      <main>
        {!state.connected && (
          <p className="banner offline" role="status">
            Hors connexion
          </p>
        )}
        {route.page === 'home' ? (
          <Home state={state} />
        ) : route.page === 'run' || route.page === 'agent' ? (
          <Detail
            key={`${route.page}/${route.id}`}
            state={state}
            route={route}
            loadEvents={loadEvents}
            closeEvents={closeEvents}
          />
        ) : (
          <>
            <a className="back" href="#/">
              <span aria-hidden="true">‹ </span>Accueil
            </a>
            <p className="empty">Cet écran arrive bientôt.</p>
          </>
        )}
      </main>
    </ApplyResponse>
  );
}
