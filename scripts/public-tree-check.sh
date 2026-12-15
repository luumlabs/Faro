#!/bin/bash
# Shared by the Mac and iOS release builders. Compare the complete committed trees,
# including modes and symlinks, without copying files or consulting the working tree.
# Usage: scripts/public-tree-check.sh <root> <target checkout> [<commit>]
set -euo pipefail
ROOT="${1:?falta la raíz del repositorio}"
PUBDIR="${2:?falta el repositorio de destino}"
REV="${3:-HEAD}"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
export GIT_NO_REPLACE_OBJECTS=1

say() {
  printf 'sha=%s\nstatus=%s\nmessage=%s\n' "$1" "$2" "$3"
}

# Git would otherwise silently find the parent repository of a misconfigured directory.
if [[ ! -e "$PUBDIR/.git" ]] ||
   ! PUB_SHA="$(git -C "$PUBDIR" rev-parse --verify --quiet --end-of-options "$REV^{commit}" 2>/dev/null)"; then
  say "" missing "No encuentro el commit público. Revisa FARO_PUBLIC_DIR y --public-commit."
  exit 1
fi
if [[ ! -e "$ROOT/.git" ]] || ! source_tree="$(git -C "$ROOT" rev-parse --verify 'HEAD^{tree}')" ||
   ! target_tree="$(git -C "$PUBDIR" rev-parse --verify "$PUB_SHA^{tree}")" || [[ "$source_tree" != "$target_tree" ]]; then
  say "$PUB_SHA" differs "El commit público ${PUB_SHA:0:12} no es este código. Revisa el destino antes de compilar."
  exit 1
fi
if git -C "$ROOT" cat-file -e HEAD:publicar 2>/dev/null; then
  say "$PUB_SHA" differs "El código incluye una carpeta privada de publicación."
  exit 1
fi
say "$PUB_SHA" ok "Los archivos y permisos del commit local coinciden con los de ${PUB_SHA:0:12}."
