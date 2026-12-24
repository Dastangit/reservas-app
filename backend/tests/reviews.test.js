// Resenas por aspectos: a ciegas, 72 h para la nota baja, revision del admin y
// puntuacion (paso 5).
// App real contra MongoDB en memoria.
process.env.SENTRY_DSN = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/never-used';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';
process.env.CLOUDINARY_CLOUD_NAME = 'demo';
process.env.CLOUDINARY_API_KEY = 'key';
process.env.CLOUDINARY_API_SECRET = 'secret';

jest.mock('../utils/pushNotifications', () => ({
  notifyAdmins: jest.fn(), notifyUser: jest.fn(), getNotificationStatus: jest.fn(),
}));
jest.mock('../middleware/rateLimiter', () => ({
  ...jest.requireActual('../middleware/rateLimiter'),
  apiLimiter: (req, res, next) => next(),
}));

jest.mock('../utils/cloudinary', () => ({
  ...jest.requireActual('../utils/cloudinary'),
  uploadImageBuffer: jest.fn((buffer, folder) => Promise.resolve({ public_id: `${folder}/abc123`, format: 'png', secure_url: 'https://x' })),
}));

const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const app = require('../app');
const Booking = require('../models/Booking');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const Property = require('../models/Property');
const Review = require('../models/Review');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const { summarize, parseReview } = require('../utils/reviewRules');
const { runReviewDeadlines } = require('../utils/reviews');
const { uploadImageBuffer } = require('../utils/cloudinary');
const { notifyAdmins, notifyUser } = require('../utils/pushNotifications');
const { demoServices } = require('../scripts/demoServices');

jest.setTimeout(60000);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms);
const later = (ms) => new Date(Date.now() + ms);
let mongod;
let tenant;
let admin;
let seq = 0;

const auth = (u) => ({ Authorization: `Bearer ${jwt.sign({ id: u._id }, process.env.JWT_SECRET, { expiresIn: '1h' })}` });
const post = (user, url, body = {}) => request(app).post(`/api${url}`).set(auth(user)).send(body);
const get = (user, url) => request(app).get(`/api${url}`).set(auth(user));

const makeUser = (role, extra = {}) => {
  seq += 1;
  return User.create({
    tenant_id: tenant._id, email: `rv-${role}${seq}@test.dev`, password_hash: 'password123', name: `${role} ${seq}`, role,
    phone: `+53555${String(10000 + seq)}`, phone_whatsapp: true, host_status: 'approved', organizer_status: 'approved', ...extra,
  });
};
const makeProperty = (host) => Property.create({
  tenant_id: tenant._id, host_id: host._id, name: 'Casa', type: 'casa_particular', description: 'd', location: { city: 'Habana' },
  max_guests: 4, price_per_night: 40, currency: 'EUR', status: 'active', services: demoServices(),
});
// Por defecto, una estancia terminada hace 2 dias.
const makeStay = async (extra = {}) => {
  const host = extra.host || await makeUser('host');
  const tourist = extra.tourist || await makeUser('tourist');
  const property = extra.property || await makeProperty(host);
  const booking = await Booking.create({
    tenant_id: tenant._id, property_id: property._id, host_id: host._id, tourist_id: tourist._id,
    check_in: extra.check_in || ago(5 * DAY), check_out: extra.check_out || ago(2 * DAY),
    num_nights: 5, num_guests: 2, booking_type: 'pre_booking', payment_option: 'full_payment',
    total_amount: 200, currency: 'EUR', tourist_data: { name: 'T', phone: '+5355512345' }, status: extra.status || 'completed',
  });
  return { host, tourist, property, booking };
};
const makeEvent = async (extra = {}) => {
  const organizer = extra.organizer || await makeUser('organizer');
  const tourist = await makeUser('tourist');
  const experience = await Experience.create({
    tenant_id: tenant._id, organizer_id: organizer._id, title: 'Concierto', description: 'd',
    location: { city: 'Habana', country: 'CU' }, timezone: 'America/Havana', date: extra.date || ago(3 * DAY), duration_hours: 2,
    max_participants: 10, current_participants: 2, status: 'active', pricing: [{ audience: 'tourist', currency: 'USD', amount: 10 }],
  });
  const booking = await ExperienceBooking.create({
    tenant_id: tenant._id, experience_id: experience._id, organizer_id: organizer._id, tourist_id: tourist._id, num_spots: 2,
    payment_info: [{ audience: 'tourist', currency: 'USD', amount: 20, num_spots: 2 }],
    tourist_data: { name: 'T', phone: '+5355512345' }, status: 'completed', holds_spots: true,
  });
  return { organizer, tourist, experience, booking };
};
const GOOD_STAY = { cleanliness: 5, accuracy: 5, communication: 4, location: 5 };
const LOW_STAY = { ...GOOD_STAY, cleanliness: 2 };
const GOOD_GUEST = { punctuality: 5, treatment: 5, rules: 5 };
const put = (user, url, body = {}) => request(app).put(`/api${url}`).set(auth(user)).send(body);
const write = (user, booking, aspects, extra = {}) => post(user, '/reviews', { booking_id: booking._id, aspects, ...extra });
const low = (user, booking, extra = {}) => write(user, booking, LOW_STAY, { reasons: ['dirty'], text: 'Baño sucio', ...extra });
const moderate = (review, action, extra = {}) => post(admin, `/admin/reviews/${review._id}/moderate`, { action, ...extra });
const of = (user, booking) => Review.findOne({ booking_id: booking._id, reviewer_id: user._id });
const mine = async (user) => (await get(user, '/reviews/mine')).body.data;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Review.init();
  tenant = await Tenant.create({ name: 'Test', domain: 'elysioexperiences.com', admin_email: 'admin@test.dev' });
  admin = await makeUser('admin');
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(() => jest.clearAllMocks());

describe('reglas', () => {
  test('la media no baja una decima por el ruido de coma flotante', () => {
    const now = new Date();
    for (let ms = 1; ms <= 300; ms += 1) {
      const reviews = [0, ms, ms * 2].map((age) => ({ rating: 4.75, aspects: {}, submitted_at: new Date(now - age) }));
      expect(summarize(reviews, now).score).toBe(4.8);
    }
  });

  test('una nota baja pide motivo y texto; las demas no', () => {
    expect(parseReview('stay', { aspects: GOOD_STAY }).value).toMatchObject({ rating: 4.75, low: false, reasons: [], text: '' });
    expect(parseReview('stay', { aspects: { ...GOOD_STAY, location: undefined } }).code).toBe('review_aspects');
    expect(parseReview('stay', { aspects: { ...GOOD_STAY, location: 6 } }).code).toBe('review_aspects');
    expect(parseReview('stay', { aspects: { ...GOOD_STAY, location: '5' } }).code).toBe('review_aspects');
    expect(parseReview('stay', { aspects: LOW_STAY, text: 'x', reasons: ['damages'] }).code).toBe('review_reason');
    expect(parseReview('stay', { aspects: LOW_STAY, text: ' ', reasons: ['dirty'] }).code).toBe('review_text');
    expect(parseReview('stay', { aspects: LOW_STAY, text: 'x', reasons: ['dirty', 'inventado'] }).value)
      .toMatchObject({ low: true, reasons: ['dirty'], rating: 4 });
  });

  test('sin nota hasta 3 resenas; una de hace un ano pesa la mitad', () => {
    const now = new Date();
    const r = (rating, days = 0) => ({ rating, aspects: { cleanliness: rating }, submitted_at: new Date(now - days * DAY) });
    expect(summarize([r(5), r(5)], now)).toEqual({ count: 2, score: null, aspects: {} });
    expect(summarize([r(5), r(5), r(2)], now)).toEqual({ count: 3, score: 4, aspects: { cleanliness: 4 } });
    // (5 + 5 + 2 * 0.5) / 2.5
    expect(summarize([r(5), r(5), r(2, 365)], now).score).toBe(4.4);
  });
});

describe('a ciegas y con revision', () => {
  test('nada se publica sin el admin, y sin nota hasta 3 resenas', async () => {
    const s = await makeStay();
    expect((await write(s.tourist, s.booking, GOOD_STAY)).status).toBe(201);
    expect((await of(s.tourist, s.booking)).status).toBe('submitted');
    expect((await mine(s.host)).received).toEqual([]);
    expect((await write(s.tourist, s.booking, GOOD_STAY)).body.code).toBe('review_exists');

    expect((await write(s.host, s.booking, GOOD_GUEST)).status).toBe(201);
    const review = await of(s.tourist, s.booking);
    expect(review.status).toBe('moderation');
    expect(notifyAdmins).toHaveBeenCalled();
    expect((await get(s.tourist, `/reviews/property/${s.property._id}`)).body.data.reviews).toEqual([]);

    expect((await moderate(review, 'publish')).status).toBe(200);
    const shown = (await request(app).get(`/api/reviews/property/${s.property._id}`)).body.data;
    expect(shown.summary).toEqual({ count: 1, score: null, aspects: {} });
    expect(shown.reviews).toHaveLength(1);
    // En publico, solo el nombre de pila y sin ids de personas.
    expect(shown.reviews[0].author).toBe('tourist');
    expect(shown.reviews[0].reviewer_id).toBeUndefined();
    expect(await Property.findById(s.property._id)).toMatchObject({ rating: 0, reviews_count: 1 });
    expect((await moderate(review, 'publish')).status).toBe(409);
  });

  test('la nota sale en la ficha con 3 publicadas', async () => {
    const host = await makeUser('host');
    const property = await makeProperty(host);
    for (let i = 0; i < 3; i += 1) {
      const s = await makeStay({ host, property });
      await write(s.tourist, s.booking, GOOD_STAY);
      await write(host, s.booking, GOOD_GUEST);
      await moderate(await of(s.tourist, s.booking), 'publish');
    }
    expect(await Property.findById(property._id)).toMatchObject({ rating: 4.8, reviews_count: 3 });
  });

  test('si el otro no escribe, se abre al cerrar los 14 dias y ya no se puede escribir', async () => {
    const s = await makeStay();
    await write(s.tourist, s.booking, GOOD_STAY);
    await runReviewDeadlines(later(11 * DAY));
    expect((await of(s.tourist, s.booking)).status).toBe('submitted');
    await runReviewDeadlines(later(13 * DAY));
    expect((await of(s.tourist, s.booking)).status).toBe('moderation');

    const old = await makeStay({ check_in: ago(20 * DAY), check_out: ago(15 * DAY) });
    expect((await write(old.tourist, old.booking, GOOD_STAY)).body.code).toBe('review_closed');
    expect((await get(old.tourist, `/reviews/form?service=stay&booking_id=${old.booking._id}`)).body.data.can_review).toBe(false);
  });

  test('solo quien tuvo la reserva, y solo terminada', async () => {
    const s = await makeStay();
    const other = await makeUser('tourist');
    expect((await write(other, s.booking, GOOD_STAY)).status).toBe(404);
    const active = await makeStay({ status: 'approved' });
    expect((await write(active.tourist, active.booking, GOOD_STAY)).status).toBe(404);
    // El dueno califica al cliente, no al alojamiento.
    expect((await write(s.host, s.booking, GOOD_STAY)).body.code).toBe('review_aspects');
  });
});

describe('nota baja', () => {
  test('el dueno la ve cuando ya escribio la suya, responde y sale con la respuesta', async () => {
    const s = await makeStay();
    await low(s.tourist, s.booking);
    expect((await mine(s.host)).received).toEqual([]);
    expect(notifyUser).not.toHaveBeenCalled();
    await write(s.host, s.booking, GOOD_GUEST);

    const review = await of(s.tourist, s.booking);
    expect(review.status).toBe('owner_reply');
    expect(notifyUser).toHaveBeenCalledWith(s.host._id, expect.objectContaining({ url: '/reviews' }));
    expect((await mine(s.host)).received[0]).toMatchObject({ can_reply: true, reasons: ['dirty'] });
    expect((await mine(s.tourist)).written[0].status).toBe('moderation');
    // Aun no llega al admin ni la responde un tercero.
    expect((await moderate(review, 'publish')).status).toBe(409);
    expect((await post(s.tourist, `/reviews/${review._id}/reply`, { text: 'x' })).status).toBe(404);

    expect((await post(s.host, `/reviews/${review._id}/reply`, { text: 'Lo arreglamos' })).status).toBe(200);
    expect((await post(s.host, `/reviews/${review._id}/reply`, { text: 'otra' })).body.code).toBe('review_reply_closed');
    await moderate(review, 'publish');
    const [shown] = (await get(s.tourist, `/reviews/property/${s.property._id}`)).body.data.reviews;
    expect(shown.reply.text).toBe('Lo arreglamos');
  });

  test('sin respuesta en 72 h pasa al admin', async () => {
    const s = await makeStay();
    await low(s.tourist, s.booking);
    await write(s.host, s.booking, GOOD_GUEST);
    await runReviewDeadlines(later(71 * HOUR));
    expect((await of(s.tourist, s.booking)).status).toBe('owner_reply');
    await runReviewDeadlines(later(73 * HOUR));
    expect((await of(s.tourist, s.booking)).status).toBe('moderation');
  });

  test('«pidio un adelanto» avisa al admin al momento, sin datos personales', async () => {
    const s = await makeStay();
    await low(s.tourist, s.booking, { reasons: ['advance_payment'], text: 'Me pidió 50 a Juan Pérez' });
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
    expect(notifyAdmins.mock.calls[0][1].body).not.toMatch(/Juan/);
  });
});

describe('revision del admin', () => {
  const ready = async () => {
    const s = await makeStay();
    await write(s.tourist, s.booking, GOOD_STAY, { text: 'Llama al 555' });
    await write(s.host, s.booking, GOOD_GUEST);
    return { ...s, review: await of(s.tourist, s.booking) };
  };

  test('rechazar o devolver exige una regla; el autor corrige solo el texto', async () => {
    const s = await ready();
    expect((await moderate(s.review, 'reject')).body.code).toBe('review_rule');
    expect((await moderate(s.review, 'reject', { rule: 'es negativa' })).status).toBe(400);
    expect((await moderate(s.review, 'changes', { rule: 'personal_data', note: 'Quita el teléfono' })).status).toBe(200);
    expect((await mine(s.tourist)).written[0]).toMatchObject({ status: 'changes_requested', rule: 'personal_data', note: 'Quita el teléfono' });

    expect((await put(s.host, `/reviews/${s.review._id}`, { text: 'x' })).status).toBe(404);
    expect((await put(s.tourist, `/reviews/${s.review._id}`, { text: 'Muy bien', aspects: { cleanliness: 1 } })).status).toBe(200);
    expect(await of(s.tourist, s.booking)).toMatchObject({ status: 'moderation', text: 'Muy bien', rating: 4.75 });
  });

  test('una publicada se puede retirar y deja de contar', async () => {
    const s = await ready();
    await moderate(s.review, 'publish');
    await moderate(s.review, 'reject', { rule: 'fake' });
    expect((await Property.findById(s.property._id)).reviews_count).toBe(0);
  });

  test('la respuesta a una publicada tambien se revisa; rechazada, puede escribir otra', async () => {
    const s = await ready();
    await moderate(s.review, 'publish');
    const reply = (text) => post(s.host, `/reviews/${s.review._id}/reply`, { text });
    const shown = async () => (await get(s.tourist, `/reviews/property/${s.property._id}`)).body.data.reviews[0].reply;
    expect((await reply('Mentiroso')).status).toBe(200);
    expect(await shown()).toBeNull();
    const queue = (await get(admin, '/admin/reviews')).body.data.reviews;
    expect(queue.map((r) => r._id)).toContain(String(s.review._id));
    expect((await moderate(s.review, 'reject_reply', { rule: 'insults' })).status).toBe(200);
    expect((await reply('Gracias')).status).toBe(200);
    expect((await moderate(s.review, 'publish_reply')).status).toBe(200);
    expect((await shown()).text).toBe('Gracias');
  });

  test('recuerda cada 48 h lo que sigue sin revisar, y nunca lo publica', async () => {
    const s = await ready();
    jest.clearAllMocks();
    await runReviewDeadlines(later(47 * HOUR));
    expect(notifyAdmins).not.toHaveBeenCalled();
    await runReviewDeadlines(later(49 * HOUR));
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
    await runReviewDeadlines(later(50 * HOUR));
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
    await runReviewDeadlines(later(98 * HOUR));
    expect(notifyAdmins).toHaveBeenCalledTimes(2);
    expect((await of(s.tourist, s.booking)).status).toBe('moderation');
  });

  test('solo el admin entra en la cola', async () => {
    const s = await ready();
    expect((await get(s.host, '/admin/reviews')).status).toBe(403);
    expect((await post(s.host, `/admin/reviews/${s.review._id}/moderate`, { action: 'publish' })).status).toBe(403);
    expect((await get(admin, '/admin/pending-counts')).body.data.reviews).toBeGreaterThan(0);
  });
});

describe('eventos y clientes', () => {
  test('las del evento se suman en el organizador', async () => {
    const e = await makeEvent();
    const form = await get(e.tourist, `/reviews/form?service=event&booking_id=${e.booking._id}`);
    expect(form.body.data).toMatchObject({ subject: 'event', title: 'Concierto', can_review: true });
    expect((await mine(e.tourist)).to_write).toHaveLength(1);
    const res = await post(e.tourist, '/reviews', {
      service: 'event', booking_id: e.booking._id, aspects: { organization: 5, as_announced: 5, treatment: 5 },
    });
    expect(res.status).toBe(201);
    expect((await mine(e.tourist)).to_write).toEqual([]);
    await runReviewDeadlines(later(12 * DAY));
    await moderate(await of(e.tourist, e.booking), 'publish');
    const next = await makeEvent({ organizer: e.organizer, date: later(5 * DAY) });
    const shown = (await request(app).get(`/api/reviews/experience/${next.experience._id}`)).body.data;
    expect(shown.reviews.map((r) => r.listing_title)).toEqual(['Concierto']);
  });

  test('las de un cliente solo las ve el dueno que recibe su solicitud, sin autor', async () => {
    const s = await makeStay();
    await write(s.host, s.booking, { ...GOOD_GUEST, rules: 1 }, { reasons: ['broke_rules'], text: 'Fumó dentro' });
    await write(s.tourist, s.booking, GOOD_STAY);
    await runReviewDeadlines(later(73 * HOUR));
    await moderate(await of(s.host, s.booking), 'publish');

    const next = await makeStay({ tourist: s.tourist, status: 'pending_approval', check_in: later(5 * DAY), check_out: later(6 * DAY) });
    const [booking] = (await get(next.host, '/bookings/host')).body.data.bookings;
    expect(booking.tourist_standing.reviews.reviews[0]).toMatchObject({ text: 'Fumó dentro', reasons: ['broke_rules'] });
    expect(booking.tourist_standing.reviews.reviews[0].author).toBeUndefined();
    expect((await get(s.tourist, `/reviews/property/${s.property._id}`)).body.data.reviews).toEqual([]);
  });
});

describe('pruebas privadas', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

  test('se suben como privadas, valen solo las propias y el enlace es solo del admin', async () => {
    const s = await makeStay();
    const up = await request(app).post('/api/reviews/evidence').set(auth(s.tourist)).attach('image', png, { filename: 'a.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    expect(uploadImageBuffer).toHaveBeenCalledWith(expect.any(Buffer), expect.stringContaining('/private/'), { type: 'authenticated' });
    expect(up.body.data).toEqual({ public_id: `reservas-app/private/${s.tourist._id}/abc123`, format: 'png' });

    const foreign = { public_id: `reservas-app/private/${s.host._id}/abc123`, format: 'png' };
    expect((await low(s.tourist, s.booking, { evidence: [foreign] })).body.code).toBe('review_evidence');
    expect((await low(s.tourist, s.booking, { evidence: Array(4).fill(up.body.data) })).body.code).toBe('review_evidence');
    expect((await low(s.tourist, s.booking, { evidence: [up.body.data] })).status).toBe(201);
    await write(s.host, s.booking, GOOD_GUEST);

    expect(JSON.stringify(await mine(s.host))).not.toContain('abc123');
    const queue = (await get(admin, '/admin/reviews?state=waiting')).body.data.reviews;
    const link = queue.find((r) => r.booking_id === String(s.booking._id) && r.evidence.length).evidence[0];
    expect(link).toMatch(/expires_at=\d+/);
    expect(link).toMatch(/type=authenticated/);
  });

  test('un archivo que no es imagen no entra', async () => {
    const user = await makeUser('tourist');
    const res = await request(app).post('/api/reviews/evidence').set(auth(user))
      .attach('image', Buffer.from('<svg onload=alert(1)></svg>'), { filename: 'a.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
  });
});
