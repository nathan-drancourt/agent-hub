#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  HestiaCP : script utilitaire Proxmox VE
#  Crée un conteneur Debian non privilégié et y installe HestiaCP avec
#  l'installateur officiel (https://hestiacp.com).
#
#  À LANCER SUR L'HÔTE PROXMOX (dépôt public) :
#    bash -c "$(wget -qLO - https://raw.githubusercontent.com/nathan-drancourt/agent-hub/main/ct/hestiacp.sh)"
#
#  Ou depuis une copie du projet sur l'hôte (sans GitHub) :
#    bash ct/hestiacp.sh
#
#  Auteur : Nathan Drancourt
# ---------------------------------------------------------------------------
set -Eeuo pipefail

REPO_SLUG="${HESTIA_REPO_SLUG:-nathan-drancourt/agent-hub}"
REPO_BRANCH="${HESTIA_REPO_BRANCH:-main}"
BACKTITLE="LXC HestiaCP"
CT_ID=""
CT_CREATED=0

if [[ -t 2 ]]; then
  YW=$'\033[33m'; GN=$'\033[1;92m'; RD=$'\033[01;31m'; BL=$'\033[36m'
  CL=$'\033[m'; BOLD=$'\033[1m'
else
  YW=""; GN=""; RD=""; BL=""; CL=""; BOLD=""
fi

msg_info()  { echo -e " ${YW}➜ ${CL}${1-}"; }
msg_ok()    { echo -e " ${GN}✔ ${1-}${CL}"; }
msg_warn()  { echo -e " ${YW}! ${1-}${CL}"; }
msg_error() { echo -e " ${RD}✗ ${1-}${CL}"; }
die()       { msg_error "$1" >&2; exit 1; }

error_handler() {
  msg_error "Ligne $2 : code $1"
  if ((CT_CREATED)); then
    msg_warn "Conteneur ${CT_ID} partiellement installé. Supprimez-le : pct stop ${CT_ID} ; pct destroy ${CT_ID}"
  fi
  exit "$1"
}

# --- Le script d'installation : copie locale, sinon archive de la branche ---
find_installer() {
  local src="${BASH_SOURCE[0]:-}" tmp
  if [[ -n "$src" && -f "$src" ]]; then
    INSTALLER="$(cd "$(dirname "$src")/.." && pwd)/install/hestiacp-install.sh"
    [[ -f "$INSTALLER" ]] && return 0
  fi
  tmp="$(mktemp -d)"
  curl -fsSL --retry 6 --retry-all-errors --retry-delay 4 --connect-timeout 20 \
    "https://codeload.github.com/${REPO_SLUG}/tar.gz/refs/heads/${REPO_BRANCH}" -o "$tmp/r.tgz" \
    && tar -xzf "$tmp/r.tgz" -C "$tmp" --strip-components=1 \
    || die "Échec de la récupération de ${REPO_SLUG}. Si le dépôt est privé, copiez le projet sur l'hôte."
  INSTALLER="$tmp/install/hestiacp-install.sh"
  [[ -f "$INSTALLER" ]] || die "install/hestiacp-install.sh absent de la branche ${REPO_BRANCH}."
}

header_info() {
  clear 2>/dev/null || true
  cat <<'EOF'
  _   _           _   _        ____ ____
 | | | | ___  ___| |_(_) __ _ / ___|  _ \
 | |_| |/ _ \/ __| __| |/ _` | |   | |_) |
 |  _  |  __/\__ \ |_| | (_| | |___|  __/
 |_| |_|\___||___/\__|_|\__,_|\____|_|
EOF
  echo -e "${BL} Panneau d'hébergement web  •  LXC Proxmox VE${CL}\n"
}

checks() {
  local b v
  [[ "$(id -u)" -eq 0 ]] || die "Lancez ce script en root sur l'hôte Proxmox VE."
  command -v pveversion &>/dev/null || die "« pveversion » introuvable : à lancer sur un nœud Proxmox VE."
  for b in whiptail pct pvesm pveam curl openssl tar; do
    command -v "$b" &>/dev/null || die "Commande manquante : $b"
  done
  v=$(pveversion | sed -n 's|.*pve-manager/\([0-9]*\).*|\1|p')
  ((${v:-0} >= 8)) || msg_warn "Prévu pour PVE 8.x/9.x, version ${v:-inconnue} détectée. On continue."
}

ask() { # ask <titre> <question> <défaut>
  whiptail --backtitle "$BACKTITLE" --title "$1" --inputbox "$2" 9 72 "$3" 3>&1 1>&2 2>&3
}

confirm() { # confirm <titre> <question>
  whiptail --backtitle "$BACKTITLE" --title "$1" --yesno "$2" 10 68
}

# ask_valid <variable> <titre> <question> <défaut> <fonction de contrôle>
ask_valid() {
  local value="$4"
  while true; do
    value=$(ask "$2" "$3" "$value") || exit 1
    "$5" "$value" && break
    whiptail --backtitle "$BACKTITLE" --title "$2" --msgbox "Valeur refusée : « ${value} »" 8 68
  done
  printf -v "$1" '%s' "$value"
}

# Mêmes règles que l'installateur officiel : au moins deux points, pas une IP.
valid_fqdn() {
  [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.){2,}[A-Za-z]{2,63}$ ]]
}
valid_email() { [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]]; }
# « admin » et « root » existent déjà ou sont refusés par l'installateur.
valid_user() {
  [[ "$1" =~ ^[a-z0-9][a-z0-9._-]{0,28}[a-z0-9]$ && "$1" != "admin" && "$1" != "root" ]]
}

settings() {
  CT_ID="$(pvesh get /cluster/nextid)"
  CORES=2; RAM=4096; DISK=40; BRG="vmbr0"; NET="dhcp"; GATE=""; DEBIAN=12; ANTIVIRUS="no"

  ask_valid FQDN "NOM D'HÔTE" "Nom complet du panneau (ex. panel.mondomaine.fr)" "panel.mondomaine.fr" valid_fqdn
  ask_valid EMAIL "E-MAIL" "Adresse e-mail de l'administrateur" "" valid_email
  ask_valid ADMIN_USER "ADMINISTRATEUR" "Nom du compte administrateur (« admin » est refusé)" "gestion" valid_user

  if ! confirm "RÉGLAGES" "Réglages par défaut ?\n\nDebian ${DEBIAN}, ${CORES} vCPU, ${RAM} Mio, ${DISK} Go, DHCP\nSans antivirus ni antispam"; then
    CT_ID=$(ask "ID DU CT" "ID du conteneur" "$CT_ID") || exit 1
    DEBIAN=$(ask "DEBIAN" "Version de Debian (12 ou 13)" "$DEBIAN") || exit 1
    [[ "$DEBIAN" == "12" || "$DEBIAN" == "13" ]] || die "Debian 12 ou 13 seulement."
    CORES=$(ask "CPU" "Cœurs vCPU" "$CORES") || exit 1
    RAM=$(ask "RAM" "RAM en Mio" "$RAM") || exit 1
    DISK=$(ask "DISQUE" "Disque racine en Go" "$DISK") || exit 1
    BRG=$(ask "PONT" "Pont réseau" "$BRG") || exit 1
    if ! confirm "RÉSEAU" "Utiliser le DHCP ?  (Non = IP fixe, conseillé pour un hébergement)"; then
      NET=$(ask "IP FIXE" "IP fixe CIDR, ex. 192.168.1.60/24" "192.168.1.60/24") || exit 1
      GATE=$(ask "PASSERELLE" "Passerelle" "192.168.1.1") || exit 1
    fi
    if confirm "ANTIVIRUS" "Installer ClamAV et SpamAssassin ?\n(utile pour le courrier, gourmand en mémoire)"; then
      ANTIVIRUS="yes"
    fi
  fi

  confirm "CONFIRMATION" "Créer le CT ${CT_ID} (${FQDN}) et installer HestiaCP ?" || { msg_warn "Annulé."; exit 1; }
}

select_storage() {
  local content="$1" list name choice menu=()
  mapfile -t list < <(pvesm status --content "$content" 2>/dev/null | awk 'NR>1 {print $1}')
  ((${#list[@]})) || die "Aucun stockage « ${content} »."
  if ((${#list[@]} == 1)); then echo "${list[0]}"; return; fi
  for name in "${list[@]}"; do menu+=("$name" ""); done
  choice=$(whiptail --backtitle "$BACKTITLE" --title "Stockage « ${content} »" \
    --menu "Choisissez le pool :" 16 60 8 "${menu[@]}" 3>&1 1>&2 2>&3) || exit 1
  echo "$choice"
}

resolve_template() {
  local store="$1" ref
  msg_info "Actualisation du catalogue de modèles" >&2
  pveam update &>/dev/null || true
  ref=$(pveam available --section system 2>/dev/null | awk '{print $2}' \
        | grep -E "^debian-${DEBIAN}-standard_.*_amd64\.tar\.(zst|gz|xz)$" | sort -V | tail -n1) || true
  [[ -n "$ref" ]] || die "Aucun modèle Debian ${DEBIAN} via pveam."
  if ! pveam list "$store" 2>/dev/null | awk '{print $1}' | grep -q "/${ref}$"; then
    msg_info "Téléchargement du modèle ${ref}" >&2
    pveam download "$store" "$ref" >&2
  fi
  echo "${store}:vztmpl/${ref}"
}

build_container() {
  local template_storage container_storage template netline
  template_storage="$(select_storage vztmpl)"
  container_storage="$(select_storage rootdir)"
  template="$(resolve_template "$template_storage")"

  netline="name=eth0,bridge=${BRG},ip=${NET}"
  [[ -z "$GATE" ]] || netline+=",gw=${GATE}"

  msg_info "Création du LXC ${CT_ID} depuis ${template##*/}"
  pct create "$CT_ID" "$template" \
    --hostname "${FQDN%%.*}" --cores "$CORES" --memory "$RAM" --swap 1024 \
    --rootfs "${container_storage}:${DISK}" --net0 "$netline" --onboot 1 \
    --features "nesting=1" --unprivileged 1 \
    --tags "hestiacp;web" --ostype debian >/dev/null
  CT_CREATED=1
  msg_ok "Conteneur ${CT_ID} créé"

  msg_info "Démarrage du conteneur"
  pct start "$CT_ID"
  for _ in $(seq 1 30); do
    pct exec "$CT_ID" -- getent hosts deb.debian.org &>/dev/null && break
    sleep 2
  done
  pct exec "$CT_ID" -- getent hosts deb.debian.org &>/dev/null \
    || die "Pas de réseau dans le conteneur : vérifiez le pont ${BRG}."
  msg_ok "Conteneur en ligne"
}

install_hestia() {
  local code=0
  # Le mot de passe passe par l'entrée standard, pas par les arguments visibles avec « ps » sur l'hôte.
  ROOT_PASSWORD="$(openssl rand -hex 12)"
  printf 'root:%s\n' "$ROOT_PASSWORD" | pct exec "$CT_ID" -- chpasswd
  ADMIN_PASSWORD="Hc$(openssl rand -hex 10)"
  printf '%s\n' "$ADMIN_PASSWORD" \
    | pct exec "$CT_ID" -- bash -c 'umask 077; cat >/root/.hestia-password'
  pct push "$CT_ID" "$INSTALLER" /root/hestiacp-install.sh

  msg_info "Installation de HestiaCP (15 à 30 minutes)"
  pct exec "$CT_ID" -- bash /root/hestiacp-install.sh "$FQDN" "$EMAIL" "$ADMIN_USER" "$ANTIVIRUS" || code=$?
  # « pct exec » renvoie parfois un code non nul alors que tout s'est bien passé :
  # on juge sur le marqueur écrit à la fin de l'installation.
  pct exec "$CT_ID" -- test -f /root/.hestia-installed \
    || die "Installation incomplète (code ${code}). Journal dans le conteneur : /root/hst_install_backups/"
  pct exec "$CT_ID" -- rm -f /root/hestiacp-install.sh

  msg_info "Redémarrage demandé par HestiaCP"
  pct reboot "$CT_ID"
  for _ in $(seq 1 45); do
    pct exec "$CT_ID" -- systemctl is-active --quiet hestia &>/dev/null && break
    sleep 2
  done
  if pct exec "$CT_ID" -- systemctl is-active --quiet hestia &>/dev/null; then
    msg_ok "HestiaCP est en service"
  else
    msg_warn "Le service « hestia » ne répond pas encore : pct exec ${CT_ID} -- systemctl status hestia"
  fi
}

description() {
  local ip
  ip=$(pct exec "$CT_ID" -- hostname -I 2>/dev/null | awk '{print $1}') || true
  pct set "$CT_ID" -description "# HestiaCP

Panneau d'hébergement web : https://${ip:-$FQDN}:8083

- Nom d'hôte : ${FQDN}
- Mise à jour : automatique (Serveur > Mises à jour)
- Documentation : https://hestiacp.com/docs/" &>/dev/null || true

  echo
  msg_ok "Le conteneur ${BOLD}${CT_ID}${CL} est prêt. Notez ces mots de passe, ils ne sont pas conservés."
  echo -e "    Panneau : ${BOLD}https://${ip:-$FQDN}:8083${CL}  (certificat auto-signé au départ)"
  echo -e "    Compte  : ${BOLD}${ADMIN_USER}${CL} / ${BOLD}${ADMIN_PASSWORD}${CL}"
  echo -e "    Console : ${BOLD}root${CL} / ${BOLD}${ROOT_PASSWORD}${CL}"
  echo -e "    DNS     : faites pointer ${BOLD}${FQDN}${CL} vers ${ip:-adresse du conteneur}\n"
}

main() {
  trap 'error_handler $? $LINENO' ERR
  header_info
  checks
  find_installer
  settings
  build_container
  install_hestia
  description
}

main "$@"
