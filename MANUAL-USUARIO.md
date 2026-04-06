# ADVANCE — Manual de Usuario
## Bot WhatsApp + Panel de Control

---

## TABLA DE CONTENIDO

1. [Acceso al Sistema](#1-acceso-al-sistema)
2. [Roles de Usuario](#2-roles-de-usuario)
3. [Panel de Control — Administrador](#3-panel-de-control--administrador)
4. [Panel de Control — Asesor](#4-panel-de-control--asesor)
5. [Flujo del Bot de WhatsApp](#5-flujo-del-bot-de-whatsapp)
6. [Gestión de Clientes](#6-gestión-de-clientes)
7. [Gestión de Citas](#7-gestión-de-citas)
8. [Google Calendar](#8-google-calendar)
9. [Reportes y Notificaciones Automáticas](#9-reportes-y-notificaciones-automáticas)
10. [Calendario de Disponibilidad (Asesores)](#10-calendario-de-disponibilidad-asesores)
11. [Exportar Datos](#11-exportar-datos)
12. [Preguntas Frecuentes](#12-preguntas-frecuentes)

---

## 1. ACCESO AL SISTEMA

### Ingresar al Dashboard

1. Abre tu navegador y ve a la URL de tu dashboard (ejemplo: `https://tu-dominio.railway.app/dashboard.html`)
2. Ingresa tu **correo electrónico** y **contraseña**
3. Haz clic en **"Ingresar"**

### Usuarios del sistema

| Rol | Correo | Descripción |
|-----|--------|-------------|
| Administrador | admin@example.com | Acceso completo a todo el sistema |
| Asesor | asesor1@example.com | Asesor 1 |
| Asesor | asesor2@example.com | Asesor 2 |

> **Nota:** Si olvidas tu contraseña, contacta al administrador del sistema para restablecerla.

### Cerrar sesión

Haz clic en el botón **"Salir"** en la esquina superior derecha.

---

## 2. ROLES DE USUARIO

### Administrador
- Ve **todos** los clientes, citas y estadísticas
- Puede eliminar clientes y citas
- Puede enviar reportes manuales y crear backups
- Puede exportar datos a CSV
- Puede reconectar Google Calendar
- Ve gráficas de conversión por asesor

### Asesor
- Ve **solo** sus propios clientes y citas asignadas
- Tiene acceso a su calendario personal de disponibilidad
- Puede marcar días como no disponibles
- No puede eliminar datos ni exportar

---

## 3. PANEL DE CONTROL — ADMINISTRADOR

### Vista general

Al iniciar sesión como administrador, verás:

#### Tarjetas de estadísticas (parte superior)
- **Total Clientes** — Número total de conversaciones registradas
- **Conversiones** — Clientes que completaron el flujo completo
- **Total Citas** — Citas agendadas en total
- **Tasa de Conversión** — Porcentaje de clientes que agendaron cita

#### Tarjetas de asesores
Muestra las métricas individuales de cada asesor:
- Citas activas
- Clientes totales asignados
- Foto y datos de contacto del asesor

### Barra de acciones (encabezado)

| Botón | Función |
|-------|---------|
| **Enviar Reporte** | Envía el reporte diario por email al administrador |
| **Crear Backup** | Genera y envía un backup semanal por email |
| **Actualizar** | Recarga todos los datos del dashboard |
| **Salir** | Cierra la sesión |

### Google Calendar (solo admin)

Sección que muestra el estado de conexión con Google Calendar:
- **Conectado** (verde) — Las citas se agregan automáticamente al calendario
- **Desconectado** (rojo) — Se necesita reconectar

Para reconectar:
1. Haz clic en **"Reconectar"**
2. Se abrirá Google en una nueva pestaña
3. Autoriza los permisos de calendario
4. Copia los tokens que aparecen en la página de éxito
5. Pégalos en las variables de entorno de Railway

### Comparación semanal

Muestra la comparación entre la semana actual y la semana anterior:
- Nuevos clientes
- Nuevas citas
- Clientes que completaron el flujo

Las flechas verdes (arriba) o rojas (abajo) indican si mejoró o empeoró respecto a la semana anterior.

### Gráfica de conversión por asesor

Gráfica de barras que muestra las métricas de cada asesor:
- Conversaciones asignadas
- Citas agendadas
- Citas completadas

---

## 4. PANEL DE CONTROL — ASESOR

Al iniciar sesión como asesor, verás:

- **Solo tus estadísticas personales** (clientes y citas asignados a ti)
- **Tu tarjeta de asesor** con tus métricas
- **Tu calendario de disponibilidad** para marcar días libres
- **Tus clientes y citas** (no ves los del otro asesor)

---

## 5. FLUJO DEL BOT DE WHATSAPP

Cuando un cliente escribe al número de WhatsApp de ADVANCE, el bot lo guía automáticamente:

### Pasos del flujo

1. **Saludo** — El bot da la bienvenida y pregunta el nombre
2. **Nombre** — Se valida que sea un nombre real (solo letras)
3. **Región** — Lista interactiva para seleccionar zona de México (Norte, Centro, Sur, Occidente)
4. **Estado** — Lista de estados según la zona seleccionada
5. **Teléfono de contacto** — Auto-detecta el número de WhatsApp y pide confirmación
6. **Email** — Se valida formato de correo electrónico
7. **Objetivo** — Botones: Generar rendimientos, Proteger capital, Diversificar
8. **Capital** — Lista: $100K-$300K, $300K-$500K, $500K-$1M, $1M+
9. **Experiencia** — Botones: Sí tengo experiencia, No, es mi primera vez, Algo de experiencia
10. **Validación** — Resumen de todos los datos para confirmación
11. **Agendar cita** — Se muestran horarios disponibles de lunes a viernes, 8AM-6PM
12. **Confirmación** — La cita se confirma automáticamente

### Detección de campaña

Si el cliente escribe desde una campaña de Facebook Ads:
- Palabras como "inversión", "invertir", "rendimiento" → Se marca como **Tipo Interés: Inversión**
- Palabras como "crédito", "préstamo", "financiamiento" → Se marca como **Tipo Interés: Crédito**

### Horario de atención

- **Lunes a Viernes:** 8:00 AM — 6:00 PM (hora México)
- Fuera de horario, el bot envía un mensaje indicando que será atendido al día siguiente

### Comandos especiales del bot

- **"Reiniciar"**, **"reset"**, **"comenzar"**, **"nuevo"** — Reinicia la conversación
- **"Cancelar mi cita"** — Cancela la cita existente (solo si hay cita agendada)

---

## 6. GESTIÓN DE CLIENTES

### Tabla de clientes

La tabla muestra todos los clientes con las siguientes columnas:

| Columna | Descripción |
|---------|-------------|
| Cliente | Nombre completo |
| Teléfono | Número de WhatsApp |
| Tel. Contacto | Número de contacto confirmado |
| Email | Correo electrónico |
| Estado | Estado de la República (UF) |
| Asesor | Asesor asignado |
| Objetivo | Objetivo de inversión |
| Capital | Rango de capital |
| Tipo Interés | Inversión o Crédito (detectado de campaña) |
| Retroalimentación | Cerrado / Pendiente / No cerrado |
| Estado | Activo, Completado, Abandonado, etc. |
| Fecha | Fecha de registro |
| Acciones | Botón "Ver" historial |

### Filtros y búsqueda

En la barra de herramientas sobre la tabla puedes:

- **Buscar** por nombre, teléfono o email (campo de texto)
- **Filtrar por asesor** — Desplegable con Francisco / Paola
- **Filtrar por retroalimentación** — Cerrado / Pendiente / No cerrado
- **Filtrar por tipo de interés** — Inversión / Crédito
- **Filtrar por estado** — Activo / Completado / Abandonado / Cancelado
- **Filtrar por fechas** — Desde / Hasta

### Retroalimentación

Cada cliente tiene un desplegable para marcar su estado de seguimiento:
- **Sin asignar** — Aún no se ha dado seguimiento
- **Cerrado** (verde) — Venta cerrada exitosamente
- **Pendiente** (amarillo) — En proceso de seguimiento
- **No cerrado** (rojo) — No se concretó la venta

Al cambiar el valor, se guarda automáticamente y aparece una notificación de confirmación.

### Ver historial de un cliente

1. Haz clic en el botón **"Ver"** de cualquier cliente
2. Se abre un modal con:
   - **Datos del cliente** — Toda la información recopilada
   - **Citas** — Lista de citas con estado y asesor
   - **Conversación** — Historial completo de mensajes entre el bot y el cliente
3. Para cerrar, haz clic en la **X** o presiona **Escape**

### Eliminar clientes (solo admin)

1. Marca las casillas de los clientes que deseas eliminar
2. Aparecerá el botón **"Eliminar seleccionados (N)"**
3. Haz clic y confirma la eliminación
4. Se eliminan el cliente, todos sus mensajes y citas asociadas

> **Importante:** Esta acción no se puede deshacer. Los datos eliminados se reflejan inmediatamente en las pantallas de los asesores.

### Paginación

- Se muestran 20 clientes por página
- Usa los botones de paginación al fondo de la tabla
- La página actual se mantiene durante las actualizaciones automáticas

---

## 7. GESTIÓN DE CITAS

### Tabla de citas

Muestra todas las citas agendadas con:
- Cliente, Teléfono, Asesor, Fecha y Hora, Objetivo, Capital, Estado

### Vista de calendario

Puedes alternar entre vista de **Tabla** y **Calendario**:
1. Haz clic en **"Calendario"** para ver las citas en formato mensual
2. Los días con citas muestran puntos de colores
3. Haz clic en un día para ver las citas de ese día

### Eliminar citas (solo admin)

1. Marca las casillas de las citas a eliminar
2. Haz clic en **"Eliminar seleccionados"**
3. Confirma — se eliminan las citas Y las conversaciones asociadas

### Asignación automática de asesores

El sistema asigna asesores automáticamente usando un sistema de **turnos alternados (round-robin)**:
- Si la última cita fue para Francisco → la siguiente es para Paola
- Si la última cita fue para Paola → la siguiente es para Francisco

---

## 8. GOOGLE CALENDAR

### Funcionamiento

Cada vez que un cliente agenda una cita, automáticamente:
1. Se crea un evento en Google Calendar con todos los datos del cliente
2. Se envían recordatorios por email (24 horas antes) y popup (1 hora antes)

### Estado de conexión

En el dashboard (solo admin), la sección **Google Calendar** muestra:
- **Conectado** — Todo funciona correctamente
- **Desconectado** — Necesita reconexión

### Reconectar Google Calendar

Si aparece el error "invalid_grant" o "Token has been expired":

1. Haz clic en **"Reconectar"** en el dashboard
2. Se abre una ventana de Google
3. Inicia sesión con la cuenta **admin@example.com**
4. Acepta los permisos de Google Calendar
5. En la página de éxito, **copia los tokens** que aparecen
6. Ve a **Railway** → tu proyecto → Variables de entorno
7. Actualiza:
   - `GOOGLE_REFRESH_TOKEN` con el nuevo valor
   - `GOOGLE_ACCESS_TOKEN` con el nuevo valor
8. Haz clic en **"Deploy"** en Railway

> **Nota:** Asegúrate de que la URI de redirección esté registrada en Google Cloud Console:
> `https://tu-dominio.railway.app/oauth2callback`

---

## 9. REPORTES Y NOTIFICACIONES AUTOMÁTICAS

### Notificaciones por WhatsApp

Cuando un cliente agenda una cita, se envían automáticamente:

1. **Al asesor asignado** — Mensaje de WhatsApp con todos los datos de la cita
2. **Al administrador** — Copia del mensaje (informativo)

### Reportes automáticos por email

| Reporte | Horario | Descripción |
|---------|---------|-------------|
| Reporte diario | 6:00 PM | Resumen del día con nuevos clientes y citas |
| Reporte anticipación 24h | 6:35 PM | Citas del día siguiente por asesor |
| Recordatorios 24h | Cada hora | WhatsApp a clientes 24h antes de su cita |
| Backup semanal | Lunes 9:00 AM | Respaldo completo de la base de datos |

### Reportes manuales

En el dashboard, el administrador puede:
- **Enviar Reporte** — Genera y envía el reporte diario inmediatamente
- **Crear Backup** — Genera y envía el backup semanal inmediatamente

---

## 10. CALENDARIO DE DISPONIBILIDAD (ASESORES)

### Para asesores

1. En tu dashboard, verás la sección **"Mi Calendario"**
2. Los días verdes son días disponibles
3. Los días rojos son días suspendidos (no se asignarán citas)
4. Haz clic en un día para **suspenderlo** o **reactivarlo**

### Cómo suspender un día

1. Haz clic en el día que no estarás disponible
2. Aparecerá un modal de confirmación
3. Haz clic en **"Suspender día"**
4. El bot no asignará citas para ti en ese día

### Cómo reactivar un día

1. Haz clic en un día suspendido (rojo)
2. Haz clic en **"Reactivar día"**
3. El día volverá a estar disponible para citas

---

## 11. EXPORTAR DATOS

### Exportar a CSV (solo admin)

1. En la sección de **Clientes**, haz clic en **"Exportar"**
2. Selecciona:
   - **CSV Clientes** — Exporta todas las conversaciones
   - **CSV Citas** — Exporta todas las citas
3. Se descargará un archivo `.csv` compatible con Excel

> **Nota:** Los archivos CSV incluyen codificación UTF-8 con BOM para que los acentos se vean correctamente en Excel.

---

## 12. PREGUNTAS FRECUENTES

### El bot no responde a los mensajes
- Verifica que el servidor esté corriendo en Railway
- Revisa los logs en Railway para ver si hay errores
- Asegúrate de que las variables `WHATSAPP_TOKEN` y `PHONE_NUMBER_ID` estén configuradas

### Un asesor no recibe notificaciones por WhatsApp
- Verifica que el número del asesor esté registrado en WhatsApp
- El número debe estar en formato internacional (ej: 521234567890)
- Revisa los logs del servidor para ver si hay errores de envío

### Google Calendar muestra "Desconectado"
- Sigue los pasos de la sección [Reconectar Google Calendar](#reconectar-google-calendar)
- Esto ocurre cuando el token de Google expira (normalmente cada pocos meses)

### Los clientes eliminados siguen apareciendo
- El dashboard se actualiza automáticamente cada 30 segundos
- Si el asesor tenía la página abierta, debe esperar la actualización o hacer clic en **"Actualizar"**

### El dashboard no carga / se queda en la pantalla de login
- Limpia la caché del navegador (Ctrl+Shift+Delete)
- Verifica que el servidor esté corriendo en Railway
- Si persiste, revisa los logs del servidor

### Cómo cambiar la contraseña de un usuario
- Las contraseñas se configuran en las variables de entorno de Railway:
  - `ADMIN_PASSWORD` — Contraseña del administrador
  - `ADVISOR1_PASSWORD` — Contraseña del Asesor 1
  - `ADVISOR2_PASSWORD` — Contraseña del Asesor 2
- Después de cambiar, ejecuta `npm run setup-db` para aplicar los cambios

### Cómo agregar un nuevo asesor
- Actualmente el sistema está configurado para 2 asesores (Francisco y Paola)
- Para agregar un nuevo asesor se requiere modificar el código del servidor
- Contacta al desarrollador del sistema

### El auto-refresh borra mis selecciones de checkboxes
- Ya no ocurre: el sistema preserva las selecciones durante las actualizaciones automáticas

---

## VARIABLES DE ENTORNO (Railway)

| Variable | Descripción | Obligatoria |
|----------|-------------|:-----------:|
| `DATABASE_URL` | URL de conexión PostgreSQL | Si |
| `WHATSAPP_TOKEN` | Token de la API de WhatsApp Business | Si |
| `PHONE_NUMBER_ID` | ID del número de WhatsApp | Si |
| `VERIFY_TOKEN` | Token de verificación del webhook | Si |
| `ADMIN_PHONE` | Teléfono del admin (ej: 52XXXXXXXXXX) | Si |
| `ADMIN_EMAIL` | Email del admin | Si |
| `JWT_SECRET` | Secreto para tokens JWT | Si |
| `ADMIN_PASSWORD` | Contraseña del admin | Si |
| `ADVISOR1_PASSWORD` | Contraseña del Asesor 1 | Si |
| `ADVISOR2_PASSWORD` | Contraseña del Asesor 2 | Si |
| `SENDGRID_API_KEY` | API key de SendGrid (emails) | No |
| `GOOGLE_CLIENT_ID` | ID de cliente OAuth2 Google | No |
| `GOOGLE_CLIENT_SECRET` | Secreto de cliente OAuth2 Google | No |
| `GOOGLE_REFRESH_TOKEN` | Token de refresco Google | No |
| `GOOGLE_ACCESS_TOKEN` | Token de acceso Google | No |
| `GOOGLE_CALENDAR_ID` | ID del calendario de Google | No |

---

*ADVANCE Inversiones — Manual de Usuario v4.0*
*Generado: Marzo 2026*
