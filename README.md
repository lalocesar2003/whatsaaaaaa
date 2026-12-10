# 🤖 WhatsApp Bot 24/7 — César

Bot en **Node.js** con **whatsapp-web.js** que corre 24/7 en un servidor Ubuntu (laptop i5) con una única sesión de WhatsApp vinculada. Un solo proceso (`index.js`) ejecuta cuatro módulos:

| Módulo | Qué hace | Archivos |
|---|---|---|
| **Prospección** | Escribe a 5 negocios nuevos por día con un mensaje según su tipo (local o corporativo) | `index.js`, `leads.js`, `primer-mensaje.js`, `leads.txt` |
| **Auto-responder** | Conversa con ChatGPT con los negocios que responden y agenda reuniones presenciales | `responder.js`, `prompt.js`, `comandos.js` |
| **Quiz médico** | Sesión diaria de 5 preguntas clínicas con respuesta a los 7 min | `quiz.js`, `preguntas.json`, `quiz-historial.json` |
| **Promos** | Busca promociones de restaurantes cuando César escribe "promos" y manda un resumen cada sábado | `promos.js` (scraper en `/home/cesar/promos`) |

Toda la configuración está en `config.js`. Los datos privados (teléfonos, DNI, oficina) van en `config.local.js`, que **no se sube a GitHub**:

```bash
cp config.local.example.js config.local.js   # y completa los datos
```

También se pueden pasar como variables de entorno: `QUIZ_TARGET_NUMBER` y `CESAR_NUMBER`.

Requiere **Node 22.13 o superior** (usa la base de datos SQLite incluida en Node, `node:sqlite`). Al arrancar, Node muestra un aviso `ExperimentalWarning` de SQLite: es normal.

---

## 🕐 Zona horaria

El servidor corre en **UTC**, pero `index.js` fija `process.env.TZ = 'America/Lima'` al inicio. **Todos los horarios de `config.js` son hora de Perú**, y los logs muestran hora de Perú.

---

## 📣 Módulo 1: Prospección

### Cargar negocios (`leads.txt`)

Un negocio por línea:

```
Abigail Spa | 987654321 | spa
Estudio Jurídico Pérez | 912345678 | abogados
```

- El orden de los campos es flexible: el teléfono se reconoce por los dígitos. A los celulares de 9 dígitos se les agrega el `51`.
- Al final se puede forzar el tipo con `LOCAL` o `CORPORATIVO`. Si no, se deduce del rubro o del nombre (spa, tienda, restaurante… → LOCAL; abogados, ingeniería, consultora, empresa… → CORPORATIVO). Si no hay pistas, se lo pregunta a ChatGPT.
- El bot relee `leads.txt` en cada ronda: no hace falta reiniciarlo, basta con `git pull` en el servidor.

### Base de datos (`prospeccion.db`)

Cada negocio queda guardado con su estado, la conversación completa y sus reuniones. **El bot nunca le escribe dos veces al mismo número**, aunque se repita en `leads.txt`.

| Estado | Significado |
|---|---|
| `PENDIENTE` | Cargado, falta el primer mensaje |
| `ENVIADO` | Se envió el primer mensaje, esperando respuesta |
| `CONVERSANDO` | Respondió y el bot conversa con él |
| `AGENDADO` | Reunión confirmada. El bot ya no le responde: sigue César |
| `RECHAZADO` | Dijo que no. El bot ya no le responde |
| `DERIVADO` | Pasó a César (pidió algo fuera de las reglas, dio otro número, audio que no se pudo transcribir…) |
| `SIN_WHATSAPP` | El número no tiene WhatsApp |
| `ERROR` | Falló el envío del primer mensaje |
| `DESCARTADO` | Contactado con el sistema anterior (proyecto universitario). No se le escribe ni se le responde |

La primera vez que arranca, el bot marca como `DESCARTADO` todos los números de `historial.json`, `numeros.txt` y `conversaciones/` (sistema anterior).

### Ronda diaria

- **Cuota:** 5 mensajes por día (`dailyLimit`).
- **Ventana:** de 08:00 a 19:00 (`timeWindow`). Cada día se sortea una hora distinta.
- **Pausa entre prospectos:** de 2 a 7 min aleatorios (`delayBetweenMessages`).
- **Mensaje:** distinto para negocios locales (verse profesionales, clientes que escriben al WhatsApp) y corporativos (web corporativa y automatización del papeleo). Cada parte se elige al azar y a veces saluda con el nombre del negocio ("Hola, Abigail Spa, ¿cómo vas?"). Ver `primer-mensaje.js`.
- **Pausa:** si la prospección está en pausa, la ronda no contacta a nadie nuevo. Se revisa antes de cada envío, así que una reunión agendada a mitad de la ronda la detiene.

---

## 💬 Módulo 2: Auto-responder (ChatGPT)

- **Modelo:** `gpt-4o-mini`. La clave se lee de la variable de entorno `OPENAI_API_KEY`, configurada en el proceso de PM2.
- **A quién responde:** solo a negocios de la base en estado `ENVIADO` o `CONVERSANDO`. Ignora grupos, estados, el número del quiz y los números que no son prospectos.
- **Instrucciones (`prompt.js`):** César es desarrollador de páginas web y automatizaciones; el objetivo es agendar una reunión presencial de 10 a 15 minutos.
  - Página web base: **S/ 100**, entrega en 3 días, pago al entregar, sin adelanto. **S/ 80** solo si el cliente dice que está caro o pide descuento.
  - Dominio propio, pasarela de pagos, carrito, login o inventario se cotizan en la reunión. Las automatizaciones no tienen precio fijo.
  - ChatGPT recibe la fecha y hora actual, un calendario de 14 días y los horarios ya ocupados.
- **Reglas de agenda** (validadas en código, no solo en el prompt):
  - Nunca para el mismo día. Lunes a domingo, de 8:00 a. m. a 10:00 p. m. (la reunión empieza a más tardar a las 9:45 p. m.).
  - Necesita día, hora y lugar (su local u oficina, o la oficina de César, `oficina` en `config.local.js`).
  - Al menos **90 minutos** entre reuniones (`margenEntreReunionesMin`) y como máximo 30 días adelante.
  - Si ChatGPT confirma un horario inválido, el bot le pide otra respuesta. Si vuelve a fallar, responde "Déjame revisar bien mi agenda…" y deriva el chat a César.
- **Al agendar:** el negocio pasa a `AGENDADO`, la prospección **se pausa sola** y César recibe un aviso `📅`. Los negocios que ya conversan siguen recibiendo respuesta, y también pueden agendar, pero solo en horarios libres.
- **Sin límite de reuniones:** agenda todas las que pidan los negocios, siempre que no se crucen con otra (90 minutos de separación).
- **Notas de voz:** se transcriben con `gpt-4o-mini-transcribe`. Si no se puede, el chat pasa a César con un aviso `🙋`.
- **Fotos, videos, archivos y ubicaciones:** ChatGPT recibe una descripción ("[Envió una foto: …]"). Los stickers y reacciones se ignoran.
- **Respuesta:** espera de 1 a 3 min y agrupa los mensajes seguidos en una sola respuesta. Máximo 10 respuestas por negocio; después el chat pasa a César.
- **Avisos a César:** `📅` reunión agendada, `🚫` no interesado, `🙋` derivado, `📩` mensaje nuevo de un negocio agendado, rechazado o derivado.
- **Respuestas automáticas de WhatsApp Business** (`automaticos.js`): bienvenidas tipo "Gracias por comunicarte con… ¿Cómo podemos ayudarte?", mensajes de ausencia y menús. El bot **no les contesta** y el negocio sigue en `ENVIADO` (esperando que escriba una persona); no cuentan como respuesta. Dos filtros: frases típicas en la primera respuesta del negocio y, para el resto, ChatGPT marca `"automatico": true`. Se guardan en el historial con la etiqueta `[Respuesta automática del negocio]` y `/estado` muestra cuántas hubo.
- **Rechazos dudosos:** si ChatGPT cierra la conversación, pero el mensaje es afirmativo ("sí", "claro", "me escribes"…) o trae otro número, el bot deriva a César en vez de cerrar. "No me interesa" sí cierra.
- **César escribe a mano:** si César escribe en el chat de un negocio desde su celular, el bot deja de responderle (lo detecta con `message_create`; los mensajes del propio bot se registran antes de enviarse con `markBotMessage`). Si el negocio aún estaba `PENDIENTE`, ya no recibe el primer mensaje.

### Comandos desde el número personal de César

César le escribe al número del bot:

| Comando | Qué hace |
|---|---|
| `/estado` | Pausa, reuniones pendientes, enviados hoy, pendientes por contactar, bienvenidas automáticas, conversaciones y próximas reuniones |
| `/pausar` | No contactar negocios nuevos (los que ya conversan siguen recibiendo respuesta) |
| `/seguir` | Retomar los envíos (programa una ronda hoy si aún hay tiempo) |
| `/reuniones` | Próximas reuniones con su número |
| `/cancelar 3` | Cancela la reunión #3 y libera ese horario |
| `/reactivar 987654321` | El bot vuelve a conversar con ese negocio (por ejemplo, tras una derivación) |

Cualquier otro mensaje que empiece con `/` muestra la ayuda. Los mensajes sin `/` se ignoran, salvo `promos`.

---

## 📚 Módulo 3: Quiz médico

- **Encendido/apagado:** `quiz.enabled` en `config.js` (`false` = pausado). Después de cambiarlo, reinicia el bot.
- **Destino:** `quizTargetNumber` en `config.local.js`.
- **Preguntas por día:** 5 (`questionsPerDay`).
- **Dinámica de cada pregunta:** se envía la pregunta, a los **7 min** la respuesta con su explicación (`answerDelayMs`), y **1 hora** después la siguiente pregunta (`delayBetweenQuestionsMs`).
- **Duración de la sesión:** unas 4 h 35 min.
- **Ventana:** de 09:00 a 23:00 (`timeWindow`). La hora de **inicio** se sortea entre las 09:00 y la hora que permite terminar antes de las 23:00 (hoy, 18:25). Ver `getQuizStartWindow()` en `quiz.js`.
- **Reinicios:** si el bot se reinicia a mitad de la sesión, retoma las preguntas que falten del día. El conteo usa la fecha de Perú.
- **Orden:** se envía la primera pregunta de `preguntas.json` que aún no se haya enviado. Para que unas preguntas salgan primero, ponlas al inicio del archivo.
- **Rotación:** cuando se envían todas las preguntas del banco, el ciclo vuelve a empezar.

### Banco de preguntas (`preguntas.json`), 98 preguntas

- **1–28:** cardiología, gastroenterología y neurología.
- **29–48:** infecciosas (MRSA, tifoidea, dengue, malaria, VIH, ofidismo), respiratorio (insuficiencia respiratoria, NAC, TBC, EPOC, asma, derrame pleural), cardiovascular (FA, insuficiencia cardiaca, crisis hipertensiva, IAMCEST) y endocrino (DM2, Graves, Cushing, Addison).
- **49–58:** endocrinología (nefropatía diabética, nódulo tiroideo, hiperparatiroidismo, Addison, Sheehan, feocromocitoma) y reumatología (gota, artritis reumatoide, esclerosis sistémica, Wegener).
- **79–98** (al inicio del archivo, para que salgan primero): renal (síndrome nefrítico y nefrótico, glomerulopatías, ERC, ITU, litiasis), oncología (tamizaje; mama, cuello uterino, próstata, pulmón, gástrico, colorrectal), hematología (anemias, linfomas, leucemias) y emergencias (shock, ácido-base, estatus epiléptico, organofosforados).
- **59–78:** fibromialgia, sarcoidosis, hiperkalemia, LES, arteritis de células gigantes, gota, pseudogota, dermatomiositis, esclerosis sistémica, Wegener, SIADH, NTA, ERC (anemia y metabolismo óseo) y tamizaje oncológico (cuello uterino, colorrectal, próstata, mama, gástrico).

Formato de cada pregunta:

```json
{
  "id": 99,
  "tema": "...",
  "pregunta": "...",
  "alternativas": ["A) ...", "B) ...", "C) ...", "D) ..."],
  "respuesta": "B",
  "explicacion": "..."
}
```

Los `id` deben ser únicos y nuevos, porque el historial se lleva por `id`.

---

## 🍽️ Módulo 4: Promos

- Cuando César escribe `promos …` al bot, `promos.js` ejecuta el scraper de Python de `/home/cesar/promos` (con su `.venv` y `.env`) y responde con el resumen y el reporte HTML adjunto.
- Cada sábado a las 9:00 a. m. manda el resumen sin que se lo pidan. Si el servidor estaba apagado a esa hora, lo manda al encender, siempre que siga siendo sábado antes de las 9:00 p. m.
- Solo atiende al número de César (`cesarNumber`). Los mensajes `promos` no llegan al auto-responder.

---

## 📁 Estructura

```
whatsapp-bot/
├── index.js              # Orquestador: WhatsApp, heartbeat cada 30 s, ronda de prospección y quiz
├── config.js             # ⚙️ Configuración de los módulos
├── config.local.js       # 🔒 Teléfonos, DNI y oficina        (ignorado por git)
├── config.local.example.js # Plantilla de config.local.js
├── leads.txt             # Negocios por contactar
├── leads.js              # Base de datos: estados, conversaciones, reuniones, pausa
├── primer-mensaje.js     # Primer mensaje según el tipo de negocio
├── prompt.js             # Instrucciones para ChatGPT (precios, agenda, casos especiales)
├── responder.js          # Auto-responder: cola, ChatGPT, validación de reuniones, audios
├── automaticos.js        # Reconoce las respuestas automáticas de WhatsApp Business
├── comandos.js           # Comandos de César (/estado, /pausar, /seguir...)
├── promos.js             # Promos de restaurantes
├── quiz.js               # Lógica del quiz (rotación, conteo diario, ventana de inicio)
├── utils.js              # Números, horarios aleatorios, fechas
├── preguntas.json        # Banco de preguntas médicas
├── prospeccion.db        # 🔒 Base de datos de prospección     (ignorado por git)
├── quiz-historial.json   # Preguntas enviadas              (ignorado por git)
├── numeros.txt, historial.json, conversaciones/  # Sistema anterior: solo se leen para descartar esos números
├── .wwebjs_auth/         # Sesión de WhatsApp              (ignorado por git)
├── UBUNTU_SERVER_SETUP.md
└── test-logic.js, test-randomness.js
```

Para revisar la base a mano en el servidor:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('prospeccion.db');console.table(db.prepare('SELECT telefono,nombre,segmento,estado,motivo FROM leads WHERE estado != \'DESCARTADO\'').all())"
```

---

## 🖥️ Servidor y despliegue

- **Acceso:** PC → Cloudflare Tunnel → servidor de salto → SSH a la i5 por red local (datos de acceso fuera del repositorio).
- **Carpeta activa:** `/home/cesar/whatsapp-bot-git`. Hay un respaldo antiguo en `~/whatsapp-bot`.
- **Proceso:** PM2, con el nombre `whatsapp-bot`.
- **Regla:** todos los cambios de código pasan por GitHub. No edites archivos directamente en el servidor, porque el siguiente `git pull` choca con esos cambios.

Para desplegar un cambio, primero súbelo desde la PC:

```bash
git add . && git commit -m "..." && git push
```

Después, en la i5, actualiza y reinicia:

```bash
git -C ~/whatsapp-bot-git pull && pm2 restart whatsapp-bot --update-env
```

Antes de reiniciar, revisa los logs: el reinicio corta cualquier ronda de prospección o sesión de quiz que esté en curso. Cambios solo en `leads.txt` o `preguntas.json` no necesitan reinicio.

### Monitoreo

```bash
pm2 status
pm2 logs whatsapp-bot --lines 100 --nostream
pm2 logs whatsapp-bot --lines 300 --nostream | grep Responder
pm2 logs whatsapp-bot --lines 300 --nostream | grep Quiz
```

Para la instalación desde cero, ver [`UBUNTU_SERVER_SETUP.md`](./UBUNTU_SERVER_SETUP.md).

---

## 🛡️ Anti-bloqueo

1. Máximo 5 prospectos por día.
2. Hora de envío distinta cada día.
3. Pausas de 2 a 7 min entre prospectos y de 1 a 3 min antes de cada respuesta.
4. Cientos de variaciones del mensaje inicial, distintas por tipo de negocio.
5. Verificación de cuenta activa antes de enviar.
6. Salida rápida: ante un "no me interesa", una disculpa de una línea y no se vuelve a escribir.

---

## 📝 Historial de cambios recientes

| Commit | Cambio |
|---|---|
| — | El bot no les contesta a las bienvenidas automáticas de WhatsApp Business; los rechazos que solo eran una bienvenida vuelven a esperar respuesta |
| — | Se quitó el límite de proyectos (`/proyectos`): las reuniones son ilimitadas, solo no pueden cruzarse |
| `bb071be` y siguientes | Prospección nueva: base SQLite, mensajes por tipo de negocio, precios y agenda de reuniones, pausa automática, comandos de César y notas de voz. Los números del sistema anterior quedan descartados |
| `d193228` | El módulo de promos (antes solo en el servidor) pasa al repositorio |
| — | Se quitó el módulo de recordatorios (no se usaba) |
| `a9e35dc` | Quiz: 1 hora entre preguntas; la sesión termina antes de las 23:00 |
| `9277896` | Quiz de 5 preguntas por día, 20 preguntas nuevas (48 en total), zona horaria de Perú |
| `a03c9f8`, `30d78ba`, `d7c5247` | Auto-responder: teléfono real de los chats `@lid`, agrupación de mensajes, logs de descarte |

---

Uso personal: bot de César para prospección de clientes, estudio y promos.
