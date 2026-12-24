// Tests de comportamiento (sin base de datos): los modelos se simulan con
// jest.spyOn sobre sus metodos estaticos.
jest.mock('../utils/pushNotifications', () => ({ notifyAdmins: jest.fn(), notifyUser: jest.fn() }));

const Booking = require('../models/Booking');
const Experience = require('../models/Experience');
const { parseLocalDateTime } = require('../utils/timezone');
const { sanitizeImages } = require('../utils/images');
const { parsePagination } = require('../utils/helpers');
const { generateOccurrences } = require('../utils/experienceRecurrence');
const validate = require('../middleware/validate');
const errorHandler = require('../middleware/errorHandler');
const { normalizeServices, offerChanges, removedAmenities } = require('../utils/propertyServices');
const { demoServices } = require('../scripts/demoServices');

const mockRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('timezone de excursiones (America/Havana)', () => {
  test('09:00 en octubre (UTC-4) se guarda como 13:00Z', () => {
    expect(parseLocalDateTime('2026-10-20T09:00').toISOString()).toBe('2026-10-20T13:00:00.000Z');
  });

  test('09:00 en diciembre (UTC-5) se guarda como 14:00Z', () => {
    expect(parseLocalDateTime('2026-12-20T09:00').toISOString()).toBe('2026-12-20T14:00:00.000Z');
  });

  test('respeta un valor que ya trae zona horaria', () => {
    expect(parseLocalDateTime('2026-12-20T09:00:00Z').toISOString()).toBe('2026-12-20T09:00:00.000Z');
  });
});

describe('sanitizeImages', () => {
  const user = 'u1';
  const cdn = (file) => `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME || 'x'}/${file}`;

  test('descarta public_id de la carpeta de otro usuario', () => {
    const [img] = sanitizeImages(
      [{ url: cdn('a.jpg'), public_id: 'reservas-app/uploads/otro/a' }],
      user,
    );
    expect(img.public_id).toBeUndefined();
  });

  test('conserva public_id propio o ya existente en el documento', () => {
    const images = sanitizeImages([
      { url: cdn('a.jpg'), public_id: 'reservas-app/uploads/u1/a' },
      { url: cdn('b.jpg'), public_id: 'reservas-app/properties/legacy' },
    ], user, [{ public_id: 'reservas-app/properties/legacy' }]);
    expect(images.map((i) => i.public_id)).toEqual(['reservas-app/uploads/u1/a', 'reservas-app/properties/legacy']);
  });

  test('descarta URLs que no son http(s)', () => {
    expect(sanitizeImages([{ url: 'javascript:alert(1)' }], user)).toEqual([]);
  });

  test('solo acepta fotos nuevas de Cloudinary; las que ya estaban se conservan', () => {
    const images = sanitizeImages([
      { url: 'https://tracker.example/foto.jpg' },
      { url: 'http://res.cloudinary.com/x/a.jpg' },
      { url: 'https://images.unsplash.com/antigua.jpg' },
      { url: cdn('nueva.jpg') },
    ], user, [{ url: 'https://images.unsplash.com/antigua.jpg' }]);
    expect(images.map((i) => i.url)).toEqual(['https://images.unsplash.com/antigua.jpg', cdn('nueva.jpg')]);
  });
});

describe('parsePagination', () => {
  test('acota limit y page', () => {
    expect(parsePagination({ page: '-3', limit: '0' })).toEqual({ page: 1, limit: 20, skip: 0 });
    expect(parsePagination({ page: '2', limit: '100000' }, { maxLimit: 50 })).toEqual({ page: 2, limit: 50, skip: 50 });
  });
});

describe('middlewares', () => {
  test('errorHandler no expone el mensaje de un 500 en produccion', () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = mockRes();
    errorHandler(new Error('connection string mongodb://secret'), {}, res, () => {});
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Server Error' });
    process.env.NODE_ENV = prev;
  });

  test('validate devuelve `error` legible ademas de `errors`', async () => {
    const { body } = require('express-validator');
    const req = { body: { email: 'no-es-email' } };
    await body('email').isEmail().withMessage('Valid email is required').run(req);
    const res = mockRes();
    validate(req, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error).toBe('Valid email is required');
  });
});

describe('generateOccurrences', () => {
  test('genera en hora de Cuba, respeta end_date inclusiva y limita el horizonte', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-11T12:00:00Z'));
    jest.spyOn(Experience, 'findOne').mockResolvedValue(null);
    const created = [];
    jest.spyOn(Experience, 'create').mockImplementation(async (doc) => { created.push(doc.date.toISOString()); });

    const count = await generateOccurrences({
      _id: 'r1',
      status: 'active',
      generate_horizon_days: 100000,
      recurrence: {
        days_of_week: [1], // lunes
        time_of_day: '09:00',
        start_date: new Date('2026-10-01'),
        end_date: new Date('2026-11-30'),
      },
    });

    jest.useRealTimers();
    expect(created[0]).toBe('2026-10-12T13:00:00.000Z');
    expect(created[created.length - 1]).toBe('2026-11-30T14:00:00.000Z');
    expect(count).toBe(8);
  });
});

describe('holdExpiry', () => {
  test('ya no toca las reservas de alojamiento (no hay plazo de pago)', async () => {
    const { runHoldExpiry } = require('../jobs/holdExpiry');
    const ExperienceBooking = require('../models/ExperienceBooking');
    const ExperienceWaitlist = require('../models/ExperienceWaitlist');

    const selectable = (value) => ({ select: () => Promise.resolve(value) });
    const find = jest.spyOn(Booking, 'find');
    const update = jest.spyOn(Booking, 'updateOne');
    jest.spyOn(ExperienceBooking, 'find').mockReturnValue(selectable([]));
    jest.spyOn(ExperienceWaitlist, 'find').mockReturnValue(selectable([]));
    jest.spyOn(Experience, 'find').mockReturnValue(selectable([]));

    await runHoldExpiry();

    expect(find).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('bookingLifecycle', () => {
  test('cancela las reservas antiguas que se quedaron esperando el pago', async () => {
    const { runBookingLifecycle } = require('../jobs/bookingLifecycle');
    const ExperienceBooking = require('../models/ExperienceBooking');
    const Review = require('../models/Review');

    const updateMany = jest.spyOn(Booking, 'updateMany').mockResolvedValue({ modifiedCount: 0 });
    jest.spyOn(require('../utils/noShow'), 'runNoShowDeadlines').mockResolvedValue(0);
    jest.spyOn(ExperienceBooking, 'find').mockReturnValue({ populate: () => ({ select: () => Promise.resolve([]) }) });
    jest.spyOn(Review, 'find').mockReturnValue({ select: () => Promise.resolve([]) });
    jest.spyOn(console, 'info').mockImplementation(() => {});

    await runBookingLifecycle();

    const legacy = updateMany.mock.calls.find(([filter]) => filter.status === 'pending_payment');
    expect(legacy).toBeDefined();
    expect(legacy[1].$set.status).toBe('cancelled');
  });
});

describe('freno a las reservas falsas (utils/bookingRules)', () => {
  const rules = require('../utils/bookingRules');
  const H = 3600000;
  const now = new Date('2027-01-10T12:00:00Z');
  const at = (ms) => new Date(now.getTime() + ms);

  test('plazo para aceptar segun lo que falta: 1 h, 6 h o 24 h', () => {
    expect(rules.responseDeadline(at(5 * H), now) - now).toBe(H);
    expect(rules.responseDeadline(at(-5 * H), now) - now).toBe(H);
    expect(rules.responseDeadline(at(30 * H), now) - now).toBe(6 * H);
    expect(rules.responseDeadline(at(7 * 24 * H), now) - now).toBe(6 * H);
    expect(rules.responseDeadline(at(8 * 24 * H), now) - now).toBe(24 * H);
  });

  test('niveles: nuevo, cumplidor y limitado (con 2 marcas, salvo que el admin lo quite)', () => {
    const u = (marks, extra = {}) => ({ reliability: { marks, last_fault_at: at(-H), ...extra } });
    expect(rules.touristLevel(u(0), 0, now)).toBe('new');
    expect(rules.touristLevel(u(0), 1, now)).toBe('reliable');
    expect(rules.touristLevel(u(0.5), 3, now)).toBe('reliable');
    expect(rules.touristLevel(u(1), 3, now)).toBe('new');
    expect(rules.touristLevel(u(2), 9, now)).toBe('limited');
    expect(rules.touristLevel(u(2, { limits_lifted: true }), 0, now)).toBe('new');
    expect(rules.touristLimits('limited')).toEqual({ pending: 1, accepted: 1 });
    expect(rules.touristLimits('reliable')).toEqual({ pending: 5, accepted: 5 });
  });

  test('las marcas caducan al ano sin faltas nuevas', () => {
    const user = (ago) => ({ reliability: { marks: 2, last_fault_at: at(-ago) } });
    expect(rules.activeMarks(user(364 * 24 * H), now)).toBe(2);
    expect(rules.activeMarks(user(365 * 24 * H), now)).toBe(0);
    expect(rules.touristLevel(user(400 * 24 * H), 1, now)).toBe('reliable');
  });

  test('cancelacion tardia: menos de 24 h antes del servicio', () => {
    expect(rules.isLateCancel(at(23 * H), now)).toBe(true);
    expect(rules.isLateCancel(at(25 * H), now)).toBe(false);
  });

  test('solo la reserva aceptada ocupa fechas', () => {
    expect(rules.DATE_BLOCKING_STATUSES).toEqual(['approved']);
  });
});

describe('plazos de solicitudes (jobs/approvalReminder)', () => {
  test('caduca las pendientes vencidas y avisa a cliente y anfitrion', async () => {
    const { expirePendingRequests } = require('../jobs/approvalReminder');
    const { notifyUser } = require('../utils/pushNotifications');
    notifyUser.mockClear();
    const find = jest.spyOn(Booking, 'find').mockReturnValue({
      select: () => Promise.resolve([{ _id: 'a', tourist_id: 't', host_id: 'h' }, { _id: 'b', tourist_id: 't2', host_id: 'h' }]),
    });
    jest.spyOn(Booking, 'updateOne')
      .mockResolvedValueOnce({ modifiedCount: 1 })
      .mockResolvedValueOnce({ modifiedCount: 0 });

    expect(await expirePendingRequests(new Date('2027-01-10T12:00:00Z'))).toBe(1);
    expect(notifyUser).toHaveBeenCalledTimes(2);
    // Las solicitudes antiguas sin plazo caducan a las 24 h de crearse.
    expect(find.mock.calls[0][0].$or[1]).toMatchObject({ respond_by: null });
  });
});

describe('servicios declarados por el anfitrion', () => {
  const norm = (input) => normalizeServices(input).value;

  test('exige contestar todo, aunque sea "no tiene"', () => {
    expect(normalizeServices(undefined).error).toBeDefined();
    const missing = demoServices();
    missing.items = missing.items.filter((i) => i.key !== 'wifi');
    expect(normalizeServices(missing).error).toMatch(/wifi/);
    expect(normalizeServices(demoServices({ air_conditioning: { available: 'si' } })).error).toMatch(/Air conditioning/);
    expect(normalizeServices(demoServices({
      house_rules: { quiet_hours: { enabled: true, from: '23:00' }, lights_out: { enabled: false } },
    })).error).toMatch(/Quiet hours/);
  });

  test('con A/C, el respaldo debe decir si lo mantiene encendido', () => {
    const energy = { kind: 'generator', schedule: { mode: 'always' } };
    expect(normalizeServices(demoServices({ energy_backup: energy })).error).toMatch(/air conditioning/);
    const noAc = demoServices({ energy_backup: energy, air_conditioning: { available: false } });
    expect(normalizeServices(noAc).value.energy_backup.powers_ac).toBeUndefined();
  });

  test('normaliza: orden fijo, sin claves extra y notas acotadas', () => {
    const input = demoServices();
    input.items.reverse();
    input.items[0].note = 'x'.repeat(500);
    input.extra = 'ignorado';
    const { value } = normalizeServices(input);
    expect(value.items[0].key).toBe('wifi');
    expect(value.items.find((i) => i.key === 'city_guide').note).toHaveLength(200);
    expect(value.extra).toBeUndefined();
  });

  test('las mejoras no se avisan; quitar, cobrar aparte o recortar si', () => {
    const before = norm(demoServices());
    const better = norm(demoServices({
      items: { laundry: 'included', kitchen: 'included' },
      house_rules: { quiet_hours: { enabled: false }, lights_out: { enabled: false } },
    }));
    expect(offerChanges(before, better)).toEqual([]);

    const worse = norm(demoServices({
      items: { wifi: 'extra_cost' },
      air_conditioning: { available: true, schedule: { mode: 'hours', from: '22:00', to: '06:00' } },
      energy_backup: { kind: 'none' },
      house_rules: { quiet_hours: { enabled: true, from: '23:00', to: '07:00' }, lights_out: { enabled: true, at: '23:30' } },
    }));
    expect(offerChanges(before, worse)).toEqual(['energy_backup', 'air_conditioning', 'items.wifi', 'house_rules.lights_out']);

    const noteOnly = demoServices();
    noteOnly.items[0].note = 'Solo en la sala';
    expect(offerChanges(before, norm(noteOnly))).toEqual(['items.wifi']);
  });

  test('quitar un servicio de la lista libre cuenta, cambiar mayusculas no', () => {
    expect(removedAmenities(['Piscina', 'Terraza'], ['piscina '])).toEqual(['Terraza']);
    expect(removedAmenities(['Piscina'], ['PISCINA', 'Jardin'])).toEqual([]);
  });
});

describe('ubicacion sin espacios sobrantes', () => {
  const Property = require('../models/Property');

  test('ciudad, barrio y direccion se guardan sin espacios al principio ni al final', () => {
    const p = new Property({ location: { city: ' Ciego de Ávila ', neighborhood: ' Centro ', address: ' Calle 1 ' } });
    expect(p.location.city).toBe('Ciego de Ávila');
    expect(p.location.neighborhood).toBe('Centro');
    expect(p.location.address).toBe('Calle 1');
    const e = new Experience({ location: { city: 'Trinidad ', address: ' Plaza Mayor' } });
    expect(e.location.city).toBe('Trinidad');
    expect(e.location.address).toBe('Plaza Mayor');
  });
});

describe('destino con errores de escritura', () => {
  const { closestCountry, closestPlace, resolveDestination } = require('../utils/destination');

  test('pais mal escrito, de oido o en otro idioma', () => {
    expect(closestCountry('Mejico')).toBe('MX');
    expect(closestCountry('Kuba')).toBe('CU');
    expect(closestCountry('Colonbia')).toBe('CO');
    expect(closestCountry('Venesuela')).toBe('VE');
    expect(closestCountry('Republica Dominikana')).toBe('DO');
    expect(closestCountry('Brazill')).toBe('BR');
  });

  test('no corrige palabras cortas parecidas ni nombres ambiguos', () => {
    expect(closestCountry('Bali')).toBe(''); // no es Mali
    expect(closestCountry('Corea')).toBe(''); // del Norte o del Sur
    expect(closestCountry('sur')).toBe('');
    expect(closestCountry('Habana')).toBe('');
  });

  test('ciudad o barrio mal escrito entre los lugares con anuncios', () => {
    const places = ['La Habana', 'Vedado', 'Habana Vieja', 'Cancún', 'Viñales', 'Playa del Carmen'];
    expect(closestPlace('Habanna', places)).toBe('Habana');
    expect(closestPlace('Kankun', places)).toBe('Cancún');
    expect(closestPlace('Biñales', places)).toBe('Viñales');
    expect(closestPlace('Plya del Carmen', places)).toBe('Playa del Carmen');
    expect(closestPlace('Tulum', places)).toBe('');
  });

  test('pais mal escrito despues de la coma', () => {
    expect(resolveDestination({ q: 'Habana, Kuva' })).toMatchObject({ country: 'CU', city: 'Habana' });
  });
});

describe('10 % por servicio (utils/commissions)', () => {
  const { commissionAmount, experienceTotalsByCurrency, dueDate } = require('../utils/commissions');

  test('redondea a 2 decimales sin convertir monedas', () => {
    expect(commissionAmount(123.45)).toBe(12.35);
    expect(commissionAmount(3000)).toBe(300);
    expect(commissionAmount(0.04)).toBe(0);
  });

  test('suma los tramos de un evento por moneda e ignora importes vacios', () => {
    const totals = experienceTotalsByCurrency([
      { currency: 'usd', amount: 20 }, { currency: 'USD', amount: 15.5 }, { currency: 'CUP', amount: 500 }, { currency: 'EUR', amount: 0 },
    ]);
    expect(Object.fromEntries(totals)).toEqual({ USD: 35.5, CUP: 500 });
  });

  test('vence 7 dias despues de nacer la deuda', () => {
    expect(dueDate('2026-12-01T10:00:00Z').toISOString()).toBe('2026-12-08T10:00:00.000Z');
  });
});
