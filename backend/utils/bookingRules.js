// Freno a las reservas falsas (plan, paso 3). Reservar es gratis, asi que:
// - una solicitud pendiente NO ocupa fechas: solo la reserva aceptada;
// - el dueno acepta en un plazo que depende de cuanto falte para el servicio;
// - cada cliente tiene limites segun su reputacion (servicios cumplidos y marcas).

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Estados de una reserva de alojamiento que ocupan sus fechas.
const DATE_BLOCKING_STATUSES = ['approved'];

// Plazo para aceptar: 1 h si falta menos de 24 h, 6 h si falta hasta 7 dias y
// 24 h si falta mas (nunca mas de 24 h: la web promete aprobar en 24 h).
function responseDeadline(serviceStart, now = new Date()) {
  const remaining = new Date(serviceStart).getTime() - now.getTime();
  let window = 24 * HOUR_MS;
  if (remaining < DAY_MS) window = HOUR_MS;
  else if (remaining <= 7 * DAY_MS) window = 6 * HOUR_MS;
  return new Date(now.getTime() + window);
}

// Las marcas se borran si pasa un ano sin ninguna falta nueva.
const MARKS_EXPIRE_MS = 365 * DAY_MS;

function activeMarks(user, now = new Date()) {
  const r = user?.reliability;
  if (!r?.marks || !r.last_fault_at) return 0;
  if (now.getTime() - new Date(r.last_fault_at).getTime() >= MARKS_EXPIRE_MS) return 0;
  return r.marks;
}

// Cuando se borran las marcas vigentes (null si no tiene).
function marksExpireAt(user, now = new Date()) {
  if (!activeMarks(user, now)) return null;
  return new Date(new Date(user.reliability.last_fault_at).getTime() + MARKS_EXPIRE_MS);
}

const LIMITS = {
  new: { pending: 3, accepted: 2 },
  reliable: { pending: 5, accepted: 5 },
  limited: { pending: 1, accepted: 1 },
};

// Nivel del cliente: 'limited' con 2 marcas o mas (salvo que el admin le haya
// quitado el limite), 'reliable' con al menos un servicio cumplido y menos de
// una marca, y 'new' en el resto de casos.
function touristLevel(user, completedServices, now = new Date()) {
  const marks = activeMarks(user, now);
  if (marks >= 2 && !user?.reliability?.limits_lifted) return 'limited';
  if (completedServices >= 1 && marks < 1) return 'reliable';
  return 'new';
}

function touristLimits(level) {
  return LIMITS[level] || LIMITS.new;
}

// Cancelar es siempre gratis; si faltan menos de 24 h para el servicio
// (una reserva ya aceptada), cuenta media marca.
const LATE_CANCEL_MS = DAY_MS;
function isLateCancel(serviceStart, now = new Date()) {
  return new Date(serviceStart).getTime() - now.getTime() < LATE_CANCEL_MS;
}

// Actualizacion atomica para sumar una falta: si las marcas ya caducaron,
// se empieza de cero. Devuelve el pipeline de updateOne.
function addMarkUpdate(amount, now = new Date()) {
  const expired = { $lte: ['$reliability.last_fault_at', new Date(now.getTime() - MARKS_EXPIRE_MS)] };
  const missing = { $eq: [{ $ifNull: ['$reliability.last_fault_at', null] }, null] };
  return [{
    $set: {
      'reliability.marks': {
        $add: [{ $cond: [{ $or: [missing, expired] }, 0, { $ifNull: ['$reliability.marks', 0] }] }, amount],
      },
      'reliability.last_fault_at': now,
    },
  }];
}

// Marcas que dejan estas faltas (de la mas vieja a la mas nueva): un ano sin
// faltas las borra. La usa quitar una marca, que recalcula desde el historial.
function marksFromFaults(faults) {
  let marks = 0;
  let last = null;
  for (const { amount, at } of faults) {
    if (last && at.getTime() - last.getTime() >= MARKS_EXPIRE_MS) marks = 0;
    marks += amount;
    last = at;
  }
  return { marks, last };
}

module.exports = {
  marksFromFaults,
  DATE_BLOCKING_STATUSES,
  responseDeadline,
  activeMarks,
  marksExpireAt,
  touristLevel,
  touristLimits,
  isLateCancel,
  addMarkUpdate,
  MARKS_EXPIRE_MS,
  LIMITS,
};
