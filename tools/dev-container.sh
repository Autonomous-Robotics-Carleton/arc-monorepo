#!/usr/bin/env bash
# Runs a command in the dev container image from the host, the way CI's dev-container job runs the
# firmware and ROS targets (.github/workflows/ci-and-publish.yml): the repo mounted at
# /workspaces/arc-monorepo, which is also the working directory.
#
#   tools/dev-container.sh npx nx test ros
#   tools/dev-container.sh npx nx affected -t check build test --exclude='*,!tag:env:dev-container'
#   tools/dev-container.sh bash          # a shell in the container
#
# Uses the host's node_modules (run pnpm install first), so the host must be Linux x64 (or WSL).
# ARC_DEV_IMAGE picks another image; the default is main's, which CI publishes as :latest.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
image="${ARC_DEV_IMAGE:-ghcr.io/autonomous-robotics-carleton/arc-dev:latest}"

args=(--rm --platform linux/amd64 -e NX_DAEMON=false)
# Rootless Docker maps the container's root to your own user (AGENTS.md, Gotchas). Otherwise the
# image's own user (uid 1000) writes the files, as in devcontainer.json; if your uid isn't 1000, run
# as your uid and gid so the files stay yours.
if docker info -f '{{.SecurityOptions}}' 2>/dev/null | grep -q rootless; then args+=(--user root)
elif [ "$(id -u)" != 1000 ]; then args+=(--user "$(id -u):$(id -g)"); fi
if [ -t 0 ] && [ -t 1 ]; then args+=(-it); fi

exec docker run "${args[@]}" -v "$root:/workspaces/arc-monorepo" -w /workspaces/arc-monorepo "$image" "$@"
