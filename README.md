# ADVANCE — Bot WhatsApp v2.0 COMPLETO

## ⚡ INICIO RÁPIDO
```bash
npm install
npm run setup-db
npm start
```

---

## 🔧 OPCIÓN A — NGROK + WEBHOOK

### Paso 1: Instalar ngrok
- Descarga: https://ngrok.com/download
- Copia ngrok.exe a la carpeta del bot

### Paso 2: Conectar cuenta
```bash
ngrok config add-authtoken TU_TOKEN
```
Tu token en: https://dashboard.ngrok.com/get-started/your-authtoken

### Paso 3: 2 terminales simultáneas

Terminal 1:
```bash
npm start
```
Terminal 2:
```bash
ngrok http 3000
```
Copia la URL: https://abc123.ngrok-free.app

### Paso 4: Meta Developers
1. developers.facebook.com/apps → Tu app → WhatsApp → Configuración
2. Webhooks → Editar
3. URL: https://abc123.ngrok-free.app/webhook
4. Token: mi_token_secreto_12345
5. Verificar y guardar → activar "messages"

---

## 📧 B1 — EMAIL (Reporte diario 8 PM)

### Contraseña de aplicación Gmail:
1. myaccount.google.com → Seguridad
2. Verificación en 2 pasos (activar si no está)
3. Contraseñas de aplicaciones → Correo / Windows
4. Copiar los 16 caracteres

### En .env:
```
EMAIL_USER=your_email@gmail.com
EMAIL_PASS=xxxx xxxx xxxx xxxx
ADMIN_EMAIL=your_email@gmail.com
```

### Reporte manual:
```bash
curl -X POST http://localhost:3000/api/report
```

---

## 📅 B3 — GOOGLE CALENDAR

### Paso 1: Google Cloud Console
1. console.cloud.google.com → Crear proyecto "ADVANCE Bot"
2. APIs → Biblioteca → "Google Calendar API" → Activar
3. Credenciales → Crear → OAuth 2.0 → Aplicación de escritorio
4. Descargar JSON → Renombrar a credentials.json en carpeta del bot

### Paso 2: Obtener token
```bash
node get-google-token.js
```
Sigue el link, autoriza con Google, copia el token.

### En .env:
```
GOOGLE_CALENDAR_ID=your_email@gmail.com
GOOGLE_ACCESS_TOKEN=ya29.xxxx...
```

---

## 💾 B2 — BACKUPS (Automático 2 AM)

Backup manual:
```bash
curl -X POST http://localhost:3000/api/backup
```
Archivos guardados en: /backups/

---

## 🔘 B4 — BOTONES INTERACTIVOS
Ya activos. Si fallan, el bot usa texto como fallback automáticamente.

---

## 📊 DASHBOARD
http://localhost:3000/dashboard.html

---

## 📱 ENDPOINTS
- GET  /api/stats
- GET  /api/conversations
- GET  /api/appointments
- POST /api/report  (reporte manual)
- POST /api/backup  (backup manual)
