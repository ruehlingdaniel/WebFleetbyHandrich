/* ═══════════════════════════════════════════════════════════════════════════
   WebFleet by Handrich – Frontend Application
   ══════════════════════════════════════════════════════════════════════════ */

// ─── State ───────────────────────────────────────────────────────────────────
const state = {
  vehicles:     {},   // object_no → vehicle
  orders:       {},   // order_no  → order
  notifications:[],
  markers:      {},   // object_no → L.marker
  destMarkers:  {},   // order_no  → L.marker
  routeLines:   {},   // object_no → L.polyline
  selectedVehicle: null,
  orderFilter:  'all',
  historyPage:  0,
  historyLimit: 50,
  historyFilter:'',
  showRoutes:   true,
  ws:           null
};

// Real WebFleet Connect state codes (matching webfleet-api.js)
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
  if (ORDER_STATES[code] !== undefined) return ORDER_STATES[code];
  if (code >= 400) return 'Erledigt';
  if (code >= 300) return 'Abgebrochen';
  if (code >= 200) return 'Aktiv';
  if (code >= 100) return 'Initiiert';
  return 'Unbekannt';
}

// Return CSS badge class for a real WebFleet state code
function stateBadgeClass(code) {
  if (code === 0)              return 'badge-0';   // gray  – not sent
  if (code >= 400)             return 'badge-5';   // teal  – completed
  if (code >= 300)             return 'badge-7';   // gray  – cancelled
  if (code === 250 || code === 260) return 'badge-4'; // green – arrived/departed
  if (code >= 200)             return 'badge-3';   // amber – in progress
  if (code >= 100)             return 'badge-1';   // blue  – sent/read
  return 'badge-0';
}

// True if the order is still active (not finished / not cancelled)
function isActiveOrder(code) {
  return code >= 100 && code < 300;
}

// ─── Fixed Handrich locations (mirrors polling.js) ───────────────────────────
const HANDRICH_LOCATIONS = [
  { id: 'neustadt',    name: 'Neustadt · Landauer Str. 281',   addr: 'Landauer Str. 281, 67434 Neustadt a.d. Weinstraße', lat: 49.3380596, lng: 8.1521211 },
  { id: 'alsheim',     name: 'Alsheim · Nossenerstraße 1-5',    addr: 'Nossenerstraße 1-5, 67577 Alsheim',                 lat: 49.7703124, lng: 8.3486204 },
  { id: 'frankenthal', name: 'Frankenthal · Industriestr. 53', addr: 'Industriestr. 53, 67227 Frankenthal',               lat: 49.5500921, lng: 8.3401680 },
  { id: 'gruenstadt',  name: 'Grünstadt · Siemensstraße 2',    addr: 'Siemensstraße 2, 67269 Grünstadt',                  lat: 49.5575886, lng: 8.1752467 },
  { id: 'waghausel',   name: 'Waghäusel · Adlerstraße 1',      addr: 'Adlerstraße 1, 68753 Waghäusel',                    lat: 49.2391446, lng: 8.5087255 }
];

// ─── Leaflet Map ──────────────────────────────────────────────────────────────
const map = L.map('map', {
  center: [51.1657, 10.4515],   // Germany center
  zoom: 7,
  zoomControl: true,
  attributionControl: true
});

L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
  attribution: '© OpenStreetMap, © CartoDB',
  subdomains: 'abcd', maxZoom: 19
}).addTo(map);

// Move zoom control to bottom-left
map.zoomControl.setPosition('bottomleft');

// ─── Fixed Handrich location markers ─────────────────────────────────────────
function createHandrichIcon() {
  return L.divIcon({
    className: '',
    html: `<div style="
      background:#3b82f6;border:2px solid #1d4ed8;border-radius:50% 50% 50% 0;
      width:20px;height:20px;transform:rotate(-45deg);
      box-shadow:0 2px 6px rgba(0,0,0,.5);
      display:flex;align-items:center;justify-content:center;
    "><span style="transform:rotate(45deg);font-size:9px;color:#fff;display:block;text-align:center">H</span></div>`,
    iconSize:   [20, 20],
    iconAnchor: [10, 20],
    popupAnchor:[0, -22]
  });
}

HANDRICH_LOCATIONS.forEach(loc => {
  const marker = L.marker([loc.lat, loc.lng], {
    icon:  createHandrichIcon(),
    title: loc.name,
    zIndexOffset: -100   // behind truck markers
  }).addTo(map);

  marker.bindPopup(`
    <div style="font-size:12px">
      <div style="font-weight:700;color:#3b82f6;margin-bottom:6px">🏢 ${loc.name}</div>
      <div style="color:#94a3b8">${loc.addr}</div>
    </div>
  `, { maxWidth: 220 });

  // Geofence-Kreis (300m)
  L.circle([loc.lat, loc.lng], {
    radius: 300,
    color:  '#3b82f6',
    weight: 1,
    fillColor: '#3b82f6',
    fillOpacity: 0.06,
    dashArray: '4 4'
  }).addTo(map);
});

// ─── Truck Marker SVG ─────────────────────────────────────────────────────────
function truckSvg(color, rotation) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="40" height="40">
    <g transform="rotate(${rotation},20,20)">
      <!-- Arrow/truck shape pointing UP -->
      <polygon points="20,4 30,28 20,22 10,28" fill="${color}" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/>
      <circle cx="20" cy="20" r="3" fill="#000" opacity="0.4"/>
    </g>
  </svg>`;
}

function getVehicleColor(v) {
  if (!v) return '#64748b';
  if (v.speed > 5) return '#22c55e';   // moving  → green
  if (v.ignition)  return '#f59e0b';   // idle    → amber
  return '#ef4444';                     // stopped → red
}

function getVehicleStatus(v) {
  if (!v) return 'stopped';
  if (v.speed > 5) return 'moving';
  if (v.ignition)  return 'idle';
  return 'stopped';
}

function createTruckIcon(vehicle) {
  const color = getVehicleColor(vehicle);
  const rotation = vehicle?.course || 0;
  return L.divIcon({
    className: '',
    html: `<div class="truck-marker">${truckSvg(color, rotation)}</div>`,
    iconSize:   [40, 40],
    iconAnchor: [20, 20],
    popupAnchor:[0, -20]
  });
}

function createDestIcon() {
  return L.divIcon({
    className: '',
    html: `<div style="font-size:20px;line-height:1;filter:drop-shadow(0 2px 4px rgba(0,0,0,.5))">📍</div>`,
    iconSize:   [24, 24],
    iconAnchor: [12, 24],
    popupAnchor:[0, -24]
  });
}

// ─── Map: update vehicle marker ───────────────────────────────────────────────
function updateVehicleMarker(vehicle) {
  const { object_no, latitude, longitude } = vehicle;
  if (!latitude || !longitude || (latitude === 0 && longitude === 0)) return;

  const pos  = [latitude, longitude];
  const icon = createTruckIcon(vehicle);
  const activeOrder = findActiveOrderForVehicle(object_no);

  if (state.markers[object_no]) {
    state.markers[object_no].setLatLng(pos).setIcon(icon);
  } else {
    const marker = L.marker(pos, { icon, title: vehicle.object_name }).addTo(map);
    marker.on('click', () => showVehiclePopup(vehicle, marker));
    state.markers[object_no] = marker;
  }

  // Update popup if open
  if (state.markers[object_no].isPopupOpen()) {
    showVehiclePopup(vehicle, state.markers[object_no]);
  }

  // Update route line
  if (state.showRoutes && activeOrder) {
    updateRouteLine(object_no, pos, activeOrder);
  } else {
    removeRouteLine(object_no);
  }
}

function updateRouteLine(objectNo, vehiclePos, order) {
  if (!order.destination_lat || !order.destination_lng) return;
  const destPos = [order.destination_lat, order.destination_lng];
  if (state.routeLines[objectNo]) {
    state.routeLines[objectNo].setLatLngs([vehiclePos, destPos]);
  } else {
    state.routeLines[objectNo] = L.polyline([vehiclePos, destPos], {
      color: '#3b82f6', weight: 2, dashArray: '6 4', opacity: 0.6
    }).addTo(map);
  }
}

function removeRouteLine(objectNo) {
  if (state.routeLines[objectNo]) {
    map.removeLayer(state.routeLines[objectNo]);
    delete state.routeLines[objectNo];
  }
}

function updateDestMarker(order) {
  if (!order.destination_lat || !order.destination_lng) return;
  if (order.destination_lat === 0 && order.destination_lng === 0) return;
  // Only show destinations for active orders (state 1–4)
  if (order.order_state > 4 || order.order_state === 0) {
    removeDestMarker(order.order_no);
    return;
  }

  const pos = [order.destination_lat, order.destination_lng];
  if (state.destMarkers[order.order_no]) {
    state.destMarkers[order.order_no].setLatLng(pos);
  } else {
    const m = L.marker(pos, { icon: createDestIcon(), title: order.destination_text }).addTo(map);
    m.on('click', () => openOrderModal(order.order_no));
    state.destMarkers[order.order_no] = m;
  }

  state.destMarkers[order.order_no].bindTooltip(
    `<b>${order.order_no}</b><br>${order.destination_text}`,
    { direction: 'top', className: 'leaflet-tooltip-dark' }
  );
}

function removeDestMarker(orderNo) {
  if (state.destMarkers[orderNo]) {
    map.removeLayer(state.destMarkers[orderNo]);
    delete state.destMarkers[orderNo];
  }
}

// ─── Popups ───────────────────────────────────────────────────────────────────
function showVehiclePopup(vehicle, marker) {
  const order = findActiveOrderForVehicle(vehicle.object_no);
  const status = getVehicleStatus(vehicle);
  const statusLabel = { moving: 'Fahrend', idle: 'Leerlauf', stopped: 'Geparkt' }[status];

  let orderHtml = '';
  if (order) {
    orderHtml = `
      <hr class="popup-divider"/>
      <div class="popup-order-title">Aktueller Auftrag</div>
      <div class="popup-row"><i class="fas fa-hashtag"></i><span>${order.order_no}</span></div>
      <div class="popup-row"><i class="fas fa-map-marker-alt"></i><span>${order.destination_text || '–'}</span></div>
      <div class="popup-row"><i class="fas fa-info-circle"></i><span>${order.order_state_text || stateText(order.order_state)}</span></div>
      <button class="popup-btn" onclick="openOrderModal('${order.order_no}')">
        <i class="fas fa-history"></i> Auftragsdetails & Historie
      </button>`;
  }

  const html = `
    <div class="popup-title"><i class="fas fa-truck" style="color:#3b82f6"></i> ${vehicle.object_name}</div>
    <div class="popup-row"><i class="fas fa-tachometer-alt"></i><span>${Math.round(vehicle.speed)} km/h · ${statusLabel}</span></div>
    <div class="popup-row"><i class="fas fa-compass"></i><span>${vehicle.course}°</span></div>
    <div class="popup-row"><i class="fas fa-map-pin"></i><span>${vehicle.position_text || `${vehicle.latitude?.toFixed(4)}, ${vehicle.longitude?.toFixed(4)}`}</span></div>
    ${vehicle.driver_name ? `<div class="popup-row"><i class="fas fa-user"></i><span>${vehicle.driver_name}</span></div>` : ''}
    ${vehicle.fuel_level > 0 ? `<div class="popup-row">
      <i class="fas fa-gas-pump" style="color:${vehicle.fuel_level < 20 ? 'var(--danger)' : vehicle.fuel_level < 35 ? 'var(--warning)' : 'inherit'}"></i>
      <span style="color:${vehicle.fuel_level < 20 ? 'var(--danger)' : vehicle.fuel_level < 35 ? 'var(--warning)' : 'inherit'};font-weight:${vehicle.fuel_level < 35 ? '600' : 'normal'}">
        ${Math.round(vehicle.fuel_level)} %${vehicle.fuel_level < 20 ? ' ⚠️' : ''}
      </span></div>` : ''}
    ${orderHtml}`;

  const drvEscP = (vehicle.driver_name || '').replace(/'/g, "\\'");
  const nameEscP = vehicle.object_name.replace(/'/g, "\\'");
  const msgBtn = `
    <button class="popup-btn popup-btn-msg"
      onclick="openMsgModal('${vehicle.object_no}','${nameEscP}','${drvEscP}')">
      <i class="fas fa-comment-dots"></i> Nachricht senden
    </button>`;
  marker.bindPopup(html + msgBtn, { maxWidth: 280 }).openPopup();
}

// ─── Vehicle sidebar ──────────────────────────────────────────────────────────
function renderVehicleList() {
  const list = document.getElementById('vehicleList');
  const search = document.getElementById('searchVehicles').value.toLowerCase();
  const vehicles = Object.values(state.vehicles)
    .filter(v => !search || v.object_name.toLowerCase().includes(search))
    .sort((a, b) => a.object_name.localeCompare(b.object_name));

  if (!vehicles.length) {
    list.innerHTML = '<div class="empty-state"><i class="fas fa-truck-slash"></i><p>Keine Fahrzeuge gefunden</p></div>';
    return;
  }

  list.innerHTML = vehicles.map(v => {
    const status = getVehicleStatus(v);
    const activeOrder = findActiveOrderForVehicle(v.object_no);
    const selected = state.selectedVehicle === v.object_no ? 'selected' : '';

    const drvEsc = (v.driver_name || '').replace(/'/g, "\\'");
    const nameEsc = v.object_name.replace(/'/g, "\\'");
    return `<div class="vehicle-card ${selected}" onclick="selectVehicle('${v.object_no}')">
      <div class="vehicle-card-header">
        <div class="vehicle-icon ${status}">
          <i class="fas fa-truck"></i>
        </div>
        <span class="vehicle-name">${v.object_name}</span>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0">
          <span class="vehicle-speed">${Math.round(v.speed)} km/h</span>
          <button class="btn-msg-sm" title="Nachricht senden"
            onclick="event.stopPropagation();openMsgModal('${v.object_no}','${nameEsc}','${drvEsc}')">
            <i class="fas fa-comment-dots"></i>
          </button>
        </div>
      </div>
      <div class="vehicle-meta">
        ${v.driver_name ? `<div class="vehicle-meta-row"><i class="fas fa-user"></i><span>${v.driver_name}</span></div>` : ''}
        ${v.position_text ? `<div class="vehicle-meta-row"><i class="fas fa-map-pin"></i><span>${v.position_text}</span></div>` : ''}
        ${activeOrder ? `<div class="vehicle-meta-row"><i class="fas fa-clipboard-check"></i><span>${activeOrder.destination_text || activeOrder.order_no}</span></div>` : ''}
      </div>
    </div>`;
  }).join('');
}

// ─── Order sidebar ────────────────────────────────────────────────────────────
function renderOrderList() {
  const list = document.getElementById('orderList');
  const search = document.getElementById('searchOrders').value.toLowerCase();
  const filterState = state.orderFilter;

  let orders = Object.values(state.orders)
    .filter(o => {
      if (search && !o.order_no.toLowerCase().includes(search) &&
          !(o.destination_text || '').toLowerCase().includes(search) &&
          !(o.order_text || '').toLowerCase().includes(search)) return false;
      if (filterState === 'active')    return isActiveOrder(o.order_state);
      if (filterState === 'onsite')    return o.order_state >= 200 && o.order_state < 300;
      if (filterState === 'done')      return o.order_state >= 400;
      if (filterState === 'cancelled') return o.order_state >= 300 && o.order_state < 400;
      return true;  // 'all'
    })
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));

  if (!orders.length) {
    list.innerHTML = '<div class="empty-state"><i class="fas fa-clipboard-slash"></i><p>Keine Aufträge gefunden</p></div>';
    return;
  }

  list.innerHTML = orders.map(o => {
    const vehicle = state.vehicles[o.object_no];
    const vName = o.vehicle_name || vehicle?.object_name || o.object_no || '–';
    const planned = o.planned_arrival ? formatDate(o.planned_arrival) : '';
    const sText = o.order_state_text || stateText(o.order_state);
    const sBadge = stateBadgeClass(o.order_state);
    return `<div class="order-card" onclick="openOrderModal('${o.order_no}')">
      <div class="order-card-header">
        <span class="order-no">${o.order_no}</span>
        <span class="order-state-badge ${sBadge}">${sText}</span>
      </div>
      <div class="order-dest">${o.destination_text || o.order_text || '–'}</div>
      <div class="order-vehicle"><i class="fas fa-truck"></i>${vName}</div>
      ${planned ? `<div class="order-time"><i class="fas fa-clock"></i> Geplant: ${planned}</div>` : ''}
    </div>`;
  }).join('');
}

// ─── Auftragsposition-Parser ──────────────────────────────────────────────────
// Parst strukturierten WebFleet-Auftragstext:
// "6. Lagerverkauf: Buswendeplatz\nLitschengarten/Ecke Hauptstr. 76833 Walsheim\nKLS 1310362"
function parseOrderPosition(text) {
  if (!text || !text.trim()) return null;
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const m = lines[0]?.match(/^(\d+)\.\s+([^:]+):\s*(.*)$/);
  if (!m) return null;
  return {
    position:    parseInt(m[1]),
    type:        m[2].trim(),
    description: m[3].trim(),
    address:     lines[1] || '',
    docRef:      lines[2] || ''   // z.B. "KLS 1310362" oder "KDA 1027524"
  };
}

// Baut die HTML-Darstellung einer Auftragsposition
function renderPositionCard(order) {
  const pos = parseOrderPosition(order.order_text);

  if (pos) {
    // Lieferschein-Nummer hervorheben (KLS / KDA / …) und klickbar machen
    const isKLS = pos.docRef && /^[A-Z]+\s*\d+$/.test(pos.docRef.trim());
    const docHtml = pos.docRef
      ? `<div class="position-row">
           <i class="fas fa-file-alt"></i>
           <span>Lieferschein: ${isKLS
             ? `<span class="doc-ref kls-clickable" onclick="loadKLSPositions('${pos.docRef.trim()}')">${pos.docRef}</span>`
             : `<span class="doc-ref">${pos.docRef}</span>`
           }</span>
         </div>`
      : '';
    const descHtml = pos.description
      ? `<div class="position-row"><i class="fas fa-building"></i><span>${pos.description}</span></div>`
      : '';
    const addrHtml = pos.address
      ? `<div class="position-row"><i class="fas fa-map-marker-alt"></i><span>${pos.address}</span></div>`
      : '';

    return `
      <h4 class="modal-section-label"><i class="fas fa-box"></i> Auftragsposition</h4>
      <div class="position-card">
        <div class="position-card-header">
          <span class="position-badge">Pos. ${pos.position}</span>
          <span class="position-type">${pos.type}</span>
        </div>
        ${descHtml}${addrHtml}${docHtml}
      </div>
      <div id="klsPositionsSection"></div>`;

  } else if (order.order_text && order.order_text.trim()) {
    // Freitext (z.B. "Rückfahrt")
    return `
      <h4 class="modal-section-label"><i class="fas fa-clipboard"></i> Beschreibung</h4>
      <div class="position-card plain">
        <div class="position-row">
          <i class="fas fa-align-left"></i>
          <span>${order.order_text.replace(/\r?\n/g, '<br>')}</span>
        </div>
      </div>`;
  }
  return '';
}

// ─── Order Modal ──────────────────────────────────────────────────────────────
async function openOrderModal(orderNo) {
  const order = state.orders[orderNo];
  if (!order) return;

  // Close any open Leaflet popup so it doesn't sit above the modal
  map.closePopup();

  const vehicle = state.vehicles[order.object_no];
  const vName = vehicle?.object_name || order.vehicle_name || order.object_no || '–';

  document.getElementById('modalTitle').textContent = `Auftrag ${orderNo}`;

  // Fetch history
  let history = [];
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(orderNo)}/history`);
    history = await res.json();
  } catch (e) { console.error(e); }

  const body = document.getElementById('modalBody');

  const plannedArr = order.planned_arrival ? formatDate(order.planned_arrival) : '–';
  const actualArr  = order.actual_arrival  ? formatDate(order.actual_arrival)  : '–';
  const plannedDep = order.planned_departure ? formatDate(order.planned_departure) : '–';
  const actualDep  = order.actual_departure  ? formatDate(order.actual_departure)  : '–';

  let diffHtml = '';
  if (order.actual_arrival && order.planned_arrival) {
    const diff = Math.round((new Date(order.actual_arrival) - new Date(order.planned_arrival)) / 60000);
    const cls  = diff > 10 ? 'diff-positive' : diff < -5 ? 'diff-negative' : 'diff-neutral';
    const lbl  = diff > 0 ? `+${diff} Min.` : `${diff} Min.`;
    diffHtml = `<span class="${cls}">${lbl}</span>`;
  }

  const contactName  = order.contact_name  || order.service_text || '–';
  const contactPhone = order.contact_phone || '–';
  const driverName   = order.driver_name   || vName;

  const sText  = order.order_state_text || stateText(order.order_state);
  const sBadge = stateBadgeClass(order.order_state);

  // Letzte Statusmeldung aus raw_data holen
  let driverMsgHtml = '';
  try {
    const raw = order.raw_data ? JSON.parse(order.raw_data) : {};
    const msg = (raw.orderstate_msgtext || '').trim();
    if (msg) {
      driverMsgHtml = `
        <div class="driver-msg">
          <i class="fas fa-comment-dots"></i>
          <span>${msg}</span>
        </div>`;
    }
  } catch (_) {}

  // Auftragsposition parsen
  const positionHtml = renderPositionCard(order);

  // Für KLS-Aufträge (Oracle-Quelle): Positions-Button direkt anzeigen
  let klsSourceHtml = '';
  try {
    const raw = order.raw_data ? JSON.parse(order.raw_data) : {};
    if (raw.source === 'KLS') {
      klsSourceHtml = `
        <div id="klsPositionsSection">
          <h4 class="modal-section-label">
            <i class="fas fa-list-ol"></i> Lieferpositionen
            <button class="kls-pos-btn" onclick="loadKLSPositions('${order.order_no}')">
              <i class="fas fa-sync-alt"></i> Laden
            </button>
          </h4>
          <div id="klsPositionsContent"><p class="kls-pos-hint">Klicke „Laden" um die Positionen aus dem KLS abzurufen.</p></div>
        </div>`;
    }
  } catch (_) {}

  body.innerHTML = `
    <div class="detail-grid">
      <div class="detail-item"><label>Auftrag-Nr.</label><span>${order.order_no}</span></div>
      <div class="detail-item"><label>Status</label><span class="order-state-badge ${sBadge}">${sText}</span></div>
      <div class="detail-item"><label>Fahrzeug</label><span>${vName}</span></div>
      <div class="detail-item"><label>Fahrer</label><span>${driverName}</span></div>
      <div class="detail-item"><label>Zieladresse</label><span>${order.destination_text || '–'}</span></div>
      <div class="detail-item"><label>Kontakt</label><span>${contactName}${contactPhone !== '–' ? '<br><a href="tel:' + contactPhone + '" style="color:var(--primary)">' + contactPhone + '</a>' : ''}</span></div>
      <div class="detail-item"><label>Geplante Ankunft</label><span>${plannedArr}</span></div>
      <div class="detail-item"><label>Tatsächliche Ankunft</label><span>${actualArr} ${diffHtml}</span></div>
      <div class="detail-item"><label>Geplante Abfahrt</label><span>${plannedDep}</span></div>
      <div class="detail-item"><label>Tatsächliche Abfahrt</label><span>${actualDep}</span></div>
    </div>

    ${positionHtml}
    ${klsSourceHtml}
    ${driverMsgHtml}

    <h4 class="modal-section-label"><i class="fas fa-history"></i> Ereignis-Timeline</h4>

    ${history.length === 0
      ? '<p style="color:var(--text-muted);font-size:13px;margin-bottom:16px">Noch keine Ereignisse aufgezeichnet.</p>'
      : `<div class="timeline">
        ${history.map(e => `
          <div class="timeline-item">
            <div class="timeline-dot ${e.event_type}"></div>
            <div class="timeline-time">${formatDate(e.event_time)}</div>
            <div class="timeline-title">${eventLabel(e)}</div>
            ${e.notes ? `<div class="timeline-note">${e.notes}</div>` : ''}
            ${e.time_diff_minutes !== null && e.time_diff_minutes !== undefined && e.event_type === 'ARRIVAL'
              ? `<div class="timeline-note ${e.time_diff_minutes > 10 ? 'diff-positive' : 'diff-negative'}">${diffLabel(e.time_diff_minutes)}</div>`
              : ''}
          </div>`).join('')}
      </div>`}`;

  document.getElementById('orderModal').classList.add('open');

  // Pan to destination on map
  if (order.destination_lat && order.destination_lng) {
    map.setView([order.destination_lat, order.destination_lng], 13);
  }
}

// ─── KLS Positionen laden & anzeigen ──────────────────────────────────────────
async function loadKLSPositions(refStr) {
  const ref = refStr.replace(/\s+/g, ''); // "KLS 1310364" → "KLS1310364"

  // Container finden: entweder klsPositionsContent (KLS-Auftrag) oder klsPositionsSection (WebFleet-Ref)
  let container = document.getElementById('klsPositionsContent');
  if (!container) {
    const section = document.getElementById('klsPositionsSection');
    if (!section) return;
    section.innerHTML = `
      <h4 class="modal-section-label"><i class="fas fa-list-ol"></i> Lieferpositionen – ${refStr}</h4>
      <div id="klsPositionsContent"></div>`;
    container = document.getElementById('klsPositionsContent');
  }

  container.innerHTML = '<p class="kls-pos-hint"><i class="fas fa-spinner fa-spin"></i> Lade Positionen…</p>';

  try {
    const res  = await fetch(`/api/kls/${encodeURIComponent(ref)}/positions`);
    const rows = await res.json();

    if (!res.ok) throw new Error(rows.error || 'Fehler');
    if (!rows.length) {
      container.innerHTML = '<p class="kls-pos-hint">Keine Positionen gefunden.</p>';
      return;
    }

    const totalGew   = rows.reduce((s, r) => s + (r.GEWICHT || 0), 0);
    const totalBetrag = rows.reduce((s, r) => s + (r.BETRAG || 0), 0);

    container.innerHTML = `
      <table class="kls-pos-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Artikel</th>
            <th class="num">Menge</th>
            <th class="num">Einzelpreis</th>
            <th class="num">Betrag</th>
            <th class="num">Gewicht kg</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td class="pos-num">${r.POS}</td>
              <td>
                <div class="pos-bez1">${r.BEZ1 || '–'}</div>
                ${r.BEZ2 && r.BEZ2.trim() ? `<div class="pos-bez2">${r.BEZ2.trim()}</div>` : ''}
              </td>
              <td class="num">${r.MENGE != null ? r.MENGE : '–'} ${r.EINHEIT || ''}</td>
              <td class="num">${r.EINZELPREIS != null ? r.EINZELPREIS.toFixed(2) + ' €' : '–'}</td>
              <td class="num">${r.BETRAG != null ? r.BETRAG.toFixed(2) + ' €' : '–'}</td>
              <td class="num">${r.GEWICHT ? (r.GEWICHT / 1000).toFixed(2) : '–'}</td>
            </tr>`).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="4" class="foot-label">Gesamt (${rows.length} Pos.)</td>
            <td class="num foot-val">${totalBetrag.toFixed(2)} €</td>
            <td class="num foot-val">${(totalGew / 1000).toFixed(2)} t</td>
          </tr>
        </tfoot>
      </table>`;
  } catch (e) {
    container.innerHTML = `<p class="kls-pos-hint kls-pos-error"><i class="fas fa-exclamation-circle"></i> ${e.message}</p>`;
  }
}

function eventLabel(e) {
  switch (e.event_type) {
    case 'ARRIVAL':      return `<i class="fas fa-map-marker-alt" style="color:#22c55e"></i> Angekommen bei ${e.destination_text || '–'}`;
    case 'DEPARTURE':    return `<i class="fas fa-truck" style="color:#3b82f6"></i> Abgefahren von ${e.destination_text || '–'}`;
    case 'STATE_CHANGE': return `<i class="fas fa-exchange-alt" style="color:#f59e0b"></i> ${e.notes || `Status → ${e.new_state_text}`}`;
    default: return e.event_type;
  }
}

function diffLabel(diff) {
  if (diff > 30)  return `${diff} Min. Verspätung`;
  if (diff > 10)  return `${diff} Min. Verspätung`;
  if (diff < -5)  return `${Math.abs(diff)} Min. zu früh`;
  return 'Pünktlich';
}

// ─── Notifications ────────────────────────────────────────────────────────────
function renderNotifications() {
  const list = document.getElementById('notifList');
  const notifs = state.notifications;

  const badge = document.getElementById('notifBadge');
  const unread = notifs.filter(n => !n.is_read).length;
  if (unread > 0) {
    badge.textContent = unread > 99 ? '99+' : unread;
    badge.style.display = 'flex';
  } else {
    badge.style.display = 'none';
  }

  if (!notifs.length) {
    list.innerHTML = '<div class="empty-state"><i class="fas fa-bell-slash"></i><p>Keine Benachrichtigungen</p></div>';
    return;
  }

  const icons = {
    ARRIVAL: 'fa-map-marker-alt',
    DEPARTURE: 'fa-truck',
    LATE: 'fa-clock',
    EARLY: 'fa-bolt',
    ON_TIME: 'fa-check-circle'
  };

  list.innerHTML = notifs.map(n => `
    <div class="notif-item ${n.is_read ? '' : 'unread'}" onclick="markRead(${n.id}, '${n.order_no}')">
      <div class="notif-icon ${n.type}">
        <i class="fas ${icons[n.type] || 'fa-bell'}"></i>
      </div>
      <div class="notif-content">
        <div class="notif-title">${n.title}</div>
        <div class="notif-message">${n.message}</div>
        <div class="notif-time">${formatRelative(n.created_at)}</div>
      </div>
    </div>`).join('');
}

async function markRead(id, orderNo) {
  await fetch(`/api/notifications/${id}/read`, { method: 'POST' });
  const notif = state.notifications.find(n => n.id === id);
  if (notif) notif.is_read = 1;
  renderNotifications();
  if (orderNo) openOrderModal(orderNo);
}

// ─── History panel ────────────────────────────────────────────────────────────
async function loadHistory() {
  const offset = state.historyPage * state.historyLimit;
  const filter = state.historyFilter;
  const res = await fetch(`/api/history?limit=${state.historyLimit + 1}&offset=${offset}`);
  let data = await res.json();

  if (filter) data = data.filter(e => e.event_type === filter);

  const hasNext = data.length > state.historyLimit;
  const rows = data.slice(0, state.historyLimit);

  document.getElementById('historyPage').textContent = `Seite ${state.historyPage + 1}`;
  document.getElementById('btnHistoryPrev').disabled = state.historyPage === 0;
  document.getElementById('btnHistoryNext').disabled = !hasNext;

  const tbody = document.getElementById('historyBody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">Keine Einträge</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(e => {
    const diffHtml = (e.time_diff_minutes !== null && e.time_diff_minutes !== undefined && e.event_type === 'ARRIVAL')
      ? `<span class="${e.time_diff_minutes > 10 ? 'diff-positive' : e.time_diff_minutes < -5 ? 'diff-negative' : 'diff-neutral'}">
           ${e.time_diff_minutes > 0 ? '+' : ''}${e.time_diff_minutes} Min.
         </span>`
      : '–';

    return `<tr>
      <td>${formatDate(e.event_time)}</td>
      <td><span class="event-badge ${e.event_type}">${e.event_type === 'ARRIVAL' ? 'Ankunft' : e.event_type === 'DEPARTURE' ? 'Abfahrt' : 'Status'}</span></td>
      <td>${e.vehicle_name || e.object_no || '–'}</td>
      <td><a href="#" onclick="openOrderModal('${e.order_no}');return false" style="color:var(--primary)">${e.order_no}</a></td>
      <td>${e.destination_text || e.dest || '–'}</td>
      <td>${diffHtml}</td>
      <td>${e.notes || '–'}</td>
    </tr>`;
  }).join('');
}

// ─── Toast notifications ──────────────────────────────────────────────────────
function showToast(notif) {
  const icons = {
    ARRIVAL: '🟢', DEPARTURE: '🔵', LATE: '🔴', EARLY: '🟣', ON_TIME: '✅'
  };
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${notif.type}`;
  toast.innerHTML = `
    <span class="toast-icon">${icons[notif.type] || '🔔'}</span>
    <div class="toast-content">
      <div class="toast-title">${notif.title}</div>
      <div class="toast-message">${notif.message}</div>
    </div>
    <button class="toast-close" onclick="this.parentElement.remove()">
      <i class="fas fa-times"></i>
    </button>`;

  toast.addEventListener('click', (e) => {
    if (e.target.closest('.toast-close')) return;
    if (notif.order_no) openOrderModal(notif.order_no);
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 300);
  });

  container.appendChild(toast);

  // Auto-remove after 8 seconds
  setTimeout(() => {
    if (toast.parentElement) {
      toast.classList.add('leaving');
      setTimeout(() => toast.remove(), 300);
    }
  }, 8000);

  // Native browser notification
  if (Notification.permission === 'granted') {
    new Notification(notif.title, {
      body: notif.message,
      icon: '/favicon.ico',
      tag: notif.order_no || 'webfleet'
    });
  }
}

// ─── WebSocket ────────────────────────────────────────────────────────────────
function connectWebSocket() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}`);
  state.ws = ws;

  ws.addEventListener('open', () => {
    document.getElementById('connDot').className = 'connection-dot connected';
    console.log('[WS] Verbunden');
  });

  ws.addEventListener('close', () => {
    document.getElementById('connDot').className = 'connection-dot disconnected';
    console.log('[WS] Getrennt – Wiederverbindung in 5s…');
    setTimeout(connectWebSocket, 5000);
  });

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    handleMessage(msg);
  });

  ws.addEventListener('error', () => {
    ws.close();
  });
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'INITIAL_DATA':
      applyVehicles(msg.vehicles || []);
      applyOrders(msg.orders || []);
      applyNotifications(msg.notifications || []);
      updateStats();
      fitMapToBounds();
      break;

    case 'VEHICLES_UPDATE':
      applyVehicles(msg.vehicles || []);
      updateStats();
      document.getElementById('lastUpdate').textContent =
        'Letzte Aktualisierung: ' + new Date().toLocaleTimeString('de-DE');
      break;

    case 'ORDERS_UPDATE':
      applyOrders(msg.orders || []);
      updateStats();
      break;

    case 'NOTIFICATION':
      if (msg.notification) {
        state.notifications.unshift(msg.notification);
        renderNotifications();
        showToast(msg.notification);
        // Reload history if panel is open
        if (document.getElementById('historyPanel').classList.contains('open')) {
          loadHistory();
        }
      }
      break;
  }
}

function applyVehicles(vehicles) {
  vehicles.forEach(v => {
    state.vehicles[v.object_no] = v;
    updateVehicleMarker(v);
  });
  renderVehicleList();
}

function applyOrders(orders) {
  orders.forEach(o => {
    state.orders[o.order_no] = o;
    updateDestMarker(o);
  });
  renderOrderList();
}

function applyNotifications(notifs) {
  state.notifications = notifs;
  renderNotifications();
}

// ─── Map helpers ──────────────────────────────────────────────────────────────
function fitMapToBounds() {
  const points = Object.values(state.vehicles)
    .filter(v => v.latitude && v.longitude && !(v.latitude === 0 && v.longitude === 0))
    .map(v => [v.latitude, v.longitude]);
  if (points.length > 0) {
    map.fitBounds(L.latLngBounds(points).pad(0.15));
  }
}

function findActiveOrderForVehicle(objectNo) {
  // First check the vehicle's current_order field (fastest)
  const vehicle = state.vehicles[objectNo];
  if (vehicle?.current_order && state.orders[vehicle.current_order]) {
    return state.orders[vehicle.current_order];
  }
  // Fallback: find any active order for this vehicle
  return Object.values(state.orders).find(
    o => o.object_no === objectNo && o.order_state > 0 && o.order_state < 400
  ) || null;
}

// ─── Stats bar ────────────────────────────────────────────────────────────────
function updateStats() {
  const vehicleCount = Object.keys(state.vehicles).length;
  const orderCount   = Object.keys(state.orders).length;
  const activeCount  = Object.values(state.orders).filter(o => isActiveOrder(o.order_state)).length;

  document.getElementById('statVehicles').textContent = vehicleCount;
  document.getElementById('statOrders').textContent   = orderCount;
  document.getElementById('statActive').textContent   = activeCount;
}

// ─── UI event handlers ────────────────────────────────────────────────────────
function selectVehicle(objectNo) {
  state.selectedVehicle = objectNo;
  const vehicle = state.vehicles[objectNo];
  if (vehicle && vehicle.latitude) {
    map.setView([vehicle.latitude, vehicle.longitude], 14);
    if (state.markers[objectNo]) {
      showVehiclePopup(vehicle, state.markers[objectNo]);
    }
  }
  renderVehicleList();
}

// ─── Fahrerzeiten ─────────────────────────────────────────────────────────────
const ACT_LABEL = { 0: 'Ruhezeit', 1: 'Bereitschaft', 2: 'Arbeitszeit', 3: 'Lenken' };
const ACT_COLOR = { 0: '#64748b',  1: '#f59e0b',      2: '#3b82f6',     3: '#22c55e' };
const ACT_ICON  = { 0: 'fa-moon',  1: 'fa-circle-pause', 2: 'fa-briefcase', 3: 'fa-truck' };

function fmtDuration(seconds) {
  if (!seconds || seconds <= 0) return '0:00 h';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')} h`;
}

// Zeitstempel (ISO) → "HH:MM" in lokaler Zeit
function fmtTime(iso) {
  if (!iso) return '–';
  try {
    return new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  } catch { return '–'; }
}

// Pause-Block für eine Fahrerkarte (letzte Pause + Qualifikationsstatus)
function renderBreakInfo(d) {
  // GPS-Fallback: keine Zeitdaten verfügbar
  if (d.source === 'trip') {
    return `
      <div class="dtc-row">
        <span class="dtc-lbl"><i class="fas fa-moon" style="color:#a78bfa"></i> Letzte Pause</span>
        <span class="dtc-val" style="color:var(--text-muted)">–</span>
      </div>`;
  }

  // Keine Pause erfasst
  if (!d.lastBreak) {
    return `
      <div class="dtc-break dtc-break-none">
        <i class="fas fa-circle-xmark"></i>
        <span>Keine Pause seit Schichtbeginn</span>
      </div>`;
  }

  const fromStr  = fmtTime(d.lastBreak.from);
  const toStr    = fmtTime(d.lastBreak.to);
  const durMin   = Math.round(d.lastBreak.duration_s / 60);
  const qual     = d.lastBreak.duration_s >= 2700;          // ≥ 45 Min.?
  const missing  = qual ? 0 : Math.ceil((2700 - d.lastBreak.duration_s) / 60);

  return `
    <div class="dtc-break ${qual ? 'dtc-break-ok' : 'dtc-break-warn'}">
      <div class="dtc-break-head">
        <span class="dtc-lbl"><i class="fas fa-moon" style="color:#a78bfa"></i> Letzte Pause</span>
        <span class="dtc-break-badge ${qual ? 'ok' : 'warn'}">
          <i class="fas ${qual ? 'fa-circle-check' : 'fa-triangle-exclamation'}"></i>
          ${qual ? '&ge;&thinsp;45&thinsp;Min.' : `&minus;${missing}&thinsp;Min.`}
        </span>
      </div>
      <div class="dtc-break-times">
        <span class="dtc-break-period">
          ${fromStr}<i class="fas fa-arrow-right dtc-arr"></i>${toStr}
        </span>
        <span class="dtc-break-dur">${durMin}&thinsp;Min.</span>
      </div>
    </div>`;
}

function renderDriverTimeCard(d) {
  // EU-Regelung: max. 9h Lenkzeit/Tag, max. 4,5h am Stück
  const MAX_DAY  = 9    * 3600;
  const MAX_CONT = 4.5  * 3600;

  const pctDay  = Math.min(100, (d.drive_s         / MAX_DAY)  * 100);
  const pctCont = Math.min(100, (d.continuousDrive_s / MAX_CONT) * 100);

  const remDay  = Math.max(0, MAX_DAY  - d.drive_s);
  const remCont = Math.max(0, MAX_CONT - d.continuousDrive_s);
  const remMin  = Math.min(remDay, remCont);   // maßgeblich Kleineres

  const needBreak = d.continuousDrive_s >= MAX_CONT;
  const warnCont  = pctCont >= 80 && !needBreak;
  const warnDay   = pctDay  >= 80;

  // Fahrzeugname aus state holen (live-Daten)
  const vehicle  = Object.values(state.vehicles).find(v => v.object_no === d.objectno);
  const vName    = vehicle?.object_name || d.objectname || d.objectno || '–';
  const drvName  = d.drivername || vehicle?.driver_name || '–';

  // Schichtbeginn aus Driver-Report (z.B. "26.02.2026 07:05:00" → "07:05")
  const signonHHMM = (() => {
    if (!d.signontime) return null;
    const m = String(d.signontime).match(/(\d{1,2}):(\d{2})(?::\d+)?$/);
    return m ? m[1].padStart(2,'0') + ':' + m[2] : null;
  })();

  const drvEscD  = drvName.replace(/'/g, "\\'");
  const nameEscD = vName.replace(/'/g, "\\'");

  // Tachograph-Quelle: Aktivität direkt aus Tacho-Daten (genaueste Quelle)
  // WTD / GPS-Quelle: Live-Fahrzeugdaten nutzen (alle 30 s aktualisiert)
  let cur = d.currentActivity;
  if (d.source !== 'tacho' && vehicle) {
    if (vehicle.speed > 2)     cur = 3;  // fährt gerade
    else if (vehicle.ignition) cur = 1;  // Motor an, steht = Bereitschaft
    else                       cur = 0;  // Motor aus = Pause
  }

  const curLabel = ACT_LABEL[cur] ?? '–';
  const curColor = ACT_COLOR[cur] ?? '#64748b';
  const curIcon  = ACT_ICON[cur]  ?? 'fa-question';

  // Statusklasse für verbleibende Lenkzeit
  const remClass = needBreak ? 'dtc-rem critical' : remMin < 3600 ? 'dtc-rem warning' : 'dtc-rem ok';

  // Quellen-Badge + Hinweis bei GPS-Fallback
  const sourceInfo = d.source === 'tacho'
    ? { icon: 'fa-microchip',          label: 'Tachograph',     cls: 'dtc-src-tacho' }
    : d.source === 'wt'
    ? { icon: 'fa-tachograph-digital', label: 'TachoManager',   cls: 'dtc-src-wt'    }
    : { icon: 'fa-satellite-dish',     label: 'GPS-Fallback',   cls: 'dtc-src-gps'   };

  const fallbackHint = d.source === 'trip' ? `
      <div class="dtc-fallback">
        <i class="fas fa-triangle-exclamation"></i>
        GPS-Fallback aktiv – Arbeitszeit &amp; Pausen nicht verfügbar.
        <span class="dtc-fallback-tip">Seite aktualisieren versucht TachoManager.</span>
      </div>` : '';

  return `
    <div class="driver-time-card">
      <div class="dtc-head">
        <div class="dtc-vinfo">
          <span class="dtc-vname">${vName}</span>
          <div class="dtc-dname-row">
            <span class="dtc-dname"><i class="fas fa-user"></i> ${drvName}</span>
            <button class="btn-msg-sm" title="Nachricht senden"
              onclick="openMsgModal('${d.objectno}','${nameEscD}','${drvEscD}')">
              <i class="fas fa-comment-dots"></i>
            </button>
          </div>
          ${signonHHMM ? `<span class="dtc-signon"><i class="fas fa-clock"></i> Schicht seit ${signonHHMM}</span>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
          <div class="dtc-cur" style="color:${curColor}">
            <i class="fas ${curIcon}"></i> ${curLabel}
          </div>
          <span class="dtc-src-badge ${sourceInfo.cls}">
            <i class="fas ${sourceInfo.icon}"></i> ${sourceInfo.label}
          </span>
        </div>
      </div>

      <div class="dtc-rows">
        <div class="dtc-row">
          <span class="dtc-lbl"><i class="fas fa-truck" style="color:#22c55e"></i> Lenkzeit heute</span>
          <span class="dtc-val ${warnDay ? 'warn-val' : ''}">${fmtDuration(d.drive_s)}</span>
        </div>
        <div class="dtc-prog-wrap ${warnDay ? 'warn' : ''}">
          <div class="dtc-prog-bar" style="width:${pctDay.toFixed(1)}%"></div>
          <span class="dtc-prog-lbl">${pctDay.toFixed(0)}% von 9 h</span>
        </div>

        <div class="dtc-row">
          <span class="dtc-lbl"><i class="fas fa-hourglass-half" style="color:#f59e0b"></i> Am Stück</span>
          <span class="dtc-val ${warnCont || needBreak ? 'warn-val' : ''}">${fmtDuration(d.continuousDrive_s)}</span>
        </div>
        <div class="dtc-prog-wrap ${warnCont ? 'warn' : ''} ${needBreak ? 'critical' : ''}">
          <div class="dtc-prog-bar" style="width:${pctCont.toFixed(1)}%"></div>
          <span class="dtc-prog-lbl">${pctCont.toFixed(0)}% von 4:30 h</span>
        </div>

        <div class="dtc-divider"></div>

        <div class="dtc-row">
          <span class="dtc-lbl"><i class="fas fa-briefcase" style="color:#3b82f6"></i> Arbeitszeit</span>
          <span class="dtc-val">${d.source === 'trip' ? '<span style="color:var(--text-muted)">–</span>' : fmtDuration(d.work_s)}</span>
        </div>
        <div class="dtc-row">
          <span class="dtc-lbl"><i class="fas fa-circle-pause" style="color:#f59e0b"></i> Bereitschaft</span>
          <span class="dtc-val">${d.source === 'trip' ? '<span style="color:var(--text-muted)">–</span>' : fmtDuration(d.avail_s)}</span>
        </div>
      </div>
      ${renderBreakInfo(d)}

      <div class="${remClass}">
        ${needBreak
          ? '<i class="fas fa-triangle-exclamation"></i> <strong>Pause erforderlich!</strong> (4:30 h überschritten)'
          : `<i class="fas fa-shield-halved"></i> Verbleibende Lenkzeit: <strong>${fmtDuration(remMin)}</strong>`
        }
      </div>
      ${fallbackHint}
    </div>`;
}

async function loadDriverTimes(force = false) {
  const list = document.getElementById('driverTimesList');
  list.innerHTML = '<div class="empty-state"><i class="fas fa-spinner fa-spin"></i><p>Lade Fahrerzeiten…</p></div>';
  try {
    const url = force ? '/api/drivers/times?force=1' : '/api/drivers/times';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const drivers = await res.json();

    if (drivers.error) throw new Error(drivers.error);

    if (!drivers.length) {
      list.innerHTML = '<div class="empty-state"><i class="fas fa-tachograph-digital"></i><p>Keine Tachographdaten verfügbar.<br><small style="color:var(--text-muted)">Tachograph-Integration erforderlich.</small></p></div>';
      return;
    }

    // Sortierung: kritisch zuerst, dann nach kontinuierlicher Lenkzeit absteigend
    drivers.sort((a, b) => b.continuousDrive_s - a.continuousDrive_s);
    list.innerHTML = drivers.map(d => renderDriverTimeCard(d)).join('');
  } catch (e) {
    list.innerHTML = `<div class="empty-state"><i class="fas fa-exclamation-circle" style="color:var(--danger)"></i><p style="color:var(--danger)">Fehler: ${e.message}</p></div>`;
  }
}

// Tabs
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    const tabId = btn.dataset.tab;
    document.getElementById(`tab-${tabId}`).classList.add('active');
    // Beim ersten Öffnen des Zeiten-Tabs automatisch laden
    if (tabId === 'drivertimes') loadDriverTimes();
  });
});

// Order filters
document.querySelectorAll('.filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.orderFilter = btn.dataset.state;
    renderOrderList();
  });
});

// Refresh driver times
document.getElementById('btnRefreshTimes').addEventListener('click', () => loadDriverTimes(true));

// Search
document.getElementById('searchVehicles').addEventListener('input', renderVehicleList);
document.getElementById('searchOrders').addEventListener('input', renderOrderList);

// Notification panel
document.getElementById('btnNotif').addEventListener('click', () => {
  document.getElementById('notifPanel').classList.toggle('open');
  document.getElementById('historyPanel').classList.remove('open');
});
document.getElementById('btnCloseNotif').addEventListener('click', () => {
  document.getElementById('notifPanel').classList.remove('open');
});
document.getElementById('btnReadAll').addEventListener('click', async () => {
  await fetch('/api/notifications/read-all', { method: 'POST' });
  state.notifications.forEach(n => n.is_read = 1);
  renderNotifications();
});

// History panel
document.getElementById('btnHistory').addEventListener('click', () => {
  const panel = document.getElementById('historyPanel');
  panel.classList.toggle('open');
  document.getElementById('notifPanel').classList.remove('open');
  if (panel.classList.contains('open')) loadHistory();
});
document.getElementById('btnCloseHistory').addEventListener('click', () => {
  document.getElementById('historyPanel').classList.remove('open');
});
document.getElementById('btnHistoryPrev').addEventListener('click', () => {
  if (state.historyPage > 0) { state.historyPage--; loadHistory(); }
});
document.getElementById('btnHistoryNext').addEventListener('click', () => {
  state.historyPage++;
  loadHistory();
});
document.getElementById('historyFilter').addEventListener('change', (e) => {
  state.historyFilter = e.target.value;
  state.historyPage = 0;
  loadHistory();
});

// Modal
document.getElementById('btnCloseModal').addEventListener('click', () => {
  document.getElementById('orderModal').classList.remove('open');
});
document.getElementById('orderModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('orderModal')) {
    document.getElementById('orderModal').classList.remove('open');
  }
});

// Map controls
document.getElementById('btnFitAll').addEventListener('click', fitMapToBounds);
document.getElementById('btnToggleRoutes').addEventListener('click', () => {
  state.showRoutes = !state.showRoutes;
  document.getElementById('btnToggleRoutes').style.color = state.showRoutes ? '' : 'var(--text-muted)';
  if (!state.showRoutes) {
    Object.keys(state.routeLines).forEach(removeRouteLine);
  } else {
    Object.values(state.vehicles).forEach(v => {
      const order = findActiveOrderForVehicle(v.object_no);
      if (order && v.latitude) updateRouteLine(v.object_no, [v.latitude, v.longitude], order);
    });
  }
});

// ─── Date formatting ──────────────────────────────────────────────────────────
function formatDate(d) {
  if (!d) return '–';
  try {
    const s = String(d);
    // Datum-only (YYYY-MM-DD) oder Mitternacht UTC (T00:00:00.000Z) = kein Uhrzeitanteil
    // → nur Datum anzeigen (z.B. KLS FAKT_LIEFD: reines Lieferdatum ohne Uhrzeit)
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) || s.endsWith('T00:00:00.000Z')) {
      return new Date(s).toLocaleDateString('de-DE', {
        day: '2-digit', month: '2-digit', year: 'numeric'
      });
    }
    return new Date(s).toLocaleString('de-DE', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (e) { return d; }
}

function formatRelative(d) {
  if (!d) return '';
  const now = Date.now();
  const diff = Math.round((now - new Date(d)) / 1000);
  if (diff < 60)   return 'Gerade eben';
  if (diff < 3600) return `Vor ${Math.floor(diff/60)} Min.`;
  if (diff < 86400) return `Vor ${Math.floor(diff/3600)} Std.`;
  return formatDate(d);
}

// ─── Notification permission ──────────────────────────────────────────────────
if ('Notification' in window && Notification.permission === 'default') {
  // Ask for permission after first user interaction
  document.addEventListener('click', function askPermission() {
    Notification.requestPermission();
    document.removeEventListener('click', askPermission);
  }, { once: true });
}

// ══════════════════════════════════════════════════════════════════════════════
// NACHRICHTEN AN FAHRER
// ══════════════════════════════════════════════════════════════════════════════
let _msgTarget = null;  // { objectno, vehicleName, driverName }

function openMsgModal(objectno, vehicleName, driverName) {
  _msgTarget = { objectno, vehicleName, driverName };
  document.getElementById('msgModalVehicle').textContent = vehicleName  || '–';
  document.getElementById('msgModalDriver').textContent  = driverName   || '–';
  const ta = document.getElementById('msgText');
  ta.value = '';
  document.getElementById('msgCharCount').textContent = '0';
  document.getElementById('btnSendMsg').disabled = true;
  document.getElementById('msgModal').classList.remove('hidden');
  ta.focus();
}

function closeMsgModal() {
  document.getElementById('msgModal').classList.add('hidden');
  _msgTarget = null;
}

// Zeichen-Counter + Send-Button aktivieren
document.getElementById('msgText').addEventListener('input', () => {
  const n = document.getElementById('msgText').value.length;
  document.getElementById('msgCharCount').textContent = n;
  document.getElementById('msgCharCount').style.color = n > 140 ? 'var(--danger)' : '';
  document.getElementById('btnSendMsg').disabled = n === 0;
});

// Schnellnachrichten
document.querySelectorAll('.msg-quick-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const ta = document.getElementById('msgText');
    ta.value = btn.dataset.msg;
    ta.dispatchEvent(new Event('input'));
  });
});

// Modal schließen
document.getElementById('btnCloseMsgModal').addEventListener('click', closeMsgModal);
document.getElementById('btnCancelMsg').addEventListener('click', closeMsgModal);
document.getElementById('msgModal').addEventListener('click', e => {
  if (e.target === e.currentTarget) closeMsgModal();
});

// Senden
document.getElementById('btnSendMsg').addEventListener('click', async () => {
  if (!_msgTarget) return;
  const text = document.getElementById('msgText').value.trim();
  if (!text) return;
  const btn = document.getElementById('btnSendMsg');
  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sende…';
  try {
    const res = await fetch('/api/messages/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ objectno: _msgTarget.objectno, text })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    showToast(`✓ Nachricht an ${_msgTarget.driverName || _msgTarget.vehicleName} gesendet`, 'success');
    closeMsgModal();
  } catch (e) {
    showToast(`Fehler beim Senden: ${e.message}`, 'error');
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-paper-plane"></i> Senden';
  }
});

// ─── Init ─────────────────────────────────────────────────────────────────────
connectWebSocket();
