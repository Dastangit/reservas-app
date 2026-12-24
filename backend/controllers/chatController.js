const mongoose = require('mongoose');
const Chat = require('../models/Chat');
const ChatMessage = require('../models/ChatMessage');
const User = require('../models/User');
const { logAdminAction } = require('../utils/auditLog');
const {
  addMessage, bookingFacts, chatState, countUnread, isUnread, openChat, ownChats, pairFilter, resolveTarget, sideOf, visibleText,
} = require('../utils/chat');

const CHATS_PER_PAGE = 30;
const MESSAGES_PER_PAGE = 50;
// Cada consulta repite los ultimos segundos: si dos mensajes se guardan a la
// vez y en otro orden, el que llego tarde no se pierde (el navegador quita los
// repetidos por id).
const OVERLAP_S = 10;

// Los errores previstos (httpError) se responden con su code.
const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) return next(error);
    return res.status(error.status).json({ success: false, error: error.message, code: error.code });
  }
};

// El chat, solo si el usuario participa o es el admin (que lee todos).
async function findChat(req, res) {
  const { id } = req.params;
  const filter = req.user.role === 'admin' ? { tenant_id: req.tenantId } : ownChats(req.user, req.tenantId);
  const chat = mongoose.isValidObjectId(id) ? await Chat.findOne({ ...filter, _id: id }) : null;
  if (!chat) res.status(404).json({ success: false, error: 'Conversation not found' });
  return chat;
}

const participates = (chat, user) => user.role !== 'admin' || chat.kind === 'admin';

const chatView = (chat, user, state, people) => {
  const side = sideOf(user);
  const nameOf = (id) => people.get(String(id))?.name || null;
  // Sin la otra parte (cuenta borrada o suspendida) solo se puede leer.
  const active = (id) => people.get(String(id))?.status === 'active';
  const reachable = active(chat.owner_id) && (chat.kind === 'admin' || active(chat.client_id));
  return {
    _id: chat._id,
    kind: chat.kind,
    // null: la cuenta ya no existe (el frontend pone el texto).
    client: chat.client_id ? { name: nameOf(chat.client_id) } : null,
    owner: { name: nameOf(chat.owner_id) },
    my_side: participates(chat, user) ? side : null,
    about: chat.about?.title ? chat.about : null,
    ...state,
    open: state.open && reachable,
    unread: participates(chat, user) && isUnread(chat, side),
    last_message_at: chat.last_message_at,
    last_side: chat.last_side,
    last_text: visibleText(chat.last_text || '', side, state).text,
  };
};

async function chatViews(chats, user, tenantId) {
  const ids = chats.flatMap((c) => [c.client_id, c.owner_id]).filter(Boolean);
  const [facts, users] = await Promise.all([
    bookingFacts(tenantId, chats),
    User.find({ _id: { $in: ids }, tenant_id: tenantId }).select('name status').lean(),
  ]);
  const people = new Map(users.map((u) => [String(u._id), u]));
  return chats.map((chat) => chatView(chat, user, chatState(chat, facts), people));
}

const messageView = (message, side, state) => ({
  _id: message._id,
  side: message.side,
  about: message.about?.title ? message.about : null,
  created_at: message.created_at,
  client_key: message.client_key,
  ...visibleText(message.text, side, state),
});

// GET /chats?scope=service&before=<fecha> -- scope solo para el admin: los
// chats entre clientes y duenos, de solo lectura.
exports.listChats = handle(async (req, res) => {
  const filter = req.user.role === 'admin' && req.query.scope === 'service'
    ? { tenant_id: req.tenantId, kind: 'service' }
    : ownChats(req.user, req.tenantId);
  const before = new Date(String(req.query.before || ''));
  // Sin mensajes: el primero no llego a guardarse.
  filter.last_message_at = Number.isNaN(before.getTime()) ? { $ne: null } : { $ne: null, $lt: before };
  const chats = await Chat.find(filter).sort({ last_message_at: -1 }).limit(CHATS_PER_PAGE + 1).lean();
  const hasMore = chats.length > CHATS_PER_PAGE;
  res.json({
    success: true,
    data: { chats: await chatViews(chats.slice(0, CHATS_PER_PAGE), req.user, req.tenantId), has_more: hasMore },
  });
});

exports.getUnread = handle(async (req, res) => {
  res.json({ success: true, data: { unread: await countUnread(req.user, req.tenantId) } });
});

// A quien se va a escribir, antes del primer mensaje.
exports.getTarget = handle(async (req, res) => {
  const target = await resolveTarget(req.user, req.tenantId, req.query);
  const chat = await Chat.findOne({ ...pairFilter(req.tenantId, target), last_message_at: { $ne: null } }).select('_id');
  res.json({
    success: true,
    data: { kind: target.kind, name: target.name, about: target.about || null, chat_id: chat?._id || null },
  });
});

exports.startChat = handle(async (req, res) => {
  const target = await resolveTarget(req.user, req.tenantId, req.body);
  const chat = await openChat(req.tenantId, target);
  await addMessage(chat, req.user, { text: req.body.text, clientKey: req.body.client_key, about: target.about });
  res.status(201).json({ success: true, data: { chat_id: chat._id } });
});

exports.getChat = handle(async (req, res) => {
  const chat = await findChat(req, res);
  if (!chat) return;
  const { after, before } = req.query;
  const filter = { chat_id: chat._id };
  const polling = mongoose.isValidObjectId(after) && Boolean(after);
  if (polling) {
    const seconds = new mongoose.Types.ObjectId(String(after)).getTimestamp().getTime() / 1000;
    filter._id = { $gte: mongoose.Types.ObjectId.createFromTime(Math.max(0, seconds - OVERLAP_S)) };
  } else if (before && mongoose.isValidObjectId(before)) {
    filter._id = { $lt: new mongoose.Types.ObjectId(String(before)) };
  }

  // Al consultar novedades se va hacia delante (si son muchas, la siguiente
  // consulta trae el resto); al abrir o ver anteriores, hacia atras.
  const found = await ChatMessage.find(filter).sort({ _id: polling ? 1 : -1 })
    .limit(polling ? 200 : MESSAGES_PER_PAGE + 1).lean();
  const hasMore = !polling && found.length > MESSAGES_PER_PAGE;
  const messages = polling ? found : found.slice(0, MESSAGES_PER_PAGE).reverse();
  const [view] = await chatViews([chat], req.user, req.tenantId);

  if (!polling && !before && !view.my_side) {
    // Leer una conversacion ajena queda en el registro de actividad.
    logAdminAction({
      tenant_id: req.tenantId, admin_id: req.user._id, action: 'read_chat', target_type: 'Chat', target_id: chat._id,
    });
  }
  res.json({
    success: true,
    data: { chat: view, messages: messages.map((m) => messageView(m, sideOf(req.user), view)), has_more: hasMore },
  });
});

exports.sendMessage = handle(async (req, res) => {
  const chat = await findChat(req, res);
  if (!chat) return;
  if (!participates(chat, req.user)) {
    return res.status(403).json({ success: false, error: 'You can only read this conversation' });
  }
  const { text, client_key: clientKey } = req.body;
  const [state] = await chatViews([chat], req.user, req.tenantId);
  if (!state.open) {
    return res.status(409).json({ success: false, error: 'This conversation is closed', code: 'chat_closed' });
  }
  const message = await addMessage(chat, req.user, { text, clientKey });
  res.status(201).json({ success: true, data: { message: messageView(message, sideOf(req.user), state) } });
});

exports.markRead = handle(async (req, res) => {
  const chat = await findChat(req, res);
  if (!chat) return;
  if (participates(chat, req.user)) {
    // Solo hasta un mensaje que exista en este chat: un id inventado del futuro
    // dejaria de avisar de los mensajes siguientes.
    const seen = await ChatMessage.exists({ _id: req.body.up_to, chat_id: chat._id });
    if (seen) await Chat.updateOne({ _id: chat._id }, { $max: { [`read.${sideOf(req.user)}`]: seen._id } });
  }
  res.json({ success: true, data: { unread: await countUnread(req.user, req.tenantId) } });
});
