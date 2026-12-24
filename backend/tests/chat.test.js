// Chat cliente-dueno y dueno-administracion, y reportes (paso 4).
// App real contra MongoDB en memoria.
process.env.SENTRY_DSN = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/never-used';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';

jest.mock('../utils/pushNotifications', () => ({
  notifyAdmins: jest.fn(), notifyUser: jest.fn(), getNotificationStatus: jest.fn(),
}));
jest.mock('../middleware/rateLimiter', () => {
  const pass = (req, res, next) => next();
  return {
    ...jest.requireActual('../middleware/rateLimiter'),
    apiLimiter: pass, chatIpLimiter: pass, chatLimiter: pass, chatSendLimiter: pass,
  };
});

const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const app = require('../app');
const AdminActionLog = require('../models/AdminActionLog');
const Booking = require('../models/Booking');
const Chat = require('../models/Chat');
const ChatMessage = require('../models/ChatMessage');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const Property = require('../models/Property');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const { MAX_INQUIRIES_PER_DAY, chatState } = require('../utils/chat');
const { maskContacts, HIDDEN } = require('../utils/contactMask');
const { notifyAdmins, notifyUser } = require('../utils/pushNotifications');
const { demoServices } = require('../scripts/demoServices');

jest.setTimeout(60000);

const DAY = 24 * 60 * 60 * 1000;
const fromNow = (ms) => new Date(Date.now() + ms);
let mongod;
let tenant;
let admin;
let seq = 0;

const auth = (u) => ({ Authorization: `Bearer ${jwt.sign({ id: u._id }, process.env.JWT_SECRET, { expiresIn: '1h' })}` });
const post = (user, url, body = {}) => request(app).post(`/api${url}`).set(auth(user)).send(body);
const get = (user, url) => request(app).get(`/api${url}`).set(auth(user));
const key = () => { seq += 1; return `key-${String(seq).padStart(8, '0')}`; };

const makeUser = (role, extra = {}) => {
  seq += 1;
  return User.create({
    tenant_id: tenant._id, email: `c-${role}${seq}@test.dev`, password_hash: 'password123', name: `${role} ${seq}`, role,
    phone: `+53555${String(10000 + seq)}`, phone_whatsapp: true, host_status: 'approved', organizer_status: 'approved', ...extra,
  });
};
const makeProperty = (host, extra = {}) => Property.create({
  tenant_id: tenant._id, host_id: host._id, name: 'Casa Azul', type: 'casa_particular', description: 'd', location: { city: 'Habana' },
  max_guests: 4, price_per_night: 40, currency: 'EUR', status: 'active', services: demoServices(), ...extra,
});
const makeStay = (property, tourist, extra = {}) => Booking.create({
  tenant_id: tenant._id, property_id: property._id, host_id: property.host_id, tourist_id: tourist._id,
  check_in: fromNow(5 * DAY), check_out: fromNow(8 * DAY), num_nights: 3, num_guests: 2, booking_type: 'pre_booking',
  payment_option: 'full_payment', total_amount: 120, currency: 'EUR', tourist_data: { name: 'T', phone: '+5355512345' },
  status: 'approved', ...extra,
});
const inquire = (tourist, property, text = 'Hola') => post(tourist, '/chats', {
  service: 'stay', listing_id: property._id, text, client_key: key(),
});
const say = (user, chatId, text, clientKey = key()) => post(user, `/chats/${chatId}/messages`, { text, client_key: clientKey });
const unread = async (user) => (await get(user, '/chats/unread')).body.data.unread;
const textsFor = async (user, chatId) => (await get(user, `/chats/${chatId}`)).body.data.messages.map((m) => m.text);
const newInquiry = async (text) => {
  const host = await makeUser('host');
  const tourist = await makeUser('tourist');
  const property = await makeProperty(host);
  const res = await inquire(tourist, property, text);
  expect(res.status).toBe(201);
  return { host, tourist, property, chatId: res.body.data.chat_id };
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Chat.init(), ChatMessage.init()]);
  tenant = await Tenant.create({ name: 'Test', domain: 'elysioexperiences.com', admin_email: 'admin@test.dev' });
  admin = await makeUser('admin');
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});
beforeEach(() => jest.clearAllMocks());

describe('maskContacts', () => {
  test.each([
    'llámame al +53 5 551 2345', 'mi número: 612 345 678', '612.345.678', '(555) 123-4567', 'pepe@gmail.com',
    'pepe arroba gmail punto com', 'pepe [at] gmail.com', 'https://example.org/x', 'www.casa.com', 'micasa.com',
    'wa.me/5355512345', 't.me/pepe', 'instagram @casa.azul', '６１２３４５６７８', 'cuenta 1234-5678-9012-3456',
  ])('tapa «%s»', (text) => {
    const { text: out, masked } = maskContacts(text);
    expect(masked).toBe(true);
    expect(out).toContain(HIDDEN);
    expect(out).not.toMatch(/\d{4}|gmail|casa\.|pepe@/);
  });

  test.each([
    'Llego el 2026-07-10', 'del 10/07/2026 al 12/07/2026', '10-07-2026 - 12-07-2026', 'Son 40 € por noche, 3 noches',
    'cuesta 1.500.000 COP', '$ 1,500,000', '¿A las 15:30 o a las 16:00?', 'Somos 2 adultos y 3 niños.Gracias',
  ])('deja «%s»', (text) => {
    expect(maskContacts(text)).toEqual({ text, masked: false });
  });
});

describe('cliente y dueno', () => {
  test('el mensaje llega a la otra parte, en los dos sentidos, con aviso y no leido', async () => {
    const { host, tourist, chatId } = await newInquiry('¿Hay cuna?');
    expect(await unread(host)).toBe(1);
    expect(await unread(tourist)).toBe(0);
    expect(notifyUser).toHaveBeenCalledWith(host._id, expect.objectContaining({ url: `/messages/${chatId}` }));
    // El aviso no lleva el texto (se ve en la pantalla bloqueada).
    expect(JSON.stringify(notifyUser.mock.calls)).not.toContain('cuna');

    const opened = await get(host, `/chats/${chatId}`);
    expect(opened.body.data.messages[0]).toMatchObject({ text: '¿Hay cuna?', side: 'client', about: { title: 'Casa Azul' } });
    // Solo abrirlo por la API no lo marca: lo marca el navegador al mostrarlo.
    expect(await unread(host)).toBe(1);
    await post(host, `/chats/${chatId}/read`, { up_to: opened.body.data.messages[0]._id });
    expect(await unread(host)).toBe(0);

    expect((await say(host, chatId, 'Sí, gratis')).status).toBe(201);
    expect(await unread(tourist)).toBe(1);
    const news = await get(tourist, `/chats/${chatId}?after=${opened.body.data.messages[0]._id}`);
    expect(news.body.data.messages.map((m) => m.text)).toContain('Sí, gratis');
    const list = await get(tourist, '/chats');
    expect(list.body.data.chats[0]).toMatchObject({ unread: true, last_text: 'Sí, gratis', owner: { name: host.name } });
  });

  test('un evento, con su organizador', async () => {
    const organizer = await makeUser('organizer');
    const tourist = await makeUser('tourist');
    const exp = await Experience.create({
      tenant_id: tenant._id, organizer_id: organizer._id, title: 'Concierto', description: 'd',
      location: { city: 'Habana', country: 'CU' }, timezone: 'America/Havana', date: fromNow(3 * DAY), duration_hours: 2,
      max_participants: 10, status: 'active', pricing: [{ audience: 'tourist', currency: 'USD', amount: 10 }],
    });
    const booking = await ExperienceBooking.create({
      tenant_id: tenant._id, experience_id: exp._id, organizer_id: organizer._id, tourist_id: tourist._id, num_spots: 1,
      payment_info: [{ audience: 'tourist', currency: 'USD', amount: 10, num_spots: 1 }],
      tourist_data: { name: 'T', phone: '+5355512345' }, status: 'approved',
    });
    // El organizador escribe primero, desde la reserva; confirmada, se ve el telefono.
    const res = await post(organizer, '/chats', {
      service: 'event', booking_id: booking._id, text: 'Mi número: +53 55512345', client_key: key(),
    });
    expect(res.status).toBe(201);
    expect(await textsFor(tourist, res.body.data.chat_id)).toEqual(['Mi número: +53 55512345']);
    expect((await say(tourist, res.body.data.chat_id, 'Gracias')).status).toBe(201);
    expect(await unread(organizer)).toBe(1);
  });

  test('los contactos se tapan hasta confirmar la reserva; el admin ve el original', async () => {
    const { host, tourist, property, chatId } = await newInquiry('Escríbeme a pepe@gmail.com');
    expect(await textsFor(host, chatId)).toEqual([`Escríbeme a ${HIDDEN}`]);
    expect((await get(host, '/chats')).body.data.chats[0].last_text).not.toContain('pepe');
    expect(await textsFor(admin, chatId)).toEqual(['Escríbeme a pepe@gmail.com']);

    const booking = await makeStay(property, tourist, { status: 'pending_approval' });
    expect(await textsFor(host, chatId)).toEqual([`Escríbeme a ${HIDDEN}`]);
    await Booking.updateOne({ _id: booking._id }, { status: 'approved' });
    expect(await textsFor(host, chatId)).toEqual(['Escríbeme a pepe@gmail.com']);
  });

  test('reintentar el mismo envio no duplica el mensaje ni el aviso', async () => {
    const { host, tourist, chatId } = await newInquiry();
    jest.clearAllMocks();
    const same = key();
    const [a, b] = await Promise.all([say(tourist, chatId, 'Una vez', same), say(tourist, chatId, 'Una vez', same)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await textsFor(host, chatId)).filter((t) => t === 'Una vez')).toHaveLength(1);
    expect(notifyUser).toHaveBeenCalledTimes(1);
  });

  test('dos primeros mensajes a la vez abren un solo chat', async () => {
    const host = await makeUser('host');
    const tourist = await makeUser('tourist');
    const property = await makeProperty(host);
    const [a, b] = await Promise.all([inquire(tourist, property, 'uno'), inquire(tourist, property, 'dos')]);
    expect(a.body.data.chat_id).toBe(b.body.data.chat_id);
    expect(await textsFor(host, a.body.data.chat_id)).toHaveLength(2);
  });

  test('nadie de fuera lo lee ni escribe', async () => {
    const { chatId } = await newInquiry();
    for (const role of ['tourist', 'host', 'organizer']) {
      const stranger = await makeUser(role);
      expect((await get(stranger, `/chats/${chatId}`)).status).toBe(404);
      expect((await say(stranger, chatId, 'x')).status).toBe(404);
      expect((await get(stranger, '/chats')).body.data.chats).toHaveLength(0);
    }
    expect((await request(app).get(`/api/chats/${chatId}`)).status).toBe(401);
    const otherTenant = await Tenant.create({ name: 'Otro', domain: `otro${seq}.test`, admin_email: 'o@test.dev' });
    const otherAdmin = await makeUser('admin', { tenant_id: otherTenant._id });
    expect((await get(otherAdmin, `/chats/${chatId}`)).status).toBe(404);
  });

  test('un dueno no abre chats sin una reserva suya, ni se escribe a un anuncio oculto', async () => {
    const { host, tourist, property } = await newInquiry();
    expect((await inquire(await makeUser('host'), property)).status).toBe(403);
    const booking = await makeStay(property, tourist);
    const stranger = await makeUser('host');
    expect((await post(stranger, '/chats', { service: 'stay', booking_id: booking._id, text: 'x', client_key: key() })).status).toBe(404);
    const hidden = await makeProperty(host, { suspended: true });
    expect((await inquire(tourist, hidden)).status).toBe(404);
  });

  test('con la cuenta del dueno suspendida solo se lee', async () => {
    const { host, tourist, chatId } = await newInquiry();
    await User.updateOne({ _id: host._id }, { status: 'suspended' });
    expect((await get(tourist, `/chats/${chatId}`)).body.data.chat.open).toBe(false);
    expect((await say(tourist, chatId, 'x')).body.code).toBe('chat_closed');
  });

  test('limite de consultas nuevas al dia; seguir en un chat abierto no cuenta', async () => {
    const tourist = await makeUser('tourist');
    const properties = [];
    for (let i = 0; i <= MAX_INQUIRIES_PER_DAY; i += 1) properties.push(await makeProperty(await makeUser('host')));
    for (const p of properties.slice(0, MAX_INQUIRIES_PER_DAY)) expect((await inquire(tourist, p)).status).toBe(201);
    const last = properties[MAX_INQUIRIES_PER_DAY];
    expect((await inquire(tourist, last)).body.code).toBe('chat_daily_limit');
    expect((await inquire(tourist, properties[0], 'Otra duda')).status).toBe(201);
    // Con una reserva si puede escribir.
    const booking = await makeStay(last, tourist);
    expect((await post(tourist, '/chats', { service: 'stay', booking_id: booking._id, text: 'x', client_key: key() })).status).toBe(201);
  });
});

describe('hasta cuando se puede escribir', () => {
  const chat = (extra) => ({ kind: 'service', client_id: 'c', owner_id: 'o', ...extra });
  const facts = (f) => new Map([['c:o', { pending: false, confirmed: false, serviceEnd: null, ...f }]]);
  const now = new Date('2026-07-30T00:00:00Z');
  const daysAgo = (n) => new Date(now.getTime() - n * DAY);

  test.each([
    ['sin reserva, 29 dias sin mensajes', { last_message_at: daysAgo(29) }, {}, true],
    ['sin reserva, 31 dias sin mensajes', { last_message_at: daysAgo(31) }, {}, false],
    ['13 dias tras el servicio', { last_message_at: daysAgo(40) }, { serviceEnd: daysAgo(13) }, true],
    ['15 dias tras el servicio, aunque haya mensajes recientes', { last_message_at: daysAgo(2) }, { serviceEnd: daysAgo(15) }, false],
    ['consulta nueva despues del cierre', { inquiry_at: daysAgo(1), last_message_at: daysAgo(1) }, { serviceEnd: daysAgo(90) }, true],
    ['solicitud pendiente', { last_message_at: daysAgo(60) }, { pending: true, serviceEnd: daysAgo(90) }, true],
  ])('%s', (_name, c, f, open) => {
    expect(chatState(chat(c), facts(f), now).open).toBe(open);
  });

  test('cerrado queda para leer, y una consulta desde el anuncio lo reabre', async () => {
    const { host, tourist, property, chatId } = await newInquiry('Primero');
    await makeStay(property, tourist, { check_in: fromNow(-20 * DAY), check_out: fromNow(-15 * DAY), status: 'completed' });
    await Chat.updateOne({ _id: chatId }, { inquiry_at: fromNow(-30 * DAY) });
    expect(await textsFor(tourist, chatId)).toEqual(['Primero']);
    for (const u of [tourist, host]) expect((await say(u, chatId, 'x')).body.code).toBe('chat_closed');
    const again = await inquire(tourist, property, '¿Y en agosto?');
    expect(again.body.data.chat_id).toBe(chatId);
    expect((await say(host, chatId, 'Libre')).status).toBe(201);
  });
});

describe('administracion', () => {
  test('dueno y admin se escriben en los dos sentidos, en un solo chat', async () => {
    for (const role of ['host', 'organizer']) {
      const owner = await makeUser(role);
      const before = await unread(admin);
      const first = await post(owner, '/chats', { text: 'Ayuda: +53 55512345', client_key: key() });
      expect(first.status).toBe(201);
      const chatId = first.body.data.chat_id;
      expect(await unread(admin)).toBe(before + 1);
      // Telegram lo ve todo el grupo: sin nombres.
      const [, alert] = notifyAdmins.mock.calls.at(-1);
      expect(alert.telegramBody).not.toContain(owner.name);
      expect(await textsFor(admin, chatId)).toEqual(['Ayuda: +53 55512345']);

      const reply = await post(admin, '/chats', { owner_id: owner._id, text: 'Llama al +53 55599999', client_key: key() });
      expect(reply.body.data.chat_id).toBe(chatId);
      expect(await unread(owner)).toBe(1);
      expect(await textsFor(owner, chatId)).toEqual(['Ayuda: +53 55512345', 'Llama al +53 55599999']);
      expect((await get(await makeUser(role), `/chats/${chatId}`)).status).toBe(404);
    }
  });

  test('varios mensajes seguidos sin leer dan un solo aviso al admin', async () => {
    const owner = await makeUser('host');
    const { body } = await post(owner, '/chats', { text: 'uno', client_key: key() });
    const { chat_id: chatId } = body.data;
    await say(owner, chatId, 'dos');
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
    const { messages } = (await get(admin, `/chats/${chatId}`)).body.data;
    await post(admin, `/chats/${chatId}/read`, { up_to: messages[1]._id });
    await say(owner, chatId, 'tres');
    expect(notifyAdmins).toHaveBeenCalledTimes(2);
  });

  test('un cliente no abre un chat con la administracion', async () => {
    expect((await post(await makeUser('tourist'), '/chats', { text: 'x', client_key: key() })).status).toBe(400);
  });

  test('lee los chats de clientes y duenos, sin escribir ni marcarlos, y queda registrado', async () => {
    const { host, chatId } = await newInquiry('Hola');
    const list = await get(admin, '/chats?scope=service');
    expect(list.body.data.chats.map((c) => c._id)).toContain(chatId);
    expect((await get(admin, '/chats')).body.data.chats.map((c) => c._id)).not.toContain(chatId);

    const chat = await get(admin, `/chats/${chatId}`);
    expect(chat.body.data.chat.my_side).toBeNull();
    expect((await say(admin, chatId, 'x')).status).toBe(403);
    await post(admin, `/chats/${chatId}/read`, { up_to: chat.body.data.messages[0]._id });
    expect(await unread(host)).toBe(1);
    expect(await AdminActionLog.countDocuments({ action: 'read_chat', target_id: chatId })).toBe(1);
  });
});

describe('reportar', () => {
  test('desde el chat y desde la reserva, solo quien participa', async () => {
    const { host, tourist, property, chatId } = await newInquiry();
    const booking = await makeStay(property, tourist);
    expect((await post(tourist, '/feedback/report', { chat_id: chatId, reason: 'off_platform' })).status).toBe(201);
    expect((await post(host, '/feedback/report', { booking_id: booking._id, reason: 'other', message: 'Me insultó' })).status).toBe(201);
    expect((await post(host, '/feedback/report', { booking_id: booking._id, reason: 'other' })).status).toBe(400);
    expect((await post(await makeUser('tourist'), '/feedback/report', { chat_id: chatId, reason: 'scam' })).status).toBe(404);
    expect(notifyAdmins).toHaveBeenCalledTimes(2);

    const list = (await get(admin, '/feedback?category=report')).body.data.feedback;
    expect(list.map((f) => f.report_reason).sort()).toEqual(['off_platform', 'other']);
    expect(list.find((f) => f.chat_id).chat_id).toBe(chatId);
  });
});
