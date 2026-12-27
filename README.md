# Agent Hub : tes agents Claude depuis le téléphone

![Aperçu du projet agent-hub](docs/banner.png)

Une commande sur l'hôte Proxmox crée un conteneur Debian non privilégié qui exécute tes agents Claude. Tu les lances et les suis depuis une application sur ton téléphone, accessible par NetBird seulement.

## Installation

Sur l'hôte **Proxmox VE** (root), si ce dépôt est public :

```bash
bash -c "$(wget -qLO - https://raw.githubusercontent.com/nathan-drancourt/agent-hub/main/ct/agent-hub.sh)"
```

Sans GitHub, copie le projet sur l'hôte puis lance le script depuis la copie. Sur ton ordinateur (PowerShell, dans le dossier du projet) :

```powershell
tar -czf ../agent-hub.tar.gz --exclude=node_modules --exclude=dist --exclude=.git --exclude=.superpowers --exclude=test-results .
scp ../agent-hub.tar.gz root@<ip-proxmox>:/tmp/
```

Puis sur l'hôte Proxmox :

```bash
mkdir -p /root/agent-hub && tar -xzf /tmp/agent-hub.tar.gz -C /root/agent-hub && bash /root/agent-hub/ct/agent-hub.sh
```

Le menu propose les réglages **par défaut** (Debian 12, 4 vCPU, 8 Gio, 30 Go, DHCP) ou **avancés**.

## Mise en service

```bash
pct enter <ctid>
agent-hub-setup
```

La commande demande ce qu'elle ne peut pas deviner : l'adresse de ton serveur NetBird avec une clé d'installation, le jeton de ton abonnement Claude et l'adresse de ton dépôt privé `~/.claude`. Elle vérifie les permissions des agents avant d'activer le service puis publie l'application en HTTPS sur ton réseau NetBird. Tu peux la relancer à tout moment.

Sans nom de domaine, le Hub utilise un certificat privé limité à son seul nom : installe-le une fois sur le téléphone (la commande affiche l'adresse et la marche à suivre).

Avant de la lancer, prépare le dépôt privé `~/.claude` (étape 6 du [guide détaillé](deploy/INSTALL.md)).

## Accès depuis un PC du réseau local

Sans NetBird sur ce PC, lance dans le conteneur `agent-hub-setup lan <adresse-du-PC>` : la commande affiche ce qu'il reste à faire sous Windows. Le Hub n'a pas de mot de passe, donc seule cette adresse est ajoutée. `agent-hub-setup lan non` referme l'accès.

## Mise à jour

Un conteneur installé avec une version précédente récupère les nouveautés avec `agent-hub-update` puis `agent-hub-setup`.

```bash
agent-hub-update                       # dépôt public
agent-hub-update /tmp/agent-hub.tar.gz # archive copiée dans le conteneur
```

## Créer un agent

Sur l'accueil, « Nouvel agent » : un nom, les skills à utiliser, ce que l'agent te demande et ce qu'il te rend. Il est disponible aussitôt. La liste des skills vient de `~/.claude/skills` du Hub, rafraîchie à l'ouverture de l'écran.

Le Hub n'ayant pas de mot de passe, un agent créé ainsi a des droits fixes : lire, utiliser ses skills et écrire dans son propre dossier. Il ne lance pas de script et ne va pas sur internet. Les fiches sont rangées dans `/var/lib/agent-hub/perso` et survivent aux mises à jour.

## Retrouver ses discussions du PC

Sur le PC, une fois le Hub à jour :

```powershell
powershell -ExecutionPolicy Bypass -File tools\pc\envoyer-discussions.ps1
```

Le script liste les discussions de l'application Claude, envoie celles que tu choisis (avec les fichiers de leur dossier) par le réseau local et retire les clés qu'il reconnaît. Elles apparaissent sous « Discussions » et se poursuivent comme une messagerie.

- La copie va dans un seul sens : ce que tu écris sur le Hub ne revient pas sur le PC.
- Pendant une réponse, Claude lit les fichiers et n'écrit que des documents (.md, .txt, .json, .csv, .docx, .pdf, .html). Il ne lance pas de commande et ne va pas sur internet.
- Les fichiers cachés et les dépendances ne sont pas envoyés.
- Le Hub n'a pas de mot de passe : qui atteint le Hub peut lire ces discussions.

## Autre script : HestiaCP

Indépendant d'Agent Hub : crée un conteneur Debian non privilégié et y installe le panneau d'hébergement [HestiaCP](https://hestiacp.com) avec son installateur officiel. Sur l'hôte Proxmox VE, depuis la copie du projet :

```bash
bash ct/hestiacp.sh
```

Le menu demande le nom complet du panneau (deux points au minimum, ex. `panel.mondomaine.fr`), l'e-mail et le compte administrateur. Les réglages par défaut sont Debian 12, 2 vCPU, 4 Gio, 40 Go et DHCP, sans antivirus ni antispam. Les réglages avancés permettent une IP fixe (conseillée pour un hébergement). Les mots de passe sont affichés à la fin et le panneau répond sur le port 8083.

## Contenu

| Chemin | Rôle |
|---|---|
| `ct/agent-hub.sh` | point d'entrée sur l'hôte Proxmox |
| `misc/` | menus, création du LXC et fonctions communes |
| `install/agent-hub-install.sh` | installation dans le conteneur |
| `tools/bin/` | `agent-hub-setup` et `agent-hub-update` |
| `deploy/` | unité systemd et guide pas à pas sans script |
