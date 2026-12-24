const express = require('express');
const { body } = require('express-validator');
const {
  getExperiences, getExperienceById, createExperienceBooking, joinWaitlist,
  claimWaitlistSpot,
} = require('../controllers/experienceController');
const { protect, authorize, optionalAuth, requireVerifiedEmail } = require('../middleware/auth');
const { setTenant } = require('../middleware/tenant');
const validate = require('../middleware/validate');

const router = express.Router();

// optionalAuth antes de setTenant: con sesion, el tenant sale del usuario.
router.use(optionalAuth);
router.use(setTenant);

// Públicas
router.get('/', getExperiences);
router.get('/:id', getExperienceById);

// Turista (autenticado)
router.post('/:id/book', protect, authorize('tourist'), requireVerifiedEmail, [
  body('payment_info').isArray({ min: 1 }).withMessage('payment_info is required'),
  body('tourist_data.phone').matches(/^\+[1-9]\d{7,14}$/).withMessage('Phone must include country code, e.g. +34600000000'),
  body('tourist_data.language').optional().isIn(['es', 'en', 'fr']).withMessage('Invalid language'),
], validate, createExperienceBooking);

router.post('/:id/waitlist', protect, authorize('tourist'), requireVerifiedEmail, joinWaitlist);

router.post('/:id/waitlist/:waitlistId/claim', protect, authorize('tourist'), requireVerifiedEmail, [
  body('payment_info').isArray({ min: 1 }).withMessage('payment_info is required'),
  body('tourist_data.phone').matches(/^\+[1-9]\d{7,14}$/).withMessage('Phone must include country code, e.g. +34600000000'),
], validate, claimWaitlistSpot);

module.exports = router;
