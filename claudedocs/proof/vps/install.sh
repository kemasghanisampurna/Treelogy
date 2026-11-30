#!/bin/bash
# Pasang/perbarui treelogy-proof-sync di VPS. Idempoten.
#   rsync -a claudedocs/proof/daily-sync.mjs claudedocs/proof/vps claudedocs/klaviyo-reviews/sync-metafields.mjs treelogy-vps:/tmp/treelogy-proof-src/
#   ssh treelogy-vps 'sudo bash /tmp/treelogy-proof-src/vps/install.sh'
set -euo pipefail
SRC=$(cd "$(dirname "$0")/.." && pwd)
APP=/opt/treelogy-proof-sync
ENVF=/etc/treelogy-proof-sync/env

id treelogyproof >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin treelogyproof

install -d -m 0755 "$APP/proof" "$APP/klaviyo-reviews"
install -m 0644 "$SRC/daily-sync.mjs" "$APP/proof/daily-sync.mjs"
install -m 0644 "$SRC/sync-metafields.mjs" "$APP/klaviyo-reviews/sync-metafields.mjs"

# Env dibangun dari env layanan wa-popup-sync (kunci Shopify & Klaviyo yang
# sama, plus Telegram). Hanya dibuat bila belum ada; nilai tidak pernah dicetak.
if [ ! -f "$ENVF" ]; then
  SRCENV=/etc/treelogy-wa-popup-sync/env
  get() { grep -E "^$1=" "$SRCENV" | head -1 | cut -d= -f2-; }
  install -d -m 0750 -o root -g treelogyproof /etc/treelogy-proof-sync
  umask 027
  {
    echo "ADMIN_API_KEY=$(get SHOPIFY_ADMIN_TOKEN)"
    echo "KLAVIYO_PRIVATE_API_KEY=$(get KLAVIYO_PRIVATE_API_KEY)"
    echo "TELEGRAM_BOT=$(get TELEGRAM_BOT)"
    echo "TELEGRAM_CHAT_ID=$(get TELEGRAM_CHAT_ID)"
  } > "$ENVF"
  chown root:treelogyproof "$ENVF"; chmod 0640 "$ENVF"
fi

install -m 0644 "$SRC/vps/treelogy-proof-sync.service" /etc/systemd/system/
install -m 0644 "$SRC/vps/treelogy-proof-sync.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now treelogy-proof-sync.timer
echo "terpasang. log: journalctl -u treelogy-proof-sync -n 50"
