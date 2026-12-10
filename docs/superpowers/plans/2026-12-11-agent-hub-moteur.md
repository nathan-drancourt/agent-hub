# Agent Hub, plan 1 : socle et moteur (Runner + Hub) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un serveur Node sur le LXC qui lance les agents décrits par leur fiche, diffuse leur activité en direct, gère questions, retouches, erreurs et quota, et notifie le téléphone. L'interface (plan 2), le déploiement portfolio (plan 3) et la planification (plan 4) viennent ensuite.

**Architecture:** Un processus Node unique. Le Runner lance `claude -p` sans shell, lit le flux JSON ligne par ligne, enregistre chaque événement dans SQLite et le publie sur un bus interne que le Hub relaie en WebSocket. L'état d'un lancement suit une machine d'états pure, testée seule. Tout ce qui touche au monde extérieur (processus, git, ntfy, horloge) est injecté pour être remplacé dans les tests.

**Tech Stack:** Node 22, TypeScript (ESM), Fastify 5, @fastify/websocket, better-sqlite3, zod, yaml, vitest, tsx.

**Spec:** `docs/superpowers/specs/2026-12-11-agent-hub-design.md`

## Global Constraints

- Accès uniquement par Tailscale : le serveur écoute sur `HOST` (IP Tailscale du LXC), jamais `0.0.0.0` par défaut.
- Usage par abonnement Claude, pas de clé API : `ANTHROPIC_API_KEY` ne doit jamais être défini dans l'environnement du processus `claude`.
- Exécutions simultanées : `MAX_CONCURRENT` vaut 1 par défaut, 2 au maximum (valeur supérieure refusée au démarrage).
- Délai maximal d'un tour : `delai_max` de la fiche, 30 minutes par défaut.
- L'agent ne pousse que vers des branches `agent/*`, jamais vers `main`.
- Les processus sont lancés avec `spawn(cmd, args, { shell: false })` : aucune entrée utilisateur ne passe par un shell.
- Aucun secret dans le dépôt `~/.claude` ni dans ce dépôt : secrets dans `/etc/agent-hub/env` (droits 600).
- Textes destinés à l'utilisateur (notifications, erreurs d'API) en français.

## Review Focus

1. **Limite d'abonnement atteinte en cours de tour** : le lancement doit passer en `quota_paused` puis reprendre seul, pas finir en `error`. Test dans la tâche 7.
2. **Sortie de l'agent sans marqueur** (il oublie `<<QUESTION>>` ou `<<LIVRABLE>>`) : traiter le texte final comme livrable, ne jamais rester bloqué en `running`. Test dans la tâche 6.
3. **Redémarrage du serveur pendant un tour** : les lancements `running` repartent en file avec reprise de session. Test dans la tâche 11.
4. **Réponse envoyée à un lancement qui n'attend rien** (double tap, onglet périmé) : refus 409, état inchangé. Test dans la tâche 10.
5. **Entrée longue, multiligne, avec guillemets, `$()` ou emoji** : transmise telle quelle comme un seul argument, sans interprétation. Test dans la tâche 6.

---

## Structure des fichiers

```
agent-hub/
  package.json, tsconfig.json, vitest.config.ts
  src/
    config.ts                 chargement et validation de l'environnement
    db.ts                     ouverture SQLite + schéma
    agents/sheet.ts           schéma zod d'une fiche + chargement des YAML
    runs/state.ts             machine d'états (pure)
    runs/repo.ts              accès SQLite aux lancements et événements
    runner/stream.ts          flux JSON de claude -> événements du Hub
    runner/command.ts         arguments de claude + protocole des marqueurs
    runner/runner.ts          file, concurrence, exécution, délai, quota, reprise
    sync/claude-home.ts       git pull / push de ~/.claude
    notify/ntfy.ts            notifications
    hub/server.ts             routes HTTP + WebSocket
    bus.ts                    bus d'événements interne
    main.ts                   assemblage et reprise au démarrage
  agents/*.yaml               fiches des agents
  scripts/fake-claude.mjs     faux binaire claude pour les tests
  tests/**                    tests vitest, fixtures/*.jsonl
  deploy/agent-hub.service    unité systemd
  deploy/INSTALL.md           installation du LXC
```

---

### Task 1: Squelette, configuration et base SQLite

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `src/config.ts`, `src/db.ts`
- Test: `tests/config.test.ts`, `tests/db.test.ts`

**Interfaces:**
- Produces:
  - `type Config = { host: string; port: number; dbPath: string; agentsDir: string; workRoot: string; claudeHome: string; claudeBin: string; maxConcurrent: 1 | 2; ntfyUrl: string | null; quotaRetryMinutes: number }`
  - `loadConfig(env: Record<string, string | undefined>): Config` (lève une `Error` au message français si invalide)
  - `openDb(path: string): Database` (better-sqlite3, schéma créé si absent, `journal_mode = WAL`)

Variables : `HOST` (obligatoire), `PORT` (défaut 8787), `DB_PATH` (défaut `/var/lib/agent-hub/hub.db`), `AGENTS_DIR` (défaut `./agents`), `WORK_ROOT` (défaut `/srv/work`), `CLAUDE_HOME` (défaut `$HOME/.claude`), `CLAUDE_BIN` (défaut `claude`), `MAX_CONCURRENT` (défaut 1), `NTFY_URL` (facultatif), `QUOTA_RETRY_MINUTES` (défaut 30).

Schéma :
```sql
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, state TEXT NOT NULL,
  input TEXT NOT NULL, session_id TEXT, pending_prompt TEXT,
  outcome_text TEXT, error TEXT, resume_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id),
  ts INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_run ON events(run_id, id);
```

- [ ] **Step 1: Initialiser le projet** — `npm init -y`, `"type": "module"`, dépendances de la pile, scripts `test: vitest run`, `dev: tsx watch src/main.ts`, `build: tsc`. `git init` et `.gitignore` (`node_modules`, `dist`, `*.db`).
- [ ] **Step 2: Écrire les tests qui échouent**

```ts
test('valeurs par défaut', () => {
  const c = loadConfig({ HOST: '100.64.0.5' });
  expect(c).toMatchObject({ port: 8787, maxConcurrent: 1, quotaRetryMinutes: 30, ntfyUrl: null });
});
test('HOST obligatoire', () => expect(() => loadConfig({})).toThrow(/HOST/));
test('MAX_CONCURRENT > 2 refusé', () =>
  expect(() => loadConfig({ HOST: 'x', MAX_CONCURRENT: '3' })).toThrow(/MAX_CONCURRENT/));
test('openDb crée les tables', () => {
  const db = openDb(':memory:');
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
  expect(names).toEqual(expect.arrayContaining(['runs', 'events']));
});
```

- [ ] **Step 3: Vérifier l'échec** — `npx vitest run tests/config.test.ts tests/db.test.ts` → FAIL (modules absents).
- [ ] **Step 4: Implémenter `loadConfig` (zod) et `openDb`.**
- [ ] **Step 5: Vérifier le succès** — même commande → PASS.
- [ ] **Step 6: Commit** — `git commit -m "feat: squelette, configuration et base SQLite"`

---

### Task 2: Fiches d'agents

**Files:**
- Create: `src/agents/sheet.ts`, `agents/linkedin-post.yaml`, `agents/cv-audit.yaml`, `agents/fake.yaml`
- Test: `tests/agents/sheet.test.ts`

**Interfaces:**
- Produces:
  - `type AgentSheet = { id: string; nom: string; couleur: string; skills: string[]; dossier: string; entrees: { cle: string; libelle: string; type: 'texte' | 'choix' | 'fichier'; options?: string[] }[]; livrable: 'texte' | 'fichier' | 'deploiement'; permissions: { allow: string[]; deny: string[] }; planification: string | null; delaiMaxMinutes: number }`
  - `parseSheet(id: string, yamlText: string): AgentSheet` (`delaiMaxMinutes` défaut 30, `planification` défaut `null`, `deny` défaut `[]`)
  - `loadSheets(dir: string): Map<string, AgentSheet>` (id = nom du fichier sans `.yaml`)

`agents/linkedin-post.yaml` : skills `lk-post`, `lk-humain` ; dossier `~/.claude/linkedin` ; entrées `[{ cle: idee, libelle: "Ton idée", type: texte }, { cle: format, libelle: "Format", type: choix, options: [post, carrousel] }]` ; livrable `texte` ; allow `Read`, `Write`, `Edit`, `Glob`, `Grep`, `Skill`. `cv-audit.yaml` : skill `cv-audit` ; livrable `fichier`. `fake.yaml` : utilisé par les tests de bout en bout, aucun skill.

- [ ] **Step 1: Tests qui échouent**

```ts
test('valeurs par défaut appliquées', () => {
  const s = parseSheet('x', 'nom: X\ncouleur: "#0a66c2"\nskills: [lk-post]\ndossier: /tmp\nentrees: []\nlivrable: texte\npermissions: { allow: [Read] }');
  expect(s).toMatchObject({ id: 'x', delaiMaxMinutes: 30, planification: null, permissions: { deny: [] } });
});
test('livrable inconnu refusé', () => expect(() => parseSheet('x', '...livrable: video')).toThrow());
test('le dossier agents/ du dépôt se charge', () =>
  expect([...loadSheets('agents').keys()]).toEqual(expect.arrayContaining(['linkedin-post', 'cv-audit', 'fake'])));
```

- [ ] **Step 2: Vérifier l'échec** — `npx vitest run tests/agents` → FAIL.
- [ ] **Step 3: Implémenter `parseSheet` (zod sur le YAML) et `loadSheets`. `~` en tête de `dossier` est remplacé par `os.homedir()`.**
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: fiches d'agents`

---

### Task 3: Machine d'états des lancements

**Files:**
- Create: `src/runs/state.ts`
- Test: `tests/runs/state.test.ts`

**Interfaces:**
- Produces:
  - `type RunState = 'queued' | 'running' | 'waiting_user' | 'delivered' | 'validated' | 'rejected' | 'error' | 'quota_paused' | 'cancelled'`
  - `type RunEvent = 'start' | 'question' | 'deliver' | 'answer' | 'retouch' | 'validate' | 'reject' | 'fail' | 'quota' | 'requeue' | 'cancel'`
  - `transition(from: RunState, ev: RunEvent): RunState` (lève `IllegalTransition` sinon)
  - `class IllegalTransition extends Error { from; ev }`
  - `const TERMINAL: ReadonlySet<RunState>` = validated, rejected, cancelled

Table exacte :

| de | événement | vers |
|---|---|---|
| queued | start | running |
| running | question | waiting_user |
| running | deliver | delivered |
| running | fail | error |
| running | quota | quota_paused |
| running | requeue | queued |
| waiting_user | answer | queued |
| delivered | retouch | queued |
| delivered | validate | validated |
| delivered | reject | rejected |
| error | requeue | queued |
| quota_paused | requeue | queued |
| tout état non terminal | cancel | cancelled |

- [ ] **Step 1: Tests qui échouent** — un test paramétré (`test.each`) sur chaque ligne du tableau, plus :

```ts
test('réponse refusée hors attente', () => expect(() => transition('running', 'answer')).toThrow(IllegalTransition));
test('rien ne sort d\'un état terminal', () => {
  for (const s of TERMINAL) expect(() => transition(s, 'cancel')).toThrow(IllegalTransition);
});
```

- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter** avec une table `Record<RunState, Partial<Record<RunEvent, RunState>>>`.
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: machine d'états des lancements`

---

### Task 4: Dépôt des lancements et événements

**Files:**
- Create: `src/runs/repo.ts`, `src/bus.ts`
- Test: `tests/runs/repo.test.ts`

**Interfaces:**
- Consumes: `openDb` (tâche 1), `transition`, `RunState`, `RunEvent` (tâche 3)
- Produces:
  - `type Run = { id: string; agentId: string; state: RunState; input: Record<string, string>; sessionId: string | null; pendingPrompt: string | null; outcomeText: string | null; error: string | null; resumeAt: number | null; createdAt: number; updatedAt: number }`
  - `type HubEvent = { kind: 'init' | 'text' | 'tool' | 'tool_result' | 'result' | 'stderr' | 'system'; payload: Record<string, unknown> }`
  - `class Bus extends EventEmitter` émet `'run'` (`Run`) et `'event'` (`{ runId: string; id: number; ts: number } & HubEvent`)
  - `class RunRepo { constructor(db, bus, now: () => number); create(agentId: string, input: Record<string, string>, initialPrompt: string): Run; get(id): Run | null; list(filter?: { states?: RunState[] }): Run[]; apply(id, ev: RunEvent, patch?: Partial<Pick<Run, 'sessionId' | 'pendingPrompt' | 'outcomeText' | 'error' | 'resumeAt'>>): Run; appendEvent(runId, e: HubEvent): number; events(runId, afterId?: number): (HubEvent & { id: number; ts: number })[] }`
  - `create` produit un état `queued` avec `pendingPrompt = initialPrompt` (construit par la tâche 6, reçu ici tel quel).
  - `apply` passe par `transition` dans une transaction et émet `'run'`.

- [ ] **Step 1: Tests qui échouent**

```ts
test('create puis apply start', () => {
  const r = repo.create('fake', { idee: 'x' }, 'prompt');
  expect(r.state).toBe('queued');
  expect(repo.apply(r.id, 'start').state).toBe('running');
});
test('transition illégale ne modifie rien', () => {
  const r = repo.create('fake', {}, 'p');
  expect(() => repo.apply(r.id, 'answer')).toThrow();
  expect(repo.get(r.id)!.state).toBe('queued');
});
test('événements ordonnés et publiés', () => {
  const seen: unknown[] = []; bus.on('event', e => seen.push(e));
  const r = repo.create('fake', {}, 'p');
  repo.appendEvent(r.id, { kind: 'text', payload: { text: 'a' } });
  repo.appendEvent(r.id, { kind: 'text', payload: { text: 'b' } });
  expect(repo.events(r.id).map(e => e.payload.text)).toEqual(['a', 'b']);
  expect(repo.events(r.id, repo.events(r.id)[0].id)).toHaveLength(1);
  expect(seen).toHaveLength(2);
});
```

- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter** (ids `crypto.randomUUID()`, JSON pour `input` et `payload`).
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: dépôt des lancements et bus d'événements`

---

### Task 5: Lecture du flux JSON de Claude Code

**Files:**
- Create: `src/runner/stream.ts`, `tests/fixtures/stream-success.jsonl`, `tests/fixtures/stream-quota.jsonl`
- Test: `tests/runner/stream.test.ts`

**Interfaces:**
- Consumes: `HubEvent` (tâche 4)
- Produces:
  - `parseStreamLine(line: string): HubEvent[]` (ligne vide ou JSON invalide → `[{ kind: 'stderr', payload: { line } }]` si non vide, `[]` si vide)
  - `type StreamResult = { sessionId: string | null; finalText: string | null; isError: boolean; quotaHit: boolean }`
  - `class StreamAccumulator { push(line: string): HubEvent[]; result(): StreamResult }`

Correspondance avec la sortie de `claude -p --output-format stream-json --verbose` :
- `{"type":"system","subtype":"init","session_id":S}` → `init` `{ sessionId: S }`
- `{"type":"assistant","message":{"content":[...]}}` → un `text` par bloc `{type:"text"}` (`{ text }`) et un `tool` par bloc `{type:"tool_use"}` (`{ name, input }`)
- `{"type":"user","message":{"content":[{"type":"tool_result",...}]}}` → `tool_result` `{ toolUseId, isError, preview }` (preview = 300 premiers caractères)
- `{"type":"result",...}` → `result` `{ isError, text: result, durationMs }`
- tout autre `type` → `system` `{ raw }`

`quotaHit` vaut vrai si le `result` est en erreur et que son texte correspond à `/usage limit|rate limit|limit reached|5-hour limit/i`.

Les fixtures sont enregistrées une fois sur le LXC (`claude -p "dis bonjour" --output-format stream-json --verbose > stream-success.jsonl`). `stream-quota.jsonl` reprend `stream-success.jsonl` avec une dernière ligne `result` modifiée : `"is_error": true, "result": "Claude AI usage limit reached|1765450800"`.

- [ ] **Step 1: Tests qui échouent**

```ts
test('session et texte final extraits', () => {
  const acc = new StreamAccumulator();
  read('stream-success.jsonl').forEach(l => acc.push(l));
  expect(acc.result()).toMatchObject({ isError: false, quotaHit: false });
  expect(acc.result().sessionId).toMatch(/.+/);
  expect(acc.result().finalText).toMatch(/.+/);
});
test('quota détecté', () => {
  const acc = new StreamAccumulator();
  read('stream-quota.jsonl').forEach(l => acc.push(l));
  expect(acc.result()).toMatchObject({ isError: true, quotaHit: true });
});
test('tool_use devient un événement tool', () => {
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a' } }] } });
  expect(parseStreamLine(line)).toEqual([{ kind: 'tool', payload: { name: 'Read', input: { file_path: '/a' } } }]);
});
test('ligne illisible conservée en stderr', () =>
  expect(parseStreamLine('oops')).toEqual([{ kind: 'stderr', payload: { line: 'oops' } }]));
```

- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter.**
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: lecture du flux JSON de Claude Code`

---

### Task 6: Construction de la commande et protocole des marqueurs

**Files:**
- Create: `src/runner/command.ts`
- Test: `tests/runner/command.test.ts`

**Interfaces:**
- Consumes: `AgentSheet` (tâche 2)
- Produces:
  - `buildInitialPrompt(sheet: AgentSheet, input: Record<string, string>): string`
  - `buildClaudeArgs(sheet: AgentSheet, prompt: string, resumeSessionId: string | null): string[]`
  - `type Outcome = { kind: 'question' | 'deliverable'; text: string }`
  - `parseOutcome(finalText: string): Outcome`
  - `const SYSTEM_APPEND: string`

Arguments produits, dans cet ordre : `-p`, `prompt`, `--output-format`, `stream-json`, `--verbose`, `--append-system-prompt`, `SYSTEM_APPEND`, `--allowedTools`, `allow.join(',')`, puis `--disallowedTools`, `deny.join(',')` si `deny` non vide, puis `--resume`, `id` si reprise.

`SYSTEM_APPEND` (texte exact) :
```
Tu travailles sans interface : personne ne peut te répondre pendant ton tour.
Si tu as besoin d'une décision de l'utilisateur, termine ton message par une ligne <<QUESTION>> suivie de ta question, puis arrête-toi.
Quand le travail est fini, termine par une ligne <<LIVRABLE>> suivie du livrable complet, prêt à être copié.
Tu ne pousses jamais sur la branche main.
```

`buildInitialPrompt` : `Utilise les skills : <skills séparés par ", ">.` puis une ligne par entrée renseignée `<libellé> : <valeur>` dans l'ordre de `sheet.entrees` (les entrées absentes de `input` sont omises).

`parseOutcome` : prend le dernier marqueur présent ; le texte qui le suit, sans espaces de bord, est `text`. Sans marqueur : `{ kind: 'deliverable', text: finalText.trim() }`.

- [ ] **Step 1: Tests qui échouent**

```ts
test('entrée piégée transmise comme un seul argument', () => {
  const evil = 'Ligne 1\n"$(rm -rf /)" `id` 🚀 ' + 'x'.repeat(5000);
  const args = buildClaudeArgs(sheet, evil, null);
  expect(args[1]).toBe(evil);
  expect(args.filter(a => a === evil)).toHaveLength(1);
});
test('reprise ajoute --resume', () =>
  expect(buildClaudeArgs(sheet, 'p', 'abc').slice(-2)).toEqual(['--resume', 'abc']));
test('question détectée', () =>
  expect(parseOutcome('Je réfléchis\n<<QUESTION>>\nInfra ou support ?')).toEqual({ kind: 'question', text: 'Infra ou support ?' }));
test('dernier marqueur gagnant', () =>
  expect(parseOutcome('<<QUESTION>> a\n<<LIVRABLE>>\nPost final').kind).toBe('deliverable'));
test('sans marqueur : livrable', () =>
  expect(parseOutcome('  Voici le post  ')).toEqual({ kind: 'deliverable', text: 'Voici le post' }));
test('prompt initial', () =>
  expect(buildInitialPrompt(lkSheet, { idee: 'Migration Proxmox' })).toBe('Utilise les skills : lk-post, lk-humain.\nTon idée : Migration Proxmox'));
```

- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter.**
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: commande claude et protocole des marqueurs`

---

### Task 7: Runner

**Files:**
- Create: `src/runner/runner.ts`, `scripts/fake-claude.mjs`
- Test: `tests/runner/runner.test.ts`

**Interfaces:**
- Consumes: `RunRepo` (4), `StreamAccumulator` (5), `buildClaudeArgs`, `parseOutcome`, `buildInitialPrompt` (6), `AgentSheet` (2), `Config` (1)
- Produces:
  - `type Spawner = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams`
  - `type Hooks = { beforeRun(run: Run, sheet: AgentSheet): Promise<void>; afterRun(run: Run, sheet: AgentSheet): Promise<void> }` (tâche 8 les fournit ; défaut : rien)
  - `class Runner { constructor(deps: { repo: RunRepo; sheets: Map<string, AgentSheet>; config: Config; spawn: Spawner; hooks?: Hooks; now: () => number; setTimer: (fn: () => void, ms: number) => unknown }); enqueue(agentId: string, input: Record<string, string>): Run; answer(runId: string, text: string): Run; retouch(runId: string, text: string): Run; cancel(runId: string): Run; tick(): void; idle(): Promise<void> }`

Comportement :
- `tick()` démarre des lancements `queued` (plus anciens d'abord) tant que le nombre en cours est inférieur à `maxConcurrent`. Il est appelé après chaque changement d'état et par un minuteur de 15 s.
- Exécution : `hooks.beforeRun` (si erreur : `fail` avec `error` = message, sans lancer `claude`), `apply('start')`, `spawn(config.claudeBin, buildClaudeArgs(sheet, run.pendingPrompt, run.sessionId), { cwd: sheet.dossier ou WORK_ROOT/<agent>/<run> pour un déploiement, env sans ANTHROPIC_API_KEY })`. Chaque ligne de stdout passe par l'accumulateur puis `appendEvent`. stderr → événements `stderr`.
- Fin du processus : `sessionId` enregistré ; si `quotaHit` → `quota` avec `resumeAt = now + quotaRetryMinutes`, minuteur qui fait `requeue` ; sinon si code ≠ 0 ou `isError` → `fail` ; sinon `parseOutcome(finalText)` → `question` ou `deliver` avec `outcomeText`. Puis `hooks.afterRun`.
- Délai : un minuteur `setTimer(…, delaiMaxMinutes * 60_000)` envoie `SIGTERM`, puis `fail` avec `error = "Délai dépassé (N min)"`. Il est annulé si le processus se termine avant.
- `answer` et `retouch` : `apply('answer' | 'retouch', { pendingPrompt: text })`. `cancel` tue le processus s'il tourne.
- `idle()` se résout quand plus aucun processus ne tourne (tests).

`scripts/fake-claude.mjs` rejoue un scénario choisi par le prompt : s'il contient `SCENARIO=question`, `=livrable`, `=quota`, `=crash` ou `=lent`, il écrit les lignes JSON correspondantes sur stdout (session `fake-1`), `crash` sort en code 1, `lent` attend 10 s.

- [ ] **Step 1: Tests qui échouent** — le `Spawner` de test enregistre `args` et `env` puis lance réellement `child_process.spawn(process.execPath, ['scripts/fake-claude.mjs', ...args], opts)`. `now` est fixé à `NOW` et `setTimer` empile les fonctions que `fireTimers()` exécute. `settle()` attend `runner.idle()` puis un `setImmediate`.

```ts
test('question puis réponse puis livrable', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=question' }); await runner.idle();
  expect(repo.get(r.id)).toMatchObject({ state: 'waiting_user', outcomeText: expect.any(String), sessionId: 'fake-1' });
  runner.answer(r.id, 'SCENARIO=livrable'); await runner.idle();
  expect(repo.get(r.id)!.state).toBe('delivered');
  expect(lastArgs()).toEqual(expect.arrayContaining(['--resume', 'fake-1']));
});
test('quota : pause puis reprise automatique', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=quota' }); await runner.idle();
  expect(repo.get(r.id)).toMatchObject({ state: 'quota_paused', resumeAt: NOW + 30 * 60_000 });
  fireTimers(); expect(repo.get(r.id)!.state).not.toBe('quota_paused');
});
test('crash : erreur avec journal', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=crash' }); await runner.idle();
  expect(repo.get(r.id)!.state).toBe('error'); expect(repo.events(r.id).length).toBeGreaterThan(0);
});
test('concurrence limitée à maxConcurrent', async () => {
  runner.enqueue('fake', { idee: 'SCENARIO=lent' }); runner.enqueue('fake', { idee: 'SCENARIO=lent' });
  await new Promise(setImmediate);
  expect(repo.list({ states: ['running'] })).toHaveLength(1);
  expect(repo.list({ states: ['queued'] })).toHaveLength(1);
});
test('délai dépassé', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=lent' }); await new Promise(setImmediate);
  fireTimers(); await settle();                    // le minuteur de délai de 30 min se déclenche
  expect(repo.get(r.id)).toMatchObject({ state: 'error', error: 'Délai dépassé (30 min)' });
});
test('ANTHROPIC_API_KEY retirée de l\'environnement', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test'; runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  expect(lastEnv().ANTHROPIC_API_KEY).toBeUndefined();
});
test('beforeRun en échec : pas de lancement de claude', async () => {
  hooks.beforeRun = async () => { throw new Error('Conflit de synchro'); };
  const r = runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  expect(repo.get(r.id)).toMatchObject({ state: 'error', error: 'Conflit de synchro' }); expect(spawnCount()).toBe(0);
});
```

- [ ] **Step 2: Vérifier l'échec** — `npx vitest run tests/runner/runner.test.ts` → FAIL.
- [ ] **Step 3: Écrire `scripts/fake-claude.mjs` puis implémenter `Runner`.**
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: runner avec file, reprise, délai et quota`

---

### Task 8: Synchronisation de `~/.claude`

**Files:**
- Create: `src/sync/claude-home.ts`
- Test: `tests/sync/claude-home.test.ts`

**Interfaces:**
- Consumes: `Hooks` (tâche 7)
- Produces:
  - `class SyncError extends Error` (message français)
  - `syncPull(dir: string, git?: GitExec): Promise<void>` → `git -C dir pull --ff-only` ; échec → `SyncError("Synchro de ~/.claude impossible : conflit ou réseau")`
  - `syncPush(dir: string, message: string, git?: GitExec): Promise<void>` → `add -A`, `commit -m message` seulement si `status --porcelain` non vide, puis `push`
  - `makeSyncHooks(dir: string, git?: GitExec): Hooks` (`beforeRun` = pull, `afterRun` = push avec message `agent-hub: <agentId> <runId>`)
  - `type GitExec = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>`

- [ ] **Step 1: Tests qui échouent** — sur de vrais dépôts temporaires (`git init --bare` + deux clones) :

```ts
test('pull récupère un commit distant', ...);          // fichier poussé depuis le clone B visible dans A
test('push n\'ajoute aucun commit si rien ne change', ...); // git rev-list --count HEAD inchangé
test('divergence : SyncError', async () => {           // commits concurrents sur A et B
  await expect(syncPull(a)).rejects.toBeInstanceOf(SyncError);
});
```

- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter** (`GitExec` par défaut = `execFile('git', args)`).
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: synchronisation de ~/.claude`

---

### Task 9: Notifications ntfy

**Files:**
- Create: `src/notify/ntfy.ts`
- Test: `tests/notify/ntfy.test.ts`

**Interfaces:**
- Consumes: `Bus`, `Run`, `AgentSheet`
- Produces: `attachNotifier(bus: Bus, sheets: Map<string, AgentSheet>, ntfyUrl: string | null, post?: (url: string, body: string, headers: Record<string, string>) => Promise<void>): void`

Messages (titre en en-tête `Title`, corps en texte), uniquement à l'entrée dans ces états :

| État | Titre | Corps |
|---|---|---|
| waiting_user | `<nom> a une question` | `outcomeText` (200 caractères max) |
| delivered | `<nom> : livrable prêt` | 200 premiers caractères du livrable |
| error | `<nom> : erreur` | `error` |
| quota_paused | `<nom> en pause` | `Limite d'abonnement atteinte, reprise vers HH:MM` (heure locale de `resumeAt`) |

`ntfyUrl` nul : aucune requête. Échec réseau : journalisé, jamais propagé.

- [ ] **Step 1: Tests qui échouent** — un test par ligne du tableau (titre et corps exacts), un test « pas de double envoi si l'état ne change pas », un test « `ntfyUrl` nul », un test « erreur réseau avalée ».
- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter** (mémoriser le dernier état notifié par `runId`).
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: notifications ntfy`

---

### Task 10: Hub HTTP et WebSocket

**Files:**
- Create: `src/hub/server.ts`
- Test: `tests/hub/server.test.ts`

**Interfaces:**
- Consumes: `Runner` (7), `RunRepo`, `Bus` (4), `AgentSheet` (2), `IllegalTransition` (3)
- Produces: `buildServer(deps: { runner: Runner; repo: RunRepo; bus: Bus; sheets: Map<string, AgentSheet> }): FastifyInstance`

Routes :

| Méthode | Chemin | Corps | Réponse |
|---|---|---|---|
| GET | `/api/agents` | | `AgentSheet[]` |
| POST | `/api/runs` | `{ agentId, input }` | 201 `Run` ; 404 agent inconnu ; 400 entrée invalide |
| GET | `/api/runs?state=a,b` | | `Run[]` (récents d'abord) |
| GET | `/api/runs/:id?after=N` | | `{ run, events }` |
| POST | `/api/runs/:id/answer` | `{ text }` | 200 `Run` ; 409 si pas `waiting_user` |
| POST | `/api/runs/:id/retouch` | `{ text }` | 200 ; 409 si pas `delivered` |
| POST | `/api/runs/:id/cancel` | | 200 ; 409 si terminal |
| GET | `/ws` | | WebSocket : messages `{ type: 'run', run }` et `{ type: 'event', runId, event }` |

`IllegalTransition` → 409 `{ erreur: "Ce lancement n'attend pas cette action (état : <state>)" }`. `text` vide → 400. Pas de route de validation de déploiement ici (plan 3).

- [ ] **Step 1: Tests qui échouent** (`app.inject`, Runner réel + fake-claude)

```ts
test('réponse à un lancement qui n\'attend rien : 409 et état inchangé', async () => {
  const run = (await post('/api/runs', { agentId: 'fake', input: { idee: 'SCENARIO=livrable' } })).json();
  await runner.idle();
  const res = await post(`/api/runs/${run.id}/answer`, { text: 'oui' });
  expect(res.statusCode).toBe(409);
  expect(repo.get(run.id)!.state).toBe('delivered');
});
test('agent inconnu : 404', ...);
test('texte vide : 400', ...);
test('events après N', ...);           // ?after= renvoie uniquement les suivants
test('le WebSocket relaie run et event', ...); // client ws réel sur app.listen({ port: 0 })
```

- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter** (schémas zod sur les corps).
- [ ] **Step 4: Vérifier le succès** → PASS.
- [ ] **Step 5: Commit** — `feat: hub HTTP et WebSocket`

---

### Task 11: Assemblage et reprise au démarrage

**Files:**
- Create: `src/main.ts`
- Test: `tests/main.test.ts`

**Interfaces:**
- Consumes: tout ce qui précède
- Produces: `start(env: Record<string, string | undefined>, overrides?: { spawn?: Spawner; git?: GitExec }): Promise<{ app: FastifyInstance; runner: Runner; stop(): Promise<void> }>`

Au démarrage : `loadConfig`, `openDb`, `loadSheets`, `Bus`, `RunRepo`, `Runner` avec `makeSyncHooks(config.claudeHome)`, `attachNotifier`, `buildServer`, écoute sur `HOST:PORT`. Puis **reprise** : chaque lancement `running` reçoit `requeue` avec `pendingPrompt = "Le serveur a redémarré pendant ton tour. Reprends là où tu en étais."` (sa `sessionId` est conservée, donc `--resume`) ; chaque `quota_paused` dont `resumeAt` est passé reçoit `requeue`, les autres reprennent un minuteur. Puis `runner.tick()`.

- [ ] **Step 1: Test qui échoue**

```ts
test('un lancement running au redémarrage reprend avec --resume', async () => {
  const db = openDb(tmpDb);                                  // état laissé par un « crash »
  insertRun(db, { id: 'r1', agentId: 'fake', state: 'running', sessionId: 'fake-1' });
  const hub = await start({ HOST: '127.0.0.1', PORT: '0', DB_PATH: tmpDb, AGENTS_DIR: 'agents' }, { spawn: recordingSpawn, git: okGit });
  await hub.runner.idle();
  expect(recordingSpawn.lastArgs).toEqual(expect.arrayContaining(['--resume', 'fake-1']));
  await hub.stop();
});
```

- [ ] **Step 2: Vérifier l'échec** → FAIL.
- [ ] **Step 3: Implémenter `start` et le point d'entrée** (`if (import.meta.url === pathToFileURL(process.argv[1]).href) start(process.env)`).
- [ ] **Step 4: Vérifier le succès et toute la suite** — `npm test` → tout PASS.
- [ ] **Step 5: Commit** — `feat: assemblage et reprise au démarrage`

---

### Task 12: Installation sur le LXC et essai réel

**Files:**
- Create: `deploy/agent-hub.service`, `deploy/INSTALL.md`

`agent-hub.service` : `User=agenthub`, `EnvironmentFile=/etc/agent-hub/env`, `WorkingDirectory=/opt/agent-hub`, `ExecStart=/usr/bin/node dist/main.js`, `Restart=on-failure`, `NoNewPrivileges=true`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/agent-hub /srv/work /home/agenthub`.

`INSTALL.md`, dans l'ordre : création du LXC Debian (4 vCPU, 8 Go, 30 Go) ; Node 22 ; Tailscale et relevé de l'IP ; utilisateur `agenthub` sans sudo ; installation de Claude Code et `claude setup-token` sous `agenthub` ; clone du dépôt privé `~/.claude` avec une clé de déploiement en écriture ; `/etc/agent-hub/env` en 600 (`HOST`, `NTFY_URL`, `CLAUDE_CODE_OAUTH_TOKEN`) ; `npm ci && npm run build` ; `systemctl enable --now agent-hub` ; enregistrement des fixtures de la tâche 5.

- [ ] **Step 1: Écrire les deux fichiers.**
- [ ] **Step 2: Installer sur le LXC en suivant `INSTALL.md`.**
- [ ] **Step 3: Vérifier** — depuis le téléphone (Tailscale actif) : `curl http://<ip-tailscale>:8787/api/agents` liste `linkedin-post`, `cv-audit`, `fake`.
- [ ] **Step 4: Essai réel** — `POST /api/runs` sur `linkedin-post` avec une vraie idée : notification « a une question » ou « livrable prêt » reçue sur le téléphone, événements visibles via `GET /api/runs/:id`, commit `agent-hub: linkedin-post …` présent dans le dépôt `~/.claude`.
- [ ] **Step 5: Vérifier l'isolement** — `curl` depuis une machine hors Tailscale échoue ; `ss -ltnp` montre l'écoute sur l'IP Tailscale seulement.
- [ ] **Step 6: Commit** — `chore: unité systemd et guide d'installation`

---

## Plans suivants

- **Plan 2 — Interface** : PWA React (accueil bureau + « À traiter », détail en direct, lancement), dictée, pièces jointes, téléchargement des fichiers livrés.
- **Plan 3 — Déploiement** : service Git (`agent/*`, pull request, URL de preview Cloudflare, Valider et Rejeter), agent portfolio.
- **Plan 4 — Planification** : agents planifiés (cron), jauge de quota sur l'accueil.
