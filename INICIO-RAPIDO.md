# ⚡ INICIO RÁPIDO - Bot Mejorado v2.0

## 🎯 **EN 10 MINUTOS TENDRÁS:**

- ✅ Base de datos funcionando
- ✅ Dashboard con gráficas
- ✅ Sistema multi-asesor
- ✅ Reportes por email
- ✅ Todo operativo

---

## 📋 **PASO 1: INSTALAR POSTGRESQL (5 minutos)**

### **Windows:**

1. **Descargar:**
   - Ve a: https://www.postgresq

l.org/download/windows/
   - Descarga el instalador

2. **Instalar:**
   - Ejecuta el instalador
   - Usa las opciones por defecto
   - **IMPORTANTE:** Anota la contraseña que pongas

3. **Verificar:**
   ```cmd
   psql --version
   ```

### **Mac:**

```bash
# Instalar
brew install postgresql

# Iniciar
brew services start postgresql

# Verificar
psql --version
```

### **Linux:**

```bash
# Instalar
sudo apt update
sudo apt install postgresql postgresql-contrib

# Iniciar
sudo systemctl start postgresql
sudo systemctl enable postgresql

# Verificar
psql --version
```

---

## 📋 **PASO 2: CONFIGURAR EL PROYECTO (2 minutos)**

### **1. Instalar dependencias:**

```bash
npm install
```

### **2. Configurar variables:**

**Copia el archivo .env.example:**
```bash
cp .env.example .env
```

**Edita .env** y completa SOLO estas líneas:

```env
# PostgreSQL (IMPORTANTE)
DB_PASSWORD=tu_password_de_postgresql

# Email para reportes (opcional por ahora)
EMAIL_PASSWORD=tu_app_password_de_gmail
```

**El resto ya está configurado** con tus credenciales de WhatsApp.

---

## 📋 **PASO 3: CREAR LA BASE DE DATOS (1 minuto)**

```bash
npm run setup-db
```

Verás:
```
🔧 Configurando base de datos...
✅ Tabla advisors creada
✅ Tabla conversations creada
✅ Tabla appointments creada
...
🎉 ¡Base de datos configurada exitosamente!
```

---

## 📋 **PASO 4: INICIAR EL SERVIDOR (10 segundos)**

```bash
npm start
```

Verás:
```
✅ Conectado a PostgreSQL
✅ Bot WhatsApp - Versión Mejorada v2.0
✅ Dashboard disponible en: http://localhost:3000/dashboard
✅ Panel de asesores en: http://localhost:3000/advisors
```

---

## 📋 **PASO 5: ABRIR EL DASHBOARD (10 segundos)**

Abre en tu navegador:
```
http://localhost:3000/dashboard
```

**Verás:**
- 📊 Gráficas interactivas
- 📈 Métricas en tiempo real
- 👥 Panel de asesores
- 📅 Calendario de citas

---

## 🎉 **¡LISTO! SISTEMA MEJORADO FUNCIONANDO**

---

## 🔥 **CONFIGURACIONES OPCIONALES (después)**

### **1. Reportes por Email**

**Generar App Password de Gmail:**

1. Ve a: https://myaccount.google.com/apppasswords
2. Crea una contraseña para "Mail"
3. Cópiala

**Actualiza .env:**
```env
EMAIL_PASSWORD=xxxx xxxx xxxx xxxx
EMAIL_REPORTS_ENABLED=true
```

**Reinicia el servidor**

Ahora recibirás:
- 📧 Reporte diario (20:00)
- 📊 Reporte semanal (Lunes 9:00)
- 🔔 Alertas importantes

---

### **2. Agregar Más Asesores**

**Desde el dashboard:**
```
http://localhost:3000/advisors
```

**Click en "Agregar Asesor"** y completa:
- Nombre
- Email
- Teléfono
- Contraseña

O desde terminal:
```bash
curl -X POST http://localhost:3000/api/advisors \
  -H "Content-Type: application/json" \
  -d '{
    "name": "María López",
    "email": "maria@example.com",
    "phone": "5215556789012",
    "password": "password123"
  }'
```

---

### **3. Sincronizar Outlook Calendar**

**Obtener credenciales:**
1. Ve a: https://portal.azure.com
2. Registra una app
3. Copia Client ID y Secret

**Actualiza .env:**
```env
OUTLOOK_CLIENT_ID=tu_client_id
OUTLOOK_CLIENT_SECRET=tu_secret
```

**Autoriza:**
```
http://localhost:3000/outlook/authorize
```

---

### **4. Activar Backups Automáticos**

**Ya están activados por defecto:**
- Backup diario a las 2 AM
- Se guardan en `./backups/`
- Se suben a Google Drive

**Backup manual:**
```bash
npm run backup
```

---

## 📊 **EXPLORAR EL DASHBOARD**

### **Secciones disponibles:**

**1. Vista General:**
- Conversaciones totales
- Tasa de conversión
- Citas agendadas
- Gráfica de tendencias

**2. Embudo de Conversión:**
- Cuántos llegan a cada etapa
- Dónde se pierden clientes
- Tasa de conversión por etapa

**3. Distribución de Capital:**
- Gráfica de pastel
- Rangos de inversión
- Cliente promedio

**4. Horarios Pico:**
- Gráfica de barras por hora
- Mejor momento para contactar
- Planificar personal

**5. Panel de Asesores:**
- Citas por asesor
- Carga de trabajo
- Rendimiento individual

**6. Calendario:**
- Vista mensual/semanal/diaria
- Citas de todos los asesores
- Click para ver detalles

---

## 🎛️ **MODO MANUAL**

**Activar desde el dashboard:**
```
http://localhost:3000/manual-mode
```

**O edita .env:**
```env
BOT_MODE=hybrid  # auto, manual, o hybrid
```

**Modo Hybrid (recomendado):**
- Bot responde automáticamente
- Puedes tomar control cuando quieras
- Click en "Tomar control" en cualquier conversación
- Responde manualmente
- Click en "Soltar control" para que el bot continúe

---

## 📱 **COMANDOS DE ADMIN (Nuevos)**

Desde tu WhatsApp (52XXXXXXXXXX):

```
stats              → Estadísticas generales
stats hoy          → Estadísticas de hoy
asesores          → Lista de asesores
citas hoy         → Citas de hoy
modo hybrid       → Cambiar a modo híbrido
backup now        → Crear backup ahora
status            → Estado del sistema
help              → Ayuda
```

---

## 🚨 **SI ALGO NO FUNCIONA**

### **Error de PostgreSQL:**

```bash
# Verificar que esté corriendo
psql --version

# Crear la base de datos manualmente
psql -U postgres
CREATE DATABASE whatsapp_bot;
\q

# Volver a ejecutar
npm run setup-db
```

### **Error de email:**

1. Verifica el App Password de Gmail
2. Activa "Aplicaciones menos seguras" (si es necesario)
3. Revisa spam

### **Dashboard no carga:**

1. Verifica que el servidor esté corriendo
2. Abre: http://localhost:3000/dashboard
3. Revisa la consola del navegador (F12)

---

## ✅ **CHECKLIST FINAL**

- [ ] PostgreSQL instalado
- [ ] `npm install` ejecutado
- [ ] `.env` configurado con DB_PASSWORD
- [ ] `npm run setup-db` ejecutado exitosamente
- [ ] `npm start` corriendo sin errores
- [ ] Dashboard abierto y funcionando
- [ ] (Opcional) Email configurado
- [ ] (Opcional) Asesores adicionales agregados

---

## 🎉 **¡FELICIDADES!**

Tienes el sistema más avanzado de WhatsApp Business:

- ✅ **Persistente** - No pierdes datos
- ✅ **Escalable** - Múltiples asesores
- ✅ **Inteligente** - Métricas y análisis
- ✅ **Automatizado** - Reportes y backups
- ✅ **Profesional** - Dashboard completo

---

**¿Problemas?** Revisa el README.md completo o los archivos de documentación específicos.

**¿Todo funcionó?** ¡Ahora explora el dashboard y las nuevas funcionalidades! 🚀
