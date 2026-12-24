const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const { logAdminAction } = require('../utils/auditLog');
const { promoteNextWaitlistEntry } = require('../utils/experienceWaitlist');
const { touristStanding, touristUsage } = require('../utils/touristReputation');
const {
  takeSpots, releaseSpots, holdsSpots, transitionExperienceBooking, pushToExperienceUser,
} = require('../utils/experienceBookings');

// Aceptar y rechazar solicitudes de eventos: el organizador dentro de su plazo
// o el admin (soporte). Una solicitud no ocupa plazas hasta que se acepta,
// salvo la que viene de la lista de espera (ya tenia la suya apartada).

const TOURIST_URL = '/experience-bookings';
const NO_SPOTS_REASON = 'The experience is full';

const ownedFilter = (req) => {
  const filter = { _id: req.params.id, tenant_id: req.tenantId };
  if (req.user.role !== 'admin') filter.organizer_id = req.user._id;
  return filter;
};

// Tras aceptar una, se rechazan las pendientes que ya no caben y se avisa a
// cada cliente (puede apuntarse a la lista de espera).
async function rejectRequestsWithoutSpots(tenantId, experienceId) {
  const experience = await Experience.findOne({ _id: experienceId, tenant_id: tenantId })
    .select('current_participants max_participants');
  if (!experience) return 0;
  const free = experience.max_participants - experience.current_participants;
  const tooBig = await ExperienceBooking.find({
    tenant_id: tenantId,
    experience_id: experienceId,
    status: 'pending_approval',
    holds_spots: false,
    num_spots: { $gt: free },
  }).select('_id tourist_id');
  let rejected = 0;
  for (const other of tooBig) {
    const done = await transitionExperienceBooking(
      other._id, 'pending_approval', { status: 'rejected', rejection_reason: NO_SPOTS_REASON }, 'system',
    );
    if (!done) continue;
    rejected += 1;
    pushToExperienceUser(other.tourist_id, 'full', `/experiences/${experienceId}`);
  }
  return rejected;
}

exports.approveExperienceBooking = async (req, res, next) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const booking = await ExperienceBooking.findOne(ownedFilter(req));
    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }
    if (booking.status !== 'pending_approval') {
      return res.status(400).json({ success: false, error: 'Booking is not pending approval' });
    }

    if (!isAdmin) {
      if (req.user.debt_suspended_at) {
        return res.status(403).json({
          success: false, code: 'debt_suspended', error: 'You cannot accept requests while you have an overdue 10% payment',
        });
      }
      const deadline = booking.respond_by || booking.hold_expires_at;
      if (deadline && deadline < new Date()) {
        return res.status(400).json({ success: false, code: 'request_expired', error: 'This request has expired' });
      }
    }

    const available = await Experience.exists({
      _id: booking.experience_id,
      tenant_id: req.tenantId,
      status: { $in: ['active', 'full'] },
      date: { $gt: new Date() },
    });
    if (!available) {
      return res.status(409).json({
        success: false, code: 'experience_unavailable', error: 'This experience is not published or has already started',
      });
    }

    const [standing, usage] = await Promise.all([
      touristStanding(booking.tourist_id, req.tenantId),
      touristUsage(booking.tourist_id, req.tenantId),
    ]);
    if (usage.accepted >= standing.limits.accepted) {
      return res.status(409).json({
        success: false,
        code: 'tourist_limit',
        error: 'This guest already has as many upcoming bookings as their account allows',
      });
    }

    const mustTake = !holdsSpots(booking);
    if (mustTake && !await takeSpots(req.tenantId, booking.experience_id, booking.num_spots)) {
      return res.status(409).json({ success: false, code: 'no_spots', error: 'Not enough spots left for this request' });
    }

    const set = {
      status: 'approved', holds_spots: true, approved_by: req.user._id, approved_at: new Date(),
    };
    if (req.body.notes) set[isAdmin ? 'admin_notes' : 'organizer_notes'] = String(req.body.notes).slice(0, 2000);
    if (!await transitionExperienceBooking(booking._id, 'pending_approval', set, req.user._id)) {
      // El cliente la cancelo o caduco mientras tanto: se devuelven las plazas.
      if (mustTake) {
        await releaseSpots(req.tenantId, booking.experience_id, booking.num_spots);
        await promoteNextWaitlistEntry(req.tenantId, booking.experience_id);
      }
      return res.status(409).json({ success: false, error: 'Booking status changed, reload and try again' });
    }

    const autoRejected = await rejectRequestsWithoutSpots(req.tenantId, booking.experience_id);

    res.json({ success: true, data: { booking_id: booking._id, status: 'approved', auto_rejected: autoRejected } });

    pushToExperienceUser(booking.tourist_id, 'approved', TOURIST_URL);
    if (isAdmin) {
      logAdminAction({
        tenant_id: req.tenantId,
        admin_id: req.user._id,
        action: 'approve_experience_booking',
        target_type: 'ExperienceBooking',
        target_id: booking._id,
      });
    }
  } catch (error) {
    next(error);
  }
};

exports.rejectExperienceBooking = async (req, res, next) => {
  try {
    const booking = await ExperienceBooking.findOne(ownedFilter(req));
    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }
    if (booking.status !== 'pending_approval') {
      return res.status(400).json({ success: false, error: 'Booking is not pending approval' });
    }

    const reason = String(req.body.reason || '').slice(0, 2000);
    // Atomico: si el cron la vencio en paralelo, no se liberan los cupos dos veces.
    const done = await transitionExperienceBooking(
      booking._id, 'pending_approval', { status: 'rejected', rejection_reason: reason }, req.user._id,
    );
    if (!done) {
      return res.status(409).json({ success: false, error: 'Booking status changed, reload and try again' });
    }

    if (holdsSpots(booking)) {
      await releaseSpots(req.tenantId, booking.experience_id, booking.num_spots);
      await promoteNextWaitlistEntry(req.tenantId, booking.experience_id);
    }

    res.json({ success: true, data: { booking_id: booking._id, status: 'rejected' } });

    pushToExperienceUser(booking.tourist_id, 'rejected', TOURIST_URL);
    if (req.user.role === 'admin') {
      logAdminAction({
        tenant_id: req.tenantId,
        admin_id: req.user._id,
        action: 'reject_experience_booking',
        target_type: 'ExperienceBooking',
        target_id: booking._id,
        metadata: { reason },
      });
    }
  } catch (error) {
    next(error);
  }
};
