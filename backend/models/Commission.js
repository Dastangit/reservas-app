const mongoose = require('mongoose');

// El 10 % que un dueno (anfitrion, organizador y, mas adelante, chofer) debe a
// la plataforma por UN servicio terminado (estancia o evento), en la moneda en
// que lo cobro, sin conversiones. Lo crea jobs/commissionCron.js cuando la
// reserva pasa a "completed". Se paga fuera de la plataforma: solo el admin
// registra el pago (varias deudas a la vez si quiere).
//
// Plazo: COMMISSION_DUE_DAYS desde que nace la deuda, con recordatorios los
// dias 3 y 6. Con una deuda vencida (y ya recordada el dia 6) el dueno queda
// suspendido: sus anuncios se ocultan y no recibe reservas nuevas; las
// confirmadas se mantienen. Se reabre al no quedar deudas vencidas.
const adjustmentSchema = new mongoose.Schema({
  from: Number,
  to: Number,
  note: String,
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  at: Date,
}, { _id: false });

const commissionSchema = new mongoose.Schema({
  tenant_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
  },
  owner_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  service_type: {
    type: String,
    enum: ['stay', 'experience'],
    required: true,
  },
  // Booking (stay) o ExperienceBooking (experience).
  booking_id: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
  },
  property_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Property' },
  experience_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Experience' },
  // Titulo del anuncio al crear la deuda, para el panel y el recordatorio.
  listing_title: String,
  service_ended_at: Date,
  // Precio fijado al reservar (base del 10 %) y su moneda.
  base_amount: { type: Number, required: true, min: 0 },
  currency: { type: String, required: true, uppercase: true, trim: true },
  rate: { type: Number, default: 0.10 },
  amount: { type: Number, required: true, min: 0 },
  // El reloj del plazo empieza aqui (no en el fin del servicio): una reserva
  // completada tarde nunca nace vencida.
  starts_at: { type: Date, required: true },
  due_at: { type: Date, required: true },
  status: {
    type: String,
    enum: ['open', 'paid', 'waived'],
    default: 'open',
  },
  reminded_day3_at: Date,
  reminded_day6_at: Date,
  overdue_notified_at: Date,
  paid_at: Date,
  paid_method: String,
  paid_reference: String,
  // Las deudas saldadas con un mismo pago comparten este id.
  payment_batch: String,
  paid_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  waived_reason: String,
  adjustments: [adjustmentSchema],
  notes: String,
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

// Una deuda por reserva y moneda (un evento puede tener tramos en dos monedas).
commissionSchema.index({ booking_id: 1, currency: 1 }, { unique: true });
commissionSchema.index({ tenant_id: 1, owner_id: 1, status: 1 });
commissionSchema.index({ status: 1, due_at: 1 });

module.exports = mongoose.model('Commission', commissionSchema);
