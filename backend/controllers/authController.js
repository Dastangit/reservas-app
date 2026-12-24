const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const mongoose = require('mongoose');
// otplib 12 a proposito: la 13 depende de un paquete solo ESM (@scure/base),
// que exige Node >= 20.19/22.12 en produccion y no carga en jest sin babel.
const { authenticator } = require('otplib');

// TOTP estandar (RFC 6238, 30 s, 6 digitos). window 1 tolera 30 s de desfase.
authenticator.options = { window: 1 };
const TOTP_STEP_SECONDS = 30;

// Devuelve el paso de tiempo del codigo si es valido, o null. Sirve para
// impedir reutilizar un mismo codigo (replay) dentro de su ventana.
// Un secreto danado cuenta como codigo invalido, nunca como error 500.
const verifyTotpStep = (code, secret) => {
  if (!secret || !/^\d{6}$/.test(code)) return null;
  try {
    const delta = authenticator.checkDelta(code, secret);
    if (delta === null) return null;
    return Math.floor(Date.now() / 1000 / TOTP_STEP_SECONDS) + delta;
  } catch {
    return null;
  }
};
const qrcode = require('qrcode');
const User = require('../models/User');
const Tenant = require('../models/Tenant');
const env = require('../config/env');
const { logAdminAction } = require('../utils/auditLog');
const { notifyAdmins } = require('../utils/pushNotifications');
const { needsWhatsapp, WHATSAPP_REQUIRED_ERROR } = require('../utils/whatsapp');
const {
  needsEmailVerification, readVerificationToken, sendVerificationEmail, sendVerificationInBackground,
} = require('../utils/emailVerification');
const { findByLogin, emailMissing, contactTaken } = require('../utils/accountContact');
const {
  LINK_MS, REQUEST_MS, hashResetToken, setResetToken, canEmailReset, sendResetEmail,
} = require('../utils/passwordReset');

const bcrypt = require('bcryptjs');

// Hash de una contrasena aleatoria: solo se usa para igualar tiempos en login.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

const hashBackupCode = (code) => crypto.createHash('sha256').update(String(code).trim().toUpperCase()).digest('hex');

const generateToken = (id) => {
  return jwt.sign({ id }, env.jwtSecret, { expiresIn: env.jwtExpire });
};

// jwtid unico: sin el, dos tokens emitidos en el mismo segundo eran identicos y
// la rotacion no distinguia el viejo del nuevo.
const generateRefreshToken = (id) => {
  return jwt.sign({ id }, env.jwtRefreshSecret, { expiresIn: env.jwtRefreshExpire, jwtid: crypto.randomUUID() });
};

const generatePendingTwoFactorToken = (id) => {
  // Token de vida corta (5 min), distinto del token de sesión real -- solo
  // sirve para completar el segundo paso del login, no da acceso a nada.
  return jwt.sign({ id, purpose: '2fa_pending' }, env.jwtSecret, { expiresIn: '5m' });
};

exports.register = async (req, res, next) => {
  try {
    const { password, name, phone, phone_whatsapp: phoneWhatsapp, whatsapp_phone: whatsappPhone, role, lang } = req.body;

    const email = req.body.email || undefined;
    const missing = emailMissing({ email, phone });
    if (missing) return res.status(400).json({ success: false, ...missing });

    const tenant = await Tenant.findOne({ domain: env.defaultTenantDomain });
    if (!tenant) {
      return res.status(503).json({ success: false, error: 'Tenant not configured' });
    }

    const taken = await contactTaken({ email, phone }, tenant._id);
    if (taken) return res.status(400).json({ success: false, ...taken });

    const userRole = role || 'tourist';
    // Con anfitriones y organizadores la comunicacion es por WhatsApp.
    const contact = { phone, phone_whatsapp: phoneWhatsapp === true, whatsapp_phone: whatsappPhone || undefined };
    if (needsWhatsapp({ role: userRole, ...contact })) {
      return res.status(400).json({ success: false, error: WHATSAPP_REQUIRED_ERROR, code: 'whatsapp_required' });
    }

    // Hosts y organizadores necesitan aprobacion del admin: no se les entrega
    // sesion hasta entonces (el login tambien lo exige).
    if (userRole !== 'tourist') {
      const user = await User.create({
        email,
        password_hash: password,
        name,
        ...contact,
        role: userRole,
        tenant_id: tenant._id,
      });

      notifyAdmins(tenant._id, {
        title: userRole === 'host' ? 'Nuevo anfitrion por aprobar' : 'Nuevo organizador por aprobar',
        body: `${user.name} (${user.email || user.phone}) se registro y espera aprobacion.`,
        telegramBody: 'Una cuenta nueva espera aprobacion.',
        url: userRole === 'host' ? '/admin/users' : '/admin/organizers',
      });

      return res.status(201).json({
        success: true,
        data: { user_id: user._id, role: user.role, pending_approval: true },
      });
    }

    const refreshTokenPlaceholderId = new mongoose.Types.ObjectId();
    const refreshToken = generateRefreshToken(refreshTokenPlaceholderId);

    const user = await User.create({
      _id: refreshTokenPlaceholderId,
      email,
      password_hash: password,
      name,
      ...contact,
      role: userRole,
      tenant_id: tenant._id,
      refresh_token: refreshToken,
    });

    sendVerificationInBackground(user, lang);
    const token = generateToken(user._id);

    res.status(201).json({
      success: true,
      data: {
        user_id: user._id,
        token,
        refresh_token: refreshToken,
        role: user.role,
        tourist_onboarding: user.tourist_onboarding,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, error: 'Please provide your email or phone and password' });
    }

    const user = await findByLogin(email, '+password_hash');
    // Se compara siempre contra un hash (aunque el usuario no exista) para no
    // revelar por tiempo de respuesta que emails estan registrados.
    const isMatch = user
      ? await user.comparePassword(password)
      : await bcrypt.compare(String(password), DUMMY_HASH);
    if (!user || !isMatch) {
      return res.status(401).json({ success: false, error: 'Invalid credentials' });
    }

    if (user.status !== 'active') {
      return res.status(403).json({ success: false, error: 'Account is not active' });
    }

    if (user.role === 'host' && user.host_status !== 'approved') {
      return res.status(403).json({ success: false, error: 'Your host account is pending admin approval.', code: 'pending_approval' });
    }

    if (user.role === 'organizer' && user.organizer_status !== 'approved') {
      return res.status(403).json({ success: false, error: 'Your organizer account is pending admin approval.', code: 'pending_approval' });
    }

    // Si el usuario tiene 2FA activo, no se entrega el token real todavía --
    // se pide el segundo paso (código TOTP) antes de dar acceso.
    if (user.two_factor?.enabled) {
      const pendingToken = generatePendingTwoFactorToken(user._id);
      return res.json({
        success: true,
        data: { requires_2fa: true, pending_token: pendingToken },
      });
    }

    const token = generateToken(user._id);
    const refreshToken = generateRefreshToken(user._id);

    user.auth.last_login = new Date();
    user.auth.login_count += 1;
    user.refresh_token = refreshToken;
    await user.save();

    res.json({
      success: true,
      data: {
        user_id: user._id,
        token,
        refresh_token: refreshToken,
        role: user.role,
        name: user.name,
        tourist_onboarding: user.tourist_onboarding,
        phone_missing: user.role !== 'admin' && !user.phone,
        whatsapp_missing: needsWhatsapp(user),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Segundo paso del login cuando el usuario tiene 2FA activo: recibe el
// pending_token del primer paso + el código TOTP de 6 dígitos (o un código
// de respaldo), y si es válido, ahí sí entrega el token real de sesión.
exports.verifyTwoFactor = async (req, res, next) => {
  try {
    const { pending_token } = req.body;
    const code = String(req.body.code || '').trim();

    if (!pending_token || !code) {
      return res.status(400).json({ success: false, error: 'pending_token and code are required' });
    }

    let decoded;
    try {
      decoded = jwt.verify(pending_token, env.jwtSecret, { algorithms: ['HS256'] });
    } catch (err) {
      return res.status(401).json({ success: false, error: 'Pending token expired or invalid, please login again' });
    }

    if (decoded.purpose !== '2fa_pending') {
      return res.status(401).json({ success: false, error: 'Invalid token' });
    }

    const user = await User.findById(decoded.id).select('+two_factor.secret +two_factor.backup_codes +two_factor.last_used_step');
    if (!user || !user.two_factor?.enabled) {
      return res.status(401).json({ success: false, error: 'Invalid request' });
    }

    const totpStep = verifyTotpStep(code, user.two_factor.secret);
    // Un codigo ya usado no vale otra vez (alguien que lo vea por encima del
    // hombro no puede reutilizarlo en sus 30-60 s de validez).
    const isValidTotp = totpStep !== null && totpStep > (user.two_factor.last_used_step || 0);
    if (isValidTotp) user.two_factor.last_used_step = totpStep;

    let usedBackupCode = false;
    if (!isValidTotp) {
      const codeHash = hashBackupCode(code);
      if (user.two_factor.backup_codes?.includes(codeHash)) {
        usedBackupCode = true;
        user.two_factor.backup_codes = user.two_factor.backup_codes.filter((c) => c !== codeHash);
      }
    }

    if (!isValidTotp && !usedBackupCode) {
      return res.status(401).json({ success: false, error: 'Invalid 2FA code' });
    }

    const token = generateToken(user._id);
    const refreshToken = generateRefreshToken(user._id);

    user.auth.last_login = new Date();
    user.auth.login_count += 1;
    user.refresh_token = refreshToken;
    await user.save();

    res.json({
      success: true,
      data: {
        user_id: user._id,
        token,
        refresh_token: refreshToken,
        role: user.role,
        name: user.name,
        tourist_onboarding: user.tourist_onboarding,
        phone_missing: user.role !== 'admin' && !user.phone,
        whatsapp_missing: needsWhatsapp(user),
        used_backup_code: usedBackupCode,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Paso 1 de activación: genera un secreto TOTP nuevo (aún no activo) y
// devuelve el QR para escanear con Google Authenticator / Authy.
exports.setupTwoFactor = async (req, res, next) => {
  try {
    // Si ya esta activo, reconfigurarlo equivaldria a desactivarlo sin la
    // contrasena: primero hay que pasar por /2fa/disable.
    if (req.user.two_factor?.enabled) {
      return res.status(400).json({ success: false, error: '2FA is already enabled. Disable it first.' });
    }

    const secretBase32 = authenticator.generateSecret(20);
    const otpauthUrl = authenticator.keyuri(req.user.email, 'Elysio Admin', secretBase32);

    req.user.two_factor.secret = secretBase32;
    req.user.two_factor.enabled = false;
    await req.user.save();

    const qrDataUrl = await qrcode.toDataURL(otpauthUrl);

    res.json({
      success: true,
      data: { qr_code: qrDataUrl, manual_entry_key: secretBase32 },
    });
  } catch (error) {
    next(error);
  }
};

// Paso 2: confirma el código generado por la app de autenticación y recin
// ahí activa 2FA de verdad. Genera códigos de respaldo de un solo uso.
exports.enableTwoFactor = async (req, res, next) => {
  try {
    const code = String(req.body.code || '').trim();

    const user = await User.findById(req.user._id).select('+two_factor.secret');
    if (!user.two_factor?.secret) {
      return res.status(400).json({ success: false, error: 'Run 2FA setup first' });
    }

    const step = verifyTotpStep(code, user.two_factor.secret);
    const isValid = step !== null;
    if (isValid) user.two_factor.last_used_step = step;

    if (!isValid) {
      return res.status(400).json({ success: false, error: 'Invalid code, try again' });
    }

    const backupCodes = Array.from({ length: 10 }, () => crypto.randomBytes(5).toString('hex').toUpperCase());

    user.two_factor.enabled = true;
    // Se guardan hasheados: se muestran una sola vez al admin.
    user.two_factor.backup_codes = backupCodes.map(hashBackupCode);
    await user.save();

    await logAdminAction({
      admin_id: user._id,
      tenant_id: user.tenant_id,
      action: '2fa_enabled',
      target_type: 'User',
      target_id: user._id,
    });

    res.json({
      success: true,
      data: { enabled: true, backup_codes: backupCodes },
    });
  } catch (error) {
    next(error);
  }
};

// Desactivar 2FA -- pide el password de nuevo como confirmación, para que
// no baste con tener la sesión abierta en un dispositivo robado.
exports.disableTwoFactor = async (req, res, next) => {
  try {
    const { password } = req.body;

    const user = await User.findById(req.user._id).select('+password_hash');
    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({ success: false, error: 'Invalid password' });
    }

    user.two_factor.enabled = false;
    user.two_factor.secret = undefined;
    user.two_factor.backup_codes = [];
    await user.save();

    await logAdminAction({
      admin_id: user._id,
      tenant_id: user.tenant_id,
      action: '2fa_disabled',
      target_type: 'User',
      target_id: user._id,
    });

    res.json({ success: true, data: { enabled: false } });
  } catch (error) {
    next(error);
  }
};

exports.refreshToken = async (req, res, _next) => {
  try {
    const { refresh_token } = req.body;

    if (!refresh_token) {
      return res.status(400).json({ success: false, error: 'Refresh token required' });
    }

    const decoded = jwt.verify(refresh_token, env.jwtRefreshSecret, { algorithms: ['HS256'] });
    const user = await User.findById(decoded.id).select('+refresh_token');

    if (!user || user.status !== 'active') {
      return res.status(401).json({ success: false, error: 'Invalid refresh token' });
    }

    if (user.refresh_token !== refresh_token || user.tokenRevoked(decoded)) {
      return res.status(401).json({ success: false, error: 'Refresh token has been revoked' });
    }

    const newToken = generateToken(user._id);
    const newRefreshToken = generateRefreshToken(user._id);

    user.refresh_token = newRefreshToken;
    await user.save();

    res.json({ success: true, data: { token: newToken, refresh_token: newRefreshToken } });
  } catch (error) {
    return res.status(401).json({ success: false, error: 'Invalid refresh token' });
  }
};

exports.logout = async (req, res, next) => {
  try {
    await User.findByIdAndUpdate(req.user._id, { refresh_token: null });
    res.json({ success: true, data: {} });
  } catch (error) {
    next(error);
  }
};

// Marca los pasos de onboarding del turista (bienvenida vista / términos
// vistos) -- se guarda en el servidor para que persista entre dispositivos,
// no solo en localStorage.
exports.updateOnboarding = async (req, res, next) => {
  try {
    const { field } = req.body;
    const allowedFields = ['welcome_seen', 'terms_viewed'];

    if (!allowedFields.includes(field)) {
      return res.status(400).json({ success: false, error: 'Invalid field' });
    }

    req.user.tourist_onboarding = req.user.tourist_onboarding || {};
    req.user.tourist_onboarding[field] = true;
    await req.user.save();

    res.json({ success: true, data: { tourist_onboarding: req.user.tourist_onboarding } });
  } catch (error) {
    next(error);
  }
};

const notifyResetRequest = (user) => notifyAdmins(user.tenant_id, {
  title: 'Solicitud de restablecimiento de contraseña',
  body: `${user.name} (${user.email || user.phone}) solicitó recuperar su contraseña.`,
  telegramBody: 'Un usuario solicitó recuperar su contraseña.',
  url: '/admin/password-resets',
});

// Si el correo automatico falla, la solicitud pasa al admin (salvo que ya haya
// otra mas nueva).
const emailResetInBackground = (user, token, lang) => {
  sendResetEmail(user, token, lang).catch(async (err) => {
    console.error('[Correo] No se envio el enlace de contrasena:', err.message);
    const { modifiedCount } = await User.updateOne(
      { _id: user._id, password_reset_token: hashResetToken(token) },
      { password_reset_auto: false, password_reset_expires: new Date(Date.now() + REQUEST_MS) },
    );
    if (modifiedCount) notifyResetRequest(user);
  }).catch((err) => console.error('[Contrasena] No se paso la solicitud al admin:', err.message));
};

// La persona elige por donde recibir el enlace (utils/passwordReset.js). El
// correo sale solo si hay proveedor; lo demas queda en /admin/password-resets
// para que el admin lo entregue a mano por WhatsApp, SMS o correo.
exports.forgotPassword = async (req, res, next) => {
  try {
    const { email, lang } = req.body;
    const user = await findByLogin(email);

    // Respuesta genérica siempre, exista o no la cuenta -- no revela qué
    // correos o teléfonos están registrados.
    const genericResponse = {
      success: true,
      data: { message: 'If that account is registered, you will receive reset instructions shortly.' },
    };

    if (!user) {
      return res.json(genericResponse);
    }

    const channel = req.body.channel || (user.email ? 'email' : 'whatsapp');
    const auto = canEmailReset(user, channel);
    const token = setResetToken(user, auto ? LINK_MS : REQUEST_MS);
    user.password_reset_channel = channel;
    user.password_reset_auto = auto;
    await user.save();

    if (auto) emailResetInBackground(user, token, lang);
    else notifyResetRequest(user);

    res.json(genericResponse);
  } catch (error) {
    next(error);
  }
};

// Confirma el reset con el token del enlace (automatico o entregado por el admin).
exports.resetPassword = async (req, res, next) => {
  try {
    const { token, new_password } = req.body;

    if (!token || !new_password) {
      return res.status(400).json({ success: false, error: 'Token and new password are required' });
    }

    const user = await User.findOne({
      password_reset_token: hashResetToken(token),
      password_reset_expires: { $gt: new Date() },
    }).select('+password_reset_token +password_reset_expires');

    if (!user) {
      return res.status(400).json({ success: false, error: 'Invalid or expired reset link. Please request a new one.' });
    }

    user.password_hash = new_password; // el pre-save hook del modelo lo hashea
    user.password_reset_token = undefined;
    user.password_reset_expires = undefined;
    user.refresh_token = null; // fuerza a re-loguear en todos los dispositivos
    await user.save();

    res.json({ success: true, data: { message: 'Password updated successfully. You can now log in.' } });
  } catch (error) {
    next(error);
  }
};

// Confirma el correo con el token del enlace. Repetirlo tambien responde bien
// (doble clic, o un antivirus que abre los enlaces antes que la persona).
exports.verifyEmail = async (req, res, next) => {
  try {
    const link = readVerificationToken(req.body.token);
    const user = link && await User.findOne({ _id: link.id, email: link.email }).select('email_verified_at');
    if (!user) {
      return res.status(400).json({ success: false, error: 'Invalid or expired link. Please request a new one.', code: 'link_invalid' });
    }
    if (!user.email_verified_at) {
      await User.updateOne({ _id: user._id }, { email_verified_at: new Date() });
    }
    res.json({ success: true, data: { verified: true } });
  } catch (error) {
    next(error);
  }
};

exports.resendVerification = async (req, res, next) => {
  try {
    if (!req.user.email || !needsEmailVerification(req.user)) {
      return res.json({ success: true, data: { sent: false } });
    }
    try {
      await sendVerificationEmail(req.user, req.body.lang);
    } catch (err) {
      console.error('[Correo] No se envio la verificacion:', err.message);
      return res.status(502).json({ success: false, error: 'The email could not be sent. Try again later.', code: 'email_failed' });
    }
    res.json({ success: true, data: { sent: true } });
  } catch (error) {
    next(error);
  }
};
