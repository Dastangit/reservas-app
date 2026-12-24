const User = require('../models/User');
const { touristStanding, touristUsage } = require('../utils/touristReputation');
const { ownerResponseStats } = require('../utils/ownerReputation');
const { activeMarks, marksExpireAt } = require('../utils/bookingRules');
const { needsEmailVerification } = require('../utils/emailVerification');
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
    const data = { role, email_unverified: needsEmailVerification(req.user) };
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
