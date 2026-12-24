const express = require('express');
const { body } = require('express-validator');
const {
  getProperties, getMyProperties, getPropertyById, createProperty,
  updateProperty, checkAvailability,
  blockDates, unblockDates, getAvailabilityCalendar,
} = require('../controllers/propertyController');
const {
  protect, authorize, optionalAuth, requireApproved, requirePhone, requireWhatsapp, requireVerifiedEmail,
} = require('../middleware/auth');
const { setTenant } = require('../middleware/tenant');
const validate = require('../middleware/validate');
const { isValidCountry } = require('../utils/countries');
const { isValidPoint } = require('../utils/geo');
const { PROPERTY_TYPES } = require('../models/Property');
const { normalizeServices } = require('../utils/propertyServices');

// El anfitrion contesta cada servicio, aunque sea "no tiene" (ver utils/propertyServices.js).
const validServices = (value) => {
  const result = normalizeServices(value);
  if (result.error) throw new Error(result.error);
  return true;
};

const router = express.Router();

// optionalAuth antes de setTenant: con sesion, el tenant sale del usuario.
router.use(optionalAuth);
router.use(setTenant);

router.get('/my', protect, authorize('host'), getMyProperties);
router.get('/', getProperties);
router.get('/:id', getPropertyById);
router.get('/:id/availability', checkAvailability);
router.get('/:id/availability/calendar', getAvailabilityCalendar);

router.post('/', protect, authorize('host'), requireApproved, requirePhone, requireWhatsapp, requireVerifiedEmail, [
  body('name').notEmpty().withMessage('Name is required'),
  body('type').isIn(PROPERTY_TYPES).withMessage(`Type must be one of: ${PROPERTY_TYPES.join(', ')}`),
  body('description').notEmpty().withMessage('Description is required'),
  body('location.city').notEmpty().withMessage('City is required'),
  body('location.country').custom(isValidCountry).withMessage('Country is required (ISO code, e.g. MX)'),
  body('location.geo').custom(isValidPoint).withMessage('Location point is required (GeoJSON Point, [lng, lat])'),
  // El barrio es lo que el turista lee antes de reservar (la direccion exacta no se publica).
  body('location.neighborhood').isString().trim().notEmpty().withMessage('Neighborhood is required'),
  body('max_guests').isInt({ min: 1 }).withMessage('Max guests must be at least 1'),
  body('price_per_night').isFloat({ min: 0 }).withMessage('Price must be a positive number'),
  body('services').custom(validServices),
], validate, createProperty);

router.put('/:id', protect, authorize('host'), requireApproved, [
  body('location.country').optional().custom(isValidCountry).withMessage('Invalid country (ISO code, e.g. MX)'),
  body('location.geo').optional().custom(isValidPoint).withMessage('Invalid location point (GeoJSON Point, [lng, lat])'),
  // `location` se reemplaza entero: si llega, trae el barrio.
  body('location.neighborhood').if(body('location').exists())
    .isString().trim().notEmpty().withMessage('Neighborhood is required'),
  body('type').optional().isIn(PROPERTY_TYPES).withMessage(`Type must be one of: ${PROPERTY_TYPES.join(', ')}`),
  body('services').optional().custom(validServices),
], validate, updateProperty);
router.post('/:id/availability/block', protect, authorize('host'), requireApproved, [
  body('start_date').notEmpty().withMessage('start_date is required'),
  body('end_date').notEmpty().withMessage('end_date is required'),
], validate, blockDates);
router.delete('/:id/availability/block/:blockId', protect, authorize('host'), requireApproved, unblockDates);

module.exports = router;
