import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api.js';
import { createHub, type Socket } from './live.js';

const openSocket = (): Socket => {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return new WebSocket(`${scheme}://${location.host}/ws`) as Socket;
};

/** À appeler une seule fois, à la racine : chaque appel ouvre sa propre connexion. */
export function useHub() {
  const [hub] = useState(() => createHub(api, openSocket));
  const state = useSyncExternalStore(hub.subscribe, hub.getState);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') hub.wake();
    };
    hub.start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      hub.stop();
    };
  }, [hub]);

  return { state, loadEvents: hub.loadEvents, closeEvents: hub.closeEvents, applyResponse: hub.applyResponse, applyAgents: hub.applyAgents };
}
