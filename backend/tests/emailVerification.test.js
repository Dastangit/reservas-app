// Verificacion del correo (paso 3d): apagada no cambia nada; encendida, exige
// confirmarlo para enviar solicitudes y publicar. MongoDB en memoria.
process.env.SENTRY_DSN = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/never-used';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.NODE_ENV = 'test';

const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');

const env = require('../config/env');
const app = require('../app');
const Tenant = require('../models/Tenant');
const User = require('../models/User');
const { assertMailerConfig } = require('../utils/mailer');

jest.setTimeout(60000);

let mongod;
let mails;
let seq = 0;
const originalNodeEnv = env.nodeEnv;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Tenant.create({ name: 'Test', domain: env.defaultTenantDomain, admin_email: 'admin@test.dev' });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(() => {
  env.emailProvider = 'console';
  mails = [];
  jest.spyOn(console, 'info').mockImplementation((text) => { mails.push(String(text)); });
});

afterEach(() => {
  env.emailProvider = '';
  env.nodeEnv = originalNodeEnv;
  jest.restoreAllMocks();
});

const register = async (role = 'tourist', extra = {}) => {
  seq += 1;
  const email = `${role}${seq}@test.dev`;
  const res = await request(app).post('/api/auth/register').send({
    email, password: 'password123', name: 'Ana', phone: `+53555${10000 + seq}`, phone_whatsapp: true, role, ...extra,
  });
  expect(res.status).toBe(201);
  return { email, id: res.body.data.user_id, headers: { Authorization: `Bearer ${jwt.sign({ id: res.body.data.user_id }, env.jwtSecret)}` } };
};
const linkToken = (mail) => mail.match(/\/verify-email\?token=(\S+)/)[1];
const verify = (token) => request(app).post('/api/auth/verify-email').send({ token });
const verifiedAt = async (id) => (await User.findById(id)).email_verified_at;

const GATED = ['/api/bookings', '/api/experiences/64b000000000000000000000/book',
    '/api/experiences/64b000000000000000000000/waitlist', '/api/experiences/64b000000000000000000000/waitlist/64b000000000000000000001/claim'];

test('apagada: no envia nada ni bloquea a nadie', async () => {
  env.emailProvider = '';
  const user = await register();
  expect(mails).toHaveLength(0);
  const res = await request(app).post('/api/bookings').set(user.headers).send({});
  expect(res.body.code).toBeUndefined();
  expect(res.status).toBe(400); // llega a la validacion normal
  const standing = await request(app).get('/api/users/standing').set(user.headers);
  expect(standing.body.data.email_unverified).toBe(false);
});

test('encendida: el cliente no envia solicitudes hasta confirmar', async () => {
  const user = await register();
  for (const path of GATED) {
    const res = await request(app).post(path).set(user.headers).send({});
    expect([path, res.status, res.body.code]).toEqual([path, 403, 'email_unverified']);
  }
  expect((await request(app).get('/api/users/standing').set(user.headers)).body.data.email_unverified).toBe(true);

  expect((await verify(linkToken(mails[0]))).status).toBe(200);
  for (const path of GATED) {
    const res = await request(app).post(path).set(user.headers).send({});
    expect([path, res.body.code]).not.toEqual([path, 'email_unverified']);
  }
  expect((await request(app).get('/api/users/standing').set(user.headers)).body.data.email_unverified).toBe(false);
});

test('el correo va en el idioma elegido y sin el nombre que escribio quien se registro', async () => {
  const user = await register('tourist', { lang: 'fr', name: 'Gana dinero en evil.test' });
  expect(mails[0]).toContain(`Para: ${user.email}`);
  expect(mails[0]).toContain('Confirmez votre e-mail');
  expect(mails[0]).not.toContain('evil.test');
});

test('el enlace: se puede repetir, no sirve de sesion, y se rechaza caducado, ajeno o de otro correo', async () => {
  const user = await register();
  const token = linkToken(mails[0]);
  expect((await request(app).get('/api/users/profile').set({ Authorization: `Bearer ${token}` })).status).toBe(401);

  const sign = (data, options) => jwt.sign({ id: user.id, email: user.email, purpose: 'verify_email', ...data }, env.jwtSecret, options);
  const bad = ['nada', sign({}, { expiresIn: -1 }), sign({ purpose: '2fa_pending' }), sign({ purpose: undefined }), sign({ email: 'otro@test.dev' })];
  for (const t of bad) {
    const res = await verify(t);
    expect([res.status, res.body.code]).toEqual([400, 'link_invalid']);
  }
  expect(await verifiedAt(user.id)).toBeUndefined();

  expect((await verify(token)).status).toBe(200);
  const first = await verifiedAt(user.id);
  expect(first).toBeInstanceOf(Date);
  expect((await verify(token)).status).toBe(200);
  expect(await verifiedAt(user.id)).toEqual(first);
});

test('reenviar: exige sesion, 3 por hora y cuenta, y el primer enlace sigue valiendo', async () => {
  const resend = (headers = {}) => request(app).post('/api/auth/verify-email/resend').set(headers).send({ lang: 'es' });
  expect((await resend()).status).toBe(401);

  const user = await register();
  for (let i = 0; i < 3; i += 1) expect((await resend(user.headers)).body.data).toEqual({ sent: true });
  const limited = await resend(user.headers);
  expect([limited.status, limited.body.code]).toEqual([429, 'email_limit']);
  expect(mails).toHaveLength(4);
  expect((await verify(linkToken(mails[0]))).status).toBe(200);

  const other = await register();
  await verify(linkToken(mails[4]));
  expect((await resend(other.headers)).body.data).toEqual({ sent: false });
});

test('si el proveedor falla, el registro sigue y el reenvio lo dice', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  console.info.mockImplementation(() => { throw new Error('caido'); });
  const user = await register();
  const res = await request(app).post('/api/auth/verify-email/resend').set(user.headers).send({});
  expect([res.status, res.body.code]).toEqual([502, 'email_failed']);
});

test('no arranca con un proveedor desconocido ni con el de consola en produccion', () => {
  expect(assertMailerConfig).not.toThrow();
  env.nodeEnv = 'production';
  expect(assertMailerConfig).toThrow(/produccion/);
  env.emailProvider = 'toString';
  expect(assertMailerConfig).toThrow(/desconocido/);
  env.emailProvider = '';
  expect(assertMailerConfig).not.toThrow();
});

test('encendida: a los duenos no se les pide ni se les envia nada', async () => {
  for (const [role, path] of [['host', '/api/properties'], ['organizer', '/api/organizer/experiences']]) {
    const user = await register(role, { email: undefined });
    await User.updateOne({ _id: user.id }, { host_status: 'approved', organizer_status: 'approved' });
    const res = await request(app).post(path).set(user.headers).send({});
    expect([path, res.status, res.body.code]).toEqual([path, 400, undefined]); // validacion normal
  }
  expect(mails).toHaveLength(0);
});

test('encendida: el cliente sin correo lo anade en su perfil, lo confirma y ya puede enviar', async () => {
  const user = await register('tourist', { email: undefined });
  expect(mails).toHaveLength(0);
  // Con telefono de Cuba el correo es opcional: puede enviar sin el.
  const free = await request(app).post('/api/bookings').set(user.headers).send({});
  expect([free.status, free.body.code]).toEqual([400, undefined]); // validacion normal
  expect((await request(app).get('/api/users/standing').set(user.headers)).body.data.email_unverified).toBe(false);
  await User.updateOne({ _id: user.id }, { phone: '+34600000009' }); // cuenta antigua de otro pais
  const standing = async () => (await request(app).get('/api/users/standing').set(user.headers)).body.data;
  expect(await standing()).toMatchObject({ email_unverified: true, email_missing: true });

  const set = (body) => request(app).put('/api/users/email').set(user.headers).send(body);
  expect((await set({ email: 'nuevo@test.dev', current_password: 'otra' })).body.code).toBe('wrong_password');
  const ok = await set({ email: ' Nuevo@test.dev ', current_password: 'password123' });
  expect(ok.body.data).toEqual({ email: 'nuevo@test.dev', email_unverified: true });
  expect(await standing()).toMatchObject({ email_unverified: true, email_missing: false });
  await verify(linkToken(mails[0]));
  expect(await standing()).toMatchObject({ email_unverified: false, email_missing: false });

  // Cambiarlo obliga a confirmar el nuevo, y el enlace del anterior ya no vale.
  await set({ email: 'otro-nuevo@test.dev', current_password: 'password123' });
  expect((await standing()).email_unverified).toBe(true);
  expect((await verify(linkToken(mails[0]))).body.code).toBe('link_invalid');
});
