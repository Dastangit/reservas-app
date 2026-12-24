const User = require('../models/User');
const { normalizePhone, isValidPhone, isCubanPhone } = require('./phone');

// Con que entra una cuenta: el telefono (obligatorio) o el correo (se pide
// siempre; solo es opcional con un telefono de Cuba).
// Los dos son unicos por tenant (indices parciales en models/User.js).
const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const normalizeEmail = (value) => String(value ?? '').trim().toLowerCase();

// { email } o { phone } segun lo que se escribio, o null si no es ninguno. El
// telefono se acepta sin el + o con 00 delante, pero siempre con codigo de pais.
const parseLogin = (value) => {
  const text = String(value ?? '').trim();
  if (text.includes('@')) {
    const email = normalizeEmail(text);
    return EMAIL_FORMAT.test(email) ? { email } : null;
  }
  const phone = `+${normalizePhone(text).replace(/^(\+|00)/, '')}`;
  return isValidPhone(phone) ? { phone } : null;
};

// Cuentas anteriores al indice unico pueden repetir telefono: entonces no se
// adivina cual es (entran con su correo).
const findByLogin = async (value, select = '') => {
  const query = parseLogin(value);
  if (!query) return null;
  const users = await User.find(query).select(select).limit(2);
  return users.length === 1 ? users[0] : null;
};

const TAKEN = {
  email: { code: 'email_taken', error: 'Email already registered' },
  phone: { code: 'phone_taken', error: 'Phone already registered' },
};

// Falta el correo ({ code, error }), o null.
const emailMissing = ({ email, phone }) => (email || isCubanPhone(phone)
  ? null
  : { code: 'email_required', error: 'Email is required' });

// El correo o el telefono ya es de otra cuenta ({ code, error }), o null.
const contactTaken = async ({ email, phone }, tenantId, exceptId = null) => {
  const other = { tenant_id: tenantId, ...(exceptId ? { _id: { $ne: exceptId } } : {}) };
  if (email && await User.exists({ ...other, email })) return TAKEN.email;
  if (phone && await User.exists({ ...other, phone })) return TAKEN.phone;
  return null;
};

module.exports = { EMAIL_FORMAT, normalizeEmail, parseLogin, findByLogin, emailMissing, contactTaken, TAKEN };
