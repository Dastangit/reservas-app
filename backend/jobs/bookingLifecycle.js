const cron = require('node-cron');
const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const noShow = require('../utils/noShow');
const reviews = require('../utils/reviews');

const DAY_MS = 24 * 60 * 60 * 1000;

// Margen tras el check-out / la excursion antes de completar automaticamente:
// deja tiempo al host u organizador para reportar un problema.
const AUTO_COMPLETE_AFTER_MS = DAY_MS;

// Antes, una reserva solo pasaba a "completed" si el host pulsaba el boton.
// Como la comision mensual y las resenas dependen de ese estado, el host que
// no lo pulsaba no pagaba comision ni recibia resenas.
const autoCompleteBookings = async () => {
  const cutoff = new Date(Date.now() - AUTO_COMPLETE_AFTER_MS);
  const result = await Booking.updateMany(
    { status: 'approved', check_out: { $lt: cutoff }, ...noShow.noOpenCase },
    {
      $set: { status: 'completed' },
      $push: { status_history: { status: 'completed', changed_at: new Date(), changed_by: 'system' } },
    },
  );
  return result.modifiedCount;
};

const autoCompleteExperienceBookings = async () => {
  const candidates = await ExperienceBooking.find({ status: 'approved', ...noShow.noOpenCase })
    .populate('experience_id', 'date duration_hours')
    .select('_id experience_id');

  const now = Date.now();
  const dueIds = candidates
    .filter((b) => {
      const exp = b.experience_id;
      if (!exp?.date) return false;
      const endsAt = new Date(exp.date).getTime() + (Number(exp.duration_hours) || 0) * 60 * 60 * 1000;
      return endsAt + AUTO_COMPLETE_AFTER_MS < now;
    })
    .map((b) => b._id);

  if (dueIds.length === 0) return 0;

  const result = await ExperienceBooking.updateMany(
    { _id: { $in: dueIds }, status: 'approved', ...noShow.noOpenCase },
    {
      $set: { status: 'completed' },
      $push: { status_history: { status: 'completed', changed_at: new Date(), changed_by: 'system' } },
    },
  );
  return result.modifiedCount;
};

// Ya no hay tarifa: una reserva de antes que se quedo esperando el pago no
// avanza nunca. Se cancela para que no bloquee fechas ni el limite del turista.
const cancelLegacyUnpaid = async () => {
  const result = await Booking.updateMany(
    { status: 'pending_payment' },
    {
      $set: { status: 'cancelled' },
      $push: { status_history: { status: 'cancelled', changed_at: new Date(), changed_by: 'system' } },
    },
    { runValidators: false, strict: false },
  );
  return result.modifiedCount;
};

const runBookingLifecycle = async () => {
  try {
    const legacy = await cancelLegacyUnpaid();
    if (legacy > 0) console.info(`[Cron] Lifecycle: ${legacy} reservas antiguas sin pagar canceladas`);
    const noShows = await noShow.runNoShowDeadlines();
    if (noShows > 0) console.info(`[Cron] Lifecycle: ${noShows} casos «no vino» cerrados por silencio`);
    const completed = await autoCompleteBookings();
    const completedExp = await autoCompleteExperienceBookings();
    const moved = await reviews.runReviewDeadlines();
    if (completed + completedExp + moved > 0) {
      console.info(`[Cron] Lifecycle: ${completed} reservas y ${completedExp} reservas de excursion completadas, ${moved} resenas avanzadas`);
    }
  } catch (error) {
    console.error('[Cron] Error en booking lifecycle:', error.message);
  }
};

const startBookingLifecycleCron = () => {
  // Cada hora; los cambios son idempotentes. Corre antes del cron de comisiones (6am).
  cron.schedule('15 * * * *', runBookingLifecycle);
  console.info('[Cron] Booking lifecycle job started (hourly)');
};

module.exports = {
  startBookingLifecycleCron, runBookingLifecycle, AUTO_COMPLETE_AFTER_MS,
};
