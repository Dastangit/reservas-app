const Fault = require('../models/Fault');
const User = require('../models/User');
const { activeMarks, addMarkUpdate, marksFromFaults } = require('./bookingRules');
const { notifyAdmins, notifyUser } = require('./pushNotifications');
const { syncOwnerListings } = require('./ownerSuspension');

// Faltas y marcas de clientes y duenos (plan: «Freno a las reservas falsas» y
// «Faltas de los duenos»).
const AMOUNTS = {
  client_no_show: 1, client_late_cancel: 0.5, owner_no_show: 1, owner_late_cancel: 0.5,
};
const MARKS_LIMIT = 2;

const HIDDEN = {
  es: { title: 'Anuncios ocultos por 2 marcas', body: 'Tus anuncios no se muestran hasta que el administrador revise tu cuenta. Tus reservas confirmadas siguen en pie.' },
  en: { title: 'Listings hidden: 2 marks', body: 'Your listings are hidden until the admin reviews your account. Your confirmed bookings stay as they are.' },
  fr: { title: 'Annonces masquées : 2 marques', body: 'Vos annonces sont masquées jusqu\'à ce que l\'administrateur examine votre compte. Vos réservations confirmées sont maintenues.' },
};
const REOPENED = {
  es: { title: 'Tus anuncios vuelven a mostrarse', body: 'El administrador revisó tu cuenta.' },
  en: { title: 'Your listings are visible again', body: 'The admin reviewed your account.' },
  fr: { title: 'Vos annonces sont de nouveau visibles', body: 'L\'administrateur a examiné votre compte.' },
};

// Suma una falta. Una sola por reserva y tipo: repetirla no hace nada. Con 2
// marcas, el cliente queda limitado y al dueno se le ocultan los anuncios; si el
// admin ya lo habia perdonado, la falta nueva lo vuelve a aplicar.
async function recordFault({
  tenantId, userId, kind, service, bookingId, listingTitle, now = new Date(),
}) {
  const amount = AMOUNTS[kind];
  try {
    await Fault.create({
      tenant_id: tenantId, user_id: userId, kind, amount, service, booking_id: bookingId, listing_title: listingTitle, at: now,
    });
  } catch (error) {
    if (error.code === 11000) return false;
    throw error;
  }
  const mine = { _id: userId, tenant_id: tenantId };
  await User.updateOne(mine, addMarkUpdate(amount, now), { updatePipeline: true });
  const user = await User.findOne(mine).select('role reliability marks_suspended_at');
  const marks = activeMarks(user, now);
  if (marks < MARKS_LIMIT) return true;

  const ref = String(userId).slice(-6);
  if (user.role === 'tourist') {
    if (marks - amount >= MARKS_LIMIT && !user.reliability.limits_lifted) return true;
    await User.updateOne(mine, { $set: { 'reliability.limits_lifted': false } });
    notifyAdmins(tenantId, {
      title: 'Cliente con 2 marcas',
      body: `Un cliente (${ref}) tiene ${marks} marcas y queda limitado a 1 solicitud.`,
      url: '/admin/users?view=reputation',
    });
    return true;
  }
  const hidden = await User.updateOne({ ...mine, marks_suspended_at: null }, { $set: { marks_suspended_at: now } });
  if (hidden.modifiedCount === 1) {
    await syncOwnerListings(tenantId, userId, now);
    notifyUser(userId, { messages: HIDDEN, url: '/profile' });
    notifyAdmins(tenantId, {
      title: 'Dueño con 2 marcas',
      body: `Un dueño (${ref}) tiene ${marks} marcas: sus anuncios quedan ocultos hasta que lo revises.`,
      url: '/admin/users?view=reputation',
    });
  }
  return true;
}

// El admin reabre los anuncios: las marcas siguen.
async function reopenOwnerMarks(tenantId, userId) {
  const r = await User.updateOne(
    { _id: userId, tenant_id: tenantId, marks_suspended_at: { $ne: null } }, { $set: { marks_suspended_at: null } },
  );
  if (r.modifiedCount !== 1) return false;
  const stillHidden = await syncOwnerListings(tenantId, userId);
  if (!stillHidden) notifyUser(userId, { messages: REOPENED, url: '/profile' });
  return true;
}

// Anula una falta y recalcula las marcas con las que quedan. Si un dueno baja
// de 2, sus anuncios vuelven.
async function revokeFault(filter, { by, note } = {}, now = new Date()) {
  const fault = await Fault.findOneAndUpdate(
    { ...filter, revoked_at: null },
    { $set: { revoked_at: now, revoked_by: by, revoke_note: note } },
  );
  if (!fault) return null;
  const left = await Fault.find({ tenant_id: fault.tenant_id, user_id: fault.user_id, revoked_at: null }).sort({ at: 1 });
  const { marks, last } = marksFromFaults(left);
  await User.updateOne({ _id: fault.user_id, tenant_id: fault.tenant_id }, {
    $set: { 'reliability.marks': marks, 'reliability.last_fault_at': last },
  });
  if (marks < MARKS_LIMIT) await reopenOwnerMarks(fault.tenant_id, fault.user_id);
  return fault;
}

module.exports = { recordFault, revokeFault, reopenOwnerMarks };
