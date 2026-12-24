const mongoose = require('mongoose');

// Caso «no vino» (lo marca el dueno) o «no se presento» (lo marca el cliente),
// igual en alojamientos y eventos. Uno por reserva. Logica: utils/noShow.js.
const note = { type: String, trim: true, maxlength: 1000 };

module.exports = {
  // open: espera la respuesta de la otra parte; disputed: decide el admin.
  state: { type: String, enum: ['open', 'disputed', 'resolved'] },
  claimed_by: { type: String, enum: ['client', 'owner'] },
  claimed_at: Date,
  note,
  respond_by: Date,
  reminded_at: Date,
  responded_at: Date,
  response_note: note,
  outcome: { type: String, enum: ['client_absent', 'owner_absent', 'served'] },
  resolved_at: Date,
  // silence: nadie respondio en 72 h; agreed: la otra parte lo reconocio.
  resolved_by: { type: String, enum: ['silence', 'agreed', 'admin'] },
  decided_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  // Solo tras resolverse por silencio: hasta cuando puede reclamar quien callo.
  appeal_until: Date,
  appealed_at: Date,
  appeal_note: note,
};
