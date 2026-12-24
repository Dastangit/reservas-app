const express = require('express');
const { body, param, query } = require('express-validator');
const {
  correctReview, getExperienceReviews, getMine, getPropertyReviews, getReviewForm, replyReview, submitReview, uploadEvidence,
} = require('../controllers/reviewController');
const { uploadMiddleware } = require('../controllers/uploadController');
const { protect, optionalAuth } = require('../middleware/auth');
const { uploadLimiter } = require('../middleware/rateLimiter');
const { setTenant } = require('../middleware/tenant');
const validate = require('../middleware/validate');

const router = express.Router();
const id = param('id').isMongoId().withMessage('Invalid id');
const text = (min) => body('text').isString().trim().isLength({ min, max: 2000 }).withMessage('Write between 1 and 2000 characters');

// optionalAuth antes de setTenant: con sesion, el tenant sale del usuario.
router.use(optionalAuth);
router.use(setTenant);

router.get('/property/:id', [id], validate, getPropertyReviews);
router.get('/experience/:id', [id], validate, getExperienceReviews);

router.get('/mine', protect, getMine);
router.get('/form', protect, [
  query('service').isIn(['stay', 'event']).withMessage('Invalid service'),
  query('booking_id').isMongoId().withMessage('Invalid booking'),
], validate, getReviewForm);
router.post('/evidence', protect, uploadLimiter, uploadMiddleware, uploadEvidence);
router.post('/', protect, [
  body('service').optional().isIn(['stay', 'event']).withMessage('Invalid service'),
  body('booking_id').isMongoId().withMessage('Booking ID is required'),
], validate, submitReview);
router.post('/:id/reply', protect, [id, text(1)], validate, replyReview);
router.put('/:id', protect, [id, text(0)], validate, correctReview);

module.exports = router;
