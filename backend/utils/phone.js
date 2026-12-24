// Telefono de contacto de cada cuenta: el admin lo necesita para hablar con
// anfitriones, organizadores y turistas. Formato internacional (E.164, el que
// usa wa.me): + y codigo de pais, sin espacios ni guiones.
const INTL_PHONE = /^\+[1-9]\d{7,14}$/;

const normalizePhone = (value) => String(value ?? '').trim().replace(/[\s\-().]/g, '');

const isValidPhone = (value) => INTL_PHONE.test(normalizePhone(value));

// En Cuba mucha gente no tiene correo: alli es opcional y hay SMS para recuperar
// la contrasena. Recibe el telefono ya normalizado.
const isCubanPhone = (phone) => String(phone ?? '').startsWith('+53');

const PHONE_FORMAT_ERROR = 'Phone must include country code, e.g. +34600000000';

module.exports = { INTL_PHONE, normalizePhone, isValidPhone, isCubanPhone, PHONE_FORMAT_ERROR };
