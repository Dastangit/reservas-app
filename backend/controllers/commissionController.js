const mongoose = require('mongoose');
const Commission = require('../models/Commission');
const PushSubscription = require('../models/PushSubscription');
const User = require('../models/User');
const { logAdminAction } = require('../utils/auditLog');
const { clientIp } = require('../utils/clientIp');
const { buildWhatsAppLink, whatsappNumber } = require('../utils/whatsapp');
const { reopenIfClear, newPaymentBatch, roundMoney } = require('../utils/commissions');

const OWNER_FIELDS = 'name email phone phone_whatsapp whatsapp_phone role debt_suspended_at';
const MAX_BATCH = 100;

const isOverdue = (c, now = new Date()) => c.status === 'open' && c.due_at <= now;
const withOverdue = (c, now) => ({ ...c.toObject(), overdue: isOverdue(c, now) });

// Totales abiertos por moneda (sin conversiones).
const openTotals = (commissions) => {
  const totals = {};
  for (const c of commissions) {
    if (c.status !== 'open') continue;
    totals[c.currency] = roundMoney((totals[c.currency] || 0) + c.amount);
  }
  return totals;
};

// ===== ADMIN =====

// ?status=open|overdue|paid|waived  ?owner_id=
exports.getCommissions = async (req, res, next) => {
  try {
    const now = new Date();
    const filter = { tenant_id: req.tenantId };
    const { status, owner_id: ownerId } = req.query;
    if (status === 'overdue') Object.assign(filter, { status: 'open', due_at: { $lte: now } });
    else if (['open', 'paid', 'waived'].includes(status)) filter.status = status;
    if (ownerId) {
      if (!mongoose.isValidObjectId(ownerId)) return res.status(400).json({ success: false, error: 'Invalid owner' });
      filter.owner_id = ownerId;
    }
    const commissions = await Commission.find(filter)
      .populate('owner_id', OWNER_FIELDS)
      .sort({ status: 1, due_at: 1 })
      .limit(500);
    res.json({ success: true, data: { commissions: commissions.map((c) => withOverdue(c, now)) } });
  } catch (error) {
    next(error);
  }
};

// Registra un pago (hecho fuera de la plataforma) que salda una o varias
// deudas abiertas de UN mismo dueno.
exports.registerPayment = async (req, res, next) => {
  try {
    const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(String))];
    if (ids.length === 0 || ids.length > MAX_BATCH || !ids.every((id) => mongoose.isValidObjectId(id))) {
      return res.status(400).json({ success: false, error: 'Select the debts to mark as paid' });
    }
    const method = String(req.body.method || '').trim().slice(0, 60);
    if (!method) return res.status(400).json({ success: false, error: 'Payment method is required' });
    const reference = String(req.body.reference || '').trim().slice(0, 200);
    const notes = String(req.body.notes || '').trim().slice(0, 500);

    const commissions = await Commission.find({ _id: { $in: ids }, tenant_id: req.tenantId, status: 'open' });
    if (commissions.length !== ids.length) {
      return res.status(400).json({ success: false, error: 'Some debts are not open anymore' });
    }
    const owners = new Set(commissions.map((c) => String(c.owner_id)));
    if (owners.size !== 1) {
      return res.status(400).json({ success: false, error: 'All debts must belong to the same owner' });
    }

    const now = new Date();
    const batch = newPaymentBatch();
    const result = await Commission.updateMany(
      { _id: { $in: ids }, tenant_id: req.tenantId, status: 'open' },
      {
        $set: {
          status: 'paid',
          paid_at: now,
          paid_method: method,
          paid_reference: reference || undefined,
          payment_batch: batch,
          paid_by: req.user._id,
          ...(notes ? { notes } : {}),
        },
      },
    );

    const ownerId = commissions[0].owner_id;
    const reopened = await reopenIfClear(req.tenantId, ownerId, now);
    logAdminAction({
      tenant_id: req.tenantId,
      admin_id: req.user._id,
      action: 'register_commission_payment',
      target_type: 'Commission',
      target_id: ownerId,
      metadata: { batch, ids, totals: openTotals(commissions), method, reopened },
      ip_address: clientIp(req),
    });

    res.json({ success: true, data: { paid: result.modifiedCount, payment_batch: batch, reopened } });
  } catch (error) {
    next(error);
  }
};

exports.waiveCommission = async (req, res, next) => {
  try {
    const reason = String(req.body.reason || '').trim().slice(0, 500);
    if (!reason) return res.status(400).json({ success: false, error: 'A reason is required' });
    const commission = await Commission.findOneAndUpdate(
      { _id: req.params.id, tenant_id: req.tenantId, status: 'open' },
      { $set: { status: 'waived', waived_reason: reason, paid_by: req.user._id } },
      { returnDocument: 'after' },
    );
    if (!commission) return res.status(404).json({ success: false, error: 'Open debt not found' });

    const reopened = await reopenIfClear(req.tenantId, commission.owner_id);
    logAdminAction({
      tenant_id: req.tenantId,
      admin_id: req.user._id,
      action: 'waive_commission',
      target_type: 'Commission',
      target_id: commission._id,
      metadata: { amount: commission.amount, currency: commission.currency, reason, reopened },
      ip_address: clientIp(req),
    });
    res.json({ success: true, data: { commission_id: commission._id, status: 'waived', reopened } });
  } catch (error) {
    next(error);
  }
};

// Corrige el importe (p. ej. el cliente se quedo una noche mas): mientras no
// se puedan modificar reservas, lo hace el admin con una nota obligatoria.
exports.adjustCommission = async (req, res, next) => {
  try {
    const amount = Number(req.body.amount);
    const note = String(req.body.note || '').trim().slice(0, 500);
    if (!(amount > 0) || !Number.isFinite(amount)) {
      return res.status(400).json({ success: false, error: 'Amount must be greater than 0 (to cancel the debt, waive it)' });
    }
    if (!note) return res.status(400).json({ success: false, error: 'A note is required' });

    const commission = await Commission.findOne({ _id: req.params.id, tenant_id: req.tenantId, status: 'open' });
    if (!commission) return res.status(404).json({ success: false, error: 'Open debt not found' });

    const from = commission.amount;
    const to = roundMoney(amount);
    commission.adjustments.push({ from, to, note, by: req.user._id, at: new Date() });
    commission.amount = to;
    await commission.save();

    logAdminAction({
      tenant_id: req.tenantId,
      admin_id: req.user._id,
      action: 'adjust_commission',
      target_type: 'Commission',
      target_id: commission._id,
      metadata: { from, to, currency: commission.currency, note },
      ip_address: clientIp(req),
    });
    res.json({ success: true, data: { commission: withOverdue(commission) } });
  } catch (error) {
    next(error);
  }
};

const WHATSAPP_TEXT = {
  es: (name, lines, suspended) => `Hola ${name}, te escribimos de Elysio. Tienes pendiente el 10 % de estos servicios:\n${lines}\n`
    + (suspended ? 'Tus anuncios están ocultos hasta que se registre el pago. ' : 'El plazo es de 7 días desde que termina cada servicio. ')
    + 'Respóndenos por aquí para acordar cómo pagarlo. ¡Gracias!',
  en: (name, lines, suspended) => `Hi ${name}, this is Elysio. You have the 10% pending for these services:\n${lines}\n`
    + (suspended ? 'Your listings are hidden until the payment is recorded. ' : 'Each one is due 7 days after the service ends. ')
    + 'Reply here so we can agree on how to pay it. Thank you!',
  fr: (name, lines, suspended) => `Bonjour ${name}, ici Elysio. Vous avez les 10 % en attente pour ces services :\n${lines}\n`
    + (suspended ? 'Vos annonces sont masquées jusqu’à l’enregistrement du paiement. ' : 'Chacun est dû 7 jours après la fin du service. ')
    + 'Répondez-nous ici pour convenir du paiement. Merci !',
};

// Recordatorio de WhatsApp ya escrito con todas las deudas abiertas del dueno,
// para que el admin lo envie a mano (no se usa ninguna API de pago).
exports.getOwnerWhatsAppLink = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.ownerId)) {
      return res.status(400).json({ success: false, error: 'Invalid owner' });
    }
    const owner = await User.findOne({ _id: req.params.ownerId, tenant_id: req.tenantId }).select(OWNER_FIELDS);
    if (!owner) return res.status(404).json({ success: false, error: 'Owner not found' });
    const number = whatsappNumber(owner);
    if (!number) return res.status(400).json({ success: false, error: 'This owner has no WhatsApp number' });

    const open = await Commission.find({ tenant_id: req.tenantId, owner_id: owner._id, status: 'open' }).sort({ due_at: 1 });
    if (open.length === 0) return res.status(400).json({ success: false, error: 'This owner has no open debts' });

    const sub = await PushSubscription.findOne({ user_id: owner._id }).sort({ created_at: -1 }).select('lang');
    const lang = WHATSAPP_TEXT[req.query.lang] ? req.query.lang : (sub?.lang || 'es');
    const lines = open
      .map((c) => `- ${c.listing_title || c.service_type}: ${c.amount} ${c.currency} (${c.due_at.toISOString().slice(0, 10)})`)
      .join('\n');
    const url = buildWhatsAppLink(number, WHATSAPP_TEXT[lang](owner.name, lines, Boolean(owner.debt_suspended_at)));
    res.json({ success: true, data: { url } });
  } catch (error) {
    next(error);
  }
};

// ===== DUENO =====

// Sus deudas (abiertas primero) y si esta suspendido.
exports.getMyCommissions = async (req, res, next) => {
  try {
    const now = new Date();
    const filter = { tenant_id: req.tenantId, owner_id: req.user._id };
    const [open, closed, me] = await Promise.all([
      Commission.find({ ...filter, status: 'open' }).sort({ due_at: 1 }),
      Commission.find({ ...filter, status: { $ne: 'open' } }).sort({ updated_at: -1 }).limit(50),
      User.findById(req.user._id).select('debt_suspended_at'),
    ]);
    res.json({
      success: true,
      data: {
        commissions: [...open, ...closed].map((c) => withOverdue(c, now)),
        open_totals: openTotals(open),
        next_due_at: open[0]?.due_at || null,
        suspended_at: me?.debt_suspended_at || null,
      },
    });
  } catch (error) {
    next(error);
  }
};
