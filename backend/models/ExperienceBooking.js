const mongoose = require('mongoose');
const noShowFields = require('./noShowFields');
const paymentMethodsFields = require('./paymentMethodsFields');
const { isValidCurrency } = require('../utils/currencies');

const experienceBookingSchema = new mongoose.Schema({
  tenant_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
  },
  experience_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Experience',
    required: true,
  },
  tourist_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  organizer_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  // Total de cupos reservados -- debe igualar la suma de payment_info[].num_spots
  num_spots: {
    type: Number,
    required: true,
    min: 1,
  },
  // Registro de lo que el organizador va a cobrar directo al cliente -- NO
  // es un pago que pase por la plataforma. Es un array porque una reserva
  // puede mezclar audiencias si la excursion lo permite
  // (Experience.allows_mixed_audience === true); si no lo permite, el
  // controller valida que este array tenga una sola entrada.
  payment_info: [{
    audience: {
      type: String,
      enum: ['local', 'tourist'],
      required: true,
    },
    currency: {
      type: String,
      uppercase: true,
      trim: true,
      validate: { validator: isValidCurrency, message: 'Invalid currency' },
      required: true,
    },
    amount: {
      type: Number,
      required: true, // monto total de este tramo
    },
    num_spots: {
      type: Number,
      required: true,
      min: 1,
    },
  }],
  // Copia de las formas de pago que aceptaba el organizador al solicitar.
  payment_methods: paymentMethodsFields,
  // El organizador quito despues alguna de ellas: el cliente lo ve en su reserva.
  offer_changed_at: Date,
  offer_changes: [String],
  tourist_data: {
    name: String,
    email: String,
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      match: [/^\+[1-9]\d{7,14}$/, 'Phone must be in international format, e.g. +34600000000'],
    },
    contact_method: {
      type: String,
      enum: ['whatsapp', 'email'],
    },
    language: {
      type: String,
      enum: ['es', 'en', 'fr'],
      default: 'es',
    },
  },
  // Hasta cuando puede responder el organizador (utils/bookingRules.js
  // responseDeadline); sin respuesta, jobs/holdExpiry.js la caduca.
  respond_by: Date,
  // Plazo de las reservas anteriores a respond_by (24 h desde que se crearon).
  hold_expires_at: Date,
  // Si ocupa plazas en Experience.current_participants: la aceptada siempre, y
  // la pendiente solo si viene de la lista de espera (o es anterior al campo).
  holds_spots: Boolean,
  cancelled_by: { type: String, enum: ['tourist', 'organizer', 'admin', 'system'] },
  // Cancelada por el cliente con menos de 24 h: media marca.
  late_cancel: Boolean,
  // Motivo que dio el dueno al cancelar (lo ve el cliente).
  cancellation_reason: String,
  // Caso «no vino» / «no se presento» (utils/noShow.js).
  no_show: noShowFields,
  // El dueno no se presento: no genera el 10 %.
  owner_no_show: Boolean,
  // Recordatorio 48 h antes con la opcion de cancelar gratis.
  reminder_sent_at: Date,
  // Cuando jobs/commissionCron.js creo (o descarto) la deuda del 10 % de esta
  // reserva completada. Evita crearla dos veces.
  commission_at: Date,
  status: {
    type: String,
    enum: ['pending_approval', 'approved', 'rejected', 'expired', 'completed', 'cancelled', 'no_show'],
    default: 'pending_approval',
  },
  status_history: [{
    status: String,
    changed_at: Date,
    changed_by: String,
  }],
  approved_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  approved_at: Date,
  rejection_reason: String,
  admin_notes: String,
  organizer_notes: String,
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

experienceBookingSchema.index({ tenant_id: 1, status: 1 });
experienceBookingSchema.index({ status: 1, commission_at: 1 });
experienceBookingSchema.index({ experience_id: 1 });
experienceBookingSchema.index({ organizer_id: 1 });
experienceBookingSchema.index({ status: 1, respond_by: 1 });
experienceBookingSchema.index({ tourist_id: 1, status: 1 });
experienceBookingSchema.index({ 'no_show.state': 1, 'no_show.respond_by': 1 });

module.exports = mongoose.model('ExperienceBooking', experienceBookingSchema);
