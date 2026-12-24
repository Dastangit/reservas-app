const mongoose = require('mongoose');

const feedbackSchema = new mongoose.Schema({
  tenant_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
  },
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  booking_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Booking',
  },
  message: {
    type: String,
    required: [true, 'Feedback message is required'],
  },
  category: {
    type: String,
    // complaint: reclamo sobre una reserva (booking_id obligatorio).
    enum: ['ux', 'payment', 'communication', 'features', 'other', 'complaint', 'report'],
    default: 'other',
  },
  // report: aviso privado al admin desde un chat o una reserva, de cualquiera de
  // las dos partes. La reserva de un evento va en experience_booking_id.
  report_reason: { type: String, enum: ['off_platform', 'advance_payment', 'offensive', 'scam', 'other'] },
  chat_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Chat' },
  experience_booking_id: { type: mongoose.Schema.Types.ObjectId, ref: 'ExperienceBooking' },
  admin_response: String,
  admin_response_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  admin_response_at: Date,
  status: {
    type: String,
    enum: ['new', 'read', 'responded', 'archived'],
    default: 'new',
  },
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

module.exports = mongoose.model('Feedback', feedbackSchema);
