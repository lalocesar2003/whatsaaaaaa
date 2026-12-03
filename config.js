const path = require('path');

// Datos privados (teléfonos) en config.local.js, ignorado por git.
// Copia config.local.example.js como config.local.js y complétalo.
let local = {};
try {
  local = require('./config.local');
} catch (e) {
  console.warn('⚠️ [Config] No existe config.local.js: el quiz y los avisos a César no tendrán destinatario.');
}

module.exports = {
  // Límite diario de mensajes
  dailyLimit: 5,

  // Código de país por defecto (51 = Perú)
  defaultCountryCode: '51',

  // Ventana horaria para el inicio aleatorio del envío diario (Formato 24h)
  // Cada día elegirá una hora y minuto al azar dentro de este rango.
  timeWindow: {
    startHour: 8,     // Desde las 08:00 AM
    startMinute: 0,
    endHour: 19,      // Hasta las 07:00 PM (19:00h)
    endMinute: 0
  },

  // Pausa aleatoria entre mensaje y mensaje (en milisegundos)
  // 120000 ms = 2 minutos, 420000 ms = 7 minutos
  // Esto simula que una persona real busca, lee y envía con calma
  delayBetweenMessages: {
    minMs: 120000, // 2 minutos
    maxMs: 420000  // 7 minutos
  },

  // Identificador único de sesión para persistencia permanente de WhatsApp
  authClientId: 'prospeccion-bot',

  // Sistema de prospección anterior (solo se lee para no volver a escribir a esos números)
  numbersFile: path.join(__dirname, 'numeros.txt'),
  historyFile: path.join(__dirname, 'historial.json'),
  authDataPath: path.join(__dirname, '.wwebjs_auth'),

  // ================================================================
  // MÓDULO QUIZ MÉDICO — Preguntas diarias para estudio
  // ================================================================
  quiz: {
    // Encendido/apagado del quiz. false = pausado (no se envían preguntas)
    enabled: true,

    // Número destinatario de las preguntas (definido en config.local.js)
    targetNumber: process.env.QUIZ_TARGET_NUMBER || local.quizTargetNumber || '',

    // Cantidad de preguntas por día (sesión de estudio)
    questionsPerDay: 5,

    // Ventana horaria aleatoria para el envío de la pregunta diaria
    timeWindow: {
      startHour: 9,    // Desde las 09:00 AM
      startMinute: 0,
      endHour: 23,     // Hasta las 11:00 PM (23:00h)
      endMinute: 0
    },

    // Tiempo de espera entre la pregunta y la respuesta (en ms)
    // 420000 ms = 7 minutos exactos
    answerDelayMs: 420000,

    // Pausa entre una respuesta y la siguiente pregunta (en ms)
    // 3600000 ms = 1 hora
    delayBetweenQuestionsMs: 3600000,

    // Rutas de archivos del quiz
    questionsFile: path.join(__dirname, 'preguntas.json'),
    historyFile: path.join(__dirname, 'quiz-historial.json')
  },

  // ================================================================
  // MÓDULO PROSPECCIÓN — Leads, primer mensaje y agenda de reuniones
  // ================================================================
  prospeccion: {
    // Lista de negocios por contactar: "Nombre | teléfono | rubro" (una línea por negocio)
    leadsFile: path.join(__dirname, 'leads.txt'),

    // Base de datos con cada negocio, su estado, la conversación y las reuniones
    dbFile: process.env.LEADS_DB || path.join(__dirname, 'prospeccion.db'),

    // Reuniones pendientes a la vez: con esta cantidad agendada el bot no agenda más.
    // Una reunión deja de contar cuando ya pasó o se cancela con /cancelar.
    maxReunionesPendientes: 2,

    // Horario para reuniones presenciales (hora de Perú). La reunión debe empezar
    // entre las 8:00 a. m. y las 9:45 p. m. para terminar antes de las 10:00 p. m.
    horarioReuniones: { desdeHora: 8, hastaHora: 22, duracionMin: 15 },

    // Separación mínima entre dos reuniones (traslado incluido)
    margenEntreReunionesMin: 90,

    // Hasta cuántos días adelante se puede agendar
    maxDiasAdelante: 30,

    // Precios de la página web base (S/)
    precio: 100,
    precioDescuento: 80,

    // Tu oficina para reuniones (en config.local.js)
    oficina: local.oficina || '',

    // Datos que el bot comparte solo si se los piden (en config.local.js)
    datosPersonales: local.datosPersonales || null
  },

  // ================================================================
  // MÓDULO AUTO-RESPONDER — Respuestas inteligentes con ChatGPT
  // ================================================================
  responder: {
    // API Key de OpenAI (se lee de variable de entorno por seguridad)
    apiKey: process.env.OPENAI_API_KEY || '',

    // Modelo de ChatGPT a usar (gpt-4o-mini es rápido y barato)
    model: 'gpt-4o-mini',

    // Modelo para transcribir notas de voz
    transcriptionModel: 'gpt-4o-mini-transcribe',

    // Número personal de César: recibe avisos y puede enviar comandos (/estado, /pausar, /seguir...)
    cesarNumber: process.env.CESAR_NUMBER || local.cesarNumber || '',

    // Máximo de respuestas automáticas por prospecto; al llegar, el chat pasa a César
    maxRepliesPerContact: 10,

    // Pausa antes de responder (simula que estás leyendo y escribiendo)
    replyDelay: {
      minMs: 60000,   // 1 minuto mínimo
      maxMs: 180000   // 3 minutos máximo
    },

    // Conversaciones del sistema anterior (solo se leen para no volver a escribirles)
    conversationsDir: path.join(__dirname, 'conversaciones')
  }
};
