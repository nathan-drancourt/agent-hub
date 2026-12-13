import { useSyncExternalStore } from 'react';
import { ApplyResponse } from './components/useRequest.js';
import { parseRoute } from './route.js';
import { Detail } from './screens/Detail.js';
import { Edit } from './screens/Edit.js';
import { Home } from './screens/Home.js';
import { Launch } from './screens/Launch.js';
import { useHub } from './useHub.js';

const onHashChange = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};

export function App() {
  const { state, loadEvents, closeEvents, applyResponse, applyAgents } = useHub();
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
        ) : route.page === 'launch' ? (
          <Launch state={state} agent={route.agent} />
        ) : route.page === 'edit' ? (
          <Edit key={route.id ?? ''} state={state} id={route.id} onSaved={applyAgents} />
        ) : (
          <Detail
            key={`${route.page}/${route.id}`}
            state={state}
            route={route}
            loadEvents={loadEvents}
            closeEvents={closeEvents}
          />
        )}
      </main>
    </ApplyResponse>
  );
}
