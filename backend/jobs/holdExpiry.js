const cron = require('node-cron');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const ExperienceWaitlist = require('../models/ExperienceWaitlist');
const { promoteNextWaitlistEntry } = require('../utils/experienceWaitlist');
const { alertIfUnresponsive } = require('../utils/ownerReputation');
const {
  pushToExperienceUser, releaseSpots, holdsSpots, transitionExperienceBooking,
} = require('../utils/experienceBookings');

// Caduca las solicitudes de eventos que el organizador no respondio en su plazo
// (respond_by; las antiguas, hold_expires_at) y avisa a las dos partes. Solo
// devuelve plazas si las tenia (lista de espera o reservas antiguas).
// Las de alojamiento caducan en jobs/approvalReminder.js.
const expireExperienceHolds = async (now = new Date()) => {
  try {
    const overdue = await ExperienceBooking.find({
      status: 'pending_approval',
      $or: [
        { respond_by: { $lt: now } },
        { respond_by: null, hold_expires_at: { $lt: now } },
      ],
    }).select('_id tenant_id experience_id organizer_id tourist_id num_spots holds_spots');

    let count = 0;
    for (const booking of overdue) {
      // Atomico: si la aceptaron o rechazaron en el mismo instante, no se
      // liberan los cupos dos veces.
      if (!await transitionExperienceBooking(booking._id, 'pending_approval', { status: 'expired' }, 'system')) continue;
      count += 1;

      if (holdsSpots(booking)) {
        await releaseSpots(booking.tenant_id, booking.experience_id, booking.num_spots);
        await promoteNextWaitlistEntry(booking.tenant_id, booking.experience_id);
      }
      pushToExperienceUser(booking.tourist_id, 'expired_tourist', `/experiences/${booking.experience_id}`);
      pushToExperienceUser(booking.organizer_id, 'expired_organizer', '/organizer/bookings');
      await alertIfUnresponsive(booking.organizer_id, booking.tenant_id, 'organizer')
        .catch((error) => console.error('[Cron] Error en aviso de organizador sin responder:', error.message));
    }

    if (count > 0) {
      console.info(`[Cron] Expired ${count} experience booking requests`);
    }
  } catch (error) {
    console.error('[Cron] Error expiring experience holds:', error.message);
  }
};

// Recordatorio 48 h antes del evento (o al momento, si se acepto con menos
// tiempo) con la opcion de cancelar gratis.
const remindUpcomingExperiences = async (now = new Date()) => {
  try {
    const soon = await Experience.find({
      date: { $gt: now, $lte: new Date(now.getTime() + 48 * 60 * 60 * 1000) },
    }).select('_id');
    if (soon.length === 0) return;
    const bookings = await ExperienceBooking.find({
      status: 'approved', reminder_sent_at: null, experience_id: { $in: soon.map((e) => e._id) },
    }).select('_id tourist_id');
    for (const b of bookings) {
      const result = await ExperienceBooking.updateOne(
        { _id: b._id, status: 'approved', reminder_sent_at: null }, { $set: { reminder_sent_at: now } },
      );
      if (result.modifiedCount === 1) pushToExperienceUser(b.tourist_id, 'upcoming', '/experience-bookings');
    }
  } catch (error) {
    console.error('[Cron] Error en recordatorios de eventos:', error.message);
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
  await remindUpcomingExperiences();
};

const startHoldExpiryCron = () => {
  cron.schedule('*/5 * * * *', runHoldExpiry);
  console.info('[Cron] Hold expiry job started (every 5 minutes)');
};

module.exports = { startHoldExpiryCron, runHoldExpiry };
