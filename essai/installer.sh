#!/usr/bin/env bash
# Essai jetable : un navigateur dans un conteneur, affiché à distance par noVNC.
# À lancer DANS le conteneur, en root, avec lire-profil.cjs à côté de ce script.
set -Eeuo pipefail

ici="$(cd "$(dirname "$0")" && pwd)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  chromium fonts-dejavu fonts-noto-color-emoji xvfb x11vnc novnc websockify openssl ca-certificates nodejs node-ws >/dev/null

id navigateur &>/dev/null || useradd --create-home --shell /usr/sbin/nologin navigateur
install -d -m 0755 /opt/essai
install -m 0644 "$ici/lire-profil.cjs" /opt/essai/lire-profil.cjs
install -d -m 0750 -o root -g navigateur /etc/essai

# VNC ne retient que 8 caractères : inutile d'en tirer plus.
mot="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | cut -c1-8)"
x11vnc -storepasswd "$mot" /etc/essai/vnc.pass >/dev/null 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=essai-linkedin" \
  -keyout /etc/essai/cle.pem -out /etc/essai/cert.pem 2>/dev/null
chown root:navigateur /etc/essai/vnc.pass /etc/essai/cle.pem /etc/essai/cert.pem
chmod 0640 /etc/essai/vnc.pass /etc/essai/cle.pem /etc/essai/cert.pem

cat >/opt/essai/demarrer.sh <<'SCRIPT'
#!/usr/bin/env bash
# L'écran et le navigateur restent sur la boucle locale : seul noVNC (chiffré, avec mot de passe) est ouvert.
set -e
export DISPLAY=:99
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &
sleep 2
x11vnc -display :99 -localhost -forever -shared -rfbport 5900 -rfbauth /etc/essai/vnc.pass -quiet &
websockify --web /usr/share/novnc --cert /etc/essai/cert.pem --key /etc/essai/cle.pem --ssl-only 6080 127.0.0.1:5900 &
# shellcheck disable=SC2086
chromium --user-data-dir="$HOME/profil" --remote-debugging-port=9222 --no-first-run --no-default-browser-check \
  --disable-gpu --password-store=basic --window-position=0,0 --window-size=1280,800 --lang=fr-FR ${OPTIONS_CHROMIUM:-} \
  https://www.linkedin.com/login &
wait -n
SCRIPT
chmod 0755 /opt/essai/demarrer.sh

install -d /etc/systemd/system
cat >/etc/systemd/system/essai-navigateur.service <<'UNIT'
[Unit]
Description=Navigateur de l'essai LinkedIn
After=network-online.target

[Service]
User=navigateur
ExecStart=/opt/essai/demarrer.sh
Restart=always

[Install]
WantedBy=multi-user.target
UNIT

cat >/usr/bin/lire-profil <<'CMD'
#!/bin/sh
exec env NODE_PATH=/usr/share/nodejs node /opt/essai/lire-profil.cjs
CMD
chmod 0755 /usr/bin/lire-profil

systemctl daemon-reload
systemctl enable --now essai-navigateur >/dev/null 2>&1
printf '%s\n' "$mot" >/root/mot-de-passe-vnc
