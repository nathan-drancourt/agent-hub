#!/usr/bin/env bash
# Essai jetable : crée un petit conteneur avec un navigateur, pour vérifier que LinkedIn l'accepte.
# À LANCER SUR L'HÔTE PROXMOX. Tout s'efface avec : pct stop <ID> && pct destroy <ID>
set -Eeuo pipefail

BASE="https://raw.githubusercontent.com/nathan-drancourt/agent-hub/main/essai"
command -v pct >/dev/null || { echo "À lancer sur l'hôte Proxmox (commande pct absente)." >&2; exit 1; }

id="$(pvesh get /cluster/nextid)"
modeles="$(pvesm status --content vztmpl | awk 'NR==2 {print $1}')"
disques="$(pvesm status --content rootdir | awk 'NR==2 {print $1}')"
pont="${PONT:-vmbr0}"

pveam update >/dev/null 2>&1 || true
modele="$(pveam available --section system | awk '{print $2}' | grep -E '^debian-12-standard_.*_amd64\.tar\.' | sort -V | tail -n1)"
[[ -n "$modele" ]] || { echo "Modèle Debian 12 introuvable." >&2; exit 1; }
pveam list "$modeles" | grep "/${modele} " >/dev/null || pveam download "$modeles" "$modele"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
for f in installer.sh lire-profil.cjs; do curl -fsSL "$BASE/$f" -o "$tmp/$f"; done

echo "Création du conteneur $id (essai-linkedin), sur le stockage $disques"
pct create "$id" "$modeles:vztmpl/$modele" --hostname essai-linkedin --cores 2 --memory 2048 --swap 512 \
  --rootfs "$disques:8" --net0 "name=eth0,bridge=$pont,ip=dhcp" --features nesting=1 --unprivileged 1 >/dev/null
pct start "$id"
for _ in $(seq 1 30); do
  pct exec "$id" -- getent hosts deb.debian.org >/dev/null 2>&1 && break
  sleep 2
done

echo "Installation du navigateur (quelques minutes)"
pct exec "$id" -- mkdir -p /root/essai
for f in installer.sh lire-profil.cjs; do pct push "$id" "$tmp/$f" "/root/essai/$f"; done
pct exec "$id" -- bash /root/essai/installer.sh

ip="$(pct exec "$id" -- hostname -I | awk '{print $1}')"
mot="$(pct exec "$id" -- cat /root/mot-de-passe-vnc)"
cat <<FIN

Prêt.
  1. Sur ton PC, ouvre  https://$ip:6080/vnc.html?autoconnect=1&resize=scale
     (le navigateur avertit d'un certificat inconnu : c'est celui de ce conteneur)
  2. Mot de passe : $mot
  3. Connecte-toi toi-même à LinkedIn dans la fenêtre qui s'affiche.
  4. Reviens ici et lance :   pct exec $id -- lire-profil

Pour tout effacer :           pct stop $id && pct destroy $id
FIN
