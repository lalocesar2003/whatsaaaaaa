// Plantilla de datos privados. Copia este archivo como config.local.js
// (ignorado por git) y completa los números con código de país, sin "+".
module.exports = {
  // Destinatario de las preguntas del quiz médico
  quizTargetNumber: '51XXXXXXXXX',

  // Número personal que recibe los avisos de citas agendadas
  cesarNumber: '51XXXXXXXXX',

  // Datos personales que el bot comparte si el prospecto los pide (opcional)
  datosPersonales: {
    nombreCompleto: 'Nombre Apellido Apellido',
    dni: 'XXXXXXXX'
  },

  // Oficina para reuniones presenciales (el bot la ofrece si el cliente no quiere en su local)
  oficina: 'Urbanización Ejemplo'
};
