const { OpenAI, toFile } = require('openai');
const config = require('./config');
const leads = require('./leads');
const comandos = require('./comandos');
const { buildSystemPrompt } = require('./prompt');
const automaticos = require('./automaticos');
const { sleep, getRandomInt, formatTime, formatDay, formatHour, getLocalDateString } = require('./utils');

const { ESTADOS } = leads;

let openai = null;
let responderActive = false;

// Se llama cuando César escribe /seguir (index.js programa la siguiente ronda)
let alReanudar = () => {};

/**
 * Inicializa el cliente de OpenAI.
 * Retorna true si se activó correctamente, false si falta la API key.
 */
function initResponder(opciones = {}) {
  if (opciones.alReanudar) alReanudar = opciones.alReanudar;
  const apiKey = config.responder.apiKey;
  if (!apiKey || apiKey === '') {
    console.log('⚠️ [Responder] OPENAI_API_KEY no configurada. Auto-responder DESACTIVADO.');
    console.log('   💡 Configúralo con: export OPENAI_API_KEY="sk-..."');
    return false;
  }
  openai = new OpenAI({ apiKey });
  responderActive = true;
  console.log('🤖 [Responder] Auto-responder activado con ChatGPT (modelo: ' + config.responder.model + ').');
  return true;
}

// Mapa LID -> teléfono (respaldo cuando WhatsApp no expone el número)
const lidToPhone = new Map();

// Cola por prospecto: agrupa mensajes seguidos en una sola respuesta
const pendingByNumber = new Map(); // number -> { chatId, texts: [] }
const processingNumbers = new Set();

// Textos que el propio bot está enviando: sirven para distinguir los mensajes
// del bot de los que César escribe a mano desde su celular
const botSentTexts = new Map(); // texto -> cantidad pendiente de confirmar

function markBotMessage(text) {
  const key = String(text || '').trim();
  botSentTexts.set(key, (botSentTexts.get(key) || 0) + 1);
}

function consumeBotMessage(text) {
  const key = String(text || '').trim();
  const count = botSentTexts.get(key) || 0;
  if (count === 0) return false;
  if (count === 1) botSentTexts.delete(key);
  else botSentTexts.set(key, count - 1);
  return true;
}

async function sendAsBot(client, chatId, text) {
  markBotMessage(text);
  return client.sendMessage(chatId, text);
}

function cleanDigits(value) {
  return String(value || '').replace(/@.*$/, '').replace(/\D/g, '');
}

/**
 * Consulta a WhatsApp el par { lid, pn } de uno o varios IDs.
 */
async function lookupLidAndPhone(client, ids) {
  if (typeof client.getContactLidAndPhone !== 'function') return [];
  try {
    const res = await client.getContactLidAndPhone(ids);
    return Array.isArray(res) ? res : [];
  } catch (e) {
    console.log(`⚠️ [Responder] getContactLidAndPhone falló: ${e.message}`);
    return [];
  }
}

/**
 * Obtiene el número telefónico real del remitente.
 * WhatsApp puede entregar el chat como @c.us (número) o @lid (ID anónimo).
 * Para @lid, contact.number devuelve los dígitos del LID, no el teléfono,
 * así que se usa getContactLidAndPhone y el mapa LID -> teléfono.
 */
async function resolveSenderNumber(client, msg) {
  return resolveNumber(client, msg.from);
}

async function resolveNumber(client, id) {
  if (!id) return null;
  if (id.endsWith('@c.us')) return id.replace('@c.us', '');
  if (!id.endsWith('@lid')) return null;

  const [entry] = await lookupLidAndPhone(client, [id]);
  const pn = entry && cleanDigits(entry.pn);
  if (pn) {
    lidToPhone.set(id, pn);
    return pn;
  }

  if (lidToPhone.has(id)) return lidToPhone.get(id);

  return null;
}

/**
 * Envía un aviso a César por WhatsApp.
 */
async function notifyCesar(client, text) {
  if (!config.responder.cesarNumber) return;
  try {
    await sendAsBot(client, `${config.responder.cesarNumber}@c.us`, text);
  } catch (e) {
    console.error('❌ [Responder] No se pudo avisar a César:', e.message);
  }
}

function describirLead(lead) {
  return `${lead.nombre || 'Negocio sin nombre'} (+${lead.telefono})`;
}

// ---------------- Clasificación del negocio ----------------

/**
 * LOCAL o CORPORATIVO con ChatGPT, para negocios cuyo rubro no se reconoce por palabras clave.
 */
async function clasificarSegmento(lead) {
  if (!openai || (!lead.nombre && !lead.categoria)) return 'LOCAL';
  try {
    const res = await openai.chat.completions.create({
      model: config.responder.model,
      temperature: 0,
      max_tokens: 20,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Clasifica un negocio de Perú. Responde solo JSON: {"segmento": "LOCAL" | "CORPORATIVO"}. ' +
            'LOCAL: negocios que atienden al público (spas, salones, tiendas, restaurantes, consultorios, gimnasios). ' +
            'CORPORATIVO: estudios de abogados, ingeniería, consultoras, contadores, constructoras y empresas que venden a otras empresas.'
        },
        { role: 'user', content: `Nombre: ${lead.nombre || '-'}\nRubro: ${lead.categoria || '-'}` }
      ]
    });
    const segmento = JSON.parse(res.choices[0].message.content).segmento;
    return segmento === 'CORPORATIVO' ? 'CORPORATIVO' : 'LOCAL';
  } catch (e) {
    console.log(`⚠️ [Responder] No se pudo clasificar +${lead.telefono}: ${e.message}. Se usa LOCAL.`);
    return 'LOCAL';
  }
}

// ---------------- Reuniones ----------------

/**
 * Revisa que la reunión propuesta por ChatGPT se pueda agendar.
 * Devuelve { inicio } si es válida o { problema } con el motivo.
 */
function validarReunion(reunion, ahora, ocupadas) {
  const p = config.prospeccion;
  const h = p.horarioReuniones;

  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(reunion.fecha || '').trim());
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(reunion.hora || '').trim());
  if (!f || !t) return { problema: 'falta el día o la hora exacta; pregúntalos antes de confirmar' };

  const inicio = new Date(Number(f[1]), Number(f[2]) - 1, Number(f[3]), Number(t[1]), Number(t[2]));
  if (isNaN(inicio.getTime())) return { problema: 'la fecha o la hora no es válida' };
  if (getLocalDateString(inicio) <= getLocalDateString(ahora)) {
    return { problema: 'no se puede agendar para hoy ni para un día que ya pasó; propón mañana u otro día' };
  }

  const minutos = inicio.getHours() * 60 + inicio.getMinutes();
  if (minutos < h.desdeHora * 60 || minutos > h.hastaHora * 60 - h.duracionMin) {
    return { problema: `las ${formatHour(inicio)} está fuera de tu horario (de ${h.desdeHora}:00 a. m. a ${h.hastaHora - 12}:00 p. m.)` };
  }
  if (inicio - ahora > p.maxDiasAdelante * 24 * 60 * 60 * 1000) {
    return { problema: `está a más de ${p.maxDiasAdelante} días; propón una fecha más cercana` };
  }
  if (!String(reunion.lugar || '').trim()) {
    return { problema: 'falta el lugar (su local o tu oficina); pregúntalo antes de confirmar' };
  }

  const margenMs = p.margenEntreReunionesMin * 60000;
  const choque = ocupadas.find(o => Math.abs(o - inicio) < margenMs);
  if (choque) {
    return {
      problema: `ya tienes otra reunión el ${formatDay(choque)} a las ${formatHour(choque)}; ` +
        `propón un horario con al menos ${p.margenEntreReunionesMin} minutos de diferencia`
    };
  }
  return { inicio };
}

// ---------------- ChatGPT ----------------

// Palabras que indican que el prospecto NO está rechazando
const AFFIRMATIVE_RE = /(^|[^a-záéíóúñ])(s[ií]+|claro|ok+|okey|dale|listo|perfecto|me interesa|cuenta conmigo|me escribes|escr[ií]beme|de acuerdo|genial)([^a-záéíóúñ]|$)/i;

// Rechazos claros: "no me interesa" contiene "me interesa", pero es un no
const NEGATIVE_RE = /(^|[^a-záéíóúñ])no,?\s+((me|nos|le|les)\s+)?(interesa|interesan|escrib|moleste|necesit|gracias|quiero|estamos interesad)/i;

function normalizarRespuesta(r) {
  const reunion = r && typeof r.reunion === 'object' && r.reunion ? r.reunion : {};
  return {
    mensaje: String((r && r.mensaje) || '').trim(),
    reunion: {
      agendada: reunion.agendada === true,
      fecha: reunion.fecha || '',
      hora: reunion.hora || '',
      lugar: reunion.lugar || ''
    },
    rechazado: !!(r && r.rechazado === true),
    derivar: !!(r && r.derivar === true),
    motivo: String((r && r.motivo) || '').trim(),
    automatico: !!(r && r.automatico === true)
  };
}

async function pedirJSON(mensajes) {
  const res = await openai.chat.completions.create({
    model: config.responder.model,
    messages: mensajes,
    temperature: 0.4,
    max_tokens: 400,
    response_format: { type: 'json_object' }
  });
  try {
    return normalizarRespuesta(JSON.parse(res.choices[0].message.content));
  } catch (e) {
    return normalizarRespuesta({ derivar: true, motivo: 'ChatGPT no devolvió una respuesta válida' });
  }
}

/**
 * Genera la respuesta del bot para el último mensaje del prospecto
 * (ya guardado en el historial) y valida la reunión si la hay.
 */
async function generarTurno(lead, entrante, ahora = new Date()) {
  const ocupadas = leads.proximasReuniones(ahora).map(r => r.inicio);
  const system = buildSystemPrompt({ lead, ahora, ocupadas });
  const historial = leads.historial(lead.telefono, 20).map(m => ({
    role: m.rol === 'prospecto' ? 'user' : 'assistant',
    content: m.texto
  }));

  let mensajes = [{ role: 'system', content: system }, ...historial];
  let r = await pedirJSON(mensajes);
  // Respuesta automática del negocio: no se contesta (y nunca cuenta como rechazo)
  if (r.rechazado && automaticos.esRespuestaAutomatica(entrante)) r.automatico = true;
  if (r.automatico) return { ...r, mensaje: '', rechazado: false, derivar: false };

  let validacion = r.reunion.agendada ? validarReunion(r.reunion, ahora, ocupadas) : null;

  // Horario inválido (hoy, ocupado, fuera de horario...): se pide otra respuesta una vez
  if (validacion && validacion.problema) {
    console.log(`⚠️ [Responder] Reunión no válida con +${lead.telefono}: ${validacion.problema}. Se pide otra respuesta.`);
    mensajes = [
      ...mensajes,
      { role: 'assistant', content: JSON.stringify(r) },
      {
        role: 'system',
        content: `AVISO INTERNO: no confirmes esa reunión. Motivo: ${validacion.problema}. ` +
          'Vuelve a responder al cliente sin mencionar este aviso, con "reunion.agendada": false, ' +
          'proponiendo otro horario válido o preguntando lo que falta.'
      }
    ];
    r = await pedirJSON(mensajes);
    validacion = r.reunion.agendada ? validarReunion(r.reunion, ahora, ocupadas) : null;
    if (validacion && validacion.problema) {
      r = normalizarRespuesta({
        mensaje: 'Déjame revisar bien mi agenda y te confirmo el horario en un rato 👍',
        derivar: true,
        motivo: `Quiere reunirse, pero el horario no cuadró: ${validacion.problema}`
      });
      validacion = null;
    }
  }
  if (r.reunion.agendada && validacion) r.reunion.inicio = validacion.inicio;

  // Un cierre con respuesta afirmativa o con otro número es casi seguro un error de ChatGPT: derivar a César
  const otroNumero = /(\d[\s-]?){9,}/.test(entrante);
  if (r.rechazado && (otroNumero || (AFFIRMATIVE_RE.test(entrante) && !NEGATIVE_RE.test(entrante)))) {
    console.log(`⚠️ [Responder] Rechazo dudoso con +${lead.telefono} ("${entrante}"). Se deriva a César.`);
    r = normalizarRespuesta({
      mensaje: 'Perfecto, te escribo personalmente en un rato para coordinar 👍',
      derivar: true,
      motivo: otroNumero
        ? `Dio otro número de contacto: "${entrante}"`
        : 'El bot iba a cerrar, pero el prospecto respondió afirmativamente.'
    });
  }

  if (!r.mensaje) {
    r = normalizarRespuesta({
      mensaje: 'Déjame revisarlo y te escribo en un rato 👍',
      derivar: true,
      motivo: r.motivo || 'ChatGPT devolvió un mensaje vacío'
    });
  }
  return r;
}

// ---------------- Notas de voz y multimedia ----------------

const TIPOS_IGNORADOS = [
  'e2e_notification', 'notification_template', 'notification', 'gp2', 'protocol', 'revoked',
  'ciphertext', 'call_log', 'broadcast_notification', 'sticker', 'reaction'
];

/**
 * Texto con el que el bot entiende un mensaje (multimedia incluida).
 * Devuelve { texto } o { audio: true } para notas de voz.
 */
function textoDelMensaje(msg) {
  const caption = String(msg.body || '').trim();
  const conTexto = caption ? `: "${caption}"` : ' sin texto';
  switch (msg.type) {
    case 'chat':
      return { texto: caption };
    case 'ptt':
    case 'audio':
      return { audio: true };
    case 'image':
      return { texto: `[Envió una foto${conTexto}]` };
    case 'video':
      return { texto: `[Envió un video${conTexto}]` };
    case 'document':
      return { texto: `[Envió un archivo${conTexto}]` };
    case 'location': {
      const desc = msg.location && msg.location.description;
      return { texto: `[Envió una ubicación${desc ? `: ${desc}` : ''}]` };
    }
    case 'vcard':
    case 'multi_vcard':
      return { texto: `[Envió un contacto: ${caption.slice(0, 300)}]` };
    default:
      return { texto: caption };
  }
}

async function transcribir(msg) {
  const media = await msg.downloadMedia();
  if (!media || !media.data) throw new Error('no se pudo descargar el audio');
  const tipo = String(media.mimetype || 'audio/ogg').split(';')[0];
  const extension = tipo.includes('mpeg') ? 'mp3' : tipo.includes('mp4') ? 'm4a' : 'ogg';
  const archivo = await toFile(Buffer.from(media.data, 'base64'), `nota.${extension}`, { type: tipo });
  const res = await openai.audio.transcriptions.create({
    file: archivo,
    model: config.responder.transcriptionModel,
    language: 'es'
  });
  const texto = String(res.text || '').trim();
  if (!texto) throw new Error('la transcripción salió vacía');
  return texto;
}

// ---------------- Conversación ----------------

async function derivar(client, lead, motivo, ultimoMensaje) {
  leads.cambiarEstado(lead.telefono, ESTADOS.DERIVADO, motivo);
  pendingByNumber.delete(lead.telefono);
  console.log(`🙋 [Responder] ${describirLead(lead)} derivado a César: ${motivo}`);
  await notifyCesar(client,
    `🙋 *Prospecto para ti*\n\n🏪 ${describirLead(lead)}\n📝 ${motivo}` +
    (ultimoMensaje ? `\n💬 Último mensaje: "${ultimoMensaje}"` : '') +
    `\n\n_El bot ya no le responde. Para devolverle el chat: /reactivar ${lead.telefono}_`);
}

/**
 * Genera y envía la respuesta para todos los mensajes acumulados de un prospecto.
 */
async function processQueue(client, number) {
  if (processingNumbers.has(number)) return;
  processingNumbers.add(number);

  try {
    while (pendingByNumber.has(number)) {
      // --- PAUSA HUMANA (los mensajes que lleguen mientras tanto se agrupan) ---
      const delay = getRandomInt(config.responder.replyDelay.minMs, config.responder.replyDelay.maxMs);
      console.log(`⏳ [Responder] Esperando ${(delay / 60000).toFixed(1)} min antes de responder a +${number}...`);
      await sleep(delay);

      // César pudo tomar la conversación durante la espera (vacía la cola)
      const entry = pendingByNumber.get(number);
      if (!entry) break;
      pendingByNumber.delete(number);
      const incoming = entry.texts.join('\n');

      const lead = leads.obtener(number);
      if (!lead || lead.cesarEnChat) return;
      if (!leads.ACTIVOS.includes(lead.estado)) {
        await notifyCesar(client, `📩 *${describirLead(lead)} escribió:*\n\n"${incoming}"`);
        return;
      }

      leads.guardarMensaje(number, 'prospecto', incoming);
      if (lead.respuestas >= config.responder.maxRepliesPerContact) {
        await derivar(client, lead, `La conversación ya lleva ${lead.respuestas} respuestas del bot`, incoming);
        return;
      }

      // --- GENERAR RESPUESTA CON CHATGPT ---
      const result = await generarTurno(lead, incoming);

      // Respuesta automática del negocio: silencio, se espera a que escriba una persona
      if (result.automatico) {
        leads.etiquetarUltimoComoAutomatico(number);
        console.log(`🤖 [Responder] ChatGPT detectó una respuesta automática de +${number}. No se contesta.`);
        continue;
      }

      // Si César escribió a mano mientras se generaba la respuesta, no enviar
      if (leads.obtener(number).cesarEnChat) {
        console.log(`✋ [Responder] +${number} ya está en manos de César. Respuesta descartada.`);
        return;
      }
      leads.cambiarEstado(number, ESTADOS.CONVERSANDO);

      // --- ENVIAR RESPUESTA ---
      await sendAsBot(client, entry.chatId, result.mensaje);
      leads.guardarMensaje(number, 'bot', result.mensaje);
      leads.sumarRespuesta(number);
      console.log(`✅ [Responder] Respondido a +${number}: "${result.mensaje}"`);

      // --- CAMBIO DE ESTADO Y AVISOS A CÉSAR ---
      if (result.reunion.agendada) {
        const inicio = result.reunion.inicio;
        const id = leads.agendarReunion(number, inicio, result.reunion.lugar);
        leads.cambiarEstado(number, ESTADOS.AGENDADO, `Reunión #${id}`);
        const yaPausado = leads.estaPausado();
        if (!yaPausado) leads.pausar(`reunión con ${lead.nombre || '+' + number}`);
        pendingByNumber.delete(number);
        const pendientes = leads.proximasReuniones().length;
        console.log(`📅 [Responder] Reunión #${id} agendada con +${number}: ${formatDay(inicio)} ${formatHour(inicio)} (${result.reunion.lugar})`);
        await notifyCesar(client,
          `📅 *¡Reunión agendada!* (#${id})\n\n🏪 ${describirLead(lead)}\n` +
          `🗓️ ${formatDay(inicio)} a las ${formatHour(inicio)}\n📍 ${result.reunion.lugar}\n\n` +
          (yaPausado
            ? '⏸️ La prospección ya estaba en pausa.'
            : '⏸️ Pausé la prospección: no contactaré negocios nuevos hasta que me escribas /seguir. ' +
              'Los que ya están conversando siguen recibiendo respuesta.') +
          `\n🗓️ Reuniones pendientes: ${pendientes} (/reuniones para verlas).` +
          '\n\n_El bot ya no le responde a este negocio: sigue tú._');
      } else if (result.rechazado) {
        leads.cambiarEstado(number, ESTADOS.RECHAZADO, incoming.slice(0, 200));
        pendingByNumber.delete(number);
        console.log(`🚫 [Responder] +${number} rechazó la propuesta.`);
        await notifyCesar(client, `🚫 *No interesado*\n\n🏪 ${describirLead(lead)}\n💬 "${incoming}"`);
      } else if (result.derivar) {
        await derivar(client, lead, result.motivo || 'Pidió algo que el bot no puede resolver', incoming);
      }
    }
  } catch (err) {
    console.error(`❌ [Responder] Error respondiendo a +${number}:`, err.message);
  } finally {
    processingNumbers.delete(number);
  }
}

function enqueue(client, number, chatId, text) {
  const entry = pendingByNumber.get(number) || { chatId, texts: [] };
  entry.chatId = chatId;
  entry.texts.push(text);
  pendingByNumber.set(number, entry);
  processQueue(client, number);
}

/**
 * Manejador principal de mensajes entrantes: comandos de César y prospectos.
 */
async function handleIncomingMessage(client, msg) {
  // --- FILTROS DE SEGURIDAD ---

  // Ignorar mensajes propios, grupos, estados, difusiones y canales
  if (msg.fromMe) return;
  if (/@(g\.us|broadcast|newsletter)$/.test(msg.from)) return;

  // Ignorar notificaciones de sistema, stickers y reacciones
  if (TIPOS_IGNORADOS.includes(msg.type)) return;

  // Extraer número limpio (soporta @c.us y @lid)
  const number = await resolveSenderNumber(client, msg);
  if (!number) {
    console.log(`⚠️ [Responder] Ignorado: no se pudo resolver el teléfono de ${msg.from}`);
    return;
  }

  // El número del quiz no conversa con el bot
  if (number === config.quiz.targetNumber) return;

  // Tu número personal: comandos (/estado, /pausar, /seguir...)
  if (number === config.responder.cesarNumber) {
    await comandos.manejar(msg.body, { avisar: text => notifyCesar(client, text), alReanudar });
    return;
  }

  // Solo se conversa con los negocios de la base de prospección
  const lead = leads.obtener(number);
  if (!lead) {
    console.log(`ℹ️ [Responder] Ignorado: +${number} (${msg.from}) no es un prospecto`);
    return;
  }
  if (lead.cesarEnChat) return; // César conversa a mano con este negocio

  const activo = leads.ACTIVOS.includes(lead.estado);
  const avisarACesar = [ESTADOS.AGENDADO, ESTADOS.DERIVADO, ESTADOS.RECHAZADO].includes(lead.estado);
  if (!activo && !avisarACesar) {
    console.log(`ℹ️ [Responder] Ignorado: +${number} está en estado ${lead.estado}`);
    return;
  }

  let { texto, audio } = textoDelMensaje(msg);
  if (audio) {
    if (!activo || !responderActive) {
      texto = '[Mandó una nota de voz]';
    } else {
      try {
        texto = `[Nota de voz] ${await transcribir(msg)}`;
        console.log(`🎤 [Responder] Audio de +${number} transcrito: "${texto}"`);
      } catch (e) {
        console.log(`⚠️ [Responder] No se pudo transcribir el audio de +${number}: ${e.message}`);
        await derivar(client, lead, 'Mandó una nota de voz que no pude transcribir: escúchala y respóndele tú');
        return;
      }
    }
  }
  if (!texto) return;

  // Conversación terminada (reunión, rechazo o derivación): César recibe lo que escriba
  if (!activo) {
    await notifyCesar(client, `📩 *${describirLead(lead)} escribió:*\n\n"${texto}"`);
    return;
  }
  if (!responderActive) return;

  // Bienvenida automática de WhatsApp Business a nuestro primer mensaje: no se contesta.
  // (Ya iniciada la conversación, lo decide ChatGPT con el contexto.)
  if (lead.respuestas === 0 && automaticos.esRespuestaAutomatica(texto)) {
    leads.guardarMensaje(number, 'prospecto', automaticos.ETIQUETA + texto);
    console.log(`🤖 [Responder] Respuesta automática de +${number}; se espera a que escriba una persona: "${texto.slice(0, 100)}"`);
    return;
  }

  console.log(`\n💬 [Responder] (${formatTime(new Date())}) Mensaje de +${number}: "${texto}"`);
  enqueue(client, number, msg.from, texto);
}

/**
 * Mensajes salientes (message_create con fromMe). Si César escribe a mano
 * en el chat de un prospecto, el bot deja de responder a ese contacto.
 */
async function handleOutgoingMessage(client, msg) {
  if (!msg.fromMe) return;
  if (consumeBotMessage(msg.body)) return; // lo envió el bot
  if (!msg.to || /@(g\.us|broadcast|newsletter)$/.test(msg.to)) return;

  const number = await resolveNumber(client, msg.to);
  if (!number) return;
  const lead = leads.obtener(number);
  if (!lead || lead.cesarEnChat || lead.estado === ESTADOS.DESCARTADO) return;

  pendingByNumber.delete(number);
  leads.marcarCesarEnChat(number);
  leads.guardarMensaje(number, 'cesar', msg.body || '[multimedia]');
  // Si aún no se le había escrito, que la ronda diaria no le mande el primer mensaje
  if (lead.estado === ESTADOS.PENDIENTE) leads.cambiarEstado(number, ESTADOS.DERIVADO, 'César le escribió a mano');
  console.log(`✋ [Responder] César escribió a mano a +${number}. El bot deja de responder a este contacto.`);
}

module.exports = {
  initResponder,
  handleIncomingMessage,
  handleOutgoingMessage,
  markBotMessage,
  clasificarSegmento,
  // Para pruebas
  _test: { generarTurno, validarReunion, textoDelMensaje, normalizarRespuesta, transcribir }
};
