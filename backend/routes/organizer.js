const express = require('express');
const { body } = require('express-validator');
const {
  createExperience, updateExperience, getMyExperiences,
  getOrganizerExperienceBookings, completeExperienceBooking,
  getMyRecurrences, createRecurrence, updateRecurrence, pauseRecurrence, endRecurrence,
  getRecurrenceOccurrences,
} = require('../controllers/organizerController');
const { approveExperienceBooking, rejectExperienceBooking } = require('../controllers/experienceBookingController');
const { protect, authorize, requireApproved, requireWhatsapp, requireVerifiedEmail } = require('../middleware/auth');
const { setTenant } = require('../middleware/tenant');
const validate = require('../middleware/validate');
const { isValidCountry } = require('../utils/countries');
const { isValidPoint } = require('../utils/geo');
const { isValidTimeZone } = require('../utils/timezone');

const updateValidators = [
  body('location.country').optional().custom(isValidCountry).withMessage('Invalid country (ISO code, e.g. MX)'),
  body('location.geo').optional().custom(isValidPoint).withMessage('Invalid meeting point (GeoJSON Point, [lng, lat])'),
  body('timezone').optional().custom(isValidTimeZone).withMessage('Invalid timezone'),
];

const router = express.Router();

// protect primero: asi setTenant usa el tenant del usuario autenticado.
router.use(protect);
router.use(setTenant);
router.use(authorize('organizer'));
// Un organizador rechazado puede ver lo suyo, pero no crear ni cambiar nada.
router.use((req, res, next) => (req.method === 'GET' ? next() : requireApproved(req, res, next)));

const experienceValidators = [
  body('title').notEmpty().withMessage('Title is required'),
  body('description').notEmpty().withMessage('Description is required'),
  body('location.city').notEmpty().withMessage('City is required'),
  body('location.country').custom(isValidCountry).withMessage('Country is required (ISO code, e.g. MX)'),
  body('location.geo').custom(isValidPoint).withMessage('Meeting point is required (GeoJSON Point, [lng, lat])'),
  body('timezone').custom(isValidTimeZone).withMessage('Timezone is required (e.g. America/Mexico_City)'),
  body('max_participants').isInt({ min: 1 }).withMessage('Max participants must be at least 1'),
  body('pricing').isArray({ min: 1 }).withMessage('At least one pricing entry is required'),
];

// Excursiones de fecha única
router.get('/experiences', getMyExperiences);
router.post('/experiences', requireWhatsapp, requireVerifiedEmail, [
  ...experienceValidators,
  body('date').isISO8601().withMessage('Date is required'),
], validate, createExperience);
router.put('/experiences/:id', updateValidators, validate, updateExperience);

router.get('/experience-bookings', getOrganizerExperienceBookings);
router.post('/experience-bookings/:id/approve', approveExperienceBooking);
router.post('/experience-bookings/:id/reject', rejectExperienceBooking);
router.post('/experience-bookings/:id/complete', completeExperienceBooking);

// Excursiones recurrentes
router.get('/recurrences', getMyRecurrences);
router.post('/recurrences', requireWhatsapp, requireVerifiedEmail, [
  ...experienceValidators,
  body('recurrence.start_date').isISO8601().withMessage('recurrence.start_date is required'),
  body('recurrence.days_of_week').isArray({ min: 1 }).withMessage('recurrence.days_of_week is required'),
], validate, createRecurrence);
router.put('/recurrences/:id', updateValidators, validate, updateRecurrence);
router.post('/recurrences/:id/pause', pauseRecurrence);
router.post('/recurrences/:id/end', endRecurrence);
router.get('/recurrences/:id/occurrences', getRecurrenceOccurrences);

module.exports = router;
