#!/usr/bin/env bash
# Start the editor (project service + AI service + Vite on 4317) inside WSL; used by launch configs on Windows.
export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.." || exit 1
exec pnpm dev
