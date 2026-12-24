const mongoose = require('mongoose');
const Property = require('../models/Property');
const Booking = require('../models/Booking');
const { DATE_BLOCKING_STATUSES } = require('../utils/bookingRules');
const { heroPhotosWithStatus } = require('./heroPhotoController');
const { parsePagination } = require('../utils/helpers');
const { findDestination, looseRegex } = require('../utils/destination');

// Filtro de lugar: el pais exacto y la ciudad o el barrio (sin tildes).
function propertyPlaceFilter({ country, city, conflict }) {
  const filter = {};
  if (conflict) filter['location.country'] = { $in: [] };
  else if (country) filter['location.country'] = country;
  if (city) {
    const place = looseRegex(city);
    filter.$or = [{ 'location.city': place }, { 'location.neighborhood': place }];
  }
  return filter;
}

exports.search = async (req, res, next) => {
  try {
    const {
      q, check_in, check_out, num_guests, city, country,
      min_price, max_price, type, amenities,
      rating_min, sort_by,
    } = req.query;
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 10, maxLimit: 50 });

    const base = { tenant_id: req.tenantId, status: 'active', suspended: { $ne: true } };

    // q es la caja «¿A donde vas?»: pais, ciudad, barrio o «ciudad, pais».
    // Tolera errores de escritura («Habanna», «Mejico», «Kuba»).
    const destination = await findDestination({ q, city, country }, {
      hasResults: (d) => Property.exists({ ...base, ...propertyPlaceFilter(d) }),
      places: async (placeCountry) => {
        const where = placeCountry ? { ...base, 'location.country': placeCountry } : base;
        const [cities, neighborhoods] = await Promise.all([
          Property.distinct('location.city', where),
          Property.distinct('location.neighborhood', where),
        ]);
        return [...cities, ...neighborhoods];
      },
    });
    const query = { ...base, ...propertyPlaceFilter(destination) };
    if (num_guests) query.max_guests = { $gte: Number(num_guests) };
    if (min_price || max_price) {
      query.price_per_night = {};
      if (min_price) query.price_per_night.$gte = Number(min_price);
      if (max_price) query.price_per_night.$lte = Number(max_price);
    }
    if (type) query.type = String(type);
    if (amenities) query.amenities = { $in: String(amenities).split(',') };
    if (rating_min) query.rating = { $gte: Number(rating_min) };

    // La disponibilidad se filtra EN la consulta (no despues de paginar), asi
    // el total y las paginas son correctos. Cuenta reservas vigentes y tambien
    // las fechas bloqueadas a mano por el host.
    const checkIn = check_in ? new Date(check_in) : null;
    const checkOut = check_out ? new Date(check_out) : null;
    if (checkIn && checkOut && !Number.isNaN(checkIn.getTime()) && !Number.isNaN(checkOut.getTime())) {
      const bookedIds = await Booking.distinct('property_id', {
        tenant_id: req.tenantId,
        // Las solicitudes pendientes no ocupan fechas (utils/bookingRules.js).
        status: { $in: DATE_BLOCKING_STATUSES },
        check_in: { $lt: checkOut },
        check_out: { $gt: checkIn },
      });
      query._id = { $nin: bookedIds };
      query.blocked_dates = {
        $not: { $elemMatch: { start_date: { $lt: checkOut }, end_date: { $gt: checkIn } } },
      };
    }

    let sortOption = { created_at: -1 };
    if (sort_by === 'price_asc') sortOption = { price_per_night: 1 };
    if (sort_by === 'price_desc') sortOption = { price_per_night: -1 };
    if (sort_by === 'rating_desc') sortOption = { rating: -1 };
    if (sort_by === 'newest') sortOption = { created_at: -1 };

    const [properties, total_count] = await Promise.all([
      Property.find(query)
        .select('-admin_notes -rejection_reason -suspension_reason -changes_pending_review -location.address -location.geo -blocked_dates')
        .sort(sortOption)
        .skip(skip)
        .limit(limit)
        .populate('host_id', 'name'),
      Property.countDocuments(query),
    ]);

    const filters_applied = {};
    if (destination.city) filters_applied.city = destination.city;
    if (destination.country) filters_applied.country = destination.country;
    if (destination.corrected_from) filters_applied.corrected_from = destination.corrected_from;
    if (check_in) filters_applied.check_in = check_in;
    if (check_out) filters_applied.check_out = check_out;
    if (num_guests) filters_applied.num_guests = Number(num_guests);
    if (min_price) filters_applied.min_price = Number(min_price);
    if (max_price) filters_applied.max_price = Number(max_price);
    if (type) filters_applied.type = type;
    if (amenities) filters_applied.amenities = String(amenities).split(',');
    if (rating_min) filters_applied.rating_min = Number(rating_min);
    if (sort_by) filters_applied.sort_by = sort_by;

    res.json({
      success: true,
      data: {
        results: properties,
        total_count,
        page,
        per_page: limit,
        filters_applied,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Paises con anuncios activos y cuantos tiene cada uno, para que el cliente
// que no indico destino elija uno («Cuba · 12»).
exports.getCountries = async (req, res, next) => {
  try {
    const rows = await Property.aggregate([
      { $match: {
        tenant_id: new mongoose.Types.ObjectId(String(req.tenantId)),
        status: 'active',
        suspended: { $ne: true },
        'location.country': { $type: 'string', $ne: '' },
      } },
      { $group: { _id: '$location.country', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
    ]);
    res.json({ success: true, data: { countries: rows.map((r) => ({ country: r._id, count: r.count })) } });
  } catch (error) {
    next(error);
  }
};

// Destinos para el carrusel de la home: solo las ciudades cuya foto eligio el
// admin (HeroPhoto), y solo mientras su anuncio siga activo y conserve la foto.
// Nunca muestra lugares a los que la plataforma no pueda llevar al cliente.
exports.getDestinations = async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 8, 20);

    const destinations = (await heroPhotosWithStatus(req.tenantId))
      .filter((h) => h.valid)
      .map((h) => ({ city: h.city, image_url: h.url }))
      .sort(() => Math.random() - 0.5)
      .slice(0, limit);

    res.json({ success: true, data: { destinations } });
  } catch (error) {
    next(error);
  }
};
