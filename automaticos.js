// ================================================================
// RESPUESTAS AUTOMÁTICAS — Bienvenidas y mensajes de ausencia de
// WhatsApp Business ("Gracias por comunicarte con…"). No las escribe
// una persona: el bot no les contesta y espera a que alguien escriba.
// ================================================================

// Así se guardan en el historial, para que ChatGPT sepa que no las escribió el cliente
const ETIQUETA = '[Respuesta automática del negocio] ';

// Frases propias de una respuesta automática (sin tildes y en minúsculas)
const PATRONES = [
  /gracias por (comunicart|comunicars|contactarnos|contactart|escribirnos|tu preferencia|su preferencia|preferirnos)/,
  /bienvenid[oa]s?\b/,
  /\b(te|nos) da(mos)? la bienvenida\b/,
  /\bhaznos saber\b|\bhaganos saber\b/,
  /\b(te|le|los|las) (responderemos|atenderemos|contactaremos|escribiremos)\b/,
  /\bnos (comunicaremos|pondremos en contacto|contactaremos)\b/,
  /\bfuera (de|del) (nuestro )?horario\b/,
  /\bno (podemos|estamos) (atenderte|atenderle|atenderlos|disponibles)\b/,
  /\b(te|le|les) (escribimos|respondemos|contestamos|atendemos) (apenas|en cuanto|lo antes|lo mas pronto|pronto|en breve)/,
  /\b(mensaje|respuesta) automatic/
];

function sinTildes(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** true si el texto tiene la forma de una respuesta automática de WhatsApp Business. */
function esRespuestaAutomatica(texto) {
  const t = sinTildes(texto);
  return PATRONES.some(p => p.test(t));
}

module.exports = { ETIQUETA, esRespuestaAutomatica };
