const mongoose = require('mongoose');

// Historial de faltas de clientes y duenos (utils/faults.js). El total vigente
// esta en User.reliability; aqui queda de donde salio cada marca. Quitar una
// marca no borra la falta: la anula, con el admin y su nota.
const faultSchema = new mongoose.Schema({
  tenant_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  kind: {
    type: String,
    enum: ['client_no_show', 'client_late_cancel', 'owner_no_show', 'owner_late_cancel'],
    required: true,
  },
  amount: { type: Number, required: true },
  service: { type: String, enum: ['stay', 'event'], required: true },
  booking_id: { type: mongoose.Schema.Types.ObjectId, required: true },
  listing_title: String,
  at: { type: Date, required: true },
  revoked_at: { type: Date, default: null },
  // Sin revoked_by: la anulo el propio caso, al decidir el admin otra cosa.
  revoked_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  revoke_note: String,
});

faultSchema.index({ booking_id: 1, kind: 1 }, { unique: true });
faultSchema.index({ tenant_id: 1, user_id: 1, at: -1 });

module.exports = mongoose.model('Fault', faultSchema);
