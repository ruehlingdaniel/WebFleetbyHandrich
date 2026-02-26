#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
#  WebFleet by Handrich – Debian Installer
#  Getestet auf: Debian 11 (Bullseye) · Debian 12 (Bookworm)
#  Ausführen als root:  bash install.sh
#  Nur App updaten:     bash install.sh --update
# ═══════════════════════════════════════════════════════════════════════════════
set -euo pipefail
export TERM="${TERM:-xterm}"   # Verhindert "TERM not set"-Fehler über SSH

# ── Farben ────────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'

ok()    { echo -e "  ${GREEN}✔${NC}  $*"; }
step()  { echo -e "\n${CYAN}${BOLD}▶  $*${NC}"; }
warn()  { echo -e "  ${YELLOW}!${NC}  $*"; }
err()   { echo -e "  ${RED}✘${NC}  $*"; exit 1; }
ask()   { echo -e "  ${YELLOW}?${NC}  $*"; }

# ── Vorbedingungen ────────────────────────────────────────────────────────────
[[ $EUID -ne 0 ]] && err "Bitte als root ausführen: sudo bash install.sh"
command -v apt-get &>/dev/null || err "Dieses Script benötigt ein Debian/Ubuntu-System."

UPDATE_ONLY=false
[[ "${1:-}" == "--update" ]] && UPDATE_ONLY=true

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ══════════════════════════════════════════════════════════════════════════════
#  BANNER
# ══════════════════════════════════════════════════════════════════════════════
clear 2>/dev/null || true
echo -e "${CYAN}${BOLD}"
cat << 'BANNER'
  ╔══════════════════════════════════════════════════════════╗
  ║   WebFleet by Handrich – Debian Installer               ║
  ║   Fahrzeugverfolgung · Aufträge · Geofencing            ║
  ╚══════════════════════════════════════════════════════════╝
BANNER
echo -e "${NC}"

# ══════════════════════════════════════════════════════════════════════════════
#  UPDATE-MODUS
# ══════════════════════════════════════════════════════════════════════════════
if [[ "$UPDATE_ONLY" == true ]]; then
  APP_DIR="/opt/webfleet"
  [[ ! -d "$APP_DIR" ]] && err "Installation nicht gefunden unter ${APP_DIR}. Bitte zuerst install.sh ohne --update ausführen."

  step "App-Code aktualisieren"
  rsync -a --delete \
    --exclude='.git' --exclude='node_modules' --exclude='data' \
    --exclude='.env'  --exclude='*.log' --exclude='.claude' \
    --exclude='install.sh' --exclude='deploy.sh' \
    "${SCRIPT_DIR}/" "${APP_DIR}/"

  cd "$APP_DIR"
  npm install --omit=dev --quiet
  ok "npm install abgeschlossen."

  # Oracle-Variablen in vorhandene .env ergänzen (falls noch nicht vorhanden)
  if [[ -f "${APP_DIR}/.env" ]]; then
    if ! grep -q "ORACLE_HOST" "${APP_DIR}/.env"; then
      if [[ -f "${SCRIPT_DIR}/.env" ]] && grep -q "ORACLE_HOST" "${SCRIPT_DIR}/.env"; then
        warn "Oracle-Variablen fehlen in ${APP_DIR}/.env – werden aus lokaler .env ergänzt."
        grep "^ORACLE_" "${SCRIPT_DIR}/.env" >> "${APP_DIR}/.env"
        ok "Oracle-Variablen ergänzt."
      else
        warn "Oracle-Variablen fehlen in ${APP_DIR}/.env"
        warn "Bitte manuell ergänzen:"
        warn "  ORACLE_HOST=  ORACLE_PORT=1521  ORACLE_SERVICE=  ORACLE_USER=  ORACLE_PASSWORD="
      fi
    fi
  fi

  if systemctl is-active --quiet webfleet 2>/dev/null; then
    systemctl restart webfleet
    sleep 2
    if systemctl is-active --quiet webfleet; then
      ok "Dienst neu gestartet."
    else
      warn "Service nicht aktiv – Logs: journalctl -u webfleet -n 30"
    fi
  elif command -v pm2 &>/dev/null && pm2 list | grep -q webfleet; then
    pm2 reload webfleet --update-env
    ok "PM2-Prozess neu geladen."
  else
    warn "Kein laufender Dienst gefunden. Bitte manuell starten."
  fi

  # Health-Check
  sleep 2
  if curl -sf "http://127.0.0.1:$(grep '^PORT=' "${APP_DIR}/.env" | cut -d= -f2 || echo 3333)/api/stats" >/dev/null 2>&1; then
    ok "API antwortet – Update erfolgreich."
  else
    warn "API antwortet nicht – Logs prüfen: journalctl -u webfleet -n 30"
  fi

  echo ""
  echo -e "  ${GREEN}${BOLD}Update abgeschlossen.${NC}"
  echo ""
  exit 0
fi

# ══════════════════════════════════════════════════════════════════════════════
#  KONFIGURATION ABFRAGEN
# ══════════════════════════════════════════════════════════════════════════════
step "Konfiguration"

# WebFleet-Zugangsdaten aus .env oder interaktiv
if [[ -f "${SCRIPT_DIR}/.env" ]]; then
  ok ".env gefunden – Zugangsdaten werden übernommen."
  USE_ENV_FILE=true
else
  warn ".env nicht gefunden – Zugangsdaten manuell eingeben."
  USE_ENV_FILE=false

  echo ""
  echo -e "  ${BOLD}── WebFleet ──────────────────────────────────────${NC}"
  ask "WebFleet Account:"
  read -r WF_ACCOUNT
  ask "WebFleet Benutzername:"
  read -r WF_USER
  ask "WebFleet Passwort:"
  read -rs WF_PASS; echo ""
  ask "WebFleet API-Key:"
  read -r WF_APIKEY

  echo ""
  echo -e "  ${BOLD}── Oracle / KLS ──────────────────────────────────${NC}"
  ask "Oracle Host/IP (leer = KLS deaktivieren):"
  read -r ORA_HOST
  if [[ -n "$ORA_HOST" ]]; then
    ask "Oracle Port [1521]:"
    read -r ORA_PORT_INPUT
    ORA_PORT="${ORA_PORT_INPUT:-1521}"
    ask "Oracle Service Name (SID):"
    read -r ORA_SERVICE
    ask "Oracle Benutzername:"
    read -r ORA_USER
    ask "Oracle Passwort:"
    read -rs ORA_PASS; echo ""
    ask "Oracle Poll-Interval in ms [120000]:"
    read -r ORA_POLL_INPUT
    ORA_POLL="${ORA_POLL_INPUT:-120000}"
    ORA_ENABLED=true
  else
    ORA_ENABLED=false
    warn "Oracle/KLS wird nicht konfiguriert."
  fi
fi

# Port
ask "App-Port [3333]:"
read -r APP_PORT_INPUT
APP_PORT="${APP_PORT_INPUT:-3333}"

# Nginx
ask "Nginx als Reverse Proxy installieren? (y/N):"
read -r NGINX_CHOICE
NGINX_ENABLED=false
NGINX_DOMAIN=""
if [[ "${NGINX_CHOICE,,}" == "y" ]]; then
  NGINX_ENABLED=true
  ask "Domain/Hostname für Nginx (leer = nur IP):"
  read -r NGINX_DOMAIN
fi

# Prozessmanager
ask "Prozessmanager wählen: [1] systemd (empfohlen)  [2] PM2 [1]:"
read -r PM_CHOICE
USE_SYSTEMD=true
[[ "${PM_CHOICE}" == "2" ]] && USE_SYSTEMD=false

APP_DIR="/opt/webfleet"
APP_USER="webfleet"

echo ""
echo -e "  ${BOLD}Zusammenfassung:${NC}"
echo -e "    Verzeichnis:    ${APP_DIR}"
echo -e "    Port:           ${APP_PORT}"
echo -e "    Prozessmanager: $( [[ "$USE_SYSTEMD" == true ]] && echo 'systemd' || echo 'PM2' )"
echo -e "    Nginx:          $( [[ "$NGINX_ENABLED" == true ]] && echo "ja (${NGINX_DOMAIN:-IP})" || echo 'nein' )"
if [[ "$USE_ENV_FILE" == false ]]; then
  echo -e "    Oracle/KLS:     $( [[ "${ORA_ENABLED:-false}" == true ]] && echo "ja (${ORA_HOST}:${ORA_PORT:-1521}/${ORA_SERVICE:-?})" || echo 'nicht konfiguriert' )"
fi
echo ""
ask "Installation starten? (J/n):"
read -r CONFIRM
[[ "${CONFIRM,,}" == "n" ]] && echo "Abgebrochen." && exit 0

# ══════════════════════════════════════════════════════════════════════════════
#  SYSTEM AKTUALISIEREN
# ══════════════════════════════════════════════════════════════════════════════
step "System aktualisieren"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -qq
ok "System aktuell."

# ══════════════════════════════════════════════════════════════════════════════
#  PAKETE
# ══════════════════════════════════════════════════════════════════════════════
step "Pakete installieren"
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
  curl ca-certificates gnupg2 build-essential python3 \
  procps rsync logrotate ufw

[[ "$NGINX_ENABLED" == true ]] && \
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx certbot python3-certbot-nginx

ok "Pakete installiert."

# ══════════════════════════════════════════════════════════════════════════════
#  NODE.JS 22 LTS
# ══════════════════════════════════════════════════════════════════════════════
step "Node.js 22 LTS installieren"
if node --version 2>/dev/null | grep -q "^v2[2-9]\|^v[3-9][0-9]"; then
  ok "Node.js $(node --version) bereits vorhanden."
else
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1
  apt-get install -y -qq nodejs
  ok "Node.js $(node --version) installiert."
fi

# ══════════════════════════════════════════════════════════════════════════════
#  SYSTEM-USER
# ══════════════════════════════════════════════════════════════════════════════
step "System-User '${APP_USER}' anlegen"
if id "$APP_USER" &>/dev/null; then
  ok "User '${APP_USER}' existiert bereits."
else
  useradd --system --no-create-home --shell /usr/sbin/nologin "$APP_USER"
  ok "User '${APP_USER}' angelegt."
fi

# ══════════════════════════════════════════════════════════════════════════════
#  APP-VERZEICHNIS & CODE
# ══════════════════════════════════════════════════════════════════════════════
step "App-Dateien installieren"
mkdir -p "${APP_DIR}/data"

rsync -a --delete \
  --exclude='.git' --exclude='node_modules' --exclude='data' \
  --exclude='.env'  --exclude='*.log' --exclude='.claude' \
  --exclude='install.sh' --exclude='deploy.sh' \
  "${SCRIPT_DIR}/" "${APP_DIR}/"

ok "Dateien nach ${APP_DIR} kopiert."

# ── .env schreiben ────────────────────────────────────────────────────────────
if [[ "$USE_ENV_FILE" == true ]]; then
  cp "${SCRIPT_DIR}/.env" "${APP_DIR}/.env"
  # Port aus Benutzereingabe überschreiben
  sed -i "s/^PORT=.*/PORT=${APP_PORT}/" "${APP_DIR}/.env"
else
  {
    echo "WEBFLEET_ACCOUNT=${WF_ACCOUNT}"
    echo "WEBFLEET_USERNAME=${WF_USER}"
    echo "WEBFLEET_PASSWORD=${WF_PASS}"
    echo "WEBFLEET_APIKEY=${WF_APIKEY}"
    echo "PORT=${APP_PORT}"
    echo "POLL_INTERVAL_VEHICLES=60000"
    echo "POLL_INTERVAL_ORDERS=30000"
    echo "GEOFENCE_RADIUS=300"
    if [[ "${ORA_ENABLED:-false}" == true ]]; then
      echo ""
      echo "ORACLE_HOST=${ORA_HOST}"
      echo "ORACLE_PORT=${ORA_PORT}"
      echo "ORACLE_SERVICE=${ORA_SERVICE}"
      echo "ORACLE_USER=${ORA_USER}"
      echo "ORACLE_PASSWORD=\"${ORA_PASS}\""
      echo "ORACLE_POLL_INTERVAL=${ORA_POLL}"
    fi
  } > "${APP_DIR}/.env"
fi
chmod 600 "${APP_DIR}/.env"
ok ".env konfiguriert."

# ── npm install ───────────────────────────────────────────────────────────────
cd "${APP_DIR}"
npm install --omit=dev --quiet
ok "npm install abgeschlossen."

# ── Berechtigungen ────────────────────────────────────────────────────────────
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"
chmod 750 "${APP_DIR}"
chmod 700 "${APP_DIR}/data"
ok "Berechtigungen gesetzt."

# ══════════════════════════════════════════════════════════════════════════════
#  PROZESSMANAGER
# ══════════════════════════════════════════════════════════════════════════════
if [[ "$USE_SYSTEMD" == true ]]; then
  # ── systemd Unit ─────────────────────────────────────────────────────────
  step "systemd-Service einrichten"
  cat > /etc/systemd/system/webfleet.service << UNITEOF
[Unit]
Description=WebFleet by Handrich
Documentation=https://github.com/handrich/webfleet-tracker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=10
StandardOutput=journal
StandardError=journal
SyslogIdentifier=webfleet

# Sicherheits-Härtung
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=${APP_DIR}/data
ProtectHome=true

[Install]
WantedBy=multi-user.target
UNITEOF

  systemctl daemon-reload
  systemctl enable webfleet
  systemctl start  webfleet
  sleep 2

  if systemctl is-active --quiet webfleet; then
    ok "webfleet.service läuft und ist für Autostart aktiviert."
  else
    warn "Service gestartet, aber Status unbekannt – prüfen: journalctl -u webfleet -n 30"
  fi

else
  # ── PM2 ──────────────────────────────────────────────────────────────────
  step "PM2 einrichten"
  npm install -g pm2 --quiet
  ok "PM2 $(pm2 --version) installiert."

  cat > "${APP_DIR}/ecosystem.config.js" << 'PM2EOF'
module.exports = {
  apps: [{
    name:        'webfleet',
    script:      'server.js',
    cwd:         'APP_DIR_PLACEHOLDER',
    instances:   1,
    autorestart: true,
    watch:       false,
    max_memory_restart: '256M',
    env: { NODE_ENV: 'production' },
    error_file: '/var/log/webfleet-error.log',
    out_file:   '/var/log/webfleet-out.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss'
  }]
};
PM2EOF
  sed -i "s|APP_DIR_PLACEHOLDER|${APP_DIR}|g" "${APP_DIR}/ecosystem.config.js"

  pm2 start "${APP_DIR}/ecosystem.config.js"
  env PATH=$PATH:/usr/bin pm2 startup systemd -u root --hp /root 2>/dev/null | tail -1 | bash || true
  pm2 save --force >/dev/null
  ok "PM2 läuft mit Autostart via systemd."
fi

# ══════════════════════════════════════════════════════════════════════════════
#  NGINX (optional)
# ══════════════════════════════════════════════════════════════════════════════
if [[ "$NGINX_ENABLED" == true ]]; then
  step "Nginx Reverse Proxy konfigurieren"
  VHOST="${NGINX_DOMAIN:-_}"

  cat > /etc/nginx/sites-available/webfleet << NGEOF
server {
    listen 80;
    server_name ${VHOST};

    # WebSocket + HTTP Proxy
    location / {
        proxy_pass         http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header   Upgrade \$http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host \$host;
        proxy_set_header   X-Real-IP \$remote_addr;
        proxy_set_header   X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
NGEOF

  # Standard-Site entfernen (auch aus conf.d falls vorhanden)
  rm -f /etc/nginx/sites-enabled/default
  rm -f /etc/nginx/conf.d/default.conf
  ln -sf /etc/nginx/sites-available/webfleet /etc/nginx/sites-enabled/webfleet

  nginx -t
  systemctl enable nginx
  systemctl restart nginx   # Muss explizit neu starten – enable --now restartet nicht bei laufendem nginx
  sleep 1
  ok "Nginx konfiguriert und neu gestartet."

  if [[ -n "$NGINX_DOMAIN" ]]; then
    echo ""
    warn "SSL-Zertifikat (optional):"
    warn "  certbot --nginx -d ${NGINX_DOMAIN}"
  fi
fi

# ══════════════════════════════════════════════════════════════════════════════
#  UFW FIREWALL
# ══════════════════════════════════════════════════════════════════════════════
step "Firewall (UFW) konfigurieren"
ufw --force reset   >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow ssh        >/dev/null
ufw allow 80/tcp     >/dev/null
ufw allow 443/tcp    >/dev/null
# App-Port nur freigeben wenn kein Nginx vorgeschaltet
if [[ "$NGINX_ENABLED" == false ]]; then
  ufw allow "${APP_PORT}/tcp" >/dev/null
fi
ufw --force enable >/dev/null
ok "UFW aktiv."

# ══════════════════════════════════════════════════════════════════════════════
#  LOG-ROTATION
# ══════════════════════════════════════════════════════════════════════════════
cat > /etc/logrotate.d/webfleet << 'LOGEOF'
/var/log/webfleet-*.log {
    daily
    rotate 14
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
LOGEOF
ok "Log-Rotation konfiguriert (14 Tage)."

# ══════════════════════════════════════════════════════════════════════════════
#  ABSCHLUSS
# ══════════════════════════════════════════════════════════════════════════════
SERVER_IP=$(hostname -I | awk '{print $1}')

echo ""
echo -e "${GREEN}${BOLD}╔══════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}${BOLD}║        Installation erfolgreich abgeschlossen!           ║${NC}"
echo -e "${GREEN}${BOLD}╚══════════════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "  ${BOLD}App-Verzeichnis:${NC}  ${APP_DIR}"
echo -e "  ${BOLD}Datenbank:${NC}        ${APP_DIR}/data/webfleet.db"
echo -e "  ${BOLD}Konfiguration:${NC}    ${APP_DIR}/.env"
echo -e "  ${BOLD}Logs:${NC}             journalctl -u webfleet -f"
echo ""

if [[ "$NGINX_ENABLED" == true ]]; then
  if [[ -n "$NGINX_DOMAIN" ]]; then
    echo -e "  ${GREEN}${BOLD}Erreichbar unter:${NC}  http://${NGINX_DOMAIN}"
  else
    echo -e "  ${GREEN}${BOLD}Erreichbar unter:${NC}  http://${SERVER_IP}"
  fi
else
  echo -e "  ${GREEN}${BOLD}Erreichbar unter:${NC}  http://${SERVER_IP}:${APP_PORT}"
fi

echo ""
echo -e "  ${BOLD}Dienst verwalten:${NC}"
if [[ "$USE_SYSTEMD" == true ]]; then
  echo -e "    systemctl status  webfleet   # Status"
  echo -e "    systemctl restart webfleet   # Neustart"
  echo -e "    systemctl stop    webfleet   # Stoppen"
  echo -e "    journalctl -u webfleet -f    # Live-Logs"
else
  echo -e "    pm2 status                   # Status"
  echo -e "    pm2 restart webfleet         # Neustart"
  echo -e "    pm2 logs webfleet            # Live-Logs"
fi
echo ""
echo -e "  ${BOLD}App aktualisieren:${NC}"
echo -e "    bash install.sh --update"
echo ""

# Schnelltest
sleep 2
if curl -sf "http://127.0.0.1:${APP_PORT}/api/stats" >/dev/null 2>&1; then
  ok "API antwortet – alles läuft."
  # Nginx jetzt nochmals neu laden, damit Upstream sicher erreichbar ist
  [[ "$NGINX_ENABLED" == true ]] && systemctl reload nginx 2>/dev/null || true
else
  warn "API antwortet noch nicht – kurz warten oder Logs prüfen."
  warn "  journalctl -u webfleet -n 30"
fi
echo ""
