const Booking = require('../models/Booking');
const ExperienceBooking = require('../models/ExperienceBooking');
const Fault = require('../models/Fault');
const User = require('../models/User');
const { logAdminAction } = require('../utils/auditLog');
const { activeMarks, marksExpireAt, isLateCancel, MARKS_EXPIRE_MS } = require('../utils/bookingRules');
const { transitionExperienceBooking, releaseSpots, holdsSpots } = require('../utils/experienceBookings');
const { promoteNextWaitlistEntry } = require('../utils/experienceWaitlist');
const { recordFault, revokeFault, reopenOwnerMarks } = require('../utils/faults');
const { parsePagination } = require('../utils/helpers');
const {
  SERVICES, noOpenCase, hasOpenCase, findCase, openCase, respondCase, appealCase, decideCase, cleanNote,
} = require('../utils/noShow');
const { ownerResponseStats } = require('../utils/ownerReputation');
const { notifyUser } = require('../utils/pushNotifications');
const { touristStanding } = require('../utils/touristReputation');

// ===== Cliente y dueno =====

// Carga la reserva y dice de que lado esta quien pregunta (404 si no es suya).
async function loadMine(service, req) {
  const booking = await findCase(service, { _id: req.params.id, tenant_id: req.tenantId });
  if (!booking) return {};
  const me = String(req.user._id);
  if (String(booking.tourist_id) === me) return { booking, side: 'client' };
  if (String(booking[SERVICES[service].ownerField]) === me) return { booking, side: 'owner' };
  return {};
}

const caseHandler = (service, run) => async (req, res, next) => {
  try {
    const { booking, side } = await loadMine(service, req);
    if (!booking) return res.status(404).json({ success: false, error: 'Booking not found' });
    const result = await run(booking, side, req.body || {});
    if (result.error) return res.status(result.status).json({ success: false, code: result.code, error: result.error });
    res.json({ success: true, data: { booking_id: booking._id, ...result } });
  } catch (error) {
    next(error);
  }
};

exports.reportNoShow = (service) => caseHandler(service, (b, side, body) => openCase(service, b, side, body.note));
exports.respondNoShow = (service) => caseHandler(service, (b, side, body) => (
  respondCase(service, b, side, { agree: body.agree, note: body.note })
));
exports.appealNoShow = (service) => caseHandler(service, (b, side, body) => appealCase(service, b, side, body.note));

const CANCELLED = {
  es: { title: 'Reserva cancelada por el dueño', body: 'El dueño canceló tu reserva. No cuenta como falta tuya: puedes buscar otra opción.' },
  en: { title: 'Booking cancelled by the owner', body: 'The owner cancelled your booking. It does not count against you: you can look for another option.' },
  fr: { title: 'Réservation annulée par le propriétaire', body: 'Le propriétaire a annulé votre réservation. Cela ne compte pas contre vous : vous pouvez chercher une autre option.' },
};

// El dueno cancela una reserva que ya habia aceptado, antes de que empiece. Con
// menos de 24 h cuenta media marca.
exports.cancelByOwner = (service) => async (req, res, next) => {
  try {
    const s = SERVICES[service];
    const { booking, side } = await loadMine(service, req);
    if (!booking || side !== 'owner') return res.status(404).json({ success: false, error: 'Booking not found' });
    const now = new Date();
    const start = s.start(booking);
    if (booking.status !== 'approved' || hasOpenCase(booking) || (start && now >= start)) {
      return res.status(400).json({ success: false, error: 'Cannot cancel booking in current status' });
    }
    const late = Boolean(start) && isLateCancel(service === 'stay' ? booking.check_in : start, now);
    const set = {
      status: 'cancelled',
      cancelled_by: service === 'stay' ? 'host' : 'organizer',
      late_cancel: late,
      cancellation_reason: cleanNote(req.body.reason),
    };
    let done;
    if (service === 'event') {
      done = await transitionExperienceBooking(booking._id, 'approved', set, req.user._id);
    } else {
      const r = await Booking.updateOne({ _id: booking._id, status: 'approved', ...noOpenCase }, {
        $set: set, $push: { status_history: { status: 'cancelled', changed_at: now, changed_by: String(req.user._id) } },
      });
      done = r.modifiedCount === 1;
    }
    if (!done) return res.status(409).json({ success: false, error: 'Booking status changed, reload and try again' });

    if (service === 'event' && booking.experience_id && holdsSpots(booking)) {
      await releaseSpots(req.tenantId, booking.experience_id._id, booking.num_spots);
      await promoteNextWaitlistEntry(req.tenantId, booking.experience_id._id);
    }
    if (late) {
      await recordFault({
        tenantId: req.tenantId, userId: req.user._id, kind: 'owner_late_cancel', service,
        bookingId: booking._id, listingTitle: s.title(booking), now,
      });
    }
    res.json({ success: true, data: { booking_id: booking._id, status: 'cancelled', late_cancel: late } });
    notifyUser(booking.tourist_id, { messages: CANCELLED, url: s.clientUrl(booking) });
  } catch (error) {
    next(error);
  }
};

// ===== Admin =====

const PERSON = 'name email phone phone_whatsapp whatsapp_phone role reliability marks_suspended_at';

// «Casos por decidir»: los que esperan al admin (o, con ?state=open, los que
// esperan respuesta), con las dos versiones y las marcas de cada parte.
exports.getCases = async (req, res, next) => {
  try {
    const state = req.query.state === 'open' ? 'open' : 'disputed';
    const now = new Date();
    const lists = await Promise.all(Object.entries(SERVICES).map(async ([service, s]) => {
      const rows = await s.Model.find({ tenant_id: req.tenantId, 'no_show.state': state })
        .sort({ 'no_show.claimed_at': 1 })
        .limit(200)
        .populate(s.listingField, s.listingSelect)
        .populate('tourist_id', PERSON)
        .populate(s.ownerField, PERSON);
      const person = (u) => u && {
        _id: u._id, name: u.name, email: u.email, phone: u.whatsapp_phone || u.phone, marks: activeMarks(u, now),
      };
      return rows.map((b) => ({
        _id: b._id,
        service,
        status: b.status,
        title: s.title(b),
        start: service === 'stay' ? b.check_in : s.start(b),
        end: s.end(b),
        timezone: b.experience_id?.timezone,
        client: person(b.tourist_id),
        owner: person(b[s.ownerField]),
        no_show: b.no_show,
      }));
    }));
    const cases = lists.flat().sort((a, b) => a.no_show.claimed_at - b.no_show.claimed_at);
    res.json({ success: true, data: { cases } });
  } catch (error) {
    next(error);
  }
};

exports.resolveCase = async (req, res, next) => {
  try {
    const { service, id } = req.params;
    const { outcome, note } = req.body;
    const booking = await findCase(service, { _id: id, tenant_id: req.tenantId });
    if (!booking) return res.status(404).json({ success: false, error: 'Booking not found' });
    const result = await decideCase(service, booking, outcome, req.user._id);
    if (result.error) return res.status(result.status).json({ success: false, code: result.code, error: result.error });
    res.json({ success: true, data: { booking_id: booking._id, ...result } });
    logAdminAction({
      tenant_id: req.tenantId,
      admin_id: req.user._id,
      action: 'resolve_no_show_case',
      target_type: service === 'stay' ? 'Booking' : 'ExperienceBooking',
      target_id: booking._id,
      metadata: { outcome, note },
    });
  } catch (error) {
    next(error);
  }
};

// Reputacion de clientes y duenos. ?role=tourist|host|organizer ?with_marks=1 ?q=
exports.getReputations = async (req, res, next) => {
  try {
    const now = new Date();
    const { page, limit, skip } = parsePagination(req.query);
    const roles = ['tourist', 'host', 'organizer'];
    const filter = { tenant_id: req.tenantId, role: roles.includes(req.query.role) ? req.query.role : { $in: roles } };
    const and = [];
    if (req.query.with_marks === '1') {
      and.push({ $or: [
        { 'reliability.marks': { $gt: 0 }, 'reliability.last_fault_at': { $gt: new Date(now.getTime() - MARKS_EXPIRE_MS) } },
        { marks_suspended_at: { $ne: null } },
      ] });
    }
    const q = String(req.query.q || '').trim().slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (q) and.push({ $or: [{ name: new RegExp(q, 'i') }, { email: new RegExp(q, 'i') }, { phone: new RegExp(q, 'i') }] });
    if (and.length) filter.$and = and;

    const [users, total] = await Promise.all([
      User.find(filter).select(`${PERSON} debt_suspended_at`)
        .sort({ 'reliability.last_fault_at': -1, created_at: -1 }).skip(skip).limit(limit),
      User.countDocuments(filter),
    ]);
    const data = await Promise.all(users.map(async (u) => {
      const item = {
        _id: u._id, name: u.name, email: u.email, role: u.role, marks: activeMarks(u, now), marks_expire_at: marksExpireAt(u, now),
      };
      if (u.role === 'tourist') {
        const standing = await touristStanding(u._id, req.tenantId, now);
        return {
          ...item, level: standing.level, completed_services: standing.completed_services, limits_lifted: Boolean(u.reliability?.limits_lifted),
        };
      }
      return {
        ...item,
        response: await ownerResponseStats(u._id, req.tenantId, u.role, now),
        marks_suspended_at: u.marks_suspended_at,
        debt_suspended_at: u.debt_suspended_at,
      };
    }));
    res.json({ success: true, data: { users: data, total_count: total, page, per_page: limit } });
  } catch (error) {
    next(error);
  }
};

exports.getFaults = async (req, res, next) => {
  try {
    const faults = await Fault.find({ tenant_id: req.tenantId, user_id: req.params.id })
      .sort({ at: -1 }).limit(100).populate('revoked_by', 'name');
    res.json({ success: true, data: { faults } });
  } catch (error) {
    next(error);
  }
};

const audit = (req, action, targetId, metadata) => logAdminAction({
  tenant_id: req.tenantId, admin_id: req.user._id, action, target_type: 'User', target_id: targetId, metadata,
});

exports.removeFault = async (req, res, next) => {
  try {
    const { note } = req.body;
    const fault = await revokeFault({ _id: req.params.id, tenant_id: req.tenantId }, { by: req.user._id, note });
    if (!fault) return res.status(404).json({ success: false, error: 'Fault not found or already removed' });
    res.json({ success: true, data: { fault_id: fault._id } });
    audit(req, 'remove_fault', fault.user_id, { fault_id: fault._id, kind: fault.kind, note });
  } catch (error) {
    next(error);
  }
};

exports.liftLimit = async (req, res, next) => {
  try {
    const user = await User.findOne({ _id: req.params.id, tenant_id: req.tenantId, role: 'tourist' }).select('reliability');
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });
    if (activeMarks(user) < 2 || user.reliability.limits_lifted) {
      return res.status(400).json({ success: false, error: 'This account is not limited' });
    }
    await User.updateOne({ _id: user._id }, { $set: { 'reliability.limits_lifted': true } });
    res.json({ success: true, data: { user_id: user._id } });
    audit(req, 'lift_tourist_limit', user._id, { note: req.body.note });
  } catch (error) {
    next(error);
  }
};

exports.reopenListings = async (req, res, next) => {
  try {
    if (!await reopenOwnerMarks(req.tenantId, req.params.id)) {
      return res.status(400).json({ success: false, error: 'This account is not hidden because of marks' });
    }
    const owner = await User.findById(req.params.id).select('debt_suspended_at');
    // Si ademas debe un 10 % vencido, siguen ocultos hasta que pague.
    res.json({ success: true, data: { user_id: owner._id, still_hidden: Boolean(owner.debt_suspended_at) } });
    audit(req, 'reopen_owner_listings', owner._id, { note: req.body.note });
  } catch (error) {
    next(error);
  }
};

exports.countDisputed = async (tenantId) => {
  const filter = { tenant_id: tenantId, 'no_show.state': 'disputed' };
  const counts = await Promise.all([Booking.countDocuments(filter), ExperienceBooking.countDocuments(filter)]);
  return counts[0] + counts[1];
};
