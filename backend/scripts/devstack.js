// Entorno local completo SIN tocar produccion: API real + MongoDB en memoria
// con datos demo + frontend estatico.  `npm run dev:local`
//   Web: http://localhost:5500   API: http://localhost:3000
//   Usuarios (password: password123): admin@test.dev, host@test.dev,
//   tourist@test.dev, org@test.dev, suspended@test.dev (telefonos +5355512340 a 44)
// Los datos se pierden al parar el proceso.
const path = require('path');

const BACKEND = path.join(__dirname, '..');
const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
process.env.SENTRY_DSN = '';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_CHAT_ID = '';
process.env.MONGODB_URI = 'mongodb://unused';
process.env.JWT_SECRET = 'dev-secret';
process.env.JWT_REFRESH_SECRET = 'dev-refresh-secret';
process.env.NODE_ENV = 'development';
// Nada de servicios externos reales desde el entorno local.
process.env.CLOUDINARY_API_KEY = '';
process.env.CLOUDINARY_API_SECRET = '';
process.env.QVAPAY_APP_ID = '';
process.env.QVAPAY_APP_SECRET = '';
const express = require(path.join(BACKEND, 'node_modules/express'));
const mongoose = require(path.join(BACKEND, 'node_modules/mongoose'));
const { MongoMemoryServer } = require(path.join(BACKEND, 'node_modules/mongodb-memory-server'));
const { approximatePoint } = require('../utils/geo');

// Punto exacto y zona aproximada, como los guarda el servidor (utils/geo.js).
const withGeo = (location, lng, lat) => {
  const geo = { type: 'Point', coordinates: [lng, lat] };
  return { ...location, geo, approx: approximatePoint(geo) };
};

(async () => {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  const app = require(path.join(BACKEND, 'app'));
  const Tenant = require(path.join(BACKEND, 'models/Tenant'));
  const User = require(path.join(BACKEND, 'models/User'));
  const Property = require(path.join(BACKEND, 'models/Property'));
  const Experience = require(path.join(BACKEND, 'models/Experience'));
  const { demoServices } = require(path.join(BACKEND, 'scripts/demoServices'));

  const tenant = await Tenant.create({ name: 'Elysio', domain: 'elysioexperiences.com', admin_email: 'admin@test.dev' });
  let phones = 0;
  const mk = (email, role, extra = {}) => User.create({
    tenant_id: tenant._id, email, password_hash: 'password123', name: role, role, phone: `+535551234${phones++}`,
    host_status: 'approved', organizer_status: 'approved', ...extra,
  });
  await mk('admin@test.dev', 'admin');
  const host = await mk('host@test.dev', 'host');
  await mk('suspended@test.dev', 'host', { status: 'suspended' });
  const tourist = await mk('tourist@test.dev', 'tourist');
  const organizer = await mk('org@test.dev', 'organizer');
  const casaAzul = await Property.create({
    tenant_id: tenant._id, host_id: host._id, name: 'Casa Azul', type: 'casa_particular',
    description: 'Casa de prueba en el Vedado', location: withGeo({ city: 'La Habana', country: 'CU', neighborhood: 'Vedado' }, -82.3836, 23.1394), max_guests: 4,
    price_per_night: 35, status: 'active', services: demoServices(),
    payment_methods: { methods: ['cash', 'transfermovil', 'enzona'] },
  });
  await Property.create({
    tenant_id: tenant._id, host_id: host._id, name: 'Pendiente de revisar', type: 'hostel',
    description: 'pendiente', location: withGeo({ city: 'Trinidad', country: 'CU', neighborhood: 'Centro Histórico' }, -79.9844, 21.8044), max_guests: 2, price_per_night: 15,
    services: demoServices({ energy_backup: { kind: 'none', note: '' } }), payment_methods: { methods: ['cash'] },
  });
  await Experience.create({
    tenant_id: tenant._id, organizer_id: organizer._id, title: 'Tour Habana Vieja', description: 'Paseo',
    location: withGeo({ city: 'La Habana', country: 'CU' }, -82.3836, 23.1394), timezone: 'America/Havana',
    // Siempre en el futuro (antes era una fecha fija que ya habia pasado).
    date: new Date(Date.now() + 14 * 24 * 3600 * 1000), max_participants: 8,
    pricing: [{ audience: 'tourist', currency: 'USD', amount: 25 }], status: 'active',
    payment_methods: { methods: ['cash'] },
  });
  await Property.create({
    tenant_id: tenant._id, host_id: host._id, name: 'Apartamento Roma Norte', type: 'apartment',
    description: 'Departamento de prueba en CDMX', location: withGeo({ city: 'Ciudad de México', country: 'MX', neighborhood: 'Roma Norte' }, -99.1332, 19.4326), max_guests: 3,
    price_per_night: 60, status: 'active',
    services: demoServices({ items: { kitchen: 'included', parking: 'included' } }),
    payment_methods: { methods: ['cash', 'card', 'mercado_pago'] },
  });
  await Experience.create({
    tenant_id: tenant._id, organizer_id: organizer._id, title: 'Tapas por el centro', description: 'Ruta gastronómica',
    location: withGeo({ city: 'Madrid', country: 'ES' }, -3.7038, 40.4168), timezone: 'Europe/Madrid',
    date: new Date(Date.now() + 10 * 24 * 3600 * 1000), max_participants: 10,
    pricing: [{ audience: 'tourist', currency: 'USD', amount: 40 }], status: 'active',
    payment_methods: { methods: ['cash', 'bizum'] },
  });

  // Servicios terminados hace poco, para probar las resenas.
  const DAY_MS = 24 * 3600 * 1000;
  const ago = (days) => new Date(Date.now() - days * DAY_MS);
  const touristData = { name: 'tourist', email: tourist.email, phone: tourist.phone };
  const Booking = require(path.join(BACKEND, 'models/Booking'));
  const ExperienceBooking = require(path.join(BACKEND, 'models/ExperienceBooking'));
  await Booking.create({
    tenant_id: tenant._id, property_id: casaAzul._id, host_id: host._id, tourist_id: tourist._id,
    check_in: ago(6), check_out: ago(3), num_nights: 3, num_guests: 2, booking_type: 'pre_booking', payment_option: 'full_payment',
    total_amount: 105, currency: 'EUR', tourist_data: touristData, status: 'completed',
  });
  const past = await Experience.create({
    tenant_id: tenant._id, organizer_id: organizer._id, title: 'Concierto en el Malecón', description: 'Ya terminado',
    location: withGeo({ city: 'La Habana', country: 'CU' }, -82.3836, 23.1394), timezone: 'America/Havana',
    date: ago(4), duration_hours: 2, max_participants: 8, status: 'completed',
    pricing: [{ audience: 'tourist', currency: 'USD', amount: 10 }],
  });
  await ExperienceBooking.create({
    tenant_id: tenant._id, experience_id: past._id, organizer_id: organizer._id, tourist_id: tourist._id, num_spots: 1,
    payment_info: [{ audience: 'tourist', currency: 'USD', amount: 10, num_spots: 1 }],
    tourist_data: touristData, status: 'completed', holds_spots: true,
  });

  app.listen(3000, () => console.log('API http://localhost:3000'));

  const web = express();
  // Mismas cabeceras de seguridad que Vercel (CSP, Permissions-Policy...) para
  // ver aqui lo que produccion bloquearia. La API va en otro puerto y es http.
  const securityHeaders = require(path.join(FRONTEND, 'vercel.json')).headers
    .find((h) => h.source === '/(.*)')?.headers || [];
  web.use((req, res, next) => {
    securityHeaders.forEach(({ key, value }) => {
      res.setHeader(key, key === 'Content-Security-Policy'
        ? value.replace("connect-src 'self'", "connect-src 'self' http://localhost:3000")
          .replace(/;\s*upgrade-insecure-requests/, '')
        : value);
    });
    next();
  });
  // Mismos rewrites que Vercel hacia archivos locales (paginas prerenderizadas);
  // los de la API van al backend real y no aplican aqui.
  const rewrites = require(path.join(FRONTEND, 'vercel.json')).rewrites
    .filter((r) => r.destination.startsWith('/') && r.destination !== '/app.html')
    .map((r) => ({
      re: new RegExp(`^${r.source.replace(/:(\w+)\(([^)]*)\)/g, '(?<$1>$2)')}$`),
      destination: r.destination,
    }));
  web.use((req, res, next) => {
    for (const { re, destination } of rewrites) {
      const m = req.path.match(re);
      if (m) {
        const file = destination.replace(/:(\w+)/g, (_, name) => m.groups[name]);
        return res.sendFile(path.join(FRONTEND, file));
      }
    }
    next();
  });
  web.use(express.static(FRONTEND));
  web.get('*', (req, res) => res.sendFile(path.join(FRONTEND, 'app.html')));
  web.listen(5500, () => console.log('WEB http://localhost:5500'));
})().catch((e) => { console.error(e); process.exit(1); });
