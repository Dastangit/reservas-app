const cron = require('node-cron');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const ExperienceWaitlist = require('../models/ExperienceWaitlist');
const { promoteNextWaitlistEntry } = require('../utils/experienceWaitlist');

// Las reservas de alojamiento ya no tienen plazo de pago (no hay tarifa):
// este job solo vence lo de las excursiones.

// Vence las reservas de excursion que el admin no aprobo dentro de las 24h.
// NO es un plazo de pago -- no hay fee de plataforma de por medio (se
// decidio no cobrar dos veces al cliente, ver plan del modulo secc. 2).
// Libera los cupos y promueve al siguiente en la lista de espera si aplica.
const expireExperienceHolds = async () => {
  try {
    const expired = await ExperienceBooking.find({
      status: 'pending_approval',
      hold_expires_at: { $lt: new Date() },
    }).select('_id tenant_id experience_id num_spots');

    let count = 0;
    for (const booking of expired) {
      // Atomico: si el admin la aprobo/rechazo en el mismo instante, no se
      // liberan los cupos dos veces.
      const result = await ExperienceBooking.updateOne(
        { _id: booking._id, status: 'pending_approval' },
        {
          $set: { status: 'expired' },
          $push: { status_history: { status: 'expired', changed_at: new Date(), changed_by: 'system' } },
        },
      );
      if (result.modifiedCount !== 1) continue;
      count += 1;

      await Experience.updateOne(
        { _id: booking.experience_id, tenant_id: booking.tenant_id },
        { $inc: { current_participants: -booking.num_spots } },
      );

      await promoteNextWaitlistEntry(booking.tenant_id, booking.experience_id);
    }

    if (count > 0) {
      console.info(`[Cron] Expired ${count} experience booking holds`);
    }
  } catch (error) {
    console.error('[Cron] Error expiring experience holds:', error.message);
  }
};

// Vence los reclamos de lista de espera que no se confirmaron dentro de su
// ventana (ver computeClaimWindowMs), libera el cupo reservado y promueve
// al siguiente en la fila.
const expireWaitlistClaims = async () => {
  try {
    const expired = await ExperienceWaitlist.find({
      status: 'notified',
      claim_expires_at: { $lt: new Date() },
    }).select('_id tenant_id experience_id num_spots_requested');

    let count = 0;
    for (const entry of expired) {
      const result = await ExperienceWaitlist.updateOne(
        { _id: entry._id, status: 'notified' },
        { $set: { status: 'expired' } },
      );
      if (result.modifiedCount !== 1) continue;
      count += 1;

      await Experience.updateOne(
        { _id: entry.experience_id, tenant_id: entry.tenant_id },
        { $inc: { current_participants: -entry.num_spots_requested } },
      );

      await promoteNextWaitlistEntry(entry.tenant_id, entry.experience_id);
    }

    if (count > 0) {
      console.info(`[Cron] Expired ${count} waitlist claims`);
    }
  } catch (error) {
    console.error('[Cron] Error expiring waitlist claims:', error.message);
  }
};

const runHoldExpiry = async () => {
  await expireExperienceHolds();
  await expireWaitlistClaims();
};

const startHoldExpiryCron = () => {
  cron.schedule('*/5 * * * *', runHoldExpiry);
  console.info('[Cron] Hold expiry job started (every 5 minutes)');
};

module.exports = { startHoldExpiryCron, runHoldExpiry };
