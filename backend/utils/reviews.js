const Experience = require('../models/Experience');
const Property = require('../models/Property');
const Review = require('../models/Review');
const { notifyAdmins, notifyUser } = require('./pushNotifications');
const { MODERATION_REMIND_MS, REPLY_MS, summarize } = require('./reviewRules');

// Recorrido de una resena (estados en models/Review.js). Nadie lee la del otro
// hasta que los dos escriben o cierra el plazo; asi las 72 h de una nota baja
// empiezan cuando quien la recibe ya no puede vengarse en la suya.

const PUSH = {
  low: {
    es: ['Recibiste una valoración baja', 'Aún es privada. Tienes 72 h para responder antes de que la revisemos.'],
    en: ['You received a low rating', 'It is still private. You have 72 h to reply before we review it.'],
    fr: ['Vous avez reçu une note basse', 'Elle est encore privée. Vous avez 72 h pour répondre avant notre vérification.'],
  },
  published: {
    es: ['Tienes una reseña nueva', 'Ya puedes leerla y responder.'],
    en: ['You have a new review', 'You can read it and reply now.'],
    fr: ['Vous avez un nouvel avis', 'Vous pouvez le lire et y répondre.'],
  },
  author_published: {
    es: ['Tu reseña ya está publicada', 'Gracias por contar tu experiencia.'],
    en: ['Your review is published', 'Thank you for sharing your experience.'],
    fr: ['Votre avis est publié', 'Merci d\'avoir partagé votre expérience.'],
  },
  changes: {
    es: ['Corrige tu reseña', 'Hay una parte que no cumple las reglas de publicación. Mira cuál y edita el texto.'],
    en: ['Please edit your review', 'Part of it does not follow the publication rules. See which one and edit the text.'],
    fr: ['Corrigez votre avis', 'Une partie ne respecte pas les règles de publication. Voyez laquelle et modifiez le texte.'],
  },
  rejected: {
    es: ['Tu reseña no se publicó', 'No cumple una de las reglas de publicación. Puedes ver cuál en Reseñas.'],
    en: ['Your review was not published', 'It does not follow one of the publication rules. You can see which one in Reviews.'],
    fr: ['Votre avis n\'a pas été publié', 'Il ne respecte pas une des règles de publication. Voyez laquelle dans Avis.'],
  },
  reply_rejected: {
    es: ['Tu respuesta no se publicó', 'No cumple una de las reglas de publicación. Puedes escribir otra.'],
    en: ['Your reply was not published', 'It does not follow one of the publication rules. You can write another one.'],
    fr: ['Votre réponse n\'a pas été publiée', 'Elle ne respecte pas une des règles de publication. Vous pouvez en écrire une autre.'],
  },
};

const pushReview = (userId, kind) => notifyUser(userId, {
  messages: Object.fromEntries(Object.entries(PUSH[kind]).map(([lang, [title, body]]) => [lang, { title, body }])),
  url: '/reviews',
});

const alertAdmins = (tenantId, body) => notifyAdmins(tenantId, {
  title: 'Reseñas por revisar', body, url: '/admin/reviews', tag: 'reviews',
});

// Las de huespedes sobre un alojamiento, o sobre los eventos de un organizador.
const ownerReviewFilter = (target) => ({ ...target, reviewer_role: 'tourist', status: 'visible' });

// Lo que espera al admin: resenas en revision y respuestas a las ya publicadas.
const pendingModeration = (tenantId) => ({
  tenant_id: tenantId, $or: [{ status: 'moderation' }, { status: 'visible', 'reply.status': 'pending' }],
});

const publicReview = (r) => ({
  _id: r._id,
  // En publico solo el nombre de pila.
  author: String(r.reviewer_id?.name || '').trim().split(/\s+/)[0],
  listing_title: r.listing_title,
  rating: r.rating,
  aspects: r.aspects || {},
  reasons: r.reasons || [],
  text: r.text,
  submitted_at: r.submitted_at,
  reply: r.reply?.status === 'approved' ? { text: r.reply.text, at: r.reply.at } : null,
});

async function publicReviews(filter) {
  const reviews = await Review.find(filter).sort({ submitted_at: -1 }).populate('reviewer_id', 'name').lean();
  return { summary: summarize(reviews), reviews: reviews.slice(0, 50).map(publicReview) };
}

const propertyReviews = (propertyId, tenantId) => publicReviews(
  ownerReviewFilter({ property_id: propertyId, tenant_id: tenantId }),
);

// Un evento pasa una vez: lo que ayuda a elegir son las resenas del organizador.
async function organizerReviews(experienceId, tenantId) {
  const experience = await Experience.findOne({ _id: experienceId, tenant_id: tenantId }).select('organizer_id');
  if (!experience) return null;
  return publicReviews(ownerReviewFilter({ subject_id: experience.organizer_id, service: 'event', tenant_id: tenantId }));
}

// Resenas de los duenos sobre un cliente. Nunca son publicas: las ven el propio
// cliente y el dueno que recibe su solicitud (sin quien las escribio ni donde).
async function guestReviews(touristId, tenantId) {
  const { summary, reviews } = await publicReviews({
    tenant_id: tenantId, subject_id: touristId, reviewer_role: { $in: ['host', 'organizer'] }, status: 'visible',
  });
  return {
    summary,
    reviews: reviews.slice(0, 5).map(({ author: _author, listing_title: _title, ...review }) => review),
  };
}

// rating 0 = «Nuevo» (menos de MIN_REVIEWS); reviews_count es el total real.
async function recomputePropertyRating(propertyId) {
  const reviews = await Review.find(ownerReviewFilter({ property_id: propertyId })).select('rating submitted_at').lean();
  const { score, count } = summarize(reviews);
  await Property.updateOne({ _id: propertyId }, { rating: score || 0, reviews_count: count });
}

// Cambia de estado solo si nadie lo cambio antes.
async function moveReview(review, from, set) {
  const r = await Review.updateOne({ _id: review._id, status: from }, { $set: set });
  return r.modifiedCount === 1;
}

async function sendToModeration(review, from, set = {}, now = new Date()) {
  const moved = await moveReview(review, from, {
    ...set, status: 'moderation', 'moderation.since': now, 'moderation.reminded_at': null,
  });
  if (moved) alertAdmins(review.tenant_id, 'Hay una reseña esperando revisión.');
  return moved;
}

// Termina el «a ciegas»: la baja va primero, en privado, a quien la recibe.
async function openReview(review, now) {
  if (!review.low) return sendToModeration(review, 'submitted', {}, now);
  const moved = await moveReview(review, 'submitted', { status: 'owner_reply', reply_by: new Date(now.getTime() + REPLY_MS) });
  if (moved) pushReview(review.subject_id, 'low');
  return moved;
}

// Abre las dos resenas de una reserva si ambas partes ya escribieron.
async function openIfBothWrote(bookingId, now = new Date()) {
  const reviews = await Review.find({ booking_id: bookingId });
  if (reviews.length < 2) return 0;
  let opened = 0;
  for (const review of reviews.filter((r) => r.status === 'submitted')) {
    if (await openReview(review, now)) opened += 1;
  }
  return opened;
}

// Job: cierra los plazos (14 dias para escribir, 72 h para responder) y recuerda
// al admin cada 48 h lo que sigue sin revisar. Nunca publica nada solo.
async function runReviewDeadlines(now = new Date()) {
  let moved = 0;
  const waiting = await Review.find({ status: 'submitted' });
  for (const review of waiting) {
    if (!review.blind_until || review.blind_until <= now) moved += await openReview(review, now) ? 1 : 0;
    else moved += await openIfBothWrote(review.booking_id, now);
  }
  const silent = await Review.find({ status: 'owner_reply', reply_by: { $lte: now } });
  for (const review of silent) {
    if (await sendToModeration(review, 'owner_reply', {}, now)) moved += 1;
  }

  const limit = new Date(now.getTime() - MODERATION_REMIND_MS);
  const tenants = await Review.distinct('tenant_id', { $or: [{ status: 'moderation' }, { 'reply.status': 'pending' }] })
    .then((ids) => Promise.all(ids.map(async (tenantId) => {
      const late = {
        ...pendingModeration(tenantId),
        'moderation.since': { $lte: limit },
        $and: [{ $or: [{ 'moderation.reminded_at': null }, { 'moderation.reminded_at': { $lte: limit } }] }],
      };
      const { modifiedCount } = await Review.updateMany(late, { $set: { 'moderation.reminded_at': now } });
      return { tenantId, count: modifiedCount };
    })));
  tenants.filter((t) => t.count > 0).forEach(({ tenantId, count }) => {
    alertAdmins(tenantId, `${count} llevan más de 48 h esperando. No se publican hasta que las revises.`);
  });
  return moved;
}

module.exports = {
  alertAdmins, guestReviews, moveReview, openIfBothWrote, organizerReviews, pendingModeration, propertyReviews,
  pushReview, recomputePropertyRating, runReviewDeadlines, sendToModeration,
};
