const Booking = require('../models/Booking');
const Property = require('../models/Property');
const User = require('../models/User');
const { notifyAdmins, notifyUser } = require('../utils/pushNotifications');
const { withPropertyLock } = require('../utils/propertyLock');
const { DATE_BLOCKING_STATUSES, responseDeadline, isLateCancel } = require('../utils/bookingRules');
const { touristStanding, recordFault } = require('../utils/touristReputation');
const {
  sendBookingConfirmation, sendBookingApproved, sendBookingRejected, sendHostBookingNotification,
} = require('../utils/email');

// Solo la reserva aceptada ocupa fechas: una solicitud pendiente no bloquea
// el calendario (varias pueden pedir las mismas fechas; al aceptar una, las
// demas que chocan se rechazan solas).
const BLOCKING_STATUSES = DATE_BLOCKING_STATUSES;
const DAY_MS = 24 * 60 * 60 * 1000;

// Avisos push a cliente y dueno, en su idioma. Sin datos personales.
const PUSH = {
  new_request: {
    es: ['Nueva solicitud de reserva', 'Tienes una solicitud nueva. Acéptala o recházala antes de que caduque.'],
    en: ['New booking request', 'You have a new request. Accept or decline it before it expires.'],
    fr: ['Nouvelle demande de réservation', 'Vous avez une nouvelle demande. Acceptez-la ou refusez-la avant son expiration.'],
  },
  approved: {
    es: ['Reserva aceptada', 'Tu solicitud fue aceptada. Ya puedes ver la dirección y el contacto.'],
    en: ['Booking accepted', 'Your request was accepted. You can now see the address and contact details.'],
    fr: ['Réservation acceptée', 'Votre demande a été acceptée. Vous pouvez voir l\'adresse et le contact.'],
  },
  rejected: {
    es: ['Solicitud rechazada', 'Tu solicitud de reserva no fue aceptada. Puedes pedir otras fechas u otro alojamiento.'],
    en: ['Request declined', 'Your booking request was not accepted. You can request other dates or another stay.'],
    fr: ['Demande refusée', 'Votre demande n\'a pas été acceptée. Vous pouvez demander d\'autres dates ou un autre logement.'],
  },
  dates_taken: {
    es: ['Fechas ya reservadas', 'El alojamiento aceptó otra reserva para esas fechas. Puedes pedir otras fechas u otro alojamiento.'],
    en: ['Dates no longer available', 'The stay accepted another booking for those dates. You can request other dates or another stay.'],
    fr: ['Dates plus disponibles', 'Le logement a accepté une autre réservation pour ces dates. Vous pouvez demander d\'autres dates ou un autre logement.'],
  },
  tourist_cancelled: {
    es: ['Reserva cancelada', 'El cliente canceló su reserva. Las fechas vuelven a estar libres.'],
    en: ['Booking cancelled', 'The guest cancelled their booking. The dates are free again.'],
    fr: ['Réservation annulée', 'Le client a annulé sa réservation. Les dates sont de nouveau libres.'],
  },
};
function pushTo(userId, kind, url) {
  const texts = PUSH[kind];
  const messages = Object.fromEntries(Object.entries(texts).map(([lang, [title, body]]) => [lang, { title, body }]));
  notifyUser(userId, { messages, url });
}

// Cambio de estado atomico: solo aplica si la reserva sigue en uno de los
// estados esperados. Evita que, p. ej., el turista cancele mientras el admin
// aprueba y ambos "ganen". Devuelve true si se aplico.
async function transitionBooking(id, fromStatuses, set, changedBy) {
  const result = await Booking.updateOne(
    { _id: id, status: { $in: fromStatuses } },
    {
      $set: set,
      $push: { status_history: { status: set.status, changed_at: new Date(), changed_by: String(changedBy) } },
    },
  );
  return result.modifiedCount === 1;
}

// Solo se guardan los campos conocidos de tourist_data, con longitud acotada.
const pickTouristData = (data = {}) => ({
  name: String(data.name || '').trim().slice(0, 100),
  email: String(data.email || '').trim().toLowerCase().slice(0, 200),
  phone: String(data.phone || '').trim(),
  contact_method: ['whatsapp', 'email'].includes(data.contact_method) ? data.contact_method : undefined,
  language: ['es', 'en', 'fr'].includes(data.language) ? data.language : 'es',
});

exports.createBooking = async (req, res, next) => {
  try {
    const {
      property_id, check_in, check_out, num_guests,
      booking_type, payment_option, tourist_data,
    } = req.body;

    const property = await Property.findOne({
      _id: property_id,
      tenant_id: req.tenantId,
      status: 'active',
      suspended: { $ne: true },
    });

    if (!property) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    // debt_suspended_at: con un 10 % vencido no recibe reservas nuevas (sus
    // anuncios ya estan ocultos; esto cubre el que se publique mientras tanto).
    const host = await User.findOne({
      _id: property.host_id, status: 'active', host_status: 'approved', debt_suspended_at: null,
    }).select('_id');
    if (!host) {
      return res.status(400).json({ success: false, error: 'This property is not accepting bookings right now' });
    }

    // Limites segun la reputacion del cliente (utils/bookingRules.js).
    const standing = await touristStanding(req.user._id, req.tenantId);
    const [openRequests, acceptedNow] = await Promise.all([
      Booking.countDocuments({ tenant_id: req.tenantId, tourist_id: req.user._id, status: 'pending_approval' }),
      Booking.countDocuments({
        tenant_id: req.tenantId, tourist_id: req.user._id, status: 'approved', check_out: { $gt: new Date() },
      }),
    ]);
    if (openRequests >= standing.limits.pending) {
      return res.status(429).json({
        success: false,
        code: 'request_limit',
        error: 'You have too many pending requests. Wait for an answer or cancel one before creating another.',
      });
    }
    if (acceptedNow >= standing.limits.accepted) {
      return res.status(429).json({
        success: false,
        code: 'accepted_limit',
        error: 'You already have as many upcoming bookings as your account allows. Complete or cancel one first.',
      });
    }

    if (Number(num_guests) > property.max_guests) {
      return res.status(400).json({ success: false, error: 'Too many guests' });
    }

    const num_nights = Math.ceil(
      (new Date(check_out) - new Date(check_in)) / (1000 * 60 * 60 * 24)
    );
    if (!(num_nights >= 1)) {
      return res.status(400).json({ success: false, error: 'Check-out must be after check-in' });
    }

    const total_amount = num_nights * property.price_per_night;
    // Lo que el anfitrion declara hoy: se copia en la reserva (ver Booking.offer_snapshot).
    const offer = property.toObject();

    // Comprobar disponibilidad y crear la reserva con la propiedad bloqueada:
    // asi dos peticiones simultaneas (aunque lleguen a instancias distintas
    // del backend) no pueden reservar las mismas fechas.
    const outcome = await withPropertyLock(property._id, async () => {
      // Se releen las fechas bloqueadas: el host pudo bloquear mientras tanto.
      const fresh = await Property.findById(property._id).select('blocked_dates');
      const requestStart = new Date(check_in);
      const requestEnd = new Date(check_out);
      const isBlocked = (fresh?.blocked_dates || []).some((blocked) => (
        requestStart < new Date(blocked.end_date) && requestEnd > new Date(blocked.start_date)
      ));
      if (isBlocked) return { status: 400, error: 'Dates are not available' };

      const existingBooking = await Booking.findOne({
        property_id,
        tenant_id: req.tenantId,
        status: { $in: BLOCKING_STATUSES },
        // Desigualdad estricta: una reserva puede entrar el dia que otra sale.
        check_in: { $lt: requestEnd },
        check_out: { $gt: requestStart },
      });
      if (existingBooking) return { status: 400, error: 'Property already booked for these dates' };

      // La misma solicitud dos veces no: ocuparia dos de sus solicitudes.
      const duplicate = await Booking.findOne({
        property_id,
        tenant_id: req.tenantId,
        tourist_id: req.user._id,
        status: 'pending_approval',
        check_in: { $lt: requestEnd },
        check_out: { $gt: requestStart },
      }).select('_id');
      if (duplicate) return { status: 400, error: 'You already requested these dates for this property' };

      const created = await Booking.create({
        tenant_id: req.tenantId,
        property_id,
        tourist_id: req.user._id,
        host_id: property.host_id,
        booking_type,
        check_in,
        check_out,
        num_nights,
        num_guests: Number(num_guests),
        total_amount,
        currency: (property.currency || 'USD').toUpperCase(),
        payment_option,
        tourist_data: pickTouristData(tourist_data),
        offer_snapshot: { services: offer.services, amenities: offer.amenities },
        offer_accepted_at: new Date(),
        respond_by: responseDeadline(requestStart),
        status: 'pending_approval',
        status_history: [{ status: 'pending_approval', changed_at: new Date(), changed_by: 'system' }],
      });
      return { booking: created };
    });

    if (outcome.error) {
      return res.status(outcome.status).json({ success: false, error: outcome.error });
    }
    const { booking } = outcome;

    // Segunda red de seguridad (por si algun dia se crea una reserva sin pasar
    // por el bloqueo): si hay otra vigente que solapa y es anterior (menor _id),
    // esta pierde. Desempatar por _id garantiza que sobrevive exactamente una.
    const earlierConflict = await Booking.findOne({
      _id: { $lt: booking._id },
      property_id,
      tenant_id: req.tenantId,
      status: { $in: BLOCKING_STATUSES },
      check_in: { $lt: new Date(check_out) },
      check_out: { $gt: new Date(check_in) },
    });

    if (earlierConflict) {
      await Booking.updateOne(
        { _id: booking._id, status: 'pending_approval' },
        {
          $set: { status: 'cancelled' },
          $push: { status_history: { status: 'cancelled', changed_at: new Date(), changed_by: 'system' } },
        },
      );
      console.error(`[Race condition] Booking ${booking._id} cancelada automaticamente -- otra reserva (${earlierConflict._id}) reclamo las mismas fechas primero.`);
      return res.status(400).json({ success: false, error: 'Property already booked for these dates' });
    }

    res.status(201).json({
      success: true,
      data: {
        booking_id: booking._id,
        status: booking.status,
        total_amount: booking.total_amount,
        respond_by: booking.respond_by,
      },
    });

    sendBookingConfirmation(req.user.email, booking, property).catch(() => {});
    pushTo(property.host_id, 'new_request', '/host/bookings');
    // Sin datos del turista: el aviso tambien va al grupo de Telegram.
    notifyAdmins(req.tenantId, {
      title: 'Nueva solicitud de reserva',
      body: `Solicitud ${String(booking._id).slice(-6)} en ${property.name}; la acepta el anfitrion.`,
      telegramBody: `Solicitud ${String(booking._id).slice(-6)}; la acepta el anfitrion.`,
      url: '/admin/bookings',
    });
  } catch (error) {
    next(error);
  }
};

// La direccion y el punto exactos, y el contacto de la otra parte, se dan solo
// con la reserva aprobada; antes el turista ve la zona aproximada, como en la
// ficha publica. Evita que turista y anfitrion se contacten directo
// saltandose la plataforma (y el 10 %).
const EXACT_LOCATION_STATUSES = ['approved', 'completed'];

function withLocationForTourist(booking) {
  const data = booking.toObject();
  if (EXACT_LOCATION_STATUSES.includes(data.status)) return data;
  const location = data.property_id?.location;
  if (location) {
    delete location.address;
    delete location.geo;
  }
  if (data.host_id && typeof data.host_id === 'object') delete data.host_id.email;
  return data;
}

function withContactForHost(booking) {
  const data = booking.toObject();
  if (EXACT_LOCATION_STATUSES.includes(data.status)) return data;
  if (data.tourist_data) {
    delete data.tourist_data.email;
    delete data.tourist_data.phone;
  }
  if (data.tourist_id && typeof data.tourist_id === 'object') {
    delete data.tourist_id.email;
    delete data.tourist_id.phone;
  }
  return data;
}

exports.getMyBookings = async (req, res, next) => {
  try {
    const bookings = await Booking.find({
      tenant_id: req.tenantId,
      tourist_id: req.user._id,
    })
      .populate('property_id', 'name location images')
      .sort({ created_at: -1 });

    res.json({ success: true, data: { bookings: bookings.map(withLocationForTourist), count: bookings.length } });
  } catch (error) {
    next(error);
  }
};

exports.getHostBookings = async (req, res, next) => {
  try {
    const bookings = await Booking.find({
      tenant_id: req.tenantId,
      host_id: req.user._id,
    })
      .populate('property_id', 'name location')
      .populate('tourist_id', 'name email')
      .sort({ created_at: -1 });

    // Antes de aceptar, el anfitrion ve si el cliente es nuevo o cumplidor.
    const pendingTourists = [...new Set(bookings
      .filter((b) => b.status === 'pending_approval' && b.tourist_id)
      .map((b) => String(b.tourist_id._id || b.tourist_id)))];
    const standings = new Map(await Promise.all(pendingTourists.map(async (id) => {
      const shown = await touristStanding(id, req.tenantId);
      delete shown.limits;
      return [id, shown];
    })));
    const data = bookings.map((b) => {
      const item = withContactForHost(b);
      const touristId = String(b.tourist_id?._id || b.tourist_id);
      if (b.status === 'pending_approval' && standings.has(touristId)) item.tourist_standing = standings.get(touristId);
      return item;
    });

    res.json({ success: true, data: { bookings: data, count: bookings.length } });
  } catch (error) {
    next(error);
  }
};

exports.getBookingById = async (req, res, next) => {
  try {
    const booking = await Booking.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
    })
      .populate('property_id', 'name location images price_per_night')
      .populate('tourist_id', 'name email phone')
      .populate('host_id', 'name email');

    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }

    const isOwner =
      booking.tourist_id._id.toString() === req.user._id.toString() ||
      booking.host_id._id.toString() === req.user._id.toString() ||
      req.user.role === 'admin';

    if (!isOwner) {
      return res.status(403).json({ success: false, error: 'Not authorized' });
    }

    let data;
    if (req.user.role === 'admin') data = booking;
    else if (booking.host_id._id.toString() === req.user._id.toString()) data = withContactForHost(booking);
    else data = withLocationForTourist(booking);
    res.json({ success: true, data: { booking: data } });
  } catch (error) {
    next(error);
  }
};

// "Ya no voy": el cliente cancela gratis una solicitud o una reserva aceptada
// (hasta el dia de llegada). Con la reserva aceptada y menos de 24 h para el
// servicio cuenta media marca. Las fechas quedan libres al momento.
exports.cancelBooking = async (req, res, next) => {
  try {
    const booking = await Booking.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      tourist_id: req.user._id,
    });

    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }

    const now = new Date();
    const cancellable = booking.status === 'pending_approval'
      || (booking.status === 'approved' && now < new Date(new Date(booking.check_in).getTime() + DAY_MS));
    if (!cancellable) {
      return res.status(400).json({ success: false, error: 'Cannot cancel booking in current status' });
    }

    const wasApproved = booking.status === 'approved';
    // El servicio empieza el dia de llegada (fecha de calendario a medianoche UTC).
    const late = wasApproved && isLateCancel(booking.check_in, now);
    const done = await transitionBooking(
      booking._id, [booking.status],
      { status: 'cancelled', cancelled_by: 'tourist', late_cancel: late },
      req.user._id,
    );
    if (!done) {
      return res.status(409).json({ success: false, error: 'Booking status changed, reload and try again' });
    }

    if (late) await recordFault(req.user._id, req.tenantId, 0.5, now);

    res.json({ success: true, data: { booking_id: booking._id, status: 'cancelled', late_cancel: late } });

    if (wasApproved) pushTo(booking.host_id, 'tourist_cancelled', '/host/bookings');
  } catch (error) {
    next(error);
  }
};

// Rechaza las solicitudes pendientes que chocan con una reserva recien
// aceptada (o con un bloqueo del anfitrion) y avisa a cada cliente.
async function rejectOverlappingRequests({ tenantId, propertyId, start, end, exceptId, reason }) {
  const filter = {
    tenant_id: tenantId,
    property_id: propertyId,
    status: 'pending_approval',
    check_in: { $lt: new Date(end) },
    check_out: { $gt: new Date(start) },
  };
  if (exceptId) filter._id = { $ne: exceptId };
  const overlapping = await Booking.find(filter).select('_id tourist_id');
  for (const other of overlapping) {
    const done = await transitionBooking(
      other._id, ['pending_approval'],
      { status: 'rejected', rejection_reason: reason },
      'system',
    );
    if (done) pushTo(other.tourist_id, 'dates_taken', `/booking/summary/${other._id}`);
  }
  return overlapping.length;
}
exports.rejectOverlappingRequests = rejectOverlappingRequests;

// Acepta el anfitrion (dentro de su plazo) o el admin (soporte).
exports.approveBooking = async (req, res, next) => {
  try {
    const isAdmin = req.user.role === 'admin';
    const filter = { _id: req.params.id, tenant_id: req.tenantId };
    if (!isAdmin) filter.host_id = req.user._id;
    const booking = await Booking.findOne(filter)
      .populate('property_id', 'name').populate('tourist_id', 'email').populate('host_id', 'name email phone');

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
      if (booking.respond_by && new Date(booking.respond_by) < new Date()) {
        return res.status(400).json({ success: false, code: 'request_expired', error: 'This request has expired' });
      }
    }

    const touristId = booking.tourist_id._id;
    const standing = await touristStanding(touristId, req.tenantId);
    const acceptedNow = await Booking.countDocuments({
      tenant_id: req.tenantId, tourist_id: touristId, status: 'approved', check_out: { $gt: new Date() },
    });
    if (acceptedNow >= standing.limits.accepted) {
      return res.status(409).json({
        success: false,
        code: 'tourist_limit',
        error: 'This guest already has as many upcoming bookings as their account allows',
      });
    }

    const propertyId = booking.property_id._id;
    const start = new Date(booking.check_in);
    const end = new Date(booking.check_out);
    const outcome = await withPropertyLock(propertyId, async () => {
      const fresh = await Property.findById(propertyId).select('blocked_dates');
      const isBlocked = (fresh?.blocked_dates || []).some((blocked) => (
        start < new Date(blocked.end_date) && end > new Date(blocked.start_date)
      ));
      if (isBlocked) return { status: 409, code: 'dates_blocked', error: 'These dates are blocked in your calendar' };
      const conflict = await Booking.findOne({
        _id: { $ne: booking._id },
        property_id: propertyId,
        tenant_id: req.tenantId,
        status: { $in: BLOCKING_STATUSES },
        check_in: { $lt: end },
        check_out: { $gt: start },
      }).select('_id');
      if (conflict) return { status: 409, code: 'dates_taken', error: 'Another booking was already accepted for these dates' };

      const set = { status: 'approved', approved_by: req.user._id, approved_at: new Date() };
      if (req.body.notes) set[isAdmin ? 'admin_notes' : 'host_notes'] = String(req.body.notes).slice(0, 2000);
      const done = await transitionBooking(booking._id, ['pending_approval'], set, req.user._id);
      if (!done) return { status: 409, error: 'Booking status changed, reload and try again' };
      return {};
    });
    if (outcome.error) {
      return res.status(outcome.status).json({ success: false, code: outcome.code, error: outcome.error });
    }

    const autoRejected = await rejectOverlappingRequests({
      tenantId: req.tenantId, propertyId, start, end, exceptId: booking._id,
      reason: 'Another booking was accepted for these dates',
    });

    res.json({
      success: true,
      data: { booking_id: booking._id, status: 'approved', auto_rejected: autoRejected, notifications_sent: true },
    });

    pushTo(touristId, 'approved', `/booking/summary/${booking._id}`);
    if (booking.tourist_id?.email) {
      sendBookingApproved(booking.tourist_id.email, booking, booking.property_id).catch(() => {});
    }
    if (booking.host_id?.email) {
      sendHostBookingNotification(booking.host_id.email, booking, booking.property_id).catch(() => {});
    }
  } catch (error) {
    next(error);
  }
};

exports.rejectBooking = async (req, res, next) => {
  try {
    const filter = { _id: req.params.id, tenant_id: req.tenantId };
    if (req.user.role !== 'admin') filter.host_id = req.user._id;
    const booking = await Booking.findOne(filter).populate('tourist_id', 'email');

    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }

    if (booking.status !== 'pending_approval') {
      return res.status(400).json({ success: false, error: 'Booking is not pending approval' });
    }

    const done = await transitionBooking(
      booking._id, ['pending_approval'],
      { status: 'rejected', rejection_reason: String(req.body.reason || '').slice(0, 2000) },
      req.user._id,
    );
    if (!done) {
      return res.status(409).json({ success: false, error: 'Booking status changed, reload and try again' });
    }

    res.json({ success: true, data: { booking_id: booking._id, status: 'rejected' } });

    pushTo(booking.tourist_id._id, 'rejected', `/booking/summary/${booking._id}`);
    if (booking.tourist_id?.email) {
      sendBookingRejected(booking.tourist_id.email, booking, req.body.reason).catch(() => {});
    }
  } catch (error) {
    next(error);
  }
};

// La marca el host o el admin. Ademas, jobs/bookingLifecycle.js completa
// automaticamente las aprobadas cuyo check-out ya paso, para que la comision
// y las resenas no dependan de que alguien pulse el boton.
exports.completeBooking = async (req, res, next) => {
  try {
    const filter = { _id: req.params.id, tenant_id: req.tenantId };
    if (req.user.role !== 'admin') filter.host_id = req.user._id;

    const booking = await Booking.findOne(filter);

    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }

    if (booking.status !== 'approved') {
      return res.status(400).json({ success: false, error: 'Booking is not approved' });
    }

    if (new Date(booking.check_in) > new Date()) {
      return res.status(400).json({ success: false, error: 'Booking cannot be completed before check-in' });
    }

    const result = await Booking.updateOne(
      { _id: booking._id, status: 'approved' },
      {
        $set: { status: 'completed' },
        $push: { status_history: { status: 'completed', changed_at: new Date(), changed_by: String(req.user._id) } },
      },
    );
    if (result.modifiedCount !== 1) {
      return res.status(409).json({ success: false, error: 'Booking status changed, reload and try again' });
    }

    res.json({ success: true, data: { booking_id: booking._id, status: 'completed' } });
  } catch (error) {
    next(error);
  }
};
