const express = require('express');
const { body } = require('express-validator');
const { submitFeedback, submitReport, getAllFeedback, respondToFeedback } = require('../controllers/feedbackController');
const { reportLimiter } = require('../middleware/rateLimiter');
const { protect, authorize, optionalAuth } = require('../middleware/auth');
const { setTenant } = require('../middleware/tenant');
const validate = require('../middleware/validate');

const router = express.Router();

// optionalAuth antes de setTenant: con sesion, el tenant sale del usuario.
router.use(optionalAuth);
router.use(setTenant);

router.post('/', protect, [
  body('message').notEmpty().withMessage('Feedback message is required'),
], validate, submitFeedback);

router.post('/report', protect, authorize('tourist', 'host', 'organizer'), reportLimiter, [
  body('reason').isIn(['off_platform', 'advance_payment', 'offensive', 'scam', 'other']).withMessage('Choose a reason'),
  body('message').optional({ values: 'falsy' }).isString().trim().isLength({ max: 2000 }).withMessage('Up to 2000 characters'),
  body('message').if(body('reason').equals('other')).notEmpty().withMessage('Tell us what happened'),
  body('chat_id').if(body('booking_id').not().exists()).isMongoId().withMessage('Invalid conversation'),
  body('booking_id').optional().isMongoId().withMessage('Invalid booking'),
], validate, submitReport);

router.get('/', protect, authorize('admin'), getAllFeedback);
router.post('/:id/respond', protect, authorize('admin'), [
  body('response').notEmpty().withMessage('Response is required'),
], validate, respondToFeedback);

module.exports = router;
