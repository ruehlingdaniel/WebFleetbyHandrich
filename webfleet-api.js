require('dotenv').config();
const axios = require('axios');

const BASE_URL = 'https://csv.webfleet.com/extern';

const AUTH = {
  account:      process.env.WEBFLEET_ACCOUNT,
  username:     process.env.WEBFLEET_USERNAME,
  password:     process.env.WEBFLEET_PASSWORD,
  apikey:       process.env.WEBFLEET_APIKEY,
  outputformat: 'json',
  lang:         'de'
};

// ─── Order state mapping (real codes from WebFleet) ───────────────────────────
// Prefix: 1xx=early, 2xx=active/progress, 3xx=cancelled, 4xx=completed
const ORDER_STATES = {
  0:   'Nicht gesendet',
  100: 'Erstellt',
  101: 'Gesendet',
  102: 'Gelesen',
  200: 'Empfangen',
  201: 'Gestartet',
  241: 'In Bearbeitung',
  250: 'Angekommen',
  260: 'Abgefahren',
  301: 'Abgebrochen',
  401: 'Erledigt',
  500: 'Fehlgeschlagen'
};

function stateText(code) {
  if (ORDER_STATES[code]) return ORDER_STATES[code];
  // Fallback: decode by range
  if (code >= 400) return 'Erledigt';
  if (code >= 300) return 'Abgebrochen';
  if (code >= 200) return 'Aktiv';
  if (code >= 100) return 'Initiiert';
  return 'Unbekannt';
}

// ─── Is this state considered "arrived"? ─────────────────────────────────────
function isArrivedState(code) {
  return code === 250 || code === 241 || (code >= 200 && code < 300 && code !== 201);
}

// ─── Is this state considered "active" (order in progress)? ──────────────────
function isActiveState(code) {
  return code >= 100 && code < 400;
}

// ─── Convert milli-degrees to decimal degrees ─────────────────────────────────
function mdegToDecimal(mdeg) {
  if (mdeg === undefined || mdeg === null) return 0;
  return mdeg / 1000000;
}

// ─── German date format for API queries ───────────────────────────────────────
function toGermanDate(date) {
  const d  = String(date.getDate()).padStart(2, '0');
  const m  = String(date.getMonth() + 1).padStart(2, '0');
  const y  = date.getFullYear();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${d}.${m}.${y} ${hh}:${mm}`;
}

// ─── Low-level API call ───────────────────────────────────────────────────────
async function callAPI(action, extra = {}, timeout = 30000) {
  try {
    const params = { ...AUTH, action, ...extra };
    const res = await axios.get(BASE_URL, { params, timeout });
    const data = res.data;

    // Error response
    if (data && data.errorCode && data.errorCode !== 0) {
      // errorCode 2 or similar "no data" → empty array
      if (data.errorCode === 2) return [];
      throw new Error(`WebFleet Fehler ${data.errorCode}: ${data.errorMsg}`);
    }

    if (Array.isArray(data)) return data;
    return [];
  } catch (err) {
    if (err.response) throw new Error(`HTTP ${err.response.status}: ${err.response.statusText}`);
    throw err;
  }
}

// ─── Normalize vehicle from showObjectReportExtern ───────────────────────────
function normalizeVehicle(item) {
  return {
    object_no:     String(item.objectno || '').trim(),
    object_name:   String(item.objectname || item.objectno || '').trim(),
    latitude:      mdegToDecimal(item.latitude_mdeg || item.latitude),
    longitude:     mdegToDecimal(item.longitude_mdeg || item.longitude),
    speed:         parseFloat(item.speed || 0),
    course:        parseInt(item.course || 0),
    ignition:      item.ignition ? 1 : 0,
    driver_name:   String(item.drivername || '').trim(),
    fuel_level:    parseFloat(item.fuellevel || 0) / 10,  // WebFleet liefert Promille (0–1000) → /10 = %
    odometer:      parseFloat(item.odometer || 0),
    position_text: String(item.postext || item.postext_short || '').trim(),
    msg_time:      item.msgtime || item.pos_time || item.msgtime || new Date().toISOString(),
    current_order: String(item.orderno || '').trim(),
    standstill:    item.standstill ? 1 : 0,
    tripmode:      parseInt(item.tripmode || 0)
  };
}

// ─── Normalize order from showOrderReportExtern ───────────────────────────────
function normalizeOrder(item) {
  const state = parseInt(item.orderstate || 0);
  // Destination: milli-degrees
  const destLat = mdegToDecimal(item.latitude);
  const destLng = mdegToDecimal(item.longitude);

  // Parse planned arrival time (German format DD.MM.YYYY HH:MM)
  let plannedArrival = null;
  if (item.planned_arrival_time) {
    try {
      const parts = item.planned_arrival_time.match(/(\d+)\.(\d+)\.(\d+)\s+(\d+):(\d+)/);
      if (parts) {
        plannedArrival = new Date(
          parseInt(parts[3]), parseInt(parts[2])-1, parseInt(parts[1]),
          parseInt(parts[4]), parseInt(parts[5])
        ).toISOString();
      }
    } catch (e) { /* ignore */ }
  }

  return {
    order_no:          String(item.orderid || '').trim(),
    object_no:         String(item.objectno || '').trim(),
    order_state:       state,
    order_state_text:  stateText(state),
    order_text:        String(item.ordertext || '').trim(),
    service_text:      String(item.contact || '').trim(),
    destination_text:  String(item.destination || `${item.street || ''} ${item.city || ''} ${item.zip || ''}`.trim() || '').trim(),
    destination_lat:   destLat,
    destination_lng:   destLng,
    planned_arrival:   plannedArrival,
    planned_departure: null,
    contact_name:      String(item.contact || '').trim(),
    contact_phone:     String(item.contacttel || '').trim(),
    driver_name:       String(item.drivername || '').trim(),
    raw_data:          JSON.stringify(item)
  };
}

// ─── Public API ───────────────────────────────────────────────────────────────
async function getVehicles() {
  const data = await callAPI('showObjectReportExtern');
  return data.map(normalizeVehicle).filter(v => v.object_no);
}

async function getOrders(daysBack = 7) {
  const now  = new Date();
  const from = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
  const data = await callAPI('showOrderReportExtern', {
    range_pattern:    'ud',
    rangefrom_string: toGermanDate(from),
    rangeto_string:   toGermanDate(now)
  });
  return data.map(normalizeOrder).filter(o => o.order_no);
}

async function getTripsToday() {
  const now   = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const data = await callAPI('showTripReportExtern', {
    range_pattern:    'ud',
    rangefrom_string: toGermanDate(start),
    rangeto_string:   toGermanDate(now)
  });
  return Array.isArray(data) ? data : [];
}

// ─── Fahrer-Aktivitäten für heute ─────────────────────────────────────────────
// Priorität:
//   1. showTruckerActivity   (Tachograph Server – falls freigeschaltet)
//   2. showWorkingTimes      (TachoManager PLUS – pro Fahrzeug, 20 s Timeout)
//   3. showTripReportExtern  (GPS-Fallback – immer verfügbar)
// Pro Fahrzeug wird die beste verfügbare Quelle genutzt.
async function getDriverActivity() {
  const now   = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const range = {
    range_pattern:    'ud',
    rangefrom_string: toGermanDate(start),
    rangeto_string:   toGermanDate(now)
  };

  // Option 1: Tachograph Server
  try {
    const data = await callAPI('showTruckerActivity', range);
    if (Array.isArray(data) && data.length > 0) {
      return data.map(r => ({ ...r, _source: 'tacho' }));
    }
  } catch (_) { /* nicht freigeschaltet */ }

  // GPS-Trips abrufen – schnell, immer verfügbar; liefert auch Fahrzeugliste
  const trips = await callAPI('showTripReportExtern', range).catch(() => []);
  const gpsRecords = (Array.isArray(trips) ? trips : []).map(r => ({ ...r, _source: 'trip' }));

  // Unique objectnos aus GPS-Daten
  const objectNos = [...new Set(gpsRecords.map(r => String(r.objectno || '').trim()).filter(Boolean))];
  if (!objectNos.length) return gpsRecords;

  // Option 2: showWorkingTimes pro Fahrzeug parallel (20 s Timeout)
  const wtPromises = objectNos.map(async objectno => {
    try {
      const data = await callAPI('showWorkingTimes', { ...range, objectno }, 20000);
      if (Array.isArray(data) && data.length > 0) {
        return { objectno, records: data.map(r => ({ ...r, _source: 'wt' })) };
      }
    } catch (_) { /* Timeout oder kein Zugriff → GPS-Fallback für dieses Fahrzeug */ }
    return null;
  });
  const wtResults = await Promise.all(wtPromises);

  // Fahrzeug-Map: WTD-Daten wo verfügbar, sonst GPS-Trips
  const wtByVehicle = Object.fromEntries(
    wtResults.filter(Boolean).map(r => [r.objectno, r.records])
  );

  const combined = [];
  for (const objectno of objectNos) {
    if (wtByVehicle[objectno]) {
      combined.push(...wtByVehicle[objectno]);
    } else {
      combined.push(...gpsRecords.filter(r => String(r.objectno || '').trim() === objectno));
    }
  }
  return combined;
}

// ─── Fahrerreport (showDriverReportExtern) ────────────────────────────────────
// Liefert schnell: aktueller Tachograph-Workstate, Schichtbeginn, Tachokarte
async function getDriverReport() {
  const data = await callAPI('showDriverReportExtern');
  return Array.isArray(data) ? data : [];
}

// ─── Nachricht an Fahrzeug senden (sendTextMessageExtern) ─────────────────────
async function sendTextMessage(objectno, text) {
  await callAPI('sendTextMessageExtern', { objectno, msgtext: text });
}

async function testConnection() {
  try {
    const vehicles = await getVehicles();
    return { ok: true, vehicleCount: vehicles.length, sample: vehicles[0] || null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  getVehicles,
  getOrders,
  getTripsToday,
  getDriverActivity,
  getDriverReport,
  sendTextMessage,
  testConnection,
  normalizeVehicle,
  normalizeOrder,
  ORDER_STATES,
  stateText,
  isArrivedState,
  isActiveState,
  mdegToDecimal,
  toGermanDate
};
