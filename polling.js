const db  = require('./database');
const api = require('./webfleet-api');

const VEHICLE_MS  = parseInt(process.env.POLL_INTERVAL_VEHICLES || 60000);
const ORDER_MS    = parseInt(process.env.POLL_INTERVAL_ORDERS   || 45000);
const GEOFENCE_M  = parseInt(process.env.GEOFENCE_RADIUS        || 300);   // meters

// ─── Fixed Handrich delivery locations ───────────────────────────────────────
// Push-Benachrichtigung immer wenn ein Fahrzeug eine dieser Adressen anfährt
const HANDRICH_LOCATIONS = [
  {
    id:   'neustadt',
    name: 'Neustadt · Landauer Str. 281',
    addr: 'Landauer Str. 281, 67434 Neustadt a.d. Weinstraße',
    lat:  49.3380596,
    lng:   8.1521211
  },
  {
    id:   'alsheim',
    name: 'Alsheim · Nossenerstraße 1-5',
    addr: 'Nossenerstraße 1-5, 67577 Alsheim',
    lat:  49.7703124,
    lng:   8.3486204
  },
  {
    id:   'frankenthal',
    name: 'Frankenthal · Industriestr. 53',
    addr: 'Industriestr. 53, 67227 Frankenthal',
    lat:  49.5500921,
    lng:   8.3401680
  },
  {
    id:   'gruenstadt',
    name: 'Grünstadt · Siemensstraße 2',
    addr: 'Siemensstraße 2, 67269 Grünstadt',
    lat:  49.5575886,
    lng:   8.1752467
  },
  {
    id:   'waghausel',
    name: 'Waghäusel · Adlerstraße 1',
    addr: 'Adlerstraße 1, 68753 Waghäusel',
    lat:  49.2391446,
    lng:   8.5087255
  }
];

// Radius in dem ein Auftragsziel als "gleiche Adresse" wie ein fester Standort gilt (m)
const LOC_MATCH_M = 800;

// ─── In-memory Geofence state ─────────────────────────────────────────────────
// Feste Standorte:  Map< `${objectNo}:${locId}` → { locId, locName, arrivedAt, orderNo|null } >
const locTracker = new Map();
// Auftragsbasiert (alle anderen Ziele): Map< `${objectNo}:${orderNo}` → { orderNo, arrivedAt } >
const orderTracker = new Map();

// ─── Haversine-Distanz (Meter) ────────────────────────────────────────────────
function distance(lat1, lng1, lat2, lng2) {
  const R  = 6371000;
  const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lng2 - lng1) * Math.PI / 180;
  const a  = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ─── Hilfsfunktionen ──────────────────────────────────────────────────────────
function timeDiffMinutes(planned, actual) {
  if (!planned || !actual) return null;
  const a = new Date(planned), b = new Date(actual);
  if (isNaN(a) || isNaN(b)) return null;
  return Math.round((b - a) / 60000);
}

function timingLabel(diff) {
  if (diff === null)  return '';
  if (diff <= -5)     return `${Math.abs(diff)} Min. zu früh`;
  if (diff <= 10)     return 'Pünktlich';
  if (diff <= 30)     return `${diff} Min. Verspätung`;
  return `${diff} Min. zu spät`;
}

// Alle aktiven Aufträge eines Fahrzeugs aus der DB holen
function getActiveOrdersForVehicle(objectNo) {
  const orders = db.getOrders({ objectNo });
  return orders.filter(o =>
    o.order_state >= 100 && o.order_state < 400 &&
    o.destination_lat && o.destination_lat !== 0 &&
    o.destination_lng && o.destination_lng !== 0
  );
}

// Besten Auftrag für einen festen Standort finden (Ziel muss in Nähe sein)
function findOrderForLocation(objectNo, locLat, locLng) {
  const orders = getActiveOrdersForVehicle(objectNo);
  if (!orders.length) return null;
  const nearby = orders
    .map(o => ({ ...o, distToLoc: distance(o.destination_lat, o.destination_lng, locLat, locLng) }))
    .filter(o => o.distToLoc <= LOC_MATCH_M)
    .sort((a, b) => b.order_state - a.order_state || a.distToLoc - b.distToLoc);
  return nearby[0] || null;
}

// Prüfen ob Auftrags-Ziel einem festen Standort entspricht
function isFixedLocationOrder(order) {
  return HANDRICH_LOCATIONS.some(loc =>
    distance(order.destination_lat, order.destination_lng, loc.lat, loc.lng) <= LOC_MATCH_M
  );
}

function broadcastAndNotify(eventType, vehicle, orderNo, notifData) {
  const notif = db.insertNotification(notifData);
  global.broadcast({
    type:         'NOTIFICATION',
    eventType,
    notification: notif,
    vehicle,
    order:        orderNo ? db.getOrder(orderNo) : null
  });
  return notif;
}

// ─── Fahrzeug-Polling ──────────────────────────────────────────────────────────
async function pollVehicles() {
  try {
    const vehicles = await api.getVehicles();
    if (!vehicles.length) return;

    for (const v of vehicles) {
      db.upsertVehicle(v);
      await checkVehicleGeofences(v);
    }

    console.log(`[Poll] ${vehicles.length} Fahrzeuge aktualisiert`);
    global.broadcast({ type: 'VEHICLES_UPDATE', vehicles: db.getAllVehicles() });
  } catch (err) {
    console.error('[Poll] Fahrzeug-Fehler:', err.message);
  }
}

// ─── Haupt-Geofence-Check ──────────────────────────────────────────────────────
async function checkVehicleGeofences(vehicle) {
  const { object_no, latitude, longitude } = vehicle;
  if (!latitude || !longitude || latitude === 0 || longitude === 0) return;

  // ── System A: Feste Handrich-Standorte ──────────────────────────────────
  // Zwei-Schritt-Logik: Abfahrt feuert erst nach 2 aufeinanderfolgenden
  // "außerhalb"-Messungen. Kommt der LKW dazwischen zurück, wird keine
  // neue Ankunfts-Notification ausgelöst (GPS-Jitter-Schutz).
  for (const loc of HANDRICH_LOCATIONS) {
    const dist     = distance(latitude, longitude, loc.lat, loc.lng);
    const key      = `${object_no}:${loc.id}`;
    const isInside = dist <= GEOFENCE_M;
    const entry    = locTracker.get(key);   // undefined | { state:'inside'|'outside', ... }

    if (isInside) {
      if (!entry) {
        // Erstmalig drin → Ankunft
        const order = findOrderForLocation(object_no, loc.lat, loc.lng);
        await fireLocationArrival(vehicle, loc, order, dist);

      } else if (entry.state === 'outside') {
        // LKW war kurz draußen, aber wieder drin → kein neues Arrival, Reset
        entry.state     = 'inside';
        entry.outsideAt = null;
        locTracker.set(key, entry);
        console.log(`[Geo-A] RÜCKKEHR (kein Event)  ${vehicle.object_name} → ${loc.name}`);
      }
      // state === 'inside' → kein Handlungsbedarf

    } else {
      // Außerhalb
      if (!entry) {
        // Nicht verfolgt, nicht drin → nichts tun

      } else if (entry.state === 'inside') {
        // Gerade nach draußen gefahren – noch nicht als Abfahrt werten
        entry.state     = 'outside';
        entry.outsideAt = new Date().toISOString();
        locTracker.set(key, entry);

      } else if (entry.state === 'outside') {
        // Zweite Messung außerhalb → Abfahrt bestätigt, jetzt feuern
        await fireLocationDeparture(vehicle, loc, entry);
      }
    }
  }

  // ── System B: Auftragsbasiertes Geofencing für alle anderen Ziele ────────
  const activeOrders = getActiveOrdersForVehicle(object_no);

  for (const order of activeOrders) {
    // Überspringen wenn das Ziel einem festen Standort entspricht (System A übernimmt)
    if (isFixedLocationOrder(order)) continue;

    const dist     = distance(latitude, longitude, order.destination_lat, order.destination_lng);
    const key      = `${object_no}:order:${order.order_no}`;
    const isInside = dist <= GEOFENCE_M;
    const wasIn    = orderTracker.has(key);

    if (isInside && !wasIn) {
      await fireOrderArrival(vehicle, order, dist, key);
    } else if (!isInside && wasIn) {
      await fireOrderDeparture(vehicle, order, orderTracker.get(key), key);
    }
  }

  // Abfahrt erkennen: Aufträge die nicht mehr aktiv sind aber noch im Tracker
  for (const [key, state] of orderTracker) {
    if (!key.startsWith(`${object_no}:order:`)) continue;
    const orderNo = key.replace(`${object_no}:order:`, '');
    const stillActive = activeOrders.find(o => o.order_no === orderNo);
    if (!stillActive) {
      const order = db.getOrder(orderNo);
      if (order) await fireOrderDeparture(vehicle, order, state, key);
    }
  }
}

// ─── SYSTEM A: Feste Standorte ────────────────────────────────────────────────
async function fireLocationArrival(vehicle, loc, order, dist) {
  const now  = new Date().toISOString();
  const diff  = order ? timeDiffMinutes(order.planned_arrival, now) : null;
  const label = timingLabel(diff);

  locTracker.set(`${vehicle.object_no}:${loc.id}`, {
    state:     'inside',
    locId:     loc.id,
    locName:   loc.name,
    arrivedAt: now,
    orderNo:   order ? order.order_no : null,
    outsideAt: null
  });

  if (order) db.updateOrderArrival(order.order_no, now);

  const eventId = db.insertOrderEvent({
    order_no:         order?.order_no || '',
    object_no:        vehicle.object_no,
    vehicle_name:     vehicle.object_name,
    event_type:       'ARRIVAL',
    event_time:       now,
    old_state:        null,
    new_state:        null,
    new_state_text:   'Angekommen (Geofence)',
    vehicle_lat:      vehicle.latitude,
    vehicle_lng:      vehicle.longitude,
    destination_text: loc.addr,
    planned_time:     order?.planned_arrival || null,
    time_diff_minutes: diff,
    notes:            `${dist.toFixed(0)}m vom Standort${label ? ' · ' + label : ''}`
  });

  const notifType = diff === null ? 'ARRIVAL' : diff > 30 ? 'LATE' : diff < -5 ? 'EARLY' : 'ON_TIME';

  broadcastAndNotify('ARRIVAL', vehicle, order?.order_no || null, {
    type:        notifType,
    title:       `🟢 Ankunft: ${vehicle.object_name}`,
    message:     `${loc.name}${label ? '  ·  ' + label : ''}${order ? '  ·  ' + order.order_no : ''}`,
    order_no:    order?.order_no || '',
    object_no:   vehicle.object_no,
    vehicle_name: vehicle.object_name,
    destination: loc.addr,
    event_time:  now,
    time_diff_minutes: diff
  });

  console.log(`[Geo-A] ANKUNFT  ${vehicle.object_name} → ${loc.name} (${dist.toFixed(0)}m${order ? ', Auftrag ' + order.order_no : ''}${label ? ', ' + label : ''})`);
}

async function fireLocationDeparture(vehicle, loc, state) {
  const now      = new Date().toISOString();
  const duration = state.arrivedAt
    ? Math.round((new Date(now) - new Date(state.arrivedAt)) / 60000)
    : null;

  locTracker.delete(`${vehicle.object_no}:${loc.id}`);

  const order = state.orderNo ? db.getOrder(state.orderNo) : null;
  if (order) db.updateOrderDeparture(state.orderNo, now);

  db.insertOrderEvent({
    order_no:         state.orderNo || '',
    object_no:        vehicle.object_no,
    vehicle_name:     vehicle.object_name,
    event_type:       'DEPARTURE',
    event_time:       now,
    old_state:        null,
    new_state:        null,
    new_state_text:   'Abgefahren (Geofence)',
    vehicle_lat:      vehicle.latitude,
    vehicle_lng:      vehicle.longitude,
    destination_text: loc.addr,
    planned_time:     null,
    time_diff_minutes: duration,
    notes:            duration !== null ? `${duration} Min. vor Ort` : null
  });

  broadcastAndNotify('DEPARTURE', vehicle, state.orderNo || null, {
    type:        'DEPARTURE',
    title:       `🔵 Abfahrt: ${vehicle.object_name}`,
    message:     `${loc.name}${duration !== null ? '  ·  ' + duration + ' Min. vor Ort' : ''}${state.orderNo ? '  ·  ' + state.orderNo : ''}`,
    order_no:    state.orderNo || '',
    object_no:   vehicle.object_no,
    vehicle_name: vehicle.object_name,
    destination: loc.addr,
    event_time:  now,
    time_diff_minutes: duration
  });

  console.log(`[Geo-A] ABFAHRT  ${vehicle.object_name} ← ${loc.name} (${duration ?? '?'} Min. vor Ort)`);
}

// ─── SYSTEM B: Auftragsbasierte Ziele (nicht feste Standorte) ─────────────────
async function fireOrderArrival(vehicle, order, dist, key) {
  const now  = new Date().toISOString();
  const diff  = timeDiffMinutes(order.planned_arrival, now);
  const label = timingLabel(diff);

  orderTracker.set(key, {
    orderNo:   order.order_no,
    arrivedAt: now,
    destLat:   order.destination_lat,
    destLng:   order.destination_lng
  });

  db.updateOrderArrival(order.order_no, now);

  db.insertOrderEvent({
    order_no:         order.order_no,
    object_no:        vehicle.object_no,
    vehicle_name:     vehicle.object_name,
    event_type:       'ARRIVAL',
    event_time:       now,
    old_state:        null,
    new_state:        null,
    new_state_text:   'Angekommen (Geofence)',
    vehicle_lat:      vehicle.latitude,
    vehicle_lng:      vehicle.longitude,
    destination_text: order.destination_text,
    planned_time:     order.planned_arrival,
    time_diff_minutes: diff,
    notes:            `${dist.toFixed(0)}m vom Ziel${label ? ' · ' + label : ''}`
  });

  const notifType = diff === null ? 'ARRIVAL' : diff > 30 ? 'LATE' : diff < -5 ? 'EARLY' : 'ON_TIME';

  broadcastAndNotify('ARRIVAL', vehicle, order.order_no, {
    type:        notifType,
    title:       `🟢 Ankunft: ${vehicle.object_name}`,
    message:     `${order.destination_text || 'Ziel'}${label ? '  ·  ' + label : ''}`,
    order_no:    order.order_no,
    object_no:   vehicle.object_no,
    vehicle_name: vehicle.object_name,
    destination: order.destination_text,
    event_time:  now,
    time_diff_minutes: diff
  });

  console.log(`[Geo-B] ANKUNFT  ${vehicle.object_name} → ${order.destination_text} (${dist.toFixed(0)}m${label ? ', ' + label : ''})`);
}

async function fireOrderDeparture(vehicle, order, state, key) {
  const now      = new Date().toISOString();
  const duration = state.arrivedAt
    ? Math.round((new Date(now) - new Date(state.arrivedAt)) / 60000)
    : null;

  orderTracker.delete(key);

  db.updateOrderDeparture(order.order_no, now);

  db.insertOrderEvent({
    order_no:         order.order_no,
    object_no:        vehicle.object_no,
    vehicle_name:     vehicle.object_name,
    event_type:       'DEPARTURE',
    event_time:       now,
    old_state:        null,
    new_state:        null,
    new_state_text:   'Abgefahren (Geofence)',
    vehicle_lat:      vehicle.latitude,
    vehicle_lng:      vehicle.longitude,
    destination_text: order.destination_text,
    planned_time:     null,
    time_diff_minutes: duration,
    notes:            duration !== null ? `${duration} Min. vor Ort` : null
  });

  broadcastAndNotify('DEPARTURE', vehicle, order.order_no, {
    type:        'DEPARTURE',
    title:       `🔵 Abfahrt: ${vehicle.object_name}`,
    message:     `Von: ${order.destination_text || 'Ziel'}${duration !== null ? '  ·  ' + duration + ' Min. vor Ort' : ''}`,
    order_no:    order.order_no,
    object_no:   vehicle.object_no,
    vehicle_name: vehicle.object_name,
    destination: order.destination_text,
    event_time:  now,
    time_diff_minutes: duration
  });

  console.log(`[Geo-B] ABFAHRT  ${vehicle.object_name} ← ${order.destination_text} (${duration ?? '?'} Min.)`);
}

// ─── Auftrags-Polling ──────────────────────────────────────────────────────────
async function pollOrders() {
  try {
    const orders = await api.getOrders(30);
    if (!orders.length) return;

    for (const order of orders) {
      if (!order.order_no) continue;

      const existing = db.getOrder(order.order_no);
      const oldState = existing ? existing.order_state : null;

      db.upsertOrder(order);

      if (oldState !== null && oldState !== order.order_state) {
        db.insertOrderEvent({
          order_no:         order.order_no,
          object_no:        order.object_no,
          vehicle_name:     db.getVehicleName(order.object_no),
          event_type:       'STATE_CHANGE',
          event_time:       new Date().toISOString(),
          old_state:        String(oldState),
          new_state:        String(order.order_state),
          new_state_text:   order.order_state_text,
          vehicle_lat:      null,
          vehicle_lng:      null,
          destination_text: order.destination_text,
          planned_time:     null,
          time_diff_minutes: null,
          notes:            `Status: ${api.stateText(oldState)} → ${order.order_state_text}`
        });
        console.log(`[Order] ${order.order_no}: ${api.stateText(oldState)} → ${order.order_state_text}`);
      }
    }

    console.log(`[Poll] ${orders.length} Aufträge synchronisiert`);
    global.broadcast({ type: 'ORDERS_UPDATE', orders: db.getAllOrders() });
  } catch (err) {
    console.error('[Poll] Auftrags-Fehler:', err.message);
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────
function startPolling() {
  console.log(`[Poll] Start: Fahrzeuge alle ${VEHICLE_MS / 1000}s, Aufträge alle ${ORDER_MS / 1000}s`);
  console.log(`[Poll] Geofence-Radius: ${GEOFENCE_M}m`);
  console.log(`[Poll] Feste Standorte (${HANDRICH_LOCATIONS.length}):`);
  HANDRICH_LOCATIONS.forEach(l =>
    console.log(`         • ${l.name}  (${l.lat}, ${l.lng})`)
  );

  setTimeout(pollVehicles,  1500);
  setTimeout(pollOrders,    3000);

  setInterval(pollVehicles, VEHICLE_MS);
  setInterval(pollOrders,   ORDER_MS);
}

module.exports = { startPolling };
