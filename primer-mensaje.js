// ================================================================
// PRIMER MENSAJE — Un texto distinto según el tipo de negocio.
// Cada parte se elige al azar para que ningún mensaje salga idéntico.
// ================================================================

const PLANTILLAS = {
  // Estilistas, spas, tiendas y negocios locales: verse profesionales y recibir clientes
  LOCAL: {
    saludosConNombre: [
      'Hola, {nombre}, ¿cómo vas?',
      'Hola {nombre}, ¿qué tal?',
      'Buenas, {nombre}, ¿cómo están?',
      'Hola, {nombre}. ¿Cómo va todo?'
    ],
    saludos: [
      'Hola, ¿cómo vas?',
      'Hola, ¿qué tal?',
      'Buenas, ¿cómo están?',
      'Hola, ¿cómo va todo?'
    ],
    aperturas: [
      'Te escribo rápido porque estoy armando espacios para proyectos nuevos este mes.',
      'Te cuento rápido: este mes estoy tomando un par de proyectos nuevos.',
      'Soy César y estoy promocionando mis servicios de páginas web.',
      'Te escribo breve porque este mes tengo espacio para proyectos nuevos.'
    ],
    cuerpos: [
      'Estoy ayudando a negocios locales y marcas a tener su página web o catálogo digital bien armado, para que sus clientes vean sus servicios o productos y les escriban directo al WhatsApp o compren sin tanto enredo.',
      'Ayudo a negocios locales a tener su página web o catálogo digital bien presentado, con un botón directo a su WhatsApp para que los clientes les escriban o compren sin vueltas.',
      'Trabajo con negocios y marcas de la zona armando su página web o catálogo digital, para que sus clientes vean lo que ofrecen y les escriban directo al WhatsApp.'
    ],
    cierres: [
      'Si justo andabas pensando en renovar tu imagen online o impulsar las ventas, avísame y te muestro un par de ejemplos sin compromiso. ¡Un saludo!',
      'Si te interesa darle una mejor imagen a tu negocio en internet, avísame y te muestro un par de ejemplos sin compromiso. ¡Saludos!',
      'Si en algún momento pensaste en tener tu web o renovar la que tienes, me avisas y te enseño unos ejemplos sin compromiso. ¡Un saludo!'
    ]
  },

  // Abogados, ingenieros, consultoras y empresas: seriedad y menos papeleo
  CORPORATIVO: {
    saludosConNombre: [
      'Hola, {nombre}, ¿qué tal todo?',
      'Buenas, {nombre}, ¿cómo están?',
      'Hola {nombre}, ¿cómo va todo?'
    ],
    saludos: [
      'Hola, ¿qué tal todo?',
      'Buenas, ¿cómo están?',
      'Hola, ¿cómo va todo?'
    ],
    aperturas: [
      'Te cuento rápido que este mes tengo disponibilidad para tomar un par de proyectos independientes.',
      'Te escribo breve: este mes tengo espacio para un par de proyectos independientes.',
      'Soy César, desarrollador de software, y este mes estoy tomando un par de proyectos nuevos.'
    ],
    cuerpos: [
      'Estoy trabajando en dos frentes para estudios y empresas: páginas web corporativas a medida (para dar más peso a la marca) y sistemas para automatizar papeleo interno (reportes, control de pagos, documentos repetitivos que quitan horas cada semana).',
      'Ayudo a estudios y empresas en dos cosas: páginas web corporativas a medida, que le dan más peso a la marca, y automatizaciones para el papeleo interno (reportes, control de pagos, documentos repetitivos que quitan horas cada semana).',
      'Trabajo con estudios y empresas en páginas web corporativas a medida, para dar más peso a la marca, y en sistemas que automatizan el papeleo interno: reportes, control de pagos y documentos repetitivos.'
    ],
    cierres: [
      'Si en tu oficina o en algún proyecto tuyo les vendría bien ordenar algo de esto, me avisas y lo conversamos en 10 minutos. ¡Éxitos!',
      'Si les vendría bien ordenar algo de esto en la oficina, avísame y lo conversamos en 10 minutos. ¡Éxitos!',
      'Si algo de esto le sirve a tu equipo, me avisas y lo vemos en una conversación de 10 minutos. ¡Saludos!'
    ]
  }
};

// Proporción de mensajes que saludan con el nombre del negocio
const PROBABILIDAD_NOMBRE = 0.65;

const elegir = lista => lista[Math.floor(Math.random() * lista.length)];

/**
 * Nombre apto para el saludo: sin espacios de más, con mayúsculas normales
 * ("ABIGAIL SPA" → "Abigail Spa"), sin la descripción que suele traer Google Maps
 * ("C y G Mueblería - Melamina / Piura" → "C y G Mueblería") y vacío si es demasiado largo.
 */
function nombreParaSaludo(nombre) {
  let n = String(nombre || '').split(/\s[-–—/|]\s|\s*\(/)[0].replace(/\s+/g, ' ').trim();
  if (!n || n.length > 40) return '';
  if (n === n.toUpperCase() && /[A-ZÁÉÍÓÚÑ]/.test(n)) {
    n = n.toLowerCase().replace(/(^|\s)(\S)/g, (m, espacio, letra) => espacio + letra.toUpperCase());
  }
  return n;
}

function generarPrimerMensaje(lead) {
  const p = PLANTILLAS[lead.segmento] || PLANTILLAS.LOCAL;
  const nombre = nombreParaSaludo(lead.nombre);
  const saludo = nombre && Math.random() < PROBABILIDAD_NOMBRE
    ? elegir(p.saludosConNombre).replace('{nombre}', nombre)
    : elegir(p.saludos);
  return `${saludo} ${elegir(p.aperturas)}\n\n${elegir(p.cuerpos)}\n\n${elegir(p.cierres)}`;
}

module.exports = { generarPrimerMensaje, nombreParaSaludo, PLANTILLAS };
