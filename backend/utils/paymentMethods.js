const { normalizeCountry } = require('./countries');
const { maskContacts } = require('./contactMask');

// Formas de pago que acepta el dueno de un anuncio. El cliente le paga a el, en
// persona y al recibir el servicio: la plataforma no cobra ni guarda cuentas.
// Solo entran formas que se pueden usar en ese momento (por eso no hay depositos
// en tienda, que serian un adelanto). Mismas listas en
// frontend/js/utils/paymentMethods.js.
const GLOBAL_METHODS = ['cash', 'card', 'bank_transfer', 'paypal', 'wise', 'revolut', 'usdt'];

const COUNTRY_METHODS = {
  AR: ['mercado_pago', 'modo'],
  BO: ['qr_simple'],
  BR: ['pix', 'mercado_pago', 'picpay'],
  CL: ['mercado_pago', 'mach'],
  CO: ['bre_b', 'nequi', 'daviplata', 'mercado_pago'],
  CR: ['sinpe_movil'],
  EC: ['deuna'],
  ES: ['bizum'],
  MX: ['mercado_pago'],
  PA: ['yappy'],
  PE: ['yape', 'plin', 'mercado_pago'],
  PR: ['ath_movil'],
  US: ['zelle', 'venmo', 'cash_app'],
  UY: ['mercado_pago'],
  VE: ['pago_movil', 'zelle'],
};

// Paises con lista propia, sin las mundiales: en Cuba no operan (o tienen
// sanciones) PayPal, Wise, Revolut ni Zelle.
const EXCLUSIVE_METHODS = {
  CU: ['cash', 'transfermovil', 'enzona', 'qvapay', 'usdt'],
};
// Tampoco se admiten escritas a mano en «otra».
const BLOCKED_OTHER = {
  CU: /pay\W*pal|\bwise\b|revolut|zelle|venmo|cash\W*app|stripe/i,
};

const ALL_METHODS = [...new Set([
  ...GLOBAL_METHODS, ...Object.values(COUNTRY_METHODS).flat(), ...Object.values(EXCLUSIVE_METHODS).flat(),
])];
const OTHER_MAX = 40;
// Un numero de cuenta, tarjeta o telefono; «50 USD» o «24/7» si caben.
const OTHER_MAX_DIGITS = 4;

const methodsForCountry = (country) => {
  const code = normalizeCountry(country);
  return EXCLUSIVE_METHODS[code] || [...GLOBAL_METHODS, ...(COUNTRY_METHODS[code] || [])];
};

const fail = (code, error) => ({ code, error });

// Valida lo que marco el dueno para el pais del anuncio. Devuelve { value }
// (orden canonico, sin repetidos) o { code, error }.
function normalizePaymentMethods(input, country) {
  const raw = input && typeof input === 'object' ? input : {};
  const allowed = methodsForCountry(country);
  const chosen = Array.isArray(raw.methods) ? raw.methods : [];
  if (chosen.some((m) => !allowed.includes(m))) {
    return fail('payment_method_unavailable', 'A payment method is not available in the country of this listing');
  }

  const other = typeof raw.other === 'string'
    ? raw.other.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, OTHER_MAX) : '';
  if (other) {
    if (maskContacts(other).masked || other.replace(/\D/g, '').length > OTHER_MAX_DIGITS) {
      return fail('payment_other_contact', 'Only name the payment method: no phone numbers, emails, links or account numbers');
    }
    if (BLOCKED_OTHER[normalizeCountry(country)]?.test(other)) {
      return fail('payment_method_unavailable', 'A payment method is not available in the country of this listing');
    }
  }

  if (!chosen.length && !other) {
    return fail('payment_methods_required', 'Choose at least one payment method');
  }
  return { value: { methods: allowed.filter((m) => chosen.includes(m)), ...(other ? { other } : {}) } };
}

const hasPaymentMethods = (value, country) => !normalizePaymentMethods(value, country).error;

// Al editar un alojamiento: se revisan si llegan o si cambia el pais (las que
// tenia pueden no existir alli). null = nada que cambiar.
function paymentMethodsUpdate(property, updates) {
  const country = normalizeCountry(updates.location?.country) || property.location?.country;
  if (updates.payment_methods === undefined && country === property.location?.country) return null;
  return normalizePaymentMethods(updates.payment_methods ?? property.payment_methods, country);
}

// Un evento gratis no necesita formas de pago.
const isFreePricing = (pricing) => Array.isArray(pricing) && pricing.length > 0
  && pricing.every((p) => Number(p?.amount) === 0);

// Eventos y series. `existing` es el documento que se edita (si hay). Devuelve
// { value } (null si es gratis), { code, error } o null si no hay nada que revisar.
function eventPaymentMethods(fields, existing) {
  const country = normalizeCountry(fields.location?.country) || existing?.location?.country;
  if (existing && fields.payment_methods === undefined && fields.pricing === undefined
    && country === existing.location?.country) return null;
  if (isFreePricing(fields.pricing ?? existing?.pricing)) return { value: null };
  return normalizePaymentMethods(fields.payment_methods ?? existing?.payment_methods, country);
}

// Si se quito alguna de las que habia (anadir no le quita nada al cliente).
function paymentMethodsRemoved(before, after) {
  if (!before || !after) return false;
  const now = after.methods || [];
  return (before.methods || []).some((m) => !now.includes(m))
    || Boolean(before.other && before.other !== after.other);
}

// Solo el texto libre nuevo necesita que lo mire el admin.
const otherTextChanged = (before, after) => Boolean(after?.other) && after.other !== before?.other;

module.exports = {
  ALL_METHODS,
  GLOBAL_METHODS,
  COUNTRY_METHODS,
  EXCLUSIVE_METHODS,
  OTHER_MAX,
  methodsForCountry,
  normalizePaymentMethods,
  hasPaymentMethods,
  paymentMethodsUpdate,
  eventPaymentMethods,
  isFreePricing,
  paymentMethodsRemoved,
  otherTextChanged,
};
