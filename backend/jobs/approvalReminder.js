const cron = require('node-cron');
const Booking = require('../models/Booking');
const { notifyUser } = require('../utils/pushNotifications');
const { alertIfUnresponsive } = require('../utils/ownerReputation');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const toMessages = (texts) => Object.fromEntries(
  Object.entries(texts).map(([lang, [title, body]]) => [lang, { title, body }]),
);

const EXPIRED_TOURIST = toMessages({
  es: ['Solicitud caducada', 'El alojamiento no respondió a tiempo. Puedes pedir otras fechas u otro alojamiento.'],
  en: ['Request expired', 'The stay did not answer in time. You can request other dates or another stay.'],
  fr: ['Demande expirée', 'Le logement n\'a pas répondu à temps. Vous pouvez demander d\'autres dates ou un autre logement.'],
});
const EXPIRED_HOST = toMessages({
  es: ['Solicitud caducada', 'Una solicitud de reserva caducó sin respuesta. Responde a tiempo para no perder clientes.'],
  en: ['Request expired', 'A booking request expired without an answer. Reply in time so you do not lose guests.'],
  fr: ['Demande expirée', 'Une demande de réservation a expiré sans réponse. Répondez à temps pour ne pas perdre de clients.'],
});
const UPCOMING_TOURIST = toMessages({
  es: ['Tu estancia se acerca', '¿Sigues yendo? Si ya no vas, cancela gratis desde tu reserva para liberar las fechas.'],
  en: ['Your stay is coming up', 'Still going? If not, cancel for free from your booking to free the dates.'],
  fr: ['Votre séjour approche', 'Vous venez toujours ? Sinon, annulez gratuitement depuis votre réservation pour libérer les dates.'],
});

// Solicitudes sin respuesta pasado su plazo (respond_by; las antiguas sin
// plazo, 24 h desde que se crearon): caducan y se avisa a las dos partes.
const expirePendingRequests = async (now = new Date()) => {
  const overdue = await Booking.find({
    status: 'pending_approval',
    $or: [
      { respond_by: { $lt: now } },
      { respond_by: null, created_at: { $lt: new Date(now.getTime() - DAY_MS) } },
    ],
  }).select('_id tenant_id tourist_id host_id');

  let expired = 0;
  for (const b of overdue) {
    const result = await Booking.updateOne(
      { _id: b._id, status: 'pending_approval' },
      {
        $set: { status: 'expired' },
        $push: { status_history: { status: 'expired', changed_at: now, changed_by: 'system' } },
      },
    );
    if (result.modifiedCount !== 1) continue;
    expired += 1;
    notifyUser(b.tourist_id, { messages: EXPIRED_TOURIST, url: `/booking/summary/${b._id}` });
    notifyUser(b.host_id, { messages: EXPIRED_HOST, url: '/host/bookings' });
    // Un fallo del aviso no debe frenar las demas caducidades.
    await alertIfUnresponsive(b.host_id, b.tenant_id)
      .catch((error) => console.error('[Cron] Error en aviso de anfitrion sin responder:', error.message));
  }
  return expired;
};

// Recordatorio 48 h antes de la llegada (o al momento, si se acepto con menos
// tiempo) con la opcion de cancelar gratis: quien ya no va libera las fechas
// en vez de no presentarse.
const remindUpcomingStays = async (now = new Date()) => {
  const upcoming = await Booking.find({
    status: 'approved',
    reminder_sent_at: null,
    check_in: { $gt: new Date(now.getTime() - DAY_MS), $lte: new Date(now.getTime() + 2 * DAY_MS) },
  }).select('_id tourist_id');

  for (const b of upcoming) {
    const result = await Booking.updateOne(
      { _id: b._id, reminder_sent_at: null },
      { $set: { reminder_sent_at: now } },
    );
    if (result.modifiedCount === 1) {
      notifyUser(b.tourist_id, { messages: UPCOMING_TOURIST, url: `/booking/summary/${b._id}` });
    }
  }
  return upcoming.length;
};

const runRequestJobs = async () => {
  try {
    await expirePendingRequests();
    await remindUpcomingStays();
  } catch (error) {
    console.error('[Cron] Error en plazos de solicitudes:', error.message);
  }
};

// Cada 5 minutos: el plazo mas corto para aceptar es de 1 h.
const startApprovalReminderCron = () => {
  cron.schedule('*/5 * * * *', runRequestJobs);
  console.info('[Cron] Request deadlines job started (every 5 min)');
};

module.exports = { startApprovalReminderCron, expirePendingRequests, remindUpcomingStays };
