#!/bin/bash
# Installs dependencies so `bun test` and `bun run typecheck` work in
# Claude Code cloud sessions.
set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}"

# Idempotent: a no-op when node_modules already matches bun.lock.
bun install --frozen-lockfile
