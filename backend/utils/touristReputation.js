const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const User = require('../models/User');
const { notifyAdmins } = require('./pushNotifications');
const {
  activeMarks, marksExpireAt, touristLevel, touristLimits, addMarkUpdate,
} = require('./bookingRules');

// Servicios cumplidos del cliente (estancias y eventos completados).
async function completedServices(touristId, tenantId) {
  const [stays, events] = await Promise.all([
    Booking.countDocuments({ tenant_id: tenantId, tourist_id: touristId, status: 'completed' }),
    ExperienceBooking.countDocuments({ tenant_id: tenantId, tourist_id: touristId, status: 'completed' }),
  ]);
  return stays + events;
}

// Lo que el dueno ve del cliente antes de aceptar, y los limites que se le aplican.
async function touristStanding(touristId, tenantId, now = new Date()) {
  const [user, completed] = await Promise.all([
    User.findOne({ _id: touristId, tenant_id: tenantId }).select('reliability email_verified_at'),
    completedServices(touristId, tenantId),
  ]);
  const level = touristLevel(user, completed, now);
  return {
    level,
    completed_services: completed,
    marks: activeMarks(user, now),
    marks_expire_at: marksExpireAt(user, now),
    email_verified: Boolean(user?.email_verified_at),
    limits: touristLimits(level),
  };
}

// Lo que ve el dueno de cada cliente con una solicitud pendiente (id -> nivel,
// servicios cumplidos y marcas), sin los limites de su cuenta.
async function pendingStandings(bookings, tenantId) {
  const ids = [...new Set(bookings
    .filter((b) => b.status === 'pending_approval' && b.tourist_id)
    .map((b) => String(b.tourist_id._id || b.tourist_id)))];
  return new Map(await Promise.all(ids.map(async (id) => {
    const shown = await touristStanding(id, tenantId);
    delete shown.limits;
    delete shown.marks_expire_at;
    return [id, shown];
  })));
}

// Limite que impide enviar otra solicitud ({ code, error }), o null si puede.
async function requestLimitError(touristId, tenantId) {
  const [standing, usage] = await Promise.all([
    touristStanding(touristId, tenantId), touristUsage(touristId, tenantId),
  ]);
  if (usage.pending >= standing.limits.pending) {
    return {
      code: 'request_limit',
      error: 'You have too many pending requests. Wait for an answer or cancel one before creating another.',
    };
  }
  if (usage.accepted >= standing.limits.accepted) {
    return {
      code: 'accepted_limit',
      error: 'You already have as many upcoming bookings as your account allows. Complete or cancel one first.',
    };
  }
  return null;
}

// Cuanto lleva usado de sus limites: solicitudes sin respuesta y reservas
// aceptadas que aun no terminaron. Alojamientos y eventos cuentan juntos.
async function touristUsage(touristId, tenantId, now = new Date()) {
  const base = { tenant_id: tenantId, tourist_id: touristId };
  const [pendingStays, acceptedStays, pendingEvents, approvedEvents] = await Promise.all([
    Booking.countDocuments({ ...base, status: 'pending_approval' }),
    Booking.countDocuments({ ...base, status: 'approved', check_out: { $gt: now } }),
    ExperienceBooking.countDocuments({ ...base, status: 'pending_approval' }),
    ExperienceBooking.find({ ...base, status: 'approved' })
      .select('experience_id').populate('experience_id', 'date duration_hours'),
  ]);
  const acceptedEvents = approvedEvents.filter(({ experience_id: exp }) => (
    exp?.date && exp.date.getTime() + (Number(exp.duration_hours) || 0) * 60 * 60 * 1000 > now.getTime()
  )).length;
  return { pending: pendingStays + pendingEvents, accepted: acceptedStays + acceptedEvents };
}

// Suma una falta (0.5 cancelacion tardia, 1 no se presento). Al llegar a 2
// marcas se avisa al admin, que puede quitar el limite o bloquear la cuenta.
async function recordFault(touristId, tenantId, amount, now = new Date()) {
  const before = activeMarks(await User.findById(touristId).select('reliability'), now);
  await User.updateOne({ _id: touristId, tenant_id: tenantId }, addMarkUpdate(amount, now), { updatePipeline: true });
  if (before < 2 && before + amount >= 2) {
    notifyAdmins(tenantId, {
      title: 'Cliente con 2 marcas',
      body: `Un cliente (${String(touristId).slice(-6)}) llego a 2 marcas y queda limitado a 1 solicitud.`,
      telegramBody: `Un cliente (${String(touristId).slice(-6)}) llego a 2 marcas y queda limitado a 1 solicitud.`,
      url: '/admin/users',
    });
  }
}

module.exports = {
  completedServices, touristStanding, touristUsage, pendingStandings, requestLimitError, recordFault,
};
