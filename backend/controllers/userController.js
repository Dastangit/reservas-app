const User = require('../models/User');
const { touristStanding, touristUsage } = require('../utils/touristReputation');
const { ownerResponseStats } = require('../utils/ownerReputation');
const { activeMarks, marksExpireAt } = require('../utils/bookingRules');
const { needsEmailVerification, sendVerificationInBackground } = require('../utils/emailVerification');
const { EMAIL_FORMAT, normalizeEmail, contactTaken, emailMissing } = require('../utils/accountContact');
const { logAdminAction } = require('../utils/auditLog');
const { parsePagination } = require('../utils/helpers');
const { normalizePhone, isValidPhone, PHONE_FORMAT_ERROR } = require('../utils/phone');
const { needsWhatsapp, WHATSAPP_REQUIRED_ERROR } = require('../utils/whatsapp');

const MIN_PASSWORD = 8;
const asTrimmedString = (value, max) => String(value ?? '').trim().slice(0, max);

exports.getProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    res.json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
};

exports.updateProfile = async (req, res, next) => {
  try {
    const { name, phone, whatsapp_phone, phone_whatsapp, bio } = req.body;

    // El telefono es la via de contacto del admin: no se puede borrar (salvo
    // el admin) y debe ir con codigo de pais. Anfitriones y organizadores
    // necesitan ademas un numero con WhatsApp (el telefono marcado o uno aparte).
    if (phone !== undefined && !isValidPhone(phone) && !(req.user.role === 'admin' && !normalizePhone(phone))) {
      return res.status(400).json({ success: false, error: PHONE_FORMAT_ERROR });
    }
    if (whatsapp_phone !== undefined && normalizePhone(whatsapp_phone) && !isValidPhone(whatsapp_phone)) {
      return res.status(400).json({ success: false, error: PHONE_FORMAT_ERROR });
    }

    const user = await User.findById(req.user._id);

    if (name && String(name).trim()) user.name = asTrimmedString(name, 100);
    if (phone !== undefined) user.phone = normalizePhone(phone);
    if (whatsapp_phone !== undefined) user.whatsapp_phone = normalizePhone(whatsapp_phone);
    if (phone_whatsapp !== undefined) user.phone_whatsapp = Boolean(phone_whatsapp);
    if (bio !== undefined) user.profile.bio = asTrimmedString(bio, 2000);

    // Solo si cambia algun numero: un cambio de nombre o bio de una cuenta
    // antigua sin WhatsApp no se bloquea (requireWhatsapp frena al publicar).
    const touchesContact = [phone, whatsapp_phone, phone_whatsapp].some((v) => v !== undefined);
    if (touchesContact && needsWhatsapp(user)) {
      return res.status(400).json({ success: false, error: WHATSAPP_REQUIRED_ERROR, code: 'whatsapp_required' });
    }
    // Solo si cambia: una cuenta antigua con el telefono repetido puede guardar su nombre.
    if (user.isModified('phone')) {
      const taken = await contactTaken({ phone: user.phone }, user.tenant_id, user._id);
      if (taken) return res.status(400).json({ success: false, ...taken });
      // El correo solo es opcional con un telefono de Cuba.
      const missing = user.role !== 'admin' && emailMissing(user);
      if (missing) return res.status(400).json({ success: false, ...missing });
    }

    await user.save();

    res.json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
};

exports.changePassword = async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;

    if (!current_password || !new_password) {
      return res.status(400).json({ success: false, error: 'Both passwords are required' });
    }

    if (typeof new_password !== 'string' || new_password.length < MIN_PASSWORD || new_password.length > 128) {
      return res.status(400).json({ success: false, error: `New password must be at least ${MIN_PASSWORD} characters` });
    }

    const user = await User.findById(req.user._id).select('+password_hash');

    const isMatch = await user.comparePassword(current_password);
    if (!isMatch) {
      return res.status(401).json({ success: false, error: 'Current password is incorrect' });
    }

    user.password_hash = new_password;
    // Cierra las sesiones de otros dispositivos (el refresh token deja de valer).
    user.refresh_token = null;
    await user.save();

    res.json({ success: true, data: { relogin_required: true } });
  } catch (error) {
    next(error);
  }
};

exports.getUserById = async (req, res, next) => {
  try {
    const user = await User.findOne({ _id: req.params.id, tenant_id: req.tenantId });
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    res.json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
};

exports.getUsers = async (req, res, next) => {
  try {
    const { role, status } = req.query;
    const { page, limit, skip } = parsePagination(req.query);
    const filter = { tenant_id: req.tenantId };
    if (role) filter.role = String(role);
    if (status) filter.status = String(status);
    // Buscador del admin: nombre, correo o telefono (con o sin espacios).
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q) {
      const like = (text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const phone = normalizePhone(q);
      filter.$or = [{ name: like(q) }, { email: like(q) }, ...(phone ? [{ phone: like(phone) }, { whatsapp_phone: like(phone) }] : [])];
    }

    const total = await User.countDocuments(filter);
    const users = await User.find(filter)
      .skip(skip)
      .limit(limit)
      .sort({ created_at: -1 });

    res.json({
      success: true,
      data: users,
      pagination: {
        total,
        page,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Recuadro «Tu cuenta»: cada persona ve siempre su propio nivel, limites y
// marcas (cliente) o su tasa de respuesta (anfitrion u organizador). El 10 % del
// dueno sale de /commissions/my.
exports.getMyStanding = async (req, res, next) => {
  try {
    const { _id: id, role } = req.user;
    // Falta confirmar el correo (siempre false con el correo apagado).
    const unverified = needsEmailVerification(req.user);
    const data = { role, email_unverified: unverified, email_missing: unverified && !req.user.email };
    if (role === 'tourist') {
      const [standing, used] = await Promise.all([
        touristStanding(id, req.tenantId), touristUsage(id, req.tenantId),
      ]);
      Object.assign(data, standing, { used });
    } else if (role === 'host' || role === 'organizer') {
      data.response = await ownerResponseStats(id, req.tenantId, role);
      Object.assign(data, {
        marks: activeMarks(req.user), marks_expire_at: marksExpireAt(req.user), marks_suspended_at: req.user.marks_suspended_at || null,
      });
    }
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

// Correo nuevo en la cuenta: hay que confirmarlo otra vez, y un enlace de
// contrasena pendiente (pudo ir a la direccion equivocada) deja de valer.
const setEmail = (user, email) => {
  user.email = email || undefined;
  user.email_verified_at = undefined;
  user.password_reset_token = undefined;
  user.password_reset_expires = undefined;
};

// La propia persona pone o corrige su correo. Pide la contrasena: con el correo
// se entra en la cuenta.
exports.updateMyEmail = async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body.email);
    const user = await User.findById(req.user._id).select('+password_hash');
    if (!(await user.comparePassword(String(req.body.current_password)))) {
      return res.status(400).json({ success: false, error: 'Current password is incorrect', code: 'wrong_password' });
    }
    if (email !== user.email) {
      const taken = await contactTaken({ email }, user.tenant_id, user._id);
      if (taken) return res.status(400).json({ success: false, ...taken });
      setEmail(user, email);
      await user.save();
      sendVerificationInBackground(user, req.body.lang);
    }
    res.json({ success: true, data: { email: user.email, email_unverified: needsEmailVerification(user) } });
  } catch (error) {
    next(error);
  }
};

// El admin corrige el contacto de una cuenta (correo o telefono mal escrito).
// La cuenta, su contrasena y sus reservas siguen igual: no hay que registrarse
// de nuevo. El correo solo puede quedar vacio con telefono de Cuba; el telefono (y el WhatsApp de los duenos), no.
exports.updateUserContact = async (req, res, next) => {
  try {
    const user = await User.findOne({ _id: req.params.id, tenant_id: req.tenantId, role: { $ne: 'admin' } });
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const email = normalizeEmail(req.body.email);
    const phone = normalizePhone(req.body.phone);
    const whatsapp = normalizePhone(req.body.whatsapp_phone);
    if (email && !EMAIL_FORMAT.test(email)) {
      return res.status(400).json({ success: false, error: 'Invalid email', code: 'email_invalid' });
    }
    if (!isValidPhone(phone) || (whatsapp && !isValidPhone(whatsapp))) {
      return res.status(400).json({ success: false, error: PHONE_FORMAT_ERROR, code: 'phone_invalid' });
    }

    const missing = emailMissing({ email, phone });
    if (missing) return res.status(400).json({ success: false, ...missing });

    const previous = { email: user.email, phone: user.phone, whatsapp_phone: user.whatsapp_phone };
    if (email !== (user.email || '')) setEmail(user, email);
    user.phone = phone;
    user.whatsapp_phone = whatsapp || undefined;
    user.phone_whatsapp = req.body.phone_whatsapp === true;
    if (needsWhatsapp(user)) {
      return res.status(400).json({ success: false, error: WHATSAPP_REQUIRED_ERROR, code: 'whatsapp_required' });
    }
    const taken = await contactTaken({
      email: user.isModified('email') ? email : null, phone: user.isModified('phone') ? phone : null,
    }, req.tenantId, user._id);
    if (taken) return res.status(400).json({ success: false, ...taken });

    const emailChanged = user.isModified('email');
    await user.save();
    if (emailChanged) sendVerificationInBackground(user, req.body.lang);

    logAdminAction({
      tenant_id: req.tenantId,
      admin_id: req.user._id,
      action: 'update_user_contact',
      target_type: 'User',
      target_id: user._id,
      metadata: { name: user.name, previous },
    });

    res.json({
      success: true,
      data: {
        _id: user._id, email: user.email, phone: user.phone, phone_whatsapp: user.phone_whatsapp, whatsapp_phone: user.whatsapp_phone,
      },
    });
  } catch (error) {
    next(error);
  }
};
