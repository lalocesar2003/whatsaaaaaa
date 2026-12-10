// Zona horaria de Perú: el servidor corre en UTC y los horarios de config.js son hora local de Piura
process.env.TZ = 'America/Lima';

const path = require('path');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const config = require('./config');
const {
  getLocalDateString,
  sleep,
  getRandomInt,
  getNextScheduledTime,
  formatTime
} = require('./utils');
const {
  getNextQuestion,
  sentQuizToday,
  getQuizSentTodayCount,
  saveQuizHistory,
  loadQuizHistory,
  getNextQuizTime,
  formatQuestionMessage,
  formatAnswerMessage
} = require('./quiz');
const { initResponder, handleIncomingMessage, handleOutgoingMessage, markBotMessage, clasificarSegmento } = require('./responder');
const leads = require('./leads');
const { generarPrimerMensaje } = require('./primer-mensaje');

// Base de prospección: los números del sistema anterior quedan descartados y se cargan los nuevos de leads.txt
leads.abrir();
leads.migrarAnteriores();
leads.migrarAutomaticos();
leads.sincronizarArchivo();

// Estado global de la aplicación
let clientReady = false;
let isSending = false;
let nextScheduledRun = null;

// Estado global del quiz
let nextQuizRun = null;
let isSendingQuiz = false;


// Configuración de Puppeteer (adaptada para Windows y Ubuntu Server)
const puppeteerOptions = {
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-accelerated-2d-canvas',
    '--no-first-run',
    '--no-zygote',
    '--disable-gpu'
  ]
};

if (process.env.PUPPETEER_EXECUTABLE_PATH) {
  puppeteerOptions.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
}

// Inicialización del cliente con sesión persistente
const client = new Client({
  authStrategy: new LocalAuth({
    clientId: config.authClientId,
    dataPath: config.authDataPath
  }),
  puppeteer: puppeteerOptions
});

// Buscador de promos de restaurantes: responde a "promos ..." de César (ver /home/cesar/promos)
const promos = require('./promos').registrar(client, {
  numeros: config.responder.cesarNumber,
  carpeta: '/home/cesar/promos',
});

console.log('================================================================');
console.log(' 🚀 BOT DE PROSPECCIÓN WHATSAPP 24/7 (SESIÓN PERMANENTE)');
console.log('================================================================\n');

client.on('qr', (qr) => {
  console.log('\n📲 ESCANEA ESTE CÓDIGO QR CON WHATSAPP:');
  console.log('(Abre WhatsApp > Ajustes/Tres puntos > Dispositivos vinculados > Vincular un dispositivo)\n');
  qrcode.generate(qr, { small: true });
});

client.on('authenticated', () => {
  console.log('🔐 [WhatsApp] Sesión autenticada y credenciales sincronizadas con éxito.');
});

client.on('auth_failure', (err) => {
  console.error('❌ [WhatsApp] Error de autenticación:', err);
});

client.on('disconnected', async (reason) => {
  console.warn(`⚠️ [WhatsApp] Cliente desconectado por: ${reason}`);
  clientReady = false;
  console.log('🔄 Reintentando reconectar en 30 segundos...');
  await sleep(30000);
  try {
    await client.initialize();
  } catch (e) {
    console.error('Error al reconectar:', e.message);
  }
});

client.on('ready', async () => {
  clientReady = true;
  console.log('\n✅ [WhatsApp] Conexión establecida y lista para operar 24/7.');

  const sentToday = leads.enviadosHoy();
  console.log(`📊 Mensajes enviados hoy (${getLocalDateString()}): ${sentToday}/${config.dailyLimit}`);
  if (leads.estaPausado()) console.log(`⏸️ Prospección en pausa (${leads.motivoPausa()}). César la retoma con /seguir.`);

  if (sentToday >= config.dailyLimit) {
    console.log(`📌 Cuota diaria de hoy completada (${config.dailyLimit}/${config.dailyLimit}).`);
    scheduleNextRun(true);
  } else {
    scheduleNextRun(false);
  }

  // Inicializar el quiz
  scheduleNextQuiz();

  // Inicializar el auto-responder con ChatGPT. Con /seguir se programa una ronda nueva.
  initResponder({
    alReanudar: () => {
      if (!isSending) scheduleNextRun(false);
    }
  });
});

// Listener de mensajes entrantes: auto-responder a prospectos
// Mensajes propios (del bot o escritos a mano por César desde el celular)
client.on('message_create', async (msg) => {
  if (!clientReady || !msg.fromMe) return;
  handleOutgoingMessage(client, msg).catch((err) => {
    console.error('❌ [Responder] Error procesando mensaje propio:', err.message);
  });
});

client.on('message', async (msg) => {
  if (!clientReady) return;
  if (await promos.esPromos(msg)) return; // lo atiende promos.js, no el auto-responder
  handleIncomingMessage(client, msg);
});

/**
 * Programa la siguiente ronda de envíos con horario y minutos aleatorios.
 */
function scheduleNextRun(forceTomorrow = false) {
  if (forceTomorrow) {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const startMinutes = config.timeWindow.startHour * 60 + config.timeWindow.startMinute;
    const endMinutes = config.timeWindow.endHour * 60 + config.timeWindow.endMinute;
    const chosenMinute = getRandomInt(startMinutes, endMinutes);
    tomorrow.setHours(Math.floor(chosenMinute / 60), chosenMinute % 60, getRandomInt(0, 59), 0);
    nextScheduledRun = tomorrow;
  } else {
    nextScheduledRun = getNextScheduledTime(config.timeWindow);
  }

  console.log(`\n⏰ [Planificador] Próxima ronda programada para:`);
  console.log(`   👉 Fecha: ${nextScheduledRun.toLocaleDateString()} a las ${formatTime(nextScheduledRun)}`);
  console.log(`   💤 El bot permanecerá en reposo conectado a WhatsApp hasta esa hora...\n`);
}

/**
 * Programa el próximo envío del quiz médico.
 */
function scheduleNextQuiz() {
  if (!config.quiz.enabled) {
    nextQuizRun = null;
    console.log('\n⏸️ [Quiz] Pausado (config.quiz.enabled = false). No se enviarán preguntas.');
    return;
  }

  if (sentQuizToday()) {
    // Ya se envió hoy: programar para mañana
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const startWindow = require('./quiz').getQuizStartWindow();
    const startMinutes = startWindow.startHour * 60 + startWindow.startMinute;
    const endMinutes = startWindow.endHour * 60 + startWindow.endMinute;
    const chosenMinute = getRandomInt(startMinutes, endMinutes);
    tomorrow.setHours(Math.floor(chosenMinute / 60), chosenMinute % 60, getRandomInt(0, 59), 0);
    nextQuizRun = tomorrow;
  } else {
    nextQuizRun = getNextQuizTime();
  }

  const questions = require('./quiz').loadQuestions();
  const history = require('./quiz').loadQuizHistory();
  const pending = questions.length - history.sent.length;
  const questionsPerDay = config.quiz.questionsPerDay || 1;

  console.log(`\n📚 [Quiz] Próxima sesión de estudio programada para:`);
  console.log(`   👉 Fecha: ${nextQuizRun.toLocaleDateString()} a las ${formatTime(nextQuizRun)}`);
  console.log(`   📋 Preguntas por sesión: ${questionsPerDay} | Pendientes en banco: ${pending >= 0 ? pending : questions.length}\n`);
}


/**
 * Ejecuta el lote diario de prospección con variaciones y desfases humanos.
 */
async function executeDailyBatch() {
  if (isSending) return;
  isSending = true;

  try {
    console.log('\n================================================================');
    console.log(`🔔 [${formatTime(new Date())}] INICIANDO RONDA DIARIA DE PROSPECCIÓN`);
    console.log('================================================================');

    // Negocios nuevos agregados a leads.txt desde el último arranque
    leads.sincronizarArchivo();

    if (leads.estaPausado()) {
      console.log(`⏸️ Prospección en pausa (${leads.motivoPausa()}). No se contacta a nadie nuevo hasta /seguir.`);
      scheduleNextRun(true);
      isSending = false;
      return;
    }

    const sentToday = leads.enviadosHoy();
    if (sentToday >= config.dailyLimit) {
      console.log(`⚠️ Ya se alcanzó el límite de hoy (${sentToday}/${config.dailyLimit}).`);
      scheduleNextRun(true);
      isSending = false;
      return;
    }

    const batch = leads.pendientes(config.dailyLimit - sentToday);
    if (batch.length === 0) {
      console.warn('⚠️ No hay negocios pendientes en leads.txt.');
      console.log('👉 Agrega negocios a leads.txt ("Nombre | teléfono | rubro"). El bot volverá a comprobar mañana.');
      scheduleNextRun(true);
      isSending = false;
      return;
    }

    console.log(`🎯 Contactando ${batch.length} prospectos en esta ronda:\n`);

    for (let i = 0; i < batch.length; i++) {
      const lead = batch[i];
      const number = lead.telefono;
      const chatId = `${number}@c.us`;

      // Una reunión agendada (o /pausar) a mitad de la ronda detiene los envíos
      if (leads.estaPausado()) {
        console.log(`⏸️ Prospección pausada a mitad de la ronda (${leads.motivoPausa()}). Se detienen los envíos.`);
        break;
      }
      // César pudo escribirle a mano mientras tanto
      if (leads.obtener(number).estado !== leads.ESTADOS.PENDIENTE) continue;

      console.log(`----------------------------------------------------------------`);
      console.log(`[${i + 1}/${batch.length}] (${formatTime(new Date())}) Contactando a ${lead.nombre || 'negocio sin nombre'} (+${number})...`);

      try {
        // 1. Verificar si tiene WhatsApp
        const isRegistered = await client.isRegisteredUser(chatId);
        if (!isRegistered) {
          console.log(`⚠️ El número +${number} no tiene cuenta activa en WhatsApp. Omitiendo...`);
          leads.cambiarEstado(number, leads.ESTADOS.SIN_WHATSAPP, 'No existe en WhatsApp');
          continue;
        }

        // 2. Tipo de negocio (LOCAL o CORPORATIVO) y mensaje según ese tipo
        if (!lead.segmento) {
          lead.segmento = await clasificarSegmento(lead);
          leads.fijarSegmento(number, lead.segmento);
        }
        const messageToSend = generarPrimerMensaje(lead);
        console.log(`📨 Mensaje generado (${lead.segmento}):\n"${messageToSend}"\n`);

        // 3. Enviar mensaje
        markBotMessage(messageToSend);
        await client.sendMessage(chatId, messageToSend);
        leads.marcarEnviado(number, messageToSend);
        console.log(`✨ ¡Mensaje enviado exitosamente a +${number}!`);

      } catch (err) {
        console.error(`❌ Error al enviar a +${number}:`, err.message);
        leads.cambiarEstado(number, leads.ESTADOS.ERROR, err.message);
      }

      // 4. Pausa humana aleatoria entre prospectos (si quedan más en este lote)
      if (i < batch.length - 1) {
        const delayMs = getRandomInt(config.delayBetweenMessages.minMs, config.delayBetweenMessages.maxMs);
        const delayMin = (delayMs / 60000).toFixed(1);
        console.log(`\n⏳ Pausa humana anti-bot: esperando ${delayMin} minutos antes del siguiente prospecto...`);
        await sleep(delayMs);
      }
    }

    console.log('\n================================================================');
    console.log('🎉 Ronda diaria completada con éxito.');
    console.log(`📊 Total enviados hoy: ${leads.enviadosHoy()}/${config.dailyLimit}`);
    console.log(`📋 Negocios pendientes por contactar: ${leads.contarPorEstado().PENDIENTE}`);
    console.log('================================================================\n');

    // Programar la siguiente ejecución para mañana a una hora aleatoria
    scheduleNextRun(true);

  } catch (error) {
    console.error('❌ Error imprevisto durante la ronda diaria:', error);
    scheduleNextRun(true);
  } finally {
    isSending = false;
  }
}

/**
 * Ejecuta la sesión de estudio diaria del quiz médico.
 * Envía un lote de preguntas (config.quiz.questionsPerDay), cada una con su
 * pregunta → espera 7 min → respuesta → pausa 2 min → siguiente pregunta.
 */
async function executeQuiz() {
  if (isSendingQuiz) return;
  isSendingQuiz = true;

  try {
    const questionsPerDay = config.quiz.questionsPerDay || 1;
    const todaySent = getQuizSentTodayCount();
    const remaining = questionsPerDay - todaySent;

    if (remaining <= 0) {
      console.log(`📚 [Quiz] Cuota diaria completada (${todaySent}/${questionsPerDay}).`);
      scheduleNextQuiz();
      isSendingQuiz = false;
      return;
    }

    const chatId = `${config.quiz.targetNumber}@c.us`;

    // Verificar que el número existe en WhatsApp
    const isRegistered = await client.isRegisteredUser(chatId);
    if (!isRegistered) {
      console.error(`❌ [Quiz] El número ${config.quiz.targetNumber} no está registrado en WhatsApp.`);
      scheduleNextQuiz();
      isSendingQuiz = false;
      return;
    }

    console.log(`\n📚 [Quiz] (${formatTime(new Date())}) Iniciando sesión de estudio: ${remaining} preguntas por enviar\n`);

    for (let i = 0; i < remaining; i++) {
      const question = getNextQuestion();
      if (!question) {
        console.log('⚠️ [Quiz] No hay más preguntas disponibles.');
        break;
      }

      console.log(`📚 [Quiz] [${todaySent + i + 1}/${questionsPerDay}] Enviando: "${question.tema}"`);

      // 1. Enviar la pregunta
      markBotMessage(formatQuestionMessage(question));
      await client.sendMessage(chatId, formatQuestionMessage(question));
      console.log(`✅ [Quiz] Pregunta enviada. Esperando ${config.quiz.answerDelayMs / 60000} minutos para enviar respuesta...`);

      // 2. Esperar el tiempo configurado (7 minutos)
      await sleep(config.quiz.answerDelayMs);

      // 3. Enviar la respuesta
      markBotMessage(formatAnswerMessage(question));
      await client.sendMessage(chatId, formatAnswerMessage(question));
      console.log(`✅ [Quiz] Respuesta enviada para: "${question.tema}"`);

      // 4. Guardar en historial
      const history = loadQuizHistory();
      history.sent.push({
        id: question.id,
        tema: question.tema,
        date: new Date().toISOString(),
        respuesta: question.respuesta
      });
      saveQuizHistory(history);

      // 5. Pausa entre preguntas (no después de la última)
      if (i < remaining - 1) {
        const delayMs = config.quiz.delayBetweenQuestionsMs || 120000;
        console.log(`⏳ [Quiz] Pausa de ${delayMs / 60000} minutos antes de la siguiente pregunta...`);
        await sleep(delayMs);
      }
    }

    console.log(`\n🎉 [Quiz] Sesión de estudio completada.`);

    // 6. Programar la siguiente sesión
    scheduleNextQuiz();

  } catch (err) {
    console.error('❌ [Quiz] Error durante el envío:', err.message);
    scheduleNextQuiz();
  } finally {
    isSendingQuiz = false;
  }
}

// Heartbeat cada 30 segundos: verifica si llegó la hora del prospecting o del quiz
setInterval(() => {
  if (!clientReady) return;

  const now = new Date();

  // Verificar si es hora de prospectar
  if (!isSending && nextScheduledRun && now >= nextScheduledRun) {
    executeDailyBatch();
  }

  // Verificar si es hora de enviar pregunta del quiz
  if (!isSendingQuiz && nextQuizRun && now >= nextQuizRun) {
    executeQuiz();
  }
}, 30000);

// Iniciar el cliente de WhatsApp
client.initialize().catch((err) => {
  console.error('❌ Error crítico al inicializar cliente:', err);
});

