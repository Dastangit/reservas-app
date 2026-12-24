// El 10 % por servicio terminado: deudas, recordatorios, suspension y pago
// registrado por el admin. App real contra MongoDB en memoria.
process.env.SENTRY_DSN = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/never-used';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';
process.env.QVAPAY_APP_ID = '';
process.env.QVAPAY_APP_SECRET = '';

jest.mock('../utils/pushNotifications', () => ({
  notifyAdmins: jest.fn(),
  notifyUser: jest.fn(),
  getNotificationStatus: jest.fn(),
}));

const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const app = require('../app');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const Property = require('../models/Property');
const Booking = require('../models/Booking');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const Commission = require('../models/Commission');
const { notifyUser } = require('../utils/pushNotifications');
const { runCommissionJob } = require('../jobs/commissionCron');
const { demoServices } = require('../scripts/demoServices');

jest.setTimeout(60000);

const DAY = 24 * 60 * 60 * 1000;
let mongod;
let tenant;
let admin;
let seq = 0;

const auth = (user) => ({ Authorization: `Bearer ${jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '1h' })}` });

const makeUser = (role, extra = {}) => {
  seq += 1;
  return User.create({
    tenant_id: tenant._id,
    email: `c-${role}${seq}@test.dev`,
    password_hash: 'password123',
    name: `${role} ${seq}`,
    role,
    phone: `+53555${String(10000 + seq)}`,
    host_status: 'approved',
    organizer_status: 'approved',
    ...extra,
  });
};

const makeProperty = (host, extra = {}) => Property.create({
  tenant_id: tenant._id,
  host_id: host._id,
  name: `Casa ${seq}`,
  type: 'casa_particular',
  description: 'desc',
  location: { city: 'Habana' },
  max_guests: 4,
  price_per_night: 40,
  currency: 'EUR',
  status: 'active',
  services: demoServices(),
  ...extra,
});

const completedStay = async (host, property, extra = {}) => {
  const tourist = await makeUser('tourist');
  return Booking.create({
    tenant_id: tenant._id,
    property_id: property._id,
    tourist_id: tourist._id,
    host_id: host._id,
    check_in: new Date(Date.now() - 5 * DAY),
    check_out: new Date(Date.now() - 2 * DAY),
    num_nights: 3,
    num_guests: 2,
    booking_type: 'pre_booking',
    total_amount: 123.45,
    payment_option: 'full_payment',
    tourist_data: { phone: '+5355512345' },
    status: 'completed',
    ...extra,
  });
};

// Corre el job en el dia N contado desde `t0`.
const runAtDay = (t0, n) => runCommissionJob(new Date(t0.getTime() + n * DAY));
// Los avisos a UN dueno (la base es compartida entre tests).
const callsFor = (user) => notifyUser.mock.calls.filter(([id]) => String(id) === String(user._id));

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  tenant = await Tenant.create({ name: 'Test', domain: 'elysioexperiences.com', admin_email: 'admin@test.dev' });
  admin = await makeUser('admin');
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(() => notifyUser.mockClear());

describe('deuda del 10 % por servicio', () => {
  test('una estancia completada genera una sola deuda, en la moneda del anuncio', async () => {
    const host = await makeUser('host');
    const property = await makeProperty(host);
    const booking = await completedStay(host, property);
    const t0 = new Date();

    await runCommissionJob(t0);
    await runCommissionJob(t0); // idempotente

    const debts = await Commission.find({ booking_id: booking._id });
    expect(debts).toHaveLength(1);
    expect(debts[0]).toMatchObject({ amount: 12.35, base_amount: 123.45, currency: 'EUR', status: 'open', service_type: 'stay' });
    expect(debts[0].due_at.getTime() - debts[0].starts_at.getTime()).toBe(7 * DAY);
    expect((await Booking.findById(booking._id)).commission_at).toBeTruthy();
  });

  test('la moneda guardada en la reserva manda sobre la del anuncio', async () => {
    const host = await makeUser('host');
    const property = await makeProperty(host, { currency: 'USD' });
    const booking = await completedStay(host, property, { currency: 'cup', total_amount: 3000 });
    await runCommissionJob();
    expect(await Commission.findOne({ booking_id: booking._id })).toMatchObject({ currency: 'CUP', amount: 300 });
  });

  test('un evento con tramos en dos monedas genera una deuda por moneda', async () => {
    const organizer = await makeUser('organizer');
    const tourist = await makeUser('tourist');
    const exp = await Experience.create({
      tenant_id: tenant._id, organizer_id: organizer._id, title: 'Tour', description: 'd',
      location: { city: 'Habana' }, date: new Date(Date.now() - 3 * DAY), duration_hours: 3,
      max_participants: 10, allows_mixed_audience: true,
      pricing: [{ audience: 'tourist', currency: 'USD', amount: 20 }, { audience: 'local', currency: 'CUP', amount: 500 }],
      status: 'active',
    });
    const eb = await ExperienceBooking.create({
      tenant_id: tenant._id, experience_id: exp._id, tourist_id: tourist._id, organizer_id: organizer._id,
      num_spots: 3,
      payment_info: [
        { audience: 'tourist', currency: 'USD', amount: 40, num_spots: 2 },
        { audience: 'local', currency: 'CUP', amount: 500, num_spots: 1 },
      ],
      tourist_data: { phone: '+5355512345' },
      status: 'completed',
    });
    await runCommissionJob();
    const debts = await Commission.find({ booking_id: eb._id }).sort({ currency: 1 });
    expect(debts.map((d) => [d.currency, d.amount])).toEqual([['CUP', 50], ['USD', 4]]);
    expect(debts[0].owner_id).toEqual(organizer._id);
  });
});

describe('recordatorios, suspension y pago', () => {
  let host;
  let property;
  let other;
  let t0;

  beforeAll(async () => {
    host = await makeUser('host', { whatsapp_phone: '+5355599999' });
    property = await makeProperty(host);
    // Un anuncio que el admin ya habia suspendido por otra razon: al pagar no se reabre.
    other = await makeProperty(host, { suspended: true, suspension_reason: 'admin' });
    await completedStay(host, property);
    t0 = new Date();
    await runCommissionJob(t0);
  });

  test('avisa los dias 3 y 6, una sola vez cada uno', async () => {
    await runAtDay(t0, 2);
    expect(callsFor(host)).toHaveLength(0);
    await runAtDay(t0, 3);
    await runAtDay(t0, 3.5);
    expect(callsFor(host)).toHaveLength(1);
    await runAtDay(t0, 6);
    expect(callsFor(host)).toHaveLength(2);
    expect(callsFor(host)[1][1].messages.es.title).toMatch(/mañana/);
  });

  test('no suspende antes de vencer el plazo', async () => {
    await runAtDay(t0, 6.9);
    expect((await User.findById(host._id)).debt_suspended_at).toBeNull();
  });

  test('vencida (dia 8), oculta sus anuncios y no recibe reservas; ve sus deudas', async () => {
    await runAtDay(t0, 7.5);
    expect((await User.findById(host._id)).debt_suspended_at).toBeTruthy();
    const p = await Property.findById(property._id);
    expect(p).toMatchObject({ suspended: true, suspension_reason: 'unpaid_commission' });

    const list = await request(app).get('/api/properties');
    expect(list.body.data.properties.map((x) => String(x._id))).not.toContain(String(property._id));

    const mine = await request(app).get('/api/commissions/my').set(auth(host));
    expect(mine.status).toBe(200);
    expect(mine.body.data.suspended_at).toBeTruthy();
    expect(mine.body.data.open_totals).toEqual({ EUR: 12.35 });
    expect(mine.body.data.next_due_at).toBeTruthy();
  });

  test('el admin genera el recordatorio de WhatsApp con las deudas', async () => {
    const res = await request(app).get(`/api/admin/commissions/owner/${host._id}/whatsapp-link`).set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.body.data.url).toMatch(/^https:\/\/wa\.me\/5355599999\?text=/);
    expect(decodeURIComponent(res.body.data.url)).toMatch(/12\.35 EUR/);
  });

  test('ajustar exige nota y queda registrado', async () => {
    const debt = await Commission.findOne({ owner_id: host._id, status: 'open' });
    const sin = await request(app).post(`/api/admin/commissions/${debt._id}/adjust`).set(auth(admin)).send({ amount: 16 });
    expect(sin.status).toBe(400);
    const ok = await request(app).post(`/api/admin/commissions/${debt._id}/adjust`).set(auth(admin))
      .send({ amount: 16.46, note: 'Una noche más' });
    expect(ok.status).toBe(200);
    const after = await Commission.findById(debt._id);
    expect(after.amount).toBe(16.46);
    expect(after.adjustments[0]).toMatchObject({ from: 12.35, to: 16.46, note: 'Una noche más' });
  });

  test('el dueno no puede registrar pagos; el admin si, y se reabre al momento', async () => {
    const debt = await Commission.findOne({ owner_id: host._id, status: 'open' });
    const own = await request(app).post('/api/admin/commissions/pay').set(auth(host)).send({ ids: [debt._id], method: 'cash' });
    expect(own.status).toBe(403);

    const pay = await request(app).post('/api/admin/commissions/pay').set(auth(admin))
      .send({ ids: [String(debt._id)], method: 'Transferencia', reference: 'ABC' });
    expect(pay.status).toBe(200);
    expect(pay.body.data.reopened).toBe(true);

    expect((await Commission.findById(debt._id))).toMatchObject({ status: 'paid', paid_method: 'Transferencia' });
    expect((await User.findById(host._id)).debt_suspended_at).toBeNull();
    expect((await Property.findById(property._id)).suspended).toBe(false);
    expect((await Property.findById(other._id))).toMatchObject({ suspended: true, suspension_reason: 'admin' });
  });

  test('un pago no puede mezclar deudas de dos duenos', async () => {
    const h1 = await makeUser('host');
    const h2 = await makeUser('host');
    await completedStay(h1, await makeProperty(h1));
    await completedStay(h2, await makeProperty(h2));
    await runCommissionJob();
    const ids = (await Commission.find({ owner_id: { $in: [h1._id, h2._id] } })).map((c) => String(c._id));
    const res = await request(app).post('/api/admin/commissions/pay').set(auth(admin)).send({ ids, method: 'cash' });
    expect(res.status).toBe(400);
  });
});

describe('sin recordatorios no hay suspension', () => {
  test('si el job estuvo parado, el dia 6 avisa y espera un dia antes de suspender', async () => {
    const host = await makeUser('host');
    await completedStay(host, await makeProperty(host));
    const t0 = new Date();
    await runCommissionJob(t0);
    // El job vuelve el dia 10: manda solo el aviso del dia 6 y no suspende todavia.
    await runAtDay(t0, 10);
    expect(callsFor(host)).toHaveLength(1);
    expect((await User.findById(host._id)).debt_suspended_at).toBeNull();
    await runAtDay(t0, 11.1);
    expect((await User.findById(host._id)).debt_suspended_at).toBeTruthy();
  });
});
