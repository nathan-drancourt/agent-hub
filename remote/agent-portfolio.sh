#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  Agent Portfolio : Claude Code en Remote Control, avec aperçu et mise en ligne.
#  À LANCER EN ROOT DANS LE CONTENEUR (« pct enter 103 »), après agent-cv.sh :
#    bash <(curl -fsSL https://raw.githubusercontent.com/nathan-drancourt/agent-hub/main/remote/agent-portfolio.sh)
#  Relance possible : ce qui est déjà fait est conservé.
# ---------------------------------------------------------------------------
set -Eeuo pipefail

DEPOT="${DEPOT:-git@github.com:nathan-drancourt/portfolio.git}"
RACINE=/srv/agents
DOSSIER="$RACINE/portfolio"
SITE="$DOSSIER/site"
MAISON=/home/agents
CLAUDE="$MAISON/.local/bin/claude"
CF="$RACINE/.cloudflare-portfolio"
SOURCE_SKILLS="${SOURCE_SKILLS:-/home/agenthub/.claude/skills}"
# 1 : contrôle automatique sur GitHub, sans Claude ni compte.
SANS_COMPTE="${SANS_COMPTE:-}"

etape() { printf '\n== %s\n' "$*"; }
stop() { printf '\nArrêt : %s\n' "$*" >&2; exit 1; }
agent() { su - agents -c "$1"; }

[[ "$(id -u)" -eq 0 ]] || stop "lance ce script en root."
id agents >/dev/null 2>&1 || stop "installe d'abord l'agent CV (agent-cv.sh)."
command -v node >/dev/null || stop "Node est absent. Es-tu bien dans le conteneur 103 ?"
[[ -f "$SOURCE_SKILLS/portfolio-audit/SKILL.md" ]] || stop "skill portfolio-audit introuvable dans $SOURCE_SKILLS."

etape "1/5 Outils"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl git openssh-client tmux >/dev/null
install -d -o agents -g agents -m 750 "$DOSSIER" "$DOSSIER/.claude"
install -d -o agents -g agents -m 700 "$MAISON/.claude" "$MAISON/.claude/skills" "$MAISON/.ssh"
rm -rf "$MAISON/.claude/skills/portfolio-audit"
cp -R "$SOURCE_SKILLS/portfolio-audit" "$MAISON/.claude/skills/portfolio-audit"
rm -rf "$MAISON/.claude/skills/portfolio-audit/.git"
chown -R agents:agents "$MAISON/.claude/skills"

etape "2/5 Ton site, depuis GitHub"
if [[ ! -d "$SITE/.git" ]]; then
  if [[ "$DEPOT" == git@* ]]; then
    cle="$MAISON/.ssh/portfolio_ed25519"
    [[ -f "$cle" ]] || agent "ssh-keygen -q -t ed25519 -N '' -f '$cle' -C agent-portfolio"
    # Clé publiée par GitHub (api.github.com/meta).
    agent 'grep -qs "^github.com ssh-ed25519" ~/.ssh/known_hosts || echo "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl" >>~/.ssh/known_hosts'
    export_ssh="GIT_SSH_COMMAND='ssh -i $cle -o IdentitiesOnly=yes'"
    until agent "$export_ssh git ls-remote '$DEPOT'" >/dev/null 2>&1; do
      printf '\nAjoute cette clé à ton dépôt, en cochant « Allow write access » :\n'
      printf '  https://github.com/nathan-drancourt/portfolio/settings/keys/new\n\n'
      cat "$cle.pub"
      read -rp $'\nQuand c\'est fait, appuie sur Entrée… ' _
    done
    agent "$export_ssh git clone '$DEPOT' '$SITE'"
    agent "git -C '$SITE' config core.sshCommand 'ssh -i $cle -o IdentitiesOnly=yes'"
  else
    agent "git clone '$DEPOT' '$SITE'"
  fi
fi
# Les commits de l'agent portent la même signature que les tiens.
agent "cd '$SITE' && git config user.name \"\$(git log -1 --format=%an)\" && git config user.email \"\$(git log -1 --format=%ae)\""
agent "cd '$SITE' && npm ci --no-audit --no-fund"

etape "3/5 Commandes d'aperçu et de mise en ligne"
cat >/usr/local/bin/portfolio-apercu <<'CMD'
#!/usr/bin/env bash
# Construit le site tel qu'il est et le met sur l'adresse d'aperçu. Ne touche pas au vrai site.
set -euo pipefail
cd /srv/agents/portfolio/site
set -a; . /srv/agents/.cloudflare-portfolio; set +a
npm run build
npx wrangler pages deploy out --project-name nathan-drancourt --branch apercu --commit-dirty=true
echo "Aperçu : https://apercu.nathan-drancourt.pages.dev"
CMD
cat >/usr/local/bin/portfolio-publier <<'CMD'
#!/usr/bin/env bash
# portfolio-publier "message" : enregistre sur GitHub puis met le vrai site en ligne.
set -euo pipefail
[[ $# -eq 1 && -n "$1" ]] || { echo 'Usage : portfolio-publier "ce qui change"' >&2; exit 2; }
cd /srv/agents/portfolio/site
set -a; . /srv/agents/.cloudflare-portfolio; set +a
[[ "$(git branch --show-current)" == main ]] || { echo "Le site n'est pas sur la branche main." >&2; exit 1; }
# Un site qui ne se construit pas n'est ni enregistré ni publié.
npm run build
git add -A
git diff --cached --quiet || git commit -q -m "$1"
git pull --rebase
npm run build
git push
npx wrangler pages deploy out --project-name nathan-drancourt --branch main
echo "En ligne : https://nathan-drancourt.pages.dev"
CMD
chmod 755 /usr/local/bin/portfolio-apercu /usr/local/bin/portfolio-publier

cat >"$DOSSIER/CLAUDE.md" <<'TXT'
# Agent Portfolio

Tu gères le portfolio de la personne qui t'écrit. Elle te parle depuis son téléphone : réponds en français, court et sans jargon.

- Le site est dans `site/` (Next.js en export statique). Tous ses textes viennent de `site/src/content/content.json`.
- Commence chaque demande de modification par `git -C site pull --ff-only` : le site est aussi modifié depuis un autre ordinateur.
- N'invente aucune expérience, aucun chiffre et aucune certification.
- Déroulé : fais la modification, lance `portfolio-apercu`, donne le lien https://apercu.nathan-drancourt.pages.dev et dis en une ou deux phrases ce qui a changé. Puis attends.
- Lance `portfolio-publier "ce qui change"` seulement après un oui clair dans la discussion, donné pour cet aperçu.
- Pour noter ou critiquer le portfolio, utilise le skill `portfolio-audit`.
TXT
cat >"$DOSSIER/.claude/settings.json" <<'JSON'
{
  "permissions": {
    "allow": ["Skill", "Bash(portfolio-apercu)", "Bash(git -C site pull --ff-only)"],
    "ask": ["Bash(portfolio-publier:*)"]
  }
}
JSON
chown agents:agents "$DOSSIER/CLAUDE.md"
chown -R agents:agents "$DOSSIER/.claude"

cat >/usr/local/bin/agent-portfolio-boucle <<CMD
#!/bin/sh
cd $DOSSIER
while true; do
  $CLAUDE remote-control --name Portfolio --permission-mode acceptEdits
  sleep 15
done
CMD
chmod 755 /usr/local/bin/agent-portfolio-boucle
cat >/etc/systemd/system/agent-portfolio.service <<'UNIT'
[Unit]
Description=Agent Portfolio (Claude Code, Remote Control)
After=network-online.target
Wants=network-online.target

[Service]
Type=forking
User=agents
ExecStart=/usr/bin/tmux -L agent-portfolio new-session -d -s portfolio /usr/local/bin/agent-portfolio-boucle
ExecStop=/usr/bin/tmux -L agent-portfolio kill-server
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload

if [[ -n "$SANS_COMPTE" ]]; then
  echo "Contrôle sans compte : arrêt avant Cloudflare et Claude Code."
  exit 0
fi

etape "4/5 Ton compte Cloudflare"
if [[ ! -s "$CF" ]]; then
  cat <<'TXT'
Il faut un jeton qui ne sait faire qu'une chose, publier sur Cloudflare Pages :
  1. ouvre  https://dash.cloudflare.com/profile/api-tokens
  2. « Create Token », puis « Create Custom Token »
  3. Permissions : Account  >  Cloudflare Pages  >  Edit     (rien d'autre)
  4. crée-le et copie-le.
L'identifiant de compte (Account ID) est affiché dans « Workers & Pages », à droite.
TXT
  while true; do
    read -rp "Account ID : " compte
    read -rsp "Jeton (invisible) puis Entrée : " jeton; echo
    if [[ "$compte" =~ ^[a-f0-9]{32}$ && "$jeton" =~ ^[A-Za-z0-9_.-]+$ ]]; then
      # Le jeton passe par l'entrée de curl, pas par ses arguments visibles avec « ps ».
      if printf 'header = "Authorization: Bearer %s"\n' "$jeton" | curl -fsS -K - -o /dev/null \
        "https://api.cloudflare.com/client/v4/accounts/$compte/pages/projects/nathan-drancourt"; then
        break
      fi
    fi
    echo "Cloudflare refuse ce jeton ou cet identifiant. On recommence."
  done
  (umask 077; printf 'CLOUDFLARE_ACCOUNT_ID=%s\nCLOUDFLARE_API_TOKEN=%s\n' "$compte" "$jeton" >"$CF")
  chown agents:agents "$CF"
fi

etape "5/5 Première mise en route"
[[ -x "$CLAUDE" ]] || stop "Claude Code est absent : installe d'abord l'agent CV."
systemctl stop agent-portfolio 2>/dev/null || true
cat <<'TXT'
Si Claude pose une question, réponds y.
Dès qu'il affiche « Connected », fais Ctrl+C : le script continue.
TXT
trap : INT
agent "cd $DOSSIER && $CLAUDE remote-control --name Portfolio --permission-mode acceptEdits" || true
trap - INT
systemctl enable agent-portfolio >/dev/null 2>&1
systemctl restart agent-portfolio

cat <<'TXT'

Terminé. App Claude > Code > Portfolio, puis écris par exemple :
  « Mets à jour la phrase d'accroche de mon portfolio et montre-moi l'aperçu »
TXT
