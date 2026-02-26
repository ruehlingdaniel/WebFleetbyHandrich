'use strict';
require('dotenv').config();
const oracledb = require('oracledb');
const db = require('./database');

oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;

const POLL_MS   = parseInt(process.env.ORACLE_POLL_INTERVAL || 120000);
const GEO_DELAY = 1200; // min. 1.2s zwischen Nominatim-Anfragen (Policy)

// ─── Status-Mapping KLS → intern ──────────────────────────────────────────────
const STATUS_MAP = {
  A: { state:  50, text: 'Angelegt' },
  B: { state: 100, text: 'In Bearbeitung' },
  F: { state: 200, text: 'Fertig' },
  K: { state: 150, text: 'In Belegkontrolle' },
  G: { state: 250, text: 'Geprüft' },
  R: { state: 120, text: 'Teilweise abgerufen' },
  S: { state: 400, text: 'Schlussbearbeitet' }
};

// ─── Fahrzeug-Mapping: '1063' → '002' ─────────────────────────────────────────
// Wird aus der SQLite-Vehicles-Tabelle aufgebaut (Suffix-Match auf object_name)
let vehicleMap = {};

function buildVehicleMap() {
  const vehicles = db.getAllVehicles();
  vehicleMap = {};
  for (const v of vehicles) {
    const m = v.object_name && v.object_name.match(/(\d+)\s*$/);
    if (m) vehicleMap[m[1]] = v.object_no;
  }
  console.log('[KLS] Fahrzeug-Mapping:', vehicleMap);
}

// ─── Oracle Connection Pool ────────────────────────────────────────────────────
let pool;

async function initPool() {
  pool = await oracledb.createPool({
    user:          process.env.ORACLE_USER,
    password:      process.env.ORACLE_PASSWORD,
    connectString: `${process.env.ORACLE_HOST}:${process.env.ORACLE_PORT}/${process.env.ORACLE_SERVICE}`,
    poolMin:       1,
    poolMax:       3,
    poolIncrement: 1
  });
  console.log('[KLS] Oracle Connection Pool erstellt');
}

// ─── Haupt-Query: FA + KU, alle Belegarten mit Fahrzeug, aktive Status ─────────
const QUERY = `
  SELECT
    f.FAKT_ART,
    f.FAKT_NR,
    f.FAKT_STATUS,
    TRIM(f.FAKT_VERTR)  AS FAKT_VERTR,
    f.FAKT_LIEFD,
    f.FAKT_TPNR,
    TRIM(f.FAKT_TEXT1)  AS FAKT_TEXT1,
    TRIM(f.FAKT_TEXT2)  AS FAKT_TEXT2,
    f.FAKT_FLAG2,
    TRIM(f.FAKT_KOMNR)  AS FAKT_KOMNR,
    f.FAKT_TGDAT,
    f.FAKT_AEND,
    TRIM(k.KUND_NAME)   AS KUND_NAME,
    TRIM(k.KUND_STR)    AS KUND_STR,
    k.KUND_PLZ,
    TRIM(k.KUND_ORT)    AS KUND_ORT,
    TRIM(k.KUND_TEL)    AS KUND_TEL,
    TRIM(k.KUND_ANSP)   AS KUND_ANSP
  FROM FA f
  LEFT JOIN KU k
    ON k.KUND_ID  = f.FA_RECHN_KU_ID
   AND k.KUND_LFD = f.FA_RECHN_KU_LFD
  WHERE TRIM(f.FAKT_VERTR) IS NOT NULL
    AND f.FAKT_STATUS IN ('A', 'B', 'F', 'K')
    AND f.FAKT_LIEFD >= TRUNC(SYSDATE) - 1
`;

// ─── Polling-Schleife ──────────────────────────────────────────────────────────
async function pollKLS() {
  let conn;
  try {
    buildVehicleMap();
    conn = await pool.getConnection();
    const { rows } = await conn.execute(QUERY);

    let synced = 0;
    const toGeocode = [];

    for (const row of rows) {
      const orderNo   = `${row.FAKT_ART}${row.FAKT_NR}`;
      const objectNo  = vehicleMap[row.FAKT_VERTR] || '';
      const statusInfo = STATUS_MAP[row.FAKT_STATUS] || { state: 0, text: row.FAKT_STATUS };

      // Lieferadresse
      const plz     = row.KUND_PLZ ? String(row.KUND_PLZ) : '';
      const destText = [
        row.KUND_NAME,
        row.KUND_STR,
        plz && row.KUND_ORT ? `${plz} ${row.KUND_ORT}` : (plz || row.KUND_ORT)
      ].filter(Boolean).join(', ');

      // Hinweistexte
      const orderText = [row.FAKT_TEXT1, row.FAKT_TEXT2].filter(Boolean).join(' / ');

      // Service-Info (Kommissioniernummer + Tour)
      const serviceText = [
        row.FAKT_KOMNR,
        row.FAKT_TPNR ? `Tour ${row.FAKT_TPNR}` : ''
      ].filter(Boolean).join(' | ');

      // Geo aus Cache holen
      const geo = destText ? db.getGeoCache(destText) : null;

      db.upsertOrder({
        order_no:         orderNo,
        object_no:        objectNo,
        order_state:      statusInfo.state,
        order_state_text: statusInfo.text,
        order_text:       orderText,
        service_text:     serviceText,
        destination_text: destText,
        destination_lat:  geo ? geo.lat : 0,
        destination_lng:  geo ? geo.lng : 0,
        planned_arrival:  row.FAKT_LIEFD ? row.FAKT_LIEFD.toISOString().substring(0, 10) : null,
        planned_departure: null,
        contact_name:     row.KUND_NAME || '',
        contact_phone:    row.KUND_TEL  || '',
        driver_name:      db.getVehicleName(objectNo),
        raw_data:         JSON.stringify({
          source:     'KLS',
          fakt_art:   row.FAKT_ART,
          fakt_tpnr:  row.FAKT_TPNR,
          fakt_flag2: row.FAKT_FLAG2,
          fakt_komnr: row.FAKT_KOMNR
        })
      });

      synced++;

      // Geocoding nötig?
      if (!geo && destText && row.KUND_STR && row.KUND_ORT) {
        toGeocode.push({ orderNo, destText, street: row.KUND_STR, plz, city: row.KUND_ORT });
      }
    }

    console.log(`[KLS] ${synced} Aufträge synchronisiert (${toGeocode.length} noch zu geocodieren)`);
    global.broadcast?.({ type: 'ORDERS_UPDATE', orders: db.getAllOrders() });

    // Geocoding sequentiell im Hintergrund (rate-limited)
    if (toGeocode.length) geocodeBatch(toGeocode).catch(() => {});

  } catch (err) {
    console.error('[KLS] Poll-Fehler:', err.message);
  } finally {
    if (conn) await conn.close();
  }
}

// ─── Geocoding (Nominatim / OpenStreetMap) ─────────────────────────────────────
let lastGeoAt = 0;

async function geocodeBatch(items) {
  for (const { orderNo, destText, street, plz, city } of items) {
    // Nochmal prüfen – könnte inzwischen im Cache sein
    if (db.getGeoCache(destText)) continue;

    // Rate-Limiting
    const wait = Math.max(0, lastGeoAt + GEO_DELAY - Date.now());
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastGeoAt = Date.now();

    try {
      const params = new URLSearchParams({
        street,
        postalcode: plz,
        city,
        country:    'DE',
        format:     'json',
        limit:      1
      });
      const res  = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: { 'User-Agent': 'Handrich-WebFleet-Tracker/1.0' }
      });
      const data = await res.json();
      if (data?.[0]) {
        const lat = parseFloat(data[0].lat);
        const lng = parseFloat(data[0].lon);
        db.setGeoCache(destText, lat, lng);
        db.updateOrderGeo(orderNo, lat, lng);
        console.log(`[KLS] Geocode OK: ${destText} → ${lat.toFixed(5)}, ${lng.toFixed(5)}`);
      } else {
        console.log(`[KLS] Geocode: kein Treffer für "${destText}"`);
        db.setGeoCache(destText, 0, 0); // Damit wir es nicht ständig nochmal versuchen
      }
    } catch (e) {
      console.error('[KLS] Geocode-Fehler:', e.message);
    }
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────
async function startKLS() {
  try {
    await initPool();
    console.log(`[KLS] Polling alle ${POLL_MS / 1000}s`);
    setTimeout(pollKLS, 3500);
    setInterval(pollKLS, POLL_MS);
  } catch (err) {
    console.error('[KLS] Initialisierungsfehler:', err.message);
  }
}

// ─── Positionen eines Belegs aus Oracle laden ──────────────────────────────────
async function getKLSPositions(art, num) {
  if (!pool) throw new Error('Oracle Pool nicht initialisiert');
  let conn;
  try {
    conn = await pool.getConnection();
    const { rows } = await conn.execute(
      `SELECT
         POS_POS                    AS POS,
         TRIM(POS_BEZ1)             AS BEZ1,
         TRIM(POS_BEZ2)             AS BEZ2,
         PO_AT_AT_NO                AS ART_NO,
         POS_ISTMG                  AS MENGE,
         TRIM(POS_EINHEIT)          AS EINHEIT,
         POS_ISTVK                  AS EINZELPREIS,
         POS_BETRAG                 AS BETRAG,
         POS_GEW                    AS GEWICHT,
         TRIM(POS_STATUS)           AS STATUS,
         TRIM(POS_KOMNR)            AS KOMNR
       FROM PO
       WHERE POS_ART = :art AND POS_NUM = :num
       ORDER BY POS_POS`,
      [art, num],
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return rows;
  } finally {
    if (conn) await conn.close();
  }
}

module.exports = { startKLS, getKLSPositions };
