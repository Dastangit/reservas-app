const express = require('express');
const { protect, authorize } = require('../middleware/auth');
const { setTenant } = require('../middleware/tenant');
const { getMyCommissions } = require('../controllers/commissionController');

const router = express.Router();

// El dueno ve sus deudas del 10 % (el pago lo registra solo el admin).
router.get('/my', protect, setTenant, authorize('host', 'organizer'), getMyCommissions);

module.exports = router;
