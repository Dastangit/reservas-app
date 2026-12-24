const dotenv = require('dotenv');
dotenv.config();

module.exports = {
  port: process.env.PORT || 3000,
  apiUrl: process.env.API_URL || `http://localhost:${process.env.PORT || 3000}`,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongodbUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET,
  jwtExpire: process.env.JWT_EXPIRE || '1h',
  jwtRefreshExpire: process.env.JWT_REFRESH_EXPIRE || '7d',
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  },
  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
  },
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3000',
  // Proveedor de correo (utils/mailer.js). Vacio = apagado: no se envia nada ni
  // se exige confirmar el correo.
  emailProvider: process.env.EMAIL_PROVIDER || '',
  // Buscador de direcciones (OpenStreetMap). Su politica pide un User-Agent
  // propio y como maximo 1 peticion por segundo (utils/nominatim.js).
  nominatimUrl: process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org',
  // Lugares de interes (OpenStreetMap). Uno o varios servidores separados por
  // comas: si uno falla se prueba el siguiente. Una consulta a la vez,
  // separadas por este intervalo (utils/overpass.js).
  overpassUrls: (process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter')
    .split(',').map((u) => u.trim()).filter(Boolean),
  overpassMinIntervalMs: Number(process.env.OVERPASS_MIN_INTERVAL_MS ?? 5000),
  // Dominio del tenant por defecto cuando el hostname no coincide con ninguno.
  defaultTenantDomain: process.env.DEFAULT_TENANT_DOMAIN || 'elysioexperiences.com',
};

// Falla al arrancar si falta algo imprescindible, en vez de romper en la
// primera peticion (p. ej. jwt.sign sin secreto).
module.exports.validateEnv = () => {
  const required = ['MONGODB_URI', 'JWT_SECRET', 'JWT_REFRESH_SECRET'];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Faltan variables de entorno: ${missing.join(', ')}`);
  }
  if (process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET) {
    throw new Error('JWT_SECRET y JWT_REFRESH_SECRET deben ser distintos');
  }
};
