const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const User = require('../models/User');
const { notifyAdmins } = require('./pushNotifications');
const {
  activeMarks, touristLevel, touristLimits, addMarkUpdate,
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
    email_verified: Boolean(user?.email_verified_at),
    limits: touristLimits(level),
  };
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

module.exports = { completedServices, touristStanding, recordFault };
