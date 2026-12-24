const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { mailerEnabled, sendMail } = require('./mailer');

// Confirmar el correo con un enlace (paso 3d). Solo se exige cuando hay
// proveedor de correo (utils/mailer.js): registrarse y mirar no lo piden,
// enviar una solicitud y publicar si (middleware requireVerifiedEmail).
const PURPOSE = 'verify_email';
const LINK_HOURS = 24;

const TEXTS = {
  en: {
    subject: 'Confirm your email - Elysio Experiences',
    hello: 'Hello',
    body: 'Confirm your email to send booking requests or publish listings:',
    button: 'Confirm my email',
    note: `The link works for ${LINK_HOURS} hours. If you did not create this account, ignore this message.`,
  },
  es: {
    subject: 'Confirma tu correo - Elysio Experiences',
    hello: 'Hola',
    body: 'Confirma tu correo para enviar solicitudes de reserva o publicar anuncios:',
    button: 'Confirmar mi correo',
    note: `El enlace vale ${LINK_HOURS} horas. Si no creaste esta cuenta, ignora este mensaje.`,
  },
  fr: {
    subject: 'Confirmez votre e-mail - Elysio Experiences',
    hello: 'Bonjour',
    body: 'Confirmez votre e-mail pour envoyer des demandes de réservation ou publier des annonces :',
    button: 'Confirmer mon e-mail',
    note: `Le lien est valable ${LINK_HOURS} heures. Si vous n'avez pas créé ce compte, ignorez ce message.`,
  },
};

const needsEmailVerification = (user) => mailerEnabled() && user.role !== 'admin' && !user.email_verified_at;

// Token firmado en vez de guardado: si un correo tarda y se pide otro, los dos
// enlaces valen. `purpose` impide usarlo como sesion (middleware/auth.js) y
// `email` lo anula si la cuenta cambia de correo.
const verificationToken = (user) => jwt.sign(
  { id: user._id, email: user.email, purpose: PURPOSE },
  env.jwtSecret,
  { expiresIn: `${LINK_HOURS}h` },
);

// { id, email } del enlace, o null si no es valido o caduco.
const readVerificationToken = (token) => {
  try {
    const decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
    return decoded.purpose === PURPOSE ? { id: decoded.id, email: decoded.email } : null;
  } catch {
    return null;
  }
};

// Sin el nombre de la cuenta: lo escribe quien se registra, y con un correo ajeno
// serviria para mandar mensajes a otros en nuestro nombre.
const sendVerificationEmail = async (user, lang) => {
  const text = TEXTS[lang] || TEXTS.en;
  const link = `${env.frontendUrl}/verify-email?token=${verificationToken(user)}`;
  return sendMail({
    to: user.email,
    subject: text.subject,
    text: `${text.hello}:\n\n${text.body}\n${link}\n\n${text.note}`,
    html: `<p>${text.hello}:</p><p>${text.body}</p>`
      + `<p><a href="${link}">${text.button}</a></p><p>${text.note}</p>`,
  });
};

module.exports = { needsEmailVerification, readVerificationToken, sendVerificationEmail };
