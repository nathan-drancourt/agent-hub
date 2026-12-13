export type Route =
  | { page: 'home' }
  | { page: 'run'; id: string }
  | { page: 'agent'; id: string }
  | { page: 'edit'; id: string | null }
  | { page: 'launch'; agent: string | null };

const HOME: Route = { page: 'home' };

export function parseRoute(hash: string): Route {
  const [path = '', query] = hash.replace(/^#\/?/, '').split('?');
  if (path === 'lancer') return { page: 'launch', agent: new URLSearchParams(query).get('agent') };
  if (path === 'nouvel-agent') return { page: 'edit', id: null };
  const match = /^(run|agent|modifier)\/([^/]+)$/.exec(path);
  if (!match) return HOME;
  try {
    const page = match[1] === 'modifier' ? 'edit' : (match[1] as 'run' | 'agent');
    return { page, id: decodeURIComponent(match[2]!) };
  } catch {
    return HOME;
  }
}
