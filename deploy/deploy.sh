#!/usr/bin/env bash
# Publica o Hotfix na VPS: envia os arquivos, reconstrói a imagem e confere.
#   ./deploy/deploy.sh
# O .env e o banco (volume "dados") ficam só no servidor e não são tocados.
set -euo pipefail
cd "$(dirname "$0")/.."

REMOTE=vps
DIR=apps/hotfix

rsync -az --delete \
  --exclude .env --exclude data --exclude .git --exclude .claude \
  --exclude node_modules --exclude '._*' --exclude .DS_Store \
  ./ "$REMOTE:$DIR/"

# Primeira vez: cria o .env com o segredo de sessão, gerado lá e nunca exibido.
ssh "$REMOTE" "cd $DIR && { test -f .env || (umask 077 && printf 'SESSION_SECRET=%s\n' \"\$(openssl rand -hex 32)\" > .env); } && docker compose up -d --build"

ssh "$REMOTE" "for i in \$(seq 1 30); do curl -fsS http://127.0.0.1:3040/api/me >/dev/null 2>&1 && { echo 'Hotfix respondendo na porta 3040.'; exit 0; }; sleep 1; done; echo 'O Hotfix não respondeu:'; cd $DIR && docker compose logs --tail 40; exit 1"
