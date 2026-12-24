const Booking = require('../models/Booking');
const { notifyAdmins } = require('./pushNotifications');

// Tasa de respuesta del anfitrion (plan: «Faltas de los duenos»). Dejar caducar
// una solicitud no marca, pero se ve en su cuenta y, tras 3 seguidas sin
// respuesta, se avisa al admin. Las que resolvio el admin o el sistema, o que
// cancelo el cliente antes de la respuesta, no cuentan ni a favor ni en contra.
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

async function hostResponseStats(hostId, tenantId, now = new Date()) {
  const since = new Date(now.getTime() - RESPONSE_WINDOW_DAYS * DAY_MS);
  const base = { tenant_id: tenantId, host_id: hostId };
  const [answered, expired, pending] = await Promise.all([
    Booking.countDocuments({ ...base, status_history: answeredBy(hostId, since) }),
    Booking.countDocuments({ ...base, status: 'expired', status_history: expiredSince(since) }),
    Booking.countDocuments({ ...base, status: 'pending_approval' }),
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

// Solicitudes caducadas desde la ultima que contesto el propio anfitrion.
async function expiredStreak(hostId, tenantId) {
  const base = { tenant_id: tenantId, host_id: hostId };
  const answered = await Booking.find({ ...base, status_history: answeredBy(hostId) }).select('status_history');
  const last = answered
    .flatMap((b) => b.status_history)
    .filter((h) => ['approved', 'rejected'].includes(h.status) && h.changed_by === String(hostId))
    .reduce((max, h) => (!max || h.changed_at > max ? h.changed_at : max), null);
  return Booking.countDocuments({ ...base, status: 'expired', status_history: expiredSince(last) });
}

// Se llama tras cada caducidad: avisa una sola vez por racha, al llegar a 3.
async function alertIfUnresponsive(hostId, tenantId) {
  if (await expiredStreak(hostId, tenantId) !== EXPIRED_STREAK_ALERT) return false;
  const body = `Un anfitrion (${String(hostId).slice(-6)}) dejo caducar ${EXPIRED_STREAK_ALERT} solicitudes seguidas. Conviene escribirle.`;
  notifyAdmins(tenantId, {
    title: 'Anfitrion sin responder', body, telegramBody: body, url: '/admin/bookings',
  });
  return true;
}

module.exports = { hostResponseStats, expiredStreak, alertIfUnresponsive };
