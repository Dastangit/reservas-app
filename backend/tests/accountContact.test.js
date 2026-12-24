// Cuentas sin correo: se entra con el telefono, y el admin corrige el contacto.
process.env.SENTRY_DSN = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/never-used';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';

// Todas las peticiones salen de la misma IP.
jest.mock('../middleware/rateLimiter', () => ({
  ...jest.requireActual('../middleware/rateLimiter'),
  registerIpLimiter: (req, res, next) => next(),
}));

const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const env = require('../config/env');
const app = require('../app');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const AdminActionLog = require('../models/AdminActionLog');
const { parseLogin } = require('../utils/accountContact');

jest.setTimeout(60000);

let mongod;
let tenant;
let admin;

const headers = (id) => ({ Authorization: `Bearer ${jwt.sign({ id }, env.jwtSecret)}` });
const register = (body) => request(app).post('/api/auth/register').send({ password: 'password123', name: 'Ana', phone_whatsapp: true, ...body });
const login = (id, password = 'password123') => request(app).post('/api/auth/login').send({ email: id, password });
const fix = (id, body, by = admin._id) => request(app).put(`/api/admin/users/${id}/contact`).set(headers(by)).send(body);

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await User.init();
  tenant = await Tenant.create({ name: 'Test', domain: env.defaultTenantDomain, admin_email: 'admin@test.dev' });
  admin = await User.create({ tenant_id: tenant._id, email: 'admin@test.dev', password_hash: 'password123', name: 'Admin', role: 'admin' });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test('parseLogin distingue correo y telefono y exige codigo de pais', () => {
  expect(parseLogin(' Ana@Test.dev ')).toEqual({ email: 'ana@test.dev' });
  ['+5355511111', '53 555-11111', '00 53 55511111'].forEach((v) => expect(parseLogin(v)).toEqual({ phone: '+5355511111' }));
  ['', null, undefined, 'ana', 'ana@', '5551', { $gt: '' }].forEach((v) => expect(parseLogin(v)).toBeNull());
});

test('varias cuentas sin correo: cada una entra y recupera la contrasena con su telefono', async () => {
  for (const phone of ['+5355520001', '+5355520002']) expect((await register({ phone })).status).toBe(201);
  const ok = await login('53 5552 0001');
  expect(ok.status).toBe(200);
  expect((await login('+5355520001', 'mala-clave')).status).toBe(401);

  const forgot = await request(app).post('/api/auth/forgot-password').send({ email: '+5355520002' });
  const unknown = await request(app).post('/api/auth/forgot-password').send({ email: '+5355529999' });
  expect(forgot.body).toEqual(unknown.body); // no revela si existe
  const user = await User.findOne({ phone: '+5355520002' });
  const links = await request(app).get(`/api/admin/password-resets/${user._id}/delivery-links`).set(headers(admin._id));
  expect(links.body.data.whatsapp_url).toContain('wa.me/5355520002');
  expect(links.body.data.mailto_url).toBeNull();
});

test('el telefono sigue siendo obligatorio y no se repite, ni con dos registros a la vez', async () => {
  expect((await register({ email: 'solo@test.dev' })).status).toBe(400);
  await register({ phone: '+5355530001', email: 'uno@test.dev' });
  expect((await register({ phone: '+53 5553 0001' })).body.code).toBe('phone_taken');
  expect((await register({ phone: '+5355530002', email: 'UNO@test.dev' })).body.code).toBe('email_taken');

  const both = await Promise.all([1, 2].map(() => register({ phone: '+5355530003' })));
  expect(both.map((r) => r.status).sort()).toEqual([201, 400]);
  expect(both.find((r) => r.status === 400).body.code).toBe('phone_taken');

  const other = await User.findOne({ phone: '+5355530003' });
  const mine = await request(app).put('/api/users/profile').set(headers(other._id)).send({ phone: '+5355530001' });
  expect(mine.body.code).toBe('phone_taken');
});

test('el admin corrige un correo mal escrito: misma cuenta y contrasena, y queda en el registro', async () => {
  const { user_id: id } = (await register({ phone: '+5355540001', email: 'maal@test.dev' })).body.data;
  await User.updateOne({ _id: id }, { email_verified_at: new Date(), password_reset_token: 'x', password_reset_expires: new Date(Date.now() + 1e6) });

  const found = await request(app).get('/api/users?q=maal@').set(headers(admin._id));
  expect(found.body.data.map((u) => u._id)).toEqual([id]);
  expect((await request(app).get('/api/users').query({ q: '5554 0001' }).set(headers(admin._id))).body.data).toHaveLength(1);

  const res = await fix(id, { email: 'Bien@test.dev', phone: '+5355540001', phone_whatsapp: true });
  expect(res.body.data).toMatchObject({ email: 'bien@test.dev', phone: '+5355540001' });
  expect((await login('bien@test.dev')).status).toBe(200);
  expect((await login('maal@test.dev')).status).toBe(401);
  const user = await User.findById(id).select('+password_reset_token');
  expect(user.email_verified_at).toBeUndefined();
  expect(user.password_reset_token).toBeUndefined();
  const log = await AdminActionLog.findOne({ action: 'update_user_contact', target_id: id });
  expect(log.metadata.previous.email).toBe('maal@test.dev');

  // Se puede quitar el correo: queda el telefono.
  expect((await fix(id, { email: '', phone: '+5355540001' })).status).toBe(200);
  expect((await User.findById(id)).email).toBeUndefined();
  expect((await login('+5355540001')).status).toBe(200);
});

test('corregir contacto: solo el admin, sobre cuentas de su tenant que no sean admin, y con datos validos', async () => {
  const { user_id: id } = (await register({ phone: '+5355550001', role: 'host' })).body.data;
  const good = { phone: '+5355550001', phone_whatsapp: true };
  expect((await fix(id, good, id)).status).toBe(403);
  expect((await fix(admin._id, good)).status).toBe(404);
  const foreign = await User.create({ tenant_id: new mongoose.Types.ObjectId(), phone: '+5355550002', password_hash: 'password123', name: 'X', role: 'tourist' });
  expect((await fix(foreign._id, good)).status).toBe(404);

  expect((await fix(id, { ...good, email: 'mal' })).body.code).toBe('email_invalid');
  expect((await fix(id, { ...good, phone: '' })).body.code).toBe('phone_invalid');
  expect((await fix(id, { ...good, phone_whatsapp: false })).body.code).toBe('whatsapp_required');
  expect((await fix(id, { ...good, email: 'admin@test.dev' })).body.code).toBe('email_taken');
});
