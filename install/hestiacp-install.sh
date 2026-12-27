#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  hestiacp-install.sh : s'exécute DANS un LXC Debian 12 ou 13 neuf, en root.
#  Prépare le système puis lance l'installateur officiel de HestiaCP sans saisie.
#
#  Usage : bash hestiacp-install.sh <fqdn> <email> <utilisateur> [antivirus yes|no]
#  Le mot de passe est lu dans /root/.hestia-password (effacé ensuite).
#
#  HESTIA_LANG (défaut fr) et HESTIA_EXTRA_ARGS permettent d'ajouter des options,
#  par exemple HESTIA_EXTRA_ARGS="--multiphp 8.3,8.4 --named no".
# ---------------------------------------------------------------------------
set -Eeuo pipefail
umask 022

die() { echo "✗ $1" >&2; exit 1; }
trap 'echo "✗ Erreur ligne $LINENO" >&2' ERR

[[ "$(id -u)" -eq 0 ]] || die "Lancez ce script en root."
(($# >= 3)) || die "Usage : $0 <fqdn> <email> <utilisateur> [antivirus yes|no]"
FQDN="$1"; EMAIL="$2"; ADMIN_USER="$3"; ANTIVIRUS="${4:-no}"
PASSWORD_FILE="/root/.hestia-password"
[[ -s "$PASSWORD_FILE" ]] || die "Mot de passe absent : $PASSWORD_FILE"
PASSWORD="$(<"$PASSWORD_FILE")"
rm -f "$PASSWORD_FILE"
[[ ! -e /usr/local/hestia ]] || die "HestiaCP est déjà installé."

export DEBIAN_FRONTEND=noninteractive
# Proxmox réécrit ces fichiers à chaque démarrage, ce qui ferait perdre le nom complet.
touch /etc/.pve-ignore.hosts /etc/.pve-ignore.hostname

apt-get -qq update
apt-get -qq -y upgrade
apt-get -qq install -y ca-certificates curl wget
# Le modèle Debian de Proxmox contient postfix : l'installateur s'arrêterait dessus.
apt-get -qq purge -y 'postfix*'

hostname "$FQDN"
echo "$FQDN" >/etc/hostname
sed -i '/^127\.0\.1\.1[[:space:]]/d' /etc/hosts
echo "127.0.1.1 $FQDN ${FQDN%%.*}" >>/etc/hosts

cd /root
wget -q https://raw.githubusercontent.com/hestiacp/hestiacp/release/install/hst-install.sh -O hst-install.sh

read -ra extra <<<"${HESTIA_EXTRA_ARGS:-}"
bash hst-install.sh \
  --interactive no \
  --hostname "$FQDN" \
  --email "$EMAIL" \
  --username "$ADMIN_USER" \
  --password "$PASSWORD" \
  --lang "${HESTIA_LANG:-fr}" \
  --clamav "$ANTIVIRUS" \
  --spamassassin "$ANTIVIRUS" \
  "${extra[@]}" </dev/null

[[ -x /usr/local/hestia/bin/v-list-users ]] || die "HestiaCP n'a pas été installé."
/usr/local/hestia/bin/v-list-users plain | grep -q "^${ADMIN_USER}[[:space:]]" \
  || die "Le compte ${ADMIN_USER} n'a pas été créé."
touch /root/.hestia-installed
echo "✔ HestiaCP installé. Un redémarrage est nécessaire."
