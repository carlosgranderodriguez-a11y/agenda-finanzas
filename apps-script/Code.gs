/**
 * AGENDA + FINANZAS — backend (Google Apps Script)
 * Finanzas = registro de ingresos por cliente, facturas en PDF (Drive) y gastos con foto.
 * Permisos: Calendar, Sheets, Drive (facturas y tickets) y Gmail (envío al gestor).
 * ------------------------------------------------
 * 1. Crea una Google Sheet nueva → Extensiones → Apps Script → pega este archivo.
 * 2. Ejecuta la función `setup` una vez (acepta permisos: Calendar + Sheets).
 *    Te crea las hojas y te muestra tu CLAVE (TOKEN) en el registro y en la hoja Config.
 * 3. Implementar → Nueva implementación → Aplicación web
 *      Ejecutar como: Yo      ·   Quién tiene acceso: Cualquier usuario
 *    Copia la URL que acaba en /exec.
 * 4. En la app: Ajustes → pega URL + CLAVE.
 */

var SHEETS = {
  Clientes: ['id', 'nombre', 'nif', 'email', 'tarifa', 'color', 'notas', 'direccion', 'tipo_fiscal', 'iva', 'irpf', 'factura'],
  Ingresos: ['id', 'fecha', 'cliente_id', 'concepto', 'importe', 'cobrado', 'fecha_cobro', 'facturado', 'num_factura', 'notas', 'lineas', 'factura_url', 'factura_datos', 'metodo'],
  Gastos: ['id', 'fecha', 'concepto', 'categoria', 'importe', 'proveedor', 'iva_pct', 'adjunto_url', 'adjunto_nombre', 'metodo'],
  Categorias: ['id', 'nombre', 'fg', 'bg', 'palabras_clave', 'calendario'],
  Config: ['clave', 'valor']
};

var DEFAULT_CATS = [
  ['fut', 'Fútbol', '#1B5E48', '#D6EDE2', 'guadalajara,fútbol,futbol,juvenil,partido,uefa', ''],
  ['esg', 'Esgrima', '#2F3F9E', '#DCE1F6', 'esgrima,federación,federacion,sama,car ', ''],
  ['cli', 'Clientes', '#7A4E00', '#F3E4BF', 'tsg,readaptación,readaptacion,cliente,sesión,sesion,fuerza', ''],
  ['tri', 'Triatlón', '#A8471A', '#F7DDCC', 'triatlón,triatlon,nacho,bici,natación,natacion', ''],
  ['per', 'Personal', '#5E3F82', '#E6DCF1', 'entreno propio,rodaje,tirada,personal,médico,medico,sara', '']
];

var DEFAULT_CONFIG = [
  ['calendarios', ''],           // vacío = todos tus calendarios; o nombres separados por comas
  ['calendario_nuevos', ''],     // calendario donde se crean eventos nuevos (vacío = principal)
  ['emisor_nombre', ''], ['emisor_nif', ''], ['emisor_direccion', ''], ['emisor_email', ''], ['emisor_iban', ''],
  ['serie_factura', ''], ['siguiente_numero', '1'], ['iva_defecto', '21'], ['irpf_empresas', '15'], ['nota_factura', ''],
  ['gestor_nombre', ''], ['gestor_email', '']
];

/* ============ SETUP ============ */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var head = SHEETS[name];
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), head.length).setNumberFormat('@');
  });
  var cats = ss.getSheetByName('Categorias');
  if (cats.getLastRow() < 2) cats.getRange(2, 1, DEFAULT_CATS.length, 6).setValues(DEFAULT_CATS);
  var cfg = ss.getSheetByName('Config');
  var existing = readRows_('Config').map(function (r) { return r.clave; });
  DEFAULT_CONFIG.forEach(function (kv) { if (existing.indexOf(kv[0]) < 0) cfg.appendRow(kv); });

  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    props.setProperty('TOKEN', token);
  }
  setConfig_('TOKEN (no compartir)', token);
  var def = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);
  Logger.log('TU CLAVE (TOKEN): ' + token);
  return token;
}

/* ============ ROUTER ============ */
function doGet(e) { return handle_(e.parameter || {}); }

function doPost(e) {
  var p = {};
  try { p = JSON.parse(e.postData.contents || '{}'); } catch (err) { p = {}; }
  return handle_(p);
}

function handle_(p) {
  var out;
  try {
    var token = PropertiesService.getScriptProperties().getProperty('TOKEN');
    if (!token || String(p.token) !== token) throw new Error('Clave incorrecta');
    var data = p.data;
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) {} }
    var A = {
      ping: function () { return { ok: true }; },
      agenda: function () {
        // guardado 2 min (Google Calendar es lento); se invalida al crear/editar/borrar desde la app
        var c = CacheService.getScriptCache(), v = c.get('agv') || '0', k = 'ag_' + v + '_' + p.from + '_' + p.to;
        if (!p.fresh) { var hit = c.get(k); if (hit) return JSON.parse(hit); }
        var r = getAgenda_(p.from, p.to);
        try { c.put(k, JSON.stringify(r), 600); } catch (e) {}
        return r;
      },
      createEvent: function () { return createEvent_(data); },
      deleteEvent: function () { return deleteEvent_(data); },
      finanzas: function () {
        // guardado en memoria de Google hasta que cambie algo (antes leía la hoja entera cada vez)
        var k = 'fin_' + (CacheService.getScriptCache().get('fv') || '0'), hit = bigGet_(k);
        if (hit) return JSON.parse(hit);
        var f = getFinanzas_();
        try { bigPut_(k, JSON.stringify(f), 21600); } catch (e) {}
        return f;
      },
      batch: function () {
        // varios cambios en una sola llamada (la app los agrupa)
        var res = [], list = data || [];
        for (var i = 0; i < list.length; i++) {
          var it = list[i]; if (!A[it.action] || it.action === 'batch') throw new Error('Acción desconocida: ' + it.action);
          data = it.params ? it.params.data : it.data; if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) {} }
          res.push(A[it.action]());
        }
        return res;
      },
      enviarFactura: function () { return enviarFactura_(data); },
      saveCliente: function () { return upsert_('Clientes', data); },
      deleteCliente: function () { return remove_('Clientes', data.id); },
      saveIngreso: function () { return upsert_('Ingresos', data); },
      deleteIngreso: function () { return remove_('Ingresos', data.id); },
      saveGasto: function () { return upsert_('Gastos', data); },
      crearFactura: function () { return crearFactura_(data); },
      editarFactura: function () { return editarFactura_(data); },
      subirAdjunto: function () { return subirAdjunto_(data); },
      enviarGestor: function () { return enviarGestor_(data); },
      previewFactura: function () { return { html: facturaHTML_(data) }; },
      deleteGasto: function () { return remove_('Gastos', data.id); },
      saveConfig: function () { Object.keys(data).forEach(function (k) { setConfig_(k, data[k]); }); return getConfig_(); },
      saveCategoria: function () { return upsert_('Categorias', data); },
      deleteCategoria: function () { return remove_('Categorias', data.id); },
      updateEvent: function () { return updateEvent_(data); },
      widget: function () {
        // guardado 5 min para que el widget del iPhone cargue al instante
        var cache = CacheService.getScriptCache(), hit = cache.get('widget');
        if (hit) return JSON.parse(hit);
        var w = widget_();
        try { cache.put('widget', JSON.stringify(w), 300); } catch (e) {}
        return w;
      }
    };
    if (!A[p.action]) throw new Error('Acción desconocida: ' + p.action);
    var lectura = /^(ping|agenda|finanzas|widget|previewFactura)$/.test(p.action);
    out = { ok: true, data: A[p.action]() };
    if (!lectura) { try { var cc = CacheService.getScriptCache(), now = String(Date.now()); cc.remove('widget'); cc.put('fv', now, 21600); if (/Event|Config|Categoria|batch/.test(p.action)) cc.put('agv', now, 21600); } catch (e) {} }
  } catch (err) {
    out = { ok: false, error: String(err.message || err) };
  }
  var json = JSON.stringify(out);
  if (p.callback) {
    return ContentService.createTextOutput(p.callback + '(' + json + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

/* ============ CACHÉ GRANDE (trozos de 45 KB) ============ */
function bigGet_(key) {
  var c = CacheService.getScriptCache(), n = +(c.get(key + '_n') || 0); if (!n) return null;
  var ks = []; for (var i = 0; i < n; i++) ks.push(key + '_' + i);
  var m = c.getAll(ks), s = ''; for (var j = 0; j < ks.length; j++) { if (m[ks[j]] == null) return null; s += m[ks[j]]; }
  return s;
}
function bigPut_(key, str, ttl) {
  var size = 45000, o = {}, n = Math.ceil(str.length / size);
  if (n > 150) return;
  for (var i = 0; i < n; i++) o[key + '_' + i] = str.substr(i * size, size);
  o[key + '_n'] = String(n);
  CacheService.getScriptCache().putAll(o, ttl);
}

/* ============ SHEET HELPERS ============ */
function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) { setup(); sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }
  var head = SHEETS[name];
  if (head) {
    // añade columnas nuevas al final si la hoja es de una versión anterior
    var cur = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getDisplayValues()[0];
    if (cur.join('|') !== head.join('|')) {
      sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
      sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), head.length).setNumberFormat('@');
    }
  }
  return sh;
}

function readRows_(name) {
  var sh = sheet_(name);
  var vals = sh.getDataRange().getDisplayValues();
  if (vals.length < 2) return [];
  var head = vals[0];
  return vals.slice(1).filter(function (r) { return r.join('') !== ''; }).map(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = r[i]; });
    return o;
  });
}

function upsert_(name, obj) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = sheet_(name);
    var head = SHEETS[name];
    if (!obj.id) obj.id = Utilities.getUuid().slice(0, 8);
    var ids = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getDisplayValues().map(function (r) { return r[0]; }) : [];
    var row = head.map(function (h) { return obj[h] === undefined || obj[h] === null ? '' : String(obj[h]); });
    var idx = ids.indexOf(String(obj.id));
    var rng;
    if (idx >= 0) rng = sh.getRange(idx + 2, 1, 1, head.length);
    else rng = sh.getRange(sh.getLastRow() + 1, 1, 1, head.length);
    rng.setNumberFormat('@').setValues([row]);
    return obj;
  } finally { lock.releaseLock(); }
}

function remove_(name, id) {
  var sh = sheet_(name);
  if (sh.getLastRow() < 2) return { removed: 0 };
  var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getDisplayValues();
  for (var i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) === String(id)) { sh.deleteRow(i + 2); return { removed: 1 }; }
  }
  return { removed: 0 };
}

function getConfig_() {
  var o = {};
  readRows_('Config').forEach(function (r) { if (r.clave.indexOf('TOKEN') !== 0) o[r.clave] = r.valor; });
  return o;
}

function setConfig_(k, v) {
  var sh = sheet_('Config');
  var vals = sh.getDataRange().getDisplayValues();
  for (var i = 1; i < vals.length; i++) {
    if (vals[i][0] === k) { sh.getRange(i + 1, 2).setNumberFormat('@').setValue(String(v)); return; }
  }
  var r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, 2).setNumberFormat('@').setValues([[k, String(v)]]);
}

/* ============ FINANZAS ============ */
function getFinanzas_() {
  return {
    clientes: readRows_('Clientes'),
    ingresos: readRows_('Ingresos'),
    gastos: readRows_('Gastos'),
    config: getConfig_()
  };
}

/* ============ AGENDA ============ */
function categorias_() { return readRows_('Categorias'); }

function calendars_() {
  var cfg = getConfig_();
  var names = (cfg.calendarios || '').split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
  var all = CalendarApp.getAllCalendars();
  if (!names.length) return all.filter(function (c) { return !c.isHidden(); });
  return all.filter(function (c) { return names.indexOf(c.getName().toLowerCase()) >= 0; });
}

function classify_(title, calName, cats) {
  var t = (title || '').toLowerCase();
  var cn = (calName || '').toLowerCase();
  for (var i = 0; i < cats.length; i++) {
    if (cats[i].calendario && cats[i].calendario.toLowerCase() === cn) return cats[i].id;
  }
  for (var j = 0; j < cats.length; j++) {
    var kws = (cats[j].palabras_clave || '').split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
    for (var k = 0; k < kws.length; k++) if (t.indexOf(kws[k]) >= 0) return cats[j].id;
  }
  return 'otro';
}

function iso_(d) { return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss"); }

function parseLocal_(s) {
  // "2026-09-28" o "2026-09-28T10:30"
  var m = String(s).match(/(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) throw new Error('Fecha inválida: ' + s);
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), 0);
}

function getAgenda_(from, to) {
  var start = from ? parseLocal_(from) : new Date(new Date().setHours(0, 0, 0, 0));
  var end = to ? parseLocal_(to) : new Date(start.getTime() + 7 * 86400000);
  var cats = categorias_();
  // áreas elegidas a mano para eventos concretos (Config → eventos_area)
  var areaMap = {}, catIds = {};
  try { areaMap = JSON.parse(getConfig_().eventos_area || '{}') || {}; } catch (e) { areaMap = {}; }
  cats.forEach(function (c) { catIds[c.id] = true; });
  var events = [];
  calendars_().forEach(function (cal) {
    var calName = cal.getName();
    cal.getEvents(start, end).forEach(function (ev) {
      events.push({
        id: ev.getId(),
        cal: calName,
        calId: cal.getId(),
        title: ev.getTitle(),
        start: iso_(ev.getStartTime()),
        end: iso_(ev.getEndTime()),
        allDay: ev.isAllDayEvent(),
        location: ev.getLocation(),
        cat: (areaMap[ev.getId()] && catIds[areaMap[ev.getId()]]) ? areaMap[ev.getId()] : classify_(ev.getTitle(), calName, cats)
      });
    });
  });
  events.sort(function (a, b) { return a.start < b.start ? -1 : 1; });
  return { events: events, categorias: cats };
}

function targetCalendar_(catId) {
  var cats = categorias_();
  for (var i = 0; i < cats.length; i++) {
    if (cats[i].id === catId && cats[i].calendario) {
      var c = CalendarApp.getCalendarsByName(cats[i].calendario);
      if (c.length) return c[0];
    }
  }
  var name = getConfig_().calendario_nuevos;
  if (name) { var cs = CalendarApp.getCalendarsByName(name); if (cs.length) return cs[0]; }
  return CalendarApp.getDefaultCalendar();
}

function createEvent_(d) {
  // anti-duplicados: si la app reenvía la misma cita (el servidor tardó y creyó que había fallado), devuelve la que ya existe
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var cache = CacheService.getScriptCache(), rid = d.rid ? 'ev_' + String(d.rid) : '';
    if (rid) { var hit = cache.get(rid); if (hit) return JSON.parse(hit); }
    var r = createEventOnce_(d);
    if (rid) cache.put(rid, JSON.stringify(r), 21600);
    return r;
  } finally { lock.releaseLock(); }
}

function createEventOnce_(d) {
  var cal = targetCalendar_(d.cat);
  var opts = { location: d.location || '' };
  if (d.repetir && num_(d.repetir.cada) > 0) {
    // evento semanal (cada 1 o 2 semanas), hasta una fecha o sin fin
    var rule = CalendarApp.newRecurrence().addWeeklyRule().interval(num_(d.repetir.cada));
    if (d.repetir.hasta) { var h = parseLocal_(d.repetir.hasta); h.setHours(23, 59, 0, 0); rule = rule.until(h); }
    var serie = cal.createEventSeries(d.title, parseLocal_(d.start), parseLocal_(d.end), rule, opts);
    return { id: serie.getId(), cal: cal.getName(), serie: true };
  }
  var st = parseLocal_(d.start), en = parseLocal_(d.end);
  var ya = cal.getEvents(st, en).filter(function (x) { return x.getTitle() === d.title && x.getStartTime().getTime() === st.getTime() && x.getEndTime().getTime() === en.getTime(); })[0];
  if (ya) return { id: ya.getId(), cal: cal.getName(), repetida: true };
  var ev = cal.createEvent(d.title, st, en, opts);
  return { id: ev.getId(), cal: cal.getName() };
}

function updateEvent_(d) {
  var cal = d.calId ? CalendarApp.getCalendarById(d.calId) : CalendarApp.getDefaultCalendar();
  var ev = cal.getEventById(d.id);
  if (!ev) throw new Error('No encuentro el evento');
  if (ev.isRecurringEvent()) throw new Error('Es un evento recurrente: edítalo desde Google Calendar');
  if (d.title) ev.setTitle(d.title);
  if (d.start && d.end) ev.setTime(parseLocal_(d.start), parseLocal_(d.end));
  if (d.location !== undefined) ev.setLocation(d.location || '');
  return { id: ev.getId() };
}

function deleteEvent_(d) {
  var cal = d.calId ? CalendarApp.getCalendarById(d.calId) : CalendarApp.getDefaultCalendar();
  var ev = cal.getEventById(d.id);
  if (ev && ev.isRecurringEvent()) throw new Error('Es un evento recurrente: bórralo desde Google Calendar');
  if (ev) ev.deleteEvent();
  return { deleted: !!ev };
}

/* ============ WIDGET (Scriptable) ============ */
function widget_() {
  var now = new Date();
  var today0 = new Date(now); today0.setHours(0, 0, 0, 0);
  var dow = (today0.getDay() + 6) % 7; // 0 = lunes
  var monday = new Date(today0.getTime() - dow * 86400000);
  var sunday = new Date(monday.getTime() + 7 * 86400000);
  var ag = getAgenda_(Utilities.formatDate(monday, Session.getScriptTimeZone(), 'yyyy-MM-dd'),
                      Utilities.formatDate(sunday, Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  var todayStr = Utilities.formatDate(today0, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var nowStr = iso_(now);
  var today = ag.events.filter(function (e) { return e.start.slice(0, 10) === todayStr && !e.allDay; });
  var next = ag.events.filter(function (e) { return !e.allDay && e.start > nowStr; })[0] || null;
  var hours = {};
  var days = [[], [], [], [], [], [], []];
  ag.events.forEach(function (e) {
    if (e.allDay) return;
    var h = (parseLocal_(e.end) - parseLocal_(e.start)) / 3600000;
    hours[e.cat] = (hours[e.cat] || 0) + h;
    var di = Math.round((parseLocal_(e.start.slice(0, 10)) - monday) / 86400000);
    if (di >= 0 && di < 7) days[di].push({ cat: e.cat, s: e.start.slice(11, 16), e: e.end.slice(11, 16) });
  });
  var f = getFinanzas_();
  var ym = todayStr.slice(0, 7);
  var ingresos = 0, pendiente = 0;
  f.ingresos.forEach(function (x) {
    var b = num_(x.importe);
    if ((x.fecha || '').slice(0, 7) === ym) ingresos += b;
    if (x.cobrado !== 'si') pendiente += b;
  });
  return {
    now: nowStr, today: today, next: next, weekHours: hours, days: days,
    categorias: ag.categorias, mes: { ingresos: ingresos, pendiente: pendiente },
    ocultar: (f.config.ocultar_importes || '') === 'si'
  };
}

function num_(v) { var n = parseFloat(String(v || '0').replace(',', '.')); return isNaN(n) ? 0 : n; }


/* ============ DRIVE: carpetas ============ */
function folder_(parts) {
  var f = null, it = DriveApp.getFoldersByName('Agenda Finanzas');
  f = it.hasNext() ? it.next() : DriveApp.createFolder('Agenda Finanzas');
  parts.forEach(function (name) { var i = f.getFoldersByName(name); f = i.hasNext() ? i.next() : f.createFolder(name); });
  return f;
}
function trim_(fecha) { var y = String(fecha).slice(0, 4), m = +String(fecha).slice(5, 7) || 1; return { anio: y, t: 'T' + Math.ceil(m / 3) }; }
function eur_(n) { return (Math.round(n * 100) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €'; }
function esc_(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

/* ============ FACTURAS ============ */
// d: { ingId, fecha, cliente:{nombre,nif,direccion,email}, lineas:[{concepto, base}], iva, irpf, numero? }
function calcFactura_(d) {
  if (d.totales && d.totales.total !== undefined) return { base: num_(d.totales.base), iva: num_(d.totales.iva), irpf: num_(d.totales.irpf), total: num_(d.totales.total) };
  var base = 0; (d.lineas || []).forEach(function (l) { base += num_(l.base); });
  base = Math.round(base * 100) / 100;
  var iva = Math.round(base * num_(d.iva)) / 100, irpf = Math.round(base * num_(d.irpf)) / 100;
  return { base: base, iva: iva, irpf: irpf, total: Math.round((base + iva - irpf) * 100) / 100 };
}
// forma de pago que sale al pie de la factura (sin d.pago: como siempre, IBAN de Config si lo hay)
function pagoHTML_(pg, c) {
  var st = '<p style="margin-top:26px">';
  if (!pg) return c.emisor_iban ? st + 'Forma de pago: transferencia a <b>' + esc_(c.emisor_iban) + '</b></p>' : '';
  if (pg.metodo === 'transferencia') return pg.iban ? st + 'Forma de pago: transferencia a <b>' + esc_(pg.iban) + '</b></p>' : st + 'Forma de pago: transferencia bancaria</p>';
  if (pg.metodo === 'bizum') return st + 'Forma de pago: Bizum</p>';
  if (pg.metodo === 'efectivo') return st + 'Forma de pago: efectivo</p>';
  return '';
}
function pagoTexto_(pg, c) {
  if (!pg) return c.emisor_iban ? 'IBAN para el pago: ' + c.emisor_iban : '';
  if (pg.metodo === 'transferencia') return pg.iban ? 'IBAN para el pago: ' + pg.iban : '';
  if (pg.metodo === 'bizum') return 'Forma de pago: Bizum';
  if (pg.metodo === 'efectivo') return 'Forma de pago: efectivo';
  return '';
}
// precio por sesión: 2 decimales si cuadra con el importe; si no, hasta 4 para no mostrar cifras que no suman
function unit_(b, q) {
  var u = Math.round(b / q * 100) / 100; if (Math.abs(u * q - b) < 0.005) return eur_(u);
  return (Math.round(b / q * 10000) / 10000).toFixed(4).replace('.', ',').replace(/0+$/, '') + ' €';
}
function facturaHTML_(d) {
  var c = getConfig_(), t = calcFactura_(d), cl = d.cliente || {};
  var f = String(d.fecha || '').split('-'); var fecha = f.length === 3 ? f[2] + '/' + f[1] + '/' + f[0] : d.fecha;
  // con d.ver_sesiones y algún nº de sesiones: columnas «Sesiones» y «Precio/sesión» (precio sobre la base imponible)
  var ver = !!d.ver_sesiones && (d.lineas || []).some(function (l) { return num_(l.cant) > 0; });
  var rows = (d.lineas || []).map(function (l) {
    var q = Math.round(num_(l.cant)), b = num_(l.base);
    return '<tr><td>' + esc_(l.concepto) + '</td>' + (ver ? '<td class="c">' + (q > 0 ? q : '') + '</td><td class="c">' + (q > 0 ? unit_(b, q) : '') + '</td>' : '') + '<td class="n">' + eur_(b) + '</td></tr>';
  }).join('');
  return '<html><head><meta charset="utf-8"><style>' +
    'body{font-family:Helvetica,Arial,sans-serif;color:#17181C;font-size:11pt;margin:36px}' +
    'h1{font-size:26pt;margin:0 0 4px;letter-spacing:-.5px}.m{color:#5C5F66}.row{width:100%}' +
    '.box{background:#F4F2ED;border-radius:8px;padding:12px 14px;margin-top:18px}' +
    'table.l{width:100%;border-collapse:collapse;margin-top:26px}table.l th{text-align:left;font-size:8.5pt;text-transform:uppercase;color:#5C5F66;border-bottom:1.5px solid #17181C;padding:6px 0}' +
    'table.l td{padding:10px 0;border-bottom:1px solid #E2DED5}.n{text-align:right}table.l th.n{text-align:right}table.l th.c,table.l td.c{text-align:center;width:17%}' +
    'table.t{width:46%;margin-left:54%;border-collapse:collapse;margin-top:14px}table.t td{padding:4px 0}table.t .g td{font-size:14pt;font-weight:bold;border-top:1.5px solid #17181C;padding-top:8px}' +
    '</style></head><body>' +
    '<table class="row"><tr><td style="vertical-align:top"><h1>Factura</h1><div><b>Nº ' + esc_(d.numero || '') + '</b></div><div class="m">Fecha: ' + esc_(fecha) + '</div></td>' +
    '<td style="text-align:right;vertical-align:top;line-height:1.5"><b>' + esc_(c.emisor_nombre) + '</b><br>' + (c.emisor_nif ? 'NIF ' + esc_(c.emisor_nif) + '<br>' : '') + esc_(c.emisor_direccion).replace(/\n/g, '<br>') + (c.emisor_email ? '<br>' + esc_(c.emisor_email) : '') + '</td></tr></table>' +
    '<div class="box"><span class="m" style="font-size:8.5pt;text-transform:uppercase">Facturar a</span><br><b style="font-size:12pt">' + esc_(cl.nombre) + '</b>' + (cl.nif ? '<br>CIF/NIF: ' + esc_(cl.nif) : '') + (cl.direccion ? '<br>' + esc_(cl.direccion).replace(/\n/g, '<br>') : '') + '</div>' +
    '<table class="l"><tr><th>Concepto</th>' + (ver ? '<th class="c">Sesiones</th><th class="c">Precio/sesión</th>' : '') + '<th class="n">Importe</th></tr>' + rows + '</table>' +
    '<table class="t"><tr><td>Base imponible</td><td class="n">' + eur_(t.base) + '</td></tr>' +
    '<tr><td>IVA ' + num_(d.iva) + '%</td><td class="n">' + eur_(t.iva) + '</td></tr>' +
    (num_(d.irpf) ? '<tr><td>Retención IRPF ' + num_(d.irpf) + '%</td><td class="n">− ' + eur_(t.irpf) + '</td></tr>' : '') +
    '<tr class="g"><td>Total</td><td class="n">' + eur_(t.total) + '</td></tr></table>' +
    (!num_(d.iva) ? '<p class="m" style="margin-top:22px;font-size:9pt">Operación exenta de IVA.</p>' : '') +
    pagoHTML_(d.pago, c) +
    (c.nota_factura ? '<p class="m" style="font-size:9pt;margin-top:14px">' + esc_(c.nota_factura) + '</p>' : '') +
    '</body></html>';
}
function crearFactura_(d) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var c = getConfig_();
    if (!d.numero) {
      var n = parseInt(c.siguiente_numero || '1', 10) || 1;
      var serie = c.serie_factura || (String(d.fecha || '').slice(0, 4) + '-');
      d.numero = serie + ('000' + n).slice(-3);
      setConfig_('siguiente_numero', n + 1);
    }
    var html = facturaHTML_(d);
    var nombre = 'Factura ' + d.numero + ' - ' + ((d.cliente || {}).nombre || '') + '.pdf';
    var blob = Utilities.newBlob(html, 'text/html', 'f.html').getAs('application/pdf').setName(nombre);
    var q = trim_(d.fecha);
    var file = folder_([q.anio, q.t, 'Facturas emitidas']).createFile(blob);
    var t = calcFactura_(d);
    var datos = JSON.stringify({ numero: d.numero, fecha: d.fecha, base: t.base, iva_pct: num_(d.iva), iva: t.iva, irpf_pct: num_(d.irpf), irpf: t.irpf, total: t.total, cliente: d.cliente, lineas: d.lineas, ver_sesiones: !!d.ver_sesiones, pago: d.pago || null, fileId: file.getId() });
    if (d.ingId) {
      var rows = readRows_('Ingresos');
      for (var i = 0; i < rows.length; i++) if (rows[i].id === d.ingId) {
        var o = rows[i]; o.facturado = 'si'; o.num_factura = d.numero; o.factura_url = file.getUrl(); o.factura_datos = datos;
        upsert_('Ingresos', o); break;
      }
    }
    return { numero: d.numero, url: file.getUrl(), datos: datos };
  } finally { lock.releaseLock(); }
}

// d: igual que crearFactura_ pero con d.numero e d.ingId: mismo número, PDF nuevo; el anterior va a la papelera de Drive
function editarFactura_(d) {
  if (!d.ingId || !d.numero) throw new Error('Falta la factura que hay que editar');
  var rows = readRows_('Ingresos'), old = null;
  for (var i = 0; i < rows.length; i++) if (rows[i].id === d.ingId) { old = rows[i]; break; }
  if (!old) throw new Error('No encuentro esa factura');
  var fileId = ''; try { fileId = JSON.parse(old.factura_datos || '{}').fileId || ''; } catch (e) {}
  var r = crearFactura_(d);   // primero el nuevo PDF; solo si sale bien se retira el anterior
  if (fileId) { try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {} }
  return r;
}

/* ============ ENVIAR UNA FACTURA AL CLIENTE ============ */
// d: { ingId, email, mensaje }
function enviarFactura_(d) {
  var rows = readRows_('Ingresos'), o = null;
  for (var i = 0; i < rows.length; i++) if (rows[i].id === d.ingId) { o = rows[i]; break; }
  if (!o || !o.factura_datos) throw new Error('Este ingreso no tiene factura');
  var fd = JSON.parse(o.factura_datos), c = getConfig_();
  var to = String(d.email || (fd.cliente || {}).email || '').trim();
  if (!/@/.test(to)) throw new Error('Falta el email del cliente');
  var file = fd.fileId ? DriveApp.getFileById(fd.fileId) : null;
  if (!file) throw new Error('No encuentro el PDF de la factura en Drive');
  var asunto = 'Factura ' + fd.numero + (c.emisor_nombre ? ' · ' + c.emisor_nombre : '');
  var cuerpo = (d.mensaje || ('Hola,\n\nTe adjunto la factura ' + fd.numero + ' por importe de ' + eur_(fd.total) + ' €.' + (pagoTexto_(fd.pago, c) ? '\n\n' + pagoTexto_(fd.pago, c) : '') + '\n\nUn saludo,\n' + (c.emisor_nombre || '')));
  MailApp.sendEmail({ to: to, subject: asunto, body: cuerpo, attachments: [file.getBlob()], name: c.emisor_nombre || undefined, replyTo: c.emisor_email || undefined });
  fd.enviada = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'); fd.enviada_a = to;
  o.factura_datos = JSON.stringify(fd); upsert_('Ingresos', o);
  return { to: to, enviada: fd.enviada, factura_datos: o.factura_datos };
}

/* ============ GASTOS: foto / PDF del ticket ============ */
// d: { nombre, mime, base64, fecha }
function subirAdjunto_(d) {
  var bytes = Utilities.base64Decode(String(d.base64).replace(/^data:[^,]+,/, ''));
  var q = trim_(d.fecha || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  var file = folder_([q.anio, q.t, 'Gastos']).createFile(Utilities.newBlob(bytes, d.mime || 'image/jpeg', d.nombre || ('gasto-' + Date.now() + '.jpg')));
  return { url: file.getUrl(), id: file.getId(), nombre: file.getName() };
}

/* ============ ENVIAR TRIMESTRE AL GESTOR ============ */
// d: { anio:'2026', t:'T3', mensaje }
function enviarGestor_(d) {
  var c = getConfig_();
  if (!c.gestor_email) throw new Error('Falta el email del gestor (Ajustes → Datos de facturación)');
  var anio = String(d.anio), t = String(d.t), mq = +t.slice(1), m0 = (mq - 1) * 3 + 1;
  var enQ = function (f) { f = String(f || ''); return f.slice(0, 4) === anio && Math.ceil((+f.slice(5, 7)) / 3) === mq; };
  var clientes = {}; readRows_('Clientes').forEach(function (x) { clientes[x.id] = x; });
  var ing = readRows_('Ingresos').filter(function (x) { return x.facturado === 'si' && x.factura_datos && enQ(JSON.parse(x.factura_datos).fecha); });
  var gas = readRows_('Gastos').filter(function (x) { return enQ(x.fecha); });
  var csv = [['FACTURAS EMITIDAS'], ['numero', 'fecha', 'cliente', 'nif', 'base', 'iva_%', 'iva', 'irpf_%', 'irpf', 'total', 'cobrada', 'pdf']];
  var tb = 0, ti = 0, tr = 0;
  ing.forEach(function (x) { var f = JSON.parse(x.factura_datos), cl = f.cliente || clientes[x.cliente_id] || {}; tb += f.base; ti += f.iva; tr += f.irpf;
    csv.push([f.numero, f.fecha, cl.nombre, cl.nif || '', f.base, f.iva_pct, f.iva, f.irpf_pct, f.irpf, f.total, x.cobrado === 'si' ? 'si' : 'no', x.factura_url]); });
  csv.push([]); csv.push(['GASTOS']); csv.push(['fecha', 'proveedor', 'concepto', 'categoria', 'total', 'iva_%', 'base', 'iva', 'justificante']);
  var tg = 0, tgi = 0;
  gas.forEach(function (x) { var tot = num_(x.importe), p = num_(x.iva_pct), b = p ? tot / (1 + p / 100) : tot; tg += tot; tgi += tot - b;
    csv.push([x.fecha, x.proveedor || '', x.concepto, x.categoria, tot, p, Math.round(b * 100) / 100, Math.round((tot - b) * 100) / 100, x.adjunto_url || 'SIN JUSTIFICANTE']); });
  var txt = csv.map(function (r) { return r.map(function (v) { v = String(v == null ? '' : v); if (/^-?\d+(\.\d+)?$/.test(v)) v = v.replace('.', ','); return '"' + v.replace(/"/g, '""') + '"'; }).join(';'); }).join('\n');
  var qf = folder_([anio, t]);
  var nombreCsv = 'Resumen ' + anio + ' ' + t + '.csv';
  var old = qf.getFilesByName(nombreCsv); while (old.hasNext()) old.next().setTrashed(true);
  var csvFile = qf.createFile(Utilities.newBlob('﻿' + txt, 'text/csv', nombreCsv));
  // compartir carpeta del trimestre con el gestor
  var link = qf.getUrl();
  try { qf.addViewer(c.gestor_email); } catch (e) { qf.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); }
  // adjuntos si caben (< 18 MB)
  var att = [csvFile.getBlob()], size = csvFile.getSize(), sinJ = 0;
  var add = function (url) { var m = String(url || '').match(/[-\w]{25,}/); if (!m) return; try { var f = DriveApp.getFileById(m[0]); if (size + f.getSize() < 18 * 1024 * 1024) { att.push(f.getBlob()); size += f.getSize(); } } catch (e) {} };
  ing.forEach(function (x) { add(x.factura_url); });
  gas.forEach(function (x) { if (x.adjunto_url) add(x.adjunto_url); else sinJ++; });
  var body = 'Hola' + (c.gestor_nombre ? ' ' + c.gestor_nombre : '') + ',\n\n' +
    'Te envío la documentación del ' + t + ' de ' + anio + ' de ' + (c.emisor_nombre || '') + (c.emisor_nif ? ' (NIF ' + c.emisor_nif + ')' : '') + ':\n\n' +
    '• Facturas emitidas: ' + ing.length + ' · base ' + eur_(tb) + ' · IVA ' + eur_(ti) + ' · IRPF retenido ' + eur_(tr) + '\n' +
    '• Gastos: ' + gas.length + ' · total ' + eur_(tg) + ' · IVA soportado ' + eur_(tgi) + (sinJ ? ' (' + sinJ + ' sin justificante)' : '') + '\n\n' +
    'Todo está en esta carpeta de Google Drive (facturas en PDF, fotos de tickets y el resumen en CSV):\n' + link + '\n\n' +
    (d.mensaje ? d.mensaje + '\n\n' : '') + 'Un saludo,\n' + (c.emisor_nombre || '');
  MailApp.sendEmail({ to: c.gestor_email, subject: 'Documentación ' + t + ' ' + anio + ' · ' + (c.emisor_nombre || ''), body: body, attachments: att, replyTo: c.emisor_email || undefined });
  setConfig_('enviado_' + anio + t, Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm"));
  return { facturas: ing.length, gastos: gas.length, adjuntos: att.length, carpeta: link };
}

// Ejecútalo una vez desde el editor para dar permiso a Drive y Gmail
function autorizar() {
  folder_([]); MailApp.getRemainingDailyQuota(); Logger.log('Permisos OK');
}

/* ============ COLA DE ENCARGOS (para Claude, sin abrir la app) ============ */
// Claude apunta un encargo en la hoja «Cola» y un disparador lo ejecuta cada minuto.
// Fila: id | creado | accion | datos (JSON) | estado (pendiente → hecho / error) | resultado | procesado
// Acciones:
//   crearFactura  datos: { ingId, fecha?, incluido?, iva?, irpf?, pago?, ver_sesiones?, nombre?, lineas?:[{concepto, importe, cant}] }
//                 Sin opciones hace lo mismo que el botón «Crear factura» de la app con ese cobro.
//   refrescar     sin datos: la app vuelve a leer la hoja (para cambios hechos a mano o por Claude en la hoja)
var COLA_HEAD = ['id', 'creado', 'accion', 'datos', 'estado', 'resultado', 'procesado'];
var MESES_ = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function colaSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Cola');
  if (!sh) {
    sh = ss.insertSheet('Cola');
    sh.getRange(1, 1, 1, COLA_HEAD.length).setValues([COLA_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), COLA_HEAD.length).setNumberFormat('@');
  }
  return sh;
}

// Ejecútalo UNA vez desde el editor: crea la hoja «Cola» y el disparador que la revisa cada minuto
function instalarCola() {
  colaSheet_();
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'procesarCola') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('procesarCola').timeBased().everyMinutes(1).create();
  folder_([]);
  Logger.log('Cola instalada: se revisa cada minuto');
}

function procesarCola() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Cola');
  if (!sh || sh.getLastRow() < 2) return;
  var n = sh.getLastRow() - 1, est = sh.getRange(2, 5, n, 1).getDisplayValues(), hay = false;
  for (var i = 0; i < n; i++) if (String(est[i][0]).trim().toLowerCase() === 'pendiente') { hay = true; break; }
  if (!hay) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;   // otra ejecución ya está con la cola
  var hecho = false;
  try {
    var vals = sh.getRange(2, 1, n, COLA_HEAD.length).getDisplayValues();
    for (var r = 0; r < vals.length; r++) {
      if (String(vals[r][4]).trim().toLowerCase() !== 'pendiente') continue;
      var fila = r + 2, estado = 'hecho', res;
      sh.getRange(fila, 5).setValue('procesando'); SpreadsheetApp.flush();
      try {
        var datos = {}; if (String(vals[r][3]).trim()) datos = JSON.parse(vals[r][3]);
        res = colaAccion_(String(vals[r][2]).trim(), datos);
      } catch (e) { estado = 'error'; res = { error: String(e.message || e) }; }
      sh.getRange(fila, 5, 1, 3).setNumberFormat('@').setValues([[estado, JSON.stringify(res), Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss')]]);
      SpreadsheetApp.flush(); hecho = true;
    }
  } finally {
    lock.releaseLock();
    if (hecho) { try { var cc = CacheService.getScriptCache(); cc.remove('widget'); cc.put('fv', String(Date.now()), 21600); } catch (e) {} }
  }
}

function colaAccion_(accion, q) {
  if (accion === 'refrescar') return { ok: true };
  if (accion === 'crearFactura') return facturaDesdeIngreso_(q);
  throw new Error('Acción desconocida: ' + accion);
}

function lineasIng_(i) {
  var L = []; try { L = JSON.parse(i.lineas || '[]'); } catch (e) {}
  if (!L || !L.length) L = [{ tipo: '', importe: num_(i.importe), detalle: '' }];
  return L;
}
function cantLinea_(l) {
  if (num_(l.cant) > 0) return Math.round(num_(l.cant));
  if (num_(l.bono) > 0) { var n = num_(l.bono) - num_(l.previas); return n > 0 ? n : num_(l.bono); }
  var m = /(\d+)\s*sesi/i.exec(l.detalle || ''); return m ? +m[1] : 0;
}
function conceptoSinSesiones_(t) {
  var r = String(t || '').replace(/^\s*\d+\s+sesi\w*\s*[×x]\s*[\d.,]+\s*€\s*(·\s*)?/i, '').trim();
  if (!r || MESES_.indexOf(r.toLowerCase()) >= 0) r = 'Servicios de entrenamiento' + (r ? ' · ' + r : '');
  return r;
}
function r2_(n) { return Math.round(n * 100) / 100; }

// Monta la factura de un cobro igual que la pantalla «Crear factura» de la app y la genera (PDF + número)
function facturaDatos_(q, i, c, cfg, ingresos) {
  var emp = c.tipo_fiscal === 'empresa';
  var meta = {}; try { meta = (JSON.parse(cfg.clientes_meta || '{}') || {})[c.id] || {}; } catch (e) {}
  var has = function (v) { return v !== undefined && v !== null && v !== ''; };
  var iva = has(q.iva) ? num_(q.iva) : has(c.iva) ? num_(c.iva) : num_(has(cfg.iva_defecto) ? cfg.iva_defecto : 21);
  var irpf = has(q.irpf) ? num_(q.irpf) : emp ? num_(has(c.irpf) ? c.irpf : has(cfg.irpf_empresas) ? cfg.irpf_empresas : 15) : 0;
  var incluido = has(q.incluido) ? !!q.incluido : !emp;   // particular: el cobro guarda lo que paga (IVA incluido)
  var verSes = has(q.ver_sesiones) ? !!q.ver_sesiones : meta.sespdf === 'si';
  var src = (q.lineas && q.lineas.length) ? q.lineas : lineasIng_(i).map(function (l) {
    return { concepto: [l.detalle || l.tipo, i.concepto].filter(Boolean).join(' · ') || 'Servicios de entrenamiento', importe: l.importe, cant: cantLinea_(l) };
  });
  src = src.filter(function (l) { return num_(l.importe); });
  if (!src.length) throw new Error('El cobro no tiene importe');
  var k = incluido ? 1 + iva / 100 - irpf / 100 : 1;
  var lineas = src.map(function (l) { return { concepto: verSes ? conceptoSinSesiones_(l.concepto) : String(l.concepto || ''), base: r2_(num_(l.importe) / k), cant: Math.round(num_(l.cant)) || 0 }; });
  var base = r2_(lineas.reduce(function (s, l) { return s + l.base; }, 0)), vr = Math.round(base * irpf) / 100, vi = Math.round(base * iva) / 100;
  if (incluido) { var T = r2_(src.reduce(function (s, l) { return s + num_(l.importe); }, 0)); vi = r2_(T - base + vr); }   // cuadra al céntimo con lo cobrado
  var metodo = q.pago;
  if (!metodo) {
    var ult = ingresos.filter(function (x) { return x.cliente_id === c.id && x.metodo; }).sort(function (a, b) { return String(b.fecha_cobro || b.fecha || '').localeCompare(String(a.fecha_cobro || a.fecha || '')); })[0];
    metodo = ult && ['transferencia', 'bizum', 'efectivo'].indexOf(ult.metodo) >= 0 ? ult.metodo : 'transferencia';
  }
  var iban = metodo === 'transferencia' ? String(cfg.emisor_iban || '').replace(/\s+/g, ' ').trim() : '';
  if (metodo === 'transferencia' && !iban) throw new Error('Falta tu IBAN en Ajustes → Datos de facturación (o indica otra forma de pago)');
  return {
    ingId: i.id, fecha: q.fecha || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    cliente: { nombre: String(q.nombre || meta.nfiscal || c.nombre || '').trim(), nif: String(c.nif || '').trim(), direccion: String(c.direccion || '').trim(), email: String(c.email || '').trim() },
    lineas: lineas.filter(function (l) { return l.base !== 0; }), ver_sesiones: verSes, pago: { metodo: metodo, iban: iban }, iva: iva, irpf: irpf,
    totales: { base: base, iva: vi, irpf: vr, total: r2_(base + vi - vr) }
  };
}

function facturaDesdeIngreso_(q) {
  if (!q || !q.ingId) throw new Error('Falta ingId (el cobro que hay que facturar)');
  var ingresos = readRows_('Ingresos'), i = null;
  for (var a = 0; a < ingresos.length; a++) if (ingresos[a].id === q.ingId) { i = ingresos[a]; break; }
  if (!i) throw new Error('No encuentro el cobro ' + q.ingId);
  if (i.num_factura || i.factura_url) throw new Error('Ese cobro ya tiene la factura ' + i.num_factura);
  var c = null, cls = readRows_('Clientes');
  for (var b = 0; b < cls.length; b++) if (cls[b].id === i.cliente_id) { c = cls[b]; break; }
  if (!c) throw new Error('El cobro no tiene un cliente dado de alta');
  var d = facturaDatos_(q, i, c, getConfig_(), ingresos);
  var r = crearFactura_(d);
  // el cobro debe decir lo mismo que la factura: empresa guarda la base; particular, lo que paga (IVA incluido, menos IRPF)
  var k = c.tipo_fiscal === 'empresa' ? 1 : 1 + d.iva / 100 - d.irpf / 100, old = lineasIng_(i);
  var nuevas = d.lineas.map(function (l) { return { concepto: l.concepto, importe: r2_(l.base * k), cant: l.cant }; });
  var igual = old.length === nuevas.length && old.every(function (o, j) { return Math.abs(num_(o.importe) / k - d.lineas[j].base) < 0.015; });
  if (!igual) {
    var rows = readRows_('Ingresos');
    for (var e = 0; e < rows.length; e++) if (rows[e].id === i.id) {
      var o = rows[e];
      o.lineas = JSON.stringify(nuevas.map(function (n, j) { var p = old[j] || old[0] || {}; var x = { tipo: p.tipo || '', importe: n.importe, detalle: n.concepto }; if (n.cant > 0) x.cant = n.cant; return x; }));
      o.importe = String(r2_(nuevas.reduce(function (s, n) { return s + n.importe; }, 0)));
      upsert_('Ingresos', o); break;
    }
  }
  return { numero: r.numero, url: r.url, fecha: d.fecha, cliente: d.cliente.nombre, base: d.totales.base, iva: d.totales.iva, irpf: d.totales.irpf, total: d.totales.total };
}
