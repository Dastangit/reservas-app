// «No vino», «no se presento», marcas de duenos y panel del admin (paso 3c).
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
jest.mock('../middleware/rateLimiter', () => ({
  ...jest.requireActual('../middleware/rateLimiter'),
  apiLimiter: (req, res, next) => next(),
}));

const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const app = require('../app');
const AdminActionLog = require('../models/AdminActionLog');
const Booking = require('../models/Booking');
const Commission = require('../models/Commission');
const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const Fault = require('../models/Fault');
const Property = require('../models/Property');
const Review = require('../models/Review');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const { runBookingLifecycle } = require('../jobs/bookingLifecycle');
const { runCommissionJob } = require('../jobs/commissionCron');
const { marksFromFaults } = require('../utils/bookingRules');
const { recordFault } = require('../utils/faults');
const { claimWindow, runNoShowDeadlines } = require('../utils/noShow');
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
    tenant_id: tenant._id, email: `n-${role}${seq}@test.dev`, password_hash: 'password123', name: `${role} ${seq}`, role,
    phone: `+53555${String(10000 + seq)}`, phone_whatsapp: true, host_status: 'approved', organizer_status: 'approved', ...extra,
  });
};
const makeProperty = (host) => Property.create({
  tenant_id: tenant._id, host_id: host._id, name: 'Casa', type: 'casa_particular', description: 'd', location: { city: 'Habana' },
  max_guests: 4, price_per_night: 40, currency: 'EUR', status: 'active', services: demoServices(),
});
// Por defecto, una estancia en curso: entro anteayer y sale en 3 dias.
const makeStay = async (extra = {}) => {
  const host = extra.host || await makeUser('host');
  const tourist = extra.tourist || await makeUser('tourist');
  const property = extra.property || await makeProperty(host);
  const booking = await Booking.create({
    tenant_id: tenant._id, property_id: property._id, host_id: host._id, tourist_id: tourist._id,
    check_in: extra.check_in || ago(2 * DAY), check_out: extra.check_out || later(3 * DAY),
    num_nights: 5, num_guests: 2, booking_type: 'pre_booking', payment_option: 'full_payment',
    total_amount: 200, currency: 'EUR', tourist_data: { name: 'T', phone: '+5355512345' }, status: extra.status || 'approved',
  });
  return { host, tourist, property, booking, url: `/bookings/${booking._id}/no-show` };
};
const makeEvent = async (extra = {}) => {
  const organizer = extra.organizer || await makeUser('organizer');
  const tourist = await makeUser('tourist');
  const experience = await Experience.create({
    tenant_id: tenant._id, organizer_id: organizer._id, title: 'Concierto', description: 'd',
    location: { city: 'Habana', country: 'CU' }, timezone: 'America/Havana', date: extra.date || ago(3 * HOUR), duration_hours: 2,
    max_participants: 10, current_participants: 2, status: 'active', pricing: [{ audience: 'tourist', currency: 'USD', amount: 10 }],
  });
  const booking = await ExperienceBooking.create({
    tenant_id: tenant._id, experience_id: experience._id, organizer_id: organizer._id, tourist_id: tourist._id, num_spots: 2,
    payment_info: [{ audience: 'tourist', currency: 'USD', amount: 20, num_spots: 2 }],
    tourist_data: { name: 'T', phone: '+5355512345' }, status: 'approved', holds_spots: true,
  });
  return { organizer, tourist, experience, booking, url: `/experience-bookings/${booking._id}/no-show` };
};
const marksOf = async (user) => (await User.findById(user._id)).reliability.marks;
const decide = (service, booking, outcome, note = 'Visto con ambos') => post(admin, `/admin/cases/${service}/${booking._id}/resolve`, { outcome, note });
const fault = (user, kind, extra = {}) => recordFault({
  tenantId: tenant._id, userId: user._id, kind, service: 'stay', bookingId: new mongoose.Types.ObjectId(), ...extra,
});

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Fault.init();
  tenant = await Tenant.create({ name: 'Test', domain: 'elysioexperiences.com', admin_email: 'admin@test.dev' });
  admin = await makeUser('admin');
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});
beforeEach(() => jest.clearAllMocks());

describe('cuando se puede marcar', () => {
  test('desde el dia de llegada hasta 24 h tras la salida', () => {
    const w = claimWindow('stay', { check_in: new Date('2026-07-10'), check_out: new Date('2026-07-12') });
    expect(w.opens.toISOString()).toBe('2026-07-10T12:00:00.000Z');
    expect(w.closes.toISOString()).toBe('2026-07-13T00:00:00.000Z');
  });

  test('fuera de plazo, dos veces o por un extrano, no', async () => {
    const early = await makeStay({ check_in: later(2 * DAY), check_out: later(4 * DAY) });
    expect((await post(early.host, early.url)).body.code).toBe('case_window');
    const old = await makeStay({ check_in: ago(5 * DAY), check_out: ago(25 * HOUR) });
    expect((await post(old.tourist, old.url)).body.code).toBe('case_window');
    const now = await makeStay();
    expect((await post(await makeUser('host'), now.url)).status).toBe(404);
    const both = await Promise.all([post(now.host, now.url), post(now.tourist, now.url)]);
    expect(both.map((r) => r.status).sort()[0]).toBe(200);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
  });

  test('las acciones que ve cada parte coinciden con lo que se permite', async () => {
    const s = await makeStay();
    const actions = async (u, url) => (await get(u, url)).body.data.bookings.find((b) => b._id === String(s.booking._id)).actions;
    expect(await actions(s.host, '/bookings/host')).toMatchObject({ report: true, respond: false, owner_cancel: false });
    await post(s.host, s.url);
    expect(await actions(s.host, '/bookings/host')).toMatchObject({ report: false, respond: false });
    expect(await actions(s.tourist, '/bookings')).toMatchObject({ report: false, respond: true, appeal: false });
  });
});

describe('el dueno marca «no vino»', () => {
  test('el cliente lo reconoce: no presentado, una marca y noches libres', async () => {
    const s = await makeStay();
    expect((await post(s.host, s.url, { note: 'No llego' })).status).toBe(200);
    expect(notifyUser).toHaveBeenCalledWith(s.tourist._id, expect.anything());
    const res = await post(s.tourist, `${s.url}/respond`, { agree: true });
    expect(res.body.data).toMatchObject({ status: 'no_show', outcome: 'client_absent' });
    expect(await marksOf(s.tourist)).toBe(1);
    expect(await marksOf(s.host)).toBe(0);
    const dates = (await get(s.host, `/bookings/${s.booking._id}`)).body.data.booking;
    expect(dates.status).toBe('no_show');
    expect(dates.tourist_data.phone).toBeUndefined();
    // Las noches que quedaban se pueden volver a aceptar.
    const other = await makeStay({ host: s.host, property: s.property, check_in: later(DAY), status: 'pending_approval' });
    expect((await post(s.host, `/bookings/${other.booking._id}/approve`)).status).toBe(200);
  });

  test('si calla 72 h vale lo del dueno; reclama en 14 dias y decide el admin', async () => {
    const s = await makeStay({ check_out: ago(HOUR) });
    await post(s.host, s.url);
    await runNoShowDeadlines(later(71 * HOUR));
    expect((await Booking.findById(s.booking._id)).no_show.state).toBe('open');
    // El aviso y el recordatorio.
    expect(notifyUser.mock.calls.filter(([id]) => String(id) === String(s.tourist._id))).toHaveLength(2);
    await runNoShowDeadlines(later(73 * HOUR));
    let b = await Booking.findById(s.booking._id);
    expect(b.status).toBe('no_show');
    expect(b.no_show.resolved_by).toBe('silence');
    expect(await marksOf(s.tourist)).toBe(1);

    expect((await post(s.host, `${s.url}/appeal`)).body.code).toBe('case_not_allowed');
    expect((await post(s.tourist, `${s.url}/appeal`, { note: 'Si fui' })).status).toBe(200);
    expect((await post(s.tourist, `${s.url}/appeal`)).status).toBe(400);

    expect((await decide('stay', s.booking, 'served')).status).toBe(200);
    b = await Booking.findById(s.booking._id);
    expect(b.status).toBe('completed');
    expect(await marksOf(s.tourist)).toBe(0);
    // Al darse el servicio, nace el 10 %.
    await runCommissionJob(later(4 * DAY));
    expect(await Commission.countDocuments({ booking_id: b._id })).toBe(1);
  });

  test('pasados los 14 dias ya no se reclama', async () => {
    const s = await makeStay();
    await post(s.host, s.url);
    await runNoShowDeadlines(later(73 * HOUR));
    await Booking.updateOne({ _id: s.booking._id }, { $set: { 'no_show.appeal_until': ago(1) } });
    expect((await post(s.tourist, `${s.url}/appeal`)).body.code).toBe('appeal_closed');
  });

  test('si no coinciden, no se completa ni genera el 10 % hasta que decide el admin', async () => {
    const s = await makeStay({ check_out: ago(23 * HOUR) });
    await post(s.host, s.url);
    await post(s.tourist, `${s.url}/respond`, { agree: false, note: 'No habia nadie' });
    await Booking.updateOne({ _id: s.booking._id }, { $set: { check_out: ago(3 * DAY) } });
    await runBookingLifecycle();
    await runCommissionJob();
    expect((await Booking.findById(s.booking._id)).status).toBe('approved');
    expect((await post(s.host, `/bookings/${s.booking._id}/complete`)).status).toBe(400);
    expect((await get(admin, '/admin/pending-counts')).body.data.cases).toBe(1);

    const { cases } = (await get(admin, '/admin/cases')).body.data;
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ service: 'stay', title: 'Casa', no_show: { response_note: 'No habia nadie' } });
    expect((await decide('stay', s.booking, 'owner_absent', '')).status).toBe(400); // la nota es obligatoria
    expect((await decide('stay', s.booking, 'owner_absent')).status).toBe(200);
    expect(await marksOf(s.host)).toBe(1);
    expect(await marksOf(s.tourist)).toBe(0);
    await runCommissionJob();
    expect(await Commission.countDocuments({ booking_id: s.booking._id })).toBe(0);
    expect(await AdminActionLog.countDocuments({ action: 'resolve_no_show_case', target_id: s.booking._id })).toBe(1);
  });

  test('a los 3 «no vino» en 90 dias se avisa al admin', async () => {
    const host = await makeUser('host');
    const alerts = () => notifyAdmins.mock.calls.filter(([, m]) => m.title.includes('no vino'));
    for (let i = 0; i < 3; i += 1) {
      expect(alerts()).toHaveLength(0);
      const s = await makeStay({ host });
      await post(host, s.url);
    }
    expect(alerts()).toHaveLength(1);
  });
});

describe('el cliente marca «no se presento»', () => {
  test('evento: si el organizador calla, marca para el y sin 10 %; puede reclamar', async () => {
    const e = await makeEvent();
    expect((await post(e.tourist, e.url)).status).toBe(200);
    await runNoShowDeadlines(later(73 * HOUR));
    const b = await ExperienceBooking.findById(e.booking._id);
    expect(b).toMatchObject({ status: 'no_show', owner_no_show: true });
    expect(await marksOf(e.organizer)).toBe(1);
    expect((await post(e.organizer, `${e.url}/appeal`, { note: 'Estuve' })).status).toBe(200);
    expect((await decide('event', e.booking, 'owner_absent')).status).toBe(200);
    expect(await marksOf(e.organizer)).toBe(1); // la misma falta no suma dos veces
  });

  test('aunque el dueno ya la diera por completada, y oculta las resenas', async () => {
    const s = await makeStay({ status: 'completed' });
    await Review.create({
      tenant_id: tenant._id, booking_id: s.booking._id, property_id: s.property._id, reviewer_id: s.host._id, reviewer_role: 'host', rating: 1, text: 'x',
    });
    // Antes de cerrarse el plazo para marcar no nace la deuda.
    await runCommissionJob();
    expect(await Commission.countDocuments({ booking_id: s.booking._id })).toBe(0);
    expect((await post(s.host, s.url)).status).toBe(400);
    expect((await post(s.tourist, s.url)).status).toBe(200);
    expect((await post(s.host, `${s.url}/respond`, { agree: true })).body.data.status).toBe('no_show');
    expect((await Review.findOne({ booking_id: s.booking._id })).status).toBe('hidden');
    const review = await post(s.tourist, '/reviews', { booking_id: s.booking._id, rating: 1, text: 'x' });
    expect(review.status).toBe(404);
  });
});

describe('el dueno cancela una reserva aceptada', () => {
  test('con menos de 24 h, media marca; con tiempo, ninguna', async () => {
    const e = await makeEvent({ date: later(5 * HOUR) });
    const res = await post(e.organizer, `/experience-bookings/${e.booking._id}/owner-cancel`, { reason: 'Lluvia' });
    expect(res.body.data).toMatchObject({ status: 'cancelled', late_cancel: true });
    expect(await marksOf(e.organizer)).toBe(0.5);
    expect((await Experience.findById(e.experience._id)).current_participants).toBe(0);
    expect(await ExperienceBooking.findById(e.booking._id)).toMatchObject({ cancelled_by: 'organizer', cancellation_reason: 'Lluvia' });

    const s = await makeStay({ check_in: later(5 * DAY), check_out: later(6 * DAY) });
    expect((await post(s.tourist, `/bookings/${s.booking._id}/owner-cancel`)).status).toBe(403);
    expect((await post(s.host, `/bookings/${s.booking._id}/owner-cancel`)).body.data.late_cancel).toBe(false);
    expect(await marksOf(s.host)).toBe(0);
  });

  test('empezado el servicio ya no se cancela', async () => {
    const s = await makeStay();
    expect((await post(s.host, `/bookings/${s.booking._id}/owner-cancel`)).status).toBe(400);
  });
});

describe('marcas y panel del admin', () => {
  test('dueno con 2 marcas: anuncios ocultos, reapertura y nueva falta', async () => {
    const host = await makeUser('host');
    const property = await makeProperty(host);
    const listing = async () => Property.findById(property._id);
    await fault(host, 'owner_no_show');
    expect((await listing()).suspended).toBe(false);
    await fault(host, 'owner_no_show');
    expect(await listing()).toMatchObject({ suspended: true, suspension_reason: 'owner_marks' });
    const pending = await makeStay({ host, property, status: 'pending_approval', check_in: later(9 * DAY), check_out: later(10 * DAY) });
    expect((await post(host, `/bookings/${pending.booking._id}/approve`)).body.code).toBe('marks_suspended');
    expect((await get(host, '/users/standing')).body.data).toMatchObject({ marks: 2, marks_suspended_at: expect.any(String) });

    expect((await post(admin, `/admin/reputations/${host._id}/reopen`)).status).toBe(400); // sin nota
    expect((await post(admin, `/admin/reputations/${host._id}/reopen`, { note: 'Hablado' })).status).toBe(200);
    expect((await listing()).suspended).toBe(false);
    expect(await marksOf(host)).toBe(2);
    await fault(host, 'owner_late_cancel');
    expect((await listing()).suspended).toBe(true);
  });

  test('deuda y marcas a la vez: solo se muestran al resolver las dos', async () => {
    const host = await makeUser('host', { debt_suspended_at: ago(DAY) });
    const property = await makeProperty(host);
    await fault(host, 'owner_no_show');
    await fault(host, 'owner_no_show');
    const res = await post(admin, `/admin/reputations/${host._id}/reopen`, { note: 'Hablado' });
    expect(res.body.data.still_hidden).toBe(true);
    expect(await Property.findById(property._id)).toMatchObject({ suspended: true, suspension_reason: 'unpaid_commission' });
    await runCommissionJob(); // sin deudas vencidas, reabre
    expect((await Property.findById(property._id)).suspended).toBe(false);
  });

  test('quitar una marca: queda en el historial y reabre si baja de 2', async () => {
    const host = await makeUser('host');
    const property = await makeProperty(host);
    await fault(host, 'owner_no_show');
    await fault(host, 'owner_no_show');
    const { faults } = (await get(admin, `/admin/reputations/${host._id}/faults`)).body.data;
    expect(faults).toHaveLength(2);
    expect((await post(admin, `/admin/faults/${faults[0]._id}/remove`, { note: 'Error' })).status).toBe(200);
    expect((await post(admin, `/admin/faults/${faults[0]._id}/remove`, { note: 'Error' })).status).toBe(404);
    expect(await marksOf(host)).toBe(1);
    expect((await Property.findById(property._id)).suspended).toBe(false);
    expect(await Fault.countDocuments({ user_id: host._id })).toBe(2);
  });

  test('cliente con 2 marcas: quitar el limite, y vuelve con otra falta', async () => {
    const t = await makeUser('tourist');
    const level = async () => (await get(t, '/users/standing')).body.data.level;
    await fault(t, 'client_no_show');
    await fault(t, 'client_no_show');
    expect(await level()).toBe('limited');
    expect((await post(admin, `/admin/reputations/${t._id}/lift-limit`, { note: 'Hablado' })).status).toBe(200);
    expect(await level()).not.toBe('limited');
    await fault(t, 'client_late_cancel');
    expect(await level()).toBe('limited');
  });

  test('lista de reputacion: filtro con marcas, busqueda y solo admin', async () => {
    const h = await makeUser('host', { name: 'Zoraida Unica' });
    const names = async (q) => (await get(admin, `/admin/reputations?${q}`)).body.data.users.map((u) => u.name);
    expect(await names('q=zoraida')).toEqual(['Zoraida Unica']);
    expect(await names('q=zoraida&with_marks=1')).toEqual([]);
    await fault(h, 'owner_late_cancel');
    const res = await get(admin, '/admin/reputations?q=zoraida&with_marks=1&role=host');
    expect(res.body.data.users[0]).toMatchObject({ marks: 0.5, response: { rate: null }, marks_expire_at: expect.any(String) });
    expect((await get(h, '/admin/reputations')).status).toBe(403);
    expect((await get(h, '/admin/cases')).status).toBe(403);
  });

  test('un ano sin faltas borra las anteriores al recalcular', () => {
    const at = (d) => new Date(d);
    expect(marksFromFaults([{ amount: 1, at: at('2025-01-01') }, { amount: 0.5, at: at('2026-01-02') }]).marks).toBe(0.5);
    expect(marksFromFaults([{ amount: 1, at: at('2025-01-01') }, { amount: 0.5, at: at('2025-12-01') }]).marks).toBe(1.5);
    expect(marksFromFaults([])).toEqual({ marks: 0, last: null });
  });
});
