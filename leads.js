const fs = require('fs');
const path = require('path');
const config = require('./config');
const { normalizeNumber, loadNumbers, loadHistory, getLocalDateString } = require('./utils');
const automaticos = require('./automaticos');

// Base de datos SQLite incluida en Node 22.13+ (avisa que es experimental al cargar)
const { DatabaseSync } = require('node:sqlite');

// ================================================================
// LEADS — Cada negocio con su estado, la conversación y las reuniones.
// Un solo archivo (prospeccion.db) evita escribirle dos veces al mismo número.
// ================================================================

const ESTADOS = {
  PENDIENTE: 'PENDIENTE',       // Cargado desde leads.txt, falta el primer mensaje
  ENVIADO: 'ENVIADO',           // Se envió el primer mensaje
  CONVERSANDO: 'CONVERSANDO',   // Respondió y el bot conversa con él
  AGENDADO: 'AGENDADO',         // Reunión confirmada: el bot ya no responde
  RECHAZADO: 'RECHAZADO',       // Dijo que no: el bot ya no responde
  DERIVADO: 'DERIVADO',         // Pasó a César (precio fuera de guion, audio, etc.)
  SIN_WHATSAPP: 'SIN_WHATSAPP', // El número no tiene WhatsApp
  ERROR: 'ERROR',               // Falló el envío del primer mensaje
  DESCARTADO: 'DESCARTADO'      // Contactado con el sistema anterior: no se toca
};

// Estados en los que el bot conversa
const ACTIVOS = [ESTADOS.ENVIADO, ESTADOS.CONVERSANDO];

let db = null;

function abrir() {
  if (db) return db;
  db = new DatabaseSync(config.prospeccion.dbFile);
  db.exec(`
    CREATE TABLE IF NOT EXISTS leads (
      telefono      TEXT PRIMARY KEY,
      nombre        TEXT,
      categoria     TEXT,
      segmento      TEXT,
      estado        TEXT NOT NULL DEFAULT 'PENDIENTE',
      motivo        TEXT,
      respuestas    INTEGER NOT NULL DEFAULT 0,
      cesar_en_chat INTEGER NOT NULL DEFAULT 0,
      creado        TEXT NOT NULL,
      enviado       TEXT,
      actualizado   TEXT
    );
    CREATE TABLE IF NOT EXISTS mensajes (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      telefono TEXT NOT NULL,
      rol      TEXT NOT NULL,
      texto    TEXT NOT NULL,
      fecha    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mensajes_telefono ON mensajes (telefono, id);
    CREATE TABLE IF NOT EXISTS reuniones (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      telefono TEXT NOT NULL,
      inicio   TEXT NOT NULL,
      lugar    TEXT,
      estado   TEXT NOT NULL DEFAULT 'AGENDADA',
      creado   TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ajustes (
      clave TEXT PRIMARY KEY,
      valor TEXT
    );
  `);
  return db;
}

function ahoraISO() {
  return new Date().toISOString();
}

function aLead(fila) {
  if (!fila) return null;
  return {
    telefono: fila.telefono,
    nombre: fila.nombre || '',
    categoria: fila.categoria || '',
    segmento: fila.segmento || '',
    estado: fila.estado,
    motivo: fila.motivo || '',
    respuestas: fila.respuestas,
    cesarEnChat: fila.cesar_en_chat === 1,
    creado: fila.creado,
    enviado: fila.enviado
  };
}

// ---------------- Ajustes (pausa) ----------------

function leerAjuste(clave, porDefecto = null) {
  const fila = abrir().prepare('SELECT valor FROM ajustes WHERE clave = ?').get(clave);
  return fila ? fila.valor : porDefecto;
}

function guardarAjuste(clave, valor) {
  abrir().prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor')
    .run(clave, String(valor));
}

function estaPausado() {
  return leerAjuste('pausado', '0') === '1';
}

function pausar(motivo) {
  guardarAjuste('pausado', '1');
  guardarAjuste('motivo_pausa', motivo || '');
}

function reanudar() {
  guardarAjuste('pausado', '0');
  guardarAjuste('motivo_pausa', '');
}

function motivoPausa() {
  return leerAjuste('motivo_pausa', '');
}


// ---------------- Segmento del negocio ----------------

function sinTildes(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const PALABRAS_CORPORATIVO = [
  'abogad', 'estudio juridico', 'juridic', 'legal', 'notari', 'ingenier', 'consultor', 'contab', 'contador',
  'auditor', 'constructor', 'inmobiliari', 'arquitect', 'empresa', 'corporaci', 'logistic', 'transporte',
  'seguros', 'financ', 'asesor', 'industri', 'importad', 'exportad', 'distribuid', 'oficina', ' s.a.c', ' sac',
  ' e.i.r.l', ' eirl', ' s.r.l', ' srl', 'agencia', 'topograf', 'minera', 'agroindustri'
];

const PALABRAS_LOCAL = [
  'spa', 'salon', 'estetica', 'belleza', 'barber', 'peluquer', 'unas', 'nails', 'maquillaje', 'cosmet',
  'tienda', 'boutique', 'restaurant', 'cafe', 'cevicher', 'polleri', 'pizzer', 'chifa', 'panader', 'pasteler',
  'reposter', 'floreri', 'gimnasio', 'gym', 'veterinari', 'ferreteri', 'bodega', 'minimarket', 'market', 'ropa',
  'zapat', 'calzado', 'joyeri', 'optica', 'lavanderi', 'hotel', 'hostal', 'jugueri', 'regalo', 'libreri',
  'dental', 'odontolog', 'clinica', 'consultorio', 'masaje', 'tatuaj', 'tattoo', 'muebleri', 'decoraci',
  'eventos', 'fotograf', 'academia', 'taller', 'licoreri', 'heladeri', 'snack', 'bar '
];

/**
 * LOCAL (spas, tiendas, negocios de la zona) o CORPORATIVO (estudios, oficinas, empresas)
 * según el rubro o el nombre. Devuelve null si no hay pistas.
 */
function clasificarPorTexto(...textos) {
  const t = ` ${sinTildes(textos.filter(Boolean).join(' '))} `;
  if (!t.trim()) return null;
  if (PALABRAS_CORPORATIVO.some(p => t.includes(p))) return 'CORPORATIVO';
  if (PALABRAS_LOCAL.some(p => t.includes(p))) return 'LOCAL';
  return null;
}

// ---------------- Carga desde leads.txt ----------------

/**
 * Interpreta una línea "Nombre | teléfono | rubro | segmento". El orden de los campos
 * es flexible: el teléfono se reconoce por los dígitos y el segmento por su nombre.
 */
function parsearLinea(linea) {
  const limpia = String(linea || '').replace(/^﻿/, '').trim();
  if (!limpia || limpia.startsWith('#')) return null;

  const partes = limpia.split('|').map(p => p.trim()).filter(Boolean);
  const esTelefono = p => /^[+\d\s().-]{8,}$/.test(p) && p.replace(/\D/g, '').length >= 8;

  const telefonoTexto = partes.find(esTelefono);
  const telefono = normalizeNumber(telefonoTexto || '', config.defaultCountryCode);
  if (!telefono) return null;

  const resto = partes.filter(p => p !== telefonoTexto);
  const segmentoTexto = resto.find(p => /^(local|corporativo)$/i.test(p));
  const textos = resto.filter(p => p !== segmentoTexto);

  return {
    telefono,
    nombre: textos[0] || '',
    categoria: textos[1] || '',
    segmento: segmentoTexto ? segmentoTexto.toUpperCase() : clasificarPorTexto(textos[1], textos[0])
  };
}

/**
 * Agrega a la base los negocios nuevos de leads.txt. Los números que ya existen
 * (contactados antes o repetidos) se omiten: nunca se le escribe dos veces a nadie.
 */
function sincronizarArchivo(archivo = config.prospeccion.leadsFile) {
  if (!fs.existsSync(archivo)) return { nuevos: 0, repetidos: 0 };
  const lineas = fs.readFileSync(archivo, 'utf-8').split(/\r?\n/);
  const insertar = abrir().prepare(
    'INSERT OR IGNORE INTO leads (telefono, nombre, categoria, segmento, estado, creado) VALUES (?, ?, ?, ?, ?, ?)'
  );
  let nuevos = 0;
  let repetidos = 0;
  for (const linea of lineas) {
    const lead = parsearLinea(linea);
    if (!lead) continue;
    const r = insertar.run(lead.telefono, lead.nombre, lead.categoria, lead.segmento, ESTADOS.PENDIENTE, ahoraISO());
    if (r.changes > 0) nuevos++;
    else repetidos++;
  }
  if (nuevos > 0) console.log(`📥 [Leads] ${nuevos} negocio(s) nuevo(s) cargado(s) desde leads.txt.`);
  return { nuevos, repetidos };
}

/**
 * Una sola vez: registra como DESCARTADO a todos los números del sistema anterior
 * (proyecto universitario), para no volver a escribirles ni responderles.
 */
function migrarAnteriores() {
  if (leerAjuste('migrado') === '1') return 0;
  const numeros = new Set();
  for (const e of loadHistory(config.historyFile).sent) if (e.number) numeros.add(e.number);
  for (const n of loadNumbers(config.numbersFile, config.defaultCountryCode)) numeros.add(n);
  const dir = config.responder.conversationsDir;
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) numeros.add(path.basename(f, '.json'));
  }

  const insertar = abrir().prepare(
    'INSERT OR IGNORE INTO leads (telefono, estado, motivo, creado) VALUES (?, ?, ?, ?)'
  );
  let total = 0;
  for (const n of numeros) {
    total += insertar.run(n, ESTADOS.DESCARTADO, 'Contactado con el sistema anterior', ahoraISO()).changes;
  }
  guardarAjuste('migrado', '1');
  console.log(`🗄️ [Leads] ${total} número(s) del sistema anterior marcados como DESCARTADO.`);
  return total;
}

/**
 * Una sola vez: marca como automáticas las bienvenidas de WhatsApp Business que ya
 * están en el historial, y los negocios que quedaron como "rechazo" solo por una
 * de ellas vuelven a esperar respuesta.
 */
function migrarAutomaticos() {
  if (leerAjuste('automaticos') === '1') return 0;
  // Solo la primera respuesta de cada negocio, igual que el filtro en vivo
  const filas = abrir().prepare(
    "SELECT id, telefono, texto FROM mensajes WHERE id IN (SELECT MIN(id) FROM mensajes WHERE rol = 'prospecto' GROUP BY telefono)"
  ).all();
  const etiquetar = abrir().prepare('UPDATE mensajes SET texto = ? WHERE id = ?');
  let total = 0;
  for (const f of filas) {
    if (f.texto.startsWith(automaticos.ETIQUETA) || !automaticos.esRespuestaAutomatica(f.texto)) continue;
    etiquetar.run(automaticos.ETIQUETA + f.texto, f.id);
    total++;
  }
  const rechazosFalsos = abrir().prepare(`
    SELECT l.telefono FROM leads l WHERE l.estado = ?
      AND EXISTS (SELECT 1 FROM mensajes m WHERE m.telefono = l.telefono AND m.rol = 'prospecto')
      AND NOT EXISTS (
        SELECT 1 FROM mensajes m WHERE m.telefono = l.telefono AND m.rol = 'prospecto' AND m.texto NOT LIKE ?
      )`).all(ESTADOS.RECHAZADO, automaticos.ETIQUETA + '%');
  for (const { telefono } of rechazosFalsos) {
    cambiarEstado(telefono, ESTADOS.ENVIADO, 'Era una respuesta automática, no un rechazo');
  }
  guardarAjuste('automaticos', '1');
  console.log(`🤖 [Leads] ${total} respuesta(s) automática(s) marcadas en el historial; ${rechazosFalsos.length} negocio(s) vuelven a esperar respuesta.`);
  return total;
}

// ---------------- Consultas y cambios de estado ----------------

function obtener(telefono) {
  return aLead(abrir().prepare('SELECT * FROM leads WHERE telefono = ?').get(telefono));
}

function pendientes(limite) {
  return abrir().prepare('SELECT * FROM leads WHERE estado = ? ORDER BY creado, rowid LIMIT ?')
    .all(ESTADOS.PENDIENTE, limite).map(aLead);
}

function enviadosHoy() {
  const hoy = getLocalDateString();
  return abrir().prepare('SELECT enviado FROM leads WHERE enviado IS NOT NULL').all()
    .filter(f => getLocalDateString(new Date(f.enviado)) === hoy).length;
}

function contarPorEstado() {
  const conteo = {};
  for (const e of Object.values(ESTADOS)) conteo[e] = 0;
  for (const f of abrir().prepare('SELECT estado, COUNT(*) AS n FROM leads GROUP BY estado').all()) {
    conteo[f.estado] = f.n;
  }
  return conteo;
}

function cambiarEstado(telefono, estado, motivo = null) {
  abrir().prepare('UPDATE leads SET estado = ?, motivo = COALESCE(?, motivo), actualizado = ? WHERE telefono = ?')
    .run(estado, motivo, ahoraISO(), telefono);
}

function fijarSegmento(telefono, segmento) {
  abrir().prepare('UPDATE leads SET segmento = ? WHERE telefono = ?').run(segmento, telefono);
}

function marcarEnviado(telefono, texto) {
  const ahora = ahoraISO();
  abrir().prepare('UPDATE leads SET estado = ?, enviado = ?, actualizado = ? WHERE telefono = ?')
    .run(ESTADOS.ENVIADO, ahora, ahora, telefono);
  guardarMensaje(telefono, 'bot', texto);
}

function sumarRespuesta(telefono) {
  abrir().prepare('UPDATE leads SET respuestas = respuestas + 1 WHERE telefono = ?').run(telefono);
}

function marcarCesarEnChat(telefono) {
  abrir().prepare('UPDATE leads SET cesar_en_chat = 1, actualizado = ? WHERE telefono = ?').run(ahoraISO(), telefono);
}

/**
 * Devuelve un chat al bot (por ejemplo, tras una derivación que César ya resolvió).
 */
function reactivar(telefono) {
  abrir().prepare(
    'UPDATE leads SET estado = ?, motivo = NULL, respuestas = 0, cesar_en_chat = 0, actualizado = ? WHERE telefono = ?'
  ).run(ESTADOS.CONVERSANDO, ahoraISO(), telefono);
}

// ---------------- Mensajes ----------------

function guardarMensaje(telefono, rol, texto) {
  abrir().prepare('INSERT INTO mensajes (telefono, rol, texto, fecha) VALUES (?, ?, ?, ?)')
    .run(telefono, rol, String(texto), ahoraISO());
}

/**
 * Últimos mensajes con un negocio, del más antiguo al más reciente.
 * rol: "bot", "prospecto" o "cesar" (escrito a mano).
 */
/** Marca como automático el último mensaje guardado del negocio (lo detectó ChatGPT). */
function etiquetarUltimoComoAutomatico(telefono) {
  abrir().prepare(`
    UPDATE mensajes SET texto = ? || texto
    WHERE id = (SELECT MAX(id) FROM mensajes WHERE telefono = ? AND rol = 'prospecto') AND texto NOT LIKE ?`)
    .run(automaticos.ETIQUETA, telefono, automaticos.ETIQUETA + '%');
}

/** Cuántos negocios mandaron una respuesta automática. */
function contarAutomaticos() {
  return abrir().prepare(
    "SELECT COUNT(DISTINCT telefono) AS n FROM mensajes WHERE rol = 'prospecto' AND texto LIKE ?"
  ).get(automaticos.ETIQUETA + '%').n;
}

function historial(telefono, limite = 20) {
  return abrir().prepare('SELECT rol, texto FROM mensajes WHERE telefono = ? ORDER BY id DESC LIMIT ?')
    .all(telefono, limite).reverse();
}

// ---------------- Reuniones ----------------

function agendarReunion(telefono, inicio, lugar) {
  const r = abrir().prepare('INSERT INTO reuniones (telefono, inicio, lugar, creado) VALUES (?, ?, ?, ?)')
    .run(telefono, inicio.toISOString(), lugar || '', ahoraISO());
  return Number(r.lastInsertRowid);
}

/**
 * Reuniones agendadas que aún no terminan, con los datos del negocio.
 */
function proximasReuniones(ahora = new Date()) {
  const desde = new Date(ahora.getTime() - config.prospeccion.horarioReuniones.duracionMin * 60000).toISOString();
  return abrir().prepare(`
    SELECT r.id, r.telefono, r.inicio, r.lugar, l.nombre
    FROM reuniones r LEFT JOIN leads l ON l.telefono = r.telefono
    WHERE r.estado = 'AGENDADA' AND r.inicio >= ?
    ORDER BY r.inicio
  `).all(desde).map(f => ({ ...f, inicio: new Date(f.inicio) }));
}

function cancelarReunion(id) {
  return abrir().prepare("UPDATE reuniones SET estado = 'CANCELADA' WHERE id = ? AND estado = 'AGENDADA'").run(id).changes > 0;
}

module.exports = {
  ESTADOS,
  ACTIVOS,
  abrir,
  clasificarPorTexto,
  parsearLinea,
  sincronizarArchivo,
  migrarAnteriores,
  migrarAutomaticos,
  obtener,
  pendientes,
  enviadosHoy,
  contarPorEstado,
  cambiarEstado,
  fijarSegmento,
  marcarEnviado,
  sumarRespuesta,
  marcarCesarEnChat,
  reactivar,
  guardarMensaje,
  etiquetarUltimoComoAutomatico,
  contarAutomaticos,
  historial,
  agendarReunion,
  proximasReuniones,
  cancelarReunion,
  estaPausado,
  pausar,
  reanudar,
  motivoPausa
};
