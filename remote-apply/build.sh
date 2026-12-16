#!/usr/bin/env bash
# Construye la imagen con un contexto mínimo (remote-apply + extension, sin tests ni node_modules del repo).
# Uso: remote-apply/build.sh [etiqueta] [--platform linux/arm64]   (por defecto job-autoapply-remote:local)
set -euo pipefail
raiz="$(cd "$(dirname "$0")/.." && pwd)"
tag="job-autoapply-remote:local"
if [ $# -gt 0 ] && [[ "$1" != --* ]]; then tag="$1"; shift; fi
ctx="$(mktemp -d)"
trap 'rm -rf "$ctx"' EXIT
cp "$raiz"/remote-apply/{Dockerfile,package.json,package-lock.json,launcher.mjs,entrypoint.sh} "$ctx"/
mkdir "$ctx/extension"
(cd "$raiz/extension" && cp -r $(ls | grep -v '^test$') "$ctx/extension"/)
docker build -t "$tag" "$@" "$ctx"
