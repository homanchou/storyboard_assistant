#!/usr/bin/env bash
# Start the editor WITHOUT the image AI service (project service + Vite on 4317), inside WSL: leaves the GPU free for
# Ollama, which the 3D set page's "Change with AI" uses.
export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.." || exit 1
exec node_modules/.bin/concurrently --kill-others --names service,web "pnpm service" "pnpm dev:browser"
