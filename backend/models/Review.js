const mongoose = require('mongoose');
const { RULES } = require('../utils/reviewRules');

const { ObjectId } = mongoose.Schema.Types;

// Capturas o fotos privadas (utils/privateImages.js): solo las abre el admin.
const evidence = [{ _id: false, public_id: String, format: String }];

// Resena por aspectos de una reserva terminada. Recorrido (utils/reviews.js):
//   submitted -> (los dos escribieron, o cerro el plazo) -> owner_reply si la
//   nota es baja (72 h en privado para quien la recibe) -> moderation (admin) ->
//   visible | rejected | changes_requested -> moderation...
const reviewSchema = new mongoose.Schema({
  tenant_id: { type: ObjectId, ref: 'Tenant', required: true },
  service: { type: String, enum: ['stay', 'event'], default: 'stay' },
  // Booking o ExperienceBooking, segun service.
  booking_id: { type: ObjectId, required: true },
  property_id: { type: ObjectId, ref: 'Property' },
  experience_id: { type: ObjectId, ref: 'Experience' },
  listing_title: String,
  reviewer_id: { type: ObjectId, ref: 'User', required: true },
  reviewer_role: { type: String, enum: ['tourist', 'host', 'organizer'], required: true },
  // Quien la recibe: el dueno o el cliente.
  subject_id: { type: ObjectId, ref: 'User' },
  // Media de los aspectos.
  rating: { type: Number, required: true, min: 1, max: 5 },
  aspects: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  low: { type: Boolean, default: false },
  reasons: [String],
  text: { type: String, default: '' },
  evidence,
  submitted_at: { type: Date, default: Date.now },
  // Fin del plazo para escribir: hasta entonces ninguno ve la del otro.
  blind_until: Date,
  reply_by: Date,
  reply: {
    text: String,
    at: Date,
    evidence,
    status: { type: String, enum: ['pending', 'approved', 'rejected'] },
    rule: { type: String, enum: RULES },
  },
  moderation: {
    since: Date,
    reminded_at: Date,
    rule: { type: String, enum: RULES },
    note: String,
    by: { type: ObjectId, ref: 'User' },
    at: Date,
  },
  revealed_at: Date,
  status: {
    type: String,
    enum: ['submitted', 'owner_reply', 'moderation', 'changes_requested', 'visible', 'rejected', 'hidden'],
    default: 'submitted',
  },
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

reviewSchema.index({ property_id: 1, status: 1 });
reviewSchema.index({ subject_id: 1, status: 1 });
reviewSchema.index({ tenant_id: 1, status: 1, 'moderation.since': 1 });
// Una resena por persona y reserva (evita duplicados por doble envio).
reviewSchema.index({ booking_id: 1, reviewer_id: 1 }, { unique: true });
reviewSchema.index({ status: 1, blind_until: 1 });

module.exports = mongoose.model('Review', reviewSchema);
