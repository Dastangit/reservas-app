// Tests de integracion: la app Express real contra una MongoDB en memoria
// (mongodb-memory-server). Nunca tocan la base de produccion.
// Las variables se fijan ANTES de cargar la app: dotenv no pisa las existentes.
process.env.SENTRY_DSN = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/never-used';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';

// La suite ronda las 100 peticiones por minuto desde la misma IP, el tope del
// limite general de la API (apiLimiter): con unos tests mas, cortaria los ultimos.
jest.mock('../middleware/rateLimiter', () => ({
  ...jest.requireActual('../middleware/rateLimiter'),
  apiLimiter: (req, res, next) => next(),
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
const Feedback = require('../models/Feedback');
const { demoServices } = require('../scripts/demoServices');

jest.setTimeout(60000);

let mongod;
let tenant;
let host;
let admin;
let property;
let seq = 0;

const tokenFor = (user) => jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '1h' });
// Punto GeoJSON ([lng, lat]) para el mapa de los formularios.
const pt = (lng, lat) => ({ type: 'Point', coordinates: [lng, lat] });
const auth = (user) => ({ Authorization: `Bearer ${tokenFor(user)}` });

const makeUser = (role, extra = {}) => {
  seq += 1;
  return User.create({
    tenant_id: tenant._id,
    email: `${role}${seq}@test.dev`,
    password_hash: 'password123',
    name: `${role} ${seq}`,
    role,
    phone: `+53555${String(10000 + seq)}`,
    phone_whatsapp: true,
    host_status: 'approved',
    organizer_status: 'approved',
    ...extra,
  });
};

const day = (offset) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

const bookingBody = (checkIn, checkOut, extra = {}) => ({
  property_id: String(property._id),
  check_in: checkIn,
  check_out: checkOut,
  num_guests: 2,
  booking_type: 'pre_booking',
  payment_option: 'full_payment',
  tourist_data: { name: 'T', email: 't@test.dev', phone: '+5355512345' },
  offer_accepted: true,
  ...extra,
});

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  tenant = await Tenant.create({ name: 'Test', domain: 'elysioexperiences.com', admin_email: 'admin@test.dev' });
  host = await makeUser('host');
  admin = await makeUser('admin');
  property = await Property.create({
    tenant_id: tenant._id,
    host_id: host._id,
    name: 'Casa Test',
    type: 'casa_particular',
    description: 'desc',
    location: { city: 'Habana' },
    max_guests: 4,
    price_per_night: 30,
    status: 'active',
    services: demoServices(), payment_methods: { methods: ['cash'] },
    amenities: ['Terraza'],
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

describe('auth', () => {
  test('organizador puede registrarse y queda pendiente sin sesion', async () => {
    const res = await request(app).post('/api/auth/register')
      .send({ email: 'org@test.dev', password: 'password123', name: 'Org', phone: '+5355500000', phone_whatsapp: true, role: 'organizer' });
    expect(res.status).toBe(201);
    expect(res.body.data.pending_approval).toBe(true);
    expect(res.body.data.token).toBeUndefined();
  });

  test('el telefono es obligatorio al registrarse, para cualquier rol', async () => {
    for (const role of ['tourist', 'host']) {
      const sin = await request(app).post('/api/auth/register')
        .send({ email: `sintel-${role}@test.dev`, password: 'password123', name: 'Sin tel', role });
      expect(sin.status).toBe(400);
      expect(sin.body.error).toMatch(/phone/i);
    }
    const local = await request(app).post('/api/auth/register')
      .send({ email: 'local@test.dev', password: 'password123', name: 'Local', phone: '55512345' });
    expect(local.status).toBe(400);

    const ok = await request(app).post('/api/auth/register')
      .send({ email: 'contel@test.dev', password: 'password123', name: 'Con tel', phone: '+53 555-12 345', phone_whatsapp: true });
    expect(ok.status).toBe(201);
    const user = await User.findOne({ email: 'contel@test.dev' });
    expect(user.phone).toBe('+5355512345');
    expect(user.phone_whatsapp).toBe(true);
  });

  test('anfitriones y organizadores deben dar un numero con WhatsApp', async () => {
    // Pocos registros: el limite por IP (10/h) es comun a toda la suite.
    const base = { password: 'password123', name: 'Wa', phone: '+5355500001' };
    const sin = await request(app).post('/api/auth/register').send({ ...base, email: 'sinwa@test.dev', role: 'organizer' });
    expect(sin.status).toBe(400);
    expect(sin.body.code).toBe('whatsapp_required');
    const aparte = await request(app).post('/api/auth/register')
      .send({ ...base, email: 'waaparte@test.dev', role: 'host', whatsapp_phone: '+34 600 000 000' });
    expect(aparte.status).toBe(201);
    expect((await User.findOne({ email: 'waaparte@test.dev' })).whatsapp_phone).toBe('+34600000000');
  });

  test('cuenta antigua sin WhatsApp: el login lo avisa y no publica hasta agregarlo', async () => {
    const host = await makeUser('host', { phone_whatsapp: false });
    const login = await request(app).post('/api/auth/login').send({ email: host.email, password: 'password123' });
    expect(login.body.data.whatsapp_missing).toBe(true);
    expect(login.body.data.phone_missing).toBe(false);
    const pub = await request(app).post('/api/properties').set(auth(host)).send({});
    expect(pub.status).toBe(400);
    expect(pub.body.code).toBe('whatsapp_required');

    const org = await makeUser('organizer', { phone_whatsapp: false });
    const exp = await request(app).post('/api/organizer/experiences').set(auth(org)).send({});
    expect(exp.body.code).toBe('whatsapp_required');

    // Un cambio de nombre no se bloquea; quitar el WhatsApp si.
    expect((await request(app).put('/api/users/profile').set(auth(host)).send({ name: 'Nuevo' })).status).toBe(200);
    const ok = await request(app).put('/api/users/profile').set(auth(host)).send({ whatsapp_phone: '+5355599999' });
    expect(ok.status).toBe(200);
    const quitar = await request(app).put('/api/users/profile').set(auth(host)).send({ whatsapp_phone: '', phone_whatsapp: false });
    expect(quitar.body.code).toBe('whatsapp_required');
    const tourist = await makeUser('tourist', { phone_whatsapp: false });
    const tl = await request(app).post('/api/auth/login').send({ email: tourist.email, password: 'password123' });
    expect(tl.body.data.whatsapp_missing).toBe(false);
  });

  test('el login avisa si a la cuenta le falta el telefono', async () => {
    const u = await makeUser('tourist', { phone: undefined });
    const res = await request(app).post('/api/auth/login').send({ email: u.email, password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.body.data.phone_missing).toBe(true);
  });

  test('el perfil no deja borrar el telefono ni guardarlo sin codigo de pais', async () => {
    const u = await makeUser('host');
    for (const phone of ['', '55512345']) {
      const res = await request(app).put('/api/users/profile').set(auth(u)).send({ phone });
      expect(res.status).toBe(400);
    }
    const bad = await request(app).put('/api/users/profile').set(auth(u)).send({ whatsapp_phone: '123' });
    expect(bad.status).toBe(400);
    const ok = await request(app).put('/api/users/profile').set(auth(u)).send({ phone: '+34 600 000 000', whatsapp_phone: '' });
    expect(ok.status).toBe(200);
    expect((await User.findById(u._id)).phone).toBe('+34600000000');
  });

  test('errores de validacion traen `error` legible', async () => {
    const res = await request(app).post('/api/auth/register').send({ email: 'x', password: '1', name: '' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/email/i);
  });

  test('login con password incorrecta no revela si la cuenta esta pendiente', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'org@test.dev', password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid credentials');
  });
});

describe('reservas de propiedades', () => {
  test('una solicitud pendiente no ocupa fechas; la aceptada si (y se puede entrar el dia que otra sale)', async () => {
    const [t1, t2, t3] = await Promise.all([makeUser('tourist'), makeUser('tourist'), makeUser('tourist')]);

    const first = await request(app).post('/api/bookings').set(auth(t1)).send(bookingBody(day(10), day(13)));
    expect(first.status).toBe(201);
    const second = await request(app).post('/api/bookings').set(auth(t2)).send(bookingBody(day(12), day(14)));
    expect(second.status).toBe(201);
    const again = await request(app).post('/api/bookings').set(auth(t2)).send(bookingBody(day(12), day(14)));
    expect(again.status).toBe(400);

    const ok = await request(app).post(`/api/bookings/${first.body.data.booking_id}/approve`).set(auth(host));
    expect(ok.status).toBe(200);
    expect(ok.body.data.auto_rejected).toBe(1);
    expect((await Booking.findById(second.body.data.booking_id)).status).toBe('rejected');

    const overlap = await request(app).post('/api/bookings').set(auth(t3)).send(bookingBody(day(12), day(14)));
    expect(overlap.status).toBe(400);
    const turnover = await request(app).post('/api/bookings').set(auth(t3)).send(bookingBody(day(13), day(15)));
    expect(turnover.status).toBe(201);

    // El calendario publico no muestra solicitudes; el del anfitrion si.
    const pub = await request(app).get(`/api/properties/${property._id}/availability/calendar?from=${day(9)}&to=${day(20)}`);
    expect(pub.body.data.bookings.map((b) => b.status)).toEqual(['approved']);
    const mine = await request(app).get(`/api/properties/${property._id}/availability/calendar?from=${day(9)}&to=${day(20)}`).set(auth(host));
    expect(mine.body.data.bookings.map((b) => b.status).sort()).toEqual(['approved', 'pending_approval']);
  });

  test('dos aceptaciones simultaneas de las mismas fechas: gana exactamente una', async () => {
    const [a, b] = await Promise.all([makeUser('tourist'), makeUser('tourist')]);
    const created = await Promise.all([
      request(app).post('/api/bookings').set(auth(a)).send(bookingBody(day(40), day(42))),
      request(app).post('/api/bookings').set(auth(b)).send(bookingBody(day(40), day(42))),
    ]);
    expect(created.map((r) => r.status)).toEqual([201, 201]);
    const results = await Promise.all([
      request(app).post(`/api/bookings/${created[0].body.data.booking_id}/approve`).set(auth(host)),
      request(app).post(`/api/bookings/${created[1].body.data.booking_id}/approve`).set(auth(admin)),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const alive = await Booking.countDocuments({ property_id: property._id, check_in: new Date(day(40)), status: 'approved' });
    expect(alive).toBe(1);
  });

  test('acepta solo el anfitrion de la propiedad, dentro de su plazo y sin deuda vencida', async () => {
    const t = await makeUser('tourist');
    const otherHost = await makeUser('host');
    const res = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(60), day(62)));
    const id = res.body.data.booking_id;
    // Faltan mas de 7 dias: 24 h para responder.
    const hours = (new Date(res.body.data.respond_by) - Date.now()) / 3600000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);

    expect((await request(app).post(`/api/bookings/${id}/approve`).set(auth(otherHost))).status).toBe(404);
    expect((await request(app).post(`/api/bookings/${id}/approve`).set(auth(t))).status).toBe(403);

    await User.updateOne({ _id: host._id }, { $set: { debt_suspended_at: new Date() } });
    const suspended = await request(app).post(`/api/bookings/${id}/approve`).set(auth(host));
    await User.updateOne({ _id: host._id }, { $set: { debt_suspended_at: null } });
    expect(suspended.body.code).toBe('debt_suspended');

    await Booking.updateOne({ _id: id }, { $set: { respond_by: new Date(Date.now() - 1000) } });
    const late = await request(app).post(`/api/bookings/${id}/approve`).set(auth(host));
    expect(late.body.code).toBe('request_expired');

    const { expirePendingRequests } = require('../jobs/approvalReminder');
    expect(await expirePendingRequests()).toBeGreaterThanOrEqual(1);
    expect((await Booking.findById(id)).status).toBe('expired');
  });

  test('el anfitrion rechaza y ve el nivel del cliente antes de aceptar', async () => {
    const t = await makeUser('tourist');
    const res = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(70), day(72)));
    const list = await request(app).get('/api/bookings/host').set(auth(host));
    const item = list.body.data.bookings.find((b) => b._id === res.body.data.booking_id);
    expect(item.tourist_standing).toMatchObject({ level: 'new', completed_services: 0, marks: 0 });
    expect(item.tourist_standing).not.toHaveProperty('limits');

    const no = await request(app).post(`/api/bookings/${res.body.data.booking_id}/reject`).set(auth(host)).send({ reason: 'x' });
    expect(no.status).toBe(200);
    expect((await Booking.findById(res.body.data.booking_id)).status).toBe('rejected');
  });

  test('«Tu cuenta»: el cliente ve su nivel, uso y caducidad de marcas; solo lo suyo', async () => {
    const fault = new Date(Date.now() - 10 * 24 * 3600000);
    const t = await makeUser('tourist', { reliability: { marks: 0.5, last_fault_at: fault } });
    await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(75), day(76)));
    const res = await request(app).get('/api/users/standing').set(auth(t));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      role: 'tourist', level: 'new', marks: 0.5, limits: { pending: 3, accepted: 2 }, used: { pending: 1, accepted: 0 },
    });
    expect(new Date(res.body.data.marks_expire_at).getTime()).toBe(fault.getTime() + 365 * 24 * 3600000);
    expect(res.body.data).not.toHaveProperty('response');
    expect((await request(app).get('/api/users/standing')).status).toBe(401);
  });

  test('«Tu cuenta» del anfitrion: tasa de respuesta y aviso al admin a las 3 caducadas seguidas', async () => {
    const { expiredStreak, alertIfUnresponsive } = require('../utils/ownerReputation');
    const h = await makeUser('host');
    const t = await makeUser('tourist');
    const ago = (n) => new Date(Date.now() - n * 24 * 3600000);
    const add = (status, by, changedAt) => Booking.create({
      tenant_id: h.tenant_id, property_id: property._id, tourist_id: t._id, host_id: h._id,
      check_in: day(200), check_out: day(201), num_nights: 1, num_guests: 1, booking_type: 'pre_booking',
      total_amount: 10, payment_option: 'full_payment', tourist_data: { phone: '+5355512345' },
      status, status_history: [{ status, changed_at: changedAt, changed_by: String(by) }],
    });
    const stats = async () => (await request(app).get('/api/users/standing').set(auth(h))).body.data.response;
    expect((await stats()).rate).toBeNull();

    await add('expired', 'system', ago(100)); // fuera de los 90 dias
    await add('expired', 'system', ago(20));
    await add('approved', h._id, ago(10)); // corta la racha
    await add('rejected', admin._id, ago(1)); // la resolvio el admin: no cuenta
    await add('rejected', 'system', ago(1));
    expect(await stats()).toMatchObject({ answered: 1, expired: 1, rate: 50 });

    await add('expired', 'system', ago(5));
    await add('expired', 'system', ago(4));
    expect(await alertIfUnresponsive(h._id, h.tenant_id)).toBe(false);
    await add('expired', 'system', ago(3));
    expect(await expiredStreak(h._id, h.tenant_id)).toBe(3);
    expect(await alertIfUnresponsive(h._id, h.tenant_id)).toBe(true);
    await add('expired', 'system', ago(2));
    expect(await alertIfUnresponsive(h._id, h.tenant_id)).toBe(false);
    await Booking.deleteMany({ host_id: h._id });
  });

  test('limites segun la reputacion: nuevo 3 solicitudes, con 2 marcas solo 1', async () => {
    const t = await makeUser('tourist');
    for (const n of [0, 1, 2]) {
      const r = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(80 + n * 3), day(81 + n * 3)));
      expect(r.status).toBe(201);
    }
    const fourth = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(95), day(96)));
    expect(fourth.status).toBe(429);
    expect(fourth.body.code).toBe('request_limit');

    const marked = await makeUser('tourist', { reliability: { marks: 2, last_fault_at: new Date() } });
    expect((await request(app).post('/api/bookings').set(auth(marked)).send(bookingBody(day(100), day(101)))).status).toBe(201);
    expect((await request(app).post('/api/bookings').set(auth(marked)).send(bookingBody(day(103), day(104)))).body.code).toBe('request_limit');

    // Las marcas de hace mas de un ano ya no cuentan.
    const old = await makeUser('tourist', { reliability: { marks: 3, last_fault_at: new Date(Date.now() - 400 * 86400000) } });
    expect((await request(app).post('/api/bookings').set(auth(old)).send(bookingBody(day(106), day(107)))).status).toBe(201);
    expect((await request(app).post('/api/bookings').set(auth(old)).send(bookingBody(day(109), day(110)))).status).toBe(201);
  });

  test('ya no voy: cancelar una reserva aceptada libera las fechas; con menos de 24 h es media marca', async () => {
    const t = await makeUser('tourist');
    const mk = (checkIn) => Booking.create({
      tenant_id: tenant._id, property_id: property._id, tourist_id: t._id, host_id: host._id,
      check_in: checkIn, check_out: new Date(checkIn.getTime() + 2 * 86400000), num_nights: 2, num_guests: 1,
      booking_type: 'pre_booking', total_amount: 60, payment_option: 'full_payment',
      tourist_data: { phone: '+5355512345' }, status: 'approved',
    });
    const far = await mk(new Date(day(120)));
    const r1 = await request(app).post(`/api/bookings/${far._id}/cancel`).set(auth(t));
    expect(r1.body.data).toMatchObject({ status: 'cancelled', late_cancel: false });
    expect((await User.findById(t._id)).reliability.marks).toBe(0);

    const soon = await mk(new Date(Date.now() + 3 * 3600000));
    const r2 = await request(app).post(`/api/bookings/${soon._id}/cancel`).set(auth(t));
    expect(r2.body.data.late_cancel).toBe(true);
    const u = await User.findById(t._id);
    expect(u.reliability.marks).toBe(0.5);
    expect(u.reliability.last_fault_at).toBeInstanceOf(Date);
  });

  test('bloquear fechas rechaza las solicitudes pendientes que caen dentro', async () => {
    const t = await makeUser('tourist');
    const res = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(130), day(132)));
    const block = await request(app).post(`/api/properties/${property._id}/availability/block`).set(auth(host))
      .send({ start_date: day(131), end_date: day(133) });
    expect(block.status).toBe(201);
    expect(block.body.data.auto_rejected).toBe(1);
    expect((await Booking.findById(res.body.data.booking_id)).status).toBe('rejected');
  });

  test('la reserva nace como solicitud pendiente de aprobacion, sin tarifa', async () => {
    const t = await makeUser('tourist');
    const res = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(50), day(52)));
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('pending_approval');
    expect(res.body.data).not.toHaveProperty('fee_amount');
    const saved = await Booking.findById(res.body.data.booking_id).lean();
    expect(saved.status).toBe('pending_approval');
    expect(saved).not.toHaveProperty('fee_amount');
    expect(saved).not.toHaveProperty('hold_expires_at');
  });

  test('maximo 3 solicitudes pendientes por turista', async () => {
    const t = await makeUser('tourist');
    for (let i = 0; i < 3; i += 1) {
      const r = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(60 + i * 3), day(61 + i * 3)));
      expect(r.status).toBe(201);
    }
    const fourth = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(80), day(81)));
    expect(fourth.status).toBe(429);
  });

  test('propiedad suspendida no se puede reservar ni aparece en busqueda', async () => {
    const suspended = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Suspendida', type: 'hostel', description: 'd',
      location: { city: 'Trinidad' }, max_guests: 2, price_per_night: 10, status: 'active', suspended: true,
    });
    const t = await makeUser('tourist');
    const res = await request(app).post('/api/bookings').set(auth(t))
      .send({ ...bookingBody(day(90), day(91)), property_id: String(suspended._id) });
    expect(res.status).toBe(404);

    const search = await request(app).get('/api/search?city=Trinidad');
    expect(search.body.data.results.map((p) => p.name)).not.toContain('Suspendida');
  });

  test('busqueda con fechas excluye reservadas y bloqueadas, con total correcto', async () => {
    const blocked = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Bloqueada', type: 'hostel', description: 'd',
      location: { city: 'Vinales' }, max_guests: 2, price_per_night: 10, status: 'active',
      blocked_dates: [{ start_date: new Date(day(100)), end_date: new Date(day(105)) }],
    });
    await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Libre', type: 'hostel', description: 'd',
      location: { city: 'Vinales' }, max_guests: 2, price_per_night: 10, status: 'active',
    });
    const res = await request(app).get(`/api/search?city=Vinales&check_in=${day(101)}&check_out=${day(103)}`);
    expect(res.body.data.results.map((p) => p.name)).toEqual(['Libre']);
    expect(res.body.data.total_count).toBe(1);
    expect(blocked).toBeTruthy();
  });

  test('reservar exige aceptar lo que incluye y guarda una copia de la oferta', async () => {
    const t = await makeUser('tourist');
    const noAccept = await request(app).post('/api/bookings').set(auth(t))
      .send(bookingBody(day(500), day(502), { offer_accepted: undefined }));
    expect(noAccept.status).toBe(400);
    expect(noAccept.body.error).toMatch(/includes/);

    const ok = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(500), day(502)));
    expect(ok.status).toBe(201);
    const saved = await Booking.findById(ok.body.data.booking_id);
    expect(saved.offer_accepted_at).toBeInstanceOf(Date);
    expect(saved.offer_snapshot.amenities).toEqual(['Terraza']);
    expect(saved.offer_snapshot.services.items.find((i) => i.key === 'wifi').status).toBe('included');
    expect(saved.offer_snapshot.services.air_conditioning.schedule).toMatchObject({ mode: 'hours', from: '20:00' });
  });

  test('el admin puede completar una reserva aprobada tras el check-in', async () => {
    const t = await makeUser('tourist');
    const booking = await Booking.create({
      tenant_id: tenant._id, property_id: property._id, tourist_id: t._id, host_id: host._id,
      check_in: new Date(day(-3)), check_out: new Date(day(-1)), num_nights: 2, num_guests: 1,
      booking_type: 'pre_booking', total_amount: 60, payment_option: 'full_payment',
      tourist_data: { phone: '+5355512345' }, status: 'approved',
    });
    const res = await request(app).post(`/api/bookings/${booking._id}/complete`).set(auth(admin));
    expect(res.status).toBe(200);
    expect((await Booking.findById(booking._id)).status).toBe('completed');
  });
});

describe('propiedades', () => {
  test('acepta los tipos de alojamiento nuevos y rechaza los desconocidos', async () => {
    const h = await makeUser('host');
    const body = (type) => ({
      name: `Tipo ${type}`, type, description: 'd', max_guests: 2, price_per_night: 50,
      location: { city: 'Madrid', country: 'ES', neighborhood: 'Sol', geo: pt(-3.7038, 40.4168) }, services: demoServices(), payment_methods: { methods: ['cash'] },
    });
    for (const type of ['apartment', 'villa', 'private_room', 'hotel']) {
      const res = await request(app).post('/api/properties').set(auth(h)).send(body(type));
      expect(res.status).toBe(201);
    }
    const bad = await request(app).post('/api/properties').set(auth(h)).send(body('castle'));
    expect(bad.status).toBe(400);
  });

  test('un anfitrion sin telefono no puede publicar hasta agregarlo', async () => {
    const h = await makeUser('host', { phone: undefined });
    const res = await request(app).post('/api/properties').set(auth(h)).send({
      name: 'Sin tel', type: 'apartment', description: 'd', max_guests: 2, price_per_night: 50,
      location: { city: 'Madrid', country: 'ES', neighborhood: 'Sol', geo: pt(-3.7038, 40.4168) }, services: demoServices(), payment_methods: { methods: ['cash'] },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('phone_required');
  });

  test('publicar exige pais y la busqueda filtra por pais', async () => {
    const h = await makeUser('host');
    const base = {
      name: 'Casa Global', type: 'casa_particular', description: 'd', max_guests: 2, price_per_night: 40,
      services: demoServices(), payment_methods: { methods: ['cash'] },
    };
    const noCountry = await request(app).post('/api/properties').set(auth(h)).send({ ...base, location: { city: 'Cancun', neighborhood: 'Centro', geo: pt(-86.85, 21.16) } });
    expect(noCountry.status).toBe(400);
    const ok = await request(app).post('/api/properties').set(auth(h)).send({ ...base, location: { city: 'Cancun', country: 'mx', neighborhood: 'Centro', geo: pt(-86.85, 21.16) } });
    expect(ok.status).toBe(201);

    const created = await Property.findOne({ name: 'Casa Global' });
    expect(created.location.country).toBe('MX');
    await Property.updateOne({ _id: created._id }, { status: 'active' });

    const mx = await request(app).get('/api/properties?country=MX');
    expect(mx.body.data.properties.map((p) => p.name)).toContain('Casa Global');
    const es = await request(app).get('/api/properties?country=ES');
    expect(es.body.data.properties.map((p) => p.name)).not.toContain('Casa Global');
  });

  test('publicar exige contestar cada servicio, aunque sea "no tiene"', async () => {
    const h = await makeUser('host');
    const base = {
      name: 'Casa Servicios', type: 'house', description: 'd', max_guests: 2, price_per_night: 40,
      location: { city: 'Lima', country: 'PE', neighborhood: 'Miraflores', geo: pt(-77.04, -12.05) },
    };
    const none = await request(app).post('/api/properties').set(auth(h)).send(base);
    expect(none.status).toBe(400);
    const partial = demoServices();
    partial.items.pop();
    const missing = await request(app).post('/api/properties').set(auth(h)).send({ ...base, services: partial });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/city_guide/);

    const ok = await request(app).post('/api/properties').set(auth(h))
      .send({ ...base, services: demoServices(), payment_methods: { methods: ['cash'] }, amenities: ['Piscina', ' ', 'Piscina'] });
    expect(ok.status).toBe(201);
    const saved = await Property.findById(ok.body.data.property_id);
    expect(saved.services.items).toHaveLength(10);
    expect(saved.amenities).toEqual(['Piscina']);
  });

  test('el admin no aprueba una propiedad sin servicios, punto en el mapa ni barrio', async () => {
    const legacy = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Sin servicios', type: 'hostel', description: 'd',
      location: { city: 'X', country: 'MX' }, max_guests: 2, price_per_night: 10,
    });
    const denied = await request(app).post(`/api/admin/properties/${legacy._id}/approve`).set(auth(admin));
    expect(denied.status).toBe(400);

    await Property.updateOne({ _id: legacy._id }, { services: demoServices() });
    const noMap = await request(app).post(`/api/admin/properties/${legacy._id}/approve`).set(auth(admin));
    expect(noMap.status).toBe(400);
    expect(noMap.body.error).toMatch(/map/);

    await Property.updateOne({ _id: legacy._id }, { 'location.geo': pt(-99.13, 19.43) });
    const noNeighborhood = await request(app).post(`/api/admin/properties/${legacy._id}/approve`).set(auth(admin));
    expect(noNeighborhood.status).toBe(400);
    expect(noNeighborhood.body.error).toMatch(/neighborhood/);

    await Property.updateOne({ _id: legacy._id }, { 'location.neighborhood': 'Roma' });
    const noPayment = await request(app).post(`/api/admin/properties/${legacy._id}/approve`).set(auth(admin));
    expect(noPayment.status).toBe(400);
    expect(noPayment.body.error).toMatch(/payment method/);

    await Property.updateOne({ _id: legacy._id }, { payment_methods: { methods: ['cash'] } });
    const ok = await request(app).post(`/api/admin/properties/${legacy._id}/approve`).set(auth(admin));
    expect(ok.status).toBe(200);
  });

  test('empeorar la oferta marca revision y avisa a las reservas futuras; mejorarla no', async () => {
    const offered = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Casa Oferta', type: 'house', description: 'd',
      location: { city: 'Quito', country: 'EC' }, max_guests: 2, price_per_night: 25, status: 'active',
      services: demoServices(), payment_methods: { methods: ['cash'] }, amenities: ['Piscina'],
    });
    const t = await makeUser('tourist');
    const mk = (offset, status) => Booking.create({
      tenant_id: tenant._id, property_id: offered._id, tourist_id: t._id, host_id: host._id,
      check_in: new Date(day(offset)), check_out: new Date(day(offset + 2)), num_nights: 2, num_guests: 1,
      booking_type: 'pre_booking', total_amount: 50, payment_option: 'full_payment',
      tourist_data: { phone: '+5355512345' }, status,
    });
    const future = await mk(30, 'approved');
    const past = await mk(-10, 'completed');

    const better = await request(app).put(`/api/properties/${offered._id}`).set(auth(host))
      .send({ services: demoServices({ items: { laundry: 'included' } }) });
    expect(better.status).toBe(200);
    expect(better.body.data.property.changes_pending_review).toBe(true);
    expect((await Booking.findById(future._id)).offer_changed_at).toBeUndefined();

    const worse = await request(app).put(`/api/properties/${offered._id}`).set(auth(host))
      .send({ services: demoServices({ items: { laundry: 'included', wifi: 'unavailable' } }), amenities: [] });
    expect(worse.status).toBe(200);
    const flagged = await Booking.findById(future._id);
    expect(flagged.offer_changed_at).toBeInstanceOf(Date);
    expect(flagged.offer_changes).toEqual(expect.arrayContaining(['items.wifi', 'amenities']));
    expect((await Booking.findById(past._id)).offer_changed_at).toBeUndefined();
  });

  test('una propiedad no publicada da 404 al publico pero no a su host', async () => {
    const pending = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Pendiente', type: 'hostel', description: 'd',
      location: { city: 'X' }, max_guests: 2, price_per_night: 10, admin_notes: 'nota interna',
    });
    expect((await request(app).get(`/api/properties/${pending._id}`)).status).toBe(404);
    const own = await request(app).get(`/api/properties/${pending._id}`).set(auth(host));
    expect(own.status).toBe(200);
    expect(own.body.data.property.admin_notes).toBe('nota interna');
  });

  test('no se puede guardar el public_id de una imagen ajena', async () => {
    const res = await request(app).put(`/api/properties/${property._id}`).set(auth(host)).send({
      images: [{ url: `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME || 'x'}/a.jpg`, public_id: 'reservas-app/uploads/otro-usuario/a' }],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.property.images[0].public_id).toBeUndefined();
    expect(res.body.data.property.changes_pending_review).toBe(true);
  });
});

describe('excursiones', () => {
  let organizer;
  let experience;

  beforeAll(async () => {
    organizer = await makeUser('organizer');
    experience = await Experience.create({
      tenant_id: tenant._id, organizer_id: organizer._id, title: 'Tour', description: 'd',
      location: { city: 'Habana' }, date: new Date(Date.now() + 10 * 24 * 3600 * 1000),
      max_participants: 5, pricing: [{ audience: 'tourist', currency: 'USD', amount: 20 }], status: 'active',
    });
  });

  test('cancelar dos veces a la vez solo libera los cupos una vez', async () => {
    const t = await makeUser('tourist');
    const book = await request(app).post(`/api/experiences/${experience._id}/book`).set(auth(t)).send({
      payment_info: [{ audience: 'tourist', currency: 'USD', num_spots: 2 }],
      tourist_data: { phone: '+5355512345' },
    });
    expect(book.status).toBe(201);
    expect((await Experience.findById(experience._id)).current_participants).toBe(0);

    const id = book.body.data.booking_id;
    const ok = await request(app).post(`/api/organizer/experience-bookings/${id}/approve`).set(auth(organizer));
    expect(ok.status).toBe(200);
    expect((await Experience.findById(experience._id)).current_participants).toBe(2);
    await Promise.all([
      request(app).post(`/api/experience-bookings/${id}/cancel`).set(auth(t)),
      request(app).post(`/api/experience-bookings/${id}/cancel`).set(auth(t)),
    ]);
    expect((await Experience.findById(experience._id)).current_participants).toBe(0);
    expect((await ExperienceBooking.findById(id)).status).toBe('cancelled');
  });

  describe('solicitudes que acepta el organizador', () => {
    const ExperienceWaitlist = require('../models/ExperienceWaitlist');
    const { runHoldExpiry } = require('../jobs/holdExpiry');
    const HOUR = 3600 * 1000;
    const event = (extra = {}) => Experience.create({
      tenant_id: tenant._id, organizer_id: organizer._id, title: 'Fiesta', description: 'd',
      location: { city: 'Habana' }, date: new Date(Date.now() + 10 * 24 * HOUR),
      max_participants: 3, pricing: [{ audience: 'tourist', currency: 'USD', amount: 20 }], status: 'active', ...extra,
    });
    const bookBody = (n) => ({
      payment_info: [{ audience: 'tourist', currency: 'USD', num_spots: n }],
      tourist_data: { name: 'Ana', email: 'ana@test.dev', phone: '+5355512345' },
    });
    const ask = async (exp, t, n = 1) => request(app).post(`/api/experiences/${exp._id}/book`).set(auth(t)).send(bookBody(n));
    const answer = (id, action, who = organizer) => request(app)
      .post(`/api/organizer/experience-bookings/${id}/${action}`).set(auth(who)).send({});
    const spots = async (exp) => (await Experience.findById(exp._id)).current_participants;

    test('la pendiente no ocupa plaza; al llenarse, se rechazan las que ya no caben', async () => {
      const exp = await event();
      const [a, b, c] = [await makeUser('tourist'), await makeUser('tourist'), await makeUser('tourist')];
      const ra = await ask(exp, a, 2);
      const rb = await ask(exp, b, 2);
      const rc = await ask(exp, c, 1);
      expect([ra.status, rb.status, rc.status]).toEqual([201, 201, 201]);
      expect(await spots(exp)).toBe(0);

      const ok = await answer(ra.body.data.booking_id, 'approve');
      expect(ok.body.data.auto_rejected).toBe(1);
      expect(await spots(exp)).toBe(2);
      expect(await ExperienceBooking.findById(rb.body.data.booking_id)).toMatchObject({ status: 'rejected' });
      expect(await ExperienceBooking.findById(rc.body.data.booking_id)).toMatchObject({ status: 'pending_approval' });

      // Rechazar una pendiente no libera plazas que nunca tuvo.
      expect((await answer(rc.body.data.booking_id, 'reject')).status).toBe(200);
      expect(await spots(exp)).toBe(2);
      expect((await ask(exp, c, 2)).body.error).toBe('NOT_ENOUGH_SPOTS');
    });

    test('aceptar dos a la vez nunca sobrevende', async () => {
      const exp = await event();
      const ids = [];
      for (let i = 0; i < 2; i += 1) ids.push((await ask(exp, await makeUser('tourist'), 2)).body.data.booking_id);
      const res = await Promise.all(ids.map((id) => answer(id, 'approve')));
      expect(res.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await spots(exp)).toBe(2);
    });

    test('solo su organizador, dentro del plazo y sin un 10 % vencido; el admin puede ayudar', async () => {
      const exp = await event({ max_participants: 10 });
      const id = (await ask(exp, await makeUser('tourist'))).body.data.booking_id;
      expect((await answer(id, 'approve', await makeUser('organizer'))).status).toBe(404);
      expect((await answer(id, 'approve', await makeUser('tourist'))).status).toBe(403);

      await User.updateOne({ _id: organizer._id }, { debt_suspended_at: new Date() });
      expect((await answer(id, 'approve')).body.code).toBe('debt_suspended');
      await User.updateOne({ _id: organizer._id }, { $unset: { debt_suspended_at: 1 } });

      await ExperienceBooking.updateOne({ _id: id }, { respond_by: new Date(Date.now() - 1000) });
      expect((await answer(id, 'approve')).body.code).toBe('request_expired');
      const byAdmin = await request(app).post(`/api/admin/experience-bookings/${id}/approve`).set(auth(admin)).send({});
      expect(byAdmin.status).toBe(200);
    });

    test('el contacto se ve en los dos sentidos solo tras aceptar', async () => {
      const exp = await event();
      const t = await makeUser('tourist');
      const id = (await ask(exp, t)).body.data.booking_id;
      const asOrganizer = async () => (await request(app).get('/api/organizer/experience-bookings').set(auth(organizer)))
        .body.data.bookings.find((b) => b._id === id);
      const asTourist = async () => (await request(app).get('/api/experience-bookings').set(auth(t))).body.data.bookings[0];
      const detail = async (who) => (await request(app).get(`/api/experience-bookings/${id}`).set(auth(who))).body.data.booking;

      const before = await asOrganizer();
      expect(before.tourist_standing).toMatchObject({ level: 'new' });
      expect(before.tourist_standing).not.toHaveProperty('limits');
      expect(before.tourist_data.phone).toBeUndefined();
      expect(before.tourist_data.email).toBeUndefined();
      const detailBefore = await detail(organizer);
      expect(detailBefore.tourist_data.phone).toBeUndefined();
      expect(detailBefore.tourist_id.email).toBeUndefined();
      expect((await asTourist()).organizer_id.email).toBeUndefined();
      expect((await detail(t)).organizer_id.email).toBeUndefined();

      await answer(id, 'approve');
      expect((await asOrganizer()).tourist_data.phone).toBe('+5355512345');
      expect((await asTourist()).organizer_id).toMatchObject({ email: organizer.email, whatsapp: organizer.phone });
    });

    test('los limites cuentan juntos alojamientos y eventos', async () => {
      const exp = await event({ max_participants: 10 });
      const t = await makeUser('tourist');
      expect((await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(200), day(202)))).status).toBe(201);
      expect((await ask(exp, t)).status).toBe(201);
      const third = await ask(exp, t);
      expect(third.status).toBe(201);
      expect((await ask(exp, t)).body.code).toBe('request_limit');
      const stay = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(210), day(212)));
      expect(stay.body.code).toBe('request_limit');

      expect((await answer(third.body.data.booking_id, 'approve')).status).toBe(200);
      const { used } = (await request(app).get('/api/users/standing').set(auth(t))).body.data;
      expect(used).toEqual({ pending: 2, accepted: 1 });
    });

    test('cancelar tarde una aceptada es media marca; empezado el evento ya no se cancela', async () => {
      const exp = await event({ date: new Date(Date.now() + 5 * HOUR) });
      const t = await makeUser('tourist');
      const cancel = (id) => request(app).post(`/api/experience-bookings/${id}/cancel`).set(auth(t));
      const pending = (await ask(exp, t)).body.data.booking_id;
      expect((await cancel(pending)).body.data.late_cancel).toBe(false);

      const accepted = (await ask(exp, t)).body.data.booking_id;
      await answer(accepted, 'approve');
      expect((await cancel(accepted)).body.data.late_cancel).toBe(true);
      expect((await User.findById(t._id)).reliability.marks).toBe(0.5);
      expect(await spots(exp)).toBe(0);

      const started = (await ask(exp, t)).body.data.booking_id;
      await answer(started, 'approve');
      await Experience.updateOne({ _id: exp._id }, { date: new Date(Date.now() - HOUR) });
      expect((await cancel(started)).status).toBe(400);
    });

    test('caduca sin tocar plazas, baja la tasa de respuesta y recuerda 48 h antes una sola vez', async () => {
      const org = await makeUser('organizer');
      const exp = await event({ organizer_id: org._id, date: new Date(Date.now() + 30 * HOUR) });
      const t = await makeUser('tourist');
      const kept = (await ask(exp, t)).body.data.booking_id;
      expect((await answer(kept, 'approve', org)).status).toBe(200);
      const lost = (await ask(exp, t)).body.data;
      // Faltan 30 h: el plazo es de 6 h.
      expect(Math.round((new Date(lost.respond_by) - Date.now()) / HOUR)).toBe(6);
      await ExperienceBooking.updateOne({ _id: lost.booking_id }, { respond_by: new Date(Date.now() - 1000) });

      await runHoldExpiry();
      expect((await ExperienceBooking.findById(lost.booking_id)).status).toBe('expired');
      expect(await spots(exp)).toBe(1);
      const first = (await ExperienceBooking.findById(kept)).reminder_sent_at;
      expect(first).toBeInstanceOf(Date);
      await runHoldExpiry();
      expect((await ExperienceBooking.findById(kept)).reminder_sent_at).toEqual(first);

      const { response } = (await request(app).get('/api/users/standing').set(auth(org))).body.data;
      expect(response).toMatchObject({ answered: 1, expired: 1, pending: 0, rate: 50 });
    });

    test('lista de espera: la plaza liberada se aparta, se muestra y se conserva al reclamarla', async () => {
      const exp = await event({ max_participants: 1 });
      const [first, second] = [await makeUser('tourist'), await makeUser('tourist')];
      const id = (await ask(exp, first)).body.data.booking_id;
      await answer(id, 'approve');
      const wait = await request(app).post(`/api/experiences/${exp._id}/waitlist`).set(auth(second)).send({ num_spots_requested: 1 });
      expect(wait.status).toBe(201);

      await request(app).post(`/api/experience-bookings/${id}/cancel`).set(auth(first));
      expect(await spots(exp)).toBe(1);
      const { claims } = (await request(app).get('/api/experience-bookings').set(auth(second))).body.data;
      expect(claims).toHaveLength(1);
      expect(claims[0].num_spots_requested).toBe(1);

      const claim = await request(app).post(`/api/experiences/${exp._id}/waitlist/${claims[0]._id}/claim`)
        .set(auth(second)).send(bookBody(1));
      expect(claim.status).toBe(201);
      expect(await spots(exp)).toBe(1);
      expect((await answer(claim.body.data.booking_id, 'approve')).status).toBe(200);
      expect(await spots(exp)).toBe(1);
      expect((await ExperienceWaitlist.findById(claims[0]._id)).status).toBe('claimed');

      // Rechazar una reclamada si devuelve su plaza.
      const third = await makeUser('tourist');
      await request(app).post(`/api/experiences/${exp._id}/waitlist`).set(auth(third)).send({ num_spots_requested: 1 });
      await request(app).post(`/api/experience-bookings/${claim.body.data.booking_id}/cancel`).set(auth(second));
      const next = await ExperienceWaitlist.findOne({ experience_id: exp._id, tourist_id: third._id });
      const c3 = await request(app).post(`/api/experiences/${exp._id}/waitlist/${next._id}/claim`).set(auth(third)).send(bookBody(1));
      expect((await answer(c3.body.data.booking_id, 'reject')).status).toBe(200);
      expect(await spots(exp)).toBe(0);
    });
  });

  test('la lista de espera rechaza cupos negativos', async () => {
    const t = await makeUser('tourist');
    const res = await request(app).post(`/api/experiences/${experience._id}/waitlist`).set(auth(t))
      .send({ num_spots_requested: -50 });
    expect(res.status).toBe(400);
  });

  const experienceBody = (extra = {}) => ({
    title: 'Hora', description: 'd', location: { city: 'Habana', country: 'cu', geo: pt(-82.36, 23.13) }, timezone: 'America/Havana',
    max_participants: 3, pricing: [{ audience: 'tourist', currency: 'USD', amount: 10 }], date: '2027-01-15T09:00',
    payment_methods: { methods: ['cash'] }, ...extra,
  });

  test('una excursion creada a las 09:00 se guarda como 09:00 de su zona horaria', async () => {
    const res = await request(app).post('/api/organizer/experiences').set(auth(organizer)).send(experienceBody());
    expect(res.status).toBe(201);
    const saved = await Experience.findById(res.body.data.experience_id);
    expect(saved.date.toISOString()).toBe('2027-01-15T14:00:00.000Z');
    expect(saved.location.country).toBe('CU');

    const madrid = await request(app).post('/api/organizer/experiences').set(auth(organizer)).send(experienceBody({
      location: { city: 'Madrid', country: 'ES', geo: pt(-3.7038, 40.4168) }, timezone: 'Europe/Madrid',
    }));
    expect(madrid.status).toBe(201);
    expect((await Experience.findById(madrid.body.data.experience_id)).date.toISOString()).toBe('2027-01-15T08:00:00.000Z');
  });

  test('el precio admite cualquier moneda ISO (y USDT) pero no codigos inventados', async () => {
    const mx = await request(app).post('/api/organizer/experiences').set(auth(organizer)).send(experienceBody({
      location: { city: 'Oaxaca', country: 'MX', geo: pt(-96.72, 17.06) }, timezone: 'America/Mexico_City',
      pricing: [{ audience: 'tourist', currency: 'mxn', amount: 450 }, { audience: 'local', currency: 'USDT', amount: 20 }],
    }));
    expect(mx.status).toBe(201);
    const saved = await Experience.findById(mx.body.data.experience_id);
    expect(saved.pricing.map((p) => p.currency)).toEqual(['MXN', 'USDT']);

    const fake = await request(app).post('/api/organizer/experiences').set(auth(organizer)).send(experienceBody({
      pricing: [{ audience: 'tourist', currency: 'XYZ', amount: 10 }],
    }));
    expect(fake.status).toBe(400);
  });

  test('se reserva en la moneda de la excursion aunque llegue en minusculas', async () => {
    const cop = await Experience.create({
      tenant_id: tenant._id, organizer_id: organizer._id, title: 'Tour COP', description: 'd',
      location: { city: 'Cartagena', country: 'CO' }, date: new Date(Date.now() + 10 * 24 * 3600 * 1000),
      max_participants: 5, pricing: [{ audience: 'tourist', currency: 'COP', amount: 80000 }], status: 'active',
    });
    const t = await makeUser('tourist');
    const res = await request(app).post(`/api/experiences/${cop._id}/book`).set(auth(t)).send({
      payment_info: [{ audience: 'tourist', currency: 'cop', num_spots: 2 }],
      tourist_data: { phone: '+5355512345' },
    });
    expect(res.status).toBe(201);
    const booking = await ExperienceBooking.findById(res.body.data.booking_id);
    expect(booking.payment_info[0]).toMatchObject({ currency: 'COP', amount: 160000 });
  });

  test('dos excursiones de fecha unica a la misma hora se pueden publicar', async () => {
    const other = await makeUser('organizer');
    const body = experienceBody({ date: '2027-03-01T10:00' });
    const first = await request(app).post('/api/organizer/experiences').set(auth(organizer)).send(body);
    const second = await request(app).post('/api/organizer/experiences').set(auth(other)).send(body);
    expect([first.status, second.status]).toEqual([201, 201]);
  });

  test('crear una excursion exige pais y zona horaria validos', async () => {
    const noCountry = await request(app).post('/api/organizer/experiences').set(auth(organizer))
      .send(experienceBody({ location: { city: 'Habana', geo: pt(-82.36, 23.13) } }));
    expect(noCountry.status).toBe(400);
    const badZone = await request(app).post('/api/organizer/experiences').set(auth(organizer))
      .send(experienceBody({ timezone: 'Marte/Olympus' }));
    expect(badZone.status).toBe(400);
    const badCountry = await request(app).post('/api/organizer/experiences').set(auth(organizer))
      .send(experienceBody({ location: { city: 'X', country: 'ZZ', geo: pt(-82.36, 23.13) } }));
    expect(badCountry.status).toBe(400);
  });

  test('editar solo la fecha usa la zona horaria que ya tenia la excursion', async () => {
    const created = await request(app).post('/api/organizer/experiences').set(auth(organizer)).send(experienceBody({
      location: { city: 'CDMX', country: 'MX', geo: pt(-99.13, 19.43) }, timezone: 'America/Mexico_City',
    }));
    const id = created.body.data.experience_id;
    const res = await request(app).put(`/api/organizer/experiences/${id}`).set(auth(organizer)).send({ date: '2027-02-10T10:00' });
    expect(res.status).toBe(200);
    expect((await Experience.findById(id)).date.toISOString()).toBe('2027-02-10T16:00:00.000Z');
  });

  test('el organizador lista sus series con el numero de ocurrencias, y solo las suyas', async () => {
    const create = await request(app).post('/api/organizer/recurrences').set(auth(organizer)).send({
      title: 'Serie', description: 'd', location: { city: 'Madrid', country: 'ES', geo: pt(-3.7038, 40.4168) }, timezone: 'Europe/Madrid', max_participants: 3,
      pricing: [{ audience: 'tourist', currency: 'USD', amount: 10 }],
      payment_methods: { methods: ['bizum', 'cash'] },
      recurrence: { start_date: day(1), days_of_week: [0, 1, 2, 3, 4, 5, 6], time_of_day: '09:00' },
    });
    expect(create.status).toBe(201);

    const res = await request(app).get('/api/organizer/recurrences').set(auth(organizer));
    expect(res.status).toBe(200);
    const serie = res.body.data.recurrences.find((r) => r._id === create.body.data.recurrence_id);
    expect(serie.occurrences_generated).toBe(create.body.data.occurrences_generated);
    expect(serie.occurrences_generated).toBeGreaterThan(0);

    // Las ocurrencias heredan la zona y caen a las 09:00 de Madrid (08:00 o 07:00 UTC segun el horario).
    const occurrences = await Experience.find({ recurrence_id: serie._id });
    expect(occurrences.every((o) => o.timezone === 'Europe/Madrid')).toBe(true);
    expect(occurrences.every((o) => o.payment_methods.methods.join() === 'cash,bizum')).toBe(true);
    const madridHour = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(d));
    expect(occurrences.every((o) => madridHour(o.date) === 9)).toBe(true);

    const other = await makeUser('organizer');
    const otherRes = await request(app).get('/api/organizer/recurrences').set(auth(other));
    expect(otherRes.body.data.recurrences).toHaveLength(0);
  });
});

describe('direccion exacta y zona aproximada', () => {
  const { distanceMeters } = require('../utils/geo');
  const exact = pt(-75.5144, 10.4236);
  const hidden = (location) => {
    expect(location.address).toBeUndefined();
    expect(location.geo).toBeUndefined();
    expect(location.approx.type).toBe('Point');
  };

  let h;
  let id;
  beforeAll(async () => {
    h = await makeUser('host');
    const res = await request(app).post('/api/properties').set(auth(h)).send({
      name: 'Casa Privada', type: 'house', description: 'd', max_guests: 2, price_per_night: 40,
      services: demoServices(), payment_methods: { methods: ['cash'] },
      // approx enviado por el cliente: se ignora, lo calcula el servidor.
      location: {
        city: 'Cartagena', country: 'CO', neighborhood: 'Centro', address: 'Calle 1 #2-3', geo: exact, approx: exact,
      },
    });
    expect(res.status).toBe(201);
    id = res.body.data.property_id;
    await Property.updateOne({ _id: id }, { status: 'active' });
  });

  test('la zona aproximada queda a 150-300 m del punto exacto', async () => {
    const saved = await Property.findById(id).lean();
    expect(saved.location.geo.coordinates).toEqual(exact.coordinates);
    const d = distanceMeters(saved.location.geo, saved.location.approx);
    expect(d).toBeGreaterThanOrEqual(149);
    expect(d).toBeLessThanOrEqual(301);
  });

  test('el publico no ve la direccion ni el punto exacto; el dueno si', async () => {
    const list = await request(app).get('/api/properties?country=CO');
    hidden(list.body.data.properties.find((p) => p._id === id).location);
    const search = await request(app).get('/api/search?city=Cartagena');
    hidden(search.body.data.results.find((p) => p._id === id).location);
    const detail = await request(app).get(`/api/properties/${id}`);
    hidden(detail.body.data.property.location);
    const otherTourist = await makeUser('tourist');
    hidden((await request(app).get(`/api/properties/${id}`).set(auth(otherTourist))).body.data.property.location);

    const own = await request(app).get(`/api/properties/${id}`).set(auth(h));
    expect(own.body.data.property.location).toMatchObject({ address: 'Calle 1 #2-3', geo: exact });
  });

  test('publicar o cambiar la ubicacion exige el barrio', async () => {
    const res = await request(app).post('/api/properties').set(auth(h)).send({
      name: 'Sin barrio', type: 'house', description: 'd', max_guests: 2, price_per_night: 40,
      services: demoServices(), payment_methods: { methods: ['cash'] }, location: { city: 'Cartagena', country: 'CO', neighborhood: ' ', geo: exact },
    });
    expect(res.status).toBe(400);
    const edit = await request(app).put(`/api/properties/${id}`).set(auth(h))
      .send({ location: { city: 'Cartagena', country: 'CO', geo: exact } });
    expect(edit.status).toBe(400);
    const priceOnly = await request(app).put(`/api/properties/${id}`).set(auth(h)).send({ price_per_night: 41 });
    expect(priceOnly.status).toBe(200);
  });

  test('editar sin mover el punto conserva la zona; moverlo la recalcula', async () => {
    const before = (await Property.findById(id).lean()).location.approx;
    const same = await request(app).put(`/api/properties/${id}`).set(auth(h))
      .send({ location: { city: 'Cartagena', country: 'CO', address: 'Calle 1 #2-3', neighborhood: 'Getsemani' } });
    expect(same.status).toBe(200);
    const kept = (await Property.findById(id).lean()).location;
    expect(kept.geo.coordinates).toEqual(exact.coordinates);
    expect(kept.approx).toEqual(before);

    const moved = pt(-75.55, 10.40);
    await request(app).put(`/api/properties/${id}`).set(auth(h))
      .send({ location: { city: 'Cartagena', country: 'CO', neighborhood: 'Manga', geo: moved } });
    const after = (await Property.findById(id).lean()).location;
    expect(after.approx).not.toEqual(before);
    expect(distanceMeters(moved, after.approx)).toBeLessThanOrEqual(301);

    const bad = await request(app).put(`/api/properties/${id}`).set(auth(h))
      .send({ location: { city: 'Cartagena', country: 'CO', neighborhood: 'Manga', geo: pt(-200, 10) } });
    expect(bad.status).toBe(400);
    await request(app).put(`/api/properties/${id}`).set(auth(h))
      .send({ location: { city: 'Cartagena', country: 'CO', neighborhood: 'Centro', address: 'Calle 1 #2-3', geo: exact } });
  });

  test('el turista recibe la direccion solo con la reserva aprobada', async () => {
    const t = await makeUser('tourist');
    const booking = await Booking.create({
      tenant_id: tenant._id, property_id: id, tourist_id: t._id, host_id: h._id,
      check_in: new Date(day(600)), check_out: new Date(day(602)), num_nights: 2, num_guests: 1,
      booking_type: 'pre_booking', total_amount: 80, payment_option: 'full_payment',
      tourist_data: { phone: '+5355512345' }, status: 'pending_approval',
    });
    const mine = async () => (await request(app).get('/api/bookings').set(auth(t))).body.data.bookings
      .find((b) => b._id === String(booking._id)).property_id.location;
    const one = async () => (await request(app).get(`/api/bookings/${booking._id}`).set(auth(t)))
      .body.data.booking.property_id.location;

    hidden(await mine());
    hidden(await one());
    const forHost = await request(app).get(`/api/bookings/${booking._id}`).set(auth(h));
    expect(forHost.body.data.booking.property_id.location.address).toBe('Calle 1 #2-3');

    await Booking.updateOne({ _id: booking._id }, { status: 'approved' });
    expect(await mine()).toMatchObject({ address: 'Calle 1 #2-3', geo: exact });
    expect(await one()).toMatchObject({ address: 'Calle 1 #2-3', geo: exact });
  });
});

describe('buscador de direcciones', () => {
  const { resetForTests } = require('../utils/nominatim');
  const nominatimItem = {
    lat: '19.4326', lon: '-99.1332', display_name: 'Zocalo, Ciudad de Mexico, Mexico',
    address: { road: 'Plaza de la Constitucion', house_number: '1', suburb: 'Centro', city: 'Ciudad de Mexico', country_code: 'mx' },
  };
  let fetchSpy;
  beforeEach(() => {
    resetForTests();
    fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => [nominatimItem] });
  });
  afterEach(() => fetchSpy.mockRestore());

  test('devuelve el punto y los datos del lugar, con User-Agent propio y en cache', async () => {
    const h = await makeUser('host');
    const res = await request(app).get('/api/geo/search?q=Zocalo&country=MX&lang=es').set(auth(h));
    expect(res.status).toBe(200);
    expect(res.body.data.results[0]).toMatchObject({
      geo: pt(-99.1332, 19.4326), address: 'Plaza de la Constitucion 1', neighborhood: 'Centro',
      city: 'Ciudad de Mexico', country: 'MX',
    });
    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toMatch(/countrycodes=mx/);
    expect(url).toMatch(/accept-language=es/);
    expect(options.headers['User-Agent']).toMatch(/^ElysioExperiences\//);

    await request(app).get('/api/geo/search?q=zocalo&country=MX&lang=es').set(auth(h));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('solo para quien publica, y con una busqueda de al menos 3 letras', async () => {
    const t = await makeUser('tourist');
    expect((await request(app).get('/api/geo/search?q=Zocalo').set(auth(t))).status).toBe(403);
    expect((await request(app).get('/api/geo/search?q=Zocalo')).status).toBe(401);
    const h = await makeUser('host');
    expect((await request(app).get('/api/geo/search?q=ab').set(auth(h))).status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('si Nominatim falla responde 502 sin romper', async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 503 });
    const h = await makeUser('host');
    const res = await request(app).get('/api/geo/search?q=Calle falsa').set(auth(h));
    expect(res.status).toBe(502);
  });
});

describe('lugares de interes', () => {
  const Place = require('../models/Place');
  const PlaceArea = require('../models/PlaceArea');
  const { resetForTests, toPlace } = require('../utils/overpass');
  const { refreshPlaceAreas } = require('../jobs/placeImport');
  const { walkingDistance } = require('../controllers/placeController');

  // Respuesta de Overpass armada alrededor del centro que se le pide, porque
  // la zona aproximada (el centro) se elige al azar.
  const overpassAround = (body) => {
    const [, , lat, lng] = body.get('data').match(/around:(\d+),([-\d.]+),([-\d.]+)/).map(Number);
    // Los ids de OpenStreetMap son unicos en el mundo: cada zona, los suyos.
    const base = Math.abs(Math.round(lat * 100)) * 100;
    return {
      elements: [
        { type: 'node', id: base + 1, lat: lat + 0.002, lon: lng, tags: { amenity: 'restaurant', name: 'Taqueria', opening_hours: 'Mo-Su 09:00-22:00' } },
        { type: 'way', id: base + 2, center: { lat: lat + 0.004, lon: lng }, tags: { tourism: 'museum', name: 'Museo' } },
        { type: 'node', id: base + 3, lat: lat + 0.001, lon: lng, tags: { amenity: 'restaurant' } },
        { type: 'node', id: base + 4, lat, lon: lng + 0.001, tags: { amenity: 'atm' } },
        { type: 'node', id: base + 5, lat, lon: lng + 0.003, tags: { amenity: 'restaurant', tourism: 'attraction', name: 'Famoso' } },
        { type: 'node', id: base + 6, lat: lat + 0.015, lon: lng, tags: { amenity: 'cafe', name: 'Lejos' } },
        { type: 'node', id: base + 1, lat: lat + 0.002, lon: lng, tags: { amenity: 'restaurant', name: 'Taqueria' } },
        { type: 'node', id: base + 7, lat, lon: lng, tags: { shop: 'supermarket', name: 'Super' } },
      ],
    };
  };
  const overpassOk = (url, options) => Promise.resolve({ ok: true, json: async () => overpassAround(options.body) });

  const waitFor = async (check) => {
    for (let i = 0; i < 100; i += 1) {
      if (await check()) return;
      await new Promise((resolve) => { setTimeout(resolve, 30); });
    }
    throw new Error('waitFor: timeout');
  };
  const areaDone = (id) => waitFor(async () => (await PlaceArea.findById(id))?.status !== 'pending');

  let fetchSpy;
  let h;
  let propertyId;
  beforeAll(async () => {
    h = await makeUser('host');
    // Otras pruebas aprueban anuncios en Ciudad de Mexico y su importacion falla
    // (Overpass apunta a ninguna parte): se empieza sin zonas.
    await waitFor(async () => !(await PlaceArea.exists({ status: 'pending' })));
    await PlaceArea.deleteMany({});
    await Place.deleteMany({});
  });
  beforeEach(() => {
    resetForTests();
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(overpassOk);
  });
  afterEach(() => fetchSpy.mockRestore());

  const publish = async (name, geo, city = 'Ciudad de Mexico', country = 'MX') => {
    const res = await request(app).post('/api/properties').set(auth(h)).send({
      name, type: 'apartment', description: 'd', max_guests: 2, price_per_night: 40,
      services: demoServices(), payment_methods: { methods: ['cash'] }, location: {
        city, country, neighborhood: 'Centro', geo,
      },
    });
    expect(res.status).toBe(201);
    return res.body.data.property_id;
  };

  test('clasifica los lugares de OpenStreetMap', () => {
    expect(toPlace({ type: 'node', id: 9, lat: 1, lon: 2, tags: { amenity: 'restaurant', tourism: 'attraction', name: 'X' } }).type).toBe('restaurant');
    expect(toPlace({ type: 'node', id: 9, lat: 1, lon: 2, tags: { historic: 'castle', name: 'Morro' } }).type).toBe('monument');
    expect(toPlace({ type: 'node', id: 9, lat: 1, lon: 2, tags: { shop: 'barber', name: 'B' } }).type).toBe('barber');
    expect(toPlace({ type: 'node', id: 9, lat: 1, lon: 2, tags: { amenity: 'pharmacy' } })).toBeNull();
    expect(walkingDistance(300)).toEqual({ walk_m: 400, walk_min: 5 });
    expect(walkingDistance(10)).toEqual({ walk_m: 50, walk_min: 1 });
    expect(walkingDistance(1000)).toEqual({ walk_m: 1300, walk_min: 16 });
  });

  test('al aprobar un alojamiento se importan los lugares de su zona', async () => {
    propertyId = await publish('Depto Zocalo', pt(-99.1332, 19.4326));
    const res = await request(app).post(`/api/admin/properties/${propertyId}/approve`).set(auth(admin));
    expect(res.status).toBe(200);

    await waitFor(async () => (await PlaceArea.findOne({ tenant_id: tenant._id, status: 'done' })));
    const area = await PlaceArea.findOne({ tenant_id: tenant._id, status: 'done' });
    const property = await Property.findById(propertyId).lean();
    expect(area.center.coordinates).toEqual(property.location.approx.coordinates);
    expect(area.city).toBe('Ciudad de Mexico');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, options] = fetchSpy.mock.calls[0];
    expect(options.method).toBe('POST');
    expect(options.headers['User-Agent']).toMatch(/^ElysioExperiences\//);
    expect(options.body.get('data')).toMatch(/around:2000,/);

    const places = await Place.find({ tenant_id: tenant._id }).lean();
    expect(places.map((p) => p.name).sort()).toEqual([undefined, 'Famoso', 'Lejos', 'Museo', 'Taqueria'].sort());
    expect(places.find((p) => p.name === 'Famoso').type).toBe('restaurant');
    expect(places.find((p) => p.type === 'money')).toMatchObject({ type: 'money', source: 'osm', country: 'MX' });
    expect('name' in places.find((p) => p.type === 'money')).toBe(false);
  });

  test('la ficha recibe los lugares a 1 km, con distancia a pie redondeada', async () => {
    const res = await request(app).get(`/api/places/near?property=${propertyId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.pending).toBe(false);
    const { places } = res.body.data;
    expect(places.map((p) => p.name || p.type)).toEqual(['money', 'Taqueria', 'Famoso', 'Museo']);
    for (const p of places) {
      expect(p.walk_m % 50).toBe(0);
      expect(p.walk_min).toBeGreaterThan(0);
      expect(p.distance).toBeUndefined();
      expect(p.tenant_id).toBeUndefined();
    }
    expect(places[1]).toMatchObject({ walk_m: 300, walk_min: 4, opening_hours: 'Mo-Su 09:00-22:00' });
  });

  test('otro anuncio de la misma zona no vuelve a consultar Overpass', async () => {
    const other = await publish('Depto Vecino', pt(-99.1340, 19.4330));
    await request(app).post(`/api/admin/properties/${other}/approve`).set(auth(admin));
    const res = await request(app).get(`/api/places/near?property=${other}`);
    expect(res.body.data.places.length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await PlaceArea.countDocuments({ tenant_id: tenant._id })).toBe(1);
  });

  test('el admin oculta y corrige; reimportar no pisa lo corregido', async () => {
    const taqueria = await Place.findOne({ tenant_id: tenant._id, name: 'Taqueria' });
    const museo = await Place.findOne({ tenant_id: tenant._id, name: 'Museo' });
    const hide = await request(app).put(`/api/admin/places/${museo._id}`).set(auth(admin)).send({ hidden: true });
    expect(hide.status).toBe(200);
    expect(hide.body.data.place.admin_edited).toBe(false);
    const fix = await request(app).put(`/api/admin/places/${taqueria._id}`).set(auth(admin))
      .send({ name: 'Taqueria El Paisa', note: 'Cierra los lunes' });
    expect(fix.body.data.place.admin_edited).toBe(true);

    const area = await PlaceArea.findOne({ tenant_id: tenant._id });
    const again = await request(app).post(`/api/admin/place-areas/${area._id}/import`).set(auth(admin));
    expect(again.status).toBe(200);
    expect((await Place.findById(taqueria._id)).name).toBe('Taqueria El Paisa');
    expect((await Place.findById(museo._id)).hidden).toBe(true);

    const near = (await request(app).get(`/api/places/near?property=${propertyId}`)).body.data.places;
    expect(near.map((p) => p.name)).not.toContain('Museo');
    expect(near.find((p) => p._id === String(taqueria._id))).toMatchObject({ name: 'Taqueria El Paisa', note: 'Cierra los lunes' });

    // Los de OpenStreetMap se ocultan, no se borran (volverian al reimportar).
    expect((await request(app).delete(`/api/admin/places/${museo._id}`).set(auth(admin))).status).toBe(400);
  });

  test('el admin anade un lugar que OpenStreetMap no tiene', async () => {
    const property = await Property.findById(propertyId).lean();
    const [lng, lat] = property.location.approx.coordinates;
    const bad = await request(app).post('/api/admin/places').set(auth(admin)).send({ name: 'X', type: 'cafe' });
    expect(bad.status).toBe(400);
    const res = await request(app).post('/api/admin/places').set(auth(admin))
      .send({ name: 'Cafe de la esquina', type: 'cafe', geo: pt(lng, lat + 0.0005), city: 'Ciudad de Mexico', country: 'mx' });
    expect(res.status).toBe(201);
    expect(res.body.data.place).toMatchObject({ source: 'admin', country: 'MX', hidden: false });
    const near = (await request(app).get(`/api/places/near?property=${propertyId}`)).body.data.places;
    expect(near[0].name).toBe('Cafe de la esquina');

    const list = await request(app).get('/api/admin/places?type=cafe').set(auth(admin));
    expect(list.body.data.places.map((p) => p.name).sort()).toEqual(['Cafe de la esquina', 'Lejos']);
    expect(list.body.data.areas).toHaveLength(1);

    expect((await request(app).delete(`/api/admin/places/${res.body.data.place._id}`).set(auth(admin))).status).toBe(200);
    const t = await makeUser('tourist');
    expect((await request(app).get('/api/admin/places').set(auth(t))).status).toBe(403);
  });

  test('como mucho 6 lugares de cada tipo, los mas cercanos', async () => {
    const property = await Property.findById(propertyId).lean();
    const [lng, lat] = property.location.approx.coordinates;
    const extra = await Place.insertMany(Array.from({ length: 8 }, (_, i) => ({
      tenant_id: tenant._id, name: `Bar ${i}`, type: 'bar', geo: pt(lng, lat + 0.0002 * (i + 1)), source: 'admin',
    })));
    const near = (await request(app).get(`/api/places/near?property=${propertyId}`)).body.data.places;
    const bars = near.filter((p) => p.type === 'bar').map((p) => p.name);
    expect(bars).toEqual(['Bar 0', 'Bar 1', 'Bar 2', 'Bar 3', 'Bar 4', 'Bar 5']);
    expect(near.map((p) => p.name)).toContain('Taqueria El Paisa');
    await Place.deleteMany({ _id: { $in: extra.map((p) => p._id) } });
  });

  test('solo por anuncio publicado, nunca por coordenadas sueltas', async () => {
    expect((await request(app).get('/api/places/near')).status).toBe(400);
    expect((await request(app).get('/api/places/near?lat=19.4&lng=-99.1')).status).toBe(400);
    const pending = await publish('Sin aprobar', pt(-99.2, 19.5));
    expect((await request(app).get(`/api/places/near?property=${pending}`)).status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('un anuncio sin zona la importa al pedirla; si Overpass falla, se reintenta', async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 504 });
    const id = await publish('Casa Lima', pt(-77.0428, -12.0464), 'Lima', 'PE');
    await Property.updateOne({ _id: id }, { status: 'active' });

    const first = await request(app).get(`/api/places/near?property=${id}`);
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({ places: [], pending: true, unavailable: false });
    const area = await PlaceArea.findOne({ city: 'Lima' });
    await areaDone(area._id);
    expect(await PlaceArea.findById(area._id)).toMatchObject({ status: 'failed', attempts: 1 });

    // Otra visita no dispara otra consulta: espera al cron.
    const second = await request(app).get(`/api/places/near?property=${id}`);
    expect(second.body.data).toMatchObject({ pending: false, unavailable: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockImplementation(overpassOk);
    expect(await refreshPlaceAreas()).toBe(0); // menos de 1 h desde el fallo
    // Agotados los reintentos rapidos, sigue con uno al dia.
    await PlaceArea.collection.updateOne({ _id: area._id }, { $set: { attempts: 5, updated_at: new Date(Date.now() - 2 * 3600e3) } });
    expect(await refreshPlaceAreas()).toBe(0);
    await PlaceArea.collection.updateOne({ _id: area._id }, { $set: { updated_at: new Date(Date.now() - 25 * 3600e3) } });
    expect(await refreshPlaceAreas()).toBe(1);

    const after = await request(app).get(`/api/places/near?property=${id}`);
    expect(after.body.data).toMatchObject({ pending: false, unavailable: false });
    expect(after.body.data.places.length).toBe(4);
  });

  test('las excursiones usan su punto de encuentro', async () => {
    const org = await makeUser('organizer');
    const exp = await Experience.create({
      tenant_id: tenant._id, organizer_id: org._id, title: 'Tour Bogota', description: 'd',
      location: { city: 'Bogota', country: 'CO', geo: pt(-74.0721, 4.711) },
      date: new Date(Date.now() + 7 * 864e5), timezone: 'America/Bogota', max_participants: 10,
      pricing: [{ audience: 'tourist', currency: 'COP', amount: 20000 }], status: 'pending_approval', payment_methods: { methods: ['nequi'] },
    });
    expect((await request(app).get(`/api/places/near?experience=${exp._id}`)).status).toBe(404);
    await request(app).post(`/api/admin/experiences/${exp._id}/approve`).set(auth(admin));
    const area = await waitFor(async () => PlaceArea.findOne({ city: 'Bogota', status: 'done' }))
      .then(() => PlaceArea.findOne({ city: 'Bogota' }));
    expect(area.center.coordinates).toEqual([-74.0721, 4.711]);
    const res = await request(app).get(`/api/places/near?experience=${exp._id}`);
    expect(res.body.data.places.map((p) => p.name || p.type)).toEqual(['money', 'Taqueria', 'Famoso', 'Museo']);
  });
});

describe('sesion', () => {
  test('dos renovaciones seguidas dan tokens distintos y el viejo queda revocado', async () => {
    const u = await makeUser('tourist');
    const login = await request(app).post('/api/auth/login').send({ email: u.email, password: 'password123' });
    expect(login.status).toBe(200);
    const first = login.body.data.refresh_token;

    const r1 = await request(app).post('/api/auth/refresh').send({ refresh_token: first });
    expect(r1.status).toBe(200);
    const second = r1.body.data.refresh_token;
    expect(second).not.toBe(first);

    const r2 = await request(app).post('/api/auth/refresh').send({ refresh_token: second });
    expect(r2.status).toBe(200);
    expect(r2.body.data.refresh_token).not.toBe(second);

    const reused = await request(app).post('/api/auth/refresh').send({ refresh_token: first });
    expect(reused.status).toBe(401);
  });
});

describe('IP del cliente detras de Vercel', () => {
  const { clientIp } = require('../utils/clientIp');
  const fakeReq = (headers, ip = '10.0.0.9') => ({ ip, headers });
  const prev = process.env.PROXY_SECRET;
  afterAll(() => { process.env.PROXY_SECRET = prev; });

  test('con el secreto correcto usa la IP que puso Vercel, no lo que escribio el cliente', () => {
    process.env.PROXY_SECRET = 'secreto-de-prueba';
    expect(clientIp(fakeReq({ 'x-elysio-proxy': 'secreto-de-prueba', 'x-forwarded-for': '203.0.113.7, 76.76.21.1' }))).toBe('203.0.113.7');
    // Un cliente que mete su propia cabecera queda a la izquierda y se ignora.
    expect(clientIp(fakeReq({ 'x-elysio-proxy': 'secreto-de-prueba', 'x-forwarded-for': '1.1.1.1, 203.0.113.7, 76.76.21.1' }))).toBe('203.0.113.7');
  });

  test('con el secreto correcto prefiere x-elysio-client-ip del middleware de Vercel', () => {
    process.env.PROXY_SECRET = 'secreto-de-prueba';
    const xff = '1.1.1.1, 64.252.1.2, 76.76.21.1';
    expect(clientIp(fakeReq({ 'x-elysio-proxy': 'secreto-de-prueba', 'x-elysio-client-ip': '203.0.113.7', 'x-forwarded-for': xff }))).toBe('203.0.113.7');
    expect(clientIp(fakeReq({ 'x-elysio-proxy': 'secreto-de-prueba', 'x-elysio-client-ip': '2001:db8::1' }))).toBe('2001:db8::1');
    // Un valor que no es IP se ignora y se cae a x-forwarded-for.
    expect(clientIp(fakeReq({ 'x-elysio-proxy': 'secreto-de-prueba', 'x-elysio-client-ip': 'basura', 'x-forwarded-for': xff }))).toBe('64.252.1.2');
    // Sin el secreto, la cabecera no vale nada.
    expect(clientIp(fakeReq({ 'x-elysio-proxy': 'otro', 'x-elysio-client-ip': '203.0.113.7' }))).toBe('10.0.0.9');
  });

  test('sin secreto, con uno equivocado o sin configurar usa req.ip', () => {
    process.env.PROXY_SECRET = 'secreto-de-prueba';
    expect(clientIp(fakeReq({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }))).toBe('10.0.0.9');
    expect(clientIp(fakeReq({ 'x-elysio-proxy': 'otro', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }))).toBe('10.0.0.9');
    process.env.PROXY_SECRET = '';
    expect(clientIp(fakeReq({ 'x-elysio-proxy': '', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }))).toBe('10.0.0.9');
  });
});

describe('feedback', () => {
  test('el admin lista y responde el feedback en /api/feedback', async () => {
    const t = await makeUser('tourist');
    const sent = await request(app).post('/api/feedback').set(auth(t)).send({ message: 'Hola', category: 'other' });
    expect(sent.status).toBe(201);

    const list = await request(app).get('/api/feedback').set(auth(admin));
    expect(list.status).toBe(200);
    const item = list.body.data.feedback.find((f) => f.message === 'Hola');
    expect(item).toBeDefined();

    const reply = await request(app).post(`/api/feedback/${item._id}/respond`).set(auth(admin)).send({ response: 'Gracias' });
    expect(reply.status).toBe(200);

    const denied = await request(app).get('/api/feedback').set(auth(t));
    expect(denied.status).toBe(403);
  });

  test('un reclamo va sobre una reserva propia y el admin la ve con lo ofrecido', async () => {
    const t = await makeUser('tourist');
    const other = await makeUser('tourist');
    const booking = await Booking.create({
      tenant_id: tenant._id, property_id: property._id, tourist_id: t._id, host_id: host._id,
      check_in: new Date(day(520)), check_out: new Date(day(522)), num_nights: 2, num_guests: 1,
      booking_type: 'pre_booking', total_amount: 60, payment_option: 'full_payment',
      tourist_data: { phone: '+5355512345' }, status: 'approved',
      offer_snapshot: { services: demoServices(), amenities: ['Terraza'] },
    });

    const noBooking = await request(app).post('/api/feedback').set(auth(t))
      .send({ category: 'complaint', message: 'No habia wifi' });
    expect(noBooking.status).toBe(400);
    const notMine = await request(app).post('/api/feedback').set(auth(other))
      .send({ category: 'complaint', booking_id: String(booking._id), message: 'No habia wifi' });
    expect(notMine.status).toBe(404);

    const sent = await request(app).post('/api/feedback').set(auth(t))
      .send({ category: 'complaint', booking_id: String(booking._id), message: 'No habia wifi' });
    expect(sent.status).toBe(201);
    expect((await Feedback.findById(sent.body.data.feedback_id)).category).toBe('complaint');

    const list = await request(app).get('/api/feedback?category=complaint').set(auth(admin));
    const item = list.body.data.feedback.find((f) => f.message === 'No habia wifi');
    expect(item.booking_id.property_id.name).toBe('Casa Test');
    expect(item.booking_id.offer_snapshot.services.items).toHaveLength(10);
  });
});

describe('health', () => {
  test('responde ok con la base conectada', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.db).toBe('connected');
  });
});

describe('bloqueo por propiedad', () => {
  test('cinco aceptaciones simultaneas de las mismas fechas: exactamente una', async () => {
    const tourists = await Promise.all([1, 2, 3, 4, 5].map(() => makeUser('tourist')));
    const created = await Promise.all(tourists.map((t) => request(app).post('/api/bookings').set(auth(t))
      .send(bookingBody(day(200), day(203)))));
    expect(created.filter((r) => r.status === 201)).toHaveLength(5);
    const results = await Promise.all(created.map((r) => request(app)
      .post(`/api/bookings/${r.body.data.booking_id}/approve`).set(auth(host))));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const alive = await Booking.countDocuments({
      property_id: property._id, check_in: new Date(day(200)), status: 'approved',
    });
    expect(alive).toBe(1);
  });

  test('el host no puede bloquear fechas que ya tienen una reserva', async () => {
    const res = await request(app).post(`/api/properties/${property._id}/availability/block`).set(auth(host))
      .send({ start_date: day(201), end_date: day(202) });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('DATE_CONFLICT');
  });

  test('bloquear fechas libres funciona y libera el lock', async () => {
    const res = await request(app).post(`/api/properties/${property._id}/availability/block`).set(auth(host))
      .send({ start_date: day(300), end_date: day(302), reason: 'mantenimiento' });
    expect(res.status).toBe(201);
    const fresh = await Property.findById(property._id).select('+booking_lock_until');
    expect(fresh.booking_lock_until).toBeNull();
  });
});

// TOTP calculado a mano segun RFC 6238 (lo que hacen Google Authenticator y
// Authy), sin otplib: si otplib cambia de comportamiento, estas pruebas fallan.
const crypto = require('crypto');
const base32Decode = (text) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of text.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
};
const totpAt = (secretBase32, unixSeconds) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(unixSeconds / 30)));
  const h = crypto.createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
};
const now = () => Date.now() / 1000;

describe('2FA (otplib)', () => {
  const login = async (user) => (await request(app).post('/api/auth/login')
    .send({ email: user.email, password: 'password123' })).body.data.pending_token;
  const verify = async (user, code) => request(app).post('/api/auth/verify-2fa').send({ pending_token: await login(user), code });

  test('el calculo manual coincide con el vector oficial del RFC 6238', () => {
    // RFC 6238, apendice B: secreto ASCII "12345678901234567890", T=59 -> 94287082 (8 digitos).
    expect(totpAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59)).toBe('287082');
  });

  test('login con codigo valido y el mismo codigo no se puede reutilizar', async () => {
    const { authenticator } = require('otplib');
    const secret = authenticator.generateSecret(20);
    const user = await makeUser('admin', { two_factor: { enabled: true, secret } });

    const code = authenticator.generate(secret);
    expect(code).toBe(totpAt(secret, now()));
    const ok = await verify(user, code);
    expect(ok.status).toBe(200);
    expect(ok.body.data.token).toBeTruthy();

    expect((await verify(user, code)).status).toBe(401);
  });

  test('tolera 30 s de desfase del telefono, pero no 90 s', async () => {
    const secret = require('otplib').authenticator.generateSecret(20);
    const user = await makeUser('admin', { two_factor: { enabled: true, secret } });
    expect((await verify(user, totpAt(secret, now() - 90))).status).toBe(401);
    expect((await verify(user, totpAt(secret, now() - 30))).status).toBe(200);
  });

  test('secretos de antes de la actualizacion (speakeasy, 32 bytes) siguen sirviendo', async () => {
    const secret = crypto.randomBytes(32).toString('hex').slice(0, 32); // 32 bytes ASCII como speakeasy
    const base32 = (() => {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
      const bits = [...Buffer.from(secret)].map((b) => b.toString(2).padStart(8, '0')).join('');
      return bits.match(/.{1,5}/g).map((c) => alphabet[parseInt(c.padEnd(5, '0'), 2)]).join('');
    })();
    const user = await makeUser('admin', { two_factor: { enabled: true, secret: base32 } });
    expect((await verify(user, totpAt(base32, now()))).status).toBe(200);
  });

  test('un secreto danado da 401, no 500', async () => {
    const user = await makeUser('admin', { two_factor: { enabled: true, secret: 'NO-ES-BASE32!' } });
    expect((await verify(user, '123456')).status).toBe(401);
  });

  test('activar: setup da el QR y la clave, y enable acepta el codigo de la app', async () => {
    const user = await makeUser('admin');
    const setup = await request(app).post('/api/auth/2fa/setup').set(auth(user));
    expect(setup.status).toBe(200);
    expect(setup.body.data.qr_code).toMatch(/^data:image\/png;base64,/);
    const key = setup.body.data.manual_entry_key;
    expect(key).toMatch(/^[A-Z2-7]{32}$/); // 20 bytes

    const wrong = await request(app).post('/api/auth/2fa/enable').set(auth(user)).send({ code: '000000' });
    expect(wrong.status).toBe(400);
    const enable = await request(app).post('/api/auth/2fa/enable').set(auth(user)).send({ code: totpAt(key, now()) });
    expect(enable.status).toBe(200);
    expect(enable.body.data.backup_codes.length).toBeGreaterThan(0);
  });

  test('setup no reemplaza un 2FA ya activo', async () => {
    const user = await makeUser('admin', { two_factor: { enabled: true, secret: require('otplib').authenticator.generateSecret(20) } });
    const res = await request(app).post('/api/auth/2fa/setup').set(auth(user));
    expect(res.status).toBe(400);
  });
});

describe('auditoria de seguridad (2026-11-14)', () => {
  test('el registro tiene un tope por IP aunque cambie el email', async () => {
    const prev = process.env.PROXY_SECRET;
    process.env.PROXY_SECRET = 'secreto-registro';
    const from = { 'x-elysio-proxy': 'secreto-registro', 'x-elysio-client-ip': '198.51.100.20' };
    try {
      for (let i = 0; i < 10; i += 1) {
        const ok = await request(app).post('/api/auth/register').set(from)
          .send({ email: `bot${i}@test.dev`, password: 'password123', name: 'Bot', phone: `+535560000${i}` });
        expect(ok.status).toBe(201);
      }
      const blocked = await request(app).post('/api/auth/register').set(from)
        .send({ email: 'bot10@test.dev', password: 'password123', name: 'Bot', phone: '+5355500000' });
      expect(blocked.status).toBe(429);
    } finally {
      process.env.PROXY_SECRET = prev;
    }
  });

  test('una reserva no puede pasar de 30 noches (bloquea fechas sin pagar)', async () => {
    const t = await makeUser('tourist');
    const long = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(600), day(631)));
    expect(long.status).toBe(400);
    expect(long.body.error).toMatch(/30 nights/);
    const ok = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(600), day(630)));
    expect(ok.status).toBe(201);
  });

  test('turista y anfitrion no ven el contacto del otro hasta que la reserva se aprueba', async () => {
    const t = await makeUser('tourist');
    const created = await request(app).post('/api/bookings').set(auth(t)).send(bookingBody(day(700), day(702)));
    expect(created.status).toBe(201);
    const id = created.body.data.booking_id;

    const asTourist = await request(app).get(`/api/bookings/${id}`).set(auth(t));
    expect(asTourist.body.data.booking.host_id.name).toBeTruthy();
    expect(asTourist.body.data.booking.host_id.email).toBeUndefined();

    const asHost = await request(app).get(`/api/bookings/${id}`).set(auth(host));
    expect(asHost.body.data.booking.tourist_data.email).toBeUndefined();
    expect(asHost.body.data.booking.tourist_data.phone).toBeUndefined();
    expect(asHost.body.data.booking.tourist_id.email).toBeUndefined();
    const hostList = await request(app).get('/api/bookings/host').set(auth(host));
    const listed = hostList.body.data.bookings.find((b) => b._id === id);
    expect(listed.tourist_data.phone).toBeUndefined();
    expect(listed.tourist_id.email).toBeUndefined();

    const asAdmin = await request(app).get(`/api/bookings/${id}`).set(auth(admin));
    expect(asAdmin.body.data.booking.tourist_data.phone).toBe('+5355512345');

    await Booking.updateOne({ _id: id }, { status: 'approved' });
    const approvedTourist = await request(app).get(`/api/bookings/${id}`).set(auth(t));
    expect(approvedTourist.body.data.booking.host_id.email).toBe(host.email);
    const approvedHost = await request(app).get(`/api/bookings/${id}`).set(auth(host));
    expect(approvedHost.body.data.booking.tourist_data.phone).toBe('+5355512345');
  });

  test('un pending_token falsificado no agota los intentos de 2FA del admin', async () => {
    const { authenticator } = require('otplib');
    const secret = authenticator.generateSecret(20);
    const target = await makeUser('admin', { two_factor: { enabled: true, secret } });
    const forged = jwt.sign({ id: target._id, purpose: '2fa_pending' }, 'no-es-el-secreto', { expiresIn: '5m' });
    for (let i = 0; i < 11; i += 1) {
      await request(app).post('/api/auth/verify-2fa').send({ pending_token: forged, code: '000000' });
    }
    const login = await request(app).post('/api/auth/login').send({ email: target.email, password: 'password123' });
    const ok = await request(app).post('/api/auth/verify-2fa')
      .send({ pending_token: login.body.data.pending_token, code: authenticator.generate(secret) });
    expect(ok.status).toBe(200);
  });

  test('un anfitrion rechazado pierde la sesion y no puede publicar', async () => {
    const h = await makeUser('host');
    await User.updateOne({ _id: h._id }, { refresh_token: 'token-viejo' });
    const rejected = await request(app).post(`/api/admin/hosts/${h._id}/reject`).set(auth(admin)).send({ reason: 'Datos falsos' });
    expect(rejected.status).toBe(200);
    expect((await User.findById(h._id).select('+refresh_token')).refresh_token).toBeNull();

    const create = await request(app).post('/api/properties').set(auth(h)).send({
      name: 'Casa', type: 'house', description: 'd', max_guests: 2, price_per_night: 40, services: demoServices(), payment_methods: { methods: ['cash'] },
      location: { city: 'Lima', country: 'PE', neighborhood: 'Centro', geo: pt(-77.03, -12.05) },
    });
    expect(create.status).toBe(403);
  });

  test('cambiar la contrasena cierra al momento las sesiones abiertas', async () => {
    const u = await makeUser('tourist');
    const before = jwt.sign({ id: u._id, iat: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const changed = await request(app).post('/api/users/change-password').set({ Authorization: `Bearer ${before}` })
      .send({ current_password: 'password123', new_password: 'otra-clave-123' });
    expect(changed.status).toBe(200);

    const stolen = await request(app).get('/api/bookings').set({ Authorization: `Bearer ${before}` });
    expect(stolen.status).toBe(401);
    const login = await request(app).post('/api/auth/login').send({ email: u.email, password: 'otra-clave-123' });
    expect(login.status).toBe(200);
    const fresh = await request(app).get('/api/bookings').set({ Authorization: `Bearer ${login.body.data.token}` });
    expect(fresh.status).toBe(200);
  });

  test('en publico, de un bloqueo solo se ven las fechas', async () => {
    const p = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Con bloqueo', type: 'hostel', description: 'd',
      location: { city: 'Quito' }, max_guests: 2, price_per_night: 10, status: 'active',
      blocked_dates: [{ start_date: new Date(day(20)), end_date: new Date(day(22)), reason: 'Familia de visita', blocked_by_user: host._id }],
    });
    const detail = await request(app).get(`/api/properties/${p._id}`);
    expect(detail.body.data.property.blocked_dates).toEqual([{ start_date: expect.any(String), end_date: expect.any(String) }]);
    const calendar = await request(app).get(`/api/properties/${p._id}/availability/calendar`);
    expect(calendar.body.data.blocked_dates[0].reason).toBeUndefined();
    const check = await request(app).get(`/api/properties/${p._id}/availability?check_in=${day(20)}&check_out=${day(21)}`);
    expect(check.body.data.available).toBe(false);
    expect(check.body.data.blocked_dates[0].blocked_by_user).toBeUndefined();
    const list = await request(app).get('/api/properties?city=Quito');
    expect(list.body.data.properties[0].blocked_dates).toBeUndefined();

    const asHost = await request(app).get(`/api/properties/${p._id}/availability/calendar`).set(auth(host));
    expect(asHost.body.data.blocked_dates[0].reason).toBe('Familia de visita');
  });

  test('una propiedad no publicada no responde disponibilidad', async () => {
    const p = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Pendiente', type: 'hostel', description: 'd',
      location: { city: 'Cusco' }, max_guests: 2, price_per_night: 10, status: 'pending_approval',
    });
    const res = await request(app).get(`/api/properties/${p._id}/availability?check_in=${day(5)}&check_out=${day(6)}`);
    expect(res.status).toBe(404);
  });

  test('no se reclama una plaza de la lista de espera si la excursion se cancelo', async () => {
    const ExperienceWaitlist = require('../models/ExperienceWaitlist');
    const organizer = await makeUser('organizer');
    const t = await makeUser('tourist');
    const exp = await Experience.create({
      tenant_id: tenant._id, organizer_id: organizer._id, title: 'Cancelada', description: 'd',
      location: { city: 'Habana' }, date: new Date(Date.now() + 5 * 24 * 3600 * 1000),
      max_participants: 5, pricing: [{ audience: 'tourist', currency: 'USD', amount: 20 }], status: 'cancelled',
    });
    const entry = await ExperienceWaitlist.create({
      tenant_id: tenant._id, experience_id: exp._id, tourist_id: t._id, num_spots_requested: 1, position: 1,
      status: 'notified', notified_at: new Date(), claim_expires_at: new Date(Date.now() + 3600 * 1000),
    });
    const res = await request(app).post(`/api/experiences/${exp._id}/waitlist/${entry._id}/claim`).set(auth(t)).send({
      payment_info: [{ audience: 'tourist', currency: 'USD', num_spots: 1 }], tourist_data: { phone: '+5355512345' },
    });
    expect(res.status).toBe(404);
    expect(await ExperienceBooking.countDocuments({ experience_id: exp._id })).toBe(0);
  });

  test('los logins fallidos tienen un tope por IP aunque cambie el email', async () => {
    const prev = process.env.PROXY_SECRET;
    process.env.PROXY_SECRET = 'secreto-login';
    const from = { 'x-elysio-proxy': 'secreto-login', 'x-elysio-client-ip': '198.51.100.30' };
    try {
      for (let i = 0; i < 30; i += 1) {
        const r = await request(app).post('/api/auth/login').set(from).send({ email: `nadie${i}@test.dev`, password: 'adivina123' });
        expect(r.status).toBe(401);
      }
      const blocked = await request(app).post('/api/auth/login').set(from).send({ email: 'nadie30@test.dev', password: 'adivina123' });
      expect(blocked.status).toBe(429);
    } finally {
      process.env.PROXY_SECRET = prev;
    }
  });

});

describe('fotos de la portada', () => {
  const IMG = (n) => `https://res.cloudinary.com/demo/image/upload/v1/portada-${n}.jpg`;
  let casa;

  beforeAll(async () => {
    casa = await Property.create({
      tenant_id: tenant._id, host_id: host._id, name: 'Casa Portada', type: 'casa_particular', description: 'd',
      location: { city: 'Trinidad ', country: 'CU' }, max_guests: 2, price_per_night: 30, status: 'active',
      services: demoServices(), payment_methods: { methods: ['cash'] }, images: [{ url: IMG('logo') }, { url: IMG('fachada') }],
    });
  });

  const destinos = async () => (await request(app).get('/api/search/destinations')).body.data.destinations;

  test('una ciudad no sale en la portada hasta que el admin elige su foto', async () => {
    expect((await destinos()).map((d) => d.city)).not.toContain('Trinidad');

    const opciones = await request(app).get('/api/admin/hero-photos').set(auth(admin));
    expect(opciones.status).toBe(200);
    const trinidad = opciones.body.data.cities.find((c) => c.city === 'Trinidad' && c.country === 'CU');
    expect(trinidad.chosen).toBeNull();
    expect(trinidad.photos.map((p) => p.url)).toEqual([IMG('logo'), IMG('fachada')]);

    const elegir = await request(app).put('/api/admin/hero-photos').set(auth(admin))
      .send({ source_type: 'Property', source_id: casa._id, url: IMG('fachada') });
    expect(elegir.status).toBe(200);
    expect(await destinos()).toContainEqual({ city: 'Trinidad', image_url: IMG('fachada') });

    // Cambiar de foto reemplaza la anterior (una por ciudad).
    await request(app).put('/api/admin/hero-photos').set(auth(admin))
      .send({ source_type: 'Property', source_id: casa._id, url: IMG('logo') });
    expect((await destinos()).filter((d) => d.city === 'Trinidad')).toEqual([{ city: 'Trinidad', image_url: IMG('logo') }]);

    const quitar = await request(app).delete(`/api/admin/hero-photos/${elegir.body.data.hero_photo._id}`).set(auth(admin));
    expect(quitar.status).toBe(200);
    expect((await destinos()).map((d) => d.city)).not.toContain('Trinidad');
  });

  test('solo se elige una foto del propio anuncio, y solo el admin', async () => {
    const ajena = await request(app).put('/api/admin/hero-photos').set(auth(admin))
      .send({ source_type: 'Property', source_id: casa._id, url: 'https://example.com/otra.jpg' });
    expect(ajena.status).toBe(400);

    const comoHost = await request(app).put('/api/admin/hero-photos').set(auth(host))
      .send({ source_type: 'Property', source_id: casa._id, url: IMG('fachada') });
    expect(comoHost.status).toBe(403);

    const other = await Tenant.create({ name: 'Otro portada', domain: 'portada.test', admin_email: 'a@portada.test' });
    const otherAdmin = await User.create({
      tenant_id: other._id, email: 'admin@portada.test', password_hash: 'password123', name: 'Otro', role: 'admin',
    });
    const otroTenant = await request(app).put('/api/admin/hero-photos').set(auth(otherAdmin))
      .send({ source_type: 'Property', source_id: casa._id, url: IMG('fachada') });
    expect(otroTenant.status).toBe(404);
  });

  test('si el anuncio deja de estar activo o quita la foto, la ciudad deja de salir', async () => {
    await request(app).put('/api/admin/hero-photos').set(auth(admin))
      .send({ source_type: 'Property', source_id: casa._id, url: IMG('fachada') });
    expect((await destinos()).map((d) => d.city)).toContain('Trinidad');

    await Property.updateOne({ _id: casa._id }, { suspended: true });
    expect((await destinos()).map((d) => d.city)).not.toContain('Trinidad');
    const opciones = await request(app).get('/api/admin/hero-photos').set(auth(admin));
    expect(opciones.body.data.cities.find((c) => c.city === 'Trinidad').chosen.valid).toBe(false);

    await Property.updateOne({ _id: casa._id }, { suspended: false, images: [{ url: IMG('logo') }] });
    expect((await destinos()).map((d) => d.city)).not.toContain('Trinidad');
  });
});

describe('busqueda por destino', () => {
  const casa = (name, location, extra = {}) => Property.create({
    tenant_id: tenant._id, host_id: host._id, name, type: 'casa_particular', description: 'd',
    location, max_guests: 2, price_per_night: 30, status: 'active', services: demoServices(), payment_methods: { methods: ['cash'] }, ...extra,
  });
  const nombres = async (qs) => (await request(app).get(`/api/search?${qs}`)).body.data.results.map((p) => p.name);

  beforeAll(async () => {
    await casa('Destino Habana', { city: 'La Habana', neighborhood: 'Vedado', country: 'CU' });
    await casa('Destino Tepoztlán', { city: 'Tepoztlán', country: 'MX' });
    await casa('Destino Granada', { city: 'Granada', country: 'ES' });
    await casa('Destino Oculto', { city: 'León', country: 'NI' }, { suspended: true });
  });

  test('un pais escrito en cualquier idioma filtra solo ese pais', async () => {
    for (const q of ['Cuba', 'cuba', 'México', 'Mexico', 'Mexique', 'Espagne']) {
      const res = await request(app).get(`/api/search?q=${encodeURIComponent(q)}`);
      const paises = res.body.data.results.map((p) => p.location.country);
      expect(paises.length).toBeGreaterThan(0);
      expect(new Set(paises).size).toBe(1);
      expect(res.body.data.filters_applied.country).toBe(paises[0]);
      expect(res.body.data.filters_applied.city).toBeUndefined();
    }
    expect(await nombres('city=Cuba')).toContain('Destino Habana');
  });

  test('ciudad sin tildes, barrio y «ciudad, pais»', async () => {
    expect(await nombres('q=tepoztlan')).toEqual(['Destino Tepoztlán']);
    expect(await nombres('q=Vedado')).toEqual(['Destino Habana']);
    const res = await request(app).get(`/api/search?q=${encodeURIComponent('habana, Cuba')}`);
    expect(res.body.data.results.map((p) => p.name)).toEqual(['Destino Habana']);
    expect(res.body.data.filters_applied).toMatchObject({ country: 'CU', city: 'habana' });
    expect(await nombres(`q=${encodeURIComponent('Habana, México')}`)).toEqual([]);
  });

  test('un pais que se llama como una ciudad busca la ciudad si el pais no tiene anuncios', async () => {
    // «Granada» es Grenada en espanol: sin anuncios alli, gana la ciudad.
    const res = await request(app).get('/api/search?q=Granada');
    expect(res.body.data.results.map((p) => p.name)).toEqual(['Destino Granada']);
    expect(res.body.data.filters_applied).toEqual(expect.objectContaining({ city: 'Granada' }));
    expect(res.body.data.filters_applied.country).toBeUndefined();
  });

  test('errores de escritura: corrige y dice que escribio el cliente', async () => {
    const buscar = async (q) => (await request(app).get(`/api/search?q=${encodeURIComponent(q)}`)).body.data;

    const habana = await buscar('Habanna');
    expect(habana.results.map((p) => p.name)).toContain('Destino Habana');
    expect(habana.results.every((p) => /habana/i.test(p.location.city))).toBe(true);
    expect(habana.filters_applied).toMatchObject({ city: 'Habana', corrected_from: 'Habanna' });

    const tepoz = await buscar('Tepostlan');
    expect(tepoz.results.map((p) => p.name)).toEqual(['Destino Tepoztlán']);

    const mexico = await buscar('Mejico');
    expect(mexico.filters_applied).toMatchObject({ country: 'MX', corrected_from: 'Mejico' });
    expect(new Set(mexico.results.map((p) => p.location.country))).toEqual(new Set(['MX']));

    // Un pais mal escrito sin anuncios: se dice que pais se entendio.
    const japon = await buscar('Japom');
    expect(japon.total_count).toBe(0);
    expect(japon.filters_applied).toMatchObject({ country: 'JP', corrected_from: 'Japom' });

    // Lo que esta bien escrito no lleva aviso de correccion.
    expect((await buscar('Vedado')).filters_applied.corrected_from).toBeUndefined();
  });

  test('el pais elegido y el escrito no se mezclan', async () => {
    expect(await nombres('country=MX&q=Cuba')).toEqual([]);
    expect(await nombres('country=MX&city=Tepoztlan')).toEqual(['Destino Tepoztlán']);
  });

  test('paises con anuncios y cuantos tiene cada uno', async () => {
    const res = await request(app).get('/api/search/countries');
    expect(res.status).toBe(200);
    const { countries } = res.body.data;
    const activos = async (country) => Property.countDocuments({
      tenant_id: tenant._id, status: 'active', suspended: { $ne: true }, 'location.country': country,
    });
    expect(countries.find((c) => c.country === 'MX').count).toBe(await activos('MX'));
    expect(countries.find((c) => c.country === 'CU').count).toBe(await activos('CU'));
    expect(countries.map((c) => c.country)).not.toContain('NI'); // solo suspendido
    const counts = countries.map((c) => c.count);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
  });

  test('excursiones: un pais escrito en la ciudad filtra el pais', async () => {
    const organizer = await makeUser('organizer');
    const futuro = new Date(Date.now() + 20 * 24 * 3600 * 1000);
    const excursion = (title, location) => Experience.create({
      tenant_id: tenant._id, organizer_id: organizer._id, title, description: 'd', location, date: futuro,
      max_participants: 5, pricing: [{ audience: 'tourist', currency: 'USD', amount: 20 }], status: 'active',
    });
    await excursion('Excursion Cuba', { city: 'Viñales', country: 'CU' });
    await excursion('Excursion México', { city: 'Tulum', country: 'MX' });

    const titulos = async (qs) => (await request(app).get(`/api/experiences?${qs}`)).body.data.experiences.map((e) => e.title);
    const cuba = await request(app).get('/api/experiences?city=Cuba');
    expect(cuba.body.data.experiences.map((e) => e.title)).toContain('Excursion Cuba');
    expect(cuba.body.data.experiences.map((e) => e.title)).not.toContain('Excursion México');
    expect(cuba.body.data.filters_applied).toEqual({ country: 'CU', city: '' });
    expect(await titulos('city=vinales')).toEqual(['Excursion Cuba']);
    expect(await titulos('country=MX&city=Cuba')).toEqual([]);
    const mal = await request(app).get('/api/experiences?city=Binales');
    expect(mal.body.data.experiences.map((e) => e.title)).toEqual(['Excursion Cuba']);
    expect(mal.body.data.filters_applied).toMatchObject({ city: 'Viñales', corrected_from: 'Binales' });
  });
});
