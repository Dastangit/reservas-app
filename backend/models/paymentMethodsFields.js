const mongoose = require('mongoose');
const { ALL_METHODS } = require('../utils/paymentMethods');

// Formas de pago que acepta el dueno (utils/paymentMethods.js las valida segun
// el pais). Nunca datos de cuentas. Se copia en cada reserva.
module.exports = new mongoose.Schema({
  methods: [{ type: String, enum: ALL_METHODS }],
  other: String,
}, { _id: false });
