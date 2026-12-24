const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;
const bySide = { client: ObjectId, owner: ObjectId, admin: ObjectId };

// Una conversacion por pareja: cliente y dueno ('service'), o dueno y
// administracion ('admin', sin client_id). Las reglas (quien escribe, hasta
// cuando y cuando se ven los contactos) viven en utils/chat.js.
const chatSchema = new mongoose.Schema({
  tenant_id: { type: ObjectId, ref: 'Tenant', required: true },
  kind: { type: String, enum: ['service', 'admin'], required: true },
  client_id: { type: ObjectId, ref: 'User', default: null },
  owner_id: { type: ObjectId, ref: 'User', required: true },
  // Ultimo anuncio o reserva por el que se escribio.
  about: { service: { type: String, enum: ['stay', 'event'] }, listing_id: ObjectId, title: String },
  // Ultima vez que el cliente abrio una consulta sin reserva (cuenta para el
  // limite diario y reabre un chat cerrado).
  inquiry_at: Date,
  last_message_id: ObjectId,
  last_message_at: Date,
  last_text: String,
  last_side: { type: String, enum: ['client', 'owner', 'admin'] },
  // No leido = el ultimo mensaje recibido por ese lado es posterior al ultimo
  // que abrio. Con ids y $max no se pierde un aviso si coinciden leer y escribir.
  last_in: bySide,
  read: bySide,
}, {
  timestamps: { createdAt: 'created_at', updatedAt: false },
});

chatSchema.index({ tenant_id: 1, kind: 1, owner_id: 1, client_id: 1 }, { unique: true });
chatSchema.index({ client_id: 1, last_message_at: -1 });
chatSchema.index({ owner_id: 1, last_message_at: -1 });
chatSchema.index({ tenant_id: 1, kind: 1, last_message_at: -1 });

module.exports = mongoose.model('Chat', chatSchema);
