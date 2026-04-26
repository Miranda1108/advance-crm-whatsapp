const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { Pool } = require('pg');
const cron = require('node-cron');
const sgMail = require('@sendgrid/mail');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

// ============================================
// CONFIGURACIÓN META WHATSAPP
// ============================================
const WHATSAPP_TOKEN  = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const WHATSAPP_API    = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;
const VERIFY_TOKEN    = process.env.VERIFY_TOKEN || 'mi_token_secreto_12345';
const ADMIN_PHONE_RAW = process.env.ADMIN_PHONE  || '52XXXXXXXXXX';
// Normalizar: quitar +, espacios, y corregir 521→52 (formato antiguo México)
const ADMIN_PHONE     = (() => {
  let p = ADMIN_PHONE_RAW.replace(/[\+\s\-]/g, '');
  if (p.startsWith('521') && p.length === 13) p = '52' + p.substring(3);
  return p;
})();
const ADMIN_EMAIL     = process.env.ADMIN_EMAIL  || process.env.EMAIL_USER || 'admin@example.com';
const JWT_SECRET      = process.env.JWT_SECRET   || 'advance_jwt_secret_2024';

// ============================================
// SENDGRID CONFIG
// ============================================
if (process.env.SENDGRID_API_KEY) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
  console.log('✅ SendGrid configurado');
}

// ============================================
// POSTGRESQL
// ============================================
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

pool.connect(async (err, client, release) => {
  if (err) { console.error('❌ PostgreSQL:', err.stack); return; }
  console.log('✅ Conectado a PostgreSQL');
  // Auto-migración: asegurar que columnas necesarias existan
  try {
    await client.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS followup_sent BOOLEAN DEFAULT false');
    await client.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reminder_24h_sent BOOLEAN DEFAULT false');
    await client.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS docs_completados BOOLEAN DEFAULT false');
    await client.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS doc_request_sent BOOLEAN DEFAULT false');
    console.log('✅ Columnas de appointments verificadas');
  } catch (e) { console.error('⚠️ Migración:', e.message); }
  release();
});

// ============================================
// ETAPAS DEL FLUJO
// ============================================
const FLOW = {
  INICIO:               'inicio',
  NOMBRE:               'nombre',
  REGION:               'region',
  ESTADO:               'estado',
  TELEFONO:             'telefono',
  CONFIRMAR_TEL:        'confirmar_tel',
  EMAIL:                'email',
  OBJETIVO:             'objetivo',
  CAPITAL:              'capital',
  EXPERIENCIA:          'experiencia',
  VALIDACION:           'validacion',
  AGENDAR:              'agendar_cita',
  CONFIRMAR:            'confirmar',
  COMPLETED:            'completed',
  SOLICITAR_DOCUMENTOS: 'solicitar_documentos'
};

function isValidName(name) {
  const trimmed = name.trim();
  if (trimmed.length < 2) return false;
  return /^[a-záéíóúñüA-ZÁÉÍÓÚÑÜ\s]+$/.test(trimmed);
}

// ============================================
// ASESORES
// ============================================
const ADVISORS = {
  ADVISOR_1: {
    name:      process.env.ADVISOR1_NAME  || 'Asesor 1',
    phone:     process.env.ADVISOR1_PHONE || '+52 55 0000 0000',
    email:     process.env.ADVISOR1_EMAIL || 'advisor1@example.com',
    image_url: process.env.ADVISOR1_IMAGE || 'https://via.placeholder.com/200'
  },
  ADVISOR_2: {
    name:      process.env.ADVISOR2_NAME  || 'Asesor 2',
    phone:     process.env.ADVISOR2_PHONE || '+52 55 0000 0000',
    email:     process.env.ADVISOR2_EMAIL || 'advisor2@example.com',
    image_url: process.env.ADVISOR2_IMAGE || 'https://via.placeholder.com/200'
  }
};

// Cache de IDs de asesores en DB
const advisorIdCache = {};

async function getAdvisorDbId(name) {
  if (advisorIdCache[name]) return advisorIdCache[name];
  try {
    const r = await pool.query('SELECT id FROM advisors WHERE name=$1 LIMIT 1', [name]);
    if (r.rows[0]) {
      advisorIdCache[name] = r.rows[0].id;
      return r.rows[0].id;
    }
  } catch (e) {
    console.error('❌ getAdvisorDbId:', e.message);
  }
  return null;
}

// Normalizar números mexicanos: 521XXXXXXXXXX (13 dígitos) → 52XXXXXXXXXX (12 dígitos)
function normalizePhone(phone) {
  let clean = phone.replace(/[\+\s\-]/g, '');
  if (clean.startsWith('521') && clean.length === 13) {
    clean = '52' + clean.substring(3);
  }
  return clean;
}

// Asignación de asesores persistente en DB (round-robin)
async function peekNextAdvisor() {
  try {
    const r = await pool.query(
      `SELECT adv.name FROM appointments apt
       JOIN advisors adv ON apt.advisor_id = adv.id
       WHERE apt.status != 'cancelled'
       ORDER BY apt.created_at DESC LIMIT 1`
    );
    const lastName = r.rows[0]?.name;
    if (lastName === ADVISORS.ADVISOR_1.name) return ADVISORS.ADVISOR_2;
    return ADVISORS.ADVISOR_1;
  } catch (e) {
    console.error('⚠️ peekNextAdvisor DB error:', e.message);
    return ADVISORS.ADVISOR_1;
  }
}

async function assignAdvisor() {
  return await peekNextAdvisor();
}

// ============================================
// HORARIOS DISPONIBLES (Lun–Vie, respeta días suspendidos)
// ============================================
async function getSlots(advisorName, preferredDay = null, preferredDate = null) {
  const slots = [];
  const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  const today = new Date();

  // Obtener ID del asesor y sus días suspendidos
  let advisorId = null;
  let suspendedDates = new Set();
  try {
    advisorId = await getAdvisorDbId(advisorName);
    if (advisorId) {
      const r = await pool.query(
        `SELECT date FROM suspended_days
         WHERE advisor_id=$1
           AND date >= CURRENT_DATE
           AND date <= CURRENT_DATE + INTERVAL '14 days'`,
        [advisorId]
      );
      r.rows.forEach(row => {
        suspendedDates.add(new Date(row.date).toISOString().split('T')[0]);
      });
    }
  } catch (e) {
    console.error('⚠️ No se pudieron cargar días suspendidos:', e.message);
  }

  // Cargar citas existentes en el rango para verificar capacidad por slot
  const rangeEnd = new Date(today);
  rangeEnd.setDate(today.getDate() + 14);
  const bookedMap = {};
  try {
    const bRes = await pool.query(
      `SELECT start_time, advisor_id FROM appointments
       WHERE start_time >= $1 AND start_time <= $2 AND status != 'cancelled'`,
      [today.toISOString(), rangeEnd.toISOString()]
    );
    bRes.rows.forEach(row => {
      const key = new Date(row.start_time).toISOString();
      if (!bookedMap[key]) bookedMap[key] = { total: 0, advisorBooked: false };
      bookedMap[key].total++;
      if (advisorId && row.advisor_id === advisorId) bookedMap[key].advisorBooked = true;
    });
  } catch (e) {
    console.error('⚠️ No se pudieron cargar citas existentes:', e.message);
  }

  // Convertir "ahora" al tiempo de Mexico City
  const nowReal = new Date();
  const nowMXStr = nowReal.toLocaleString('en-US', { timeZone: 'America/Mexico_City' });
  const nowMX = new Date(nowMXStr);
  const mxOffsetMs = nowReal.getTime() - nowMX.getTime();

  const startDay = (preferredDay !== null || preferredDate) ? 1 : 0;
  for (let d = startDay; d <= 13 && slots.length < 10; d++) {
    const dateMX = new Date(nowMX);
    dateMX.setDate(nowMX.getDate() + d);
    const dow = dateMX.getDay();
    if (dow === 0 || dow === 6) continue;

    const dateStrMX = dateMX.toLocaleDateString('en-CA'); // YYYY-MM-DD

    // Filtrar por fecha específica si se proporcionó
    if (preferredDate && dateStrMX !== preferredDate) continue;
    if (preferredDay !== null && !preferredDate && dow !== preferredDay) continue;

    if (suspendedDates.has(dateStrMX)) continue;

    for (const h of hours) {
      if (slots.length >= 10) break;
      const slotFakeMX = new Date(dateMX);
      slotFakeMX.setHours(h, 0, 0, 0);
      const slotUTC = new Date(slotFakeMX.getTime() + mxOffsetMs);
      if (slotUTC <= nowReal) continue;

      const slotKey = slotUTC.toISOString();
      const booking = bookedMap[slotKey];
      if (booking && (booking.advisorBooked || booking.total >= 2)) continue;

      slots.push({
        date:      slotFakeMX.toLocaleDateString('es-MX', { weekday:'long', year:'numeric', month:'long', day:'numeric' }),
        time:      `${h}:00 - ${h+1}:00`,
        startTime: slotUTC.toISOString(),
        endTime:   new Date(slotUTC.getTime() + 3600000).toISOString()
      });
    }
  }
  return slots;
}

// Obtener días disponibles para calendario semanal interactivo
async function getAvailableDays(advisorName) {
  const days = [];
  let advisorId = null;
  let suspendedDates = new Set();
  try {
    advisorId = await getAdvisorDbId(advisorName);
    if (advisorId) {
      const r = await pool.query(
        `SELECT date FROM suspended_days
         WHERE advisor_id=$1 AND date >= CURRENT_DATE AND date <= CURRENT_DATE + INTERVAL '14 days'`,
        [advisorId]
      );
      r.rows.forEach(row => suspendedDates.add(new Date(row.date).toISOString().split('T')[0]));
    }
  } catch (e) {
    console.error('⚠️ getAvailableDays error:', e.message);
  }

  const nowReal = new Date();
  const nowMXStr = nowReal.toLocaleString('en-US', { timeZone: 'America/Mexico_City' });
  const nowMX = new Date(nowMXStr);

  for (let d = 0; d <= 13 && days.length < 5; d++) {
    const dateMX = new Date(nowMX);
    dateMX.setDate(nowMX.getDate() + d);
    const dow = dateMX.getDay();
    if (dow === 0 || dow === 6) continue;

    const dateStr = dateMX.toLocaleDateString('en-CA');
    if (suspendedDates.has(dateStr)) continue;

    days.push({
      id:       `day_${dateStr}`,
      dayName:  dateMX.toLocaleDateString('es-MX', { weekday: 'long' }).replace(/^\w/, c => c.toUpperCase()),
      fullDate: dateMX.toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' }),
      dateStr:  dateStr
    });
  }
  return days;
}

// ============================================
// WHATSAPP — TEXTO
// ============================================
async function sendText(to, body) {
  // Siempre normalizar primero (521→52 para México)
  const phoneNorm = normalizePhone(to);
  const headers = { Authorization:`Bearer ${WHATSAPP_TOKEN}`, 'Content-Type':'application/json' };

  // Limpiar body: WhatsApp API rechaza ciertos caracteres invisibles
  const cleanBody = body.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

  const payload = { messaging_product:'whatsapp', to: phoneNorm, type:'text', text:{ body: cleanBody } };
  console.log(`📤 sendText → ${phoneNorm} body:${cleanBody.substring(0,80)}`);
  try {
    const resp = await axios.post(WHATSAPP_API, payload, { headers });
    console.log(`✅ sendText OK → ${phoneNorm}`);
    return true;
  } catch (e) {
    const errData = e.response?.data?.error;
    console.error(`❌ sendText error → ${phoneNorm}:`, JSON.stringify(errData) || e.message);

    // Si el número normalizado falla, intentar con formato original
    const phoneDirect = to.replace(/[\+\s\-]/g, '');
    if (phoneDirect !== phoneNorm) {
      console.log(`🔄 sendText retry con formato original → ${phoneDirect}`);
      try {
        await axios.post(WHATSAPP_API, { ...payload, to: phoneDirect }, { headers });
        console.log(`✅ sendText retry OK → ${phoneDirect}`);
        return true;
      } catch (e2) {
        console.error(`❌ sendText retry error → ${phoneDirect}:`, JSON.stringify(e2.response?.data?.error) || e2.message);
      }
    }
    return false;
  }
}

// ============================================
// WHATSAPP — IMAGEN
// ============================================
async function sendImage(to, link, caption = '') {
  const phoneNorm = normalizePhone(to);
  const headers = { Authorization:`Bearer ${WHATSAPP_TOKEN}`, 'Content-Type':'application/json' };
  const payload = { messaging_product:'whatsapp', to: phoneNorm, type:'image', image:{ link, caption } };
  console.log(`📤 sendImage → ${phoneNorm}`);
  try {
    await axios.post(WHATSAPP_API, payload, { headers });
    return true;
  } catch (e) {
    console.error(`❌ sendImage error → ${phoneNorm}:`, JSON.stringify(e.response?.data?.error) || e.message);
    return false;
  }
}

// ============================================
// BOTONES INTERACTIVOS (máx 3 botones)
// ============================================
async function sendButtons(to, bodyText, buttons) {
  const phoneNorm = normalizePhone(to);
  const headers = { Authorization:`Bearer ${WHATSAPP_TOKEN}`, 'Content-Type':'application/json' };
  const payload = {
    messaging_product: 'whatsapp',
    to: phoneNorm,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: bodyText },
      action: {
        buttons: buttons.map(b => ({
          type: 'reply',
          reply: { id: b.id, title: b.title.substring(0,20) }
        }))
      }
    }
  };
  try {
    await axios.post(WHATSAPP_API, payload, { headers });
    return true;
  } catch (e) {
    console.error(`❌ sendButtons error → ${phoneNorm}:`, JSON.stringify(e.response?.data?.error) || e.message);
    // Fallback a texto plano
    return sendText(to, bodyText + '\n\n' + buttons.map((b,i)=>`${i+1}. ${b.title}`).join('\n'));
  }
}

// ============================================
// LISTA INTERACTIVA (hasta 10 opciones)
// ============================================
async function sendList(to, bodyText, buttonText, sections) {
  const phoneNorm = normalizePhone(to);
  const headers = { Authorization:`Bearer ${WHATSAPP_TOKEN}`, 'Content-Type':'application/json' };
  const payload = {
    messaging_product: 'whatsapp',
    to: phoneNorm,
    type: 'interactive',
    interactive: {
      type: 'list',
      header: { type: 'text', text: 'ADVANCE Inversiones' },
      body:   { text: bodyText },
      action: { button: buttonText, sections }
    }
  };
  try {
    await axios.post(WHATSAPP_API, payload, { headers });
    return true;
  } catch (e) {
    console.error(`❌ sendList error → ${phoneNorm}:`, JSON.stringify(e.response?.data?.error) || e.message);
    // Fallback a texto plano
    let t = bodyText + '\n\n';
    sections.forEach(s => s.rows.forEach((r,i) => { t += `${i+1}. ${r.title}\n`; }));
    return sendText(to, t);
  }
}

async function notifyAdmin(msg) {
  await sendText(ADMIN_PHONE, `🔔 *ADVANCE*\n\n${msg}`);
}

// ============================================
// DB — HELPERS
// ============================================
const getConversation = async (phone) => {
  const r = await pool.query(
    "SELECT * FROM conversations WHERE phone=$1 AND status='active' ORDER BY created_at DESC LIMIT 1",
    [phone]
  );
  return r.rows[0] || null;
};

const createConversation = async (phone) => {
  const r = await pool.query(
    "INSERT INTO conversations (phone,stage,status,data,history) VALUES($1,$2,'active',$3,$4) RETURNING *",
    [phone, FLOW.INICIO, {}, []]
  );
  return r.rows[0];
};

const updateConv = async (id, stage, data, history) => {
  await pool.query(
    "UPDATE conversations SET stage=$1,data=$2,history=$3,updated_at=CURRENT_TIMESTAMP WHERE id=$4",
    [stage, JSON.stringify(data), JSON.stringify(history), id]
  );
};

const saveMsg = async (convId, phone, role, message) => {
  await pool.query(
    "INSERT INTO messages (conversation_id,phone,role,message) VALUES($1,$2,$3,$4)",
    [convId, phone, role, message]
  );
};

const saveAppointment = async (convId, phone, start, end, data, advisorId) => {
  const id = `APT-${Date.now()}-${phone.slice(-4)}`;
  const clientName = data.nombre || null;
  const r = await pool.query(
    `INSERT INTO appointments
       (appointment_id, conversation_id, phone, client_name, start_time, end_time, data, status, advisor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'scheduled',$8) RETURNING *`,
    [id, convId, phone, clientName, start, end, JSON.stringify(data), advisorId || null]
  );
  return r.rows[0];
};

// Obtener citas de un asesor en un día específico
const getAppointmentsForDay = async (startTimeISO, advisorId) => {
  try {
    const r = await pool.query(
      `SELECT * FROM appointments
       WHERE DATE(start_time AT TIME ZONE 'America/Mexico_City') =
             DATE($1::timestamptz AT TIME ZONE 'America/Mexico_City')
         AND advisor_id = $2
         AND status != 'cancelled'
       ORDER BY start_time`,
      [startTimeISO, advisorId]
    );
    return r.rows;
  } catch (e) {
    console.error('❌ getAppointmentsForDay:', e.message);
    return [];
  }
};

// Obtener TODAS las citas de un día (todos los asesores) — para el admin
const getAllAppointmentsForDay = async (startTimeISO) => {
  try {
    const r = await pool.query(
      `SELECT a.*, adv.name as adv_name
       FROM appointments a
       JOIN advisors adv ON a.advisor_id = adv.id
       WHERE DATE(a.start_time AT TIME ZONE 'America/Mexico_City') =
             DATE($1::timestamptz AT TIME ZONE 'America/Mexico_City')
         AND a.status != 'cancelled'
       ORDER BY a.start_time`,
      [startTimeISO]
    );
    return r.rows;
  } catch (e) {
    console.error('❌ getAllAppointmentsForDay:', e.message);
    return [];
  }
};

// ============================================
// AUTH — MIDDLEWARE
// ============================================
function authenticate(req, res, next) {
  const auth = req.headers['authorization'];
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token requerido' });
  }
  const token = auth.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido o expirado' });
  }
}

function authorize(roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Acceso denegado' });
    }
    next();
  };
}

// ============================================
// AUTH — ENDPOINTS
// ============================================
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email y contraseña requeridos' });
    }
    const r = await pool.query(
      'SELECT * FROM advisors WHERE email=$1 AND is_active=true LIMIT 1',
      [email.trim()]
    );
    const advisor = r.rows[0];
    if (!advisor) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }
    const valid = await bcrypt.compare(password, advisor.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }
    const token = jwt.sign(
      { id: advisor.id, name: advisor.name, email: advisor.email, role: advisor.role },
      JWT_SECRET,
      { expiresIn: '8h' }
    );
    res.json({ token, user: { id: advisor.id, name: advisor.name, email: advisor.email, role: advisor.role } });
  } catch (e) {
    console.error('❌ Login:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/auth/me', authenticate, (req, res) => {
  res.json(req.user);
});

// ============================================
// WEBHOOK — VERIFICACIÓN
// ============================================
app.get('/webhook', (req, res) => {
  const { 'hub.mode':mode, 'hub.verify_token':token, 'hub.challenge':challenge } = req.query;
  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('✅ Webhook verificado');
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// ============================================
// WEBHOOK — MENSAJES ENTRANTES
// ============================================
app.post('/webhook', async (req, res) => {
  try {
    const body = req.body;
    if (body.object === 'whatsapp_business_account') {
      for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
          if (!change.value?.messages) continue;
          const msg  = change.value.messages[0];
          const from = msg.from;
          let text   = '';

          let mediaId = null;

          if (msg.type === 'interactive') {
            text = msg.interactive?.button_reply?.id
                || msg.interactive?.list_reply?.id
                || '';
          } else if (msg.type === 'document') {
            text    = '__DOCUMENTO__';
            mediaId = msg.document?.id || null;
          } else if (msg.type === 'image') {
            text    = '__IMAGEN__';
            mediaId = msg.image?.id || null;
          } else {
            text = msg.text?.body?.trim() || '';
          }

          console.log(`📨 from_raw:${from} norm:${normalizePhone(from)} text:${text} mediaId:${mediaId || '-'}`);
          processMessage(from, text, mediaId).catch(console.error);
        }
      }
      res.sendStatus(200);
    } else {
      res.sendStatus(404);
    }
  } catch (e) {
    console.error('❌ Webhook error:', e);
    res.sendStatus(500);
  }
});

// ============================================
// RATE LIMITING (máx 10 msgs/min por teléfono)
// ============================================
const rateLimits = {};
function isRateLimited(phone) {
  const now = Date.now();
  if (!rateLimits[phone] || now - rateLimits[phone].lastReset > 60000) {
    rateLimits[phone] = { count: 1, lastReset: now };
    return false;
  }
  rateLimits[phone].count++;
  return rateLimits[phone].count > 10;
}
// Limpiar entradas de rate limit cada 10 minutos para evitar memory leak
setInterval(() => {
  const now = Date.now();
  for (const phone in rateLimits) {
    if (now - rateLimits[phone].lastReset > 120000) delete rateLimits[phone];
  }
}, 600000);

// ============================================
// FLUJO PRINCIPAL
// ============================================
async function processMessage(phone, message, mediaId = null) {
  try {
    // Rate limit check
    if (isRateLimited(phone)) {
      console.log(`⚠️ Rate limited: ${phone}`);
      return;
    }

    // Mensaje fuera de horario (8am-6pm MX) — solo para nuevos contactos/saludos
    const nowMXHour = parseInt(new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City', hour: 'numeric', hour12: false }));
    const isOutOfHours = nowMXHour < 8 || nowMXHour >= 18;

    // Detectar comandos de reinicio
    const resetCommands = ['reiniciar', 'reset', '/reset', 'comenzar', 'empezar', 'nuevo', 'nueva'];
    const isResetCommand = resetCommands.some(cmd => message.toLowerCase().includes(cmd));

    // Detectar saludos
    const greetings = ['hola', 'hi', 'hello', 'buenos dias', 'buenas tardes', 'buenas noches', 'buen dia'];
    const isGreeting = greetings.some(g => message.toLowerCase().includes(g));

    let conv = await getConversation(phone);

    // Enviar aviso fuera de horario (solo a nuevos contactos o saludos)
    if (isOutOfHours && (!conv || isGreeting)) {
      await sendText(phone, '🕐 Hola, gracias por escribirnos. Nuestro horario de atención es de 8:00 AM a 6:00 PM (hora México). Tu mensaje ha sido recibido y te atenderemos a primera hora.');
    }

    // Si es comando de reinicio, resetear conversación
    if (isResetCommand && conv) {
      await pool.query(
        "UPDATE conversations SET status='reset', updated_at=CURRENT_TIMESTAMP WHERE id=$1",
        [conv.id]
      );
      console.log(`🔄 Conversación reiniciada para ${phone}`);
      conv = null;
    }

    // Si es saludo y hay conversación antigua (>1 hora), reiniciar
    if (isGreeting && conv) {
      const lastUpdate = new Date(conv.updated_at);
      const hoursSinceUpdate = (Date.now() - lastUpdate.getTime()) / (1000 * 60 * 60);
      if (hoursSinceUpdate > 1) {
        await pool.query(
          "UPDATE conversations SET status='abandoned', updated_at=CURRENT_TIMESTAMP WHERE id=$1",
          [conv.id]
        );
        console.log(`🔄 Conversación abandonada reiniciada para ${phone} (${hoursSinceUpdate.toFixed(1)}h inactivo)`);
        conv = null;
      }
    }

    // ── NUEVO USUARIO ──────────────────────────
    if (!conv) {
      conv = await createConversation(phone);

      // Detectar tipo de interés desde keywords del primer mensaje (campañas Facebook Ads)
      const msgLower = message.toLowerCase();
      const initialData = {};
      if (/inversi[oó]n|invertir|rendimiento|rendimientos/.test(msgLower)) {
        initialData.tipo_interes = 'Inversión';
      } else if (/cr[eé]dito|pr[eé]stamo|financiamiento|financiar/.test(msgLower)) {
        initialData.tipo_interes = 'Crédito';
      }

      const welcome = `Hola, buen día 👋\nGracias por contactarnos.\nSerá un gusto ayudarte a evaluar opciones de inversión alineadas a tus objetivos financieros.\n\n¿Me podrías compartir tu nombre, por favor?`;
      await saveMsg(conv.id, phone, 'bot', welcome);
      await sendText(phone, welcome);
      await updateConv(conv.id, FLOW.NOMBRE, initialData, [{ role:'bot', message:welcome, ts:new Date().toISOString() }]);
      await notifyAdmin(`🆕 *Nuevo contacto*\n📱 ${phone}\n💬 "${message}"`);
      console.log(`✅ Nueva conversación iniciada para ${phone}`);
      return;
    }

    const data    = typeof conv.data    === 'string' ? JSON.parse(conv.data)    : { ...conv.data };
    const history = typeof conv.history === 'string' ? JSON.parse(conv.history) : [ ...conv.history ];

    history.push({ role:'user', message, ts: new Date().toISOString() });
    await saveMsg(conv.id, phone, 'user', message);

    const push = async (reply) => {
      history.push({ role:'bot', message:reply, ts: new Date().toISOString() });
      await saveMsg(conv.id, phone, 'bot', reply);
    };

    // ── CANCELAR / REAGENDAR CITA ───────────────
    const msgLowerGlobal = message.toLowerCase();
    const wantsCancel = ['cancelar', 'cancelar cita', 'cancela'].some(c => msgLowerGlobal.includes(c));
    const wantsReschedule = ['reagendar', 'cambiar cita', 'cambiar mi cita', 'mover cita', 'cambio'].some(c => msgLowerGlobal.includes(c));

    if ((wantsCancel || wantsReschedule) && (conv.stage === FLOW.COMPLETED || conv.stage === 'confirmar')) {
      const aptResult = await pool.query(
        `SELECT a.*, adv.name as adv_name, adv.phone as adv_phone, adv.email as adv_email
         FROM appointments a
         JOIN advisors adv ON a.advisor_id = adv.id
         WHERE a.phone = $1 AND a.status IN ('scheduled','confirmed')
         ORDER BY a.created_at DESC LIMIT 1`,
        [phone]
      );

      if (aptResult.rows.length === 0) {
        await push('No tienes citas activas. Si deseas agendar una nueva cita, escribe "Hola" para comenzar.');
        await sendText(phone, 'No tienes citas activas. Si deseas agendar una nueva cita, escribe "Hola" para comenzar.');
        return;
      }

      const apt = aptResult.rows[0];
      const aptData = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;

      // Cancelar la cita
      await pool.query("UPDATE appointments SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [apt.id]);

      // Notificar asesor de la cancelación
      const cancelMsg = `⚠️ *Cita Cancelada — ADVANCE*\n━━━━━━━━━━━━━━━━━━━━\n👤 Cliente: *${aptData.nombre || apt.client_name || ''}*\n📱 ${phone}\n📅 Cita cancelada por el cliente\n━━━━━━━━━━━━━━━━━━━━`;
      await sendText(apt.adv_phone.replace(/[\s\+\-]/g, ''), cancelMsg);
      await sendText(ADMIN_PHONE, cancelMsg);
      console.log(`🗑️ Cita cancelada por cliente ${phone}`);

      if (wantsReschedule) {
        // Reagendar: usar el MISMO asesor de la cita cancelada
        const availableDays = await getAvailableDays(apt.adv_name);

        if (availableDays.length > 0) {
          await updateConv(conv.id, FLOW.VALIDACION, data, history);
          await push('Tu cita anterior ha sido cancelada. Selecciona tu nuevo día.');
          await sendText(phone, '✅ Tu cita anterior ha sido cancelada.\n\nSelecciona el nuevo día para tu llamada:');
          await sendList(phone,
            '¿Qué día te queda mejor para reprogramar tu llamada?',
            'Seleccionar día 📅',
            [{ title: 'Días disponibles', rows: availableDays.map(d => ({
              id: d.id, title: d.dayName, description: d.fullDate
            }))}]
          );
        } else {
          await sendText(phone, '✅ Tu cita anterior ha sido cancelada.\n\n⚠️ No hay días disponibles en este momento. Por favor escribe "Hola" más tarde para reagendar.');
        }
      } else {
        await push('Cita cancelada exitosamente.');
        await sendText(phone, `✅ *Tu cita ha sido cancelada exitosamente.*\n\n📅 Cita cancelada:\n👨‍💼 Asesor: ${apt.adv_name}\n📱 ${phone}\n\nSi en el futuro deseas agendar una nueva cita, escribe *"Hola"*.\n\n¡Que tengas un excelente día! 🌟`);
      }
      return;
    }

    // ── SWITCH DE ETAPAS ───────────────────────
    switch (conv.stage) {

      // NOMBRE
      case FLOW.NOMBRE: {
        if (!isValidName(message)) {
          await sendText(phone, '⚠️ Por favor ingresa un nombre válido (solo letras, sin números ni caracteres especiales).\n\nEscribe tu nombre completo:');
          return;
        }
        data.nombre = message.trim();
        await push(`Nombre: ${data.nombre}`);
        await sendText(phone, `Perfecto, gracias ${data.nombre}. 😊\n\n¿En qué zona de la República te encuentras?`);
        await updateConv(conv.id, FLOW.REGION, data, history);
        setTimeout(() => sendList(phone,
          'Selecciona tu zona:',
          'Ver zonas 📍',
          [
            { title: 'Zonas de México', rows: [
              { id:'region_norte',     title:'🌵 Norte',            description:'NL, Coahuila, Chihuahua, Tamaulipas...' },
              { id:'region_centro',    title:'🏛️ Centro',           description:'CDMX, EdoMéx, Puebla, Querétaro...' },
              { id:'region_sur',       title:'🌴 Sur / Sureste',    description:'Veracruz, Oaxaca, Yucatán, Chiapas...' },
              { id:'region_occidente', title:'🌊 Occidente / NW',   description:'Jalisco, Michoacán, Sinaloa, BCS...' }
            ]}
          ]
        ), 700);
        return;
      }

      // REGION (paso 1: seleccionar zona)
      case FLOW.REGION: {
        const regionStates = {
          region_norte: [
            { id:'edo_nuevo_leon',      title:'Nuevo León' },
            { id:'edo_coahuila',        title:'Coahuila' },
            { id:'edo_chihuahua',       title:'Chihuahua' },
            { id:'edo_tamaulipas',      title:'Tamaulipas' },
            { id:'edo_sonora',          title:'Sonora' },
            { id:'edo_durango',         title:'Durango' },
            { id:'edo_sinaloa',         title:'Sinaloa' },
            { id:'edo_baja_california', title:'Baja California' }
          ],
          region_centro: [
            { id:'edo_cdmx',          title:'Ciudad de México' },
            { id:'edo_estado_mexico', title:'Estado de México' },
            { id:'edo_puebla',        title:'Puebla' },
            { id:'edo_queretaro',     title:'Querétaro' },
            { id:'edo_hidalgo',       title:'Hidalgo' },
            { id:'edo_tlaxcala',      title:'Tlaxcala' },
            { id:'edo_morelos',       title:'Morelos' },
            { id:'edo_guanajuato',    title:'Guanajuato' }
          ],
          region_sur: [
            { id:'edo_veracruz',     title:'Veracruz' },
            { id:'edo_oaxaca',       title:'Oaxaca' },
            { id:'edo_chiapas',      title:'Chiapas' },
            { id:'edo_guerrero',     title:'Guerrero' },
            { id:'edo_tabasco',      title:'Tabasco' },
            { id:'edo_yucatan',      title:'Yucatán' },
            { id:'edo_campeche',     title:'Campeche' },
            { id:'edo_quintana_roo', title:'Quintana Roo' }
          ],
          region_occidente: [
            { id:'edo_jalisco',            title:'Jalisco' },
            { id:'edo_michoacan',          title:'Michoacán' },
            { id:'edo_aguascalientes',     title:'Aguascalientes' },
            { id:'edo_san_luis',           title:'San Luis Potosí' },
            { id:'edo_zacatecas',          title:'Zacatecas' },
            { id:'edo_colima',             title:'Colima' },
            { id:'edo_nayarit',            title:'Nayarit' },
            { id:'edo_baja_california_sur',title:'Baja California Sur' }
          ]
        };

        const regionNames = {
          region_norte: 'Norte', region_centro: 'Centro',
          region_sur: 'Sur / Sureste', region_occidente: 'Occidente / Noroeste'
        };

        const states = regionStates[message];
        if (!states) {
          await sendText(phone, '⚠️ Por favor selecciona una zona del menú interactivo.');
          await sendList(phone,
            'Selecciona tu zona:',
            'Ver zonas 📍',
            [{ title: 'Zonas de México', rows: [
              { id:'region_norte',     title:'🌵 Norte',            description:'NL, Coahuila, Chihuahua, Tamaulipas...' },
              { id:'region_centro',    title:'🏛️ Centro',           description:'CDMX, EdoMéx, Puebla, Querétaro...' },
              { id:'region_sur',       title:'🌴 Sur / Sureste',    description:'Veracruz, Oaxaca, Yucatán, Chiapas...' },
              { id:'region_occidente', title:'🌊 Occidente / NW',   description:'Jalisco, Michoacán, Sinaloa, BCS...' }
            ]}]
          );
          return;
        }

        data.region = regionNames[message] || message;
        await push(`Región: ${data.region}`);
        await updateConv(conv.id, FLOW.ESTADO, data, history);
        await sendList(phone,
          `Zona ${data.region} — selecciona tu estado:`,
          'Ver estados 📍',
          [{ title: `Estados - ${data.region}`, rows: states }]
        );
        return;
      }

      // ESTADO (paso 2: seleccionar estado específico)
      case FLOW.ESTADO: {
        const estadosMap = {
          edo_nuevo_leon:'Nuevo León', edo_coahuila:'Coahuila', edo_chihuahua:'Chihuahua',
          edo_tamaulipas:'Tamaulipas', edo_sonora:'Sonora', edo_durango:'Durango',
          edo_sinaloa:'Sinaloa', edo_baja_california:'Baja California',
          edo_cdmx:'Ciudad de México', edo_estado_mexico:'Estado de México',
          edo_puebla:'Puebla', edo_queretaro:'Querétaro', edo_hidalgo:'Hidalgo',
          edo_tlaxcala:'Tlaxcala', edo_morelos:'Morelos', edo_guanajuato:'Guanajuato',
          edo_veracruz:'Veracruz', edo_oaxaca:'Oaxaca', edo_chiapas:'Chiapas',
          edo_guerrero:'Guerrero', edo_tabasco:'Tabasco', edo_yucatan:'Yucatán',
          edo_campeche:'Campeche', edo_quintana_roo:'Quintana Roo',
          edo_jalisco:'Jalisco', edo_michoacan:'Michoacán', edo_aguascalientes:'Aguascalientes',
          edo_san_luis:'San Luis Potosí', edo_zacatecas:'Zacatecas', edo_colima:'Colima',
          edo_nayarit:'Nayarit', edo_baja_california_sur:'Baja California Sur'
        };
        data.estado = estadosMap[message] || message;
        await push(`Estado: ${data.estado}`);

        // Auto-detectar número de WhatsApp del usuario
        let autoTel = phone.replace(/[\s\+\-]/g, '');
        if (autoTel.startsWith('521')) autoTel = autoTel.substring(3);
        else if (autoTel.startsWith('52') && autoTel.length > 10) autoTel = autoTel.substring(2);

        data.telefono_contacto = autoTel;
        const formatted = `+52${autoTel}`;
        await updateConv(conv.id, FLOW.CONFIRMAR_TEL, data, history);
        await sendButtons(phone,
          `📍 ${data.estado}, perfecto.\n\n📞 ¿Tu número de contacto es *${formatted}*?`,
          [
            { id:'tel_si', title:'✅ Sí, es correcto' },
            { id:'tel_no', title:'❌ No, corregir' }
          ]
        );
        return;
      }

      // TELEFONO (corrección manual)
      case FLOW.TELEFONO: {
        // Normalizar: quitar +, espacios, prefijo 52/521
        let tel = message.replace(/[\s\-\+\(\)]/g, '');
        if (tel.startsWith('521')) tel = tel.substring(3);
        else if (tel.startsWith('52') && tel.length > 10) tel = tel.substring(2);

        if (!/^\d{10}$/.test(tel)) {
          // Si no escribió dígitos, ofrecer usar el de WhatsApp
          let autoTel = phone.replace(/[\s\+\-]/g, '');
          if (autoTel.startsWith('521')) autoTel = autoTel.substring(3);
          else if (autoTel.startsWith('52') && autoTel.length > 10) autoTel = autoTel.substring(2);
          data.telefono_contacto = autoTel;
          await updateConv(conv.id, FLOW.CONFIRMAR_TEL, data, history);
          await sendButtons(phone,
            `No detecté un número válido.\n\n¿Deseas usar tu número de WhatsApp *+52${autoTel}*?`,
            [
              { id:'tel_si', title:'✅ Sí, usar este' },
              { id:'tel_no', title:'❌ No, escribir otro' }
            ]
          );
          return;
        }
        data.telefono_contacto = tel;
        const formatted = `+52${tel}`;
        await push(`Teléfono: ${formatted}`);
        await updateConv(conv.id, FLOW.CONFIRMAR_TEL, data, history);
        await sendButtons(phone,
          `¿Tu número de contacto es *${formatted}*?`,
          [
            { id:'tel_si', title:'✅ Sí, es correcto' },
            { id:'tel_no', title:'❌ No, corregir' }
          ]
        );
        return;
      }

      // CONFIRMAR TELÉFONO
      case FLOW.CONFIRMAR_TEL: {
        if (message === 'tel_no') {
          await sendText(phone, '📞 Por favor, ¿podrías proporcionarme un número de teléfono de 10 dígitos?');
          await updateConv(conv.id, FLOW.TELEFONO, data, history);
          return;
        }
        if (message === 'tel_si') {
          const confirmedTel = `+52${data.telefono_contacto}`;
          await sendText(phone, `✅ Número confirmado: *${confirmedTel}*\n\n📧 Por último, ¿cuál es tu correo electrónico?`);
          await updateConv(conv.id, FLOW.EMAIL, data, history);
          return;
        }
        // Texto libre: re-mostrar botones
        const currentTel = `+52${data.telefono_contacto}`;
        await sendButtons(phone,
          `Por favor selecciona una opción.\n\n¿Tu número de contacto es *${currentTel}*?`,
          [
            { id:'tel_si', title:'✅ Sí, es correcto' },
            { id:'tel_no', title:'❌ No, corregir' }
          ]
        );
        return;
      }

      // EMAIL
      case FLOW.EMAIL: {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(message.trim())) {
          await sendText(phone, '⚠️ El correo no parece válido. Por favor ingresa un correo electrónico válido (ej: nombre@email.com):');
          return;
        }
        data.email = message.trim().toLowerCase();
        await push(`Email: ${data.email}`);
        await sendText(phone, `📧 Correo registrado: ${data.email}\n\nPara orientarte mejor, ¿qué te gustaría lograr con tu inversión?`);
        await updateConv(conv.id, FLOW.OBJETIVO, data, history);
        setTimeout(() => sendButtons(phone,
          '¿Cuál es tu prioridad principal?',
          [
            { id:'obj_rendimientos', title:'📈 Generar rendimien' },
            { id:'obj_proteger',     title:'🛡️ Proteger capital'  },
            { id:'obj_diversificar', title:'🔄 Diversificar'       }
          ]
        ), 700);
        return;
      }

      // OBJETIVO
      case FLOW.OBJETIVO: {
        const map = {
          obj_rendimientos: 'Generar rendimientos',
          obj_proteger:     'Proteger mi capital',
          obj_diversificar: 'Diversificar inversiones'
        };
        data.objetivo = map[message] || message;
        await updateConv(conv.id, FLOW.CAPITAL, data, history);
        await sendList(phone,
          'Para validar qué esquemas se ajustan mejor a tu perfil, ¿en qué rango aproximado te gustaría invertir?',
          'Ver rangos 💰',
          [{ title: 'Selecciona tu rango', rows: [
            { id:'cap_100_300', title:'$100,000 - $300,000', description:'Inversión inicial'  },
            { id:'cap_300_500', title:'$300,000 - $500,000', description:'Inversión media'    },
            { id:'cap_500_1m',  title:'$500,000 - $1,000,000', description:'Inversión alta'   },
            { id:'cap_1m_plus', title:'$1,000,000+',            description:'Inversión premium'}
          ]}]
        );
        return;
      }

      // CAPITAL
      case FLOW.CAPITAL: {
        const map = {
          cap_100_300: '$100,000 - $300,000',
          cap_300_500: '$300,000 - $500,000',
          cap_500_1m:  '$500,000 - $1,000,000',
          cap_1m_plus: '$1,000,000+'
        };
        data.capital = map[message] || message;
        await updateConv(conv.id, FLOW.EXPERIENCIA, data, history);
        await sendButtons(phone,
          'Gracias.\n\n¿Has invertido anteriormente o sería tu primera experiencia?',
          [
            { id:'exp_si', title:'✅ Tengo experiencia' },
            { id:'exp_no', title:'🌱 Es mi primera vez' }
          ]
        );
        return;
      }

      // EXPERIENCIA
      case FLOW.EXPERIENCIA: {
        const map = { exp_si:'Sí, tiene experiencia', exp_no:'Primera vez' };
        data.experiencia = map[message] || message;
        const reply = `Con base en lo que me comentas, considero que podemos presentarte una opción interesante y alineada a tu perfil.\n\nLo ideal sería revisarlo en una llamada para explicarte el esquema con mayor claridad y resolver cualquier duda.`;
        await push(reply);
        await sendText(phone, reply);

        // Mostrar calendario semanal interactivo
        const nextAdv = await peekNextAdvisor();
        const availableDays = await getAvailableDays(nextAdv.name);
        if (availableDays.length > 0) {
          await sendList(phone,
            '¿Qué día te queda mejor para agendar tu llamada?',
            'Seleccionar día 📅',
            [{ title: 'Días disponibles', rows: availableDays.map(d => ({
              id: d.id, title: d.dayName, description: d.fullDate
            }))}]
          );
        } else {
          await sendText(phone, 'Lo sentimos, no hay días disponibles en los próximos días. Por favor contáctanos directamente.');
        }
        await updateConv(conv.id, FLOW.VALIDACION, data, history);
        return;
      }

      // VALIDACIÓN (recibe selección de día del calendario)
      case FLOW.VALIDACION: {
        // Detectar selección de día desde lista interactiva (day_YYYY-MM-DD)
        const dayMatch = message.match(/^day_(\d{4}-\d{2}-\d{2})$/);
        let preferredDate = null;
        let preferredDay = null;

        if (dayMatch) {
          preferredDate = dayMatch[1];
        } else {
          // Fallback: parsear día de texto libre
          const dayMap = {
            'lunes': 1, 'martes': 2, 'miercoles': 3, 'miércoles': 3,
            'jueves': 4, 'viernes': 5, 'sabado': 6, 'sábado': 6, 'domingo': 0
          };
          const msgLower = message.toLowerCase();
          for (const [name, num] of Object.entries(dayMap)) {
            if (msgLower.includes(name)) { preferredDay = num; break; }
          }
        }

        data.fecha_preferida = message;
        const nextAdvisor = await peekNextAdvisor();
        let slots = await getSlots(nextAdvisor.name, preferredDay, preferredDate);

        // Si no hay slots para el día pedido, mostrar calendario de días de nuevo
        if (slots.length === 0) {
          const availableDays = await getAvailableDays(nextAdvisor.name);
          if (availableDays.length > 0) {
            await sendText(phone, '⚠️ No hay horarios disponibles para ese día. Selecciona otro día:');
            await sendList(phone,
              'Elige otro día para tu llamada:',
              'Seleccionar día 📅',
              [{ title: 'Días disponibles', rows: availableDays.map(d => ({
                id: d.id, title: d.dayName, description: d.fullDate
              }))}]
            );
          } else {
            await sendText(phone, 'Lo sentimos, no hay horarios disponibles en los próximos días. Por favor contáctanos directamente.');
          }
          return;
        }

        data.availableSlots = slots;
        await updateConv(conv.id, FLOW.AGENDAR, data, history);
        await sendList(phone,
          '📅 Estos son los horarios disponibles:',
          'Ver horarios 🕐',
          [{ title: 'Horarios disponibles', rows: slots.map((s, i) => ({
            id:          `slot_${i}`,
            title:       s.time,
            description: s.date
          }))}]
        );
        return;
      }

      // AGENDAR CITA
      case FLOW.AGENDAR: {
        const m = message.match(/^slot_(\d+)$/);
        const idx  = m ? parseInt(m[1]) : parseInt(message) - 1;
        const slot = data.availableSlots?.[idx];

        if (!slot) {
          await sendText(phone, 'Por favor selecciona una opción válida de la lista. 😊');
          return;
        }

        // Validación en tiempo real: verificar que el slot no esté lleno
        const capacityCheck = await pool.query(
          `SELECT COUNT(*) as total FROM appointments
           WHERE start_time = $1 AND status != 'cancelled'`,
          [slot.startTime]
        );
        if (parseInt(capacityCheck.rows[0].total) >= 2) {
          const nextAdv = await peekNextAdvisor();
          const freshSlots = await getSlots(nextAdv.name);
          if (freshSlots.length > 0) {
            data.availableSlots = freshSlots;
            await updateConv(conv.id, FLOW.AGENDAR, data, history);
            await sendText(phone, '⚠️ Ese horario ya no está disponible. Te muestro los horarios actualizados:');
            await sendList(phone, '📅 Horarios disponibles:', 'Ver horarios 📅',
              [{ title: 'Horarios disponibles', rows: freshSlots.map((s, i) => ({
                id: `slot_${i}`, title: s.time, description: s.date
              }))}]
            );
          } else {
            await sendText(phone, 'Lo sentimos, no hay horarios disponibles en este momento. Por favor contáctanos directamente.');
          }
          return;
        }

        data.appointment = slot;
        const advisor    = await assignAdvisor();
        data.advisor     = advisor;

        // Obtener ID del asesor en DB
        const advisorDbId = await getAdvisorDbId(advisor.name);

        // Guardar cita con advisor_id y confirmar automáticamente
        await saveAppointment(conv.id, phone, slot.startTime, slot.endTime, data, advisorDbId);
        await pool.query(
          "UPDATE appointments SET status='confirmed', updated_at=CURRENT_TIMESTAMP WHERE id = (SELECT id FROM appointments WHERE phone=$1 AND status='scheduled' ORDER BY created_at DESC LIMIT 1)",
          [phone]
        );

        // Google Calendar
        await addToGoogleCalendar(data, slot, advisor, phone);

        // Info de la cita al cliente
        const confirmInfo = `Perfecto, muchas gracias ${data.nombre}.\n\n📅 *Cita registrada*\nFecha: ${slot.date}\nHora: ${slot.time}`;
        await push(confirmInfo);
        await sendText(phone, confirmInfo);

        // Foto del asesor + mensaje de despedida
        const caption = `El asesor *${advisor.name}* se pondrá en contacto contigo en el horario que indicaste.\n\nRecibirás un recordatorio 36 horas antes.`;
        await sendImage(phone, advisor.image_url, caption);
        await saveMsg(conv.id, phone, 'bot', `[Imagen asesor enviada]`);

        // Vincular conversación con el asesor asignado (para el dashboard por rol)
        if (advisorDbId) {
          await pool.query('UPDATE conversations SET advisor_id=$1 WHERE id=$2', [advisorDbId, conv.id]);
        }

        // Marcar etapa como completada (mantener status='active' para permitir cancelar/cambio)
        await updateConv(conv.id, FLOW.COMPLETED, data, history);

        // === NOTIFICACIONES ===
        // 1. WhatsApp directo al admin (siempre)
        await notifyAdmin(
          `🎉 *NUEVA CITA CONFIRMADA*\n\n👤 ${data.nombre}\n📱 ${phone}\n📞 Tel: ${data.telefono_contacto || '-'}\n📧 ${data.email || '-'}\n📍 ${data.estado || '-'}\n📅 ${slot.date}\n🕐 ${slot.time}\n💰 ${data.capital}\n🎯 ${data.objetivo}\n👨‍💼 ${advisor.name}`
        );
        // 2. WhatsApp + Email al asesor asignado
        const dayAppts = advisorDbId ? await getAppointmentsForDay(slot.startTime, advisorDbId) : [];
        try {
          await notifyAdvisor(advisor, slot, data, phone, dayAppts);
        } catch (e) { console.error('❌ notifyAdvisor falló:', e.message); }
        // 3. Email al admin (con vista de todas las citas del día)
        const allDayAppts = await getAllAppointmentsForDay(slot.startTime);
        try {
          await notifyAdminEmail(advisor, slot, data, phone, allDayAppts);
        } catch (e) { console.error('❌ notifyAdminEmail falló:', e.message); }

        // Opciones post-confirmación
        const postConfirmMsg = `Si deseas cancelar tu cita, escribe *CANCELAR*. Si prefieres reprogramarla para otro día, escribe *CAMBIO*.`;
        await push(postConfirmMsg);
        await sendText(phone, postConfirmMsg);
        return;
      }

      // CONFIRMAR CITA
      case FLOW.CONFIRMAR: {
        const msgConfirm = message.toLowerCase().trim();

        if (msgConfirm.includes('confirmo') || msgConfirm.includes('confirmar') || msgConfirm === 'si' || msgConfirm === 'sí') {
          // Confirmar la cita en DB
          await pool.query(
            "UPDATE appointments SET status='confirmed', updated_at=CURRENT_TIMESTAMP WHERE id = (SELECT id FROM appointments WHERE phone=$1 AND status='scheduled' ORDER BY created_at DESC LIMIT 1)",
            [phone]
          );

          await pool.query(
            "UPDATE conversations SET status='completed', completed_at=CURRENT_TIMESTAMP WHERE id=$1",
            [conv.id]
          );
          await updateConv(conv.id, FLOW.COMPLETED, data, history);

          const slot = data.appointment;
          const advisor = data.advisor;

          await push('¡Cita confirmada!');
          await sendText(phone, `✅ *¡Cita confirmada!*\n\n📅 ${slot.date}\n🕐 ${slot.time}\n👨‍💼 ${advisor.name}\n\n¡Que tengas un excelente día! 🌟`);

          // === NOTIFICACIONES ===
          await notifyAdmin(
            `🎉 *CITA CONFIRMADA*\n\n👤 ${data.nombre}\n📱 ${phone}\n📅 ${slot.date}\n🕐 ${slot.time}\n👨‍💼 ${advisor.name}`
          );
          const advisorDbId = await getAdvisorDbId(advisor.name);
          const dayAppts = advisorDbId ? await getAppointmentsForDay(slot.startTime, advisorDbId) : [];
          try { await notifyAdvisor(advisor, slot, data, phone, dayAppts); } catch (e) { console.error('❌ notifyAdvisor:', e.message); }
          const allDayAppts = await getAllAppointmentsForDay(slot.startTime);
          try { await notifyAdminEmail(advisor, slot, data, phone, allDayAppts); } catch (e) { console.error('❌ notifyAdminEmail:', e.message); }
        } else {
          await sendText(phone, 'Si deseas cancelar tu cita, escribe *CANCELAR*. Si prefieres reprogramarla para otro día, escribe *CAMBIO*.');
        }
        return;
      }

      // CONVERSACIÓN COMPLETADA
      case FLOW.COMPLETED: {
        const reply = `¡Hola de nuevo ${data.nombre || ''}! 👋\n\nYa tienes una cita agendada con nosotros.\n\nSi deseas *cancelar* o *reagendar* tu cita, escríbelo.\nPara agendar otra cita, escribe "reiniciar".`;
        await sendText(phone, reply);
        return;
      }

      // SOLICITUD Y RECEPCIÓN DE DOCUMENTOS (INE, DOMICILIO, CSF)
      case FLOW.SOLICITAR_DOCUMENTOS: {
        const docsStep  = data.docs_step  || 1;
        const docsRec   = data.docs_recibidos || {};
        const esDocumento = message === '__DOCUMENTO__' || message === '__IMAGEN__';

        if (esDocumento) {
          const mediaRef = mediaId || 'recibido';

          if (docsStep === 1) {
            // INE recibido — pedir Domicilio
            docsRec.ine      = mediaRef;
            data.docs_step   = 2;
            data.docs_recibidos = docsRec;
            await updateConv(conv.id, FLOW.SOLICITAR_DOCUMENTOS, data, history);
            const msg2 = `✅ *INE recibido correctamente.* 👍\n\nAhora por favor envía tu *Comprobante de Domicilio* (no mayor a 3 meses).`;
            await push(msg2);
            await sendText(phone, msg2);

          } else if (docsStep === 2) {
            // Domicilio recibido — pedir CSF
            docsRec.domicilio   = mediaRef;
            data.docs_step      = 3;
            data.docs_recibidos = docsRec;
            await updateConv(conv.id, FLOW.SOLICITAR_DOCUMENTOS, data, history);
            const msg3 = `✅ *Comprobante de Domicilio recibido.* 👍\n\nPor último, envía tu *Constancia de Situación Fiscal (CSF)* del SAT.`;
            await push(msg3);
            await sendText(phone, msg3);

          } else if (docsStep === 3) {
            // CSF recibido — documentos completos, generar contrato
            docsRec.csf              = mediaRef;
            data.docs_step           = 4;
            data.docs_recibidos      = docsRec;
            data.docs_completados_at = new Date().toISOString();
            await updateConv(conv.id, FLOW.COMPLETED, data, history);

            // Confirmar al cliente
            const msgCompleto = `✅ *¡Documentos completos!*\n\n📁 Hemos recibido correctamente:\n✔️ INE\n✔️ Comprobante de Domicilio\n✔️ CSF\n\nA continuación te enviamos tu *contrato de servicio*:`;
            await push(msgCompleto);
            await sendText(phone, msgCompleto);

            // Generar y enviar contrato
            const contrato = generateContract(data, phone);
            await push('[Contrato enviado]');
            await sendText(phone, contrato);

            // Guardar docs en appointments
            await pool.query(
              `UPDATE appointments
               SET docs_completados=true,
                   data = data || $1::jsonb,
                   updated_at=CURRENT_TIMESTAMP
               WHERE id = (
                 SELECT id FROM appointments
                 WHERE phone=$2 AND status IN ('scheduled','confirmed')
                 ORDER BY created_at DESC LIMIT 1
               )`,
              [
                JSON.stringify({
                  docs_recibidos:      docsRec,
                  docs_completados_at: data.docs_completados_at
                }),
                phone
              ]
            );

            // Notificar admin
            const notifAdmin = `📋 *DOCUMENTOS COMPLETOS — ADVANCE*\n\n👤 Cliente: *${data.nombre || phone}*\n📱 ${phone}\n\n✔️ INE\n✔️ Comprobante de Domicilio\n✔️ CSF\n\n📄 Contrato generado y enviado al cliente.`;
            await notifyAdmin(notifAdmin);

            // Notificar asesor asignado
            if (data.advisor?.phone) {
              const advisorPhone = normalizePhone(data.advisor.phone);
              await sendText(advisorPhone, `🔔 *ADVANCE — Documentos de cliente listos*\n\n👤 ${data.nombre || phone} (${phone}) ha enviado todos sus documentos.\n\nEl contrato fue generado automáticamente y enviado al cliente.\n\n✔️ INE  ✔️ Domicilio  ✔️ CSF`);
            }

          } else {
            // docsStep >= 4 — ya completo
            await sendText(phone, `Ya recibimos todos tus documentos. ${data.advisor?.name || 'Tu asesor'} se pondrá en contacto contigo pronto. 🌟`);
          }

        } else {
          // El cliente envió texto en vez de un documento
          const docsPendientes = ['INE', 'Comprobante de Domicilio', 'CSF'];
          const docActual      = docsPendientes[(docsStep || 1) - 1] || 'el documento';
          const msgTexto = `📎 Para continuar necesito que envíes *${docActual}* como archivo adjunto o imagen directamente en este chat.\n\n_Envía el archivo y yo lo recibiré automáticamente._`;
          await push(msgTexto);
          await sendText(phone, msgTexto);
        }
        return;
      }

      default:
        await sendText(phone, 'Gracias por tu mensaje. Escribe "Hola" para comenzar de nuevo. 😊');
    }

  } catch (e) {
    console.error('❌ processMessage:', e);
  }
}

// ============================================
// GOOGLE CALENDAR (con OAuth2 + auto-refresh)
// ============================================
const { google } = require('googleapis');

// Estado de Google Calendar
let googleCalendarStatus = { connected: false, lastError: null, lastCheck: null };

function getGoogleOAuth2Client() {
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || `https://${process.env.RAILWAY_PUBLIC_DOMAIN || 'localhost:3000'}/oauth2callback`;
  const oAuth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );
  return oAuth2Client;
}

function getGoogleAuth() {
  const oAuth2Client = getGoogleOAuth2Client();
  oAuth2Client.setCredentials({
    access_token:  process.env.GOOGLE_ACCESS_TOKEN,
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
  });
  oAuth2Client.on('tokens', (tokens) => {
    if (tokens.access_token) {
      process.env.GOOGLE_ACCESS_TOKEN = tokens.access_token;
      console.log('🔄 Google Calendar access_token renovado automáticamente');
    }
    if (tokens.refresh_token) {
      process.env.GOOGLE_REFRESH_TOKEN = tokens.refresh_token;
      console.log('🔄 Google Calendar refresh_token actualizado (guardar en Railway!)');
      console.log(`📋 Nuevo GOOGLE_REFRESH_TOKEN: ${tokens.refresh_token}`);
    }
  });
  return oAuth2Client;
}

async function checkGoogleCalendarConnection() {
  try {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_REFRESH_TOKEN) {
      googleCalendarStatus = { connected: false, lastError: 'No configurado (faltan GOOGLE_CLIENT_ID o GOOGLE_REFRESH_TOKEN)', lastCheck: new Date().toISOString() };
      return false;
    }
    const auth = getGoogleAuth();
    // Forzar refresh del access_token para verificar que el refresh_token es válido
    await auth.getAccessToken();
    googleCalendarStatus = { connected: true, lastError: null, lastCheck: new Date().toISOString() };
    console.log('✅ Google Calendar conexión verificada');
    return true;
  } catch (e) {
    const errMsg = e.response?.data?.error_description || e.response?.data?.error || e.message || 'Error desconocido';
    googleCalendarStatus = { connected: false, lastError: String(errMsg), lastCheck: new Date().toISOString() };
    if (String(errMsg).includes('invalid_grant') || String(errMsg).includes('Token has been expired or revoked')) {
      console.error('❌ Google Calendar: refresh_token expirado o revocado. Necesitas re-autenticar.');
      console.error('   → Ve a /api/google/auth-url (como admin) para obtener el link de re-autenticación');
    } else {
      console.error('❌ Google Calendar error de conexión:', errMsg);
    }
    return false;
  }
}

async function addToGoogleCalendar(data, slot, advisor, phone) {
  try {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_REFRESH_TOKEN) {
      console.log('⚠️  Google Calendar no configurado aún');
      return;
    }

    const auth     = getGoogleAuth();
    const calendar = google.calendar({ version: 'v3', auth });

    const event = {
      summary:     `📅 Cita ADVANCE — ${data.nombre}`,
      description: [
        `👤 Cliente:  ${data.nombre}`,
        `📱 Teléfono: ${phone}`,
        `💰 Capital:  ${data.capital}`,
        `🎯 Objetivo: ${data.objetivo}`,
        `👨‍💼 Asesor:   ${advisor.name}`,
        `📞 Tel. Asesor: ${advisor.phone}`
      ].join('\n'),
      start: { dateTime: slot.startTime, timeZone: 'America/Mexico_City' },
      end:   { dateTime: slot.endTime,   timeZone: 'America/Mexico_City' },
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'email', minutes: 24 * 60 },
          { method: 'popup', minutes: 60 }
        ]
      }
    };

    const res = await calendar.events.insert({
      calendarId:   process.env.GOOGLE_CALENDAR_ID || 'admin@example.com',
      resource:     event,
      sendUpdates:  'all'
    });

    googleCalendarStatus = { connected: true, lastError: null, lastCheck: new Date().toISOString() };
    console.log('✅ Google Calendar evento creado:', res.data.htmlLink);
    return res.data;
  } catch (e) {
    const errMsg = e.response?.data?.error?.message || e.response?.data?.error_description || e.message;
    googleCalendarStatus = { connected: false, lastError: errMsg, lastCheck: new Date().toISOString() };

    if (errMsg.includes('invalid_grant') || errMsg.includes('Token has been expired or revoked')) {
      console.error('❌ Google Calendar: refresh_token expirado. Necesitas re-autenticar.');
      console.error('   → Usa el botón "Reconectar Google Calendar" en el dashboard (admin)');
    } else {
      console.error('⚠️  Google Calendar error:', errMsg);
    }
  }
}

// ============================================
// TAREA 2: NOTIFICAR AL ASESOR (WhatsApp + Email)
// ============================================
async function notifyAdvisor(advisor, slot, clientData, clientPhone, dayAppointments) {
  try {
    // 1. WhatsApp al asesor
    const advisorPhoneClean = advisor.phone.replace(/[\s\+\-]/g, '');
    const waMsg = `🔔 *Nueva cita registrada — ADVANCE*
━━━━━━━━━━━━━━━━━━━━
👤 Cliente: *${clientData.nombre}*
📱 WhatsApp: ${clientPhone}
📞 Tel. contacto: ${clientData.telefono_contacto || '-'}
📧 Email: ${clientData.email || '-'}
📍 Estado: ${clientData.estado || '-'}
📅 Fecha: ${slot.date}
🕐 Hora: ${slot.time}
💰 Capital: ${clientData.capital}
🎯 Objetivo: ${clientData.objetivo}
🏷️ Tipo interés: ${clientData.tipo_interes || 'No detectado'}
━━━━━━━━━━━━━━━━━━━━
_ADVANCE Inversiones_`;

    console.log(`📤 WhatsApp asesor → ${advisor.name} (${advisorPhoneClean})`);
    const waSent = await sendText(advisorPhoneClean, waMsg);
    console.log(`${waSent ? '✅' : '❌'} WhatsApp asesor ${advisor.name}: ${waSent ? 'enviado' : 'falló'}`);

    // WhatsApp al admin (copia de todas las citas)
    console.log(`📤 WhatsApp admin (copia) → ${ADMIN_PHONE} (len:${ADMIN_PHONE.length})`);
    try {
      await sendText(ADMIN_PHONE, waMsg);
    } catch (adminErr) {
      console.error(`⚠️ WhatsApp admin copia falló (no crítico): ${adminErr.message}`);
    }

    // 2. Email al asesor asignado
    if (!process.env.SENDGRID_API_KEY) {
      console.log('⚠️  SENDGRID_API_KEY no configurado, omitiendo email al asesor');
      return;
    }

    console.log(`📧 Enviando email a ${advisor.name} (${advisor.email})...`);
    const dayStr = slot.date;

    // Construir tabla de citas del día
    let citasDelDiaRows = '';
    if (dayAppointments.length > 0) {
      dayAppointments.forEach(apt => {
        const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
        const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', { hour:'2-digit', minute:'2-digit', hour12: false, timeZone: 'America/Mexico_City' });
        citasDelDiaRows += `
          <tr>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${hora}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.nombre || apt.client_name || '-'}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${apt.phone}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.objetivo || '-'}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#D4AF37">${d.capital || '-'}</td>
          </tr>`;
      });
    } else {
      citasDelDiaRows = `<tr><td colspan="5" style="padding:12px;text-align:center;color:#8B9299">Esta es la primera cita del día</td></tr>`;
    }

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
    <style>
      *{margin:0;padding:0;box-sizing:border-box}
      body{font-family:Arial,sans-serif;background:#f0f0f0;padding:30px}
      .wrap{max-width:650px;margin:auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 30px rgba(0,0,0,.1)}
      .head{background:linear-gradient(135deg,#0A1929,#1E3A5F);padding:40px;text-align:center}
      .head h1{color:#D4AF37;font-size:28px;letter-spacing:4px}
      .head p{color:#8B9299;margin-top:8px;font-size:12px;text-transform:uppercase;letter-spacing:2px}
      .body{padding:36px;background:#0A1929}
      .card{background:#132F4C;border-radius:12px;padding:24px;margin-bottom:24px;border-left:4px solid #D4AF37}
      .card h3{color:#D4AF37;font-size:14px;letter-spacing:2px;text-transform:uppercase;margin-bottom:16px}
      .row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid rgba(212,175,55,.1)}
      .row:last-child{border-bottom:none}
      .lbl{color:#8B9299;font-size:13px}
      .val{color:#F8F6F0;font-size:13px;font-weight:600}
      table{width:100%;border-collapse:collapse}
      th{background:#1E3A5F;color:#D4AF37;padding:10px;text-align:left;font-size:12px;letter-spacing:1px;text-transform:uppercase}
      .foot{text-align:center;padding:20px;background:#071320;color:#8B9299;font-size:11px}
    </style></head><body>
    <div class="wrap">
      <div class="head">
        <h1>ADVANCE</h1>
        <p>Nueva Cita Registrada</p>
      </div>
      <div class="body">
        <div class="card">
          <h3>📋 Detalle de la Nueva Cita</h3>
          <div class="row"><span class="lbl">Cliente</span><span class="val">${clientData.nombre}</span></div>
          <div class="row"><span class="lbl">WhatsApp</span><span class="val">${clientPhone}</span></div>
          <div class="row"><span class="lbl">Tel. Contacto</span><span class="val">${clientData.telefono_contacto || '-'}</span></div>
          <div class="row"><span class="lbl">Email</span><span class="val">${clientData.email || '-'}</span></div>
          <div class="row"><span class="lbl">Estado</span><span class="val">${clientData.estado || '-'}</span></div>
          <div class="row"><span class="lbl">Fecha</span><span class="val">${slot.date}</span></div>
          <div class="row"><span class="lbl">Hora</span><span class="val">${slot.time}</span></div>
          <div class="row"><span class="lbl">Capital</span><span class="val">${clientData.capital}</span></div>
          <div class="row"><span class="lbl">Objetivo</span><span class="val">${clientData.objetivo}</span></div>
          <div class="row"><span class="lbl">Experiencia</span><span class="val">${clientData.experiencia || '-'}</span></div>
          <div class="row"><span class="lbl">Tipo Interés</span><span class="val">${clientData.tipo_interes || 'No detectado'}</span></div>
        </div>
        <div class="card">
          <h3>📅 Agenda Completa — ${dayStr}</h3>
          <table>
            <tr>
              <th>Hora</th>
              <th>Cliente</th>
              <th>Teléfono</th>
              <th>Objetivo</th>
              <th>Capital</th>
            </tr>
            ${citasDelDiaRows}
          </table>
        </div>
      </div>
      <div class="foot">ADVANCE Inversiones · ${new Date().toLocaleString('es-MX')} · Notificación automática</div>
    </div></body></html>`;

    const emailMsg = {
      to: advisor.email,
      from: { email: process.env.EMAIL_USER || 'admin@example.com', name: 'ADVANCE Bot' },
      subject: `📅 Nueva cita — ${clientData.nombre} | ${slot.date}`,
      html
    };

    await sgMail.send(emailMsg);
    console.log(`✅ Email enviado a ${advisor.name} (${advisor.email})`);
  } catch (e) {
    console.error('❌ notifyAdvisor error:', JSON.stringify(e.response?.body) || e.message);
  }
}

// ============================================
// NOTIFICACION AL ADMIN POR EMAIL (nueva cita)
// ============================================
async function notifyAdminEmail(advisor, slot, clientData, clientPhone, allDayAppts) {
  if (!process.env.SENDGRID_API_KEY) return;
  try {
    let tableRows = '';
    if (allDayAppts.length > 0) {
      allDayAppts.forEach(apt => {
        const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
        const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', {
          hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City'
        });
        const isNew = apt.phone === clientPhone &&
          new Date(apt.start_time).toISOString() === new Date(slot.startTime).toISOString();
        const rowStyle = isNew
          ? 'background:rgba(212,175,55,.12);'
          : '';
        tableRows += `
          <tr style="${rowStyle}">
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#D4AF37;font-weight:bold">${hora}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.nombre || apt.client_name || '-'}${isNew ? ' <span style="color:#D4AF37;font-size:11px">★ NUEVO</span>' : ''}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${apt.phone}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#8B9299">${apt.adv_name || advisor.name}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.objetivo || '-'}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.capital || '-'}</td>
          </tr>`;
      });
    } else {
      tableRows = `<tr><td colspan="6" style="padding:12px;text-align:center;color:#8B9299">Primera cita del día</td></tr>`;
    }

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
    <style>
      *{margin:0;padding:0;box-sizing:border-box}
      body{font-family:Arial,sans-serif;background:#f0f0f0;padding:30px}
      .wrap{max-width:720px;margin:auto;background:#0A1929;border-radius:16px;overflow:hidden;box-shadow:0 4px 30px rgba(0,0,0,.3)}
      .head{background:linear-gradient(135deg,#071320,#1E3A5F);padding:36px;text-align:center}
      .head h1{color:#D4AF37;font-size:26px;letter-spacing:4px}
      .head p{color:#8B9299;margin-top:8px;font-size:11px;text-transform:uppercase;letter-spacing:2px}
      .body{padding:32px}
      .card{background:#132F4C;border-radius:12px;padding:22px;margin-bottom:22px;border-left:4px solid #D4AF37}
      .card h3{color:#D4AF37;font-size:13px;letter-spacing:2px;text-transform:uppercase;margin-bottom:14px}
      .row{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid rgba(212,175,55,.1)}
      .row:last-child{border-bottom:none}
      .lbl{color:#8B9299;font-size:13px}
      .val{color:#F8F6F0;font-size:13px;font-weight:600}
      table{width:100%;border-collapse:collapse}
      th{background:#1E3A5F;color:#D4AF37;padding:10px;text-align:left;font-size:11px;letter-spacing:1px;text-transform:uppercase}
      .foot{text-align:center;padding:18px;background:#071320;color:#8B9299;font-size:11px}
    </style></head><body>
    <div class="wrap">
      <div class="head">
        <h1>ADVANCE</h1>
        <p>Nueva Cita Registrada — Vista Admin</p>
      </div>
      <div class="body">
        <div class="card">
          <h3>Detalle de la Nueva Cita</h3>
          <div class="row"><span class="lbl">Cliente</span><span class="val">${clientData.nombre}</span></div>
          <div class="row"><span class="lbl">WhatsApp</span><span class="val">${clientPhone}</span></div>
          <div class="row"><span class="lbl">Tel. Contacto</span><span class="val">${clientData.telefono_contacto || '-'}</span></div>
          <div class="row"><span class="lbl">Email</span><span class="val">${clientData.email || '-'}</span></div>
          <div class="row"><span class="lbl">Estado</span><span class="val">${clientData.estado || '-'}</span></div>
          <div class="row"><span class="lbl">Asesor</span><span class="val">${advisor.name}</span></div>
          <div class="row"><span class="lbl">Fecha</span><span class="val">${slot.date}</span></div>
          <div class="row"><span class="lbl">Hora</span><span class="val">${slot.time}</span></div>
          <div class="row"><span class="lbl">Capital</span><span class="val">${clientData.capital}</span></div>
          <div class="row"><span class="lbl">Objetivo</span><span class="val">${clientData.objetivo}</span></div>
          <div class="row"><span class="lbl">Tipo Interés</span><span class="val">${clientData.tipo_interes || 'No detectado'}</span></div>
        </div>
        <div class="card">
          <h3>Agenda Completa del Día — Todos los Asesores</h3>
          <table>
            <tr>
              <th>Hora</th><th>Cliente</th><th>Telefono</th><th>Asesor</th><th>Objetivo</th><th>Capital</th>
            </tr>
            ${tableRows}
          </table>
        </div>
      </div>
      <div class="foot">ADVANCE Inversiones &middot; ${new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })} &middot; Notificación automática</div>
    </div></body></html>`;

    await sgMail.send({
      to: ADMIN_EMAIL,
      from: { email: process.env.EMAIL_USER || 'admin@example.com', name: 'ADVANCE Bot' },
      subject: `Nueva cita: ${clientData.nombre} → ${advisor.name} | ${slot.date}`,
      html
    });
    console.log(`✅ Email admin enviado a ${ADMIN_EMAIL}`);
  } catch (e) {
    console.error('❌ notifyAdminEmail error:', JSON.stringify(e.response?.body) || e.message);
  }
}

// ============================================
// REPORTE POR EMAIL AL ADMIN (SendGrid)
// ============================================
async function sendDailyReport() {
  try {
    if (!process.env.SENDGRID_API_KEY) {
      console.log('⚠️  SendGrid no configurado');
      return;
    }

    const ayer = new Date(); ayer.setDate(ayer.getDate() - 1);

    const [total, completed, appts, allAppts] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM conversations WHERE created_at>=$1', [ayer]),
      pool.query("SELECT COUNT(*) FROM conversations WHERE status='completed' AND created_at>=$1", [ayer]),
      pool.query('SELECT COUNT(*) FROM appointments WHERE created_at>=$1', [ayer]),
      pool.query('SELECT data FROM appointments WHERE created_at>=$1', [ayer])
    ]);

    const t = parseInt(total.rows[0].count);
    const c = parseInt(completed.rows[0].count);
    const a = parseInt(appts.rows[0].count);
    const rate = t > 0 ? ((c/t)*100).toFixed(1) : 0;

    let advisor1Count = 0, advisor2Count = 0;
    allAppts.rows.forEach(r => {
      const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      if (d?.advisor?.name === ADVISORS.ADVISOR_1.name) advisor1Count++;
      if (d?.advisor?.name === ADVISORS.ADVISOR_2.name) advisor2Count++;
    });

    const hoy = new Date().toLocaleDateString('es-MX', { weekday:'long', year:'numeric', month:'long', day:'numeric' });

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
    <style>
      *{margin:0;padding:0;box-sizing:border-box}
      body{font-family:Arial,sans-serif;background:#f0f0f0;padding:30px}
      .wrap{max-width:600px;margin:auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 30px rgba(0,0,0,.1)}
      .head{background:linear-gradient(135deg,#0A1929,#1E3A5F);padding:40px;text-align:center}
      .head h1{color:#D4AF37;font-size:32px;letter-spacing:5px}
      .head p{color:#8B9299;margin-top:8px;font-size:12px;text-transform:uppercase;letter-spacing:2px}
      .body{padding:40px}
      .date{text-align:center;color:#888;font-size:13px;margin-bottom:28px}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:28px}
      .box{background:#f8f8f8;border-radius:10px;padding:20px;text-align:center;border-left:4px solid #D4AF37}
      .num{font-size:38px;font-weight:bold;color:#D4AF37}
      .lbl{font-size:11px;color:#888;text-transform:uppercase;letter-spacing:1px;margin-top:6px}
      .adv{background:#0A1929;border-radius:10px;padding:24px}
      .adv h3{color:#D4AF37;margin-bottom:14px;font-size:15px}
      .arow{display:flex;justify-content:space-between;align-items:center;color:#F8F6F0;padding:11px 0;border-bottom:1px solid rgba(212,175,55,.15)}
      .arow:last-child{border-bottom:none}
      .anum{color:#D4AF37;font-size:20px;font-weight:bold}
      .foot{text-align:center;padding:20px;color:#bbb;font-size:11px}
    </style></head><body>
    <div class="wrap">
      <div class="head"><h1>ADVANCE</h1><p>Reporte Diario Automático</p></div>
      <div class="body">
        <div class="date">${hoy}</div>
        <div class="grid">
          <div class="box"><div class="num">${t}</div><div class="lbl">Nuevos Clientes</div></div>
          <div class="box"><div class="num">${c}</div><div class="lbl">Conversiones</div></div>
          <div class="box"><div class="num">${a}</div><div class="lbl">Citas Agendadas</div></div>
          <div class="box"><div class="num">${rate}%</div><div class="lbl">Tasa de Conversión</div></div>
        </div>
        <div class="adv">
          <h3>👥 Desempeño por Asesor</h3>
          <div class="arow"><span>${ADVISORS.ADVISOR_1.name}</span><span class="anum">${advisor1Count} citas</span></div>
          <div class="arow"><span>${ADVISORS.ADVISOR_2.name}</span><span class="anum">${advisor2Count} citas</span></div>
        </div>
      </div>
      <div class="foot">ADVANCE Inversiones · Reporte generado automáticamente · ${new Date().toLocaleTimeString('es-MX')}</div>
    </div></body></html>`;

    const adminEmails = (process.env.ADMIN_EMAIL || 'admin@example.com')
      .split(',')
      .map(email => email.trim())
      .filter(email => email.length > 0);

    for (const toEmail of adminEmails) {
      await sgMail.send({
        to: toEmail,
        from: { email: process.env.EMAIL_USER || 'admin@example.com', name: 'ADVANCE Bot' },
        subject: `📊 Reporte Diario ADVANCE — ${hoy}`,
        html
      });
      console.log(`✅ Reporte enviado a: ${toEmail}`);
    }

    console.log(`✅ Reporte diario enviado a ${adminEmails.length} destinatarios (SendGrid)`);
  } catch (e) {
    console.error('❌ Reporte email:', e.message);
    if (e.response) console.error('❌ SendGrid error details:', e.response.body);
  }
}

// Disparo automático: todos los días 6:00 PM
cron.schedule('0 18 * * *', sendDailyReport, { timezone:'America/Mexico_City' });

// ============================================
// REPORTE POR WHATSAPP AL ADMIN
// ============================================
async function sendWhatsAppReport() {
  try {
    const ayer = new Date(); ayer.setDate(ayer.getDate() - 1);

    const [total, completed, appts, allAppts] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM conversations WHERE created_at>=$1', [ayer]),
      pool.query("SELECT COUNT(*) FROM conversations WHERE status='completed' AND created_at>=$1", [ayer]),
      pool.query('SELECT COUNT(*) FROM appointments WHERE created_at>=$1', [ayer]),
      pool.query('SELECT data FROM appointments WHERE created_at>=$1', [ayer])
    ]);

    const t = parseInt(total.rows[0].count);
    const c = parseInt(completed.rows[0].count);
    const a = parseInt(appts.rows[0].count);
    const rate = t > 0 ? ((c/t)*100).toFixed(1) : 0;

    let adv1Count = 0, adv2Count = 0;
    allAppts.rows.forEach(r => {
      const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      if (d?.advisor?.name === ADVISORS.ADVISOR_1.name) adv1Count++;
      if (d?.advisor?.name === ADVISORS.ADVISOR_2.name) adv2Count++;
    });

    const hoy = new Date().toLocaleDateString('es-MX', { weekday:'long', year:'numeric', month:'long', day:'numeric' });

    const mensaje = `📊 *REPORTE DIARIO ADVANCE*
━━━━━━━━━━━━━━━━━━━━
📅 ${hoy}

📈 *ESTADÍSTICAS DEL DÍA*
├ 👥 Nuevos Clientes: *${t}*
├ ✅ Conversiones: *${c}*
├ 📅 Citas Agendadas: *${a}*
└ 📊 Tasa Conversión: *${rate}%*

👨‍💼 *DESEMPEÑO POR ASESOR*
├ ${ADVISORS.ADVISOR_1.name}: *${adv1Count} citas*
└ ${ADVISORS.ADVISOR_2.name}: *${adv2Count} citas*

━━━━━━━━━━━━━━━━━━━━
_Reporte generado automáticamente_
_ADVANCE Inversiones_`;

    const reportPhones = (process.env.REPORT_PHONES || '').split(',').map(p => p.trim()).filter(p => p.length > 0);

    if (reportPhones.length === 0) {
      console.log('⚠️ No hay números configurados para reporte WhatsApp (REPORT_PHONES)');
      return;
    }

    for (const phone of reportPhones) {
      const cleanPhone = phone.replace(/[\s\+\-]/g, '');
      const sent = await sendText(cleanPhone, mensaje);
      if (sent) console.log(`✅ Reporte WhatsApp enviado a: ${phone}`);
      else console.log(`❌ Error enviando reporte WhatsApp a: ${phone}`);
    }

    console.log(`✅ Reporte WhatsApp enviado a ${reportPhones.length} números`);
  } catch (e) {
    console.error('❌ Reporte WhatsApp:', e.message);
  }
}

// Disparo automático WhatsApp: 6:30 PM
cron.schedule('30 18 * * *', sendWhatsAppReport, { timezone:'America/Mexico_City' });

// ============================================
// TAREA 3: REPORTE DE ANTICIPACIÓN 24H (08:00 AM)
// ============================================
async function sendAdvanceReport() {
  try {
    console.log('📋 Ejecutando reporte de anticipación 24h...');

    // Calcular rango de mañana (en timezone Mexico_City)
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);

    // Usar fecha en formato YYYY-MM-DD para comparar con la DB
    const tomorrowStr = tomorrow.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }); // YYYY-MM-DD

    const r = await pool.query(
      `SELECT a.*, adv.name as adv_name, adv.phone as adv_phone, adv.email as adv_email, adv.id as adv_id
       FROM appointments a
       JOIN advisors adv ON a.advisor_id = adv.id
       WHERE DATE(a.start_time AT TIME ZONE 'America/Mexico_City') = $1
         AND a.status != 'cancelled'
       ORDER BY adv.id, a.start_time`,
      [tomorrowStr]
    );

    if (r.rows.length === 0) {
      console.log(`📋 No hay citas para mañana (${tomorrowStr})`);
      return;
    }

    // Agrupar por asesor
    const byAdvisor = {};
    r.rows.forEach(apt => {
      const key = apt.adv_id;
      if (!byAdvisor[key]) {
        byAdvisor[key] = {
          name: apt.adv_name,
          phone: apt.adv_phone,
          email: apt.adv_email,
          appointments: []
        };
      }
      byAdvisor[key].appointments.push(apt);
    });

    const tomorrowLabel = tomorrow.toLocaleDateString('es-MX', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      timeZone: 'America/Mexico_City'
    });

    // Enviar a cada asesor
    for (const adv of Object.values(byAdvisor)) {
      const appts = adv.appointments;
      const n = appts.length;

      // WhatsApp al asesor
      const advisorPhoneClean = adv.phone.replace(/[\s\+\-]/g, '');
      let listaWA = '';
      appts.forEach((apt, i) => {
        const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
        const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', {
          hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City'
        });
        listaWA += `\n${i+1}. *${hora}* — ${d.nombre || apt.client_name || '-'} (${d.capital || '-'})`;
      });

      const waMsg = `📋 *Reporte de Citas — Mañana*
━━━━━━━━━━━━━━━━━━━━
📅 ${tomorrowLabel}

Tienes *${n}* cita(s) programada(s):${listaWA}

━━━━━━━━━━━━━━━━━━━━
_ADVANCE Inversiones_`;

      await sendText(advisorPhoneClean, waMsg);
      console.log(`✅ Reporte 24h WhatsApp enviado a ${adv.name}`);

      // Email al asesor
      if (process.env.SENDGRID_API_KEY && adv.email) {
        let tableRows = '';
        appts.forEach(apt => {
          const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
          const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', {
            hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City'
          });
          tableRows += `
            <tr>
              <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#D4AF37;font-weight:bold">${hora}</td>
              <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.nombre || apt.client_name || '-'}</td>
              <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${apt.phone}</td>
              <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.objetivo || '-'}</td>
              <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.capital || '-'}</td>
            </tr>`;
        });

        const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
        <style>
          *{margin:0;padding:0;box-sizing:border-box}
          body{font-family:Arial,sans-serif;background:#f0f0f0;padding:30px}
          .wrap{max-width:680px;margin:auto;background:#0A1929;border-radius:16px;overflow:hidden;box-shadow:0 4px 30px rgba(0,0,0,.3)}
          .head{background:linear-gradient(135deg,#071320,#1E3A5F);padding:40px;text-align:center}
          .head h1{color:#D4AF37;font-size:28px;letter-spacing:4px}
          .head p{color:#8B9299;margin-top:8px;font-size:12px;text-transform:uppercase;letter-spacing:2px}
          .head .fecha{color:#F8F6F0;margin-top:12px;font-size:16px}
          .body{padding:36px}
          .intro{color:#F8F6F0;font-size:15px;margin-bottom:24px;line-height:1.6}
          .intro strong{color:#D4AF37}
          table{width:100%;border-collapse:collapse;border-radius:10px;overflow:hidden}
          th{background:#1E3A5F;color:#D4AF37;padding:12px;text-align:left;font-size:12px;letter-spacing:1px;text-transform:uppercase}
          tr:hover td{background:rgba(212,175,55,.05)}
          .foot{text-align:center;padding:20px;background:#071320;color:#8B9299;font-size:11px}
        </style></head><body>
        <div class="wrap">
          <div class="head">
            <h1>ADVANCE</h1>
            <p>Reporte de Citas — 24 Horas de Anticipación</p>
            <div class="fecha">📅 ${tomorrowLabel}</div>
          </div>
          <div class="body">
            <p class="intro">Hola <strong>${adv.name}</strong>, tienes <strong>${n}</strong> cita(s) programada(s) para mañana:</p>
            <table>
              <tr>
                <th>Hora</th>
                <th>Cliente</th>
                <th>Teléfono</th>
                <th>Objetivo</th>
                <th>Capital</th>
              </tr>
              ${tableRows}
            </table>
          </div>
          <div class="foot">ADVANCE Inversiones · Reporte automático · ${new Date().toLocaleString('es-MX')}</div>
        </div></body></html>`;

        await sgMail.send({
          to: adv.email,
          from: { email: process.env.EMAIL_USER || 'admin@example.com', name: 'ADVANCE Bot' },
          subject: `📋 Agenda de mañana (${n} cita${n>1?'s':''}) — ${tomorrowLabel}`,
          html
        });
        console.log(`✅ Reporte 24h Email enviado a ${adv.name} (${adv.email})`);
      }
    }

    console.log(`✅ Reporte de anticipación 24h enviado a ${Object.keys(byAdvisor).length} asesor(es)`);

    // Enviar reporte completo al Admin (todos los asesores en una sola tabla)
    const totalCitas = r.rows.length;
    let adminListaWA = '';
    r.rows.forEach((apt, i) => {
      const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
      const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', {
        hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City'
      });
      adminListaWA += `\n${i+1}. *${hora}* — ${d.nombre || apt.client_name || '-'} → ${apt.adv_name}`;
    });

    const adminWaMsg = `📋 *Reporte Completo — Mañana*
━━━━━━━━━━━━━━━━━━━━
📅 ${tomorrowLabel}

Total: *${totalCitas}* cita(s):${adminListaWA}

━━━━━━━━━━━━━━━━━━━━
_ADVANCE Inversiones_`;

    await sendText(ADMIN_PHONE, adminWaMsg);
    console.log(`✅ Reporte 24h WhatsApp enviado al Admin`);

    if (process.env.SENDGRID_API_KEY) {
      let adminTableRows = '';
      r.rows.forEach(apt => {
        const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
        const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', {
          hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City'
        });
        adminTableRows += `
          <tr>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#D4AF37;font-weight:bold">${hora}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.nombre || apt.client_name || '-'}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${apt.phone}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#8B9299">${apt.adv_name}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.objetivo || '-'}</td>
            <td style="padding:10px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.capital || '-'}</td>
          </tr>`;
      });

      const adminHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8">
      <style>
        *{margin:0;padding:0;box-sizing:border-box}
        body{font-family:Arial,sans-serif;background:#f0f0f0;padding:30px}
        .wrap{max-width:720px;margin:auto;background:#0A1929;border-radius:16px;overflow:hidden;box-shadow:0 4px 30px rgba(0,0,0,.3)}
        .head{background:linear-gradient(135deg,#071320,#1E3A5F);padding:36px;text-align:center}
        .head h1{color:#D4AF37;font-size:26px;letter-spacing:4px}
        .head p{color:#8B9299;margin-top:8px;font-size:11px;text-transform:uppercase;letter-spacing:2px}
        .head .fecha{color:#F8F6F0;margin-top:10px;font-size:15px}
        .body{padding:32px}
        .intro{color:#F8F6F0;font-size:14px;margin-bottom:20px;line-height:1.6}
        .intro strong{color:#D4AF37}
        table{width:100%;border-collapse:collapse}
        th{background:#1E3A5F;color:#D4AF37;padding:10px;text-align:left;font-size:11px;letter-spacing:1px;text-transform:uppercase}
        tr:hover td{background:rgba(212,175,55,.05)}
        .foot{text-align:center;padding:18px;background:#071320;color:#8B9299;font-size:11px}
      </style></head><body>
      <div class="wrap">
        <div class="head">
          <h1>ADVANCE</h1>
          <p>Reporte Completo — Vista Administrador</p>
          <div class="fecha">📅 ${tomorrowLabel}</div>
        </div>
        <div class="body">
          <p class="intro">Agenda de <strong>todos los asesores</strong> para mañana. Total: <strong>${totalCitas}</strong> cita(s).</p>
          <table>
            <tr>
              <th>Hora</th><th>Cliente</th><th>Telefono</th><th>Asesor</th><th>Objetivo</th><th>Capital</th>
            </tr>
            ${adminTableRows}
          </table>
        </div>
        <div class="foot">ADVANCE Inversiones &middot; Reporte automático &middot; ${new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })}</div>
      </div></body></html>`;

      await sgMail.send({
        to: ADMIN_EMAIL,
        from: { email: process.env.EMAIL_USER || 'admin@example.com', name: 'ADVANCE Bot' },
        subject: `Agenda completa mañana — ${totalCitas} cita(s) | ${tomorrowLabel}`,
        html: adminHtml
      });
      console.log(`✅ Reporte 24h Email enviado al Admin (${ADMIN_EMAIL})`);
    }
  } catch (e) {
    console.error('❌ sendAdvanceReport:', JSON.stringify(e.response?.body) || e.message);
  }
}

// Cron: todos los días a las 6:35 PM (México) — anticipación 24h a asesores
cron.schedule('35 18 * * *', sendAdvanceReport, { timezone: 'America/Mexico_City' });

// ============================================
// RECORDATORIO 36H AL CLIENTE
// ============================================
async function sendClientReminders() {
  try {
    console.log('🔔 Ejecutando recordatorios 36h a clientes...');

    // Buscar citas dentro de las próximas 36 horas que no hayan sido notificadas
    const r = await pool.query(
      `SELECT a.*, adv.name as adv_name, adv.phone as adv_phone
       FROM appointments a
       JOIN advisors adv ON a.advisor_id = adv.id
       WHERE a.start_time > NOW()
         AND a.start_time <= NOW() + INTERVAL '36 hours'
         AND a.status IN ('scheduled','confirmed')
         AND a.reminder_24h_sent = false`
    );

    if (r.rows.length === 0) {
      console.log('🔔 No hay recordatorios pendientes en las próximas 36h');
      return;
    }

    for (const apt of r.rows) {
      const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
      const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', {
        hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'America/Mexico_City'
      });
      const fecha = new Date(apt.start_time).toLocaleDateString('es-MX', {
        weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Mexico_City'
      });

      const msg = `🔔 *Recordatorio de Cita — ADVANCE*
━━━━━━━━━━━━━━━━━━━━
Hola *${d.nombre || apt.client_name || ''}*, te recordamos que tienes una cita programada:

📅 Fecha: *${fecha}*
🕐 Hora: *${hora}*
👨‍💼 Asesor: *${apt.adv_name}*

Si necesitas cancelar o reprogramar, escribe *"cancelar"* o *"cambio"*.

━━━━━━━━━━━━━━━━━━━━
_ADVANCE Inversiones_`;

      const sent = await sendText(apt.phone, msg);
      if (sent) {
        await pool.query('UPDATE appointments SET reminder_24h_sent=true WHERE id=$1', [apt.id]);
        console.log(`✅ Recordatorio 36h enviado a ${d.nombre || apt.phone}`);
      }
    }

    console.log(`✅ ${r.rows.length} recordatorio(s) 36h enviado(s)`);
  } catch (e) {
    console.error('❌ sendClientReminders:', e.message);
  }
}

// Cron: cada hora — recordatorio 36h a clientes
cron.schedule('0 * * * *', sendClientReminders, { timezone: 'America/Mexico_City' });

// ============================================
// GENERADOR DE CONTRATO
// ============================================
function generateContract(data, phone) {
  const fecha = new Date().toLocaleDateString('es-MX', {
    timeZone: 'America/Mexico_City',
    year: 'numeric', month: 'long', day: 'numeric'
  });

  const folio = `ADV-${Date.now().toString().slice(-8)}`;

  return `📄 *CONTRATO DE SERVICIO DE ASESORÍA*
_ADVANCE Inversiones_
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

📋 *Folio:* ${folio}
📅 *Fecha:* ${fecha}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
👤 *DATOS DEL CLIENTE*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

• *Nombre:* ${data.nombre || '________________'}
• *Teléfono:* ${data.telefono_contacto || phone || '________________'}
• *Correo:* ${data.email || '________________'}
• *Estado:* ${data.estado || '________________'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
💰 *PERFIL DE INVERSIÓN*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

• *Objetivo financiero:* ${data.objetivo || '________________'}
• *Capital disponible:* ${data.capital || '________________'}
• *Experiencia:* ${data.experiencia || '________________'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
👨‍💼 *ASESOR ASIGNADO*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

• *Nombre:* ${data.advisor?.name || '________________'}
• *Contacto:* ${data.advisor?.phone || '________________'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📁 *DOCUMENTOS RECIBIDOS*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

✔️ Identificación oficial (INE)
✔️ Comprobante de domicilio
✔️ Constancia de Situación Fiscal (CSF)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📝 *TÉRMINOS Y CONDICIONES*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Al proporcionar sus documentos, el cliente acepta recibir el servicio de asesoría financiera personalizada de ADVANCE Inversiones y autoriza el uso de su información con fines de análisis y seguimiento de perfil de inversión, en cumplimiento con la Ley Federal de Protección de Datos Personales en Posesión de los Particulares (LFPDPPP).

Este documento tiene validez como constancia de inicio de relación comercial con ADVANCE Inversiones.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
_ADVANCE Inversiones_ 🌟
_Construyendo tu futuro financiero_`;
}

// ============================================
// SEGUIMIENTO POST-CITA (24h después de la cita)
// ============================================
async function sendFollowUps() {
  try {
    console.log('📝 Ejecutando seguimiento post-cita...');

    // Buscar citas cuyo start_time fue hace más de 24h y aún no se envió followup
    const r = await pool.query(
      `SELECT a.*, adv.name as adv_name
       FROM appointments a
       JOIN advisors adv ON a.advisor_id = adv.id
       WHERE a.start_time <= NOW() - INTERVAL '24 hours'
         AND a.status IN ('scheduled','confirmed')
         AND (a.followup_sent = false OR a.followup_sent IS NULL)`
    );

    if (r.rows.length === 0) {
      console.log('📝 No hay seguimientos pendientes');
      return;
    }

    for (const apt of r.rows) {
      const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;

      // Mensaje de seguimiento post-entrevista
      const followupMsg = `👋 Hola *${d.nombre || apt.client_name || ''}*, esperamos que tu reunión con *${apt.adv_name}* haya sido muy productiva.

Como siguiente paso, necesitamos que nos envíes los siguientes documentos para proceder con tu contrato:

📎 *1. INE* — Identificación oficial (ambos lados)
📎 *2. Comprobante de Domicilio* — No mayor a 3 meses
📎 *3. CSF* — Constancia de Situación Fiscal (SAT)

Por favor envíalos uno por uno como archivos adjuntos o imágenes directamente en este chat. Empezaremos con tu *INE*.

_ADVANCE Inversiones_ 🌟`;

      const sent = await sendText(apt.phone, followupMsg);
      if (sent) {
        await pool.query('UPDATE appointments SET followup_sent=true WHERE id=$1', [apt.id]);

        // Activar conversación en etapa de solicitud de documentos
        await pool.query(
          `UPDATE conversations
           SET stage=$1, status='active', data = data || $2::jsonb, updated_at=CURRENT_TIMESTAMP
           WHERE id = (
             SELECT id FROM conversations
             WHERE phone=$3 AND status IN ('active','completed')
             ORDER BY created_at DESC LIMIT 1
           )`,
          [
            FLOW.SOLICITAR_DOCUMENTOS,
            JSON.stringify({ docs_step: 1, docs_recibidos: {} }),
            apt.phone
          ]
        );

        console.log(`✅ Solicitud de documentos enviada a ${d.nombre || apt.phone}`);
      }
    }

    console.log(`✅ ${r.rows.length} seguimiento(s) post-cita enviado(s)`);
  } catch (e) {
    console.error('❌ sendFollowUps:', e.message);
  }
}

// Cron: cada hora — revisa si alguna cita ya cumplió 24h para enviar seguimiento
cron.schedule('0 * * * *', sendFollowUps, { timezone: 'America/Mexico_City' });

// ============================================
// BACKUP SEMANAL POR EMAIL (Lunes 9 AM)
// ============================================
async function sendWeeklyBackup() {
  try {
    if (!process.env.SENDGRID_API_KEY) {
      console.log('⚠️ SendGrid no configurado, omitiendo backup semanal');
      return;
    }

    console.log('📦 Generando backup semanal...');
    const hace7dias = new Date(Date.now() - 7 * 86400000).toISOString();

    const [convs, appts, completed, cancelled] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM conversations WHERE created_at >= $1', [hace7dias]),
      pool.query('SELECT COUNT(*) FROM appointments WHERE created_at >= $1', [hace7dias]),
      pool.query("SELECT COUNT(*) FROM conversations WHERE status='completed' AND created_at >= $1", [hace7dias]),
      pool.query("SELECT COUNT(*) FROM appointments WHERE status='cancelled' AND created_at >= $1", [hace7dias])
    ]);

    const totalConvs = parseInt(convs.rows[0].count);
    const totalAppts = parseInt(appts.rows[0].count);
    const totalCompleted = parseInt(completed.rows[0].count);
    const totalCancelled = parseInt(cancelled.rows[0].count);
    const rate = totalConvs > 0 ? ((totalCompleted / totalConvs) * 100).toFixed(1) : '0';

    // Citas de la semana con detalle
    const aptDetail = await pool.query(
      `SELECT a.*, adv.name as adv_name
       FROM appointments a
       JOIN advisors adv ON a.advisor_id = adv.id
       WHERE a.created_at >= $1
       ORDER BY a.start_time`,
      [hace7dias]
    );

    let tableRows = '';
    aptDetail.rows.forEach(apt => {
      const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
      const fecha = new Date(apt.start_time).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'America/Mexico_City' });
      const hora = new Date(apt.start_time).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City' });
      const statusColor = apt.status === 'cancelled' ? '#e74c3c' : apt.status === 'confirmed' ? '#2ecc71' : '#D4AF37';
      tableRows += `
        <tr>
          <td style="padding:8px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${fecha}</td>
          <td style="padding:8px;border-bottom:1px solid rgba(212,175,55,.15);color:#D4AF37">${hora}</td>
          <td style="padding:8px;border-bottom:1px solid rgba(212,175,55,.15);color:#F8F6F0">${d.nombre || apt.client_name || '-'}</td>
          <td style="padding:8px;border-bottom:1px solid rgba(212,175,55,.15);color:#8B9299">${apt.adv_name}</td>
          <td style="padding:8px;border-bottom:1px solid rgba(212,175,55,.15);color:${statusColor};font-weight:bold">${apt.status}</td>
        </tr>`;
    });

    if (aptDetail.rows.length === 0) {
      tableRows = '<tr><td colspan="5" style="padding:12px;text-align:center;color:#8B9299">No hubo citas esta semana</td></tr>';
    }

    const semana = `${new Date(Date.now() - 7 * 86400000).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })} — ${new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' })}`;

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
    <style>
      *{margin:0;padding:0;box-sizing:border-box}
      body{font-family:Arial,sans-serif;background:#f0f0f0;padding:30px}
      .wrap{max-width:700px;margin:auto;background:#0A1929;border-radius:16px;overflow:hidden;box-shadow:0 4px 30px rgba(0,0,0,.3)}
      .head{background:linear-gradient(135deg,#071320,#1E3A5F);padding:36px;text-align:center}
      .head h1{color:#D4AF37;font-size:26px;letter-spacing:4px}
      .head p{color:#8B9299;margin-top:8px;font-size:11px;text-transform:uppercase;letter-spacing:2px}
      .body{padding:32px}
      .grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px;margin-bottom:24px}
      .box{background:#132F4C;border-radius:10px;padding:18px;text-align:center;border-left:3px solid #D4AF37}
      .num{font-size:32px;font-weight:bold;color:#D4AF37}
      .lbl{font-size:11px;color:#8B9299;text-transform:uppercase;letter-spacing:1px;margin-top:4px}
      table{width:100%;border-collapse:collapse}
      th{background:#1E3A5F;color:#D4AF37;padding:10px;text-align:left;font-size:11px;letter-spacing:1px;text-transform:uppercase}
      .foot{text-align:center;padding:18px;background:#071320;color:#8B9299;font-size:11px}
    </style></head><body>
    <div class="wrap">
      <div class="head">
        <h1>ADVANCE</h1>
        <p>Resumen Semanal &middot; ${semana}</p>
      </div>
      <div class="body">
        <div class="grid">
          <div class="box"><div class="num">${totalConvs}</div><div class="lbl">Conversaciones</div></div>
          <div class="box"><div class="num">${totalAppts}</div><div class="lbl">Citas Agendadas</div></div>
          <div class="box"><div class="num">${rate}%</div><div class="lbl">Tasa Conversi&oacute;n</div></div>
          <div class="box"><div class="num">${totalCancelled}</div><div class="lbl">Cancelaciones</div></div>
        </div>
        <div style="background:#132F4C;border-radius:10px;padding:20px;border-left:3px solid #D4AF37">
          <h3 style="color:#D4AF37;font-size:13px;letter-spacing:2px;text-transform:uppercase;margin-bottom:14px">Detalle de Citas</h3>
          <table>
            <tr><th>Fecha</th><th>Hora</th><th>Cliente</th><th>Asesor</th><th>Estado</th></tr>
            ${tableRows}
          </table>
        </div>
      </div>
      <div class="foot">ADVANCE Inversiones &middot; Backup semanal autom&aacute;tico &middot; ${new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })}</div>
    </div></body></html>`;

    const adminEmails = ADMIN_EMAIL.split(',').map(e => e.trim()).filter(Boolean);
    for (const ae of adminEmails) {
      await sgMail.send({
        to: ae,
        from: { email: process.env.EMAIL_USER || 'admin@example.com', name: 'ADVANCE Bot' },
        subject: `📦 Resumen Semanal ADVANCE — ${semana}`,
        html
      });
      console.log(`✅ Backup semanal enviado a ${ae}`);
    }
  } catch (e) {
    console.error('❌ sendWeeklyBackup:', e.message);
  }
}

// Cron: Lunes 9:00 AM (México) — backup semanal
cron.schedule('0 9 * * 1', sendWeeklyBackup, { timezone: 'America/Mexico_City' });

// ============================================
// API ENDPOINTS — DASHBOARD (con auth)
// ============================================

// Stats filtradas por rol
app.get('/api/stats', authenticate, async (req, res) => {
  try {
    const isAdvisor = req.user.role === 'advisor';
    const advisorId = req.user.id;

    let t, c, a;
    if (isAdvisor) {
      [t, c, a] = await Promise.all([
        pool.query('SELECT COUNT(*) FROM conversations WHERE advisor_id=$1', [advisorId]),
        pool.query("SELECT COUNT(*) FROM conversations WHERE status='completed' AND advisor_id=$1", [advisorId]),
        pool.query('SELECT COUNT(*) FROM appointments WHERE advisor_id=$1', [advisorId])
      ]);
    } else {
      [t, c, a] = await Promise.all([
        pool.query('SELECT COUNT(*) FROM conversations'),
        pool.query("SELECT COUNT(*) FROM conversations WHERE status='completed'"),
        pool.query('SELECT COUNT(*) FROM appointments')
      ]);
    }

    const total = parseInt(t.rows[0].count);
    const comp  = parseInt(c.rows[0].count);
    res.json({
      totalConversations:     total,
      completedConversations: comp,
      totalAppointments:      parseInt(a.rows[0].count),
      conversionRate:         total > 0 ? ((comp/total)*100).toFixed(2) : 0
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Conversaciones filtradas por rol
app.get('/api/conversations', authenticate, async (req, res) => {
  try {
    const isAdvisor = req.user.role === 'advisor';
    const advisorId = req.user.id;

    const r = isAdvisor
      ? await pool.query('SELECT * FROM conversations WHERE advisor_id=$1 ORDER BY created_at DESC LIMIT 100', [advisorId])
      : await pool.query('SELECT * FROM conversations ORDER BY created_at DESC LIMIT 100');

    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Citas filtradas por rol
app.get('/api/appointments', authenticate, async (req, res) => {
  try {
    const isAdvisor = req.user.role === 'advisor';
    const advisorId = req.user.id;

    let r;
    if (isAdvisor) {
      r = await pool.query(
        'SELECT * FROM appointments WHERE advisor_id=$1 ORDER BY start_time DESC',
        [advisorId]
      );
    } else {
      r = await pool.query('SELECT * FROM appointments ORDER BY start_time DESC');
    }
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Citas por mes (para el calendario del asesor)
app.get('/api/appointments/month/:year/:month', authenticate, async (req, res) => {
  try {
    const { year, month } = req.params;
    const isAdvisor = req.user.role === 'advisor';
    const advisorId = req.user.id;

    // Primer día del mes, último día del mes
    const start = `${year}-${month.padStart(2,'0')}-01`;
    const end   = new Date(parseInt(year), parseInt(month), 1).toISOString().split('T')[0]; // primer día del mes siguiente

    let r;
    if (isAdvisor) {
      r = await pool.query(
        `SELECT id, start_time, end_time, client_name, status, data
         FROM appointments
         WHERE advisor_id=$1
           AND DATE(start_time AT TIME ZONE 'America/Mexico_City') >= $2
           AND DATE(start_time AT TIME ZONE 'America/Mexico_City') < $3
           AND status != 'cancelled'
         ORDER BY start_time`,
        [advisorId, start, end]
      );
    } else {
      r = await pool.query(
        `SELECT id, start_time, end_time, client_name, status, data, advisor_id
         FROM appointments
         WHERE DATE(start_time AT TIME ZONE 'America/Mexico_City') >= $1
           AND DATE(start_time AT TIME ZONE 'America/Mexico_City') < $2
           AND status != 'cancelled'
         ORDER BY start_time`,
        [start, end]
      );
    }
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================
// DÍAS SUSPENDIDOS — CRUD
// ============================================

// Obtener días suspendidos del asesor autenticado
app.get('/api/suspended-days', authenticate, async (req, res) => {
  try {
    const advisorId = req.user.id;
    const { month, year } = req.query;

    let r;
    if (month && year) {
      const start = `${year}-${month.padStart(2,'0')}-01`;
      const end = new Date(parseInt(year), parseInt(month), 1).toISOString().split('T')[0];
      r = await pool.query(
        'SELECT * FROM suspended_days WHERE advisor_id=$1 AND date >= $2 AND date < $3 ORDER BY date',
        [advisorId, start, end]
      );
    } else {
      r = await pool.query(
        'SELECT * FROM suspended_days WHERE advisor_id=$1 ORDER BY date',
        [advisorId]
      );
    }
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Suspender un día
app.post('/api/suspended-days', authenticate, async (req, res) => {
  try {
    const advisorId = req.user.id;
    const { date, reason } = req.body;

    if (!date) return res.status(400).json({ error: 'date requerido (YYYY-MM-DD)' });

    // No permitir suspender fechas pasadas
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    if (date < today) {
      return res.status(400).json({ error: 'No puedes suspender fechas pasadas' });
    }

    const r = await pool.query(
      'INSERT INTO suspended_days (advisor_id, date, reason) VALUES ($1,$2,$3) ON CONFLICT (advisor_id, date) DO NOTHING RETURNING *',
      [advisorId, date, reason || null]
    );

    // Limpiar cache de advisor para que getSlots recalcule
    if (advisorIdCache[req.user.name]) delete advisorIdCache[req.user.name];

    res.json({ success: true, day: r.rows[0] || { advisor_id: advisorId, date } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Reactivar un día suspendido
app.delete('/api/suspended-days/:date', authenticate, async (req, res) => {
  try {
    const advisorId = req.user.id;
    const { date } = req.params;

    await pool.query(
      'DELETE FROM suspended_days WHERE advisor_id=$1 AND date=$2',
      [advisorId, date]
    );
    res.json({ success: true, message: `Día ${date} reactivado` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================
// REPORTES MANUALES
// ============================================
app.post('/api/report', authenticate, authorize(['admin']), async (req, res) => {
  try {
    await sendDailyReport();
    res.json({ success:true, message:'Reporte enviado a ' + (process.env.ADMIN_EMAIL || 'admin@example.com') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/report-whatsapp', authenticate, authorize(['admin']), async (req, res) => {
  try {
    await sendWhatsAppReport();
    res.json({ success:true, message:'Reporte WhatsApp enviado a ' + (process.env.REPORT_PHONES || 'números configurados') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Backup manual (solo admin) — ejecuta sendWeeklyBackup bajo demanda
app.post('/api/backup', authenticate, authorize(['admin']), async (req, res) => {
  try {
    await sendWeeklyBackup();
    res.json({ success: true, message: 'Backup semanal enviado a ' + ADMIN_EMAIL });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/advance-report', authenticate, authorize(['admin']), async (req, res) => {
  try {
    await sendAdvanceReport();
    res.json({ success:true, message:'Reporte de anticipación 24h enviado a asesores' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Reiniciar conversación (solo admin)
app.post('/api/reset/:phone', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const phone = req.params.phone;
    await pool.query(
      "UPDATE conversations SET status='reset_by_admin' WHERE phone=$1 AND status='active'",
      [phone]
    );
    res.json({ success: true, message: `Conversación de ${phone} reiniciada` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Limpiar datos de prueba (solo admin)
app.delete('/api/admin/cleanup-test-data', authenticate, authorize(['admin']), async (req, res) => {
  try {
    // Obtener IDs de conversaciones de prueba
    const convResult = await pool.query(
      "SELECT id FROM conversations WHERE status IN ('reset', 'abandoned', 'reset_by_admin')"
    );
    const convIds = convResult.rows.map(r => r.id);

    let deletedMessages = 0, deletedAppointments = 0;

    if (convIds.length > 0) {
      // Borrar mensajes asociados
      const msgResult = await pool.query(
        'DELETE FROM messages WHERE conversation_id = ANY($1)',
        [convIds]
      );
      deletedMessages = msgResult.rowCount;

      // Borrar citas asociadas
      const aptResult = await pool.query(
        'DELETE FROM appointments WHERE conversation_id = ANY($1)',
        [convIds]
      );
      deletedAppointments = aptResult.rowCount;
    }

    // Borrar las conversaciones
    const convDeleteResult = await pool.query(
      "DELETE FROM conversations WHERE status IN ('reset', 'abandoned', 'reset_by_admin')"
    );

    console.log(`🗑️ Limpieza: ${convDeleteResult.rowCount} conversaciones, ${deletedMessages} mensajes, ${deletedAppointments} citas eliminadas`);
    res.json({
      success: true,
      deleted: {
        conversations: convDeleteResult.rowCount,
        messages: deletedMessages,
        appointments: deletedAppointments
      }
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ver estado de conversación
app.get('/api/conversation/:phone', authenticate, async (req, res) => {
  try {
    const phone = req.params.phone;
    const r = await pool.query(
      "SELECT * FROM conversations WHERE phone=$1 ORDER BY created_at DESC LIMIT 1",
      [phone]
    );
    res.json(r.rows[0] || { message: 'No conversation found' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Métricas de conversión por etapa (funnel)
app.get('/api/stats/funnel', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT stage, COUNT(*) as count FROM conversations GROUP BY stage ORDER BY count DESC`
    );
    const funnel = {};
    r.rows.forEach(row => { funnel[row.stage] = parseInt(row.count); });
    res.json(funnel);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Cancelar cita desde dashboard
app.patch('/api/appointments/:id/cancel', authenticate, async (req, res) => {
  try {
    const aptId = req.params.id;
    const isAdmin = req.user.role === 'admin';

    // Verificar que existe y pertenece al usuario (o es admin)
    const check = isAdmin
      ? await pool.query('SELECT * FROM appointments WHERE id=$1', [aptId])
      : await pool.query('SELECT * FROM appointments WHERE id=$1 AND advisor_id=$2', [aptId, req.user.id]);

    if (!check.rows[0]) {
      return res.status(404).json({ error: 'Cita no encontrada' });
    }

    const apt = check.rows[0];
    await pool.query(
      "UPDATE appointments SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=$1",
      [aptId]
    );

    // Notificar al cliente por WhatsApp
    const d = typeof apt.data === 'string' ? JSON.parse(apt.data) : apt.data;
    const clientName = d?.nombre || apt.client_name || '';
    await sendText(apt.phone, `Hola ${clientName}, te informamos que tu cita ha sido cancelada por el equipo de ADVANCE. Si deseas reagendar, escribe "Hola" para comenzar de nuevo.`);

    console.log(`🗑️ Cita ${aptId} cancelada por ${req.user.name}`);
    res.json({ success: true, message: 'Cita cancelada', appointment: { ...apt, status: 'cancelled' } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Eliminar citas individuales (selección múltiple)
app.post('/api/appointments/delete-batch', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const { ids, deleteConversations } = req.body;
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Debes enviar un array de IDs' });
    }

    // Obtener conversation_ids de las citas antes de borrarlas
    const convIdsRes = await pool.query(
      'SELECT DISTINCT conversation_id FROM appointments WHERE id = ANY($1) AND conversation_id IS NOT NULL',
      [ids]
    );
    const convIds = convIdsRes.rows.map(r => r.conversation_id);

    // Borrar las citas
    const result = await pool.query(
      'DELETE FROM appointments WHERE id = ANY($1) RETURNING id',
      [ids]
    );

    let deletedConvs = 0, deletedMsgs = 0;
    // Si se pide borrar también las conversaciones asociadas
    if (deleteConversations && convIds.length > 0) {
      const msgDel = await pool.query('DELETE FROM messages WHERE conversation_id = ANY($1)', [convIds]);
      const convDel = await pool.query('DELETE FROM conversations WHERE id = ANY($1)', [convIds]);
      deletedConvs = convDel.rowCount;
      deletedMsgs = msgDel.rowCount;
    }

    console.log(`🗑️ ${result.rowCount} citas eliminadas por ${req.user.name}${deletedConvs ? `, ${deletedConvs} conversaciones, ${deletedMsgs} mensajes` : ''}`);
    res.json({ success: true, deleted: result.rowCount, deletedConversations: deletedConvs, deletedMessages: deletedMsgs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Eliminar conversaciones seleccionadas (con mensajes y citas asociadas)
app.post('/api/conversations/delete-batch', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Debes enviar un array de IDs' });
    }
    // Borrar mensajes asociados
    const msgResult = await pool.query('DELETE FROM messages WHERE conversation_id = ANY($1)', [ids]);
    // Borrar citas asociadas
    const aptResult = await pool.query('DELETE FROM appointments WHERE conversation_id = ANY($1)', [ids]);
    // Borrar conversaciones
    const convResult = await pool.query('DELETE FROM conversations WHERE id = ANY($1) RETURNING id', [ids]);
    console.log(`🗑️ Admin eliminó ${convResult.rowCount} conversaciones, ${msgResult.rowCount} mensajes, ${aptResult.rowCount} citas`);
    res.json({
      success: true,
      deleted: { conversations: convResult.rowCount, messages: msgResult.rowCount, appointments: aptResult.rowCount }
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Actualizar retroalimentación de conversación (cerrado/pendiente/no cerrado)
app.patch('/api/conversations/:id/feedback', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { feedback } = req.body;
    const validFeedback = ['cerrado', 'pendiente', 'no_cerrado'];
    if (!validFeedback.includes(feedback)) {
      return res.status(400).json({ error: 'Feedback inválido. Usa: cerrado, pendiente, no_cerrado' });
    }
    const r = await pool.query(
      `UPDATE conversations SET data = jsonb_set(COALESCE(data::jsonb, '{}'), '{feedback}', $2::jsonb), updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id`,
      [id, JSON.stringify(feedback)]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Conversación no encontrada' });
    res.json({ success: true, feedback });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Historial completo de una conversación
app.get('/api/conversations/:id/history', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const conv = await pool.query('SELECT * FROM conversations WHERE id=$1', [id]);
    if (!conv.rows[0]) return res.status(404).json({ error: 'No encontrada' });
    const messages = await pool.query(
      'SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at ASC',
      [id]
    );
    const appointments = await pool.query(
      'SELECT * FROM appointments WHERE conversation_id=$1 ORDER BY created_at DESC',
      [id]
    );
    res.json({
      conversation: conv.rows[0],
      messages: messages.rows,
      appointments: appointments.rows
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Stats con comparación de período (semana actual vs anterior)
app.get('/api/stats/period', authenticate, async (req, res) => {
  try {
    const isAdvisor = req.user.role === 'advisor';
    const advisorId = req.user.id;
    const advisorFilter = isAdvisor ? ' AND advisor_id=$1' : '';
    const params = isAdvisor ? [advisorId] : [];

    const now = new Date();
    const startThisWeek = new Date(now); startThisWeek.setDate(now.getDate() - 7);
    const startLastWeek = new Date(now); startLastWeek.setDate(now.getDate() - 14);

    const q = (sql, extra = []) => pool.query(sql, [...params, ...extra]);

    const [thisConvs, lastConvs, thisAppts, lastAppts, thisCompleted, lastCompleted] = await Promise.all([
      q(`SELECT COUNT(*) FROM conversations WHERE created_at >= $${params.length+1}${advisorFilter}`, [startThisWeek.toISOString()]),
      q(`SELECT COUNT(*) FROM conversations WHERE created_at >= $${params.length+1} AND created_at < $${params.length+2}${advisorFilter}`, [startLastWeek.toISOString(), startThisWeek.toISOString()]),
      q(`SELECT COUNT(*) FROM appointments WHERE created_at >= $${params.length+1}${isAdvisor ? ' AND advisor_id=$1' : ''}`, [startThisWeek.toISOString()]),
      q(`SELECT COUNT(*) FROM appointments WHERE created_at >= $${params.length+1} AND created_at < $${params.length+2}${isAdvisor ? ' AND advisor_id=$1' : ''}`, [startLastWeek.toISOString(), startThisWeek.toISOString()]),
      q(`SELECT COUNT(*) FROM conversations WHERE status='completed' AND created_at >= $${params.length+1}${advisorFilter}`, [startThisWeek.toISOString()]),
      q(`SELECT COUNT(*) FROM conversations WHERE status='completed' AND created_at >= $${params.length+1} AND created_at < $${params.length+2}${advisorFilter}`, [startLastWeek.toISOString(), startThisWeek.toISOString()])
    ]);

    const tc = parseInt(thisConvs.rows[0].count), lc = parseInt(lastConvs.rows[0].count);
    const ta = parseInt(thisAppts.rows[0].count), la = parseInt(lastAppts.rows[0].count);
    const tco = parseInt(thisCompleted.rows[0].count), lco = parseInt(lastCompleted.rows[0].count);

    res.json({
      thisWeek: { conversations: tc, appointments: ta, completed: tco },
      lastWeek: { conversations: lc, appointments: la, completed: lco },
      changes: {
        conversations: tc - lc,
        appointments: ta - la,
        completed: tco - lco
      }
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Stats de conversión por asesor
app.get('/api/stats/advisors', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT adv.name,
        COUNT(DISTINCT c.id) as total_conversations,
        COUNT(DISTINCT CASE WHEN c.status='completed' THEN c.id END) as completed,
        COUNT(DISTINCT a.id) as total_appointments,
        COUNT(DISTINCT CASE WHEN a.status='cancelled' THEN a.id END) as cancelled_appointments,
        COUNT(DISTINCT CASE WHEN a.status='confirmed' THEN a.id END) as confirmed_appointments
      FROM advisors adv
      LEFT JOIN conversations c ON c.advisor_id = adv.id
      LEFT JOIN appointments a ON a.advisor_id = adv.id
      WHERE adv.role = 'advisor'
      GROUP BY adv.id, adv.name
      ORDER BY adv.name
    `);
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Exportar conversaciones como CSV
app.get('/api/export/conversations', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT c.phone, c.stage, c.status, c.data, c.created_at, adv.name as advisor_name
      FROM conversations c
      LEFT JOIN advisors adv ON c.advisor_id = adv.id
      ORDER BY c.created_at DESC
    `);

    const header = 'Nombre,Teléfono,Tel. Contacto,Email,Estado,Asesor,Objetivo,Capital,Tipo Interés,Retroalimentación,Status,Etapa,Fecha\n';
    const rows = r.rows.map(row => {
      const d = typeof row.data === 'string' ? JSON.parse(row.data) : (row.data || {});
      return [
        `"${(d.nombre || '').replace(/"/g, '""')}"`,
        row.phone,
        d.telefono_contacto || '',
        d.email || '',
        `"${(d.estado || '').replace(/"/g, '""')}"`,
        `"${(row.advisor_name || d.advisor?.name || '').replace(/"/g, '""')}"`,
        `"${(d.objetivo || '').replace(/"/g, '""')}"`,
        `"${(d.capital || '').replace(/"/g, '""')}"`,
        d.tipo_interes || '',
        d.feedback || '',
        row.status,
        row.stage,
        new Date(row.created_at).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })
      ].join(',');
    }).join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=clientes_advance.csv');
    res.send('\uFEFF' + header + rows); // BOM for Excel UTF-8
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Exportar citas como CSV
app.get('/api/export/appointments', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT a.phone, a.client_name, a.start_time, a.status, a.data, adv.name as advisor_name
      FROM appointments a
      LEFT JOIN advisors adv ON a.advisor_id = adv.id
      ORDER BY a.start_time DESC
    `);

    const header = 'Cliente,Teléfono,Asesor,Fecha y Hora,Objetivo,Capital,Estado\n';
    const rows = r.rows.map(row => {
      const d = typeof row.data === 'string' ? JSON.parse(row.data) : (row.data || {});
      return [
        `"${(d.nombre || row.client_name || '').replace(/"/g, '""')}"`,
        row.phone,
        `"${(row.advisor_name || d.advisor?.name || '').replace(/"/g, '""')}"`,
        new Date(row.start_time).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' }),
        `"${(d.objetivo || '').replace(/"/g, '""')}"`,
        `"${(d.capital || '').replace(/"/g, '""')}"`,
        row.status
      ].join(',');
    }).join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=citas_advance.csv');
    res.send('\uFEFF' + header + rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================
// GOOGLE CALENDAR — RE-AUTENTICACIÓN (solo admin)
// ============================================

// Estado de Google Calendar
app.get('/api/google/status', authenticate, authorize(['admin']), async (req, res) => {
  try {
    const isConnected = await checkGoogleCalendarConnection();
    res.json({
      connected: isConnected,
      lastError: googleCalendarStatus.lastError,
      lastCheck: googleCalendarStatus.lastCheck,
      hasClientId: !!process.env.GOOGLE_CLIENT_ID,
      hasRefreshToken: !!process.env.GOOGLE_REFRESH_TOKEN,
      calendarId: process.env.GOOGLE_CALENDAR_ID || 'admin@example.com'
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Generar URL de autorización de Google OAuth2
app.get('/api/google/auth-url', authenticate, authorize(['admin']), (req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      return res.status(400).json({ error: 'Faltan GOOGLE_CLIENT_ID y/o GOOGLE_CLIENT_SECRET en las variables de entorno' });
    }

    const oAuth2Client = getGoogleOAuth2Client();
    const redirectUri = process.env.GOOGLE_REDIRECT_URI || `https://${process.env.RAILWAY_PUBLIC_DOMAIN || 'localhost:3000'}/oauth2callback`;
    console.log(`📋 Google OAuth2 redirect URI: ${redirectUri}`);
    console.log('   ⚠️  Asegúrate de que esta URI esté registrada en Google Cloud Console → Credentials → OAuth 2.0 Client → Authorized redirect URIs');

    const authUrl = oAuth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: ['https://www.googleapis.com/auth/calendar']
    });

    res.json({ authUrl, redirectUri });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Callback de Google OAuth2 — recibe el código y obtiene tokens
app.get('/oauth2callback', async (req, res) => {
  try {
    const { code } = req.query;
    if (!code) {
      return res.status(400).send('Error: No se recibió código de autorización');
    }

    const oAuth2Client = getGoogleOAuth2Client();
    const { tokens } = await oAuth2Client.getToken(code);

    // Guardar en env (en memoria — el admin debe copiarlos a Railway)
    if (tokens.access_token) process.env.GOOGLE_ACCESS_TOKEN = tokens.access_token;
    if (tokens.refresh_token) process.env.GOOGLE_REFRESH_TOKEN = tokens.refresh_token;

    googleCalendarStatus = { connected: true, lastError: null, lastCheck: new Date().toISOString() };

    console.log('✅ Google Calendar re-autenticado exitosamente');
    if (tokens.refresh_token) {
      console.log('📋 NUEVO GOOGLE_REFRESH_TOKEN (copiar a Railway):');
      console.log(tokens.refresh_token);
    }
    if (tokens.access_token) {
      console.log('📋 NUEVO GOOGLE_ACCESS_TOKEN (copiar a Railway):');
      console.log(tokens.access_token);
    }

    // Mostrar página de éxito con los tokens para copiar a Railway
    res.send(`
      <!DOCTYPE html>
      <html>
      <head><title>Google Calendar Conectado</title>
      <style>
        body { font-family: Arial, sans-serif; background: #1a1a2e; color: #e0e0e0; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; }
        .card { background: #16213e; border-radius: 16px; padding: 40px; max-width: 600px; box-shadow: 0 8px 32px rgba(0,0,0,.3); text-align: center; }
        h1 { color: #d4af37; margin-bottom: 20px; }
        .success { font-size: 48px; margin-bottom: 16px; }
        .token-box { background: #0f3460; border-radius: 8px; padding: 12px; margin: 16px 0; word-break: break-all; font-family: monospace; font-size: 12px; text-align: left; max-height: 80px; overflow-y: auto; }
        .label { color: #d4af37; font-weight: bold; margin-top: 16px; display: block; text-align: left; }
        .warning { background: #e74c3c22; border: 1px solid #e74c3c; border-radius: 8px; padding: 12px; margin-top: 20px; font-size: 14px; }
        .btn { display: inline-block; background: #d4af37; color: #1a1a2e; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: bold; margin-top: 20px; }
      </style></head>
      <body>
        <div class="card">
          <div class="success">✅</div>
          <h1>Google Calendar Conectado</h1>
          <p>La conexión con Google Calendar se ha restablecido exitosamente.</p>
          ${tokens.refresh_token ? `
            <span class="label">GOOGLE_REFRESH_TOKEN (copiar a Railway):</span>
            <div class="token-box">${tokens.refresh_token}</div>
          ` : ''}
          ${tokens.access_token ? `
            <span class="label">GOOGLE_ACCESS_TOKEN (copiar a Railway):</span>
            <div class="token-box">${tokens.access_token}</div>
          ` : ''}
          <div class="warning">
            ⚠️ <strong>Importante:</strong> Copia estos tokens a las variables de entorno en Railway para que persistan tras reiniciar el servidor.
          </div>
          <a href="/dashboard.html" class="btn">Volver al Dashboard</a>
        </div>
      </body>
      </html>
    `);
  } catch (e) {
    console.error('❌ OAuth2 callback error:', e.message);
    res.status(500).send(`
      <html><body style="font-family:Arial;background:#1a1a2e;color:#e0e0e0;display:flex;justify-content:center;align-items:center;height:100vh;margin:0">
      <div style="background:#16213e;border-radius:16px;padding:40px;text-align:center;max-width:500px">
        <div style="font-size:48px">❌</div>
        <h2 style="color:#e74c3c">Error de Autenticación</h2>
        <p>${(e.message || '').replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c]))}</p>
        <a href="/dashboard.html" style="display:inline-block;background:#d4af37;color:#1a1a2e;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;margin-top:20px">Volver al Dashboard</a>
      </div></body></html>
    `);
  }
});

// Bloquear acceso a archivos sensibles
const blockedFiles = ['/server.js', '/setup-database.js', '/package.json', '/package-lock.json',
  '/.env', '/.git', '/node_modules', '/check-syntax.js', '/.claude'];
app.use((req, res, next) => {
  if (blockedFiles.some(b => req.path.toLowerCase().startsWith(b))) {
    return res.status(403).send('Acceso denegado');
  }
  next();
});

// Solo servir archivos públicos (dashboard.html y assets)
app.use(express.static(__dirname, { index: false }));

// Redirigir raíz al dashboard
app.get('/', (req, res) => res.redirect('/dashboard.html'));

// ============================================
// INICIO DEL SERVIDOR
// ============================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════════════════════╗
║                                                          ║
║          ADVANCE — Bot WhatsApp v4.0 MEJORADO           ║
║                                                          ║
║  📱 Admin:           ${ADMIN_PHONE}              ║
║  💾 PostgreSQL:      ✅ Conectado                       ║
║  🔘 Botones:         ✅ Interactivos activos            ║
║  📧 Email reporte:   ${process.env.SENDGRID_API_KEY ? '✅ SendGrid' : '⚠️  No configurado'}                    ║
║  📅 Google Calendar: ${process.env.GOOGLE_CALENDAR_ID ? '✅ Configurado' : '⚠️  Pendiente'}          ║
║  🔐 Auth JWT:        ✅ Activo                          ║
║  🛡️ Rate Limit:      ✅ 10 msg/min                      ║
║  🔔 Recordatorio:    ✅ 24h antes (6PM)                 ║
║  📝 Seguimiento:     ✅ Post-cita (10AM)                ║
║  📦 Backup:          ✅ Semanal (Lun 9AM)               ║
║                                                          ║
║  🌐  http://localhost:${PORT}                                ║
║  📊  http://localhost:${PORT}/dashboard.html                 ║
║  🔗  http://localhost:${PORT}/webhook                        ║
║                                                          ║
╚══════════════════════════════════════════════════════════╝
  `);

  // Verificar Google Calendar al arrancar
  checkGoogleCalendarConnection().then(ok => {
    if (!ok) {
      console.log('⚠️  Google Calendar no conectado. Para reconectar:');
      console.log('   1. Abre el Dashboard como admin');
      console.log('   2. Click en "Reconectar Google Calendar" en la sección de Google Calendar');
    }
  });
});
