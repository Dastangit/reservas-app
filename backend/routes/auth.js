const express = require('express');
const { body } = require('express-validator');
const {
  register, login, refreshToken, logout,
  verifyTwoFactor, setupTwoFactor, enableTwoFactor, disableTwoFactor,
  updateOnboarding, forgotPassword, resetPassword,
  verifyEmail, resendVerification,
} = require('../controllers/authController');
const { protect, authorize } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { normalizePhone, INTL_PHONE, PHONE_FORMAT_ERROR } = require('../utils/phone');
const { parseLogin } = require('../utils/accountContact');
const { RESET_CHANNELS } = require('../utils/passwordReset');
const {
  loginLimiter, loginIpLimiter, passwordResetLimiter, twoFactorLimiter, registerLimiter, registerIpLimiter,
  emailVerificationLimiter,
} = require('../middleware/rateLimiter');

const MIN_PASSWORD = 8;

// En login y recuperacion, `email` admite el correo o el telefono de la cuenta.
const validLogin = (value) => Boolean(parseLogin(value));
const LOGIN_ERROR = 'Enter your email or your phone with country code, e.g. +34600000000';

const router = express.Router();

router.post('/register', registerIpLimiter, registerLimiter, [
  // Obligatorio salvo con telefono de Cuba (lo comprueba register).
  body('email').optional({ values: 'falsy' }).trim().toLowerCase().isEmail().withMessage('Valid email is required'),
  body('password').isString().isLength({ min: MIN_PASSWORD, max: 128 }).withMessage(`Password must be at least ${MIN_PASSWORD} characters`),
  body('name').isString().trim().isLength({ min: 1, max: 100 }).withMessage('Name is required'),
  body('phone').customSanitizer(normalizePhone).matches(INTL_PHONE).withMessage(PHONE_FORMAT_ERROR),
  body('phone_whatsapp').optional().isBoolean().toBoolean(),
  body('whatsapp_phone').optional({ values: 'falsy' }).customSanitizer(normalizePhone).matches(INTL_PHONE).withMessage(PHONE_FORMAT_ERROR),
  body('role').optional().isIn(['tourist', 'host', 'organizer']).withMessage('Role must be tourist, host or organizer'),
  body('lang').optional().isIn(['en', 'es', 'fr']).withMessage('Invalid language'),
], validate, register);

router.post('/login', loginIpLimiter, loginLimiter, [
  body('email').custom(validLogin).withMessage(LOGIN_ERROR),
  body('password').notEmpty().withMessage('Password is required'),
], validate, login);

router.post('/refresh', [
  body('refresh_token').notEmpty().withMessage('Refresh token is required'),
], validate, refreshToken);

router.post('/logout', protect, logout);

// Sin sesion: el enlace se puede abrir en otro dispositivo.
router.post('/verify-email', [
  body('token').isString().notEmpty().withMessage('token is required'),
], validate, verifyEmail);
router.post('/verify-email/resend', protect, emailVerificationLimiter, [
  body('lang').optional().isIn(['en', 'es', 'fr']).withMessage('Invalid language'),
], validate, resendVerification);

router.post('/onboarding', protect, [
  body('field').isIn(['welcome_seen', 'terms_viewed']).withMessage('Invalid field'),
], validate, updateOnboarding);

router.post('/verify-2fa', twoFactorLimiter, [
  body('pending_token').notEmpty().withMessage('pending_token is required'),
  body('code').notEmpty().withMessage('code is required'),
], validate, verifyTwoFactor);

router.post('/2fa/setup', protect, authorize('admin'), setupTwoFactor);
router.post('/2fa/enable', protect, authorize('admin'), [
  body('code').notEmpty().withMessage('code is required'),
], validate, enableTwoFactor);
router.post('/2fa/disable', protect, authorize('admin'), [
  body('password').notEmpty().withMessage('password is required'),
], validate, disableTwoFactor);

// Bucket propio (passwordResetLimiter), separado del de login -- probar
// esto varias veces no debe agotar los intentos de login/registro de la IP.
router.post('/forgot-password', passwordResetLimiter, [
  body('email').custom(validLogin).withMessage(LOGIN_ERROR),
  body('channel').optional().isIn(RESET_CHANNELS).withMessage('Invalid channel'),
  body('lang').optional().isIn(['en', 'es', 'fr']).withMessage('Invalid language'),
], validate, forgotPassword);

router.post('/reset-password', passwordResetLimiter, [
  body('token').notEmpty().withMessage('token is required'),
  body('token').isString().withMessage('token is required'),
  body('new_password').isString().isLength({ min: MIN_PASSWORD, max: 128 }).withMessage(`Password must be at least ${MIN_PASSWORD} characters`),
], validate, resetPassword);

module.exports = router;
