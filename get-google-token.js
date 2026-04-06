// ============================================
// ADVANCE — Obtener Token Google Calendar
// ============================================
// 
// INSTRUCCIONES:
// 1. Ejecuta: node get-google-token.js
// 2. Abre el link que aparece en el navegador
// 3. Inicia sesión con your_email@gmail.com
// 4. Copia el código que aparece
// 5. Pégalo en la terminal
// 6. El token se guarda automático en .env
//
// ============================================

const { google } = require('googleapis');
const readline = require('readline');
const fs = require('fs');
const path = require('path');

// Lee las credenciales del archivo credentials.json
// (Descargado de Google Cloud Console)
let credentials;
try {
  credentials = JSON.parse(fs.readFileSync('credentials.json', 'utf8'));
} catch (e) {
  console.log(`
❌ No se encontró credentials.json

Por favor sigue estos pasos:

1. Ve a: https://console.cloud.google.com
2. Crea un proyecto llamado "ADVANCE Bot"
3. APIs y servicios → Biblioteca → busca "Google Calendar API" → Activar
4. APIs y servicios → Credenciales → Crear credenciales → ID de cliente OAuth 2.0
5. Tipo: Aplicación de escritorio → Nombre: ADVANCE
6. Descargar JSON → Renombrar a credentials.json
7. Copia credentials.json a esta carpeta
8. Ejecuta de nuevo: node get-google-token.js
`);
  process.exit(1);
}

const { client_secret, client_id, redirect_uris } = credentials.installed || credentials.web;
const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);

const SCOPES = ['https://www.googleapis.com/auth/calendar'];

const authUrl = oAuth2Client.generateAuthUrl({
  access_type: 'offline',
  scope: SCOPES,
});

console.log(`
╔══════════════════════════════════════════════════════════╗
║          ADVANCE — Configurar Google Calendar           ║
╚══════════════════════════════════════════════════════════╝

📋 PASO 1: Abre este link en tu navegador:

${authUrl}

👆 Inicia sesión con: your_email@gmail.com
   y haz clic en "Permitir"

`);

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

rl.question('📋 PASO 2: Pega aquí el código que apareció: ', async (code) => {
  rl.close();
  try {
    const { tokens } = await oAuth2Client.getToken(code.trim());
    
    console.log(`
✅ ¡Token obtenido correctamente!

📋 PASO 3: Agrega esto a tu archivo .env:

GOOGLE_CALENDAR_ID=your_email@gmail.com
GOOGLE_ACCESS_TOKEN=${tokens.access_token}
${tokens.refresh_token ? `GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}` : ''}

`);

    // Intentar actualizar .env automáticamente
    try {
      let envContent = fs.readFileSync('.env', 'utf8');
      
      if (envContent.includes('GOOGLE_ACCESS_TOKEN=')) {
        envContent = envContent.replace(/GOOGLE_ACCESS_TOKEN=.*/,  `GOOGLE_ACCESS_TOKEN=${tokens.access_token}`);
      } else {
        envContent += `\nGOOGLE_ACCESS_TOKEN=${tokens.access_token}`;
      }

      if (tokens.refresh_token) {
        if (envContent.includes('GOOGLE_REFRESH_TOKEN=')) {
          envContent = envContent.replace(/GOOGLE_REFRESH_TOKEN=.*/, `GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);
        } else {
          envContent += `\nGOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`;
        }
      }

      fs.writeFileSync('.env', envContent);
      console.log('✅ .env actualizado automáticamente');
      console.log('\n🔄 Reinicia el servidor: npm start');
      console.log('📅 Las citas se agregarán automáticamente a Google Calendar\n');
    } catch (envError) {
      console.log('⚠️  No se pudo actualizar .env automáticamente.');
      console.log('   Copia el token manualmente al .env\n');
    }

  } catch (error) {
    console.error('❌ Error obteniendo token:', error.message);
    console.log('\nVerifica que el código sea correcto e inténtalo de nuevo.');
  }
});
