const Property = require('../models/Property');
const { withPropertyLock } = require('../utils/propertyLock');
const Booking = require('../models/Booking');
const { DATE_BLOCKING_STATUSES } = require('../utils/bookingRules');
const { rejectOverlappingRequests } = require('./bookingController');
const { notifyAdmins } = require('../utils/pushNotifications');
const { escapeRegex, parsePagination } = require('../utils/helpers');
const { sanitizeImages } = require('../utils/images');
const { normalizeCountry } = require('../utils/countries');
const { normalizeServices } = require('../utils/propertyServices');
const { flagOfferChanges } = require('../utils/offerChanges');
const { prepareLocation } = require('../utils/geo');
const { normalizePaymentMethods, paymentMethodsUpdate, otherTextChanged } = require('../utils/paymentMethods');

// Campos que un host puede enviar al crear/editar una propiedad. Todo lo demas
// (status, suspended, rating, reviews_count, approval_date, admin_notes,
// blocked_dates...) lo controla el servidor o el admin, nunca el cliente.
const HOST_EDITABLE_FIELDS = [
  'name', 'type', 'description', 'location', 'max_guests', 'bedrooms', 'bathrooms',
  'bed_types', 'price_per_night', 'currency', 'amenities', 'services', 'images', 'payment_options',
  'payment_methods',
];

const pickFields = (source, keys) => Object.fromEntries(
  keys.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]),
);

// Servicios "otros" en texto libre: sin vacios ni repetidos, con tope.
const cleanAmenities = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map((a) => String(a ?? '').trim().slice(0, 60)).filter(Boolean))].slice(0, 30);

// Deja services y amenities en forma canonica (la ruta ya valido services).
function normalizeOffer(fields) {
  if (fields.services !== undefined) fields.services = normalizeServices(fields.services).value;
  if (fields.amenities !== undefined) fields.amenities = cleanAmenities(fields.amenities);
  return fields;
}

// Cambios que el admin debe volver a revisar en una propiedad ya aprobada
// (un host podia cambiar fotos/descripcion o meter su contacto sin control).
// Lo que ofrece (services, amenities) tambien: evita reclamos de turistas.
const REVIEWABLE_FIELDS = ['name', 'type', 'description', 'location', 'images', 'services', 'amenities'];

// Valor guardado comparable con el que llega ya normalizado.
const storedValue = (field, current) => (field === 'services'
  ? normalizeServices(current.services).value ?? null
  : current[field]);

// Campos internos que no se muestran a quien no es dueno ni admin.
const INTERNAL_FIELDS = ['admin_notes', 'rejection_reason', 'suspension_reason', 'changes_pending_review'];

// Direccion y punto exactos: en publico solo la zona aproximada (`approx`).
// El turista los recibe con la reserva aprobada (bookingController).
const PRIVATE_LOCATION_FIELDS = ['location.address', 'location.geo'];
// Los listados no necesitan los bloqueos (el calendario los pide aparte).
const PUBLIC_PROPERTY_SELECT = [...INTERNAL_FIELDS, ...PRIVATE_LOCATION_FIELDS, 'blocked_dates']
  .map((f) => `-${f}`).join(' ');

// En publico, de un bloqueo solo se dan las fechas: el motivo ("familia de
// visita") y quien lo puso son del anfitrion.
const publicBlockedDates = (blocks = []) => blocks.map((b) => ({ start_date: b.start_date, end_date: b.end_date }));

const isPublicProperty = (property) => property.status === 'active' && !property.suspended;

const canSeeInternal = (req, hostId) => Boolean(req.user)
  && (req.user.role === 'admin' || String(req.user._id) === String(hostId?._id || hostId));

exports.getProperties = async (req, res, next) => {
  try {
    const {
      city, country, min_price, max_price, type, amenities,
      rating_min, sort,
    } = req.query;
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 10, maxLimit: 50 });

    const query = { tenant_id: req.tenantId, status: 'active', suspended: { $ne: true } };

    if (city) query['location.city'] = new RegExp(escapeRegex(city), 'i');
    if (normalizeCountry(country)) query['location.country'] = normalizeCountry(country);
    if (min_price || max_price) {
      query.price_per_night = {};
      if (min_price) query.price_per_night.$gte = Number(min_price);
      if (max_price) query.price_per_night.$lte = Number(max_price);
    }
    if (type) query.type = String(type);
    if (amenities) query.amenities = { $in: String(amenities).split(',') };
    if (rating_min) query.rating = { $gte: Number(rating_min) };

    let sortOption = { created_at: -1 };
    if (sort === 'price_asc') sortOption = { price_per_night: 1 };
    if (sort === 'price_desc') sortOption = { price_per_night: -1 };
    if (sort === 'rating_desc') sortOption = { rating: -1 };

    const [properties, total_count] = await Promise.all([
      Property.find(query).select(PUBLIC_PROPERTY_SELECT)
        .sort(sortOption).skip(skip).limit(limit).populate('host_id', 'name'),
      Property.countDocuments(query),
    ]);

    res.json({
      success: true,
      data: {
        properties,
        total_count,
        page,
        per_page: limit,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.getMyProperties = async (req, res, next) => {
  try {
    const properties = await Property.find({
      tenant_id: req.tenantId,
      host_id: req.user._id,
    }).populate('host_id', 'name');

    res.json({
      success: true,
      data: { properties },
    });
  } catch (error) {
    next(error);
  }
};

exports.getPropertyById = async (req, res, next) => {
  try {
    const property = await Property.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
    }).populate('host_id', 'name profile.avatar_url');

    if (!property) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    const privileged = canSeeInternal(req, property.host_id);
    const isPublic = isPublicProperty(property);
    // Las propiedades pendientes, rechazadas o suspendidas solo las ve su host o el admin.
    if (!isPublic && !privileged) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    const data = property.toObject();
    if (!privileged) {
      INTERNAL_FIELDS.forEach((f) => delete data[f]);
      data.blocked_dates = publicBlockedDates(data.blocked_dates);
      if (data.location) {
        delete data.location.address;
        delete data.location.geo;
      }
    }

    res.json({ success: true, data: { property: data } });
  } catch (error) {
    next(error);
  }
};

exports.createProperty = async (req, res, next) => {
  try {
    const fields = normalizeOffer(pickFields(req.body, HOST_EDITABLE_FIELDS));
    if (fields.images !== undefined) fields.images = sanitizeImages(fields.images, req.user._id);
    fields.location = prepareLocation(fields.location, null, { withApprox: true });
    const payment = normalizePaymentMethods(fields.payment_methods, fields.location?.country);
    if (payment.error) return res.status(400).json({ success: false, ...payment });
    fields.payment_methods = payment.value;

    const property = await Property.create({
      ...fields,
      tenant_id: req.tenantId,
      host_id: req.user._id,
      status: 'pending_approval',
    });

    res.status(201).json({
      success: true,
      data: { property_id: property._id, status: property.status },
    });

    notifyAdmins(req.tenantId, {
      title: 'Propiedad nueva pendiente de aprobación',
      body: `"${property.name}" fue enviada para revisión.`,
      url: '/admin/properties',
    });
  } catch (error) {
    next(error);
  }
};

exports.updateProperty = async (req, res, next) => {
  try {
    let property = await Property.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      host_id: req.user._id,
    });

    if (!property) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    const allowedUpdates = normalizeOffer(pickFields(req.body, HOST_EDITABLE_FIELDS));
    if (allowedUpdates.images !== undefined) {
      allowedUpdates.images = sanitizeImages(allowedUpdates.images, req.user._id, property.images);
    }
    if (allowedUpdates.location !== undefined) {
      allowedUpdates.location = prepareLocation(allowedUpdates.location, property.location, { withApprox: true });
    }

    const payment = paymentMethodsUpdate(property, allowedUpdates);
    if (payment?.error) return res.status(400).json({ success: false, ...payment });
    if (payment) allowedUpdates.payment_methods = payment.value;

    // Si la propiedad ya estaba publicada y cambia contenido visible, sigue
    // publicada pero queda marcada para que el admin la revise.
    const current = property.toObject();
    const changedReviewable = property.status === 'active' && (REVIEWABLE_FIELDS.some((field) => (
      allowedUpdates[field] !== undefined
      && JSON.stringify(allowedUpdates[field]) !== JSON.stringify(storedValue(field, current))
    )) || otherTextChanged(current.payment_methods, allowedUpdates.payment_methods));
    if (changedReviewable) allowedUpdates.changes_pending_review = true;

    property = await Property.findByIdAndUpdate(req.params.id, allowedUpdates, {
      returnDocument: 'after',
      runValidators: true,
    });

    // Antes de responder: el turista debe ver el aviso en su reserva en cuanto
    // el cambio esta guardado. Un fallo aqui no deshace la edicion.
    await flagOfferChanges(req.tenantId, current, allowedUpdates)
      .catch((err) => console.error('[Oferta] No se pudieron marcar las reservas afectadas:', err.message));

    res.json({ success: true, data: { property } });

    if (changedReviewable) {
      notifyAdmins(req.tenantId, {
        title: 'Propiedad editada por revisar',
        body: `"${property.name}" cambio su contenido publicado.`,
        url: '/admin/properties',
      });
    }
  } catch (error) {
    next(error);
  }
};

// Agrega un solo rango de fechas bloqueadas (aditivo, no reemplaza el array).
// Valida contra reservas activas antes de bloquear.
exports.blockDates = async (req, res, next) => {
  try {
    const property = await Property.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      host_id: req.user._id,
    });

    if (!property) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    const { start_date, end_date, reason } = req.body;

    if (!start_date || !end_date) {
      return res.status(400).json({ success: false, error: 'start_date and end_date are required' });
    }

    // Con la propiedad bloqueada: no puede entrar una reserva entre la
    // comprobacion de conflictos y el guardado del bloqueo.
    const result = await withPropertyLock(property._id, async () => {
      // Solo choca con reservas aceptadas; las solicitudes pendientes que
      // caigan en el bloqueo se rechazan despues (rejectOverlappingRequests).
      const conflictingBooking = await Booking.findOne({
        property_id: property._id,
        tenant_id: req.tenantId,
        status: { $in: DATE_BLOCKING_STATUSES },
        check_in: { $lt: new Date(end_date) },
        check_out: { $gt: new Date(start_date) },
      });
      if (conflictingBooking) return { conflict: conflictingBooking._id };

      const updated = await Property.findByIdAndUpdate(
        property._id,
        {
          $push: {
            blocked_dates: {
              start_date,
              end_date,
              reason: reason ? String(reason).slice(0, 200) : undefined,
              blocked_by: 'host',
              blocked_by_user: req.user._id,
            },
          },
        },
        { returnDocument: 'after', runValidators: true },
      );
      return { block: updated.blocked_dates[updated.blocked_dates.length - 1] };
    });

    if (result.conflict) {
      return res.status(409).json({
        success: false,
        error: 'DATE_CONFLICT',
        conflicting_booking_id: result.conflict,
      });
    }

    const autoRejected = await rejectOverlappingRequests({
      tenantId: req.tenantId, propertyId: property._id, start: start_date, end: end_date,
      reason: 'The host blocked these dates',
    });

    res.status(201).json({
      success: true,
      data: { block: result.block, auto_rejected: autoRejected },
    });
  } catch (error) {
    next(error);
  }
};

// Elimina un bloqueo puntual por su id de subdocumento.
exports.unblockDates = async (req, res, next) => {
  try {
    const property = await Property.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
      host_id: req.user._id,
    });

    if (!property) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    const block = property.blocked_dates.id(req.params.blockId);
    if (!block) {
      return res.status(404).json({ success: false, error: 'Block not found' });
    }

    block.deleteOne();
    await property.save();

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
};

// Devuelve blocked_dates + reservas activas en un rango, para pintar el calendario visual.
// Ruta nueva y separada de checkAvailability (que sigue igual, sin tocar).
exports.getAvailabilityCalendar = async (req, res, next) => {
  try {
    const property = await Property.findOne({ _id: req.params.id, tenant_id: req.tenantId });
    const privileged = Boolean(property) && canSeeInternal(req, property.host_id);
    if (!property || (!isPublicProperty(property) && !privileged)) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    const { from, to } = req.query;
    const rangeStart = from ? new Date(from) : new Date();
    const rangeEnd = to ? new Date(to) : new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);

    const bookings = await Booking.find({
      property_id: property._id,
      tenant_id: req.tenantId,
      // El publico solo ve lo aceptado; el anfitrion y el admin, tambien las solicitudes.
      status: { $in: privileged ? ['pending_approval', ...DATE_BLOCKING_STATUSES] : DATE_BLOCKING_STATUSES },
      check_in: { $lt: rangeEnd },
      check_out: { $gt: rangeStart },
    }).select('check_in check_out status');

    res.json({
      success: true,
      data: {
        blocked_dates: privileged ? property.blocked_dates : publicBlockedDates(property.blocked_dates),
        bookings: bookings.map((b) => ({
          check_in: b.check_in,
          check_out: b.check_out,
          status: b.status,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.checkAvailability = async (req, res, next) => {
  try {
    const { check_in, check_out } = req.query;

    const property = await Property.findOne({
      _id: req.params.id,
      tenant_id: req.tenantId,
    });

    // Una propiedad pendiente, rechazada o suspendida no se anuncia como libre.
    if (!property || (!isPublicProperty(property) && !canSeeInternal(req, property.host_id))) {
      return res.status(404).json({ success: false, error: 'Property not found' });
    }

    const isBlocked = property.blocked_dates.some((blocked) => {
      const blockStart = new Date(blocked.start_date);
      const blockEnd = new Date(blocked.end_date);
      const requestStart = new Date(check_in);
      const requestEnd = new Date(check_out);

      return requestStart < blockEnd && requestEnd > blockStart;
    });

    if (isBlocked) {
      return res.json({
        success: true,
        data: { available: false, blocked_dates: publicBlockedDates(property.blocked_dates) },
      });
    }

    const existingBooking = await Booking.findOne({
      property_id: req.params.id,
      tenant_id: req.tenantId,
      status: { $in: DATE_BLOCKING_STATUSES },
      check_in: { $lt: new Date(check_out) },
      check_out: { $gt: new Date(check_in) },
    });

    res.json({
      success: true,
      data: {
        available: !existingBooking,
        blocked_dates: publicBlockedDates(property.blocked_dates),
      },
    });
  } catch (error) {
    next(error);
  }
};
