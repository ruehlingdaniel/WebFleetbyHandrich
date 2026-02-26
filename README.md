# WebFleet by Handrich

Echtzeit-Fahrzeugverfolgung auf Basis der **TomTom WebFleet Connect API** mit integrierter **KLS/Oracle-Auftragsanbindung**, Geofencing, Fahrerzeiten-Auswertung und Push-Benachrichtigungen.

---

## Features

- 🗺 **Live-Karte** – Fahrzeugpositionen in Echtzeit via WebSocket (Leaflet)
- 📋 **Auftragsverwaltung** – KLS-Aufträge direkt aus Oracle mit Status, Lieferdatum und Geocoding
- ⏱ **Fahrerzeiten** – Tachographdaten (EU-Lenk- und Ruhezeiten) je Fahrzeug
- 🔔 **Push-Benachrichtigungen** – Ankunft/Abfahrt an Auftragsziel, Statuswechsel
- 📜 **Ereignis-Historie** – filterbar nach Typ, paginiert
- 💬 **Fahrer-Messaging** – Nachrichten direkt an Fahrer-Mobilgerät senden
- 🌐 **Gecodeserver-Caching** – Nominatim/OSM, rate-limited, persistent in SQLite

---

## Voraussetzungen

| Komponente | Mindestversion |
|---|---|
| Node.js | 18 LTS (empfohlen: 22 LTS) |
| npm | 9+ |
| TomTom WebFleet Connect API | Aktiver Account |
| Oracle DB (optional) | 11g+ (für KLS-Aufträge) |

---

## Installation

### Variante A – Lokale Entwicklung (Mac / Windows / Linux)

```bash
# 1. Repository klonen
git clone https://github.com/handrich/webfleet-by-handrich.git
cd webfleet-by-handrich

# 2. Abhängigkeiten installieren
npm install

# 3. Einrichtungsassistent starten (erstellt .env)
node setup.js

# 4. App starten
npm start
# → http://localhost:3333
```

### Variante B – Debian/Ubuntu Server (Produktiv)

```bash
# Als root auf dem Debian-Server ausführen:
bash install.sh
```

Der Installer übernimmt automatisch:
- System-Update & Paketinstallation
- Node.js 22 LTS via NodeSource
- Systemd-Service oder PM2 (wählbar)
- Nginx Reverse Proxy (optional, inkl. SSL-Hinweis)
- UFW-Firewall
- Log-Rotation
- Interaktive Konfigurationsabfrage (wenn keine `.env` vorhanden)

**Update (nur Code, keine Neukonfiguration):**
```bash
bash install.sh --update
```

---

## Konfiguration

Kopiere `.env.example` nach `.env` und fülle alle Felder aus – oder starte einfach `node setup.js`.

```bash
cp .env.example .env
node setup.js
```

### Alle Umgebungsvariablen

| Variable | Beschreibung | Standard |
|---|---|---|
| `WEBFLEET_ACCOUNT` | WebFleet Account-Name | – |
| `WEBFLEET_USERNAME` | WebFleet Benutzername | – |
| `WEBFLEET_PASSWORD` | WebFleet Passwort | – |
| `WEBFLEET_APIKEY` | WebFleet API-Key (UUID) | – |
| `PORT` | HTTP-Port der App | `3333` |
| `POLL_INTERVAL_VEHICLES` | Fahrzeug-Polling in ms | `60000` |
| `POLL_INTERVAL_ORDERS` | Auftrags-Polling in ms | `30000` |
| `GEOFENCE_RADIUS` | Ankunfts-/Abfahrtsradius (m) | `300` |
| `ORACLE_HOST` | Oracle DB Hostname/IP | *(optional)* |
| `ORACLE_PORT` | Oracle Listener-Port | `1521` |
| `ORACLE_SERVICE` | Oracle Service Name (SID) | – |
| `ORACLE_USER` | Oracle Benutzername | – |
| `ORACLE_PASSWORD` | Oracle Passwort | – |
| `ORACLE_POLL_INTERVAL` | KLS-Abfrageintervall in ms | `120000` |

> Die `.env`-Datei enthält Passwörter und darf **niemals** ins Git-Repository eingecheckt werden.
> Sie ist in `.gitignore` ausgeschlossen.

---

## Projektstruktur

```
webfleet-by-handrich/
├── server.js          # Express + WebSocket Server
├── webfleet-api.js    # WebFleet Connect API-Client
├── polling.js         # Polling-Scheduler (Fahrzeuge & Aktivität)
├── database.js        # SQLite-Datenbankschicht (better-sqlite3)
├── kls-oracle.js      # Oracle/KLS-Auftragsimport + Geocoding
├── setup.js           # Interaktiver Einrichtungsassistent
├── install.sh         # Debian-Installer (Produktiv-Deployment)
├── push.sh            # Remote-Deploy-Script (Mac → Server)
├── .env.example       # Konfigurationsvorlage (keine Secrets)
├── public/
│   ├── index.html     # Single-Page-App
│   ├── app.js         # Frontend-Logik (Leaflet, WebSocket, UI)
│   └── style.css      # Dark-Theme
└── data/              # SQLite-Datenbank (auto-erstellt, nicht in Git)
    └── webfleet.db
```

---

## Dienst verwalten (systemd)

```bash
systemctl status  webfleet   # Status anzeigen
systemctl restart webfleet   # Neustart
systemctl stop    webfleet   # Stoppen
journalctl -u webfleet -f    # Live-Logs
```

---

## Dienst verwalten (PM2)

```bash
pm2 status                   # Status
pm2 restart webfleet         # Neustart
pm2 logs webfleet            # Live-Logs
```

---

## Lizenz

Proprietär – alle Rechte vorbehalten.
© Daniel Rühling / Handrich – Februar 2026

---

*powered by Daniel Rühling — Februar 2026 — Version 1.0*
