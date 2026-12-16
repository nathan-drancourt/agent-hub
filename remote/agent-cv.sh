#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Agent CV : Claude Code en Remote Control, piloté depuis l'application Claude.
#  À LANCER EN ROOT DANS LE CONTENEUR (« pct enter 103 ») :
#    bash <(curl -fsSL https://raw.githubusercontent.com/nathan-drancourt/agent-hub/main/remote/agent-cv.sh)
#  Relance possible : ce qui est déjà fait est conservé.
#
#  L'agent tourne sous un utilisateur à part, « agents » : sa connexion au compte
#  Claude ne doit pas être lisible par les agents du site Agent Hub.
# ---------------------------------------------------------------------------
set -Eeuo pipefail

RACINE=/srv/agents
DOSSIER="$RACINE/cv"
PARTAGE="$RACINE/partage"
PORT=8788
MAISON=/home/agents
CLAUDE="$MAISON/.local/bin/claude"
SOURCE_SKILLS="${SOURCE_SKILLS:-/home/agenthub/.claude/skills}"
# 1 : contrôle automatique sur GitHub, sans Claude ni compte.
SANS_COMPTE="${SANS_COMPTE:-}"

etape() { printf '\n== %s\n' "$*"; }
stop() { printf '\nArrêt : %s\n' "$*" >&2; exit 1; }
agent() { su - agents -c "$1"; }

[[ "$(id -u)" -eq 0 ]] || stop "lance ce script en root."
[[ -f "$SOURCE_SKILLS/cv-audit/SKILL.md" ]] || stop "skill cv-audit introuvable dans $SOURCE_SKILLS. Es-tu bien dans le conteneur 103 ?"

etape "1/5 Outils"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  adduser ca-certificates curl iproute2 tmux python3 chromium fonts-dejavu fonts-liberation fonts-noto-color-emoji >/dev/null

etape "2/5 Utilisateur et dossier de l'agent"
id agents >/dev/null 2>&1 || adduser --disabled-password --gecos "" agents
chmod 750 "$MAISON"
install -d -o agents -g agents -m 750 "$RACINE" "$DOSSIER" "$DOSSIER/fichiers" "$DOSSIER/sortie" "$DOSSIER/.claude" "$PARTAGE"
install -d -o agents -g agents -m 700 "$MAISON/.claude" "$MAISON/.claude/skills"
rm -rf "$MAISON/.claude/skills/cv-audit"
cp -R "$SOURCE_SKILLS/cv-audit" "$MAISON/.claude/skills/cv-audit"
rm -rf "$MAISON/.claude/skills/cv-audit/.git"
chown -R agents:agents "$MAISON/.claude/skills"

cat >/usr/local/bin/cv-pdf <<'CMD'
#!/usr/bin/env bash
# cv-pdf page.html : écrit sortie/page.pdf dans le dossier de l'agent CV.
set -euo pipefail
[[ $# -eq 1 && -f "$1" && "$1" == *.html ]] || { echo "Usage : cv-pdf fichier.html" >&2; exit 2; }
source_html="$(realpath "$1")"
cible="/srv/agents/cv/sortie/$(basename "${1%.html}").pdf"
rm -f "$cible"
# shellcheck disable=SC2086
chromium --headless=new --disable-gpu --no-pdf-header-footer ${OPTIONS_CHROMIUM:-} \
  --print-to-pdf="$cible" "file://$source_html" >/dev/null 2>&1 || true
[[ -s "$cible" ]] || { echo "Le PDF n'a pas été produit." >&2; exit 1; }
echo "$cible"
CMD
chmod 755 /usr/local/bin/cv-pdf

# Remote Control ne sait pas encore renvoyer un fichier au téléphone : les PDF
# sont servis sur le réseau local et NetBird, derrière une adresse secrète.
[[ -s "$RACINE/.secret" ]] || head -c 512 /dev/urandom | tr -dc 'a-z0-9' | cut -c1-24 >"$RACINE/.secret"
chown agents:agents "$RACINE/.secret"
chmod 600 "$RACINE/.secret"
secret="$(cat "$RACINE/.secret")"
: >"$PARTAGE/index.html"
ln -sfn "$DOSSIER/sortie" "$PARTAGE/$secret"
liens=""
for ip in $(hostname -I); do
  [[ "$ip" == *.* ]] && liens+="- http://$ip:$PORT/$secret/<nom-du-fichier>.pdf"$'\n'
done

cat >"$DOSSIER/CLAUDE.md" <<TXT
# Agent CV

Tu gères le CV de la personne qui t'écrit. Elle te parle depuis son téléphone : réponds en français, court et sans jargon.

- Utilise le skill \`cv-audit\` pour noter, corriger, réécrire ou adapter un CV. N'invente aucune expérience ni aucun chiffre.
- Les fichiers de référence vont dans \`fichiers/\`. Quand elle joint un CV, une photo ou une offre, range-le là pour les prochaines discussions.
- Ne remplace jamais une version existante du CV : crée un nouveau fichier daté.
- Pour livrer un CV : écris-le en HTML imprimable en A4 dans \`fichiers/\`, puis lance \`cv-pdf fichiers/<nom>.html\`. Le PDF arrive dans \`sortie/\`.
- L'application ne peut pas recevoir de fichier de ta part. Après chaque PDF, donne ces liens en remplaçant le nom (le premier marche à la maison, l'autre avec NetBird) :
$liens
TXT
cat >"$DOSSIER/.claude/settings.json" <<'JSON'
{
  "permissions": {
    "allow": ["Skill", "Bash(cv-pdf:*)"]
  }
}
JSON
chown -R agents:agents "$DOSSIER"

etape "3/5 Partage des PDF"
cat >/etc/systemd/system/agent-fichiers.service <<UNIT
[Unit]
Description=PDF produits par les agents Claude
After=network-online.target

[Service]
User=agents
ExecStart=/usr/bin/python3 -m http.server $PORT --directory $PARTAGE
Restart=always
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT

cat >/usr/local/bin/agent-cv-boucle <<CMD
#!/bin/sh
# Le serveur Remote Control s'arrête après une longue coupure réseau : on le relance.
cd $DOSSIER
while true; do
  $CLAUDE remote-control --name CV --permission-mode acceptEdits
  sleep 15
done
CMD
chmod 755 /usr/local/bin/agent-cv-boucle

cat >/etc/systemd/system/agent-cv.service <<'UNIT'
[Unit]
Description=Agent CV (Claude Code, Remote Control)
After=network-online.target
Wants=network-online.target

[Service]
Type=forking
User=agents
ExecStart=/usr/bin/tmux -L agent-cv new-session -d -s cv /usr/local/bin/agent-cv-boucle
ExecStop=/usr/bin/tmux -L agent-cv kill-server
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now agent-fichiers >/dev/null 2>&1

if [[ -n "$SANS_COMPTE" ]]; then
  echo "Contrôle sans compte : arrêt avant Claude Code."
  exit 0
fi

etape "4/5 Claude Code et ton compte"
if [[ -x "$CLAUDE" ]]; then
  agent "$CLAUDE update" || true
else
  agent "set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash"
fi
[[ -x "$CLAUDE" ]] || stop "Claude Code ne s'est pas installé."
if ! agent "$CLAUDE auth status" >/dev/null 2>&1; then
  echo "Ouvre le lien qui va s'afficher, connecte-toi à ton compte Claude puis colle ici le code donné."
  agent "$CLAUDE auth login" || stop "connexion non terminée. Relance le script."
fi

etape "5/5 Première mise en route"
systemctl stop agent-cv 2>/dev/null || true
cat <<'TXT'
Claude va poser une ou deux questions : réponds y à chacune.
Dès qu'il affiche qu'il attend une connexion (une adresse claude.ai apparaît), fais Ctrl+C.
TXT
trap : INT
agent "cd $DOSSIER && $CLAUDE remote-control --name CV --permission-mode acceptEdits" || true
trap - INT
systemctl enable agent-cv >/dev/null 2>&1
systemctl restart agent-cv

cat <<'TXT'

Terminé. Sur ton téléphone :
  1. ouvre l'application Claude, onglet Code ;
  2. choisis ce serveur puis le dossier cv (ou la discussion « CV ») ;
  3. joins ton CV et écris : « Range ce CV, note-le sur 10 et envoie-moi le PDF ».
TXT
