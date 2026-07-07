#!/usr/bin/env bash
# Deploy VectoSculpt to Fly.io from your laptop, injecting the current git SHA
# so the running app reports the deployed version (footer + changelog modal).
#
# Usage: ./deploy.sh            # deploys HEAD
#        ./deploy.sh --now ...  # any extra args are passed straight to flyctl
set -euo pipefail

GIT_SHA="$(git rev-parse --short HEAD)"
echo "Deploying VectoSculpt @ ${GIT_SHA}"
exec flyctl deploy --build-arg GIT_SHA="${GIT_SHA}" "$@"
