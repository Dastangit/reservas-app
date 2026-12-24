const express = require('express');
const {
  getMyExperienceBookings, getExperienceBookingById, cancelExperienceBooking,
} = require('../controllers/experienceController');
const {
  cancelByOwner, reportNoShow, respondNoShow, appealNoShow,
} = require('../controllers/noShowController');
const { noShowNote, noShowAnswer } = require('../middleware/noShowValidators');
const validate = require('../middleware/validate');
const { protect, authorize } = require('../middleware/auth');
const { setTenant } = require('../middleware/tenant');

const router = express.Router();

// protect primero: asi setTenant usa el tenant del usuario autenticado.
router.use(protect);
router.use(setTenant);

router.get('/', getMyExperienceBookings);
router.get('/:id', getExperienceBookingById);
router.post('/:id/cancel', cancelExperienceBooking);
router.post('/:id/owner-cancel', authorize('organizer'), cancelByOwner('event'));
router.post('/:id/no-show', noShowNote, validate, reportNoShow('event'));
router.post('/:id/no-show/respond', noShowAnswer, validate, respondNoShow('event'));
router.post('/:id/no-show/appeal', noShowNote, validate, appealNoShow('event'));

module.exports = router;
