const Experience = require('../models/Experience');
const ExperienceWaitlist = require('../models/ExperienceWaitlist');
const { takeSpots, releaseSpots, pushToExperienceUser } = require('./experienceBookings');

// Nunca mas de 2h, y nunca mas de la mitad del tiempo que falta para que
// empiece la excursion. Si falta menos de 1h, no se promueve automatico
// (no da tiempo util a notificar-esperar-reclamar).
function computeClaimWindowMs(experienceDate) {
  const ONE_HOUR = 60 * 60 * 1000;
  const msRemaining = new Date(experienceDate) - new Date();
  if (msRemaining < ONE_HOUR) return null;
  return Math.min(2 * ONE_HOUR, Math.floor(msRemaining / 2));
}

// Al liberarse cupos (rechazo, cancelacion, hold vencido, reclamo vencido),
// reserva el cupo atomicamente para el siguiente en la lista de espera, le avisa y le
// da una ventana de tiempo para reclamarlo via POST /waitlist/:id/claim.
// El incremento de current_participants pasa ACA (no en claimWaitlistSpot)
// para que nadie mas pueda robarse el cupo mientras el candidato decide.
async function promoteNextWaitlistEntry(tenantId, experienceId) {
  const experience = await Experience.findOne({ _id: experienceId, tenant_id: tenantId });
  // Cancelada o en revision: no se podria reclamar la plaza.
  if (!experience || !['active', 'full'].includes(experience.status)) return null;

  const next = await ExperienceWaitlist.findOne({
    tenant_id: tenantId,
    experience_id: experienceId,
    status: 'waiting',
  }).sort({ position: 1 });

  if (!next) return null;

  const claimWindowMs = computeClaimWindowMs(experience.date);
  if (claimWindowMs === null) return null; // no queda tiempo util antes de la excursion

  const spots = next.num_spots_requested;
  if (!await takeSpots(tenantId, experienceId, spots)) return null; // no alcanzan los cupos liberados

  // Atomico: dos liberaciones a la vez no promueven dos veces a la misma persona.
  const promoted = await ExperienceWaitlist.findOneAndUpdate(
    { _id: next._id, status: 'waiting' },
    {
      $set: {
        status: 'notified', notified_at: new Date(), claim_expires_at: new Date(Date.now() + claimWindowMs),
      },
    },
    { returnDocument: 'after' },
  );
  if (!promoted) {
    await releaseSpots(tenantId, experienceId, spots);
    return null;
  }

  pushToExperienceUser(promoted.tourist_id, 'waitlist', `/experiences/${experienceId}/waitlist/${promoted._id}/claim`);
  return promoted;
}

module.exports = { computeClaimWindowMs, promoteNextWaitlistEntry };
