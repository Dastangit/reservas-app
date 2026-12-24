// Formas de pago del dueno (paso 6): catalogo por pais, copia en la reserva y
// avisos al quitar una. App real contra MongoDB en memoria.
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
jest.mock('../middleware/rateLimiter', () => ({
  ...jest.requireActual('../middleware/rateLimiter'),
  apiLimiter: (req, res, next) => next(),
}));

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const app = require('../app');
const Booking = require('../models/Booking');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const Property = require('../models/Property');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const {
  ALL_METHODS, GLOBAL_METHODS, COUNTRY_METHODS, EXCLUSIVE_METHODS, normalizePaymentMethods, methodsForCountry,
} = require('../utils/paymentMethods');
const { demoServices } = require('../scripts/demoServices');

jest.setTimeout(60000);

const DAY = 24 * 60 * 60 * 1000;
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const point = { type: 'Point', coordinates: [-3.7038, 40.4168] };
const USD = (amount) => [{ audience: 'tourist', currency: 'USD', amount }];
let mongod;
let tenant;
let host;
let organizer;
let admin;
let seq = 0;

const send = (method, user, url, body = {}) => request(app)[method](`/api${url}`)
  .set({ Authorization: `Bearer ${jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '1h' })}` }).send(body);

const makeUser = (role) => {
  seq += 1;
  return User.create({
    tenant_id: tenant._id, email: `pm-${role}${seq}@test.dev`, password_hash: 'password123', name: `${role} ${seq}`, role,
    phone: `+34600${String(100000 + seq)}`, phone_whatsapp: true, host_status: 'approved', organizer_status: 'approved',
  });
};
const stayBody = (extra = {}) => ({
  name: 'Casa', type: 'house', description: 'd', max_guests: 2, price_per_night: 40, services: demoServices(),
  location: { city: 'Madrid', country: 'ES', neighborhood: 'Sol', geo: point }, ...extra,
});
const eventBody = (extra = {}) => ({
  title: 'Concierto', description: 'd', location: { city: 'Madrid', country: 'ES', geo: point }, timezone: 'Europe/Madrid',
  max_participants: 10, pricing: USD(10), date: `${inDays(20)}T09:00`, ...extra,
});
const makeStay = (extra = {}) => Property.create({
  tenant_id: tenant._id, host_id: host._id, ...stayBody(), status: 'active',
  payment_methods: { methods: ['cash', 'bizum'] }, ...extra,
});
const makeEvent = (extra = {}) => Experience.create({
  tenant_id: tenant._id, organizer_id: organizer._id, ...eventBody(), date: new Date(Date.now() + 20 * DAY), status: 'active',
  payment_methods: { methods: ['cash', 'bizum'] }, ...extra,
});
const tourist_data = { name: 'T', phone: '+34600000000' };
const bookStay = async (property) => {
  const res = await send('post', await makeUser('tourist'), '/bookings', {
    property_id: property._id, check_in: inDays(10), check_out: inDays(12), num_guests: 1,
    booking_type: 'pre_booking', payment_option: 'full_payment', offer_accepted: true, tourist_data,
  });
  expect(res.status).toBe(201);
  return Booking.findById(res.body.data.booking_id);
};
const bookEvent = async (event) => {
  const res = await send('post', await makeUser('tourist'), `/experiences/${event._id}/book`, {
    payment_info: [{ audience: 'tourist', currency: 'USD', num_spots: 1 }], tourist_data,
  });
  expect(res.status).toBe(201);
  return ExperienceBooking.findById(res.body.data.booking_id);
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  tenant = await Tenant.create({ name: 'Test', domain: 'elysioexperiences.com', admin_email: 'admin@test.dev' });
  [host, organizer, admin] = await Promise.all(['host', 'organizer', 'admin'].map(makeUser));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe('catalogo', () => {
  test('cada pais ve las mundiales mas las suyas, y Cuba solo su lista', () => {
    expect(methodsForCountry('ES')).toEqual([...GLOBAL_METHODS, 'bizum']);
    expect(methodsForCountry('FR')).toEqual(GLOBAL_METHODS);
    expect(methodsForCountry('CU')).toEqual(['cash', 'transfermovil', 'enzona', 'qvapay', 'usdt']);
    expect(normalizePaymentMethods({ methods: ['zelle'] }, 'CU').code).toBe('payment_method_unavailable');
    expect(normalizePaymentMethods({ methods: ['zelle'] }, 'US').value).toEqual({ methods: ['zelle'] });
  });

  test('orden canonico, sin repetidos, y al menos una', () => {
    expect(normalizePaymentMethods({ methods: ['bizum', 'cash', 'cash'] }, 'ES').value).toEqual({ methods: ['cash', 'bizum'] });
    for (const empty of [undefined, null, 'cash', {}, { methods: [], other: '  ' }]) {
      expect(normalizePaymentMethods(empty, 'ES').code).toBe('payment_methods_required');
    }
  });

  test('«otra» admite un nombre, no contactos ni cuentas, ni lo vetado en Cuba', () => {
    expect(normalizePaymentMethods({ other: ' Cheque  de viaje ' }, 'ES').value).toEqual({ methods: [], other: 'Cheque de viaje' });
    for (const other of ['Bizum 600123456', 'paga a a@b.com', 'www.pagos.com', 'cuenta 12345', '@mi_usuario']) {
      expect(normalizePaymentMethods({ other }, 'ES').code).toBe('payment_other_contact');
    }
    for (const other of ['Pay Pal', 'ZELLE', 'Wise', 'cash app']) {
      expect(normalizePaymentMethods({ other }, 'CU').code).toBe('payment_method_unavailable');
    }
    expect(normalizePaymentMethods({ other: 'MLC' }, 'CU').value.other).toBe('MLC');
  });

  test('el frontend tiene las mismas listas y un nombre para cada forma', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/js/utils/paymentMethods.js'), 'utf8');
    const read = (name) => new Function(`return ${source.match(new RegExp(`const ${name} = ([\\[{][\\s\\S]*?[\\]}]);\\n`))[1]}`)();
    expect(read('GLOBAL_METHODS')).toEqual(GLOBAL_METHODS);
    expect(read('COUNTRY_METHODS')).toEqual(COUNTRY_METHODS);
    expect(read('EXCLUSIVE_METHODS')).toEqual(EXCLUSIVE_METHODS);
    const named = [...Object.keys(read('BRANDS')), ...read('GENERIC_KEYS')];
    expect(named.sort()).toEqual([...ALL_METHODS].sort());
  });
});

describe('alojamientos', () => {
  test('publicar exige una forma de pago valida en el pais', async () => {
    const none = await send('post', host, '/properties', stayBody());
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('payment_methods_required');
    const wrong = await send('post', host, '/properties', stayBody({ payment_methods: { methods: ['pix'] } }));
    expect(wrong.body.code).toBe('payment_method_unavailable');
    const ok = await send('post', host, '/properties', stayBody({ payment_methods: { methods: ['bizum'], account: 'ES12' } }));
    expect(ok.status).toBe(201);
    expect((await Property.findById(ok.body.data.property_id).lean()).payment_methods).toEqual({ methods: ['bizum'] });
  });

  test('cambiar de pais exige revisar las que tenia', async () => {
    const p = await makeStay();
    const location = { city: 'Lima', country: 'PE', neighborhood: 'Centro', geo: point };
    expect((await send('put', host, `/properties/${p._id}`, { location })).body.code).toBe('payment_method_unavailable');
    expect((await send('put', admin, `/admin/properties/${p._id}`, { location })).body.code).toBe('payment_method_unavailable');
    expect((await send('put', host, `/properties/${p._id}`, { location, payment_methods: { methods: ['yape'] } })).status).toBe(200);
  });

  test('la reserva guarda las que habia; anadir no avisa y quitar si', async () => {
    const p = await makeStay();
    const booking = await bookStay(p);
    expect(booking.toObject().offer_snapshot.payment_methods).toEqual({ methods: ['cash', 'bizum'] });
    const edit = (payment_methods) => send('put', host, `/properties/${p._id}`, { payment_methods });

    const added = await edit({ methods: ['cash', 'bizum', 'card'] });
    expect(added.body.data.property.changes_pending_review).toBe(false);
    expect((await Booking.findById(booking._id)).offer_changed_at).toBeUndefined();

    await edit({ methods: ['cash'] });
    const flagged = await Booking.findById(booking._id).lean();
    expect(flagged.offer_changes).toEqual(['payment_methods']);
    expect(flagged.offer_snapshot.payment_methods.methods).toEqual(['cash', 'bizum']);
  });

  test('un texto libre nuevo en un anuncio publicado pasa por el admin', async () => {
    const p = await makeStay();
    const res = await send('put', host, `/properties/${p._id}`, { payment_methods: { methods: ['cash', 'bizum'], other: 'Cheque' } });
    expect(res.body.data.property.changes_pending_review).toBe(true);
  });
});

describe('eventos', () => {
  test('de pago exige una forma; gratis no, y no la guarda', async () => {
    expect((await send('post', organizer, '/organizer/experiences', eventBody())).body.code).toBe('payment_methods_required');
    const free = await send('post', organizer, '/organizer/experiences', eventBody({ pricing: USD(0), payment_methods: { methods: ['cash'] } }));
    expect(free.status).toBe(201);
    const id = free.body.data.experience_id;
    expect((await Experience.findById(id)).payment_methods).toBeNull();
    expect((await send('post', admin, `/admin/experiences/${id}/approve`)).status).toBe(200);
    // Ponerle precio despues vuelve a exigirla.
    expect((await send('put', organizer, `/organizer/experiences/${id}`, { pricing: USD(5) })).body.code).toBe('payment_methods_required');
  });

  test('el admin no aprueba uno de pago sin formas de pago', async () => {
    const old = await makeEvent({ status: 'pending_approval', payment_methods: undefined });
    expect((await send('post', admin, `/admin/experiences/${old._id}/approve`)).status).toBe(400);
  });

  test('quitar una avisa solo a las reservas que la tenian', async () => {
    const event = await makeEvent();
    const before = await bookEvent(event);
    expect(before.toObject().payment_methods).toEqual({ methods: ['cash', 'bizum'] });
    const edit = (payment_methods) => send('put', organizer, `/organizer/experiences/${event._id}`, { payment_methods });

    await edit({ methods: ['cash', 'bizum', 'card'] });
    expect((await ExperienceBooking.findById(before._id)).offer_changed_at).toBeUndefined();
    await edit({ methods: ['cash', 'bizum'] });
    expect((await ExperienceBooking.findById(before._id)).offer_changed_at).toBeUndefined();

    const res = await edit({ methods: ['cash'] });
    expect(res.body.data.experience.status).toBe('active');
    expect((await ExperienceBooking.findById(before._id)).offer_changes).toEqual(['payment_methods']);
  });
});
