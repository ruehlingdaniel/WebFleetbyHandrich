const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, 'data', 'webfleet.db');
let db;

function init() {
  const dataDir = path.join(__dirname, 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      object_no   TEXT    UNIQUE NOT NULL,
      object_name TEXT,
      latitude    REAL    DEFAULT 0,
      longitude   REAL    DEFAULT 0,
      speed       REAL    DEFAULT 0,
      course      INTEGER DEFAULT 0,
      ignition    INTEGER DEFAULT 0,
      driver_name TEXT    DEFAULT '',
      fuel_level  REAL    DEFAULT 0,
      odometer    REAL    DEFAULT 0,
      position_text TEXT  DEFAULT '',
      msg_time    TEXT,
      updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS orders (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no            TEXT    UNIQUE NOT NULL,
      object_no           TEXT    DEFAULT '',
      order_state         INTEGER DEFAULT 0,
      order_state_text    TEXT    DEFAULT 'Nicht gesendet',
      order_text          TEXT    DEFAULT '',
      service_text        TEXT    DEFAULT '',
      destination_text    TEXT    DEFAULT '',
      destination_lat     REAL    DEFAULT 0,
      destination_lng     REAL    DEFAULT 0,
      planned_arrival     DATETIME,
      planned_departure   DATETIME,
      actual_arrival      DATETIME,
      actual_departure    DATETIME,
      contact_name        TEXT    DEFAULT '',
      contact_phone       TEXT    DEFAULT '',
      driver_name         TEXT    DEFAULT '',
      raw_data            TEXT,
      created_at          DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at          DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_orders_object_no ON orders(object_no);
    CREATE INDEX IF NOT EXISTS idx_orders_state    ON orders(order_state);

    CREATE TABLE IF NOT EXISTS order_events (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no         TEXT    NOT NULL,
      object_no        TEXT    DEFAULT '',
      vehicle_name     TEXT    DEFAULT '',
      event_type       TEXT    NOT NULL,
      event_time       DATETIME NOT NULL,
      old_state        TEXT,
      new_state        TEXT,
      new_state_text   TEXT,
      vehicle_lat      REAL,
      vehicle_lng      REAL,
      destination_text TEXT    DEFAULT '',
      planned_time     DATETIME,
      time_diff_minutes INTEGER,
      notes            TEXT,
      created_at       DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_events_order_no   ON order_events(order_no);
    CREATE INDEX IF NOT EXISTS idx_events_event_time ON order_events(event_time);
    CREATE INDEX IF NOT EXISTS idx_events_type       ON order_events(event_type);

    CREATE TABLE IF NOT EXISTS notifications (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      type             TEXT    NOT NULL,
      title            TEXT    NOT NULL,
      message          TEXT    NOT NULL,
      order_no         TEXT    DEFAULT '',
      object_no        TEXT    DEFAULT '',
      vehicle_name     TEXT    DEFAULT '',
      destination      TEXT    DEFAULT '',
      event_time       DATETIME,
      time_diff_minutes INTEGER,
      is_read          INTEGER DEFAULT 0,
      created_at       DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS api_state (
      key        TEXT PRIMARY KEY,
      value      TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS kls_geocache (
      address_key TEXT    PRIMARY KEY,
      lat         REAL    NOT NULL DEFAULT 0,
      lng         REAL    NOT NULL DEFAULT 0,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  console.log('[DB] Datenbank initialisiert:', DB_PATH);
  return db;
}

// ─── Vehicles ────────────────────────────────────────────────────────────────
function upsertVehicle(v) {
  db.prepare(`
    INSERT INTO vehicles
      (object_no,object_name,latitude,longitude,speed,course,ignition,driver_name,fuel_level,odometer,position_text,msg_time,updated_at)
    VALUES
      (@object_no,@object_name,@latitude,@longitude,@speed,@course,@ignition,@driver_name,@fuel_level,@odometer,@position_text,@msg_time,CURRENT_TIMESTAMP)
    ON CONFLICT(object_no) DO UPDATE SET
      object_name=excluded.object_name, latitude=excluded.latitude, longitude=excluded.longitude,
      speed=excluded.speed, course=excluded.course, ignition=excluded.ignition,
      driver_name=excluded.driver_name, fuel_level=excluded.fuel_level, odometer=excluded.odometer,
      position_text=excluded.position_text, msg_time=excluded.msg_time,
      updated_at=CURRENT_TIMESTAMP
  `).run(v);
}

function getAllVehicles() {
  return db.prepare('SELECT * FROM vehicles ORDER BY object_name').all();
}

// ─── Orders ──────────────────────────────────────────────────────────────────
function upsertOrder(o) {
  db.prepare(`
    INSERT INTO orders
      (order_no,object_no,order_state,order_state_text,order_text,service_text,
       destination_text,destination_lat,destination_lng,planned_arrival,planned_departure,
       contact_name,contact_phone,driver_name,raw_data,updated_at)
    VALUES
      (@order_no,@object_no,@order_state,@order_state_text,@order_text,@service_text,
       @destination_text,@destination_lat,@destination_lng,@planned_arrival,@planned_departure,
       @contact_name,@contact_phone,@driver_name,@raw_data,CURRENT_TIMESTAMP)
    ON CONFLICT(order_no) DO UPDATE SET
      object_no=excluded.object_no, order_state=excluded.order_state,
      order_state_text=excluded.order_state_text, order_text=excluded.order_text,
      service_text=excluded.service_text, destination_text=excluded.destination_text,
      destination_lat=excluded.destination_lat, destination_lng=excluded.destination_lng,
      planned_arrival=COALESCE(excluded.planned_arrival, planned_arrival),
      planned_departure=COALESCE(excluded.planned_departure, planned_departure),
      contact_name=excluded.contact_name, contact_phone=excluded.contact_phone,
      driver_name=excluded.driver_name, raw_data=excluded.raw_data,
      updated_at=CURRENT_TIMESTAMP
  `).run(o);
}

function getOrder(orderNo) {
  return db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
}

function getOrders({ state, objectNo } = {}) {
  let q = `SELECT o.*, v.object_name AS vehicle_name
           FROM orders o LEFT JOIN vehicles v ON o.object_no = v.object_no WHERE 1=1`;
  const params = [];
  if (state !== undefined) { q += ' AND o.order_state = ?'; params.push(state); }
  if (objectNo)            { q += ' AND o.object_no = ?'; params.push(objectNo); }
  q += ' ORDER BY o.updated_at DESC';
  return db.prepare(q).all(...params);
}

function getAllOrders() {
  return db.prepare(`
    SELECT o.*, v.object_name AS vehicle_name
    FROM orders o LEFT JOIN vehicles v ON o.object_no = v.object_no
    ORDER BY o.updated_at DESC
  `).all();
}

function updateOrderArrival(orderNo, t) {
  db.prepare('UPDATE orders SET actual_arrival = ? WHERE order_no = ?').run(t, orderNo);
}

function updateOrderDeparture(orderNo, t) {
  db.prepare('UPDATE orders SET actual_departure = ? WHERE order_no = ?').run(t, orderNo);
}

function getVehicleName(objectNo) {
  if (!objectNo) return '';
  const row = db.prepare('SELECT object_name FROM vehicles WHERE object_no = ?').get(objectNo);
  return row ? row.object_name : objectNo;
}

// ─── Events ──────────────────────────────────────────────────────────────────
function insertOrderEvent(e) {
  const r = db.prepare(`
    INSERT INTO order_events
      (order_no,object_no,vehicle_name,event_type,event_time,old_state,new_state,new_state_text,
       vehicle_lat,vehicle_lng,destination_text,planned_time,time_diff_minutes,notes)
    VALUES
      (@order_no,@object_no,@vehicle_name,@event_type,@event_time,@old_state,@new_state,@new_state_text,
       @vehicle_lat,@vehicle_lng,@destination_text,@planned_time,@time_diff_minutes,@notes)
  `).run(e);
  return r.lastInsertRowid;
}

function getOrderHistory(orderNo) {
  return db.prepare(
    'SELECT * FROM order_events WHERE order_no = ? ORDER BY event_time DESC'
  ).all(orderNo);
}

function getAllHistory(limit = 100, offset = 0) {
  return db.prepare(`
    SELECT e.*, o.order_text, o.destination_text AS dest
    FROM order_events e LEFT JOIN orders o ON e.order_no = o.order_no
    ORDER BY e.event_time DESC LIMIT ? OFFSET ?
  `).all(limit, offset);
}

// ─── Notifications ────────────────────────────────────────────────────────────
function insertNotification(n) {
  const r = db.prepare(`
    INSERT INTO notifications
      (type,title,message,order_no,object_no,vehicle_name,destination,event_time,time_diff_minutes)
    VALUES
      (@type,@title,@message,@order_no,@object_no,@vehicle_name,@destination,@event_time,@time_diff_minutes)
  `).run(n);
  return { id: r.lastInsertRowid, is_read: 0, created_at: new Date().toISOString(), ...n };
}

function getNotifications(limit = 100) {
  return db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?').all(limit);
}

function getUnreadCount() {
  return db.prepare('SELECT COUNT(*) as cnt FROM notifications WHERE is_read = 0').get().cnt;
}

function markNotificationRead(id) {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);
}

function markAllNotificationsRead() {
  db.prepare('UPDATE notifications SET is_read = 1').run();
}

// ─── Geo-Cache (für KLS-Adressen) ────────────────────────────────────────────
function getGeoCache(addressKey) {
  const row = db.prepare('SELECT lat, lng FROM kls_geocache WHERE address_key = ?').get(addressKey);
  return row || null;
}

function setGeoCache(addressKey, lat, lng) {
  db.prepare(`
    INSERT INTO kls_geocache (address_key, lat, lng)
    VALUES (?, ?, ?)
    ON CONFLICT(address_key) DO UPDATE SET lat = excluded.lat, lng = excluded.lng
  `).run(addressKey, lat, lng);
}

function updateOrderGeo(orderNo, lat, lng) {
  db.prepare('UPDATE orders SET destination_lat = ?, destination_lng = ? WHERE order_no = ?')
    .run(lat, lng, orderNo);
}

// ─── API State ────────────────────────────────────────────────────────────────
function getApiState(key) {
  const row = db.prepare('SELECT value FROM api_state WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setApiState(key, value) {
  db.prepare(`
    INSERT INTO api_state (key,value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
  `).run(key, value);
}

// ─── Stats ────────────────────────────────────────────────────────────────────
function getStats() {
  const vehicles = db.prepare('SELECT COUNT(*) as cnt FROM vehicles').get().cnt;
  const ordersTotal = db.prepare('SELECT COUNT(*) as cnt FROM orders').get().cnt;
  const ordersActive = db.prepare('SELECT COUNT(*) as cnt FROM orders WHERE order_state IN (1,2,3,4)').get().cnt;
  const eventsToday = db.prepare(
    "SELECT COUNT(*) as cnt FROM order_events WHERE event_time >= date('now')"
  ).get().cnt;
  const unreadNotifs = getUnreadCount();
  return { vehicles, ordersTotal, ordersActive, eventsToday, unreadNotifs };
}

module.exports = {
  init, upsertVehicle, getAllVehicles, getVehicleName,
  upsertOrder, getOrder, getOrders, getAllOrders, updateOrderArrival, updateOrderDeparture,
  insertOrderEvent, getOrderHistory, getAllHistory,
  insertNotification, getNotifications, getUnreadCount, markNotificationRead, markAllNotificationsRead,
  getApiState, setApiState, getStats,
  getGeoCache, setGeoCache, updateOrderGeo
};
