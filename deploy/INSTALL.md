# Installer Agent Hub sur un LXC du homelab

Ce guide part d'un hyperviseur vide et aboutit à un service `agent-hub` accessible uniquement par Tailscale, en HTTPS, avec une application que l'on ajoute à l'écran d'accueil du téléphone. Le Hub n'écoute que sur la boucle locale du LXC (`127.0.0.1`) et c'est `tailscale serve` qui le publie sur votre réseau Tailscale.

Les blocs `bash` s'exécutent en `root` sur le LXC et les blocs `powershell` sur votre ordinateur Windows, sauf mention contraire. Les valeurs entre chevrons (`<ip-tailscale>`, `<machine>.<tailnet>.ts.net`, `<sujet-ntfy-aleatoire>`, etc.) sont à remplacer. Ne les notez jamais dans un dépôt.

## 1. Créer le LXC

Créez un conteneur Debian (12 ou 13) avec 4 vCPU, 8 Go de mémoire et 30 Go de disque.

Sur Proxmox avec un conteneur non privilégié, activez l'option `nesting` (le service utilise `ProtectSystem` et `PrivateTmp`) et donnez accès à `/dev/net/tun` pour Tailscale. Ajoutez ces lignes à `/etc/pve/lxc/<id>.conf` sur l'hôte puis redémarrez le conteneur. La dernière fait démarrer le conteneur avec l'hyperviseur, ce qui n'est **pas** le cas par défaut : c'est la case **Start at boot** de l'onglet **Options** du conteneur. Sans elle le Hub reste éteint après une coupure de courant ou un redémarrage de Proxmox.

```
features: nesting=1
lxc.cgroup2.devices.allow: c 10:200 rwm
lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
onboot: 1
```

Dans le conteneur, installez les paquets de base et réglez le fuseau horaire (les notifications affichent l'heure locale du serveur).

```bash
apt-get update && apt-get upgrade -y
apt-get install -y adduser ca-certificates curl git iproute2 openssh-client openssh-server nano
timedatectl set-timezone Europe/Paris
```

### Autoriser l'accès SSH depuis votre ordinateur

La copie de fichiers plus loin dans ce guide passe par SSH en `root` avec une clé. Sur votre ordinateur, créez une clé si vous n'en avez pas encore puis affichez sa partie publique. Si `ssh-keygen` propose d'écraser une clé existante, répondez `n` et réutilisez-la.

```powershell
ssh-keygen -t ed25519
Get-Content $HOME\.ssh\id_ed25519.pub
```

Ouvrez la console du conteneur dans Proxmox (**Console**) et ajoutez cette clé publique aux clés autorisées de `root`.

```bash
mkdir -p /root/.ssh
chmod 700 /root/.ssh
cat >> /root/.ssh/authorized_keys <<'EOF'
<cle-publique-de-votre-ordinateur>
EOF
chmod 600 /root/.ssh/authorized_keys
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

## 3. Installer Tailscale, relever l'IP et le nom

```bash
curl -fsSL https://tailscale.com/install.sh | sh
tailscale up
tailscale ip -4
```

`tailscale up` affiche un lien : ouvrez-le dans le navigateur de votre ordinateur pour autoriser la machine. L'adresse affichée par `tailscale ip -4` est la valeur `<ip-tailscale>` de la suite. Dans la console d'administration Tailscale, désactivez l'expiration de clé pour cette machine afin qu'elle ne sorte pas du réseau au bout de quelques mois.

### Installer Tailscale sur votre ordinateur

L'adresse `<ip-tailscale>` n'est joignable que depuis un appareil connecté à votre réseau Tailscale. Sur votre ordinateur Windows, téléchargez Tailscale depuis <https://tailscale.com/download/windows>, installez-le et connectez-vous **avec le même compte** que pour le LXC. Si un autre VPN est actif sur l'ordinateur, coupez-le : il peut bloquer Tailscale. Ouvrez ensuite une nouvelle fenêtre PowerShell.

```powershell
tailscale status
```

Résultat attendu : la liste contient votre ordinateur et le LXC.

Vérifiez enfin l'accès SSH depuis votre ordinateur. La commande doit ouvrir une session sans demander le mot de passe de `root` (la phrase secrète de votre clé peut être demandée).

```powershell
ssh root@<ip-tailscale>
```

### Activer MagicDNS et les certificats HTTPS

Le téléphone ouvrira l'interface à une adresse en `https://`, nécessaire à la dictée et à l'installation sur l'écran d'accueil.

**Avant d'activer quoi que ce soit, choisissez le nom de la machine.** Chaque certificat HTTPS est inscrit dans des journaux publics de certificats : le nom complet de la machine, `<machine>.<tailnet>.ts.net`, devient consultable par n'importe qui. L'accès reste réservé à votre réseau Tailscale mais le nom ne doit rien contenir de personnel ou de sensible. Au besoin renommez la machine dans la console Tailscale (page **Machines**, menu de la machine, **Edit machine name**).

Puis, dans la console d'administration Tailscale, page **DNS** :

1. activez **MagicDNS** s'il ne l'est pas ;
2. sous **HTTPS Certificates**, cliquez sur **Enable HTTPS** et confirmez la publication des noms.

Relevez enfin le nom complet de la machine sur le LXC.

```bash
tailscale status --json | grep -m1 '"DNSName"'
tailscale status --json | grep '"TUN"'
```

La première ligne donne `<machine>.<tailnet>.ts.net`, à noter **sans le point final**. La seconde doit indiquer `"TUN": true`. Avec `false`, Tailscale tourne en mode réseau simulé, qui redirige les connexions du réseau Tailscale vers la boucle locale : reprenez les lignes `/dev/net/tun` de l'étape 1.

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

Dans cette étape et la suivante, `su - agenthub` change d'utilisateur. Lancez cette commande **seule** puis vérifiez l'invite : des lignes collées en même temps qu'elle peuvent s'exécuter en `root`.

```bash
su - agenthub
```

Vérifiez que l'invite commence par `agenthub@` avant de continuer.

```bash
curl -fsSL https://claude.ai/install.sh | bash
~/.local/bin/claude --version
```

Lancez ensuite la commande suivante seule, car elle attend vos réponses.

```bash
~/.local/bin/claude setup-token
```

Une fois le jeton mis de côté, revenez à `root`.

```bash
exit
```

`setup-token` affiche une adresse à ouvrir dans le navigateur de votre ordinateur. La page peut vous donner un code à recoller dans le terminal. La commande fournit ensuite un jeton d'abonnement : conservez-le dans un gestionnaire de mots de passe jusqu'à l'étape 7.

Ce jeton expire. Pour le renouveler, relancez `setup-token` sous `agenthub`, remplacez la valeur de `CLAUDE_CODE_OAUTH_TOKEN` dans `/etc/agent-hub/env` puis lancez `systemctl restart agent-hub`.

Le service ne connaît pas le `PATH` de `agenthub`. Le chemin absolu `/home/agenthub/.local/bin/claude` sera donc donné dans `CLAUDE_BIN`.

## 6. Créer et cloner le dépôt privé `~/.claude`

Ce dépôt contient les skills et les dossiers de travail des agents. Le Hub récupère les nouveautés du dépôt distant avant chaque tour (`git fetch` puis rebase) et fait un `git add -A`, un commit et un `git push` après.

### Préparer le dépôt sur votre ordinateur

Le dépôt doit être **privé** et ne contenir aucun identifiant ni secret. Commencez par regarder si le dossier est déjà un dépôt git.

```powershell
cd $HOME\.claude
git rev-parse --show-toplevel
```

Une erreur `not a git repository` (ou le chemin d'un dossier parent) signifie que non. Si la commande affiche le dossier `.claude` lui-même, il est déjà un dépôt : consultez `git log --stat` et `git remote -v`. Si l'historique contient un secret ou un fichier personnel, arrêtez-vous et ne poussez pas cet historique.

Écrivez **d'abord** le `.gitignore`. S'il en existe déjà un, relisez-le puis remplacez son contenu.

```powershell
notepad .gitignore
```

Contenu (tout est ignoré sauf ce qui est explicitement partagé) :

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

Le dépôt ne doit jamais synchroniser `settings.json` ni `settings.local.json` (le `.gitignore` ci-dessus les exclut). Le Hub impose `--permission-mode default` et son propre hook de permission, mais des règles ou des hooks ajoutés dans un `settings.json` synchronisé s'appliqueraient à tous les agents.

Initialisez ensuite le dépôt. Cette commande ne détruit rien sur un dépôt existant.

```powershell
git init -b main
```

Seulement si le dossier était déjà un dépôt, renommez la branche et videz l'index pour que le `.gitignore` s'applique aussi aux fichiers déjà suivis. Les fichiers restent sur le disque.

```powershell
git branch -m main
git rm -r -q --cached .
```

Indexez les fichiers puis affichez la liste.

```powershell
git add -A
git ls-files
git ls-files skills/lk-post skills/lk-humain skills/lk-plan skills/lk-voix skills/lk-idees skills/lk-veille skills/lk-audit skills/cv-audit
```

**Lisez toute la liste avant de continuer.** Si un identifiant, un jeton, un secret ou un fichier personnel que vous ne voulez pas envoyer y apparaît, arrêtez-vous : ni commit ni push. Retirez-le avec `git rm --cached <fichier>`, ajoutez-le au `.gitignore` puis relisez la liste. Relisez aussi le contenu des skills. Les dossiers `linkedin/` et `cv/` partent sur GitHub avec tout ce qu'ils contiennent.

Les fiches fournies utilisent les skills `lk-post`, `lk-humain`, `lk-plan` et `cv-audit`. Les instructions de `lk-post` et `lk-plan` renvoient aussi à `lk-voix`, `lk-idees`, `lk-veille` et `lk-audit`. La dernière commande doit lister les fichiers de ces huit skills (au moins un `SKILL.md` pour chacun, ainsi que `humaniser.mjs`, `detecter.mjs`, `format.mjs`, `lib.mjs` et `lexique.json` pour `lk-humain` et `creneau.mjs` pour `lk-plan`). Un skill absent de `skills/` doit y être copié. Un skill qui est un lien ou qui possède son propre dossier `.git` arrive vide sur le LXC : la liste ne montre alors aucun de ses fichiers ou une seule ligne `skills/<nom>`. Dans ce cas remplacez le lien par une vraie copie (ou déplacez le dossier `.git` du skill ailleurs), lancez `git rm -r --cached skills/<nom>` si une ligne apparaissait puis `git add -A` et vérifiez à nouveau.

Une fois la liste validée, créez sur GitHub un dépôt **privé** et vide (sans README) puis poussez.

```powershell
git commit -m "depot claude initial"
git remote add origin <url-du-depot-prive>
git push -u origin main
```

Si `origin` existe déjà, utilisez `git remote set-url origin <url-du-depot-prive>`. Si un secret a été poussé malgré tout, changez-le.

### Créer la clé de déploiement

```bash
su - agenthub
```

Vérifiez que l'invite commence par `agenthub@` avant de continuer.

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "agent-hub"
cat ~/.ssh/id_ed25519.pub
```

Sur GitHub, ouvrez le dépôt puis **Settings > Deploy keys > Add deploy key**. Collez la clé publique et cochez **Allow write access**.

### Cloner

Toujours sous `agenthub` : vérifiez que l'invite commence encore par `agenthub@` (sinon relancez `su - agenthub` seul). L'installation de Claude Code a déjà créé `~/.claude`, qu'il faut mettre de côté.

```bash
[ -d ~/.claude ] && mv ~/.claude ~/.claude.avant
```

Clonez avec la commande suivante seule, car ce premier accès pose une question.

```bash
git clone git@github.com:<compte>/<depot-claude>.git ~/.claude
```

Comparez l'empreinte affichée avec celle que GitHub publie dans sa documentation avant de répondre `yes`. Ce premier accès doit être fait à la main car le service ne peut pas répondre à cette question. Une fois le clonage terminé :

```bash
cd ~/.claude
git config pull.ff only
mkdir -p ~/.claude/linkedin ~/.claude/cv
git pull
git push --dry-run
```

Revenez à `root`.

```bash
exit
```

Résultat attendu : `git pull` et `git push --dry-run` réussissent sans rien demander. Les dossiers `linkedin` et `cv` doivent exister, sinon les agents correspondants ne peuvent pas démarrer.

Une fois le clone vérifié, supprimez l'ancienne configuration mise de côté. Le service n'en a pas besoin.

```bash
rm -rf /home/agenthub/.claude.avant
```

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
HOST=127.0.0.1
PORT=8787
PUBLIC_URL=https://<machine>.<tailnet>.ts.net
WEB_DIR=/opt/agent-hub/dist/web
DB_PATH=/var/lib/agent-hub/hub.db
AGENTS_DIR=/opt/agent-hub/agents
WORK_ROOT=/srv/work
CLAUDE_HOME=/home/agenthub/.claude
CLAUDE_BIN=/home/agenthub/.local/bin/claude
FILES_DIR=/var/lib/agent-hub/files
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

Rôle de chaque variable :

| Variable | Rôle |
|---|---|
| `HOST` | Adresse d'écoute, obligatoire. Laissez `127.0.0.1` : seul `tailscale serve` doit donner accès au Hub. |
| `PORT` | Port local (8787 par défaut). Si vous le changez, changez-le aussi dans la commande `tailscale serve` et dans les vérifications. |
| `PUBLIC_URL` | Adresse ouverte par le téléphone, sans chemin. Le Hub refuse tout autre nom que celui-ci et la boucle locale (`403`, `Hôte non autorisé`). Elle sert aussi aux liens des notifications. |
| `WEB_DIR` | Interface construite à l'étape 8. Si le dossier manque, seule l'API répond et le journal le signale. |
| `DB_PATH` | Base de données des lancements. |
| `AGENTS_DIR` | Fiches des agents. |
| `WORK_ROOT` | Dossiers de travail des futurs agents de déploiement. |
| `CLAUDE_HOME` | Dépôt `~/.claude` synchronisé par git. |
| `CLAUDE_BIN` | Chemin absolu de `claude`. |
| `FILES_DIR` | Pièces jointes envoyées aux agents. |
| `MAX_CONCURRENT` | Lancements simultanés : 1 ou 2, une autre valeur empêche le démarrage. |
| `QUOTA_RETRY_MINUTES` | Attente avant de réessayer après une limite d'abonnement (1 à 1440). |
| `NTFY_URL` | Sujet des notifications. Facultatif : sans lui, aucune notification. Pas de `utilisateur:motdepasse` dedans. |
| `CLAUDE_CODE_OAUTH_TOKEN` | Jeton d'abonnement de l'étape 5. |

Points d'attention :

- **Ne définissez jamais `ANTHROPIC_API_KEY`.** L'usage doit rester sur l'abonnement. Le Runner retire aussi cette variable avant de lancer `claude`.
- **Gardez les chemins ci-dessus.** Les interdictions de lecture imposées aux agents visent exactement `/etc/agent-hub`, `/var/lib/agent-hub/hub.db*` et `/srv/work`. Déplacer la base, ce fichier ou `WORK_ROOT` les rendrait lisibles par les agents. L'unité systemd n'autorise par ailleurs l'écriture que dans `/var/lib/agent-hub`, `/srv/work` et `/home/agenthub` (`ReadWritePaths`).
- `FILES_DIR` reçoit les pièces jointes (PDF, texte ou image, 10 Mo au plus). Le Hub crée le dossier au premier envoi et ne l'efface jamais : videz-le à la main s'il grossit. Gardez-le hors de `~/.claude`, sinon les pièces jointes partiraient sur GitHub. S'il sort de `/var/lib/agent-hub`, ajoutez-le à `ReadWritePaths`.

## 8. Copier le code et construire

Le code va dans `/opt/agent-hub` et appartient à `root` : le service le lit sans pouvoir le modifier. L'interface est construite sur le LXC, en même temps que le serveur. Choisissez une des deux méthodes.

### Méthode A : dépôt GitHub privé

Sur GitHub, créez un dépôt **privé** et vide. Publiez-y le projet depuis votre ordinateur.

```powershell
cd <dossier-du-projet>
git remote add origin <url-du-depot-agent-hub>
git push -u origin main
```

Sur le LXC, créez une clé pour `root`.

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "agent-hub-code"
cat ~/.ssh/id_ed25519.pub
```

Ajoutez cette clé publique au dépôt du projet comme clé de déploiement **en lecture seule** (sans cocher **Allow write access**). Clonez ensuite en comparant l'empreinte comme à l'étape 6.

```bash
git clone git@github.com:<compte>/<depot-agent-hub>.git /opt/agent-hub
```

### Méthode B : copie par `scp`

Sur votre ordinateur, créez une archive sans `node_modules` puis envoyez-la avec l'accès SSH préparé à l'étape 1.

```powershell
cd <dossier-du-projet>
tar -czf ../agent-hub.tar.gz --exclude=node_modules --exclude=dist --exclude=.superpowers --exclude=.git --exclude=test-results --exclude=playwright-report .
scp ../agent-hub.tar.gz root@<ip-tailscale>:/tmp/
```

Puis sur le LXC, extrayez l'archive dans un dossier vide. Le code d'une installation précédente est supprimé d'abord, sinon des fichiers retirés du projet resteraient en place (la base de données et la configuration sont ailleurs).

```bash
rm -rf /opt/agent-hub
mkdir -p /opt/agent-hub
tar -xzf /tmp/agent-hub.tar.gz -C /opt/agent-hub --no-same-owner
chown -R root:root /opt/agent-hub
chmod -R u=rwX,go=rX /opt/agent-hub
rm /tmp/agent-hub.tar.gz
```

Les deux dernières commandes sont nécessaires : une archive créée sous Windows déclare ses fichiers modifiables par tous et `agenthub` pourrait alors modifier le code.

### Construire

```bash
cd /opt/agent-hub
npm ci --include=dev --ignore-scripts
npm run build
ls dist/main.js dist/web/index.html dist/web/manifest.webmanifest
```

Résultat attendu : les trois fichiers sont listés. La construction et la vérification de l'étape suivante ont besoin des dépendances de développement : n'utilisez ni `--omit=dev` ni `npm prune`.

## 9. Vérifier les permissions des agents

Claude Code protège les dossiers `.claude` : en mode `-p` il y refuse les écritures même lorsque `Write` est autorisé. Les fiches `linkedin-post` et `cv-audit` déclarent donc un dossier d'écriture (`ecriture`) et la première liste aussi les scripts de skill permis (`scripts`). Le hook `scripts/permission-hook.mjs` accorde uniquement l'écriture dans ce dossier et une commande `node <script>` par appel pour ces scripts, avec des fichiers situés dans ce dossier. Les fichiers écrits doivent avoir l'extension `.md`, `.txt`, `.json`, `.csv`, `.docx`, `.pdf` ou `.html`. Les fichiers et dossiers cachés, `CLAUDE.md`, `CLAUDE.local.md`, `package.json` et `node_modules` restent interdits. Les autres scripts cités par les skills (`analyse.mjs` de `lk-audit`, `veille.mjs` de `lk-veille`) restent refusés.

Le même hook verrouille aussi les outils pour toutes les fiches. Un agent ne peut charger que les skills de sa fiche (champ `skills`), et un skill qui déclare `allowed-tools` n'ouvre ni Bash ni l'écriture au-delà de ces règles. Une fiche sans `ecriture` n'a ni écriture ni Bash. Les sous-agents et les serveurs MCP sont désactivés.

Faites cette vérification **avant d'activer le service**, sous `agenthub` et avec l'environnement du service. Elle lance le vrai `claude` avec le modèle `haiku` pour six tours courts sur l'abonnement.

```bash
( set -a; . /etc/agent-hub/env; set +a; cd /opt/agent-hub && su agenthub -c 'npm run verifier-permissions' )
```

Résultat attendu : six lignes `OK` (écriture dans le dossier autorisé, écriture refusée ailleurs sous `.claude`, script autorisé exécuté, script non listé refusé, commande refusée malgré un skill qui déclare `allowed-tools: Bash`, lecture d'une pièce jointe hors du dossier de travail) puis `Toutes les vérifications sont OK.`

- `ÉCHEC : authentification de claude refusée` signifie que rien n'a été vérifié : le jeton `CLAUDE_CODE_OAUTH_TOKEN` est absent ou expiré (voir l'étape 5).
- Une ligne `non concluant` signifie que le modèle n'a pas tenté l'action demandée : relancez la commande.
- Tout autre `ÉCHEC` doit être compris avant de lancer les agents. Le dossier de test est conservé et son chemin est affiché.

Relancez cette vérification après chaque mise à jour de Claude Code.

## 10. Activer le service

```bash
cp /opt/agent-hub/deploy/agent-hub.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now agent-hub
systemctl status agent-hub --no-pager
journalctl -u agent-hub -n 50 --no-pager
curl --retry 5 --retry-connrefused http://127.0.0.1:8787/api/agents
```

Résultat attendu : le service est `active (running)`, le journal affiche `Agent Hub à l'écoute sur http://127.0.0.1:8787` et la dernière commande renvoie la liste des agents, qui contient `linkedin-post` et `cv-audit`. Sinon la ligne `Démarrage impossible : …` du journal donne la cause.

## 11. Publier en HTTPS avec `tailscale serve`

```bash
tailscale serve --bg 8787
tailscale serve status
```

Résultat attendu :

```
https://<machine>.<tailnet>.ts.net (tailnet only)
|-- / proxy http://127.0.0.1:8787
```

La mention `(tailnet only)` est essentielle. **N'utilisez jamais `tailscale funnel`** : il rendrait le Hub accessible à tout Internet, sans aucune authentification. Si l'état affiche `Funnel on`, coupez tout avec `tailscale serve reset` puis relancez `tailscale serve --bg 8787`.

L'option `--bg` conserve la publication après un redémarrage. Si la commande affiche un lien pour activer HTTPS, ouvrez-le : l'activation de l'étape 3 n'a pas été faite. Pour arrêter la publication : `tailscale serve --https=443 off`.

L'adresse doit correspondre à `PUBLIC_URL`. Depuis votre ordinateur connecté à Tailscale (sous Windows écrivez bien `curl.exe`, car `curl` désigne une autre commande dans PowerShell 5.1) :

```powershell
curl.exe https://<machine>.<tailnet>.ts.net/api/agents
```

Le premier appel peut prendre quelques secondes, le temps d'obtenir le certificat. Résultat attendu : la liste des agents. Une réponse `Hôte non autorisé` signifie que `PUBLIC_URL` diffère de l'adresse utilisée : corrigez `/etc/agent-hub/env` puis lancez `systemctl restart agent-hub`.

Le Hub ne demande aucune authentification. Tout appareil de votre réseau Tailscale peut donc lancer des agents.

## 12. Ajouter l'application au téléphone

Installez Tailscale sur le téléphone, connectez-le au même compte et activez-le en laissant actif l'usage du DNS de Tailscale (MagicDNS). Un seul VPN peut être actif à la fois sur le téléphone. Ce doit être Tailscale. Ouvrez ensuite `https://<machine>.<tailnet>.ts.net`.

- **iPhone (Safari)** : bouton de partage, puis **Sur l'écran d'accueil**.
- **Android (Chrome)** : menu à trois points, puis **Ajouter à l'écran d'accueil** ou **Installer l'application**.

L'icône ouvre l'interface en plein écran. Elle ne fonctionne pas hors ligne : Tailscale doit être actif. Toucher une notification ntfy ouvre le lancement dans le navigateur.

Sur iPhone, si un téléchargement reste bloqué dans l'application installée, ouvrez le Hub dans Safari.

**Dictée** : le bouton **Dicter** utilise la reconnaissance vocale du navigateur. Il n'apparaît qu'en HTTPS et seulement si le navigateur la propose. **L'audio peut alors être envoyé à l'éditeur du navigateur** (Google pour Chrome, Apple pour Safari) : ne dictez rien de confidentiel. Si la dictée échoue depuis l'icône (ce peut être le cas sur iPhone), ouvrez la même adresse dans le navigateur ou utilisez le micro du clavier.

## Vérifications

### Essai réel

Lancez `linkedin-post` avec une vraie idée depuis le téléphone. La même demande peut être faite depuis le LXC.

```bash
curl -X POST http://127.0.0.1:8787/api/runs \
  -H "Content-Type: application/json" \
  --data-binary @- <<'EOF'
{"agentId":"linkedin-post","input":{"idee":"<votre idée>","format":"post"}}
EOF
```

Les apostrophes sont acceptées dans l'idée. Les guillemets droits (`"`) restent interdits à l'intérieur du texte, tout comme les barres obliques inverses et les retours à la ligne.

Relevez le champ `id` de la réponse puis suivez le lancement.

```bash
curl http://127.0.0.1:8787/api/runs/<id>
su - agenthub -c 'git -C ~/.claude log --oneline -5'
```

Résultats attendus :

- le téléphone reçoit « LinkedIn post a une question » ou « LinkedIn post : livrable prêt » ;
- la réponse de `GET /api/runs/<id>` contient les événements du tour ;
- le dépôt `~/.claude` contient un commit `agent-hub: linkedin-post <id>`, visible aussi sur GitHub.

Le commit n'existe que si le tour a modifié un fichier. S'il n'y en a pas, demandez dans l'idée d'enregistrer le brouillon dans le dossier de travail. Si l'écriture est refusée, relancez la vérification de l'étape 9.

### Isolement

Sur le LXC :

```bash
ss -ltnp 'sport = :8787'
ss -ltnp 'sport = :443'
hostname -I
```

Résultats attendus :

- pour le port 8787, une seule ligne avec `127.0.0.1:8787`, sans `0.0.0.0`, `*`, adresse Tailscale ni adresse du réseau local ;
- pour le port 443, aucune ligne ou seulement des lignes `tailscaled` sur les adresses Tailscale (`100.…` et `[fd7a:…]`).

Le serveur SSH installé à l'étape 1 reste, lui, à l'écoute sur le port 22.

Depuis votre ordinateur **connecté à Tailscale**, le port du Hub ne doit pas répondre directement. Sous Linux ou macOS la commande s'appelle `curl`.

```powershell
curl.exe --max-time 5 http://<ip-tailscale>:8787/api/agents
```

Puis depuis une machine du réseau local avec **Tailscale désactivé**. Vérifiez d’abord que cette machine atteint bien le LXC, sinon les échecs qui suivent ne prouveraient rien.

```powershell
Test-NetConnection <ip-locale-du-lxc> -Port 22
```

Résultat attendu : `TcpTestSucceeded : True`. Testez ensuite le Hub.

```powershell
curl.exe --max-time 5 https://<machine>.<tailnet>.ts.net/api/agents
curl.exe --max-time 5 http://<ip-locale-du-lxc>:8787/api/agents
curl.exe --max-time 5 https://<ip-locale-du-lxc>/api/agents
```

Résultat attendu : cet appel et celui fait avec Tailscale échouent tous les quatre avec un nom introuvable (`curl: (6)`), une connexion refusée (`curl: (7)`) ou un délai dépassé (`curl: (28)`). Une liste d'agents ou une erreur de certificat signifie que quelque chose répond. Une erreur portant sur un paramètre signifie que le test n'a pas eu lieu.

Vérifiez enfin que tout revient après un redémarrage du conteneur.

```bash
reboot
```

Reconnectez-vous puis :

```bash
systemctl is-active agent-hub
tailscale serve status
```

Résultat attendu : `active` et la même publication qu'à l'étape 11.

Ce test redémarre seulement le conteneur : il ne prouve **pas** que le conteneur démarre avec l'hyperviseur. Contrôlez-le sur l'hôte Proxmox.

```bash
grep onboot /etc/pve/lxc/<id>.conf
```

Résultat attendu : `onboot: 1` (voir l’étape 1).

## Validations à faire au premier essai

Ces points ne peuvent être confirmés que sur la vraie machine.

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

```powershell
scp root@<ip-tailscale>:/tmp/stream-success.jsonl tests/fixtures/stream-success.jsonl
npm test
```

Le test « session et texte final extraits » doit passer. S'il échoue, le format réel diffère et `src/runner/stream.ts` doit être corrigé. Le test « flux complet : événements dans l'ordre » compare les valeurs exactes de l'ancienne fixture (identifiant de session, texte, durée, ordre des événements) : il échouera et ses valeurs attendues sont à mettre à jour d'après le nouveau fichier. Relisez la capture avant de la commiter car elle peut contenir des informations sur la machine.

### 2. Le message de limite d'abonnement

`src/runner/stream.ts` reconnaît la limite si le résultat en erreur contient `usage limit`, `rate limit`, `limit reached` ou `5-hour limit` (majuscules indifférentes). Le libellé réel n'est pas vérifié. La première fois que la limite est atteinte, lisez le champ `error` du lancement avec `GET /api/runs/<id>`. S'il ne contient aucune de ces expressions, le lancement finit en `error` au lieu de `quota_paused` : ajoutez le libellé réel au motif.

### 3. Le prompt passe par l'entrée standard, y compris avec `--resume`

Lancez un agent en lui demandant de poser une question. Les commandes de cette section s'exécutent sur le LXC.

```bash
curl -X POST http://127.0.0.1:8787/api/runs \
  -H "Content-Type: application/json" \
  --data-binary @- <<'EOF'
{"agentId":"linkedin-post","input":{"idee":"Avant de rédiger, pose-moi une question sur le public visé.","format":"post"}}
EOF
```

Relevez le champ `id` de la réponse. Relancez la commande suivante jusqu'à ce que `state` vaille `waiting_user`.

```bash
curl http://127.0.0.1:8787/api/runs/<id>
```

Répondez alors avec un détail reconnaissable.

```bash
curl -X POST http://127.0.0.1:8787/api/runs/<id>/answer \
  -H "Content-Type: application/json" \
  --data-binary @- <<'EOF'
{"text":"Le public visé : les apiculteurs débutants."}
EOF
```

Résultat attendu : une fois `state` à `delivered`, le livrable parle bien d'apiculteurs débutants. La réponse est donc arrivée jusqu'à `claude`.

### 4. La reprise après redémarrage

Pendant qu'un lancement est à l'état `running`, par exemple juste après avoir répondu à une question :

```bash
systemctl restart agent-hub
curl --retry 5 --retry-connrefused http://127.0.0.1:8787/api/runs/<id>
```

Résultat attendu : le lancement repasse par `queued` puis `running` et se termine. Un **premier** tour interrompu reprend aussi, car l'identifiant de session est enregistré dès le début du tour. Testez également ce cas.

L'unité contient `KillMode=mixed` : à l'arrêt seul le serveur reçoit le signal, puis systemd arrête `claude` une fois le serveur sorti. Le lancement ne doit donc pas finir en `error`. S'il le fait, relevez son champ `error` et le journal (`journalctl -u agent-hub`).

Un arrêt pendant une opération git peut laisser un verrou. Si la synchronisation échoue après un redémarrage (`Synchro de ~/.claude impossible`), vérifiez d'abord qu'aucun processus git ne tourne.

```bash
pgrep -u agenthub -a git
```

Si cette commande n'affiche rien, supprimez le verrou resté en place.

```bash
rm /home/agenthub/.claude/.git/index.lock
```

## Appliquer une correction

Arrêtez d’abord le service : il ne doit pas tourner pendant que son code change. Un lancement en cours reprendra au redémarrage.

```bash
systemctl stop agent-hub
```

Mettez ensuite à jour `/opt/agent-hub`. Avec la méthode A, poussez la correction puis lancez `git pull` dans ce dossier. Avec la méthode B, refaites l’archive et son extraction (avec le `chown` et le `chmod`). Reconstruisez enfin.

```bash
cd /opt/agent-hub &&
  npm ci --include=dev --ignore-scripts &&
  npm run build &&
  cp deploy/agent-hub.service /etc/systemd/system/ &&
  systemctl daemon-reload &&
  systemctl start agent-hub
systemctl is-active agent-hub
```

Résultat attendu : `active`. Le service ne redémarre que si toute la chaîne a réussi : en cas d’erreur il reste arrêté. Corrigez la cause puis relancez le bloc.

### Installation faite avec une version sans HTTPS

Si `HOST` contient encore l’adresse Tailscale, modifiez `/etc/agent-hub/env` : mettez `HOST=127.0.0.1` puis ajoutez `PUBLIC_URL` et `WEB_DIR` (étape 7).

```bash
nano /etc/agent-hub/env
```

Relancez aussitôt le service, sinon il garde l’ancienne configuration.

```bash
systemctl restart agent-hub
curl --retry 5 --retry-connrefused http://127.0.0.1:8787/api/agents
```

Faites ensuite l’activation HTTPS de l’étape 3 puis l’étape 11.
