const crypto = require('crypto');
const Commission = require('../models/Commission');
const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const Property = require('../models/Property');
const Experience = require('../models/Experience');
const User = require('../models/User');
const { notifyAdmins, notifyUser } = require('./pushNotifications');

const COMMISSION_RATE = 0.10;
const DAY_MS = 24 * 60 * 60 * 1000;
// Plazo para pagar y dias de los recordatorios, contados desde que nace la deuda.
const COMMISSION_DUE_DAYS = 7;
const REMINDER_DAYS = [3, 6];
// Tras el recordatorio del dia 6 se espera al menos esto antes de suspender:
// nadie queda suspendido sin los dos recordatorios (aunque el job se retrase).
const MIN_NOTICE_BEFORE_SUSPENSION_MS = DAY_MS;
const SUSPENSION_REASON = 'unpaid_commission';

const roundMoney = (n) => Math.round(Number(n) * 100) / 100;
const commissionAmount = (base, rate = COMMISSION_RATE) => roundMoney(base * rate);

// Suma por moneda los tramos de una reserva de evento.
const experienceTotalsByCurrency = (paymentInfo = []) => {
  const totals = new Map();
  for (const p of paymentInfo) {
    if (!p?.currency || !(Number(p.amount) > 0)) continue;
    const cur = String(p.currency).toUpperCase();
    totals.set(cur, roundMoney((totals.get(cur) || 0) + Number(p.amount)));
  }
  return totals;
};

const dueDate = (startsAt) => new Date(new Date(startsAt).getTime() + COMMISSION_DUE_DAYS * DAY_MS);

// Crea la deuda (idempotente: indice unico booking_id + currency).
const createCommission = async (doc) => {
  try {
    await Commission.create(doc);
    return true;
  } catch (error) {
    if (error.code === 11000) return false;
    throw error;
  }
};

const ownerHasNoShow = (booking) => Boolean(booking.owner_no_show);

// Marca la reserva como ya procesada para no volver a mirarla cada dia.
const markProcessed = (Model, id, now) => Model.updateOne({ _id: id }, { $set: { commission_at: now } });

// Una deuda por cada estancia completada que aun no la tiene.
const createStayCommissions = async (now = new Date()) => {
  const bookings = await Booking.find({ status: 'completed', commission_at: null })
    .select('tenant_id host_id property_id check_out total_amount currency owner_no_show')
    .populate('property_id', 'title currency');
  let created = 0;
  for (const b of bookings) {
    if (ownerHasNoShow(b) || !(Number(b.total_amount) > 0)) {
      await markProcessed(Booking, b._id, now);
      continue;
    }
    const currency = (b.currency || b.property_id?.currency || 'USD').toUpperCase();
    const ok = await createCommission({
      tenant_id: b.tenant_id,
      owner_id: b.host_id,
      service_type: 'stay',
      booking_id: b._id,
      property_id: b.property_id?._id || b.property_id,
      listing_title: b.property_id?.title,
      service_ended_at: b.check_out,
      base_amount: roundMoney(b.total_amount),
      currency,
      rate: COMMISSION_RATE,
      amount: commissionAmount(b.total_amount),
      starts_at: now,
      due_at: dueDate(now),
    });
    if (ok) created += 1;
    await markProcessed(Booking, b._id, now);
  }
  return created;
};

// Una deuda por cada moneda de cada reserva de evento completada.
const createExperienceCommissions = async (now = new Date()) => {
  const bookings = await ExperienceBooking.find({ status: 'completed', commission_at: null })
    .select('tenant_id organizer_id experience_id payment_info owner_no_show')
    .populate('experience_id', 'title date duration_hours');
  let created = 0;
  for (const b of bookings) {
    if (ownerHasNoShow(b)) {
      await markProcessed(ExperienceBooking, b._id, now);
      continue;
    }
    const exp = b.experience_id;
    const endedAt = exp?.date
      ? new Date(new Date(exp.date).getTime() + (Number(exp.duration_hours) || 0) * 60 * 60 * 1000)
      : undefined;
    for (const [currency, total] of experienceTotalsByCurrency(b.payment_info)) {
      const ok = await createCommission({
        tenant_id: b.tenant_id,
        owner_id: b.organizer_id,
        service_type: 'experience',
        booking_id: b._id,
        experience_id: exp?._id || exp,
        listing_title: exp?.title,
        service_ended_at: endedAt,
        base_amount: total,
        currency,
        rate: COMMISSION_RATE,
        amount: commissionAmount(total),
        starts_at: now,
        due_at: dueDate(now),
      });
      if (ok) created += 1;
    }
    await markProcessed(ExperienceBooking, b._id, now);
  }
  return created;
};

// Texto del aviso al dueno, en el idioma de cada dispositivo.
const formatAmount = (c) => `${c.amount} ${c.currency}`;
const reminderMessages = (c, day) => {
  const due = c.due_at.toISOString().slice(0, 10);
  const title = c.listing_title ? ` (${c.listing_title})` : '';
  if (day === 6) {
    return {
      es: { title: 'Tu 10 % vence mañana', body: `Debes ${formatAmount(c)}${title}. Si no se paga antes del ${due}, tus anuncios dejarán de mostrarse.` },
      en: { title: 'Your 10% is due tomorrow', body: `You owe ${formatAmount(c)}${title}. If it is not paid by ${due}, your listings will be hidden.` },
      fr: { title: 'Vos 10 % sont dus demain', body: `Vous devez ${formatAmount(c)}${title}. Sans paiement avant le ${due}, vos annonces seront masquées.` },
    };
  }
  return {
    es: { title: 'Recordatorio: 10 % pendiente', body: `Debes ${formatAmount(c)}${title}. Plazo: ${due}.` },
    en: { title: 'Reminder: 10% pending', body: `You owe ${formatAmount(c)}${title}. Due: ${due}.` },
    fr: { title: 'Rappel : 10 % en attente', body: `Vous devez ${formatAmount(c)}${title}. Échéance : ${due}.` },
  };
};

// Pagina del dueno con sus deudas (la misma para anfitriones y organizadores).
const OWNER_PANEL_URL = '/commissions';

// Recordatorios de los dias 3 y 6 (cada uno una sola vez, por update condicional).
const sendReminders = async (now = new Date()) => {
  let sent = 0;
  for (const day of REMINDER_DAYS) {
    const field = day === 3 ? 'reminded_day3_at' : 'reminded_day6_at';
    const threshold = new Date(now.getTime() - day * DAY_MS);
    const due = await Commission.find({ status: 'open', starts_at: { $lte: threshold }, [field]: null });
    for (const c of due) {
      const r = await Commission.updateOne({ _id: c._id, status: 'open', [field]: null }, { $set: { [field]: now } });
      if (r.modifiedCount === 0) continue;
      // El dia 3 no hace falta si ya toca el 6 (job parado varios dias).
      if (day === 3 && now.getTime() - c.starts_at.getTime() >= 6 * DAY_MS) continue;
      notifyUser(c.owner_id, { messages: reminderMessages(c, day), url: OWNER_PANEL_URL });
      sent += 1;
    }
  }
  return sent;
};

// Deudas que suspenden: abiertas, vencidas y con el recordatorio del dia 6
// enviado hace al menos MIN_NOTICE_BEFORE_SUSPENSION_MS.
const overdueFilter = (now = new Date()) => ({
  status: 'open',
  due_at: { $lte: now },
  reminded_day6_at: { $ne: null, $lte: new Date(now.getTime() - MIN_NOTICE_BEFORE_SUSPENSION_MS) },
});

const suspendOwner = async (tenantId, ownerId, now = new Date()) => {
  const r = await User.updateOne(
    { _id: ownerId, tenant_id: tenantId, debt_suspended_at: null },
    { $set: { debt_suspended_at: now } },
  );
  // Solo los anuncios que no estaban ya suspendidos por otra razon.
  await Property.updateMany(
    { tenant_id: tenantId, host_id: ownerId, suspended: { $ne: true } },
    { $set: { suspended: true, suspension_reason: SUSPENSION_REASON, suspended_at: now } },
  );
  await Experience.updateMany(
    { tenant_id: tenantId, organizer_id: ownerId, suspended: { $ne: true } },
    { $set: { suspended: true, suspension_reason: SUSPENSION_REASON, suspended_at: now } },
  );
  return r.modifiedCount > 0;
};

const reopenOwner = async (tenantId, ownerId) => {
  const r = await User.updateOne(
    { _id: ownerId, tenant_id: tenantId, debt_suspended_at: { $ne: null } },
    { $set: { debt_suspended_at: null } },
  );
  const filter = { tenant_id: tenantId, suspended: true, suspension_reason: SUSPENSION_REASON };
  const unset = { $set: { suspended: false }, $unset: { suspension_reason: '', suspended_at: '' } };
  await Property.updateMany({ ...filter, host_id: ownerId }, unset);
  await Experience.updateMany({ ...filter, organizer_id: ownerId }, unset);
  return r.modifiedCount > 0;
};

const ownerHasOverdue = async (tenantId, ownerId, now = new Date()) => Boolean(
  await Commission.exists({ ...overdueFilter(now), tenant_id: tenantId, owner_id: ownerId }),
);

// Suspende a quien tiene deudas vencidas y reabre a quien ya no las tiene.
const applySuspensions = async (now = new Date()) => {
  const overdue = await Commission.find(overdueFilter(now)).select('tenant_id owner_id amount currency overdue_notified_at');
  const owners = new Map();
  for (const c of overdue) {
    owners.set(`${c.tenant_id}:${c.owner_id}`, { tenantId: c.tenant_id, ownerId: c.owner_id });
  }

  let suspended = 0;
  for (const { tenantId, ownerId } of owners.values()) {
    if (await suspendOwner(tenantId, ownerId, now)) {
      suspended += 1;
      notifyUser(ownerId, {
        messages: {
          es: { title: 'Anuncios ocultos por un 10 % vencido', body: 'Tus anuncios no se muestran y no recibirás reservas nuevas hasta que se registre el pago. Tus reservas confirmadas siguen en pie.' },
          en: { title: 'Listings hidden: overdue 10%', body: 'Your listings are hidden and you will not get new bookings until the payment is recorded. Your confirmed bookings stay as they are.' },
          fr: { title: 'Annonces masquées : 10 % en retard', body: 'Vos annonces sont masquées et vous ne recevrez pas de nouvelles réservations tant que le paiement n’est pas enregistré. Vos réservations confirmées sont maintenues.' },
        },
        url: OWNER_PANEL_URL,
      });
      notifyAdmins(tenantId, {
        title: 'Dueño suspendido por deuda',
        body: 'Un dueño tiene un 10 % vencido: sus anuncios quedaron ocultos.',
        url: '/admin/commissions',
      });
    }
  }
  await Commission.updateMany(
    { _id: { $in: overdue.filter((c) => !c.overdue_notified_at).map((c) => c._id) } },
    { $set: { overdue_notified_at: now } },
  );

  // Reabrir a los suspendidos que ya no tienen deudas vencidas.
  let reopened = 0;
  const suspendedUsers = await User.find({ debt_suspended_at: { $ne: null } }).select('_id tenant_id');
  for (const u of suspendedUsers) {
    if (owners.has(`${u.tenant_id}:${u._id}`)) continue;
    if (await reopenOwner(u.tenant_id, u._id)) reopened += 1;
  }
  return { suspended, reopened };
};

// Tras registrar o perdonar deudas: reabre al momento si ya no le queda nada vencido.
const reopenIfClear = async (tenantId, ownerId, now = new Date()) => {
  if (await ownerHasOverdue(tenantId, ownerId, now)) return false;
  return reopenOwner(tenantId, ownerId);
};

const newPaymentBatch = () => crypto.randomUUID();

module.exports = {
  COMMISSION_RATE,
  COMMISSION_DUE_DAYS,
  SUSPENSION_REASON,
  roundMoney,
  commissionAmount,
  experienceTotalsByCurrency,
  dueDate,
  createStayCommissions,
  createExperienceCommissions,
  sendReminders,
  applySuspensions,
  ownerHasOverdue,
  reopenIfClear,
  newPaymentBatch,
};
