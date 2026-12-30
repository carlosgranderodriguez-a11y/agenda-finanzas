/* ============ COLORES EN GOOGLE CALENDAR ============ */
// Pinta cada evento de tu calendario principal con el color de su área de la Agenda.
// Mismas reglas que la app: 1) área elegida a mano para ese evento, 2) nombre de un cliente
// con área en el título, 3) palabras clave del área. Los eventos sin área no se tocan.
// Ejecuta instalarColores() UNA vez: deja un disparador que repasa el calendario cada 10 minutos.

// Google solo tiene 11 colores de evento: 1 lavanda, 2 salvia, 3 uva, 4 flamenco, 5 plátano,
// 6 mandarina, 7 turquesa, 8 grafito, 9 arándano, 10 albahaca, 11 tomate
var GCAL_POR_AREA = { fut: '10', esg: '9', cli: '5', tri: '6', per: '3', a6fou65: '4', ao135zo: '5', ao9vjdp: '7', au2ialm: '8', a30716r: '2' };
var GCAL_PALETA = { '1': '#7986cb', '2': '#33b679', '3': '#8e24aa', '4': '#e67c73', '5': '#f6bf26', '6': '#f4511e', '7': '#039be5', '8': '#616161', '9': '#3f51b5', '10': '#0b8043', '11': '#d50000' };
var COLORES_DIAS_ATRAS = 7, COLORES_DIAS_DELANTE = 120;

function instalarColores() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'colorearCalendario') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('colorearCalendario').timeBased().everyMinutes(10).create();
  Logger.log('Colores instalados: ' + colorearCalendario() + ' eventos pintados ahora; se repasa cada 10 minutos');
}

function quitarColores() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'colorearCalendario') ScriptApp.deleteTrigger(t); });
  Logger.log('Disparador de colores quitado (los colores ya puestos se quedan)');
}

function colorearCalendario() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return 0;
  try {
    var cfg = getConfig_(), cats = categorias_(), catIds = {}, areaMap = {}, meta = {};
    cats.forEach(function (c) { catIds[c.id] = c; });
    try { areaMap = JSON.parse(cfg.eventos_area || '{}') || {}; } catch (e) { areaMap = {}; }
    try { meta = JSON.parse(cfg.clientes_meta || '{}') || {}; } catch (e) { meta = {}; }
    // clientes con área: su nombre (o alias) en el título manda sobre las palabras clave
    var reglas = [];
    readRows_('Clientes').forEach(function (c) {
      var m = meta[c.id];
      if (!m || !m.area || !catIds[m.area]) return;
      var n = String(m.alias || c.nombre || '').trim().toLowerCase();
      if (n.length >= 3) reglas.push({ n: n, area: m.area });
    });
    reglas.sort(function (a, b) { return b.n.length - a.n.length; });

    var cal = CalendarApp.getDefaultCalendar(), hoy = new Date(new Date().setHours(0, 0, 0, 0));
    var evs = cal.getEvents(new Date(hoy.getTime() - COLORES_DIAS_ATRAS * 86400000), new Date(hoy.getTime() + COLORES_DIAS_DELANTE * 86400000));
    var series = {}, n = 0;
    evs.forEach(function (ev) {
      try {
        var id = ev.getId(), area = areaCol_(id, ev.getTitle(), areaMap, catIds, reglas, cats);
        if (!area) return;
        var col = colorCol_(catIds[area]);
        if (!col) return;
        if (ev.isRecurringEvent()) {
          if (series[id]) return;
          series[id] = true;
          var s = ev.getEventSeries();
          if (String(s.getColor() || '') !== col) { s.setColor(col); n++; }
        } else if (String(ev.getColor() || '') !== col) { ev.setColor(col); n++; }
      } catch (e) { /* evento que no se puede editar: se salta */ }
    });
    return n;
  } finally { lock.releaseLock(); }
}

function areaCol_(id, titulo, areaMap, catIds, reglas, cats) {
  if (areaMap[id] && catIds[areaMap[id]]) return areaMap[id];
  var t = String(titulo || '').toLowerCase();
  for (var i = 0; i < reglas.length; i++) if (t.indexOf(reglas[i].n) >= 0) return reglas[i].area;
  for (var j = 0; j < cats.length; j++) {
    var kws = String(cats[j].palabras_clave || '').split(',');
    for (var k = 0; k < kws.length; k++) {
      var w = kws[k].trim().toLowerCase();
      if (w && w.indexOf('wc:') !== 0 && w.indexOf('gc:') !== 0 && t.indexOf(w) >= 0) return cats[j].id;
    }
  }
  return '';
}

// color de Google para un área: «gc:N» en sus palabras clave (N de 1 a 11) > tabla fija > el más parecido a su color
function colorCol_(cat) {
  if (!cat) return '';
  var m = String(cat.palabras_clave || '').match(/gc:\s*(\d{1,2})/i);
  if (m && GCAL_PALETA[String(+m[1])]) return String(+m[1]);
  if (GCAL_POR_AREA[cat.id]) return GCAL_POR_AREA[cat.id];
  var a = rgbCol_(cat.fg);
  if (!a) return '';
  var mejor = '', dm = 1e9;
  Object.keys(GCAL_PALETA).forEach(function (k) {
    var b = rgbCol_(GCAL_PALETA[k]), d = Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2) + Math.pow(a[2] - b[2], 2);
    if (d < dm) { dm = d; mejor = k; }
  });
  return mejor;
}

function rgbCol_(hex) {
  var m = String(hex || '').match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}
