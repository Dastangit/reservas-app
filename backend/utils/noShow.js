const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const Review = require('../models/Review');
const { notifyAdmins, notifyUser } = require('./pushNotifications');
const { recordFault, revokeFault } = require('./faults');
const { recomputePropertyRating } = require('./reviews');
const { WRITE_WINDOW_MS } = require('./reviewRules');

// «No vino» y «no se presento» (plan: «el caso completo»). Una parte lo marca y
// la otra tiene 72 h: si lo reconoce o calla, vale lo marcado; si lo niega,
// decide el admin. Quien callo puede reclamar 14 dias mas. Con el caso abierto la
// reserva no se completa ni genera el 10 %.
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RESPONSE_MS = 72 * HOUR_MS;
const REMIND_AFTER_MS = 48 * HOUR_MS;
const APPEAL_MS = 14 * DAY_MS;
const CLAIM_AFTER_END_MS = DAY_MS;
// La entrada es una fecha a medianoche UTC, que en America aun es la vispera:
// a las 12 UTC ya es el dia de llegada desde Hawai hasta Australia.
const STAY_OPENS_MS = 12 * HOUR_MS;
const OWNER_ALERT_CLAIMS = 3;
const OWNER_ALERT_DAYS = 90;

const UNRESOLVED = ['open', 'disputed'];
// Para los filtros: reservas sin un caso pendiente.
const noOpenCase = { 'no_show.state': { $nin: UNRESOLVED } };
const hasOpenCase = (booking) => UNRESOLVED.includes(booking.no_show?.state);

const SERVICES = {
  stay: {
    Model: Booking,
    ownerField: 'host_id',
    listingField: 'property_id',
    listingSelect: 'name',
    title: (b) => b.property_id?.name,
    start: (b) => b.check_in && new Date(b.check_in.getTime() + STAY_OPENS_MS),
    end: (b) => b.check_out,
    clientUrl: (b) => `/booking/summary/${b._id}`,
    ownerUrl: '/host/bookings',
  },
  event: {
    Model: ExperienceBooking,
    ownerField: 'organizer_id',
    listingField: 'experience_id',
    listingSelect: 'title date duration_hours timezone',
    title: (b) => b.experience_id?.title,
    start: (b) => b.experience_id?.date,
    end: (b) => b.experience_id?.date
      && new Date(b.experience_id.date.getTime() + (Number(b.experience_id.duration_hours) || 0) * HOUR_MS),
    clientUrl: () => '/experience-bookings',
    ownerUrl: '/organizer/bookings',
  },
};

const PUSH = {
  claimed_by_owner: {
    es: ['¿Fuiste a tu reserva?', 'El dueño dice que no viniste. Responde en 72 h; si no, contará como falta.'],
    en: ['Did you make it to your booking?', 'The owner says you did not show up. Reply within 72 h or it will count as a no-show.'],
    fr: ['Êtes-vous venu à votre réservation ?', 'Le propriétaire indique que vous n\'êtes pas venu. Répondez sous 72 h, sinon cela comptera comme une absence.'],
  },
  claimed_by_client: {
    es: ['Un cliente dice que no te presentaste', 'Responde en 72 h; si no, contará como falta.'],
    en: ['A guest says you did not show up', 'Reply within 72 h or it will count as a no-show.'],
    fr: ['Un client indique que vous n\'étiez pas là', 'Répondez sous 72 h, sinon cela comptera comme une absence.'],
  },
  reminder: {
    es: ['Te queda menos de un día para responder', 'Hay un aviso de ausencia en una de tus reservas. Si no respondes, valdrá lo que dijo la otra parte.'],
    en: ['Less than a day left to reply', 'One of your bookings has a no-show report. If you do not reply, the other side\'s version will stand.'],
    fr: ['Moins d\'un jour pour répondre', 'Une de vos réservations a un signalement d\'absence. Sans réponse, la version de l\'autre partie sera retenue.'],
  },
  disputed: {
    es: ['El administrador revisará el caso', 'Las dos versiones no coinciden. Te avisaremos cuando haya una decisión.'],
    en: ['The admin will review the case', 'The two versions do not match. We will let you know once it is decided.'],
    fr: ['L\'administrateur va examiner le cas', 'Les deux versions ne concordent pas. Nous vous informerons de la décision.'],
  },
  absent: {
    es: ['Se registró una ausencia', 'Una de tus reservas quedó como «no presentado» y suma una marca en tu cuenta.'],
    en: ['A no-show was recorded', 'One of your bookings was closed as a no-show and adds a mark to your account.'],
    fr: ['Une absence a été enregistrée', 'Une de vos réservations est classée « absence » et ajoute une marque à votre compte.'],
  },
  other_absent: {
    es: ['Caso cerrado', 'La reserva quedó como «no presentado» por la otra parte.'],
    en: ['Case closed', 'The booking was closed as a no-show by the other side.'],
    fr: ['Cas clos', 'La réservation est classée comme absence de l\'autre partie.'],
  },
  served: {
    es: ['Caso cerrado', 'El administrador decidió que el servicio sí se dio.'],
    en: ['Case closed', 'The admin decided that the service did take place.'],
    fr: ['Cas clos', 'L\'administrateur a décidé que le service a bien eu lieu.'],
  },
};
const messagesFor = (kind) => Object.fromEntries(
  Object.entries(PUSH[kind]).map(([lang, [title, body]]) => [lang, { title, body }]),
);

const idOf = (ref) => ref?._id || ref;
const other = (side) => (side === 'client' ? 'owner' : 'client');
const absentOutcome = (claimedBy) => (claimedBy === 'owner' ? 'client_absent' : 'owner_absent');
const cleanNote = (note) => String(note || '').trim().slice(0, 1000) || undefined;

function push(service, booking, side, kind) {
  const s = SERVICES[service];
  notifyUser(idOf(side === 'client' ? booking.tourist_id : booking[s.ownerField]), {
    messages: messagesFor(kind), url: side === 'client' ? s.clientUrl(booking) : s.ownerUrl,
  });
}

// Lo que se puede marcar y hasta cuando (null si falta la fecha del servicio).
function claimWindow(service, booking) {
  const start = SERVICES[service].start(booking);
  const end = SERVICES[service].end(booking);
  if (!start || !end) return null;
  return { opens: start, closes: new Date(end.getTime() + CLAIM_AFTER_END_MS) };
}

// Hasta cuando se puede resenar. Si el servicio se confirmo tarde (un caso
// decidido a favor), el plazo cuenta desde la decision.
function reviewDeadline(service, booking) {
  const end = SERVICES[service].end(booking);
  if (!end) return null;
  return new Date(Math.max(end, booking.no_show?.resolved_at || 0) + WRITE_WINDOW_MS);
}

const findCase = (service, filter) => {
  const s = SERVICES[service];
  return s.Model.findOne(filter).populate(s.listingField, s.listingSelect);
};

// Cambia el caso solo si sigue como se leyo (dos respuestas a la vez: una gana).
async function updateCase(service, booking, set, history) {
  const update = { $set: set };
  if (history) update.$push = { status_history: history };
  const r = await SERVICES[service].Model.updateOne(
    { _id: booking._id, status: booking.status, 'no_show.state': booking.no_show?.state ?? null }, update,
  );
  return r.modifiedCount === 1;
}

const fail = (status, code, error) => ({ status, code, error });
const CHANGED = fail(409, 'case_changed', 'Booking status changed, reload and try again');

// Lo que cada parte puede hacer ahora con la reserva (botones del frontend).
function caseActions(service, booking, side, now = new Date()) {
  const c = booking.no_show;
  const window = claimWindow(service, booking);
  const inWindow = Boolean(window) && now >= window.opens && now <= window.closes;
  const reportable = side === 'client' ? ['approved', 'completed'] : ['approved'];
  return {
    report: inWindow && !c?.state && reportable.includes(booking.status),
    respond: c?.state === 'open' && c.claimed_by !== side,
    appeal: c?.state === 'resolved' && c.resolved_by === 'silence' && c.claimed_by !== side && now <= c.appeal_until,
    review: booking.status === 'completed' && !hasOpenCase(booking) && now <= reviewDeadline(service, booking),
    owner_cancel: side === 'owner' && booking.status === 'approved' && !hasOpenCase(booking)
      && Boolean(window) && now < window.opens,
  };
}

async function alertIfManyClaims(service, booking, now) {
  const { Model, ownerField } = SERVICES[service];
  const ownerId = idOf(booking[ownerField]);
  const count = await Model.countDocuments({
    tenant_id: booking.tenant_id,
    [ownerField]: ownerId,
    'no_show.claimed_by': 'owner',
    'no_show.claimed_at': { $gte: new Date(now.getTime() - OWNER_ALERT_DAYS * DAY_MS) },
  });
  if (count < OWNER_ALERT_CLAIMS) return;
  notifyAdmins(booking.tenant_id, {
    title: 'Muchos «no vino» de un dueño',
    body: `Un dueño (${String(ownerId).slice(-6)}) marcó ${count} «no vino» en ${OWNER_ALERT_DAYS} días. Conviene revisarlo: esas reservas no pagan el 10 %.`,
    url: '/admin/cases',
  });
}

async function openCase(service, booking, side, note, now = new Date()) {
  // El dueno que ya la dio por cumplida no puede decir luego que no vinieron.
  const allowed = side === 'client' ? ['approved', 'completed'] : ['approved'];
  if (!allowed.includes(booking.status) || booking.no_show?.state) {
    return fail(400, 'case_not_allowed', 'This booking cannot be reported');
  }
  const window = claimWindow(service, booking);
  if (!window || now < window.opens || now > window.closes) {
    return fail(400, 'case_window', 'You can report it from the start of the service until 24 h after it ends');
  }
  if (side === 'client'
    && await Review.exists({ booking_id: booking._id, reviewer_id: idOf(booking.tourist_id) })) {
    return fail(400, 'case_reviewed', 'You already reviewed this booking');
  }
  const done = await updateCase(service, booking, {
    'no_show.state': 'open',
    'no_show.claimed_by': side,
    'no_show.claimed_at': now,
    'no_show.note': cleanNote(note),
    'no_show.respond_by': new Date(now.getTime() + RESPONSE_MS),
  });
  if (!done) return CHANGED;
  push(service, booking, other(side), side === 'owner' ? 'claimed_by_owner' : 'claimed_by_client');
  if (side === 'owner') await alertIfManyClaims(service, booking, now);
  return { state: 'open' };
}

// Cierra el caso: estado de la reserva, marcas de cada parte y resenas.
async function settleCase(service, booking, outcome, { resolvedBy, adminId, now = new Date() }) {
  const s = SERVICES[service];
  const wasNoShow = booking.status === 'no_show';
  let status = 'no_show';
  // «Si se dio»: la aprobada la completa el job; la ya cerrada pasa a completada.
  if (outcome === 'served') status = wasNoShow ? 'completed' : booking.status;
  const set = {
    status,
    owner_no_show: outcome === 'owner_absent',
    'no_show.state': 'resolved',
    'no_show.outcome': outcome,
    'no_show.resolved_at': now,
    'no_show.resolved_by': resolvedBy,
  };
  if (adminId) set['no_show.decided_by'] = adminId;
  if (resolvedBy === 'silence') set['no_show.appeal_until'] = new Date(now.getTime() + APPEAL_MS);
  const history = status === booking.status
    ? null : { status, changed_at: now, changed_by: String(adminId || 'system') };
  if (!await updateCase(service, booking, set, history)) return CHANGED;

  const tenantId = booking.tenant_id;
  const sides = [
    ['client_no_show', 'client_absent', idOf(booking.tourist_id)],
    ['owner_no_show', 'owner_absent', idOf(booking[s.ownerField])],
  ];
  for (const [kind, when, userId] of sides) {
    if (outcome === when) {
      await recordFault({
        tenantId, userId, kind, service, bookingId: booking._id, listingTitle: s.title(booking), now,
      });
    } else {
      await revokeFault({ tenant_id: tenantId, booking_id: booking._id, kind }, { note: 'Caso decidido de nuevo' }, now);
    }
  }

  // Un servicio que no se dio no lleva resenas.
  const reviews = status === 'no_show'
    ? await Review.updateMany({ booking_id: booking._id }, { $set: { status: 'hidden' } })
    : wasNoShow && await Review.updateMany({ booking_id: booking._id, status: 'hidden' }, { $set: { status: 'submitted' } });
  if (reviews?.modifiedCount && service === 'stay') await recomputePropertyRating(idOf(booking.property_id));

  for (const side of ['client', 'owner']) {
    const absent = outcome === `${side}_absent`;
    let kind = absent ? 'absent' : 'other_absent';
    if (outcome === 'served') kind = 'served';
    push(service, booking, side, kind);
  }
  return { state: 'resolved', outcome, status };
}

async function disputeCase(service, booking, side, set) {
  if (!await updateCase(service, booking, { ...set, 'no_show.state': 'disputed' })) return CHANGED;
  push(service, booking, other(side), 'disputed');
  notifyAdmins(booking.tenant_id, {
    title: 'Caso por decidir',
    body: 'Un cliente y un dueño no coinciden sobre si el servicio se dio.',
    url: '/admin/cases',
  });
  return { state: 'disputed' };
}

async function respondCase(service, booking, side, { agree, note }, now = new Date()) {
  if (booking.no_show?.state !== 'open' || booking.no_show.claimed_by === side) {
    return fail(400, 'case_not_allowed', 'There is nothing to answer on this booking');
  }
  if (agree) return settleCase(service, booking, absentOutcome(booking.no_show.claimed_by), { resolvedBy: 'agreed', now });
  return disputeCase(service, booking, side, { 'no_show.responded_at': now, 'no_show.response_note': cleanNote(note) });
}

async function appealCase(service, booking, side, note, now = new Date()) {
  const c = booking.no_show;
  if (c?.state !== 'resolved' || c.resolved_by !== 'silence' || c.claimed_by === side) {
    return fail(400, 'case_not_allowed', 'This decision cannot be appealed');
  }
  if (now > c.appeal_until) return fail(400, 'appeal_closed', 'The time to appeal is over');
  return disputeCase(service, booking, side, { 'no_show.appealed_at': now, 'no_show.appeal_note': cleanNote(note) });
}

async function decideCase(service, booking, outcome, adminId, now = new Date()) {
  if (booking.no_show?.state !== 'disputed') return fail(400, 'case_not_allowed', 'This case is not waiting for a decision');
  return settleCase(service, booking, outcome, { resolvedBy: 'admin', adminId, now });
}

// Job: recuerda a quien no respondio en 48 h y cierra los casos de 72 h.
async function runNoShowDeadlines(now = new Date()) {
  let closed = 0;
  for (const [service, s] of Object.entries(SERVICES)) {
    const overdue = await s.Model.find({ 'no_show.state': 'open', 'no_show.respond_by': { $lte: now } })
      .populate(s.listingField, s.listingSelect);
    for (const booking of overdue) {
      const r = await settleCase(service, booking, absentOutcome(booking.no_show.claimed_by), { resolvedBy: 'silence', now });
      if (!r.error) closed += 1;
    }
    const quiet = await s.Model.find({
      'no_show.state': 'open',
      'no_show.reminded_at': null,
      'no_show.claimed_at': { $lte: new Date(now.getTime() - REMIND_AFTER_MS) },
    });
    for (const booking of quiet) {
      if (await updateCase(service, booking, { 'no_show.reminded_at': now })) {
        push(service, booking, other(booking.no_show.claimed_by), 'reminder');
      }
    }
  }
  return closed;
}

module.exports = {
  caseActions, reviewDeadline, SERVICES, noOpenCase, hasOpenCase, claimWindow, findCase, openCase, respondCase, appealCase, decideCase,
  runNoShowDeadlines, cleanNote,
};
