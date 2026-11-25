#!/usr/bin/env bash
# ==============================================================================
# IGLOOcentralHUB — Automated Oracle Cloud Always Free VPS Provisioning Script
# Compatible with: Ubuntu 22.04 / 24.04 & Oracle Linux 8 / 9 (x86_64 & ARM64)
# ==============================================================================
set -euo pipefail

LOG_FILE="/var/log/igloo-setup.log"
exec > >(tee -a "$LOG_FILE") 2>&1

echo "[IGLOO-Setup] Starting Oracle Cloud Always Free VPS setup at $(date -u)..."

# 1. Configure 2GB Swap File (Essential for VM.Standard.E2.1.Micro 1GB RAM)
if ! swapon --show | grep -q '/swapfile'; then
  echo "[IGLOO-Setup] Creating 2GB /swapfile for 1GB RAM Micro instance stability..."
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  if ! grep -q '/swapfile' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
fi

# 2. Detect OS and Install Git, Curl, Node.js 22 LTS
if command -v apt-get >/dev/null 2>&1; then
  echo "[IGLOO-Setup] Detected Debian/Ubuntu. Installing packages..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y curl git ca-certificates gnupg iptables-persistent
  if ! command -v node >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  fi
  # Open Ubuntu iptables rules (Oracle images include restrictive INPUT rules by default)
  iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT || true
  iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT || true
  iptables -I INPUT 6 -m state --state NEW -p tcp --dport 9090 -j ACCEPT || true
  netfilter-persistent save || true
elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
  echo "[IGLOO-Setup] Detected Oracle Linux / RHEL. Installing packages..."
  PKG_MGR="dnf"
  command -v dnf >/dev/null 2>&1 || PKG_MGR="yum"
  $PKG_MGR install -y curl git ca-certificates
  if ! command -v node >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    $PKG_MGR install -y nodejs
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    firewall-cmd --permanent --add-port=80/tcp || true
    firewall-cmd --permanent --add-port=443/tcp || true
    firewall-cmd --permanent --add-port=9090/tcp || true
    firewall-cmd --reload || true
  fi
fi

echo "[IGLOO-Setup] Node version: $(node -v), NPM version: $(npm -v)"

# 3. Clone or Update IGLOOcentralHUB Repository
APP_DIR="/opt/igloo-central-hub"
if [ -d "$APP_DIR/.git" ]; then
  echo "[IGLOO-Setup] Updating existing repository in $APP_DIR..."
  git -C "$APP_DIR" fetch --all
  git -C "$APP_DIR" reset --hard origin/main
else
  echo "[IGLOO-Setup] Cloning Pr1vat8/IGLOOcentralHUB into $APP_DIR..."
  rm -rf "$APP_DIR"
  git clone https://github.com/Pr1vat8/IGLOOcentralHUB.git "$APP_DIR"
fi

# 4. Install Dependencies & Build TypeScript + Browser Bundle
cd "$APP_DIR"
npm install
npm run build

# 5. Create & Enable systemd Daemon Service (igloo-central-hub.service)
cat >/etc/systemd/system/igloo-central-hub.service <<'EOF'
[Unit]
Description=IGLOO Central Hub — Hybrid Low-Latency Remote Esports Production Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/igloo-central-hub
Environment=NODE_ENV=production
Environment=PORT=9090
ExecStart=/usr/bin/node /opt/igloo-central-hub/dist/standalone/dev-server.js
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable igloo-central-hub.service
systemctl restart igloo-central-hub.service

echo "[IGLOO-Setup] Setup complete! Service status:"
systemctl status igloo-central-hub.service --no-pager || true
