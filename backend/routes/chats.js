const express = require('express');
const { body } = require('express-validator');
const {
  getChat, getTarget, getUnread, listChats, markRead, sendMessage, startChat,
} = require('../controllers/chatController');
const { protect, requireApproved, requireVerifiedEmail } = require('../middleware/auth');
const { chatLimiter, chatSendLimiter } = require('../middleware/rateLimiter');
const { setTenant } = require('../middleware/tenant');
const validate = require('../middleware/validate');

const router = express.Router();

router.use(protect);
// Por usuario y no por IP: el chat consulta cada pocos segundos, y varias
// personas en la misma red agotarian el limite general.
router.use(chatLimiter);
router.use(setTenant);
router.use(requireApproved);

const messageBody = [
  body('text').isString().trim().isLength({ min: 1, max: 2000 }).withMessage('Write a message of up to 2000 characters'),
  body('client_key').isString().matches(/^[\w-]{8,64}$/).withMessage('Invalid message key'),
];

router.get('/', listChats);
router.get('/unread', getUnread);
router.get('/target', getTarget);
router.post('/', chatSendLimiter, requireVerifiedEmail, messageBody, validate, startChat);
router.get('/:id', getChat);
router.post('/:id/messages', chatSendLimiter, messageBody, validate, sendMessage);
router.post('/:id/read', [body('up_to').isMongoId()], validate, markRead);

module.exports = router;
