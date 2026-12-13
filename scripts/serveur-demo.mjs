// Hub de démonstration pour les tests de bout en bout (`npm run e2e`), à lancer avec tsx :
// base, fiches et dossiers temporaires, faux `claude` à la place du vrai et aucun git.
// DEMO_AGENTS peut désigner un dossier de fiches supplémentaires.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../src/main.ts';

const PORT = '8799';
const root = (...parts) => path.join(path.dirname(fileURLToPath(import.meta.url)), '..', ...parts);
const fakeClaude = root('scripts', 'fake-claude.mjs');

// Dossier fixe, vidé au démarrage : sous Windows, Playwright tue le serveur sans lui laisser le temps de nettoyer.
const tmp = path.join(os.tmpdir(), `agent-hub-demo-${PORT}`);
fs.rmSync(tmp, { recursive: true, force: true });
const agents = path.join(tmp, 'agents');
for (const dir of ['agents', 'travail', 'ecriture']) fs.mkdirSync(path.join(tmp, dir), { recursive: true });

for (const source of [root('e2e', 'agents'), process.env.DEMO_AGENTS].filter(Boolean)) {
  for (const file of fs.readdirSync(source).filter((f) => f.endsWith('.yaml'))) {
    const sheet = fs.readFileSync(path.join(source, file), 'utf8').replaceAll('__TMP__', tmp);
    fs.writeFileSync(path.join(agents, file), sheet);
  }
}

const hub = await start(
  {
    HOST: '127.0.0.1',
    PORT,
    DB_PATH: path.join(tmp, 'hub.db'),
    AGENTS_DIR: agents,
    AGENTS_PERSO_DIR: path.join(tmp, 'perso'),
    DISCUSSIONS_DIR: path.join(tmp, 'discussions'),
    WEB_DIR: root('dist', 'web'),
    FILES_DIR: path.join(tmp, 'files'),
    WORK_ROOT: path.join(tmp, 'work'),
    CLAUDE_HOME: path.join(tmp, 'claude-home'),
  },
  {
    spawn: (_cmd, args, opts) => spawn(process.execPath, [fakeClaude, ...args], { ...opts, shell: false }),
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
  },
);
// Deux skills factices, pour l'écran de création des agents.
for (const nom of ['cv-audit', 'lk-post']) {
  fs.mkdirSync(path.join(tmp, 'claude-home', 'skills', nom), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'claude-home', 'skills', nom, 'SKILL.md'), `# ${nom}\n`);
}
console.log(`Démonstration sur http://127.0.0.1:${PORT}`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void hub.stop().finally(() => process.exit(0)));
}
