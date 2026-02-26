require('dotenv').config();
const express = require('express');
const http    = require('http');
const WebSocket = require('ws');
const path    = require('path');
const db      = require('./database');
const { startPolling } = require('./polling');
const { startKLS, getKLSPositions } = require('./kls-oracle');
const api = require('./webfleet-api');

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocket.Server({ server });
const PORT   = process.env.PORT || 3333;

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// ─── WebSocket ────────────────────────────────────────────────────────────────
const clients = new Set();

wss.on('connection', (ws) => {
  clients.add(ws);
  console.log(`[WS] Client verbunden (${clients.size} gesamt)`);

  try {
    ws.send(JSON.stringify({
      type:          'INITIAL_DATA',
      vehicles:      db.getAllVehicles(),
      orders:        db.getAllOrders(),
      notifications: db.getNotifications(100)
    }));
  } catch (_) {}

  ws.on('close', () => { clients.delete(ws); });
  ws.on('error', () => { clients.delete(ws); });
});

global.broadcast = (data) => {
  const msg = JSON.stringify(data);
  clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(msg); });
};

// ─── REST API ─────────────────────────────────────────────────────────────────
app.get('/api/vehicles', (req, res) => {
  try { res.json(db.getAllVehicles()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/orders', (req, res) => {
  try {
    const { state, objectNo } = req.query;
    res.json(db.getOrders({
      state: state !== undefined ? parseInt(state) : undefined,
      objectNo
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/orders/:orderNo/history', (req, res) => {
  try { res.json(db.getOrderHistory(req.params.orderNo)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/history', (req, res) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit  || 100), 500);
    const offset = parseInt(req.query.offset || 0);
    res.json(db.getAllHistory(limit, offset));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/notifications', (req, res) => {
  try { res.json(db.getNotifications(parseInt(req.query.limit || 100))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/notifications/:id/read', (req, res) => {
  try { db.markNotificationRead(req.params.id); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/notifications/read-all', (req, res) => {
  try { db.markAllNotificationsRead(); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── Fahrerzeiten: Aggregation ────────────────────────────────────────────────
// Unterstützt beide Quellen: Tachograph (_source:'tacho') und GPS-Fahrten (_source:'trip')
function parseGermanDate(str) {
  if (!str) return null;
  const iso = new Date(str);
  if (!isNaN(iso)) return iso;
  const m = str.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})/);
  if (m) return new Date(+m[3], +m[2]-1, +m[1], +m[4], +m[5]);
  return null;
}

function aggregateDriverTimes(records) {
  if (!records.length) return [];
  // Pro Fahrzeug kann eine andere Quelle genutzt werden → gruppieren + einzeln aggregieren
  const byVehicle = new Map();
  for (const r of records) {
    const key = String(r.objectno || '').trim();
    if (!key) continue;
    if (!byVehicle.has(key)) byVehicle.set(key, []);
    byVehicle.get(key).push(r);
  }
  const results = [];
  for (const vehicleRecords of byVehicle.values()) {
    const src = vehicleRecords[0]._source || 'trip';
    if      (src === 'tacho') results.push(...aggregateTacho(vehicleRecords));
    else if (src === 'wt')    results.push(...aggregateWorkingTimes(vehicleRecords));
    else                      results.push(...aggregateTrips(vehicleRecords));
  }
  return results;
}

// ── TachoManager-Aggregation (showWorkingTimes) ────────────────────────────────
// workstate-Codes: ws=6 → Lenken, ws=5/2 → Arbeit, ws=1/3/4 → Bereitschaft, sonst → Ruhe
const WS_DRIVE = 6;
const WS_WORK  = new Set([2, 5]);
const WS_AVAIL = new Set([1, 3, 4]);

function aggregateWorkingTimes(records) {
  const drivers = new Map();
  for (const r of records) {
    const key = String(r.objectno || '').trim();
    if (!key) continue;
    if (!drivers.has(key)) {
      drivers.set(key, {
        objectno: key, objectname: String(r.objectname || r.objectno || '').trim(),
        drivername: String(r.drivername || '').trim(),
        drive_s: 0, work_s: 0, rest_s: 0, avail_s: 0,
        currentActivity: null, continuousDrive_s: 0,
        source: 'wt', segments: []
      });
    }
    const d     = drivers.get(key);
    const start = parseGermanDate(r.start_time);
    const end   = parseGermanDate(r.end_time);
    if (!start || !end) continue;
    const dur = Math.max(0, Math.round((end - start) / 1000));
    const ws  = parseInt(r.workstate ?? -1);
    d.segments.push({ ws, start, end, dur });
    if      (ws === WS_DRIVE)       d.drive_s += dur;
    else if (WS_WORK.has(ws))       d.work_s  += dur;
    else if (WS_AVAIL.has(ws))      d.avail_s += dur;
    else                            d.rest_s  += dur;
  }
  for (const [, d] of drivers) {
    d.segments.sort((a, b) => a.start - b.start);
    if (!d.segments.length) continue;
    const last = d.segments[d.segments.length - 1];
    // Letzte Aktivität auf EU-Code mappen (0=Ruhe,1=Bereit,2=Arbeit,3=Lenken)
    d.currentActivity = last.ws === WS_DRIVE    ? 3
                      : WS_WORK.has(last.ws)    ? 2
                      : WS_AVAIL.has(last.ws)   ? 1
                      : 0;
    // Kontinuierliche Lenkzeit: rückwärts summieren bis Pause >= 45 min
    let cont = 0, accRest = 0;
    for (let i = d.segments.length - 1; i >= 0; i--) {
      const seg = d.segments[i];
      if (seg.ws === WS_DRIVE) {
        cont    += seg.dur;
        accRest  = 0;
      } else if (!WS_WORK.has(seg.ws)) {   // Arbeit unterbricht nicht die Lenkzeit
        accRest += seg.dur;
        if (accRest >= 2700) break;         // >= 45 min Pause → Reset
      }
    }
    d.continuousDrive_s = cont;

    // ── Letzte Pause mit Zeitstempel ──────────────────────────────────────────
    // Rückwärts: jüngste nicht-lenk/nicht-arbeit Phase suchen und deren Beginn ermitteln.
    // Dauer = Summe aller Ruhe + Bereitschaft (EU-Pausenregel).
    d.lastBreak = null;
    for (let i = d.segments.length - 1; i >= 0; i--) {
      const seg = d.segments[i];
      if (seg.ws === WS_DRIVE || WS_WORK.has(seg.ws)) continue;
      // Jüngste Nicht-Lenk/Nicht-Arbeit Segment gefunden → Beginn der Phase rückwärts bestimmen
      const bTo = seg.end;
      let bFrom = seg.start;
      let bDur  = 0;
      for (let j = i; j >= 0; j--) {
        const s = d.segments[j];
        if (s.ws === WS_DRIVE || WS_WORK.has(s.ws)) break;
        bFrom = s.start;
        bDur += s.dur;
      }
      d.lastBreak = {
        from:       bFrom.toISOString(),
        to:         bTo.toISOString(),
        duration_s: bDur
      };
      break;  // Jüngste Pause gefunden
    }

    delete d.segments;   // interne Hilfsdaten entfernen
  }
  return [...drivers.values()];
}

// ── Tachograph-Aggregation ─────────────────────────────────────────────────────
function aggregateTacho(records) {
  const drivers = new Map();
  for (const r of records) {
    const key = String(r.objectno || '').trim();
    if (!key) continue;
    if (!drivers.has(key)) {
      drivers.set(key, {
        objectno: key, objectname: String(r.objectname || r.objectno || '').trim(),
        drivername: String(r.drivername || '').trim(),
        drive_s: 0, work_s: 0, rest_s: 0, avail_s: 0,
        currentActivity: null, continuousDrive_s: 0,
        source: 'tacho', activities: []
      });
    }
    const d   = drivers.get(key);
    const dur = parseInt(r.activityduration_s || 0);
    const act = parseInt(r.activity);
    d.activities.push({ act, dur });
    if      (act === 0) d.rest_s  += dur;
    else if (act === 1) d.avail_s += dur;
    else if (act === 2) d.work_s  += dur;
    else if (act === 3) d.drive_s += dur;
  }
  for (const [, d] of drivers) {
    const acts = d.activities;
    if (!acts.length) continue;
    d.currentActivity = acts[acts.length - 1].act;
    let cont = 0, accRest = 0;
    for (let i = acts.length - 1; i >= 0; i--) {
      const a = acts[i];
      if (a.act === 3) { cont += a.dur; accRest = 0; }
      else if (a.act === 0) { accRest += a.dur; if (accRest >= 2700) break; }
    }
    d.continuousDrive_s = cont;
  }
  return [...drivers.values()];
}

// ── GPS-Trip-Aggregation (Fallback) ───────────────────────────────────────────
function aggregateTrips(records) {
  const drivers = new Map();
  const now     = new Date();
  for (const r of records) {
    const key = String(r.objectno || '').trim();
    if (!key) continue;
    if (!drivers.has(key)) {
      drivers.set(key, {
        objectno: key, objectname: String(r.objectname || r.objectno || '').trim(),
        drivername: String(r.drivername || '').trim(),
        drive_s: 0, work_s: 0, rest_s: 0, avail_s: 0,
        currentActivity: null, continuousDrive_s: 0,
        source: 'trip', trips: []
      });
    }
    const d     = drivers.get(key);
    const start = parseGermanDate(r.starttime || r.start_time);
    const end   = parseGermanDate(r.endtime   || r.end_time);
    let   dur   = parseInt(r.triptimesec || r.triptime_s || r.duration || 0);
    if (!dur && start && end) dur = Math.round((end - start) / 1000);
    if (start && dur > 0) { d.trips.push({ start, end: end || now, dur }); d.drive_s += dur; }
  }
  for (const [, d] of drivers) {
    d.trips.sort((a, b) => a.start - b.start);
    if (!d.trips.length) continue;
    for (let i = 1; i < d.trips.length; i++) {
      const gap = (d.trips[i].start - d.trips[i-1].end) / 1000;
      if (gap > 60) d.rest_s += gap;
    }
    const last = d.trips[d.trips.length - 1];
    d.currentActivity = (now - last.end) / 1000 < 180 ? 3 : 0;
    let cont = 0;
    for (let i = d.trips.length - 1; i >= 0; i--) {
      cont += d.trips[i].dur;
      if (i > 0 && (d.trips[i].start - d.trips[i-1].end) / 1000 >= 2700) break;
    }
    d.continuousDrive_s = cont;
  }
  return [...drivers.values()];
}

// Workstate-Code (TachoManager) → EU-Aktivitätscode (0=Ruhe,1=Bereit,2=Arbeit,3=Lenken)
function wsToActivity(ws) {
  const n = parseInt(ws ?? -1);
  if (n === 6)              return 3;  // Lenken
  if (n === 5 || n === 2)   return 2;  // Arbeit
  if (n === 1 || n === 3 || n === 4) return 1; // Bereitschaft
  if (n === 0)              return 0;  // Ruhe/Pause
  return null;
}

// ISO-8601-Dauer (z.B. "PT12841S") → Sekunden
function parsePTSeconds(pt) {
  if (!pt) return 0;
  const m = String(pt).match(/PT?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i);
  if (!m) return 0;
  return (parseInt(m[1] || 0) * 3600) + (parseInt(m[2] || 0) * 60) + parseInt(m[3] || 0);
}

// Cache: 5 Minuten
let driverTimesCache = { data: [], ts: 0 };
const DRIVER_CACHE_MS = 5 * 60 * 1000;

app.get('/api/drivers/times', async (req, res) => {
  try {
    const force = req.query.force === '1';
    const now   = Date.now();
    if (force || now - driverTimesCache.ts > DRIVER_CACHE_MS) {
      // Parallel: Fahrerdaten + Tachograph-Aktivität laden
      const [raw, driverReport] = await Promise.all([
        api.getDriverActivity(),
        api.getDriverReport().catch(() => [])
      ]);

      // Driver-Report nach objectno indexieren
      const reportByObj = {};
      for (const dr of driverReport) {
        const key = String(dr.objectno || '').trim();
        if (key) reportByObj[key] = dr;
      }

      // Zeiten aggregieren
      const aggregated = aggregateDriverTimes(raw);

      // Mit Driver-Report anreichern: aktueller Tacho-Status + Schichtbeginn
      for (const d of aggregated) {
        const dr = reportByObj[d.objectno];
        if (!dr) continue;
        // Aktueller Workstate direkt aus Tachograph (genauer als GPS-Heuristik)
        const act = wsToActivity(dr.current_workstate);
        if (act !== null) d.currentActivity = act;
        // Schichtbeginn und Schichtdauer
        d.signontime      = dr.signontime     || null;
        d.worktimeTotal_s = parsePTSeconds(dr.current_workingtime);
        d.driverno        = dr.driverno       || null;
      }

      driverTimesCache.data = aggregated;
      driverTimesCache.ts   = now;
    }
    res.json(driverTimesCache.data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Nachricht an Fahrzeug senden ─────────────────────────────────────────────
app.post('/api/messages/send', express.json(), async (req, res) => {
  const { objectno, text } = req.body || {};
  if (!objectno || !text || !text.trim()) {
    return res.status(400).json({ error: 'objectno und text erforderlich' });
  }
  if (text.trim().length > 160) {
    return res.status(400).json({ error: 'Nachricht darf max. 160 Zeichen haben' });
  }
  try {
    await api.sendTextMessage(String(objectno).trim(), text.trim());
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// KLS Positionen direkt aus Oracle
app.get('/api/kls/:orderRef/positions', async (req, res) => {
  try {
    const ref = req.params.orderRef.replace(/\s+/g, '');   // "KLS 1310364" → "KLS1310364"
    const m   = ref.match(/^([A-Z]+)(\d+)$/);
    if (!m) return res.status(400).json({ error: 'Ungültige Referenz' });
    const [, art, num] = m;
    const rows = await getKLSPositions(art, parseInt(num));
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/stats', (req, res) => {
  try { res.json(db.getStats()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── Start ────────────────────────────────────────────────────────────────────
server.listen(PORT, () => {
  console.log(`\n🚚  WebFleet by Handrich läuft auf http://localhost:${PORT}\n`);
  db.init();
  startPolling();
  startKLS();
});
