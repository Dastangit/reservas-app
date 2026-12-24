const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const { notifyAdmins } = require('./pushNotifications');

// Tasa de respuesta del anfitrion o del organizador (plan: «Faltas de los duenos»). Dejar caducar
// una solicitud no marca, pero se ve en su cuenta y, tras 3 seguidas sin
// respuesta, se avisa al admin. Las que resolvio el admin o el sistema, o que
// cancelo el cliente antes de la respuesta, no cuentan ni a favor ni en contra.
const OWNERS = {
  host: { Model: Booking, field: 'host_id', label: 'anfitrion', title: 'Anfitrion sin responder', url: '/admin/bookings' },
  organizer: {
    Model: ExperienceBooking, field: 'organizer_id', label: 'organizador', title: 'Organizador sin responder', url: '/admin/experience-bookings',
  },
};
const DAY_MS = 24 * 60 * 60 * 1000;
const RESPONSE_WINDOW_DAYS = 90;
const EXPIRED_STREAK_ALERT = 3;

const answeredBy = (ownerId, since) => ({
  $elemMatch: {
    status: { $in: ['approved', 'rejected'] },
    changed_by: String(ownerId),
    ...(since ? { changed_at: { $gte: since } } : {}),
  },
});
const expiredSince = (since) => ({
  $elemMatch: { status: 'expired', ...(since ? { changed_at: { $gt: since } } : {}) },
});

async function ownerResponseStats(ownerId, tenantId, role = 'host', now = new Date()) {
  const { Model, field } = OWNERS[role];
  const since = new Date(now.getTime() - RESPONSE_WINDOW_DAYS * DAY_MS);
  const base = { tenant_id: tenantId, [field]: ownerId };
  const [answered, expired, pending] = await Promise.all([
    Model.countDocuments({ ...base, status_history: answeredBy(ownerId, since) }),
    Model.countDocuments({ ...base, status: 'expired', status_history: expiredSince(since) }),
    Model.countDocuments({ ...base, status: 'pending_approval' }),
  ]);
  const total = answered + expired;
  return {
    window_days: RESPONSE_WINDOW_DAYS,
    answered,
    expired,
    pending,
    // null: aun no hay solicitudes con las que calcularla.
    rate: total ? Math.round((answered / total) * 100) : null,
  };
}

// Solicitudes caducadas desde la ultima que contesto el propio dueno.
async function expiredStreak(ownerId, tenantId, role = 'host') {
  const { Model, field } = OWNERS[role];
  const base = { tenant_id: tenantId, [field]: ownerId };
  const answered = await Model.find({ ...base, status_history: answeredBy(ownerId) }).select('status_history');
  const last = answered
    .flatMap((b) => b.status_history)
    .filter((h) => ['approved', 'rejected'].includes(h.status) && h.changed_by === String(ownerId))
    .reduce((max, h) => (!max || h.changed_at > max ? h.changed_at : max), null);
  return Model.countDocuments({ ...base, status: 'expired', status_history: expiredSince(last) });
}

// Se llama tras cada caducidad: avisa una sola vez por racha, al llegar a 3.
async function alertIfUnresponsive(ownerId, tenantId, role = 'host') {
  const { label, title, url } = OWNERS[role];
  if (await expiredStreak(ownerId, tenantId, role) !== EXPIRED_STREAK_ALERT) return false;
  const body = `Un ${label} (${String(ownerId).slice(-6)}) dejo caducar ${EXPIRED_STREAK_ALERT} solicitudes seguidas. Conviene escribirle.`;
  notifyAdmins(tenantId, {
    title, body, telegramBody: body, url,
  });
  return true;
}

module.exports = { ownerResponseStats, expiredStreak, alertIfUnresponsive };
