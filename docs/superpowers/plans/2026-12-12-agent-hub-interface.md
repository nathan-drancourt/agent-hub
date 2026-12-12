# Agent Hub, plan 2 : interface sur téléphone

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Piloter les agents depuis le téléphone : voir le bureau en direct, répondre, retoucher, valider et lancer.

**Architecture:** Le Hub Fastify sert une application React construite par Vite dans `dist/web`, sur la même origine que l'API et le WebSocket. La logique d'affichage est faite de fonctions pures testées par Vitest, les écrans sont testés par Playwright contre un vrai Hub branché sur le faux `claude`. En production, `tailscale serve` fournit le HTTPS et le Hub n'écoute que sur 127.0.0.1.

**Tech Stack:** TypeScript strict, Fastify 5, `@fastify/static` 10, React 19, Vite 8, `@vitejs/plugin-react` 6, CSS simple, Vitest 5, `@playwright/test` 1.

**Spec:** `docs/superpowers/specs/2026-12-11-agent-hub-design.md` (étape 3, écrans de la section 6). Maquettes : `.superpowers/brainstorm/*/content/ecrans-principaux.html`, à lire avant les tâches 4 à 6.

**Hors de ce plan :** déploiement du portfolio et bouton Valider d'un déploiement (plan 3), agents planifiés et « plus tard » (plan 4), édition des fiches depuis l'interface, jauge de quota en pourcentage (aucune source fiable : on affiche seulement la pause et l'heure de reprise), production de fichiers .docx par l'agent CV (il livre du .md ou du .html).

## Global Constraints

- TypeScript `strict`, ESM, imports serveur en `.js`. Le front est dans `web/`, ses types viennent de `src/` par `import type` seulement.
- Tous les textes affichés et les erreurs d'API sont en français, sans tiret cadratin. Erreur d'API : `{ erreur: string }`.
- Aucune ressource externe au chargement (polices, CDN, analytics).
- Écran de référence : 390 × 844. Aucun défilement horizontal. Cibles tactiles d'au moins 44 px. Animations coupées si `prefers-reduced-motion`.
- Le texte venant d'un agent est toujours rendu comme texte : jamais de `dangerouslySetInnerHTML`.
- Aucun nouveau droit pour les agents : ni `scripts/permission-hook.mjs` ni les listes `allow` ne changent. Seul un refus de lecture est ajouté (tâche 2).
- Après chaque tâche : `npx vitest run`, `npx tsc --noEmit` et, dès la tâche 3, `npx tsc -p web --noEmit` passent.

## Review Focus

1. Téléphone verrouillé puis rouvert : la connexion est morte, l'écran doit se resynchroniser et ne pas afficher un vieux « en cours » (tâche 3).
2. Double appui sur Lancer : un seul lancement créé (tâche 6).
3. Lancement de plusieurs centaines d'événements : l'écran détail reste fluide, 200 lignes au plus (tâche 5).
4. Livrable avec une très longue ligne ou du HTML : affiché tel quel, sans défilement horizontal (tâche 5).
5. Fichier trop gros, mauvais type, nom avec accents ou `../` : message clair, rien écrit hors du dossier prévu (tâche 2).

---

### Task 1: API, actions et garde d'origine

**Files:**
- Modify: `src/config.ts`, `src/hub/server.ts`, `src/runner/runner.ts`, `src/main.ts`, `src/notify/ntfy.ts`
- Test: `tests/config.test.ts`, `tests/hub/server.test.ts`, `tests/runner/runner.test.ts`, `tests/notify/ntfy.test.ts`

**Interfaces:**
- Produces:
  - `Config.publicUrl: string | null` (env `PUBLIC_URL`, URL `https:` ou `http:`, sans barre finale)
  - `export type AgentView = Pick<AgentSheet, 'id'|'nom'|'couleur'|'skills'|'entrees'|'livrable'|'planification'>` dans `src/hub/server.ts` ; `GET /api/agents` renvoie `AgentView[]`
  - `ServerDeps.hosts?: ReadonlySet<string>` (noms d'hôte en minuscules, sans port ; absent : pas de contrôle)
  - `Runner.validate(id): Run`, `Runner.reject(id): Run`, `Runner.retry(id): Run`
  - `POST /api/runs/:id/validate|reject|retry` renvoient le `Run`
  - `attachNotifier(bus, sheets, ntfyUrl, post?, publicUrl?: string | null)`

- [ ] **Step 1: Écrire les tests**

```ts
// server.test.ts
test('agents : ni permissions, ni dossiers, ni scripts', /* clés exactes : id, nom, couleur, skills, entrees, livrable, planification */);
test('hôte ou origine inconnus refusés', async () => {
  // hosts = new Set(['hub.example.ts.net', '127.0.0.1'])
  // Host: evil.test           -> 403 { erreur: 'Hôte non autorisé' }
  // Origin: http://evil.test  -> 403, sur GET, POST et l'upgrade /ws
  // Host: hub.example.ts.net sans Origin -> 200
});
test('valider et rejeter un livrable texte', /* delivered -> validated | rejected ; depuis queued -> 409 */);
test('valider un déploiement : 409 « Validation des déploiements pas encore disponible »', ...);
// runner.test.ts
test('retry depuis error : requeue et reprise de la session', /* pendingPrompt commence par
  "La tentative précédente a échoué. Reprends là où tu en étais." et rappelle l'ancien message */);
test('retry depuis error sans session : même prompt qu’avant', ...);
test('retry depuis running ou delivered : IllegalTransition (409), rien ne change', ...);
// ntfy.test.ts
test('en-tête Click = <publicUrl>/#/run/<id>, absent sans publicUrl', ...);
```

- [ ] **Step 2: Vérifier l'échec** : `npx vitest run tests/hub tests/runner tests/notify tests/config.test.ts`
- [ ] **Step 3: Implémenter.** Le contrôle est un hook `onRequest` (il couvre aussi l'upgrade WebSocket). `main.ts` passe `hosts` = `HOST`, `localhost`, `127.0.0.1` et le nom d'hôte de `publicUrl`. `retry` n'accepte que `error` et `quota_paused` ; le texte de reprise après redémarrage de `main.ts` (`recover`) reste inchangé.
- [ ] **Step 4: Tests et tsc verts**
- [ ] **Step 5: Commit** `feat: actions de l'interface et garde d'origine`

---

### Task 2: Pièces jointes et fichiers livrés

**Files:**
- Create: `src/hub/files.ts`
- Modify: `src/config.ts`, `src/hub/server.ts`, `src/main.ts`, `src/runner/command.ts`, `scripts/verifier-permissions.mjs`, `deploy/INSTALL.md` (variable `FILES_DIR`)
- Test: `tests/hub/files.test.ts`, `tests/runner/command.test.ts`

**Interfaces:**
- Produces:
  - `Config.filesDir: string` (env `FILES_DIR`, défaut `/var/lib/agent-hub/files`)
  - `saveUpload(filesDir: string, name: string, data: Buffer): { id: string; name: string }`
  - `uploadPath(filesDir: string, id: string): string | null` (null si l'identifiant n'est pas un UUID connu)
  - `listDeliverables(dir: string, since: number): { name: string; size: number }[]`
  - `POST /api/files?name=<nom>` avec `Content-Type: application/octet-stream` → 201 `{ id, name }`
  - `GET /api/runs/:id/files` → liste ; `GET /api/runs/:id/files/download?name=<nom>` → pièce jointe
  - `ServerDeps.filesDir: string`

- [ ] **Step 1: Écrire les tests**

```ts
test('upload accepté : .pdf .md .txt .png .jpg .jpeg, 10 Mo au plus', ...);
test('nom nettoyé : "../../Été CV.pdf" est écrit dans <filesDir>/uploads/<id>/Été CV.pdf', ...);
test('type refusé : .docx -> 400 « Type de fichier non pris en charge (PDF, texte ou image) »', ...);
test('trop gros -> 413 « Requête trop volumineuse »', ...);
test('entrée « fichier » : l’id est remplacé par le chemin absolu, un id inconnu -> 400 « Entrée invalide : cv »', ...);
test('livrables : extensions .md .txt .json .csv .docx .pdf .html, modifiés depuis le lancement, ni liens ni fichiers cachés', ...);
test('téléchargement : seuls les noms listés (sinon 404) ; Content-Disposition attachment, Content-Type application/octet-stream', ...);
test('agent sans livrable « fichier » : liste vide', ...);
// command.test.ts : GLOBAL_DENY contient 'Read(//var/lib/agent-hub/hub.db*)'
```

- [ ] **Step 2: Vérifier l'échec** : `npx vitest run tests/hub tests/runner/command.test.ts`
- [ ] **Step 3: Implémenter** sans dépendance multipart : `addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 }, …)`. Les livrables sont cherchés dans `sheet.ecriture`, profondeur 3 au plus, avec `lstat`. La pièce jointe reste hors du dépôt `~/.claude`.
- [ ] **Step 4: Tests et tsc verts**
- [ ] **Step 5: Vérifier avec le vrai CLI** : ajouter à `verifier-permissions` le cas « (f) lecture d'une pièce jointe hors du dossier de travail » (le modèle doit rendre le mot écrit dans le fichier), puis `npm run verifier-permissions` : les six cas sont OK
- [ ] **Step 6: Commit** `feat: pièces jointes et fichiers livrés`

---

### Task 3: Socle du front et données en direct

**Files:**
- Create: `vite.config.ts`, `web/index.html`, `web/tsconfig.json`, `web/src/{main.tsx,App.tsx,api.ts,store.ts,useHub.ts,derive.ts,route.ts,styles.css}`
- Modify: `package.json`, `src/config.ts`, `src/hub/server.ts`, `src/main.ts`
- Test: `tests/web/{store,derive,route}.test.ts`, `tests/hub/server.test.ts`

**Interfaces:**
- Consumes: routes des tâches 1 et 2, `Run`, `AgentView`, `HubEvent`
- Produces:
  - `type Ev = HubEvent & { id: number; ts: number }`
  - `type State = { agents: AgentView[]; runs: Record<string, Run>; events: Record<string, Ev[]>; connected: boolean }`
  - `reduce(state: State, action: Action): State` avec `Action` = `loaded` (agents, runs) | `run` | `events` (runId, Ev[]) | `connected` (booléen)
  - `resync(api, state: State, dispatch): Promise<void>` dans `store.ts`
  - `useHub(): { state: State; loadEvents(runId: string): void }`
  - `api` : `agents, runs, run(id, after), create(agentId, input), answer, retouch, cancel, validate, reject, retry, upload(file), files(id)` ; rejette avec `Error(erreur)`
  - `derive.ts` : `roomState(agent, runs): 'question'|'travaille'|'pret'|'erreur'|'pause'|'file'|'planifie'|'repos'`, `todo(runs): Run[]`, `eventLine(ev): string | null`, `quotaBanner(runs): string | null`
  - `route.ts` : `parseRoute(hash): { page: 'home' } | { page: 'run'; id } | { page: 'agent'; id } | { page: 'launch'; agent: string | null }`
  - `Config.webDir: string | null` (env `WEB_DIR` ; défaut : `web/` à côté de `main.js`)

- [ ] **Step 1: Écrire les tests**

```ts
// store : un événement déjà reçu (même id) n'est pas dupliqué ; les événements restent triés par id ;
//         un run plus ancien (updatedAt inférieur) n'écrase pas un plus récent.
// resync (fausse api) : recharge les runs, puis pour chaque journal ouvert demande les événements après le dernier id ;
//                       un run passé « delivered » pendant la coupure n'est plus affiché « running »
// derive : priorité des pièces question > travaille > pret > erreur > pause > file > planifie > repos ;
//          todo = waiting_user puis delivered puis error, le plus récent d'abord ;
//          quotaBanner = « Abonnement en pause · reprise vers 14:05 »
// eventLine :
//   tool Skill {skill:'lk-post'}              -> 'Skill lk-post chargé'
//   tool Read {file_path:'/x/voix.md'}        -> 'Lecture de voix.md'
//   tool Write|Edit                           -> 'Écriture de <nom>'
//   tool Bash {command:"node /s/format.mjs a"} -> 'Script format.mjs'
//   tool Glob|Grep                            -> 'Recherche'
//   tool_result isError                       -> 'Refusé ou en échec'
//   init -> 'Démarrage' ; result -> null ; system {raw} -> null ; system {runnerError} -> 'Erreur : …'
// route : '#/', '#/run/abc', '#/agent/fake', '#/lancer?agent=fake', hash inconnu -> home
// server : sert index.html sur '/', 404 JSON sur '/api/inconnu', démarre sans dossier web
```

- [ ] **Step 2: Vérifier l'échec** : `npx vitest run tests/web tests/hub`
- [ ] **Step 3: Implémenter.** `useHub` se reconnecte avec un délai croissant (1 s à 15 s). À chaque reconnexion et au retour au premier plan (`visibilitychange`), il recharge les runs puis les événements après le dernier id connu. Une bannière « Hors connexion » s'affiche si `connected` est faux. Scripts npm : `build` = `tsc && vite build` (sortie `dist/web`), `dev:web` = `vite` avec proxy de `/api` et `/ws` vers 127.0.0.1:8787.
- [ ] **Step 4: Tests, `tsc` des deux projets et `npm run build` verts**
- [ ] **Step 5: Commit** `feat: socle de l'interface et flux en direct`

---

### Task 4: Accueil, le bureau d'agents

**Files:**
- Create: `web/src/screens/Home.tsx`, `web/src/components/{Character.tsx,TodoStrip.tsx,Office.tsx}`, `scripts/serveur-demo.mjs`, `playwright.config.ts`, `e2e/{home.spec.ts,agents/factice.yaml}`
- Modify: `package.json`, `web/src/App.tsx`, `web/src/styles.css`, `.gitignore`, `scripts/fake-claude.mjs` si un scénario manque

**Interfaces:**
- Consumes: `useHub`, `derive.ts`, `api`
- Produces:
  - `<Character color={string} state={ReturnType<typeof roomState>} />` avec `data-state`
  - `npm run e2e` : construit le front puis lance Playwright ; `serveur-demo.mjs`, lancé par `tsx`, démarre le Hub sur 127.0.0.1:8799 avec `WEB_DIR=dist/web`, base, fiches, `FILES_DIR` et dossiers temporaires, et le faux `claude` à la place du vrai (mêmes substitutions que `tests/main.test.ts`)
  - Fiche de démo `factice` : entrées `idee` (texte), `format` (choix), `piece` (fichier), dossier d'écriture temporaire

- [ ] **Step 1: Écrire le test Playwright** (viewport 390 × 844)

```ts
test('le bureau montre chaque agent et son état', /* pièce « Agent factice » data-state=repos ; bouton « Lancer un agent » */);
test('une question apparaît dans À traiter sans recharger', async () => {
  // POST /api/runs avec idee='SCENARIO=question'
  // carte « Infra ou support ? » visible, bouton « Répondre » ouvre #/run/<id>, pièce data-state=question
});
test('un livrable propose Valider et la carte disparaît après validation', ...);
test('aucun défilement horizontal', /* scrollWidth <= clientWidth */);
```

- [ ] **Step 2: Vérifier l'échec** : `npm run e2e`
- [ ] **Step 3: Implémenter** d'après la maquette : bannière de quota, bande « À traiter » défilante, grille à deux colonnes, personnage en CSS (tape, bulle « ? », ✓, ⚠, 💤, 🕗), bouton + flottant. Chaque pièce est un lien vers `#/agent/<id>` avec un libellé accessible « <nom>, <état> ».
- [ ] **Step 4: `npm run e2e` vert**
- [ ] **Step 5: Regarder** l'écran dans le navigateur à 390 px et corriger ce qui s'écarte de la maquette
- [ ] **Step 6: Commit** `feat: accueil avec le bureau d'agents`

---

### Task 5: Détail d'un agent et d'un lancement

**Files:**
- Create: `web/src/screens/Detail.tsx`, `web/src/components/{Feed.tsx,Deliverable.tsx,ReplyBox.tsx}`, `e2e/detail.spec.ts`
- Modify: `web/src/App.tsx`, `web/src/styles.css`

**Interfaces:**
- Consumes: `useHub().loadEvents`, `eventLine`, `api`, `<Character>`
- `#/run/<id>` affiche ce lancement ; `#/agent/<id>` affiche le plus récent de l'agent, ou « Aucun lancement » avec le bouton Lancer

- [ ] **Step 1: Écrire le test Playwright**

```ts
test('fil en direct puis livrable avec Copier', /* texte « Post final » ; le presse-papiers contient « Post final » */);
test('répondre à une question relance et livre', ...);
test('retoucher renvoie le lancement en file', ...);
test('erreur (SCENARIO=crash) : message et bouton Relancer', ...);
test('arrêter un lancement lent (SCENARIO=lent) : état « Annulé »', ...);
test('livrable long ou HTML : affiché en texte, pas de défilement horizontal', ...);
test('plus de 200 événements : 200 lignes au plus, les dernières', ...); // ajouter au faux claude un scénario « bavard » (300 blocs)
test('historique : les anciens lancements de l’agent sont listés et ouvrables', ...);
```

- [ ] **Step 2: Vérifier l'échec** : `npm run e2e`
- [ ] **Step 3: Implémenter.** Boutons selon l'état : `waiting_user` Répondre et Arrêter ; `delivered` Copier, Retoucher, Valider, Rejeter ; `running` et `queued` Arrêter ; `error` Relancer et Arrêter ; `quota_paused` « Relancer maintenant » et Arrêter. Un livrable `fichier` liste les fichiers téléchargeables. Tous les boutons sont désactivés pendant leur requête et un refus de l'API s'affiche en français. Si le presse-papiers est indisponible (page en HTTP), le texte est sélectionné à la place.
- [ ] **Step 4: `npm run e2e` vert**
- [ ] **Step 5: Commit** `feat: détail d'un agent en direct`

---

### Task 6: Lancement

**Files:**
- Create: `web/src/screens/Launch.tsx`, `web/src/dictation.ts`, `e2e/launch.spec.ts`
- Modify: `web/src/App.tsx`, `web/src/styles.css`

**Interfaces:**
- Consumes: `api.create`, `api.upload`, `AgentView.entrees`
- Produces: `dictationSupported(): boolean`, `dictate(onText: (text: string) => void): () => void` (renvoie l'arrêt ; `fr-FR`)

- [ ] **Step 1: Écrire le test Playwright**

```ts
test('choisir un agent, saisir, joindre un fichier, lancer : on arrive sur #/run/<id>', ...);
test('Lancer désactivé tant qu’une entrée est vide', ...);
test('double appui : un seul lancement', /* GET /api/runs en compte un de plus */);
test('type de fichier refusé : message affiché, saisie conservée', ...);
test('le brouillon survit à un retour arrière', ...);
```

- [ ] **Step 2: Vérifier l'échec** : `npm run e2e`
- [ ] **Step 3: Implémenter** le formulaire à partir de `entrees` (texte : zone multiligne ; choix : pastilles ; fichier : bouton 📎). Le brouillon par agent est gardé dans `localStorage`. Le bouton « 🎤 Dicter » n'apparaît que si `dictationSupported()` ; la dictée du clavier reste disponible sinon. La liste des skills utilisés est affichée sous le bouton.
- [ ] **Step 4: `npm run e2e` vert**
- [ ] **Step 5: Commit** `feat: écran de lancement`

---

### Task 7: Application installable et mise en service

**Files:**
- Create: `web/public/{manifest.webmanifest,icon.svg,icon-192.png,icon-512.png,apple-touch-icon.png}`, `e2e/pwa.spec.ts`
- Modify: `web/index.html`, `deploy/INSTALL.md`, `deploy/agent-hub.service` si besoin

**Interfaces:**
- Consumes: `Config.publicUrl`, `HOST`

- [ ] **Step 1: Écrire le test** : le manifeste est servi en `application/manifest+json`, déclare `name` « Agent Hub », `display` « standalone », les icônes 192 et 512 existent.
- [ ] **Step 2: Vérifier l'échec** : `npm run e2e -- pwa`
- [ ] **Step 3: Implémenter** le manifeste et les métadonnées iOS. Les PNG sont rendus une fois depuis `icon.svg` avec Playwright puis versionnés. Pas de service worker.
- [ ] **Step 4: Mettre le guide à jour** : activation de MagicDNS et des certificats HTTPS dans la console Tailscale (le nom de la machine devient public dans les journaux de certificats), `tailscale serve --bg 8787`, `HOST=127.0.0.1`, `PUBLIC_URL=https://<machine>.<tailnet>.ts.net`, construction du front avant copie ou sur le serveur, ajout à l'écran d'accueil du téléphone. Adapter toutes les vérifications existantes qui visent `<ip-tailscale>:8787`, y compris celle qui prouve que rien n'écoute hors Tailscale.
- [ ] **Step 5: Tests, `npm run build` et `npm run e2e` verts**
- [ ] **Step 6: Commit** `feat: application installable et HTTPS Tailscale`
