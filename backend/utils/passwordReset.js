const crypto = require('crypto');
const env = require('../config/env');
const { mailerEnabled, sendMail } = require('./mailer');
const { isCubanPhone } = require('./phone');

// Enlace para crear otra contrasena. La persona elige por donde recibirlo:
// - email: sale solo si hay proveedor de correo (utils/mailer.js); si no, a mano.
// - whatsapp y sms (solo numeros de Cuba): siempre los envia el admin a mano
//   desde /admin/password-resets.
const RESET_CHANNELS = ['email', 'whatsapp', 'sms'];
const HOUR_MS = 60 * 60 * 1000;
const LINK_MS = HOUR_MS;
// Lo que espera una solicitud al admin. Su enlace aun no existe: se crea al
// entregarlo, y entonces vale LINK_MS.
const REQUEST_MS = 24 * HOUR_MS;

const hashResetToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Pone en la cuenta un token nuevo (el anterior deja de valer; no guarda).
const setResetToken = (user, validMs) => {
  const token = crypto.randomBytes(32).toString('hex');
  user.password_reset_token = hashResetToken(token);
  user.password_reset_expires = new Date(Date.now() + validMs);
  return token;
};

const resetLink = (token) => `${env.frontendUrl}/reset-password?token=${token}`;

const canEmailReset = (user, channel) => channel === 'email' && Boolean(user.email) && mailerEnabled();

const TEXTS = {
  en: {
    subject: 'Reset your password - Elysio Experiences',
    hello: 'Hello',
    body: 'Use this link to create a new password:',
    button: 'Create a new password',
    note: 'The link works for 1 hour. If you did not request it, ignore this message.',
  },
  es: {
    subject: 'Restablece tu contraseña - Elysio Experiences',
    hello: 'Hola',
    body: 'Usa este enlace para crear una contraseña nueva:',
    button: 'Crear una contraseña nueva',
    note: 'El enlace vale 1 hora. Si no lo pediste, ignora este mensaje.',
  },
  fr: {
    subject: 'Réinitialisez votre mot de passe - Elysio Experiences',
    hello: 'Bonjour',
    body: 'Utilisez ce lien pour créer un nouveau mot de passe :',
    button: 'Créer un nouveau mot de passe',
    note: 'Le lien est valable 1 heure. Si vous ne l\'avez pas demandé, ignorez ce message.',
  },
};

const sendResetEmail = (user, token, lang) => {
  const text = TEXTS[lang] || TEXTS.en;
  const link = resetLink(token);
  return sendMail({
    to: user.email,
    subject: text.subject,
    text: `${text.hello}:\n\n${text.body}\n${link}\n\n${text.note}`,
    html: `<p>${text.hello}:</p><p>${text.body}</p>`
      + `<p><a href="${link}">${text.button}</a></p><p>${text.note}</p>`,
  });
};

// SMS para enviar a mano, solo a Cuba. Sin tildes y corto: con tildes cabe la
// mitad de letras, y asi va en un solo SMS (160). `?&body=` sirve en Android y iPhone.
const buildResetSms = (user, token) => {
  if (!isCubanPhone(user.phone)) return null;
  const text = `Elysio, clave nueva (vale 1 h): ${resetLink(token)}`;
  return { phone: user.phone, text, url: `sms:${user.phone}?&body=${encodeURIComponent(text)}` };
};

module.exports = {
  RESET_CHANNELS, LINK_MS, REQUEST_MS, hashResetToken, setResetToken, resetLink, canEmailReset, sendResetEmail, buildResetSms,
};
