const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// Se guarda el texto original; los contactos se tapan al leerlo.
const chatMessageSchema = new mongoose.Schema({
  tenant_id: { type: ObjectId, ref: 'Tenant', required: true },
  chat_id: { type: ObjectId, ref: 'Chat', required: true },
  sender_id: { type: ObjectId, ref: 'User', required: true },
  side: { type: String, enum: ['client', 'owner', 'admin'], required: true },
  text: { type: String, required: true, maxlength: 2000 },
  // Id que pone el navegador: reintentar un envio no duplica el mensaje.
  client_key: { type: String, required: true },
  // Anuncio desde el que se escribio, si el mensaje abrio una consulta.
  about: { service: { type: String, enum: ['stay', 'event'] }, listing_id: ObjectId, title: String },
}, {
  timestamps: { createdAt: 'created_at', updatedAt: false },
});

chatMessageSchema.index({ chat_id: 1, _id: 1 });
chatMessageSchema.index({ chat_id: 1, sender_id: 1, client_key: 1 }, { unique: true });

module.exports = mongoose.model('ChatMessage', chatMessageSchema);
