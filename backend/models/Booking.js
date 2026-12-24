const mongoose = require('mongoose');
const noShowFields = require('./noShowFields');
const paymentMethodsFields = require('./paymentMethodsFields');
const { servicesSchema } = require('./Property');

const bookingSchema = new mongoose.Schema({
  tenant_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
  },
  property_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Property',
    required: true,
  },
  tourist_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  host_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  check_in: {
    type: Date,
    required: true,
  },
  check_out: {
    type: Date,
    required: true,
  },
  num_nights: {
    type: Number,
    required: true,
  },
  num_guests: {
    type: Number,
    required: true,
  },
  booking_type: {
    type: String,
    enum: ['pre_booking'],
    required: true,
  },
  total_amount: {
    type: Number,
    required: true,
  },
  // Moneda del precio del alojamiento al reservar (base del 10 %).
  currency: {
    type: String,
    uppercase: true,
    trim: true,
  },
  payment_option: {
    type: String,
    enum: ['full_payment', 'daily_payment'],
    required: true,
  },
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
  // Copia de lo que el anfitrion declaraba ofrecer cuando se hizo la reserva.
  // Manda sobre la ficha actual: es la prueba ante un reclamo.
  offer_snapshot: {
    services: servicesSchema,
    amenities: [String],
    payment_methods: paymentMethodsFields,
  },
  // Cuando el turista marco "He leido lo que incluye y lo que no".
  offer_accepted_at: Date,
  // El anfitrion cambio la oferta despues de reservar (sin ser una mejora
  // clara): el turista lo ve en su reserva y puede presentar un reclamo.
  offer_changed_at: Date,
  offer_changes: [String],
  // Hasta cuando puede aceptar el dueno (utils/bookingRules.js#responseDeadline).
  // Pasado el plazo, jobs/approvalReminder.js la marca 'expired'.
  respond_by: Date,
  // Quien cancelo y si fue tarde (menos de 24 h antes, ya aceptada: media marca).
  cancelled_by: { type: String, enum: ['tourist', 'host', 'admin', 'system'] },
  late_cancel: Boolean,
  // Motivo que dio el dueno al cancelar (lo ve el cliente).
  cancellation_reason: String,
  // Caso «no vino» / «no se presento» (utils/noShow.js).
  no_show: noShowFields,
  // El dueno no se presento: no genera el 10 %.
  owner_no_show: Boolean,
  // Recordatorio 48 h antes con el boton "ya no voy" (jobs/approvalReminder.js).
  reminder_sent_at: Date,
  // Cuando jobs/commissionCron.js creo (o descarto) la deuda del 10 % de esta
  // reserva completada. Evita crearla dos veces.
  commission_at: Date,
  status: {
    type: String,
    // Sin tarifa: la reserva nace como solicitud pendiente de aprobacion.
    // (Las reservas de antes que quedaron en 'pending_payment' las cancela
    // jobs/bookingLifecycle.js.)
    // 'expired': el dueno no respondio a tiempo.
    // 'no_show': cerrada porque una de las partes no se presento.
    enum: ['pending_approval', 'approved', 'rejected', 'completed', 'cancelled', 'expired', 'no_show'],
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
  host_notes: String,
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

bookingSchema.index({ tenant_id: 1, status: 1 });
bookingSchema.index({ tourist_id: 1 });
bookingSchema.index({ host_id: 1 });
bookingSchema.index({ property_id: 1, check_in: 1, check_out: 1 });
bookingSchema.index({ status: 1, check_out: 1 });
bookingSchema.index({ status: 1, commission_at: 1 });
bookingSchema.index({ status: 1, respond_by: 1 });
bookingSchema.index({ 'no_show.state': 1, 'no_show.respond_by': 1 });

module.exports = mongoose.model('Booking', bookingSchema);
