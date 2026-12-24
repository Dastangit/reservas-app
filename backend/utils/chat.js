const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const Chat = require('../models/Chat');
const ChatMessage = require('../models/ChatMessage');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const Property = require('../models/Property');
const User = require('../models/User');
const { maskContacts } = require('./contactMask');
const { notifyAdmins, notifyUser } = require('./pushNotifications');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Mensajes seguidos de un dueno: un solo aviso al admin (tambien va a Telegram).
const ADMIN_ALERT_GAP_MS = 10 * 60 * 1000;
const OPEN_AFTER_SERVICE_MS = 14 * DAY_MS;
const OPEN_WITHOUT_BOOKING_MS = 30 * DAY_MS;
// Consultas sin reserva que un cliente puede abrir en 24 h.
const MAX_INQUIRIES_PER_DAY = 10;

const CONFIRMED = ['approved', 'completed'];
// Reservas que permiten escribir a la otra parte desde «Mis reservas».
const BOOKING_CHAT_STATUSES = ['pending_approval', ...CONFIRMED, 'no_show'];

const SIDES = { tourist: 'client', host: 'owner', organizer: 'owner', admin: 'admin' };
const sideOf = (user) => SIDES[user.role];

const SERVICES = {
  stay: { Model: Booking, Listing: Property, ownerField: 'host_id', listingField: 'property_id', titleField: 'name' },
  event: { Model: ExperienceBooking, Listing: Experience, ownerField: 'organizer_id', listingField: 'experience_id', titleField: 'title' },
};

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });
const pairKey = (clientId, ownerId) => `${clientId}:${ownerId}`;

// Lo que dicen las reservas de cada pareja, en dos consultas para toda la lista:
// { pending, confirmed, serviceEnd } por `cliente:dueno`.
async function bookingFacts(tenantId, chats) {
  const facts = new Map();
  const pairs = chats.filter((c) => c.kind === 'service');
  if (!pairs.length) return facts;
  const clients = [...new Set(pairs.map((c) => String(c.client_id)))];
  const owners = [...new Set(pairs.map((c) => String(c.owner_id)))];
  const base = { tenant_id: tenantId, tourist_id: { $in: clients }, status: { $in: BOOKING_CHAT_STATUSES } };

  const add = (b, ownerId, end) => {
    const key = pairKey(b.tourist_id, ownerId);
    const f = facts.get(key) || { pending: false, confirmed: false, serviceEnd: null };
    if (b.status === 'pending_approval') f.pending = true;
    else if (end && (!f.serviceEnd || end > f.serviceEnd)) f.serviceEnd = end;
    if (CONFIRMED.includes(b.status)) f.confirmed = true;
    facts.set(key, f);
  };

  const [stays, events] = await Promise.all([
    Booking.find({ ...base, host_id: { $in: owners } }).select('tourist_id host_id status check_out').lean(),
    ExperienceBooking.find({ ...base, organizer_id: { $in: owners } })
      .select('tourist_id organizer_id status experience_id').populate('experience_id', 'date duration_hours').lean(),
  ]);
  stays.forEach((b) => add(b, b.host_id, b.check_out));
  events.forEach((b) => {
    const exp = b.experience_id;
    add(b, b.organizer_id, exp?.date && new Date(exp.date.getTime() + (Number(exp.duration_hours) || 0) * HOUR_MS));
  });
  return facts;
}

// Hasta cuando se puede escribir. Con reserva: 14 dias desde que termina el
// servicio. Sin ella (o si se rechazo o cancelo): 30 dias sin mensajes. Una
// consulta nueva desde un anuncio reabre el chat.
function chatState(chat, facts, now = new Date()) {
  if (chat.kind === 'admin') return { open: true, closes_at: null, contacts_visible: true };
  const f = facts.get(pairKey(chat.client_id, chat.owner_id)) || {};
  const state = { open: true, closes_at: null, contacts_visible: Boolean(f.confirmed) };
  if (f.pending) return state;

  const serviceClose = f.serviceEnd && new Date(f.serviceEnd.getTime() + OPEN_AFTER_SERVICE_MS);
  if (serviceClose && (now <= serviceClose || !(chat.inquiry_at > serviceClose))) {
    state.closes_at = serviceClose;
  } else {
    const last = Math.max(chat.last_message_at?.getTime() || 0, chat.inquiry_at?.getTime() || 0);
    state.closes_at = new Date(last + OPEN_WITHOUT_BOOKING_MS);
  }
  state.open = now <= state.closes_at;
  return state;
}

const stateOf = async (chat) => chatState(chat, await bookingFacts(chat.tenant_id, [chat]));

// El admin ve el original: lo necesita para decidir ante una queja.
function visibleText(text, viewerSide, state) {
  if (viewerSide === 'admin' || state.contacts_visible) return { text, masked: false };
  return maskContacts(text);
}

// A quien se escribe y por que, segun lo que manda el navegador: un anuncio o
// una reserva (cliente o dueno), un dueno (admin) o nada (dueno a administracion).
async function resolveTarget(user, tenantId, { service, listing_id: listingId, booking_id: bookingId, owner_id: ownerId } = {}) {
  const side = sideOf(user);
  const validId = (id) => mongoose.isValidObjectId(id) && String(id);

  if (side === 'admin') {
    const owner = validId(ownerId) && await User.findOne({
      _id: String(ownerId), tenant_id: tenantId, role: { $in: ['host', 'organizer'] },
    }).select('name');
    if (!owner) throw httpError(404, 'Owner not found');
    return { kind: 'admin', client_id: null, owner_id: owner._id, name: owner.name };
  }

  const s = Object.hasOwn(SERVICES, String(service)) ? SERVICES[service] : null;
  if (!s) {
    if (side !== 'owner') throw httpError(400, 'Choose a listing or a booking');
    return { kind: 'admin', client_id: null, owner_id: user._id, name: null };
  }

  let owner;
  let clientId = user._id;
  let listing;
  if (bookingId) {
    const booking = validId(bookingId) && await s.Model.findOne({
      _id: String(bookingId), tenant_id: tenantId, [side === 'client' ? 'tourist_id' : s.ownerField]: user._id,
    }).populate(s.listingField, s.titleField);
    if (!booking) throw httpError(404, 'Booking not found');
    if (!BOOKING_CHAT_STATUSES.includes(booking.status)) throw httpError(409, 'This booking is closed', 'chat_closed');
    owner = booking[s.ownerField];
    clientId = booking.tourist_id;
    listing = booking[s.listingField];
  } else {
    if (side !== 'client') throw httpError(403, 'Only guests can start a conversation from a listing');
    listing = validId(listingId) && await s.Listing.findOne({
      _id: String(listingId), tenant_id: tenantId, status: { $in: ['active', 'full'] }, suspended: { $ne: true },
    }).select(`${s.titleField} ${s.ownerField}`);
    if (!listing) throw httpError(404, 'Listing not found');
    owner = listing[s.ownerField];
  }

  const other = await User.findOne({
    _id: side === 'client' ? owner : clientId, tenant_id: tenantId, status: 'active',
  }).select('name');
  if (!other) throw httpError(404, 'This person no longer has an active account');
  return {
    kind: 'service',
    client_id: clientId,
    owner_id: owner,
    name: other.name,
    inquiry: !bookingId,
    about: listing ? { service, listing_id: listing._id, title: listing[s.titleField] } : undefined,
  };
}

const pairFilter = (tenantId, target) => ({
  tenant_id: tenantId, kind: target.kind, owner_id: target.owner_id, client_id: target.client_id,
});

// Abre (o recupera) el chat de una pareja y comprueba que se pueda escribir.
async function openChat(tenantId, target) {
  const filter = pairFilter(tenantId, target);
  const existing = await Chat.findOne(filter);
  if (target.kind === 'admin' && existing) return existing;

  const probe = existing || { ...filter, last_message_at: null, inquiry_at: null };
  const set = target.about ? { about: target.about } : {};
  if (target.kind === 'service') {
    const { open } = await stateOf(probe);
    if (!open && !target.inquiry) throw httpError(409, 'This conversation is closed', 'chat_closed');
    if (!open) {
      const today = await Chat.countDocuments({
        tenant_id: tenantId, client_id: target.client_id, inquiry_at: { $gte: new Date(Date.now() - DAY_MS) },
      });
      if (today >= MAX_INQUIRIES_PER_DAY) {
        throw httpError(429, 'You have started too many conversations today', 'chat_daily_limit');
      }
      set.inquiry_at = new Date();
    }
  }

  const upsert = () => Chat.findOneAndUpdate(filter, { $set: set }, { upsert: true, returnDocument: 'after' });
  try {
    return await upsert();
  } catch (error) {
    // Dos envios a la vez crearon el mismo chat: ya existe.
    if (error.code !== 11000) throw error;
    return upsert();
  }
}

const NEW_MESSAGE = {
  es: ['Mensaje nuevo de {name}', 'Abre el chat para leerlo y responder.', 'la administración de Elysio'],
  en: ['New message from {name}', 'Open the chat to read it and reply.', 'the Elysio team'],
  fr: ['Nouveau message de {name}', 'Ouvrez la discussion pour le lire et répondre.', 'l\'équipe Elysio'],
};

// El aviso nunca lleva el texto: se ve en la pantalla bloqueada y podria
// contener un contacto que en el chat sale tapado.
function notifyNewMessage(chat, sender, side, toSide) {
  const url = `/messages/${chat._id}`;
  if (toSide === 'admin') {
    if (isUnread(chat, 'admin') && Date.now() - chat.last_message_at < ADMIN_ALERT_GAP_MS) return;
    notifyAdmins(chat.tenant_id, {
      title: 'Mensaje nuevo de un dueño',
      body: `${sender.name} escribió a la administración.`,
      telegramBody: 'Un dueño escribió a la administración.',
      url,
      tag: url,
    });
    return;
  }
  const messages = Object.fromEntries(Object.entries(NEW_MESSAGE).map(([lang, [title, body, team]]) => [
    lang, { title: title.replace('{name}', () => (side === 'admin' ? team : sender.name)), body },
  ]));
  notifyUser(toSide === 'client' ? chat.client_id : chat.owner_id, { messages, url, tag: url });
}

const receiverOf = (chat, side) => {
  if (chat.kind === 'admin') return side === 'admin' ? 'owner' : 'admin';
  return side === 'client' ? 'owner' : 'client';
};

// Guarda el mensaje y despues actualiza el chat. Repetir el envio con la misma
// client_key devuelve el que ya estaba y completa lo que hubiera quedado a medias.
async function addMessage(chat, sender, { text, clientKey, about }) {
  const side = sideOf(sender);
  const toSide = receiverOf(chat, side);
  let message;
  let created = true;
  try {
    message = await ChatMessage.create({
      tenant_id: chat.tenant_id, chat_id: chat._id, sender_id: sender._id, side, text, client_key: clientKey, about,
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    created = false;
    message = await ChatMessage.findOne({ chat_id: chat._id, sender_id: sender._id, client_key: clientKey });
  }

  await Chat.updateOne({ _id: chat._id }, { $max: { [`last_in.${toSide}`]: message._id } });
  await Chat.updateOne(
    { _id: chat._id, $or: [{ last_message_id: null }, { last_message_id: { $lt: message._id } }] },
    {
      $set: {
        last_message_id: message._id, last_message_at: message.created_at, last_text: text.slice(0, 200), last_side: side,
      },
    },
  );
  if (created) notifyNewMessage(chat, sender, side, toSide);
  return message;
}

// Chats propios de un usuario (el admin, los suyos con los duenos).
function ownChats(user, tenantId) {
  const side = sideOf(user);
  if (side === 'admin') return { tenant_id: tenantId, kind: 'admin' };
  return { tenant_id: tenantId, [`${side}_id`]: user._id };
}

const unreadFilter = (side) => ({
  [`last_in.${side}`]: { $ne: null },
  $expr: { $gt: [`$last_in.${side}`, { $ifNull: [`$read.${side}`, null] }] },
});

const isUnread = (chat, side) => {
  const last = chat.last_in?.[side];
  const read = chat.read?.[side];
  return Boolean(last && (!read || String(last) > String(read)));
};

const countUnread = (user, tenantId) => Chat.countDocuments({
  ...ownChats(user, tenantId), ...unreadFilter(sideOf(user)),
});

module.exports = {
  MAX_INQUIRIES_PER_DAY,
  addMessage,
  bookingFacts,
  chatState,
  countUnread,
  httpError,
  isUnread,
  openChat,
  ownChats,
  pairFilter,
  resolveTarget,
  sideOf,
  visibleText,
};
