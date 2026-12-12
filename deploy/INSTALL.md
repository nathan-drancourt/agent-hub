# Installer Agent Hub sur un LXC du homelab

Ce guide part d'un hyperviseur vide et aboutit à un service `agent-hub` accessible uniquement par Tailscale. Les commandes s'exécutent en `root` sur le LXC, sauf mention contraire. Les valeurs entre chevrons (`<ip-tailscale>`, `<sujet-ntfy-aleatoire>`, etc.) sont à remplacer. Ne les notez jamais dans un dépôt.

## 1. Créer le LXC

Créez un conteneur Debian (12 ou 13) avec 4 vCPU, 8 Go de mémoire et 30 Go de disque.

Sur Proxmox avec un conteneur non privilégié, activez l'option `nesting` (le service utilise `ProtectSystem` et `PrivateTmp`) et donnez accès à `/dev/net/tun` pour Tailscale. Ajoutez ces lignes à `/etc/pve/lxc/<id>.conf` sur l'hôte puis redémarrez le conteneur.

```
features: nesting=1
lxc.cgroup2.devices.allow: c 10:200 rwm
lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
```

Dans le conteneur, installez les paquets de base et réglez le fuseau horaire (les notifications affichent l'heure locale du serveur).

```bash
apt-get update && apt-get upgrade -y
apt-get install -y ca-certificates curl git openssh-client nano
timedatectl set-timezone Europe/Paris
```

## 2. Installer Node 22

Il faut Node 22.12 ou plus récent. Le paquet `nodejs` de Debian peut être trop ancien, d'où le dépôt NodeSource.

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs
node --version
which node
```

Résultat attendu : une version `v22.12.0` ou supérieure et le chemin `/usr/bin/node` (celui qu'utilise le service).

## 3. Installer Tailscale et relever l'IP

```bash
curl -fsSL https://tailscale.com/install.sh | sh
tailscale up
tailscale ip -4
```

Notez l'adresse affichée : c'est la valeur `<ip-tailscale>` de la suite. Dans la console d'administration Tailscale, désactivez l'expiration de clé pour cette machine afin qu'elle ne sorte pas du réseau au bout de quelques mois.

## 4. Créer l'utilisateur `agenthub`

Cet utilisateur n'a ni mot de passe ni droits `sudo`.

```bash
adduser --disabled-password --gecos "" agenthub
mkdir -p /var/lib/agent-hub /srv/work
chown agenthub:agenthub /var/lib/agent-hub /srv/work
chmod 750 /var/lib/agent-hub /srv/work
```

Les deux dossiers doivent exister avant le démarrage du service.

## 5. Installer Claude Code sous `agenthub`

```bash
su - agenthub
curl -fsSL https://claude.ai/install.sh | bash
~/.local/bin/claude --version
~/.local/bin/claude setup-token
exit
```

`setup-token` affiche une adresse à ouvrir dans le navigateur de votre ordinateur puis fournit un jeton d'abonnement. Conservez-le dans un gestionnaire de mots de passe jusqu'à l'étape 7. Ce jeton expire : il faudra le renouveler de la même façon.

Le service ne connaît pas le `PATH` de `agenthub`. Le chemin absolu `/home/agenthub/.local/bin/claude` sera donc donné dans `CLAUDE_BIN`.

## 6. Cloner le dépôt privé `~/.claude`

Ce dépôt contient les skills et les dossiers de travail des agents. Le Hub fait un `git pull` avant chaque tour puis un `git add -A`, un commit et un `git push` après.

### Préparer le dépôt

Le dépôt doit être **privé** et ne contenir aucun identifiant ni secret. Placez ce `.gitignore` à sa racine avant le premier commit. Il ignore tout sauf ce qui est explicitement partagé.

```gitignore
# Tout est ignoré par défaut (dont .credentials.json, projects/, history.jsonl, settings*.json)
/*
!/.gitignore
!/CLAUDE.md
!/skills/
!/linkedin/
!/cv/

# Secrets éventuels à l'intérieur des dossiers partagés
**/.env
**/.env.*
**/.credentials*
**/*.pem
**/*.key
**/node_modules/
```

Un `.gitignore` n'a aucun effet sur un fichier déjà suivi. Vérifiez la liste avec `git ls-files` et relisez aussi le contenu des skills. Si un secret a déjà été commité, changez-le.

Les fiches fournies utilisent les skills `lk-post`, `lk-humain` et `cv-audit`. Ils doivent se trouver dans `skills/`.

### Créer la clé de déploiement

```bash
su - agenthub
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "agent-hub"
cat ~/.ssh/id_ed25519.pub
```

Sur GitHub, ouvrez le dépôt puis **Settings > Deploy keys > Add deploy key**. Collez la clé publique et cochez **Allow write access**.

### Cloner

Toujours sous `agenthub`. L'installation de Claude Code a déjà créé `~/.claude`, qu'il faut mettre de côté.

```bash
[ -d ~/.claude ] && mv ~/.claude ~/.claude.avant
git clone git@github.com:<compte>/<depot-claude>.git ~/.claude
cd ~/.claude
git config pull.ff only
mkdir -p ~/.claude/linkedin ~/.claude/cv
git pull
git push --dry-run
exit
```

Au premier accès SSH, comparez l'empreinte affichée avec celle que GitHub publie dans sa documentation avant de répondre `yes`. Ce premier accès doit être fait à la main car le service ne peut pas répondre à cette question.

Résultat attendu : `git pull` et `git push --dry-run` réussissent sans rien demander. Les dossiers `linkedin` et `cv` doivent exister, sinon les agents correspondants ne peuvent pas démarrer.

## 7. Écrire `/etc/agent-hub/env`

Générez d'abord un sujet ntfy long et aléatoire. Toute personne qui connaît le sujet peut lire vos notifications.

```bash
tr -dc 'a-z0-9' </dev/urandom | head -c 32; echo
```

Abonnez-vous à ce sujet dans l'application ntfy du téléphone. Créez ensuite le fichier.

```bash
mkdir -p /etc/agent-hub
install -m 600 -o root -g root /dev/null /etc/agent-hub/env
nano /etc/agent-hub/env
```

Contenu :

```
HOST=<ip-tailscale>
PORT=8787
DB_PATH=/var/lib/agent-hub/hub.db
AGENTS_DIR=/opt/agent-hub/agents
WORK_ROOT=/srv/work
CLAUDE_HOME=/home/agenthub/.claude
CLAUDE_BIN=/home/agenthub/.local/bin/claude
MAX_CONCURRENT=1
QUOTA_RETRY_MINUTES=30
NTFY_URL=https://ntfy.sh/<sujet-ntfy-aleatoire>
CLAUDE_CODE_OAUTH_TOKEN=<jeton-de-setup-token>
```

Vérifiez les droits.

```bash
ls -l /etc/agent-hub/env
```

Résultat attendu : `-rw-------` et `root root`.

Points d'attention :

- **Ne définissez jamais `ANTHROPIC_API_KEY`.** L'usage doit rester sur l'abonnement. Le Runner retire aussi cette variable avant de lancer `claude`.
- `NTFY_URL` ne doit pas contenir de `utilisateur:motdepasse`.
- `MAX_CONCURRENT` vaut 1 ou 2. Une valeur supérieure empêche le démarrage.

## 8. Copier le code et construire

Le code va dans `/opt/agent-hub` et appartient à `root` : le service le lit sans pouvoir le modifier. Choisissez une des deux méthodes.

**Méthode A : dépôt GitHub privé.** Publiez le projet dans un dépôt privé. Sur le LXC, créez une clé pour `root` et ajoutez-la à ce dépôt comme clé de déploiement **en lecture seule**.

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "agent-hub-code"
cat ~/.ssh/id_ed25519.pub
git clone git@github.com:<compte>/<depot-agent-hub>.git /opt/agent-hub
```

**Méthode B : copie par `scp`.** Sur votre ordinateur, depuis le dossier du projet, créez une archive sans `node_modules` puis envoyez-la. Cette méthode suppose un accès SSH par clé au LXC.

```bash
tar -czf ../agent-hub.tar.gz --exclude=node_modules --exclude=dist --exclude=.superpowers .
scp ../agent-hub.tar.gz root@<ip-tailscale>:/tmp/
```

Puis sur le LXC :

```bash
mkdir -p /opt/agent-hub
tar -xzf /tmp/agent-hub.tar.gz -C /opt/agent-hub --no-same-owner
rm /tmp/agent-hub.tar.gz
```

Construisez ensuite le serveur.

```bash
cd /opt/agent-hub
npm ci
npm run build
ls dist/main.js
```

Résultat attendu : `dist/main.js` existe.

## 9. Activer le service

```bash
cp /opt/agent-hub/deploy/agent-hub.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now agent-hub
systemctl status agent-hub
journalctl -u agent-hub -n 50
```

Résultat attendu : le service est `active (running)` et le journal affiche `Agent Hub à l'écoute sur http://<ip-tailscale>:8787`. Sinon la ligne `Démarrage impossible : …` donne la cause.

## Validations à faire au premier essai

Ces points ne peuvent être confirmés que sur la vraie machine. Les points 3 et 4 se font avec des lancements décrits dans la section « Vérifications ».

### 1. Réenregistrer le flux de `claude`

La fixture `tests/fixtures/stream-success.jsonl` a été écrite à la main. Enregistrez un vrai flux.

```bash
mkdir -p /tmp/essai
echo "Projet de démonstration pour l'Agent Hub." > /tmp/essai/README.md
( set -a; . /etc/agent-hub/env; set +a; cd /tmp/essai &&
  su agenthub -c 'echo "Lis le README.md puis dis bonjour." | "$CLAUDE_BIN" -p --output-format stream-json --verbose --allowedTools Read' ) > /tmp/stream-success.jsonl
head -c 600 /tmp/stream-success.jsonl
```

Sur votre ordinateur, depuis le dossier du projet :

```bash
scp root@<ip-tailscale>:/tmp/stream-success.jsonl tests/fixtures/stream-success.jsonl
npm test
```

Le test « session et texte final extraits » doit passer. S'il échoue, le format réel diffère et `src/runner/stream.ts` doit être corrigé. Le test « flux complet : événements dans l'ordre » compare les valeurs exactes de l'ancienne fixture (identifiant de session, texte, durée, ordre des événements) : il échouera et ses valeurs attendues sont à mettre à jour d'après le nouveau fichier. Relisez la capture avant de la commiter car elle peut contenir des informations sur la machine.

### 2. Le message de limite d'abonnement

`src/runner/stream.ts` reconnaît la limite si le résultat en erreur contient `usage limit`, `rate limit`, `limit reached` ou `5-hour limit` (majuscules indifférentes). Le libellé réel n'est pas vérifié. La première fois que la limite est atteinte, lisez le champ `error` du lancement avec `GET /api/runs/<id>`. S'il ne contient aucune de ces expressions, le lancement finit en `error` au lieu de `quota_paused` : ajoutez le libellé réel au motif.

### 3. Le prompt passe par l'entrée standard, y compris avec `--resume`

Lancez un agent en lui demandant de poser une question :

```bash
curl -X POST http://<ip-tailscale>:8787/api/runs \
  -H "Content-Type: application/json" \
  -d '{"agentId":"linkedin-post","input":{"idee":"Avant de rédiger, pose-moi une question sur le public visé.","format":"post"}}'
```

Attendez l'état `waiting_user` puis répondez avec un détail reconnaissable.

```bash
curl -X POST http://<ip-tailscale>:8787/api/runs/<id>/answer \
  -H "Content-Type: application/json" \
  -d '{"text":"Le public visé : les apiculteurs débutants."}'
```

Résultat attendu : le livrable parle bien d'apiculteurs débutants. La réponse est donc arrivée jusqu'à `claude`.

### 4. La reprise après redémarrage

Pendant qu'un lancement est à l'état `running`, par exemple juste après avoir répondu à une question :

```bash
systemctl restart agent-hub
```

Résultat attendu : le lancement repasse par `queued` puis `running` et se termine. Un **premier** tour interrompu recommence depuis le début, car l'identifiant de session n'est enregistré qu'à la fin d'un tour. Testez aussi ce cas. Si le lancement finit en `error` avec un message `claude s'est arrêté avec le code …`, le signal d'arrêt a atteint `claude` avant la fin du serveur : ajoutez `KillMode=mixed` dans la section `[Service]` de l'unité.

### 5. L'écriture dans `~/.claude`

Claude Code peut protéger les dossiers `.claude` contre l'écriture même lorsque `Write` est autorisé. Si les événements d'un lancement montrent un refus d'écriture sous `~/.claude`, les permissions ou l'emplacement des dossiers de travail des agents sont à revoir.

Après une correction du code, recopiez-le sur le LXC puis relancez `npm ci && npm run build && systemctl restart agent-hub` dans `/opt/agent-hub`.

## Vérifications

### Accès depuis le téléphone

Activez Tailscale sur le téléphone puis ouvrez `http://<ip-tailscale>:8787/api/agents` dans le navigateur. Depuis un ordinateur du même réseau Tailscale :

```bash
curl http://<ip-tailscale>:8787/api/agents
```

Résultat attendu : la liste contient `linkedin-post`, `cv-audit` et `fake`.

Le Hub ne demande aucune authentification. Tout appareil de votre réseau Tailscale peut donc lancer des agents.

### Essai réel

Lancez `linkedin-post` avec une vraie idée.

```bash
curl -X POST http://<ip-tailscale>:8787/api/runs \
  -H "Content-Type: application/json" \
  -d '{"agentId":"linkedin-post","input":{"idee":"<votre idée>","format":"post"}}'
```

Relevez le champ `id` de la réponse puis suivez le lancement.

```bash
curl http://<ip-tailscale>:8787/api/runs/<id>
su - agenthub -c 'git -C ~/.claude log --oneline -5'
```

Résultats attendus :

- le téléphone reçoit « LinkedIn post a une question » ou « LinkedIn post : livrable prêt » ;
- la réponse de `GET /api/runs/<id>` contient les événements du tour ;
- le dépôt `~/.claude` contient un commit `agent-hub: linkedin-post <id>`, visible aussi sur GitHub.

Le commit n'existe que si le tour a modifié un fichier. S'il n'y en a pas, demandez dans l'idée d'enregistrer le brouillon dans le dossier de travail puis voyez le point 5 ci-dessus.

### Isolement

Sur le LXC :

```bash
ss -ltnp | grep 8787
hostname -I
```

Résultat attendu : une seule ligne avec `<ip-tailscale>:8787`, sans `0.0.0.0`, `*` ni adresse du réseau local.

Depuis une machine hors Tailscale (ou avec Tailscale désactivé), testez les deux adresses.

```bash
curl --max-time 5 http://<ip-tailscale>:8787/api/agents
curl --max-time 5 http://<ip-locale-du-lxc>:8787/api/agents
```

Résultat attendu : les deux commandes échouent (délai dépassé ou connexion refusée).
