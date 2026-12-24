const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const { setTenant } = require('../middleware/tenant');
const { getVapidPublicKey, subscribe, unsubscribe } = require('../controllers/pushController');

// Admins (avisos de la plataforma), duenos (recordatorios del 10 %, solicitudes
// y chat) y clientes (reservas y chat). La clave publica no es sensible.
const PUSH_ROLES = ['admin', 'host', 'organizer', 'tourist'];
router.get('/vapid-public-key', protect, authorize(...PUSH_ROLES), getVapidPublicKey);
router.post('/subscribe', protect, setTenant, authorize(...PUSH_ROLES), subscribe);
router.post('/unsubscribe', protect, authorize(...PUSH_ROLES), unsubscribe);

module.exports = router;
