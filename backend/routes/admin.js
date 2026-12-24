const express = require('express');
const { body, param } = require('express-validator');
const {
  getDashboard, getPendingProperties, approveProperty,
  rejectProperty, getAllBookings, getSettings, updateSettings,
  getHosts, approveHost, rejectHost, suspendHost, reactivateHost, deleteHost,
  getAllProperties, adminEditProperty, adminDeleteProperty,
  adminBlockDates, adminUnblockDates, adminGetAvailabilityCalendar,
  getBookingWhatsAppLink, getBookingTouristContactLinks,
  getAuditLog,
  getPasswordResetRequests, getPasswordResetDeliveryLinks,
  getOrganizers, approveOrganizer, rejectOrganizer, suspendOrganizer, reactivateOrganizer, deleteOrganizer,
  getPendingExperiences, approveExperience, rejectExperience,
  getAllExperienceBookings,
  getExperienceBookingOrganizerWhatsAppLink, getExperienceBookingTouristContactLinks,
  getPendingCounts,
} = require('../controllers/adminController');
const { approveExperienceBooking, rejectExperienceBooking } = require('../controllers/experienceBookingController');
const {
  getCommissions, registerPayment, waiveCommission, adjustCommission, getOwnerWhatsAppLink,
} = require('../controllers/commissionController');
const {
  getPlaces, createPlace, updatePlace, deletePlace, reimportArea,
} = require('../controllers/placeController');
const {
  getHeroPhotoOptions, setHeroPhoto, removeHeroPhoto,
} = require('../controllers/heroPhotoController');
const {
  getCases, resolveCase, getReputations, getFaults, liftLimit, reopenListings, removeFault,
} = require('../controllers/noShowController');
const { getAdminReviews, moderateReview, DECISION_NAMES } = require('../controllers/reviewController');
const { RULES } = require('../utils/reviewRules');
const { updateUserContact } = require('../controllers/userController');
const { PLACE_TYPES } = require('../models/Place');
const { protect, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { isValidPoint } = require('../utils/geo');
const { setTenant } = require('../middleware/tenant');

const router = express.Router();

// protect primero: asi setTenant usa el tenant del usuario autenticado.
router.use(protect);
router.use(setTenant);
router.use(authorize('admin'));

router.get('/dashboard', getDashboard);
router.get('/properties/pending', getPendingProperties);
router.get('/properties', getAllProperties);
router.post('/properties/:id/approve', approveProperty);
router.post('/properties/:id/reject', rejectProperty);
router.put('/properties/:id', adminEditProperty);
router.delete('/properties/:id', adminDeleteProperty);
router.post('/properties/:id/availability/block', adminBlockDates);
router.delete('/properties/:id/availability/block/:blockId', adminUnblockDates);
router.get('/properties/:id/availability/calendar', adminGetAvailabilityCalendar);
router.get('/hosts', getHosts);
router.post('/hosts/:id/approve', approveHost);
router.post('/hosts/:id/reject', rejectHost);
router.post('/hosts/:id/suspend', suspendHost);
router.post('/hosts/:id/reactivate', reactivateHost);
router.delete('/hosts/:id', deleteHost);
router.get('/bookings', getAllBookings);
router.get('/bookings/:id/whatsapp-link', getBookingWhatsAppLink);
router.get('/bookings/:id/tourist-contact-links', getBookingTouristContactLinks);
// El 10 % por servicio (deudas de anfitriones y organizadores)
router.get('/commissions', getCommissions);
router.post('/commissions/pay', registerPayment);
router.post('/commissions/:id/waive', [param('id').isMongoId()], validate, waiveCommission);
router.post('/commissions/:id/adjust', [param('id').isMongoId()], validate, adjustCommission);
router.get('/commissions/owner/:ownerId/whatsapp-link', getOwnerWhatsAppLink);
router.get('/audit-log', getAuditLog);
router.get('/password-resets', getPasswordResetRequests);
router.get('/password-resets/:id/delivery-links', getPasswordResetDeliveryLinks);

// Organizadores (excursiones y viajes locales)
// Corregir el correo o el telefono de cualquier cuenta (se buscan en GET /users?q=)
router.put('/users/:id/contact', [param('id').isMongoId()], validate, updateUserContact);
router.get('/organizers', getOrganizers);
router.post('/organizers/:id/approve', approveOrganizer);
router.post('/organizers/:id/reject', rejectOrganizer);
router.post('/organizers/:id/suspend', suspendOrganizer);
router.post('/organizers/:id/reactivate', reactivateOrganizer);
router.delete('/organizers/:id', deleteOrganizer);

// Excursiones (incluye ocurrencias generadas por recurrencia)
router.get('/experiences/pending', getPendingExperiences);
router.post('/experiences/:id/approve', approveExperience);
router.post('/experiences/:id/reject', rejectExperience);

// Reservas de excursiones
router.get('/experience-bookings', getAllExperienceBookings);
router.post('/experience-bookings/:id/approve', approveExperienceBooking);
router.post('/experience-bookings/:id/reject', rejectExperienceBooking);
router.get('/experience-bookings/:id/organizer-whatsapp-link', getExperienceBookingOrganizerWhatsAppLink);
router.get('/experience-bookings/:id/tourist-contact-links', getExperienceBookingTouristContactLinks);

// Comisiones mensuales de organizadores

// Lugares de interes de los mapas (importados de OpenStreetMap o anadidos a mano)
router.get('/places', getPlaces);
router.post('/places', [
  body('name').isString().trim().isLength({ min: 1, max: 200 }).withMessage('Name is required'),
  body('type').isIn(PLACE_TYPES).withMessage(`Type must be one of: ${PLACE_TYPES.join(', ')}`),
  body('geo').custom(isValidPoint).withMessage('Mark the place on the map'),
], validate, createPlace);
router.put('/places/:id', [
  body('type').optional().isIn(PLACE_TYPES).withMessage(`Type must be one of: ${PLACE_TYPES.join(', ')}`),
  body('geo').optional().custom(isValidPoint).withMessage('Invalid point'),
  body('hidden').optional().isBoolean().withMessage('hidden must be true or false'),
], validate, updatePlace);
router.delete('/places/:id', deletePlace);
router.post('/place-areas/:id/import', reimportArea);
router.get('/hero-photos', getHeroPhotoOptions);
router.put('/hero-photos', [
  body('source_type').isIn(['Property', 'Experience']).withMessage('source_type must be Property or Experience'),
  body('source_id').isMongoId().withMessage('Invalid listing'),
  body('url').isString().isLength({ min: 1, max: 2000 }).withMessage('Choose a photo'),
], validate, setHeroPhoto);
router.delete('/hero-photos/:id', [
  param('id').isMongoId().withMessage('Invalid id'),
], validate, removeHeroPhoto);

// «No vino», marcas y reputacion de clientes y duenos (la nota queda en auditoria)
const adminNote = body('note').isString().trim().isLength({ min: 3, max: 1000 }).withMessage('Write a note explaining why');
const validId = param('id').isMongoId().withMessage('Invalid id');
router.get('/cases', getCases);
router.post('/cases/:service/:id/resolve', [
  validId,
  param('service').isIn(['stay', 'event']).withMessage('Invalid service'),
  body('outcome').isIn(['client_absent', 'owner_absent', 'served']).withMessage('Choose a decision'),
  adminNote,
], validate, resolveCase);
router.get('/reputations', getReputations);
router.get('/reputations/:id/faults', [validId], validate, getFaults);
router.post('/reputations/:id/lift-limit', [validId, adminNote], validate, liftLimit);
router.post('/reputations/:id/reopen', [validId, adminNote], validate, reopenListings);
router.post('/faults/:id/remove', [validId, adminNote], validate, removeFault);

// Resenas: cola de revision y decisiones segun las reglas publicadas
router.get('/reviews', getAdminReviews);
router.post('/reviews/:id/moderate', [
  validId,
  body('action').isIn(DECISION_NAMES).withMessage('Choose a decision'),
  body('rule').optional().isIn(RULES).withMessage('Choose the rule it does not follow'),
  body('note').optional().isString().trim().isLength({ max: 1000 }).withMessage('The note is too long'),
], validate, moderateReview);

router.get('/pending-counts', getPendingCounts);
router.get('/settings', getSettings);
router.put('/settings', updateSettings);

module.exports = router;
