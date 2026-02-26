# Installationsanleitung – WebFleet by Handrich

Schritt-für-Schritt-Anleitung für die Installation auf einem **neuen Debian-Server** (Debian 11 oder 12).

---

## Voraussetzungen

- Debian 11 (Bullseye) oder Debian 12 (Bookworm) – frische Installation
- Root-Zugang (direkt oder via `sudo su`)
- Internetverbindung auf dem Server
- Zugangsdaten bereit:
  - TomTom WebFleet Account, Benutzername, Passwort, API-Key
  - Oracle/KLS: Host-IP, Port, Service-Name, Benutzername, Passwort *(optional)*

---

## Schritt 1 – Als Root einloggen

```bash
ssh root@DEINE-SERVER-IP
```

Falls du als normaler Benutzer eingeloggt bist:
```bash
sudo su -
```

---

## Schritt 2 – Code herunterladen

```bash
apt-get install -y git
git clone https://github.com/ruehlingdaniel/webfleet-by-handrich.git /opt/webfleet-setup
cd /opt/webfleet-setup
```

---

## Schritt 3 – Installer starten

```bash
bash install.sh
```

Der Installer fragt nun folgende Punkte ab:

### 3a – WebFleet-Zugangsdaten
```
? WebFleet Account:       → z.B. meinbetrieb-xyz
? WebFleet Benutzername:  → dein WebFleet-Login
? WebFleet Passwort:      → (Eingabe wird nicht angezeigt)
? WebFleet API-Key:       → UUID aus dem WebFleet-Portal
```

### 3b – Oracle / KLS-Datenbank *(optional)*
```
? Oracle Host/IP:         → IP-Adresse des Oracle-Servers (leer = überspringen)
? Oracle Port:            → 1521 (Standard, einfach Enter)
? Oracle Service Name:    → z.B. HAND
? Oracle Benutzername:    → z.B. UNIREAD
? Oracle Passwort:        → (Eingabe wird nicht angezeigt)
? Oracle Poll-Intervall:  → 120000 (Standard, einfach Enter)
```

### 3c – Server-Einstellungen
```
? App-Port:               → 3333 (Standard, einfach Enter)
? Nginx installieren?     → y  (empfohlen für Produktivbetrieb)
? Domain/Hostname:        → leer lassen für IP-Zugriff, oder z.B. webfleet.firma.de
? Prozessmanager:         → 1  (systemd, empfohlen)
```

### 3d – Bestätigung
```
? Installation starten? (J/n): → J
```

---

## Schritt 4 – Installation läuft automatisch

Der Installer erledigt nun automatisch:

| Schritt | Was passiert |
|---|---|
| System-Update | `apt-get update && upgrade` |
| Pakete | curl, build-tools, rsync, ufw werden installiert |
| Node.js 22 LTS | Wird über NodeSource installiert |
| System-User | Benutzer `webfleet` wird angelegt (kein Login) |
| App-Dateien | Code wird nach `/opt/webfleet` kopiert |
| `.env` | Konfigurationsdatei wird mit deinen Eingaben erstellt |
| npm install | Alle Abhängigkeiten werden installiert |
| systemd-Service | `webfleet.service` wird eingerichtet und gestartet |
| Nginx | Reverse Proxy wird konfiguriert *(falls gewählt)* |
| Firewall (UFW) | SSH, HTTP, HTTPS werden freigegeben |
| Log-Rotation | Logs werden 14 Tage aufbewahrt |

**Dauer:** ca. 3–5 Minuten je nach Servergeschwindigkeit.

---

## Schritt 5 – Installation prüfen

Nach Abschluss gibt der Installer die Zugriffs-URL aus, z.B.:
```
  Erreichbar unter:  http://192.168.1.100
```

Im Browser öffnen und prüfen ob die App läuft.

### Service-Status prüfen:
```bash
systemctl status webfleet
```

Erwartete Ausgabe:
```
● webfleet.service - WebFleet by Handrich
     Active: active (running) since ...
```

### Live-Logs anzeigen:
```bash
journalctl -u webfleet -f
```

---

## Schritt 6 – App aufrufen

| Szenario | URL |
|---|---|
| Ohne Nginx | `http://SERVER-IP:3333` |
| Mit Nginx | `http://SERVER-IP` |
| Mit Domain | `http://webfleet.firma.de` |

---

## Dienst verwalten

```bash
systemctl start   webfleet   # Starten
systemctl stop    webfleet   # Stoppen
systemctl restart webfleet   # Neustarten
systemctl status  webfleet   # Status anzeigen

journalctl -u webfleet -f          # Live-Logs
journalctl -u webfleet -n 50       # Letzte 50 Zeilen
journalctl -u webfleet --since today  # Logs von heute
```

---

## App aktualisieren (nach GitHub-Push)

Wenn eine neue Version auf GitHub verfügbar ist, auf dem Server ausführen:

```bash
cd /opt/webfleet-setup
git pull
bash install.sh --update
```

Der `--update`-Modus überträgt nur den neuen Code und startet den Dienst neu — **ohne** die Konfiguration (`/.env`) anzufassen.

---

## SSL-Zertifikat einrichten (optional, kostenlos)

Voraussetzung: Domain muss auf die Server-IP zeigen.

```bash
certbot --nginx -d webfleet.firma.de
```

Danach ist die App erreichbar unter `https://webfleet.firma.de`.

---

## Fehlerbehebung

### App startet nicht
```bash
journalctl -u webfleet -n 50
```
→ Fehlermeldung lesen, häufige Ursachen:
- `.env` fehlt oder Zugangsdaten falsch
- Port 3333 bereits belegt
- Oracle-Verbindung nicht erreichbar

### Konfiguration nachträglich ändern
```bash
nano /opt/webfleet/.env
systemctl restart webfleet
```

### App-Verzeichnis
```bash
ls /opt/webfleet/          # Alle Dateien
cat /opt/webfleet/.env     # Aktuelle Konfiguration (als root)
```

### Neuinstallation / Zurücksetzen
```bash
systemctl stop webfleet
systemctl disable webfleet
rm -rf /opt/webfleet
bash install.sh             # Komplett neu installieren
```

---

## Dateipfade auf dem Server

| Pfad | Inhalt |
|---|---|
| `/opt/webfleet/` | App-Verzeichnis |
| `/opt/webfleet/.env` | Konfiguration (Zugangsdaten) |
| `/opt/webfleet/data/webfleet.db` | SQLite-Datenbank |
| `/etc/systemd/system/webfleet.service` | systemd-Service |
| `/etc/nginx/sites-available/webfleet` | Nginx-Konfiguration |

---

*powered by Daniel Rühling — Februar 2026 — Version 1.0*
