const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { clientIp } = require('../utils/clientIp');
const { parseLogin } = require('../utils/accountContact');

// La IP sale de utils/clientIp.js (la real del usuario cuando la peticion llega
// por Vercel con el secreto). Aun asi los limites sensibles van por IP + cuenta:
// un atacante sigue limitado por cuenta, y un usuario legitimo no queda
// bloqueado por los intentos de otros si comparte IP.
const ipKey = (req) => ipKeyGenerator(clientIp(req));
// La cuenta que se intenta usar (`email` admite correo o telefono), normalizada:
// escribir el telefono de otra forma no da intentos nuevos.
const accountKey = (req) => {
  const login = parseLogin(req.body?.email || req.body?.phone);
  return login?.email || login?.phone || String(req.body?.email || '').trim().toLowerCase();
};

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `${ipKey(req)}:${accountKey(req)}`,
  message: { success: false, error: 'Too many login attempts, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Login fallido solo por IP: el limite de arriba es por cuenta, y probar una
// contrasena comun contra muchos emails desde una IP solo lo frenaba el
// limite general. Los logins correctos no cuentan, para no bloquear a quienes
// comparten IP (CGNAT, wifi de un hotel).
const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: ipKey,
  skipSuccessfulRequests: true,
  message: { success: false, error: 'Too many failed login attempts from this network, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Bucket separado del de login -- probar el reset de contraseña varias
// veces no debe consumir los intentos de login de la misma IP, ni viceversa.
const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `${ipKey(req)}:${accountKey(req) || String(req.body?.token || '').slice(0, 16)}`,
  message: { success: false, error: 'Too many password reset attempts, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});

const apiLimiter = rateLimit({
  keyGenerator: ipKey,
  windowMs: 60 * 1000,
  max: 100,
  message: { success: false, error: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Limite por usuario autenticado (no por IP): protege la cuota de Cloudinary.
const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => String(req.user?._id || ipKey(req)),
  message: { success: false, error: 'Too many uploads, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Id de cuenta del pending_token del 2FA, solo si la firma es valida. Con
// jwt.decode cualquiera podia fabricar un token con el id del admin y agotar
// su cupo, dejandolo sin poder entrar aunque tuviera el codigo correcto.
const pendingTokenUserId = (token) => {
  try {
    const decoded = jwt.verify(String(token || ''), env.jwtSecret, { algorithms: ['HS256'] });
    return decoded.purpose === '2fa_pending' ? decoded.id : null;
  } catch (_error) {
    return null;
  }
};

// 2FA: el codigo tiene 6 digitos, asi que se limita por cuenta. Un token
// invalido cuenta por IP.
const twoFactorLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => {
    const userId = pendingTokenUserId(req.body?.pending_token);
    return userId ? `user:${userId}` : ipKey(req);
  },
  message: { success: false, error: 'Too many 2FA attempts, please try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Registro: por IP + email para frenar altas masivas sin bloquear a todos
// si la IP resulta ser compartida.
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `${ipKey(req)}:${accountKey(req)}`,
  message: { success: false, error: 'Too many registration attempts, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Registro solo por IP: el limite de arriba se saltaba cambiando el email, y
// cada cuenta nueva trae su cupo de reservas sin pagar (que bloquean fechas).
// Holgado porque en algunos paises muchos usuarios comparten IP (CGNAT).
const registerIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: ipKey,
  message: { success: false, error: 'Too many accounts created from this network, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Reenvio del enlace para confirmar el correo: por cuenta (va detras de protect).
const emailVerificationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  keyGenerator: (req) => `user:${req.user._id}`,
  message: { success: false, error: 'Too many emails requested, please try again in an hour', code: 'email_limit' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Poner o cambiar el correo propio: pide la contrasena y puede enviar un correo.
const emailChangeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => `user:${req.user._id}`,
  message: { success: false, error: 'Too many attempts, please try again in an hour', code: 'email_limit' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Chat: consultas periodicas y envios, por cuenta (van detras de protect). El
// de IP, holgado, solo frena a quien insiste sin sesion.
const chatIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1000,
  keyGenerator: ipKey,
  message: { success: false, error: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => `user:${req.user._id}`,
  message: { success: false, error: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

const chatSendLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req) => `user:${req.user._id}`,
  message: { success: false, error: 'You are sending messages too fast, wait a minute', code: 'chat_too_fast' },
  standardHeaders: true,
  legacyHeaders: false,
});

const reportLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `user:${req.user._id}`,
  message: { success: false, error: 'Too many reports today, please try again tomorrow', code: 'report_limit' },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = {
  chatIpLimiter,
  chatLimiter,
  chatSendLimiter,
  reportLimiter,
  emailChangeLimiter,
  emailVerificationLimiter,
  loginLimiter,
  loginIpLimiter,
  passwordResetLimiter,
  apiLimiter,
  uploadLimiter,
  twoFactorLimiter,
  registerLimiter,
  registerIpLimiter,
};
