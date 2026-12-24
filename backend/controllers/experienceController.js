const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const ExperienceWaitlist = require('../models/ExperienceWaitlist');
const { promoteNextWaitlistEntry } = require('../utils/experienceWaitlist');
const { parsePagination } = require('../utils/helpers');
const { findDestination, looseRegex } = require('../utils/destination');
const { normalizeCurrency } = require('../utils/currencies');
const { responseDeadline, isLateCancel } = require('../utils/bookingRules');
const { requestLimitError } = require('../utils/touristReputation');
const { recordFault } = require('../utils/faults');
const { hasOpenCase, caseActions } = require('../utils/noShow');
const { notifyAdmins } = require('../utils/pushNotifications');
const {
  pushToExperienceUser, releaseSpots, holdsSpots, transitionExperienceBooking,
  withoutTouristContact, withOrganizerContact, ORGANIZER_CONTACT_FIELDS,
} = require('../utils/experienceBookings');

// Filtro de lugar: el pais exacto y la ciudad (sin tildes).
function experiencePlaceFilter({ country, city, conflict }) {
  const filter = {};
  if (conflict) filter['location.country'] = { $in: [] };
  else if (country) filter['location.country'] = country;
  if (city) filter['location.city'] = looseRegex(city);
  return filter;
}

// Cuantos cupos se piden de una vez (las solicitudes a la vez las limita
// utils/touristReputation.js, junto con los alojamientos).
const MAX_SPOTS_PER_BOOKING = 20;

const INTERNAL_FIELDS = ['admin_notes', 'rejection_reason', 'suspended', 'suspension_reason', 'suspended_at'];

const toSpots = (value) => {
  const n = Number(value);
  return Number.isInteger(n) ? n : NaN;
};

const pickTouristData = (data = {}) => ({
  name: String(data.name || '').trim().slice(0, 100),
  email: String(data.email || '').trim().toLowerCase().slice(0, 200),
  phone: String(data.phone || '').trim(),
  contact_method: ['whatsapp', 'email'].includes(data.contact_method) ? data.contact_method : undefined,
  language: ['es', 'en', 'fr'].includes(data.language) ? data.language : 'es',
});

// Calcula payment_info a partir del pricing de la excursion (nunca del
// monto que manda el cliente). Devuelve { error } o { payment_info, num_spots }.
function buildPaymentInfo(experience, rawPaymentInfo) {
  if (!Array.isArray(rawPaymentInfo) || rawPaymentInfo.length === 0) {
    return { error: 'payment_info is required' };
  }
  if (!experience.allows_mixed_audience && rawPaymentInfo.length > 1) {
    return { error: 'This experience does not allow mixing local and tourist bookings' };
  }

  const payment_info = [];
  let num_spots = 0;
  for (const entry of rawPaymentInfo) {
    const audience = entry?.audience;
    const currency = normalizeCurrency(entry?.currency);
    const spots = toSpots(entry?.num_spots);
    if (!audience || !currency || !(spots >= 1)) {
      return { error: 'Invalid payment_info entry' };
    }
    const pricingRule = experience.pricing.find((p) => p.audience === audience && p.currency === currency);
    if (!pricingRule) {
      return { error: `No pricing available for ${audience}/${currency} on this experience` };
    }
    payment_info.push({ audience, currency, num_spots: spots, amount: pricingRule.amount * spots });
    num_spots += spots;
  }

  if (num_spots > MAX_SPOTS_PER_BOOKING) {
    return { error: `Maximum ${MAX_SPOTS_PER_BOOKING} spots per booking` };
  }
  return { payment_info, num_spots };
}

exports.getExperiences = async (req, res, next) => {
  try {
    const {
      city, country, category, date_from, date_to, audience, currency,
    } = req.query;
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 10, maxLimit: 50 });

    const query = {
      tenant_id: req.tenantId,
      status: 'active',
      suspended: { $ne: true },
      date: { $gte: new Date() }, // solo excursiones futuras
    };

    // «Cuba» escrito en la ciudad filtra el pais; «Habana, Cuba», ciudad y pais.
    // Tolera errores de escritura («Habanna», «Mejico», «Kuba»).
    const base = { ...query };
    const destination = await findDestination({ city, country }, {
      hasResults: (d) => Experience.exists({ ...base, ...experiencePlaceFilter(d) }),
      places: (placeCountry) => Experience.distinct('location.city', placeCountry ? { ...base, 'location.country': placeCountry } : base),
    });
    Object.assign(query, experiencePlaceFilter(destination));
    if (category) query.category = String(category);
    if (date_from || date_to) {
      query.date = query.date || {};
      // Nunca se listan excursiones pasadas, aunque date_from sea anterior.
      if (date_from) query.date.$gte = new Date(Math.max(new Date(date_from).getTime() || 0, Date.now()));
      if (date_to) query.date.$lte = new Date(date_to);
    }
    if (audience || currency) {
      query.pricing = {
        $elemMatch: {
          ...(audience ? { audience } : {}),
          ...(currency ? { currency: String(currency).toUpperCase() } : {}),
        },
      };
    }

    const [experiences, total_count] = await Promise.all([
      Experience.find(query).select(INTERNAL_FIELDS.map((f) => `-${f}`).join(' '))
        .sort({ date: 1 }).skip(skip).limit(limit).populate('organizer_id', 'name'),
      Experience.countDocuments(query),
    ]);

    res.json({
      success: true,
      data: {
        experiences, total_count, page, per_page: limit,
        filters_applied: {
          country: destination.country,
          city: destination.city,
          ...(destination.corrected_from ? { corrected_from: destination.corrected_from } : {}),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.getExperienceById = async (req, res, next) => {
  try {
    const experience = await Experience.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
    }).populate('organizer_id', 'name profile.avatar_url');

    if (!experience) {
      return res.status(404).json({ success: false, error: 'Experience not found' });
    }

    const privileged = Boolean(req.user) && (req.user.role === 'admin'
      || String(req.user._id) === String(experience.organizer_id?._id || experience.organizer_id));
    // Pendientes/rechazadas/canceladas solo las ve su organizador o el admin.
    if ((!['active', 'full', 'completed'].includes(experience.status) || experience.suspended) && !privileged) {
      return res.status(404).json({ success: false, error: 'Experience not found' });
    }

    const data = experience.toObject();
    if (!privileged) INTERNAL_FIELDS.forEach((f) => delete data[f]);

    res.json({
      success: true,
      data: {
        experience: data,
        spots_available: Math.max(experience.max_participants - experience.current_participants, 0),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Aviso al organizador (y al admin, sin datos del cliente: tambien va a Telegram).
function announceRequest(booking) {
  pushToExperienceUser(booking.organizer_id, 'new_request', '/organizer/bookings');
  const body = `Solicitud ${String(booking._id).slice(-6)}; la acepta el organizador.`;
  notifyAdmins(booking.tenant_id, {
    title: 'Nueva solicitud de evento', body, telegramBody: body, url: '/admin/experience-bookings',
  });
}

// Solicitud de plazas: gratis y sin ocupar cupo. La acepta el organizador
// (experienceBookingController), y ahi se ocupan las plazas de forma atomica;
// si no responde en su plazo, jobs/holdExpiry.js la caduca.
exports.createExperienceBooking = async (req, res, next) => {
  try {
    const { payment_info: rawPaymentInfo, tourist_data } = req.body;

    const experience = await Experience.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      status: 'active',
      suspended: { $ne: true },
      date: { $gt: new Date() },
    });

    if (!experience) {
      return res.status(404).json({ success: false, error: 'Experience not found' });
    }

    const built = buildPaymentInfo(experience, rawPaymentInfo);
    if (built.error) {
      return res.status(400).json({ success: false, error: built.error });
    }
    const { payment_info, num_spots } = built;

    const limitError = await requestLimitError(req.user._id, req.tenantId);
    if (limitError) return res.status(429).json({ success: false, ...limitError });

    if (experience.current_participants + num_spots > experience.max_participants) {
      return res.status(409).json({
        success: false,
        error: 'NOT_ENOUGH_SPOTS',
        message: 'No hay suficientes cupos disponibles. Puedes unirte a la lista de espera.',
      });
    }

    const booking = await ExperienceBooking.create({
      tenant_id: req.tenantId,
      experience_id: experience._id,
      tourist_id: req.user._id,
      organizer_id: experience.organizer_id,
      num_spots,
      payment_info,
      payment_methods: experience.toObject().payment_methods,
      tourist_data: pickTouristData(tourist_data),
      respond_by: responseDeadline(experience.date),
      holds_spots: false,
      status: 'pending_approval',
      status_history: [{ status: 'pending_approval', changed_at: new Date(), changed_by: 'system' }],
    });

    res.status(201).json({
      success: true,
      data: {
        booking_id: booking._id,
        respond_by: booking.respond_by,
        num_spots: booking.num_spots,
      },
    });

    announceRequest(booking);
  } catch (error) {
    next(error);
  }
};

exports.joinWaitlist = async (req, res, next) => {
  try {
    const numSpots = toSpots(req.body.num_spots_requested ?? 1);

    const experience = await Experience.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      status: { $in: ['active', 'full'] },
      date: { $gt: new Date() },
    });

    if (!experience) {
      return res.status(404).json({ success: false, error: 'Experience not found' });
    }

    // Antes se aceptaba cualquier numero (incluso negativo, que al promoverse
    // bajaba current_participants y permitia sobrevender).
    if (!(numSpots >= 1) || numSpots > Math.min(experience.max_participants, MAX_SPOTS_PER_BOOKING)) {
      return res.status(400).json({ success: false, error: 'Invalid number of spots' });
    }

    if (experience.current_participants + numSpots <= experience.max_participants) {
      return res.status(400).json({ success: false, error: 'There are spots available, book directly instead' });
    }

    const alreadyWaiting = await ExperienceWaitlist.exists({
      experience_id: experience._id,
      tourist_id: req.user._id,
      status: { $in: ['waiting', 'notified'] },
    });
    if (alreadyWaiting) {
      return res.status(400).json({ success: false, error: 'You are already on the waitlist for this experience' });
    }

    const lastEntry = await ExperienceWaitlist.findOne({
      tenant_id: req.tenantId,
      experience_id: experience._id,
    }).sort({ position: -1 });

    const position = lastEntry ? lastEntry.position + 1 : 1;

    const entry = await ExperienceWaitlist.create({
      tenant_id: req.tenantId,
      experience_id: experience._id,
      tourist_id: req.user._id,
      num_spots_requested: numSpots,
      position,
    });

    res.status(201).json({ success: true, data: { waitlist_id: entry._id, position: entry.position } });
  } catch (error) {
    next(error);
  }
};

exports.getMyExperienceBookings = async (req, res, next) => {
  try {
    const bookings = await ExperienceBooking.find({
      tenant_id: req.tenantId,
      tourist_id: req.user._id,
    })
      .populate('experience_id', 'title date timezone duration_hours location images')
      .populate('organizer_id', ORGANIZER_CONTACT_FIELDS)
      .sort({ created_at: -1 });
    // Plazas de la lista de espera apartadas para el, por si no le llego el aviso.
    const claims = await ExperienceWaitlist.find({
      tenant_id: req.tenantId,
      tourist_id: req.user._id,
      status: 'notified',
      claim_expires_at: { $gt: new Date() },
    }).select('experience_id num_spots_requested claim_expires_at').populate('experience_id', 'title date timezone');

    res.json({
      success: true,
      data: { bookings: bookings.map((b) => ({ ...withOrganizerContact(b), actions: caseActions('event', b, 'client') })), count: bookings.length, claims },
    });
  } catch (error) {
    next(error);
  }
};

exports.getExperienceBookingById = async (req, res, next) => {
  try {
    const booking = await ExperienceBooking.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
    })
      .populate('experience_id', 'title date timezone duration_hours location images')
      .populate('tourist_id', 'name email')
      .populate('organizer_id', ORGANIZER_CONTACT_FIELDS);

    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }

    const isOwner =
      booking.tourist_id._id.toString() === req.user._id.toString() ||
      booking.organizer_id._id.toString() === req.user._id.toString() ||
      req.user.role === 'admin';

    if (!isOwner) {
      return res.status(403).json({ success: false, error: 'Not authorized' });
    }

    let data = booking;
    if (req.user.role !== 'admin') {
      const isOrganizer = booking.organizer_id._id.toString() === req.user._id.toString();
      data = isOrganizer ? withoutTouristContact(booking) : withOrganizerContact(booking);
      data.actions = caseActions('event', booking, isOrganizer ? 'owner' : 'client');
    }
    res.json({ success: true, data: { booking: data } });
  } catch (error) {
    next(error);
  }
};

// Reclama un cupo liberado por la lista de espera dentro de la ventana de
// tiempo asignada (ver promoteNextWaitlistEntry). El cupo ya fue reservado
// atomicamente al momento de promover -- aca solo se valida el reclamo y se
// crea la reserva real, sin volver a tocar current_participants.
exports.claimWaitlistSpot = async (req, res, next) => {
  try {
    const { payment_info: rawPaymentInfo, tourist_data } = req.body;

    const entry = await ExperienceWaitlist.findOne({
      _id: req.params.waitlistId,
      tenant_id: req.tenantId,
      experience_id: req.params.id,
      tourist_id: req.user._id,
      status: 'notified',
    });

    if (!entry) {
      return res.status(404).json({ success: false, error: 'Waitlist claim not found or already resolved' });
    }

    if (entry.claim_expires_at < new Date()) {
      return res.status(410).json({ success: false, error: 'Claim window expired' });
    }

    // El cupo se aparto al avisarle ('full' es normal aqui), pero la excursion
    // pudo cancelarse o empezar mientras tanto.
    const experience = await Experience.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      status: { $in: ['active', 'full'] },
      date: { $gt: new Date() },
    });
    if (!experience) {
      return res.status(404).json({ success: false, error: 'Experience not found' });
    }

    const built = buildPaymentInfo(experience, rawPaymentInfo);
    if (built.error) {
      return res.status(400).json({ success: false, error: built.error });
    }
    const { payment_info, num_spots } = built;

    if (num_spots !== entry.num_spots_requested) {
      return res.status(400).json({
        success: false,
        error: `num_spots must equal ${entry.num_spots_requested}`,
      });
    }

    const limitError = await requestLimitError(req.user._id, req.tenantId);
    if (limitError) return res.status(429).json({ success: false, ...limitError });

    // Se marca reclamado de forma atomica antes de crear la reserva: si el
    // cron lo vencio en paralelo, no se crea una reserva sobre un cupo liberado.
    const claimed = await ExperienceWaitlist.updateOne(
      { _id: entry._id, status: 'notified' },
      { $set: { status: 'claimed' } },
    );
    if (claimed.modifiedCount !== 1) {
      return res.status(410).json({ success: false, error: 'Claim window expired' });
    }

    const booking = await ExperienceBooking.create({
      tenant_id: req.tenantId,
      experience_id: experience._id,
      tourist_id: req.user._id,
      organizer_id: experience.organizer_id,
      num_spots,
      payment_info,
      payment_methods: experience.toObject().payment_methods,
      tourist_data: pickTouristData(tourist_data),
      respond_by: responseDeadline(experience.date),
      holds_spots: true,
      status: 'pending_approval',
      status_history: [{ status: 'pending_approval', changed_at: new Date(), changed_by: 'system' }],
    });

    res.status(201).json({
      success: true,
      data: { booking_id: booking._id, respond_by: booking.respond_by, num_spots: booking.num_spots },
    });

    announceRequest(booking);
  } catch (error) {
    next(error);
  }
};

// «Ya no voy»: el cliente cancela gratis hasta que empieza el evento. Con la
// reserva aceptada y menos de 24 h, cuenta media marca.
exports.cancelExperienceBooking = async (req, res, next) => {
  try {
    const booking = await ExperienceBooking.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      tourist_id: req.user._id,
    }).populate('experience_id', 'title date');

    if (!booking) {
      return res.status(404).json({ success: false, error: 'Booking not found' });
    }

    const now = new Date();
    const eventDate = booking.experience_id?.date;
    const wasApproved = booking.status === 'approved';
    const cancellable = booking.status === 'pending_approval'
      || (wasApproved && (!eventDate || now < eventDate));
    if (!cancellable || hasOpenCase(booking)) {
      return res.status(400).json({ success: false, error: 'Cannot cancel booking in current status' });
    }

    const late = Boolean(wasApproved && eventDate && isLateCancel(eventDate, now));
    // Atomico: dos cancelaciones simultaneas liberaban los cupos dos veces.
    const done = await transitionExperienceBooking(
      booking._id, booking.status, { status: 'cancelled', cancelled_by: 'tourist', late_cancel: late }, req.user._id,
    );
    if (!done) {
      return res.status(409).json({ success: false, error: 'Booking status changed, reload and try again' });
    }

    const experienceId = booking.experience_id?._id;
    if (experienceId && holdsSpots(booking)) {
      await releaseSpots(req.tenantId, experienceId, booking.num_spots);
      await promoteNextWaitlistEntry(req.tenantId, experienceId);
    }
    if (late) {
      await recordFault({
        tenantId: req.tenantId, userId: req.user._id, kind: 'client_late_cancel', service: 'event',
        bookingId: booking._id, listingTitle: booking.experience_id?.title, now,
      });
    }

    res.json({ success: true, data: { booking_id: booking._id, status: 'cancelled', late_cancel: late } });

    if (wasApproved) pushToExperienceUser(booking.organizer_id, 'tourist_cancelled', '/organizer/bookings');
  } catch (error) {
    next(error);
  }
};
