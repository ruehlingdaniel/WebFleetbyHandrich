#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════════
//  WebFleet by Handrich – Einrichtungsassistent
//  Ausführen:  node setup.js
//  Erstellt eine .env-Datei mit allen notwendigen Zugangsdaten.
// ═══════════════════════════════════════════════════════════════════════════════
'use strict';

const readline = require('readline');
const fs       = require('fs');
const path     = require('path');

const ENV_FILE = path.join(__dirname, '.env');

// ── Farb-Codes ────────────────────────────────────────────────────────────────
const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  cyan:   '\x1b[36m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  dim:    '\x1b[2m',
};

const ok   = (m) => console.log(`  ${C.green}✔${C.reset}  ${m}`);
const warn = (m) => console.log(`  ${C.yellow}!${C.reset}  ${m}`);
const err  = (m) => { console.log(`  ${C.red}✘${C.reset}  ${m}`); process.exit(1); };
const h1   = (m) => console.log(`\n${C.cyan}${C.bold}▶  ${m}${C.reset}`);
const sep  = (m) => console.log(`\n  ${C.bold}── ${m} ─${'─'.repeat(Math.max(0, 44 - m.length))}${C.reset}`);

// ── readline-Interface ────────────────────────────────────────────────────────
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function ask(question, defaultVal = '', secret = false) {
  return new Promise((resolve) => {
    const hint = defaultVal ? ` ${C.dim}[${defaultVal}]${C.reset}` : '';
    const prompt = `  ${C.yellow}?${C.reset}  ${question}${hint}: `;

    if (secret) {
      // Passwort: Eingabe nicht anzeigen
      process.stdout.write(prompt);
      let input = '';
      const onData = (char) => {
        char = char + '';
        if (char === '\n' || char === '\r' || char === '\u0004') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(input || defaultVal);
        } else if (char === '\u0003') {
          process.exit(1);
        } else if (char === '\u007f') {
          if (input.length > 0) { input = input.slice(0, -1); }
        } else {
          input += char;
        }
      };
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', onData);
    } else {
      rl.question(prompt, (answer) => {
        resolve(answer.trim() || defaultVal);
      });
    }
  });
}

// ── Banner ─────────────────────────────────────────────────────────────────────
function banner() {
  console.clear();
  console.log(`\n${C.cyan}${C.bold}`);
  console.log('  ╔══════════════════════════════════════════════════════════╗');
  console.log('  ║   WebFleet by Handrich – Einrichtungsassistent          ║');
  console.log('  ║   Fahrzeugverfolgung · Aufträge · Geofencing            ║');
  console.log(`  ╚══════════════════════════════════════════════════════════╝${C.reset}`);
  console.log();
}

// ── Bestehende .env einlesen ───────────────────────────────────────────────────
function loadExisting() {
  if (!fs.existsSync(ENV_FILE)) return {};
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n');
  const map = {};
  for (const line of lines) {
    const m = line.match(/^([A-Z_]+)\s*=\s*"?([^"#\n]*)"?/);
    if (m) map[m[1]] = m[2].trim();
  }
  return map;
}

// ── Haupt-Assistent ───────────────────────────────────────────────────────────
async function main() {
  banner();

  const existing = loadExisting();
  const had_env  = Object.keys(existing).length > 0;

  if (had_env) {
    warn('Eine bestehende .env wurde gefunden. Leere Eingaben behalten den alten Wert.');
  }

  // ── WebFleet ────────────────────────────────────────────────────────────────
  h1('WebFleet Connect API-Zugangsdaten');
  console.log(`  ${C.dim}Zu finden unter: manage.webfleet.com → Einstellungen → API${C.reset}\n`);

  sep('WebFleet');
  const wfAccount = await ask('Account-Name', existing.WEBFLEET_ACCOUNT || '');
  const wfUser    = await ask('Benutzername', existing.WEBFLEET_USERNAME || '');
  const wfPass    = await ask('Passwort', existing.WEBFLEET_PASSWORD || '', true);
  const wfApiKey  = await ask('API-Key (UUID)', existing.WEBFLEET_APIKEY || '');

  if (!wfAccount || !wfUser || !wfPass || !wfApiKey) {
    err('WebFleet-Zugangsdaten sind unvollständig. Setup abgebrochen.');
  }

  // ── Server ──────────────────────────────────────────────────────────────────
  h1('Server-Einstellungen');
  sep('Server');
  const port             = await ask('App-Port', existing.PORT || '3333');
  const pollVehicles     = await ask('Fahrzeug-Polling (ms)', existing.POLL_INTERVAL_VEHICLES || '60000');
  const pollOrders       = await ask('Auftrags-Polling (ms)', existing.POLL_INTERVAL_ORDERS || '30000');
  const geofenceRadius   = await ask('Geofence-Radius (m)', existing.GEOFENCE_RADIUS || '300');

  // ── Oracle / KLS ────────────────────────────────────────────────────────────
  h1('Oracle / KLS-Datenbank (optional)');
  console.log(`  ${C.dim}Leer lassen und Enter drücken zum Überspringen${C.reset}\n`);

  sep('Oracle');
  const oraHost = await ask('Oracle Host/IP', existing.ORACLE_HOST || '');
  let oraPort = '', oraService = '', oraUser = '', oraPass = '', oraPoll = '';

  if (oraHost) {
    oraPort    = await ask('Oracle Port', existing.ORACLE_PORT || '1521');
    oraService = await ask('Oracle Service Name (SID)', existing.ORACLE_SERVICE || '');
    oraUser    = await ask('Oracle Benutzername', existing.ORACLE_USER || '');
    oraPass    = await ask('Oracle Passwort', existing.ORACLE_PASSWORD || '', true);
    oraPoll    = await ask('Oracle Poll-Intervall (ms)', existing.ORACLE_POLL_INTERVAL || '120000');
  } else {
    warn('Oracle/KLS wird nicht konfiguriert.');
  }

  // ── Zusammenfassung ─────────────────────────────────────────────────────────
  h1('Zusammenfassung');
  console.log(`  WebFleet Account:  ${C.bold}${wfAccount}${C.reset}`);
  console.log(`  WebFleet User:     ${C.bold}${wfUser}${C.reset}`);
  console.log(`  App-Port:          ${C.bold}${port}${C.reset}`);
  console.log(`  Oracle/KLS:        ${C.bold}${oraHost ? `${oraHost}:${oraPort}/${oraService}` : 'nicht konfiguriert'}${C.reset}`);
  console.log();

  const confirm = await ask('Konfiguration speichern und .env schreiben? (J/n)', 'J');
  if (confirm.toLowerCase() === 'n') {
    console.log('\n  Abgebrochen. Keine Änderungen gespeichert.\n');
    rl.close();
    return;
  }

  // ── .env schreiben ──────────────────────────────────────────────────────────
  let content = `# ═══════════════════════════════════════════════════════════════════════════\n`;
  content    += `#  WebFleet by Handrich – Konfiguration\n`;
  content    += `#  Erstellt von setup.js am ${new Date().toLocaleString('de-DE')}\n`;
  content    += `# ═══════════════════════════════════════════════════════════════════════════\n\n`;

  content += `# WebFleet Connect API\n`;
  content += `WEBFLEET_ACCOUNT=${wfAccount}\n`;
  content += `WEBFLEET_USERNAME=${wfUser}\n`;
  content += `WEBFLEET_PASSWORD=${wfPass}\n`;
  content += `WEBFLEET_APIKEY=${wfApiKey}\n\n`;

  content += `# Server\n`;
  content += `PORT=${port}\n\n`;

  content += `# Polling-Intervalle (ms)\n`;
  content += `POLL_INTERVAL_VEHICLES=${pollVehicles}\n`;
  content += `POLL_INTERVAL_ORDERS=${pollOrders}\n\n`;

  content += `# Geofencing\n`;
  content += `GEOFENCE_RADIUS=${geofenceRadius}\n`;

  if (oraHost) {
    content += `\n# Oracle / KLS\n`;
    content += `ORACLE_HOST=${oraHost}\n`;
    content += `ORACLE_PORT=${oraPort}\n`;
    content += `ORACLE_SERVICE=${oraService}\n`;
    content += `ORACLE_USER=${oraUser}\n`;
    content += `ORACLE_PASSWORD="${oraPass}"\n`;
    content += `ORACLE_POLL_INTERVAL=${oraPoll}\n`;
  }

  try {
    fs.writeFileSync(ENV_FILE, content, { mode: 0o600 });
  } catch (e) {
    err(`Konnte .env nicht schreiben: ${e.message}`);
  }

  console.log();
  ok(`.env erfolgreich gespeichert (${ENV_FILE})`);
  console.log();
  console.log(`  ${C.bold}Nächste Schritte:${C.reset}`);
  console.log(`    npm install       ${C.dim}# Abhängigkeiten installieren${C.reset}`);
  console.log(`    node server.js    ${C.dim}# App starten${C.reset}`);
  console.log(`    npm start         ${C.dim}# App starten (alternativ)${C.reset}`);
  console.log(`    open http://localhost:${port}`);
  console.log();

  rl.close();
}

main().catch((e) => {
  console.error('\n  Fehler:', e.message);
  process.exit(1);
});
