const mongoose = require('mongoose');
const { pointSchema } = require('../utils/geo');
const paymentMethodsFields = require('./paymentMethodsFields');
const { isValidCurrency } = require('../utils/currencies');
const { isValidTimeZone } = require('../utils/timezone');

const experienceSchema = new mongoose.Schema({
  tenant_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
  },
  organizer_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  // Si esta instancia fue generada por una plantilla recurrente (ver
  // ExperienceRecurrence.js). null para excursiones de fecha unica.
  recurrence_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ExperienceRecurrence',
    default: null,
  },
  title: {
    type: String,
    required: [true, 'Title is required'],
    trim: true,
  },
  description: {
    type: String,
    required: [true, 'Description is required'],
  },
  category: String, // tour, hiking, culinary, class, etc.
  location: {
    city: { type: String, required: true, trim: true },
    // ISO 3166-1 alfa-2 ("MX", "CU"). Obligatorio al crear (validado en la ruta).
    country: { type: String, uppercase: true, trim: true, match: /^[A-Z]{2}$/ },
    // Punto de encuentro: es publico (la gente tiene que llegar).
    address: { type: String, trim: true },
    geo: pointSchema,
  },
  date: {
    type: Date,
    required: true,
  },
  // Zona IANA del lugar ("America/Havana"): la hora de la excursion es hora local
  // de alli. Sin valor (excursiones antiguas) se usa EXPERIENCE_TIMEZONE.
  timezone: {
    type: String,
    validate: { validator: (v) => !v || isValidTimeZone(v), message: 'Invalid timezone' },
  },
  duration_hours: Number,
  max_participants: {
    type: Number,
    required: true,
    min: 1,
  },
  current_participants: {
    type: Number,
    default: 0,
  },
  // Multi-moneda / multi-audiencia. El organizador define tantas
  // combinaciones como necesite (ej: local/MXN, tourist/USD, tourist/USDT).
  // Monedas admitidas: utils/currencies.js.
  pricing: [{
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
      required: true,
      min: 0,
    },
  }],
  // Obligatorio para publicar, salvo si es gratis (approveExperience).
  payment_methods: paymentMethodsFields,
  // Solo true si el organizador certifica tener permiso legal vigente para
  // mezclar clientes locales y turistas en la misma excursion. El admin lo
  // revisa en la aprobacion normal de esta excursion (approveExperience).
  allows_mixed_audience: {
    type: Boolean,
    default: false,
  },
  images: [{
    url: String,
    public_id: String,
    order: Number,
    is_primary: { type: Boolean, default: false },
  }],
  includes: [String],
  requirements: [String],
  cancellation_policy: String,
  status: {
    type: String,
    enum: ['pending_approval', 'active', 'full', 'cancelled', 'completed', 'rejected'],
    default: 'pending_approval',
  },
  rejection_reason: String,
  admin_notes: String,
  // Oculta de la busqueda sin cambiar `status` (hoy solo por un 10 % vencido
  // del organizador, suspension_reason 'unpaid_commission').
  suspended: { type: Boolean, default: false },
  suspension_reason: String,
  suspended_at: Date,
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

experienceSchema.index({ tenant_id: 1, status: 1, date: 1, 'location.city': 1 });
experienceSchema.index({ 'location.geo': '2dsphere' });
// Una serie no genera dos ocurrencias el mismo dia y hora. Solo para ocurrencias
// de series: con `sparse` entraban tambien las de fecha unica (recurrence_id
// null) y dos organizadores no podian publicar excursiones a la misma hora.
// En una base existente, borrar el indice viejo con
// `npm run experiences:sync-indexes`.
experienceSchema.index(
  { recurrence_id: 1, date: 1 },
  {
    unique: true,
    partialFilterExpression: { recurrence_id: { $type: 'objectId' } },
    name: 'recurrence_occurrence_unique',
  },
);

module.exports = mongoose.model('Experience', experienceSchema);
