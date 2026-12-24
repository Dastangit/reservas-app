const Review = require('../models/Review');
const { logAdminAction } = require('../utils/auditLog');
const { parsePagination } = require('../utils/helpers');
const { SERVICES, caseActions, findCase, reviewDeadline } = require('../utils/noShow');
const { ownPrivateImages, privateImageUrl, uploadPrivateImage } = require('../utils/privateImages');
const { notifyAdmins } = require('../utils/pushNotifications');
const { MAX_EVIDENCE, parseReview, subjectFor } = require('../utils/reviewRules');
const {
  alertAdmins, guestReviews, moveReview, openIfBothWrote, organizerReviews, pendingModeration, propertyReviews,
  pushReview, recomputePropertyRating, sendToModeration,
} = require('../utils/reviews');
const { hasAllowedImageSignature } = require('./uploadController');

const DAY_MS = 24 * 60 * 60 * 1000;
const fail = (res, status, code, error) => res.status(status).json({ success: false, code, error });
const idOf = (ref) => ref?._id || ref;

// ===== Publicas =====

exports.getPropertyReviews = async (req, res, next) => {
  try {
    res.json({ success: true, data: await propertyReviews(req.params.id, req.tenantId) });
  } catch (error) {
    next(error);
  }
};

exports.getExperienceReviews = async (req, res, next) => {
  try {
    const data = await organizerReviews(req.params.id, req.tenantId);
    if (!data) return res.status(404).json({ success: false, error: 'Experience not found' });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

// ===== Cliente y dueno =====

// La reserva terminada, si es suya, y de que lado esta quien escribe.
async function loadForReview(req, service, bookingId) {
  const booking = await findCase(service, { _id: bookingId, tenant_id: req.tenantId, status: 'completed' });
  const me = String(req.user._id);
  if (!booking) return {};
  if (String(booking.tourist_id) === me) return { booking, side: 'client' };
  if (String(booking[SERVICES[service].ownerField]) === me) return { booking, side: 'owner' };
  return {};
}

// Lo que necesita el formulario: que se califica y si aun se puede.
exports.getReviewForm = async (req, res, next) => {
  try {
    const { service } = req.query;
    const { booking, side } = await loadForReview(req, service, req.query.booking_id);
    if (!booking) return fail(res, 404, 'review_not_found', 'Completed booking not found');
    const written = await Review.exists({ booking_id: booking._id, reviewer_id: req.user._id });
    res.json({
      success: true,
      data: {
        subject: subjectFor(service, side),
        title: SERVICES[service].title(booking),
        deadline: reviewDeadline(service, booking),
        can_review: caseActions(service, booking, side).review && !written,
        already_written: Boolean(written),
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.submitReview = async (req, res, next) => {
  try {
    const { service = 'stay', booking_id: bookingId } = req.body;
    const { booking, side } = await loadForReview(req, service, bookingId);
    if (!booking) return fail(res, 404, 'review_not_found', 'Completed booking not found');
    if (!caseActions(service, booking, side).review) {
      return fail(res, 400, 'review_closed', 'The time to review this booking is over');
    }
    const parsed = parseReview(subjectFor(service, side), req.body);
    if (parsed.error) return fail(res, 400, parsed.code, parsed.error);
    const evidence = ownPrivateImages(req.body.evidence, req.user._id, MAX_EVIDENCE);
    if (!evidence) return fail(res, 400, 'review_evidence', 'Invalid images');

    const s = SERVICES[service];
    let review;
    try {
      review = await Review.create({
        ...parsed.value,
        tenant_id: req.tenantId,
        service,
        booking_id: booking._id,
        property_id: service === 'stay' ? idOf(booking.property_id) : undefined,
        experience_id: service === 'event' ? idOf(booking.experience_id) : undefined,
        listing_title: s.title(booking),
        reviewer_id: req.user._id,
        reviewer_role: side === 'client' ? 'tourist' : s.ownerField.replace('_id', ''),
        subject_id: side === 'client' ? booking[s.ownerField] : booking.tourist_id,
        evidence,
        blind_until: reviewDeadline(service, booking),
      });
    } catch (error) {
      if (error.code === 11000) return fail(res, 400, 'review_exists', 'You have already reviewed this booking');
      throw error;
    }
    await openIfBothWrote(booking._id);
    res.status(201).json({ success: true, data: { review_id: review._id } });

    // Pedir adelantos esta prohibido: el admin lo sabe sin esperar a la revision.
    if (review.reasons.includes('advance_payment')) {
      notifyAdmins(req.tenantId, {
        title: 'Un cliente dice que le pidieron un adelanto',
        body: `Reserva …${String(booking._id).slice(-6)}. Lo cuenta en su reseña.`,
        url: '/admin/reviews',
      });
    }
  } catch (error) {
    next(error);
  }
};

exports.uploadEvidence = async (req, res, _next) => {
  if (!req.file || !hasAllowedImageSignature(req.file.buffer)) {
    return fail(res, 400, 'review_evidence', 'The file is not a valid JPG, PNG or WebP image');
  }
  try {
    res.status(201).json({ success: true, data: await uploadPrivateImage(req.file.buffer, req.user._id) });
  } catch (error) {
    console.error('[Resenas] No se pudo subir la prueba:', error.message);
    fail(res, 502, 'review_upload', 'The image could not be uploaded');
  }
};

// Reservas terminadas que aun puede resenar.
async function pendingToWrite(req, writtenIds) {
  const me = req.user._id;
  const lists = await Promise.all(Object.entries(SERVICES).map(async ([service, s]) => {
    const bookings = await s.Model.find({
      tenant_id: req.tenantId,
      status: 'completed',
      $or: [{ tourist_id: me }, { [s.ownerField]: me }],
      _id: { $nin: writtenIds },
      // Holgado: el plazo exacto lo decide caseActions.
      updated_at: { $gte: new Date(Date.now() - 60 * DAY_MS) },
    }).sort({ updated_at: -1 }).limit(100).populate(s.listingField, s.listingSelect);
    return bookings.map((b) => ({ b, side: String(b.tourist_id) === String(me) ? 'client' : 'owner' }))
      .filter(({ b, side }) => caseActions(service, b, side).review)
      .map(({ b, side }) => ({
        service, booking_id: b._id, title: s.title(b), subject: subjectFor(service, side), deadline: reviewDeadline(service, b),
      }));
  }));
  return lists.flat().sort((a, b) => a.deadline - b.deadline);
}

const canReply = (r) => ['owner_reply', 'visible'].includes(r.status) && !['pending', 'approved'].includes(r.reply?.status);
const ownView = (r) => ({
  _id: r._id,
  subject: subjectFor(r.service, r.reviewer_role === 'tourist' ? 'client' : 'owner'),
  title: r.listing_title,
  rating: r.rating,
  aspects: r.aspects,
  reasons: r.reasons,
  text: r.text,
  submitted_at: r.submitted_at,
  status: r.status,
});

exports.getMine = async (req, res, next) => {
  try {
    const base = { tenant_id: req.tenantId };
    const me = req.user._id;
    const [written, received] = await Promise.all([
      Review.find({ ...base, reviewer_id: me }).sort({ submitted_at: -1 }).lean(),
      // Una recibida se ve al publicarse o, si es baja, desde que se le consulta.
      Review.find({
        ...base,
        subject_id: me,
        $or: [{ status: { $in: ['visible', 'owner_reply'] } }, { status: 'moderation', low: true }],
      }).sort({ submitted_at: -1 }).lean(),
    ]);
    res.json({
      success: true,
      data: {
        to_write: await pendingToWrite(req, written.map((r) => r.booking_id)),
        received: received.map((r) => ({
          ...ownView(r), reply: r.reply, reply_by: r.status === 'owner_reply' ? r.reply_by : undefined, can_reply: canReply(r),
        })),
        written: written.map((r) => ({
          ...ownView(r),
          // El autor no ve la respuesta hasta que se publica, ni que hay una nota baja en tramite.
          status: r.status === 'owner_reply' ? 'moderation' : r.status,
          reply: r.status === 'visible' && r.reply?.status === 'approved' ? r.reply : undefined,
          rule: ['rejected', 'changes_requested'].includes(r.status) ? r.moderation?.rule : undefined,
          note: ['rejected', 'changes_requested'].includes(r.status) ? r.moderation?.note : undefined,
        })),
        guest: req.user.role === 'tourist' ? (await guestReviews(me, req.tenantId)).summary : undefined,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Quien recibio la resena responde una vez; la respuesta pasa por el admin.
exports.replyReview = async (req, res, next) => {
  try {
    const review = await Review.findOne({ _id: req.params.id, tenant_id: req.tenantId, subject_id: req.user._id });
    if (!review) return fail(res, 404, 'review_not_found', 'Review not found');
    if (!canReply(review)) return fail(res, 400, 'review_reply_closed', 'You cannot reply to this review');
    const evidence = ownPrivateImages(req.body.evidence, req.user._id, MAX_EVIDENCE);
    if (!evidence) return fail(res, 400, 'review_evidence', 'Invalid images');
    const now = new Date();
    const set = { reply: { text: req.body.text, at: now, evidence, status: 'pending' } };
    let done;
    if (review.status === 'owner_reply') {
      done = await sendToModeration(review, 'owner_reply', set, now);
    } else {
      const r = await Review.updateOne(
        { _id: review._id, status: 'visible', 'reply.status': { $nin: ['pending', 'approved'] } },
        { $set: { ...set, 'moderation.since': now, 'moderation.reminded_at': null } },
      );
      done = r.modifiedCount === 1;
      if (done) alertAdmins(req.tenantId, 'Hay una respuesta a una reseña esperando revisión.');
    }
    if (!done) return fail(res, 409, 'review_changed', 'The review changed, reload and try again');
    res.json({ success: true, data: { review_id: review._id } });
  } catch (error) {
    next(error);
  }
};

// El autor corrige el texto que el admin le devolvio (la nota no cambia).
exports.correctReview = async (req, res, next) => {
  try {
    const review = await Review.findOne({ _id: req.params.id, tenant_id: req.tenantId, reviewer_id: req.user._id });
    if (!review) return fail(res, 404, 'review_not_found', 'Review not found');
    if (review.low && !req.body.text) return fail(res, 400, 'review_text', 'Explain the low rating');
    if (!await sendToModeration(review, 'changes_requested', { text: req.body.text })) {
      return fail(res, 400, 'review_changed', 'This review cannot be edited now');
    }
    res.json({ success: true, data: { review_id: review._id } });
  } catch (error) {
    next(error);
  }
};

// ===== Admin =====

const QUEUES = {
  pending: (tenantId) => pendingModeration(tenantId),
  waiting: (tenantId) => ({ tenant_id: tenantId, status: { $in: ['submitted', 'owner_reply', 'changes_requested'] } }),
  published: (tenantId) => ({ tenant_id: tenantId, status: 'visible' }),
  rejected: (tenantId) => ({ tenant_id: tenantId, status: 'rejected' }),
};

const withLinks = (images) => (images || []).map(privateImageUrl);

exports.getAdminReviews = async (req, res, next) => {
  try {
    const state = Object.hasOwn(QUEUES, req.query.state) ? req.query.state : 'pending';
    const { page, limit, skip } = parsePagination(req.query);
    const filter = QUEUES[state](req.tenantId);
    const sort = state === 'pending' ? { 'moderation.since': 1 } : { submitted_at: -1 };
    const [reviews, total] = await Promise.all([
      Review.find(filter).sort(sort).skip(skip).limit(limit)
        .populate('reviewer_id', 'name role').populate('subject_id', 'name role').lean(),
      Review.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: {
        reviews: reviews.map((r) => ({
          ...ownView(r),
          service: r.service,
          booking_id: r.booking_id,
          author: r.reviewer_id?.name,
          recipient: r.subject_id?.name,
          reply_by: r.reply_by,
          blind_until: r.blind_until,
          moderation: r.moderation,
          evidence: withLinks(r.evidence),
          reply: r.reply?.text ? { ...r.reply, evidence: withLinks(r.reply.evidence) } : null,
        })),
        total_count: total,
        page,
        per_page: limit,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Cada decision: desde que estados vale, que cambia y a quien avisa. El admin no
// toca la nota ni el texto, y solo puede rechazar citando una regla publicada.
const DECISIONS = {
  publish: {
    from: ['moderation', 'rejected'],
    set: (r, now) => ({
      status: 'visible', revealed_at: now, ...(r.reply?.status === 'pending' ? { 'reply.status': 'approved' } : {}),
    }),
    notify: (r) => { pushReview(r.reviewer_id, 'author_published'); pushReview(r.subject_id, 'published'); },
  },
  reject: { from: ['moderation', 'visible'], rule: true, set: () => ({ status: 'rejected' }), notify: (r) => pushReview(r.reviewer_id, 'rejected') },
  changes: { from: ['moderation'], rule: true, set: () => ({ status: 'changes_requested' }), notify: (r) => pushReview(r.reviewer_id, 'changes') },
  publish_reply: { from: ['visible'], reply: true, set: () => ({ 'reply.status': 'approved' }), notify: () => {} },
  reject_reply: {
    from: ['moderation', 'visible'],
    reply: true,
    rule: true,
    set: (r, now, rule) => ({ 'reply.status': 'rejected', 'reply.rule': rule }),
    notify: (r) => pushReview(r.subject_id, 'reply_rejected'),
  },
};
const DECISION_NAMES = Object.keys(DECISIONS);
exports.DECISION_NAMES = DECISION_NAMES;

exports.moderateReview = async (req, res, next) => {
  try {
    const { action, rule, note } = req.body;
    const decision = DECISIONS[action];
    const review = await Review.findOne({ _id: req.params.id, tenant_id: req.tenantId });
    if (!review) return fail(res, 404, 'review_not_found', 'Review not found');
    if (decision.rule && !rule) return fail(res, 400, 'review_rule', 'Choose the rule it does not follow');
    if (!decision.from.includes(review.status) || (decision.reply && review.reply?.status !== 'pending')) {
      return fail(res, 409, 'review_changed', 'The review changed, reload and try again');
    }
    const now = new Date();
    const set = decision.set(review, now, rule);
    if (!decision.reply) {
      Object.assign(set, {
        'moderation.rule': decision.rule ? rule : null, 'moderation.note': note || null, 'moderation.by': req.user._id, 'moderation.at': now,
      });
    }
    if (!await moveReview(review, review.status, set)) return fail(res, 409, 'review_changed', 'The review changed, reload and try again');
    if (review.property_id && review.reviewer_role === 'tourist') await recomputePropertyRating(review.property_id);
    res.json({ success: true, data: { review_id: review._id } });

    decision.notify(review);
    logAdminAction({
      tenant_id: req.tenantId,
      admin_id: req.user._id,
      action: `review_${action}`,
      target_type: 'Review',
      target_id: review._id,
      metadata: { rule: decision.rule ? rule : undefined, note },
    });
  } catch (error) {
    next(error);
  }
};
