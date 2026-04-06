const axios = require('axios');
require('dotenv').config();

const registerNumber = async () => {
  // 1. INVENTA UN PIN DE 6 DÍGITOS AQUÍ (Ejemplo: 112233)
  const MI_PIN_DE_SEGURIDAD = process.env.WHATSAPP_PIN || "000000";

  console.log(`🚀 Intentando registrar el Phone ID: ${process.env.PHONE_NUMBER_ID}`);

  try {
    const response = await axios.post(
      `https://graph.facebook.com/v21.0/${process.env.PHONE_NUMBER_ID}/register`,
      {
        messaging_product: 'whatsapp',
        pin: MI_PIN_DE_SEGURIDAD
      },
      {
        headers: {
          'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );

    console.log('✅ ¡Registro Exitoso en Meta!');
    console.log('Respuesta:', response.data);
    console.log(`\n👉 IMPORTANTE: Tu PIN de seguridad es ${MI_PIN_DE_SEGURIDAD}.`);
    console.log('Ahora refresca tu panel de Meta Business Manager.');
    
  } catch (error) {
    console.error('❌ Error en el registro:', error.response?.data || error.message);
  }
};

registerNumber();