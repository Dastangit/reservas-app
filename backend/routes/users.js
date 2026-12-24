const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const { body } = require('express-validator');
const { emailChangeLimiter } = require('../middleware/rateLimiter');
const validate = require('../middleware/validate');
const { setTenant } = require('../middleware/tenant');
const {
  getProfile,
  updateProfile,
  changePassword,
  getUserById,
  getUsers,
  getMyStanding,
  updateMyEmail,
} = require('../controllers/userController');

router.get('/profile', protect, getProfile);
router.get('/standing', protect, setTenant, getMyStanding);
router.put('/profile', protect, updateProfile);
router.put('/email', protect, emailChangeLimiter, [
  body('email').isString().trim().isEmail().withMessage('Valid email is required'),
  body('current_password').isString().notEmpty().withMessage('Current password is required'),
], validate, updateMyEmail);
router.post('/change-password', protect, changePassword);
router.get('/', protect, setTenant, authorize('admin'), getUsers);
router.get('/:id', protect, setTenant, authorize('admin'), getUserById);

module.exports = router;
