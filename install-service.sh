#!/bin/sh
# Install Kantahan as a systemd service so it starts automatically on boot.
# Usage (from the kantahan folder):  sudo sh install-service.sh
# Remove later with:                 sudo systemctl disable --now kantahan && sudo rm /etc/systemd/system/kantahan.service
set -e
if [ "$(id -u)" -ne 0 ]; then echo "Run with sudo: sudo sh install-service.sh"; exit 1; fi
DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then echo "Node.js 18+ is required (or use Docker: docker compose up -d --build)."; exit 1; fi
MAJOR=$("$NODE" -p 'process.versions.node.split(".")[0]')
if [ "$MAJOR" -lt 18 ]; then echo "Node.js $("$NODE" -v) is too old; need 18+ (or use Docker)."; exit 1; fi
RUN_AS="${SUDO_USER:-root}"
PORT="${PORT:-8080}"
chown -R "$RUN_AS" "$DIR/data" "$DIR/media" 2>/dev/null || true

cat > /etc/systemd/system/kantahan.service <<EOF
[Unit]
Description=Kantahan home karaoke
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$DIR
ExecStart=$NODE $DIR/server.js
Restart=always
RestartSec=3
User=$RUN_AS
Environment=PORT=$PORT

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now kantahan
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then ufw allow "$PORT"/tcp >/dev/null && echo "Opened port $PORT in ufw."; fi
IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo ""
echo "Kantahan is running and will start on every boot."
echo "  Phones / PCs:  http://${IP:-<server-ip>}:$PORT"
echo "  TV screen:     http://${IP:-<server-ip>}:$PORT/tv"
echo "  Logs:          journalctl -u kantahan -f"
