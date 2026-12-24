#!/usr/bin/env bash
# NewsDesk 24: one-step install on any Linux PC or server.
#
#   git clone https://github.com/adamu3k/NewsDesk-24.git && cd NewsDesk-24 && ./install.sh
#
# Bring back an old site from a backup file:
#   ./install.sh --restore /path/to/newsdesk24-backup.tar.gz
#
# Safe to run again: it keeps your existing .env and data.
set -euo pipefail
cd "$(dirname "$0")"

RESTORE=""
if [ "${1:-}" = "--restore" ]; then RESTORE="${2:-}"; [ -f "$RESTORE" ] || { echo "Backup file not found: $RESTORE"; exit 1; }; fi

say() { printf '\n\033[1;31m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
ask() { local q="$1" d="${2:-}" a; read -r -p "$q${d:+ [$d]}: " a </dev/tty || true; echo "${a:-$d}"; }
SUDO=""; [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null && SUDO="sudo"

# 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker (needs internet and your password)"
  curl -fsSL https://get.docker.com | $SUDO sh
  $SUDO usermod -aG docker "$USER" 2>/dev/null || true
fi
DOCKER="docker"; docker info >/dev/null 2>&1 || DOCKER="$SUDO docker"
$DOCKER compose version >/dev/null 2>&1 || { echo "Docker Compose v2 is missing. Install the docker-compose-plugin package, then run this again."; exit 1; }

# 2. Settings (.env)
if [ ! -f .env ]; then
  say "A few questions (press Enter to accept the suggestion)"
  rnd() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
  IP=$(hostname -I 2>/dev/null | awk '{print $1}'); IP=${IP:-localhost}
  PORT=$(ask "Port for the website on this PC" "3000")
  URL=$(ask "Public address of the site (your domain, or this PC's address)" "http://$IP:$PORT")
  EMAIL=$(ask "Admin email" "admin@example.com")
  PASS=$(ask "Admin password (10+ characters; leave empty to generate one)" "")
  [ -z "$PASS" ] && PASS=$(rnd | head -c 16) && GEN_PASS=1
  OLLAMA=$(ask "Address of your Ollama AI machine (empty = set later)" "http://192.168.100.110:11434")
  cp .env.example .env
  set_env() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
  set_env PUBLIC_URL "${URL%/}"
  set_env SESSION_SECRET "$(rnd)"
  set_env POSTGRES_PASSWORD "$(rnd)"
  set_env N8N_API_KEY "$(rnd | head -c 40)"
  set_env ADMIN_EMAIL "$EMAIL"
  set_env ADMIN_PASSWORD "$PASS"
  set_env APP_PORT "$PORT"
  if [ -n "$OLLAMA" ]; then set_env AI_PROVIDER ollama; set_env OLLAMA_URL "$OLLAMA"; fi
  case "$URL" in https://*) ;; *) set_env COOKIE_SECURE false ;; esac
  chmod 600 .env
else
  say "Keeping your existing .env"
fi
PORT=$(grep -E '^APP_PORT=' .env | cut -d= -f2); PORT=${PORT:-3000}

# 3. Open the website port on this PC (only when not run by Coolify)
cat > docker-compose.override.yml <<EOF
# Written by install.sh. Makes the site reachable on this PC at port $PORT.
services:
  app:
    ports:
      - "$PORT:3000"
    environment:
      COOKIE_SECURE: \${COOKIE_SECURE:-true}
EOF

# 4. Start
say "Building and starting NewsDesk 24 (first time takes a few minutes)"
$DOCKER compose up -d --build

say "Waiting for the site to answer"
for i in $(seq 1 60); do
  if $DOCKER compose exec -T app wget -qO- http://127.0.0.1:3000/health >/dev/null 2>&1; then break; fi
  sleep 3
done

# 5. Restore, if asked
if [ -n "$RESTORE" ]; then
  say "Restoring $RESTORE"
  $DOCKER compose cp "$RESTORE" app:/data/backups/restore.tar.gz
  $DOCKER compose exec -T app node src/backup-cli.js restore /data/backups/restore.tar.gz
  $DOCKER compose restart app
fi

URL=$(grep -E '^PUBLIC_URL=' .env | cut -d= -f2-)
say "Done"
echo "  Website:        $URL"
echo "  Control centre: $URL/admin"
echo "  Phone app:      $URL/admin/app"
if [ -n "$RESTORE" ]; then
  echo "  Sign in with an account from your backup."
else
  echo "  Admin email:    $(grep -E '^ADMIN_EMAIL=' .env | cut -d= -f2)"
  [ "${GEN_PASS:-0}" = 1 ] && echo "  Admin password: $(grep -E '^ADMIN_PASSWORD=' .env | cut -d= -f2)   (change it after signing in)"
fi
echo
echo "  Update later:   git pull && ./install.sh"
echo "  Back up now:    $DOCKER compose exec app node src/backup-cli.js backup"
