const config = require('./config');
const leads = require('./leads');
const { normalizeNumber, formatDay, formatHour } = require('./utils');

// ================================================================
// COMANDOS — César controla la prospección escribiendo al número
// del bot desde su número personal (/estado, /pausar, /seguir...).
// ================================================================

function ayuda() {
  return '🤖 *Comandos de prospección*\n\n' +
    '/estado — resumen de la prospección\n' +
    '/pausar — no contactar negocios nuevos\n' +
    '/seguir — retomar los envíos\n' +
    '/reuniones — próximas reuniones\n' +
    '/cancelar 3 — cancela la reunión #3 y libera ese horario\n' +
    `/proyectos 1 — proyectos que tienes en curso (con ${config.prospeccion.maxProyectos} no agendo más reuniones)\n` +
    '/reactivar 987654321 — el bot vuelve a conversar con ese negocio\n\n' +
    '_Los negocios que ya están conversando siempre reciben respuesta, aunque la prospección esté en pausa._';
}

function describirReunion(r) {
  return `#${r.id} ${formatDay(r.inicio)} ${formatHour(r.inicio)} — ${r.nombre || 'Sin nombre'} (+${r.telefono}) · 📍 ${r.lugar}`;
}

function listaReuniones() {
  const reuniones = leads.proximasReuniones();
  return reuniones.length ? reuniones.map(describirReunion).join('\n') : '(ninguna)';
}

function estado() {
  const c = leads.contarPorEstado();
  const pausado = leads.estaPausado();
  const motivo = leads.motivoPausa();
  const max = config.prospeccion.maxProyectos;
  const proyectos = leads.proyectosActivos();
  return '📊 *Estado de la prospección*\n\n' +
    (pausado ? `⏸️ En pausa${motivo ? ` (${motivo})` : ''}` : '▶️ Activa') + '\n' +
    `🗂️ Proyectos en curso: ${proyectos}/${max}${proyectos >= max ? ' (no agendo más reuniones)' : ''}\n` +
    `📤 Enviados hoy: ${leads.enviadosHoy()}/${config.dailyLimit}\n` +
    `📋 Por contactar: ${c.PENDIENTE}\n` +
    `📨 Esperando respuesta: ${c.ENVIADO}\n` +
    `💬 Conversando: ${c.CONVERSANDO}\n` +
    `📅 Agendados: ${c.AGENDADO} · 🙋 Derivados: ${c.DERIVADO} · 🚫 Rechazados: ${c.RECHAZADO} · 📵 Sin WhatsApp: ${c.SIN_WHATSAPP}\n\n` +
    `*Próximas reuniones:*\n${listaReuniones()}`;
}

/**
 * Procesa un mensaje de César. Devuelve true si era un comando.
 * opciones: { avisar(texto), alReanudar() }
 */
async function manejar(texto, { avisar, alReanudar }) {
  const limpio = String(texto || '').replace(/[*_~`]/g, '').trim();
  if (!limpio.startsWith('/')) return false;

  const [nombre, ...args] = limpio.slice(1).split(/\s+/);
  const comando = nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  console.log(`🕹️ [Comandos] César: "${limpio}"`);

  let respuesta;
  switch (comando) {
    case 'estado':
      respuesta = estado();
      break;

    case 'pausar':
    case 'pausa':
      if (leads.estaPausado()) {
        respuesta = '⏸️ La prospección ya estaba en pausa.';
      } else {
        leads.pausar('pausada por ti');
        respuesta = '⏸️ Prospección en pausa: no contactaré negocios nuevos hasta que me escribas /seguir.\n\n' +
          '_Los que ya están conversando siguen recibiendo respuesta._';
      }
      break;

    case 'seguir':
    case 'reanudar':
      if (!leads.estaPausado()) {
        respuesta = '▶️ La prospección ya estaba activa.';
      } else {
        leads.reanudar();
        if (alReanudar) alReanudar();
        respuesta = '▶️ Prospección reactivada. Retomo los envíos en la próxima ronda.';
      }
      break;

    case 'reuniones':
      respuesta = `📅 *Próximas reuniones*\n\n${listaReuniones()}`;
      break;

    case 'cancelar': {
      const id = Number(String(args[0] || '').replace('#', ''));
      respuesta = id && leads.cancelarReunion(id)
        ? `🗑️ Reunión #${id} cancelada. Ese horario vuelve a estar libre.`
        : '⚠️ No encontré esa reunión. Escribe /reuniones para ver los números.';
      break;
    }

    case 'proyectos': {
      const n = Number(args[0]);
      if (args[0] === undefined || isNaN(n) || n < 0) {
        respuesta = `🗂️ Proyectos en curso: ${leads.proyectosActivos()}/${config.prospeccion.maxProyectos}. ` +
          'Para cambiarlo: /proyectos 1';
      } else {
        leads.fijarProyectos(n);
        const max = config.prospeccion.maxProyectos;
        respuesta = `🗂️ Proyectos en curso: ${n}/${max}.` + (n >= max
          ? ' No agendaré más reuniones: si alguien quiere reunirse, te lo paso a ti.'
          : ' Sigo agendando reuniones.');
      }
      break;
    }

    case 'reactivar': {
      const telefono = normalizeNumber(args.join(''), config.defaultCountryCode);
      const lead = telefono && leads.obtener(telefono);
      if (!lead) {
        respuesta = '⚠️ Ese número no está en la base de prospección. Ejemplo: /reactivar 987654321';
      } else {
        leads.reactivar(telefono);
        respuesta = `✅ El bot vuelve a conversar con ${lead.nombre || 'el negocio'} (+${telefono}).`;
      }
      break;
    }

    default:
      respuesta = ayuda();
  }

  await avisar(respuesta);
  return true;
}

module.exports = { manejar, estado };
