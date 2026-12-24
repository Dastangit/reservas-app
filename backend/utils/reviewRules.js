// Reglas de las resenas (plan: «Aspectos, motivos y reglas»). Mismas listas en
// frontend/js/utils/reviews.js. `subject`: a quien se califica.
const DAY_MS = 24 * 60 * 60 * 1000;
const WRITE_WINDOW_MS = 14 * DAY_MS;
const REPLY_MS = 3 * DAY_MS;
const MODERATION_REMIND_MS = 2 * DAY_MS;
const LOW_SCORE = 2;
const MIN_REVIEWS = 3;
const HALF_LIFE_DAYS = 365;
const MAX_EVIDENCE = 3;

const ASPECTS = {
  stay: ['cleanliness', 'accuracy', 'communication', 'location'],
  event: ['organization', 'as_announced', 'treatment'],
  guest: ['punctuality', 'treatment', 'rules'],
};
const REASONS = {
  stay: ['dirty', 'not_as_described', 'missing_services', 'arrival_problems', 'unresponsive', 'overcharged',
    'advance_payment', 'bad_treatment', 'noise', 'other'],
  event: ['changed_without_notice', 'not_as_announced', 'bad_organization', 'overcharged', 'advance_payment',
    'unsafe_place', 'bad_treatment', 'other'],
  guest: ['broke_rules', 'damages', 'bad_treatment', 'very_late', 'extra_people', 'underpaid', 'other'],
};
// Reglas publicadas en los terminos: lo unico por lo que se rechaza una resena.
const RULES = ['insults', 'personal_data', 'advertising', 'off_topic', 'pressure', 'fake', 'no_show', 'illegal'];

const subjectFor = (service, side) => (side === 'owner' ? 'guest' : service);
const isLow = (aspects) => Object.values(aspects).some((n) => n <= LOW_SCORE);
const average = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;
// toFixed quita el ruido de coma flotante: la media ponderada de tres 4.75 puede
// dar 4.7499999999 y salia 4.7 en vez de 4.8.
const round = (n, digits) => Math.round(Number((n * 10 ** digits).toFixed(6))) / 10 ** digits;

// Valida lo que llega del formulario: { value } o { code, error }.
function parseReview(subject, body = {}) {
  const input = body.aspects && typeof body.aspects === 'object' ? body.aspects : {};
  const aspects = {};
  for (const key of ASPECTS[subject]) {
    const n = input[key];
    if (!Number.isInteger(n) || n < 1 || n > 5) return { code: 'review_aspects', error: 'Rate every aspect from 1 to 5' };
    aspects[key] = n;
  }
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';
  const low = isLow(aspects);
  let reasons = [];
  if (low) {
    reasons = REASONS[subject].filter((r) => Array.isArray(body.reasons) && body.reasons.includes(r));
    if (!reasons.length) return { code: 'review_reason', error: 'Choose at least one reason for the low rating' };
    if (!text) return { code: 'review_text', error: 'Explain the low rating' };
  }
  return { value: { aspects, reasons, text, low, rating: round(average(Object.values(aspects)), 2) } };
}

// Nota publica: media en la que cada resena pesa la mitad por cada ano que
// tiene. Con menos de MIN_REVIEWS no hay nota («Nuevo»). El peso relativo entre
// dos resenas no cambia con el tiempo, asi que basta recalcular al publicar.
function summarize(reviews, now = new Date()) {
  const count = reviews.length;
  if (count < MIN_REVIEWS) return { count, score: null, aspects: {} };
  const totals = {};
  const add = (key, value, weight) => {
    totals[key] ??= { sum: 0, weight: 0 };
    totals[key].sum += value * weight;
    totals[key].weight += weight;
  };
  for (const r of reviews) {
    const ageDays = Math.max(0, now - (r.submitted_at || now)) / DAY_MS;
    const weight = 0.5 ** (ageDays / HALF_LIFE_DAYS);
    add('score', r.rating, weight);
    Object.entries(r.aspects || {}).forEach(([key, value]) => add(`aspect.${key}`, value, weight));
  }
  const mean = ({ sum, weight }) => round(sum / weight, 1);
  const aspects = Object.fromEntries(Object.entries(totals)
    .filter(([key]) => key !== 'score').map(([key, value]) => [key.slice(7), mean(value)]));
  return { count, score: mean(totals.score), aspects };
}

module.exports = {
  ASPECTS, REASONS, RULES, MIN_REVIEWS, MAX_EVIDENCE, WRITE_WINDOW_MS, REPLY_MS, MODERATION_REMIND_MS,
  subjectFor, parseReview, summarize,
};
