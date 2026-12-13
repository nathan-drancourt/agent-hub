#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  agent-hub-install.sh : s'exécute DANS un LXC Debian 12 neuf, en root.
#  Installe Node 22, Tailscale, Claude Code (sous « agenthub ») et Agent Hub.
#  Rien ici ne demande de saisie : la mise en service (comptes et secrets) se
#  fait ensuite avec « agent-hub-setup ».
#
#  Utilisable à la main depuis une copie du projet : bash install/agent-hub-install.sh
# ---------------------------------------------------------------------------
set -Eeuo pipefail
umask 022

SRC_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=/dev/null
source "$SRC_ROOT/misc/install.func"
[[ "$(id -u)" -eq 0 ]] || die "Lancez ce script en root."
: >"$LOG"
trap 'msg_error "Erreur ligne $LINENO ; voir $LOG"' ERR

export DEBIAN_FRONTEND=noninteractive

node_ok() {
  command -v node >/dev/null 2>&1 \
    && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)'
}

section "Système de base"
run "apt update" apt-get -qq update
run "apt upgrade" apt-get -qq -y upgrade
run "paquets de base" apt-get -qq install -y adduser ca-certificates curl git iproute2 openssh-client nano tzdata
ln -sf "/usr/share/zoneinfo/${AGENTHUB_TZ:-Europe/Paris}" /etc/localtime

section "Node 22"
if ! node_ok; then
  run "dépôt NodeSource" bash -c "set -o pipefail; curl -fsSL https://deb.nodesource.com/setup_22.x | bash -"
  run "installation de Node" apt-get -qq install -y nodejs
fi
node_ok || die "Node 22.12 ou plus récent est nécessaire (trouvé : $(node --version 2>/dev/null || echo aucun))."
[[ -x /usr/bin/node ]] || die "Le service attend Node dans /usr/bin/node."

section "Tailscale"
if ! command -v tailscale >/dev/null 2>&1; then
  run "installation de Tailscale" bash -c "set -o pipefail; curl -fsSL https://tailscale.com/install.sh | sh"
fi

section "Utilisateur « agenthub » (sans mot de passe ni sudo)"
id agenthub >/dev/null 2>&1 || run "création de l'utilisateur" adduser --disabled-password --gecos "" agenthub
mkdir -p /var/lib/agent-hub /srv/work
chown agenthub:agenthub /var/lib/agent-hub /srv/work
chmod 750 /var/lib/agent-hub /srv/work

section "Claude Code"
if [[ ! -x /home/agenthub/.local/bin/claude ]]; then
  run "installation de Claude Code" su - agenthub -c "set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash"
fi
[[ -x /home/agenthub/.local/bin/claude ]] || die "Claude Code n'a pas été installé."

section "Agent Hub"
install_code "$SRC_ROOT"
# Retenu pour « agent-hub-update ».
mkdir -p /etc/agent-hub
printf 'REPO_SLUG=%q\nREPO_BRANCH=%q\n' \
  "${AGENTHUB_REPO_SLUG:-nathan-drancourt/agent-hub}" "${AGENTHUB_REPO_BRANCH:-main}" >/etc/agent-hub/source

cat >/etc/motd <<'EOF'

  Agent Hub
  agent-hub-setup    mise en service (ou reprise)
  agent-hub-update   mise à jour

EOF

trap - ERR
echo
msg_ok "Installation terminée. Lancez « agent-hub-setup » pour la mise en service."
