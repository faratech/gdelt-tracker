#!/bin/bash
# Install dependencies when a Claude Code cloud session starts.
set -euo pipefail
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR"
npm ci --no-audit --no-fund --loglevel=error
