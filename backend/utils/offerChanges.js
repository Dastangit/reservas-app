const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const { notifyAdmins } = require('./pushNotifications');
const { normalizeServices, offerChanges, removedAmenities } = require('./propertyServices');
const { paymentMethodsRemoved } = require('./paymentMethods');

// Reservas que todavia no terminaron y pueden verse afectadas por un cambio.
const AFFECTED_STATUSES = ['pending_approval', 'approved'];

// Si el anfitrion (o el admin) cambia lo que ofrece una propiedad y no es una
// mejora clara, se marca cada reserva futura (el turista lo ve en su reserva y
// puede presentar un reclamo) y se avisa al admin. `before` es la propiedad
// antes del cambio (toObject) y `updates` lo que se guarda. Devuelve cuantas
// reservas se marcaron.
async function flagOfferChanges(tenantId, before, updates) {
  const changes = [];
  if (updates.services !== undefined) {
    const prev = normalizeServices(before.services).value;
    const next = normalizeServices(updates.services).value;
    if (prev && next) changes.push(...offerChanges(prev, next));
  }
  if (updates.amenities !== undefined && removedAmenities(before.amenities, updates.amenities).length) {
    changes.push('amenities');
  }
  if (paymentMethodsRemoved(before.payment_methods, updates.payment_methods)) changes.push('payment_methods');
  if (changes.length === 0) return 0;

  const result = await Booking.updateMany(
    {
      tenant_id: tenantId,
      property_id: before._id,
      status: { $in: AFFECTED_STATUSES },
      check_out: { $gt: new Date() },
    },
    { $set: { offer_changed_at: new Date() }, $addToSet: { offer_changes: { $each: changes } } },
  );

  if (result.modifiedCount > 0) {
    notifyAdmins(tenantId, {
      title: 'Un alojamiento con reservas cambió lo que ofrece',
      body: `"${before.name}" cambió: ${changes.join(', ')}. Afecta a ${result.modifiedCount} reserva(s); los turistas lo ven en su reserva y pueden reclamar.`,
      url: '/admin/properties',
    });
  }
  return result.modifiedCount;
}

// Lo mismo para un evento cuando el organizador quita una forma de pago. Se
// compara con la copia de cada reserva: quien ya no la tenia no recibe aviso.
async function flagEventPaymentChange(tenantId, before, after) {
  if (!paymentMethodsRemoved(before.payment_methods, after)) return 0;
  const bookings = await ExperienceBooking.find({
    tenant_id: tenantId, experience_id: before._id, status: { $in: AFFECTED_STATUSES },
  }).select('payment_methods').lean();
  const affected = bookings.filter((b) => paymentMethodsRemoved(b.payment_methods, after)).map((b) => b._id);
  if (affected.length === 0) return 0;

  const result = await ExperienceBooking.updateMany(
    { _id: { $in: affected }, tenant_id: tenantId },
    { $set: { offer_changed_at: new Date() }, $addToSet: { offer_changes: 'payment_methods' } },
  );
  notifyAdmins(tenantId, {
    title: 'Un evento con reservas quitó una forma de pago',
    body: `"${before.title}" afecta a ${result.modifiedCount} reserva(s); los clientes lo ven en su reserva.`,
    url: '/admin/experiences',
  });
  return result.modifiedCount;
}

module.exports = { flagOfferChanges, flagEventPaymentChange, AFFECTED_STATUSES };
