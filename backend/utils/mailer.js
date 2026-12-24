const env = require('../config/env');

// Envio de correo, pieza cambiable. Sin EMAIL_PROVIDER esta apagado y la
// verificacion del correo no se exige. Para encenderlo cuando haya dominio y
// proveedor: anadir aqui su funcion ({ to, subject, text, html }) => Promise,
// que lance si falla, y poner su nombre en EMAIL_PROVIDER.
// utils/email.js (los avisos antiguos) sigue sin enviar nada, a proposito.
const providers = {
  // Solo para desarrollo y pruebas: escribe el correo en la consola. Prohibido
  // en produccion (assertMailerConfig), porque el enlace quedaria en los logs.
  console: async ({ to, subject, text }) => {
    console.info(`[Correo de prueba] Para: ${to}\n${subject}\n${text}`);
  },
};

const mailerEnabled = () => Boolean(env.emailProvider);

const sendMail = async (message) => {
  if (!mailerEnabled()) return false;
  await providers[env.emailProvider](message);
  return true;
};

// Al arrancar: un nombre mal escrito dejaria a todos sin poder reservar.
const assertMailerConfig = () => {
  if (!mailerEnabled()) return;
  if (!Object.hasOwn(providers, env.emailProvider)) {
    throw new Error(`EMAIL_PROVIDER desconocido: ${env.emailProvider}`);
  }
  if (env.emailProvider === 'console' && env.nodeEnv === 'production') {
    throw new Error('EMAIL_PROVIDER=console no se puede usar en produccion');
  }
};

module.exports = { mailerEnabled, sendMail, assertMailerConfig };
