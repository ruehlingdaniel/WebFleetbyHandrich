#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
#  WebFleet by Handrich – Remote-Deploy (lokal auf dem Mac ausführen)
#  Überträgt den aktuellen Code auf den Debian-Server und startet die App neu.
#
#  Erstmaliger Aufruf:  bash push.sh
#  Mit gespeichertem Server: bash push.sh              (liest .push-target)
#  Anderen Server:           bash push.sh root@1.2.3.4
# ═══════════════════════════════════════════════════════════════════════════════
set -euo pipefail

# ── Farben ────────────────────────────────────────────────────────────────────
GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'
BOLD='\033[1m'; NC='\033[0m'
ok()   { echo -e "  ${GREEN}✔${NC}  $*"; }
step() { echo -e "\n${CYAN}${BOLD}▶  $*${NC}"; }
warn() { echo -e "  ${YELLOW}!${NC}  $*"; }

# ── Verzeichnis dieses Scripts ────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_FILE="${SCRIPT_DIR}/.push-target"
REMOTE_DIR="/opt/webfleet"

# ── Ziel-Server ermitteln ─────────────────────────────────────────────────────
if [[ -n "${1:-}" ]]; then
  TARGET="$1"
elif [[ -f "$TARGET_FILE" ]]; then
  TARGET="$(cat "$TARGET_FILE")"
  echo -e "  Ziel-Server: ${BOLD}${TARGET}${NC}  (aus .push-target)"
else
  echo -e "  ${YELLOW}?${NC}  Server-Adresse (z.B. root@192.168.1.100):"
  read -r TARGET
  [[ -z "$TARGET" ]] && echo "Abgebrochen." && exit 0
fi

# Benutzer:Host trennen
SSH_USER="${TARGET%%@*}"
SSH_HOST="${TARGET##*@}"
[[ "$SSH_USER" == "$SSH_HOST" ]] && SSH_USER="root"   # kein @-Zeichen → root

# Ziel speichern
echo "${TARGET}" > "$TARGET_FILE"

# ── Banner ────────────────────────────────────────────────────────────────────
echo ""
echo -e "${CYAN}${BOLD}  WebFleet by Handrich – Remote-Deploy${NC}"
echo -e "  Server: ${BOLD}${TARGET}${NC}"
echo -e "  Ziel:   ${BOLD}${REMOTE_DIR}${NC}"
echo ""

# ── Verbindung prüfen ─────────────────────────────────────────────────────────
step "SSH-Verbindung prüfen"
if ! ssh -o ConnectTimeout=5 -o BatchMode=yes "${TARGET}" "true" 2>/dev/null; then
  echo ""
  warn "SSH-Verbindung fehlgeschlagen. Tipps:"
  warn "  • SSH-Key hinterlegt?  ssh-copy-id ${TARGET}"
  warn "  • Server erreichbar?   ping ${SSH_HOST}"
  exit 1
fi
ok "Verbunden mit ${SSH_HOST}."

# ── Code synchronisieren ──────────────────────────────────────────────────────
step "Code übertragen (rsync)"
rsync -az --delete \
  --exclude='.git' \
  --exclude='node_modules' \
  --exclude='data' \
  --exclude='.env' \
  --exclude='*.log' \
  --exclude='.claude' \
  --exclude='.push-target' \
  --exclude='push.sh' \
  -e ssh \
  "${SCRIPT_DIR}/" "${TARGET}:${REMOTE_DIR}/"

ok "Dateien synchronisiert."

# ── Oracle-Variablen in Server-.env ergänzen ──────────────────────────────────
step "Oracle-Variablen prüfen"
LOCAL_ENV="${SCRIPT_DIR}/.env"

if [[ -f "$LOCAL_ENV" ]]; then
  # Lese lokale Oracle-Werte (Quotes entfernen)
  _read_var() { grep -E "^$1=" "$LOCAL_ENV" | head -1 | cut -d= -f2- | tr -d '"'"'"; }
  ORA_HOST=$(_read_var ORACLE_HOST)
  ORA_PORT=$(_read_var ORACLE_PORT)
  ORA_SERVICE=$(_read_var ORACLE_SERVICE)
  ORA_USER=$(_read_var ORACLE_USER)
  ORA_PW=$(grep -E '^ORACLE_PASSWORD=' "$LOCAL_ENV" | head -1 | sed 's/^ORACLE_PASSWORD=//')
  ORA_POLL=$(_read_var ORACLE_POLL_INTERVAL)

  if [[ -n "$ORA_HOST" ]]; then
    ssh "${TARGET}" bash -s -- \
      "$REMOTE_DIR" "$ORA_HOST" "$ORA_PORT" "$ORA_SERVICE" "$ORA_USER" "$ORA_PW" "${ORA_POLL:-120000}" \
      << 'ORAEOF'
RDIR="$1"; HOST="$2"; PORT="$3"; SVC="$4"; USR="$5"; PW="$6"; POLL="$7"
ENV_FILE="${RDIR}/.env"
touch "$ENV_FILE"
append_if_missing() {
  local key="$1" val="$2"
  if ! grep -q "^${key}=" "$ENV_FILE" 2>/dev/null; then
    echo "${key}=${val}" >> "$ENV_FILE"
    echo "  + ${key} hinzugefügt"
  else
    echo "  ✓ ${key} bereits vorhanden"
  fi
}
append_if_missing ORACLE_HOST     "$HOST"
append_if_missing ORACLE_PORT     "$PORT"
append_if_missing ORACLE_SERVICE  "$SVC"
append_if_missing ORACLE_USER     "$USR"
append_if_missing ORACLE_PASSWORD "$PW"
append_if_missing ORACLE_POLL_INTERVAL "$POLL"
chmod 600 "$ENV_FILE"
ORAEOF
    ok "Oracle-Variablen geprüft."
  else
    warn "Keine ORACLE_HOST in lokaler .env – überspringe."
  fi
else
  warn "Keine lokale .env – Oracle-Variablen auf Server manuell prüfen."
fi

# ── npm install auf dem Server ────────────────────────────────────────────────
step "npm install (Produktion)"
ssh "${TARGET}" "cd ${REMOTE_DIR} && npm install --omit=dev --quiet"
ok "Abhängigkeiten installiert."

# ── Dienst neu starten ────────────────────────────────────────────────────────
step "Dienst neu starten"
ssh "${TARGET}" bash << 'REMOTEOF'
if systemctl is-active --quiet webfleet 2>/dev/null; then
  systemctl restart webfleet
  sleep 2
  if systemctl is-active --quiet webfleet; then
    echo "  systemd: webfleet.service läuft."
  else
    echo "  WARNUNG: Service nicht aktiv – Logs: journalctl -u webfleet -n 30"
  fi
elif command -v pm2 &>/dev/null && pm2 list 2>/dev/null | grep -q webfleet; then
  pm2 reload webfleet --update-env
  echo "  PM2: webfleet neu geladen."
else
  echo "  WARNUNG: Kein laufender Dienst gefunden."
  echo "  Erstinstallation mit:  bash /tmp/install.sh"
fi
REMOTEOF

ok "Dienst neu gestartet."

# ── Erreichbarkeit prüfen ─────────────────────────────────────────────────────
step "App-Status prüfen"
sleep 1
if ssh "${TARGET}" "curl -sf http://127.0.0.1:3333/api/stats" >/dev/null 2>&1; then
  SERVER_IP=$(ssh "${TARGET}" "hostname -I | awk '{print \$1}'" 2>/dev/null || echo "$SSH_HOST")
  ok "API antwortet."
  echo ""
  echo -e "  ${GREEN}${BOLD}Erreichbar unter:${NC}  http://${SERVER_IP}"
  echo -e "                     http://${SERVER_IP}:3333 (direkt)"
else
  warn "API antwortet nicht – Logs prüfen:"
  warn "  ssh ${TARGET} 'journalctl -u webfleet -n 30'"
fi

echo ""
echo -e "  ${BOLD}Nützliche Befehle:${NC}"
echo -e "    ssh ${TARGET} 'journalctl -u webfleet -f'    # Live-Logs"
echo -e "    ssh ${TARGET} 'systemctl status webfleet'    # Status"
echo -e "    bash push.sh                                  # Erneut deployen"
echo ""
