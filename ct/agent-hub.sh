#!/usr/bin/env bash
# Les variables var_* et APP sont lues par misc/build.func.
# shellcheck disable=SC2034
# ---------------------------------------------------------------------------
#  Agent Hub — script utilitaire Proxmox VE
#  Crée un conteneur Debian non privilégié et y installe Agent Hub : tes agents
#  Claude pilotés depuis le téléphone, accessibles par Tailscale seulement.
#
#  À LANCER SUR L'HÔTE PROXMOX (dépôt public) :
#    bash -c "$(wget -qLO - https://raw.githubusercontent.com/nathan-drancourt/agent-hub/main/ct/agent-hub.sh)"
#
#  Ou depuis une copie du projet sur l'hôte (sans GitHub) :
#    bash ct/agent-hub.sh
#
#  Auteur : Nathan Drancourt
# ---------------------------------------------------------------------------
set -Eeo pipefail

REPO_SLUG="${AGENTHUB_REPO_SLUG:-nathan-drancourt/agent-hub}"
REPO_BRANCH="${AGENTHUB_REPO_BRANCH:-main}"
export REPO_URL="https://github.com/${REPO_SLUG}"

# Source du code : la copie locale si le script tourne depuis le projet, sinon
# l'archive codeload de la branche (pas de cache raw.githubusercontent).
SRC_DIR=""
_src="${BASH_SOURCE[0]:-}"
if [[ -n "$_src" && -f "$_src" ]]; then
  _root="$(cd "$(dirname "$_src")/.." && pwd)"
  [[ -f "${_root}/misc/build.func" && -f "${_root}/package.json" ]] && SRC_DIR="$_root"
fi
if [[ -z "$SRC_DIR" ]]; then
  _bt="$(mktemp -d)"
  if curl -fsSL --retry 6 --retry-all-errors --retry-delay 4 --connect-timeout 20 \
       "https://codeload.github.com/${REPO_SLUG}/tar.gz/refs/heads/${REPO_BRANCH}" -o "$_bt/r.tgz" \
     && mkdir "$_bt/src" \
     && tar -xzf "$_bt/r.tgz" -C "$_bt/src" --strip-components=1 \
     && [[ -f "$_bt/src/misc/build.func" ]]; then
    SRC_DIR="$_bt/src"
  else
    echo "Échec de la récupération de ${REPO_URL} (branche ${REPO_BRANCH})." >&2
    echo "Si le dépôt est privé, copiez le projet sur l'hôte puis lancez « bash ct/agent-hub.sh »." >&2
    exit 1
  fi
fi
# shellcheck source=/dev/null
source "$SRC_DIR/misc/build.func"

APP="Agent Hub"
var_tags="agents;claude;tailscale"
var_os="debian"
var_version="12"
var_cpu="4"
var_ram="8192"
var_disk="30"
var_unprivileged="1"
var_hostname="agent-hub"
var_bridge="vmbr0"
var_net="dhcp"
var_onboot="1"

catch_errors
root_check
pve_check
pkg_check
arch_check

start
build_container
description
