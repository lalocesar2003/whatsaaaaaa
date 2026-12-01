// promos.js — agrega el comando "promos" a tu bot de whatsapp-web.js (Node 18 o superior).
// Todo corre en el mismo servidor del bot: este módulo ejecuta el scraper de Python y responde.
//
// En tu index.js, después de crear el client:
//   require('./promos').registrar(client, {
//     numeros: '51XXXXXXXXX',                 // quién puede pedir promos (separados por coma)
//     carpeta: '/home/usuario/promos',        // carpeta del scraper (con su .venv y .env)
//   });
//
// Qué hace:
//  1. Cuando un número permitido escribe "promos ...", corre el scraper y responde
//     con el resumen + el reporte HTML como archivo adjunto.
//  2. Cada sábado a las 9 a. m. (hora de Perú) manda el resumen sin que lo pidas.
//     Si a esa hora el servidor estaba apagado (corte de luz), lo manda al encender,
//     siempre que todavía sea sábado antes de las 9 p. m.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PERU_UTC = -5;          // Perú no tiene horario de verano
const SABADO = 6;
const HORA_ENVIO = 9;         // 9 a. m.
const HORA_LIMITE = 21;       // después de las 9 p. m. ya no se manda el del sábado
const TIEMPO_MAXIMO = 15 * 60 * 1000;

function soloDigitos(s) {
  return String(s || '').replace(/\D/g, '');
}

function horaPeru(fecha = new Date()) {
  // Devuelve un Date cuyos campos UTC son la hora de Perú.
  return new Date(fecha.getTime() + PERU_UTC * 3600 * 1000);
}

function msHastaProximoSabado(ahora = new Date()) {
  const peru = horaPeru(ahora);
  const objetivo = new Date(Date.UTC(peru.getUTCFullYear(), peru.getUTCMonth(), peru.getUTCDate(), HORA_ENVIO));
  let dias = (SABADO - peru.getUTCDay() + 7) % 7;
  if (dias === 0 && peru >= objetivo) dias = 7;
  objetivo.setUTCDate(objetivo.getUTCDate() + dias);
  return objetivo.getTime() - peru.getTime();
}

function registrar(client, opciones = {}) {
  const numeros = String(opciones.numeros || '').split(',').map(soloDigitos).filter(Boolean);
  const carpeta = opciones.carpeta;
  const python = opciones.python || path.join(carpeta || '', '.venv', 'bin', 'python');
  const destinoSabado = opciones.destinoSabado || (numeros[0] ? `${numeros[0]}@c.us` : null);
  const archivoEstado = path.join(carpeta || '', 'data', 'ultimo_envio_sabado.txt');
  const MessageMedia = opciones.MessageMedia || require('whatsapp-web.js').MessageMedia;

  if (!numeros.length || !carpeta || !fs.existsSync(carpeta)) {
    console.error('[promos] Falta configurar "numeros" o "carpeta": el comando queda desactivado.');
    return { envioSabado: async () => {}, esPromos: async () => false };
  }

  let ocupado = false; // una búsqueda a la vez: dos a la vez gastarían créditos dos veces

  function correrScraper(comando) {
    return new Promise((resolve) => {
      const salida = path.join(os.tmpdir(), `promos_${process.pid}_${Date.now()}.json`);
      const proc = spawn(python, ['scraper.py', '--no-abrir', '--comando', comando, '--salida-json', salida],
        { cwd: carpeta, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
      let log = '';
      proc.stdout.on('data', (d) => { log += d; });
      proc.stderr.on('data', (d) => { log += d; });
      const reloj = setTimeout(() => proc.kill('SIGKILL'), TIEMPO_MAXIMO);
      const terminar = (errorTexto) => {
        clearTimeout(reloj);
        let datos = null;
        try { datos = JSON.parse(fs.readFileSync(salida, 'utf-8')); } catch (_) { /* sin resumen */ }
        fs.rm(salida, { force: true }, () => {});
        if (!datos) {
          console.error('[promos] El scraper falló:\n' + log.slice(-2000));
          datos = { ok: false, texto: errorTexto || ('⚠️ El scraper falló:\n' + log.slice(-400)) };
        }
        resolve(datos);
      };
      proc.on('error', (e) => terminar('⚠️ No pude iniciar Python: ' + e.message));
      proc.on('close', (codigo, senal) => terminar(senal ? '⚠️ El scraper tardó más de 15 minutos.' : null));
    });
  }

  async function responder(destino, comando) {
    const datos = await correrScraper(comando);
    await client.sendMessage(destino, datos.texto);
    if (datos.reporte_ruta && fs.existsSync(datos.reporte_ruta)) {
      // El adjunto es un extra: si WhatsApp Web no lo acepta, el resumen ya llegó igual.
      try {
        const media = MessageMedia.fromFilePath(datos.reporte_ruta);
        await client.sendMessage(destino, media, {
          sendMediaAsDocument: true, caption: '📄 Reporte completo (ábrelo en el navegador)',
        });
      } catch (e) {
        console.error('[promos] No se pudo adjuntar el reporte:', e.message.split('\n')[0]);
      }
    }
    return datos;
  }

  async function esPermitido(msg) {
    if (msg.from.endsWith('@g.us')) return false; // nada de grupos
    if (msg.from.endsWith('@c.us')) return numeros.includes(soloDigitos(msg.from));
    // Con IDs "@lid" (anónimos) el teléfono real se pide a WhatsApp, igual que hace responder.js;
    // contact.number devolvería los dígitos del LID, no el número.
    const candidatos = [];
    try {
      if (typeof client.getContactLidAndPhone === 'function') {
        const [par] = (await client.getContactLidAndPhone([msg.from])) || [];
        if (par && par.pn) candidatos.push(soloDigitos(String(par.pn).replace(/@.*$/, '')));
      }
    } catch (e) {
      console.error('[promos] No pude resolver el número de', msg.from, e.message);
    }
    try {
      const contacto = await msg.getContact();
      if (contacto && contacto.number) candidatos.push(soloDigitos(contacto.number));
    } catch (_) { /* sin contacto */ }
    return candidatos.some((n) => numeros.includes(n));
  }

  // Texto sin formato de WhatsApp (*negrita*, _cursiva_, ~tachado~), p. ej. si se copia del mensaje de ayuda.
  const limpiar = (msg) => (msg.body || '').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
  // Solo "promos" en plural, para no chocar con recordatorios como "promo de Kokoro el viernes 8pm".
  const esComando = (msg) => /^promos(\s|$)/i.test(limpiar(msg));

  // Para el index.js del bot: true si este mensaje es para promos y otros módulos
  // (recordatorios, auto-responder) deben ignorarlo.
  async function esPromos(msg) {
    return esComando(msg) && (await esPermitido(msg));
  }

  client.on('message', async (msg) => {
    const texto = limpiar(msg);
    if (!esComando(msg)) return;
    if (!(await esPermitido(msg))) return; // otros números no gastan tus créditos
    if (ocupado) {
      console.log(`[promos] "${texto}" ignorado: ya hay una búsqueda en curso`);
      await msg.reply('⏳ Ya estoy buscando promos, espera el resultado.');
      return;
    }
    ocupado = true;
    const inicio = Date.now();
    console.log(`[promos] Pedido: "${texto}"`);
    try {
      if (!/ayuda/i.test(texto)) await msg.reply('🔎 Buscando promos… te escribo en 2-3 minutos.');
      const datos = await responder(msg.from, texto);
      console.log(`[promos] Respondido en ${Math.round((Date.now() - inicio) / 1000)} s` +
        (datos.costo_usd != null ? ` · Apify US$ ${datos.costo_usd}` : '') + (datos.ok ? '' : ' · con error'));
    } catch (e) {
      console.error('[promos]', e);
      await msg.reply('⚠️ Algo falló: ' + e.message).catch(() => {});
    } finally {
      ocupado = false;
    }
  });

  // ---- Resumen automático de los sábados ----
  function yaSeEnvio(fechaPeru) {
    try { return fs.readFileSync(archivoEstado, 'utf-8').trim() === fechaPeru; } catch (_) { return false; }
  }

  async function envioSabado() {
    const hoy = horaPeru().toISOString().slice(0, 10);
    if (yaSeEnvio(hoy) || !destinoSabado) return;
    if (ocupado) { // justo estabas consultando: se reintenta en 5 minutos
      setTimeout(envioSabado, 5 * 60 * 1000);
      return;
    }
    ocupado = true;
    try {
      const datos = await responder(destinoSabado, 'promos');
      if (datos.ok) {
        fs.mkdirSync(path.dirname(archivoEstado), { recursive: true });
        fs.writeFileSync(archivoEstado, hoy);
      }
    } catch (e) {
      console.error('[promos] Falló el envío del sábado:', e);
    } finally {
      ocupado = false;
    }
  }

  function programarSabado() {
    const ms = msHastaProximoSabado();
    console.log(`[promos] Próximo resumen automático en ${(ms / 3600000).toFixed(1)} h`);
    setTimeout(async () => { await envioSabado(); programarSabado(); }, ms);
  }

  // Si el servidor se prendió un sábado después de las 9 a. m. (p. ej. tras un corte de luz), recupera el envío.
  const alConectar = () => {
    const peru = horaPeru();
    const hora = peru.getUTCHours();
    if (peru.getUTCDay() === SABADO && hora >= HORA_ENVIO && hora < HORA_LIMITE) {
      setTimeout(envioSabado, 60 * 1000); // un minuto para que WhatsApp termine de sincronizar
    }
  };
  if (client.info) alConectar(); // el bot ya estaba conectado
  else client.once('ready', alConectar);
  programarSabado();
  console.log(`[promos] Listo. Números permitidos: ${numeros.join(', ')}`);
  return { envioSabado, esPromos };
}

module.exports = { registrar, _internos: { msHastaProximoSabado, horaPeru } };
