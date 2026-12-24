const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  tenant_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tenant',
    required: true,
  },
  // Opcional: muchos duenos (sobre todo en Cuba) no usan correo. Se entra con el
  // telefono o con el correo (utils/accountContact.js).
  email: {
    type: String,
    lowercase: true,
    trim: true,
    // Cualquier dominio con TLD de 2+ letras (.travel, .tours, .info...).
    match: [/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/, 'Invalid email'],
  },
  phone: {
    type: String,
    // Obligatorio al registrarse para todos (routes/auth.js) y no se puede
    // borrar del perfil. El modelo solo lo exige a organizadores para no romper
    // cuentas antiguas sin telefono: el login las manda a su perfil
    // (phone_missing) y requirePhone no las deja publicar hasta agregarlo.
    required: function () { return this.role === 'organizer'; },
  },
  phone_whatsapp: {
    type: Boolean,
    default: false,
  },
  whatsapp_phone: String,
  // Suspendido por un 10 % vencido (utils/commissions.js): sus anuncios estan
  // ocultos y no recibe reservas nuevas. No toca `status`: sigue entrando,
  // ve sus reservas y sus deudas. null = al dia.
  debt_suspended_at: { type: Date, default: null },
  // Anuncios ocultos por 2 marcas (utils/faults.js) hasta que el admin lo
  // revise. Independiente de la deuda. null = visibles.
  marks_suspended_at: { type: Date, default: null },
  // Reputacion como cliente o como dueno (utils/bookingRules.js): medias marcas
  // por cancelar tarde y marcas enteras por no presentarse. Caducan al ano sin
  // faltas nuevas. limits_lifted: el admin le quito el limite de 2 marcas.
  // Correo confirmado con el enlace (paso 3d). Mientras no haya proveedor de
  // correo, la verificacion esta apagada y no se exige.
  email_verified_at: Date,
  reliability: {
    marks: { type: Number, default: 0 },
    last_fault_at: Date,
    limits_lifted: { type: Boolean, default: false },
  },
  name: {
    type: String,
    required: [true, 'Name is required'],
    trim: true,
  },
  role: {
    type: String,
    enum: ['tourist', 'host', 'admin', 'organizer'],
    required: true,
  },
  profile: {
    avatar_url: String,
    bio: String,
    verified: { type: Boolean, default: false },
    verification_date: Date,
  },
  password_hash: {
    type: String,
    required: [true, 'Password is required'],
    select: false,
  },
  auth: {
    last_login: Date,
    login_count: { type: Number, default: 0 },
    ip_addresses: [String],
  },
  status: {
    type: String,
    enum: ['active', 'inactive', 'suspended'],
    default: 'active',
  },
  host_status: {
    type: String,
    enum: ['pending', 'approved', 'rejected'],
    default: 'pending',
  },
  host_status_reason: String,
  host_approved_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  host_fee_waived_until: Date,
  organizer_status: {
    type: String,
    enum: ['pending', 'approved', 'rejected'],
    default: 'pending',
  },
  organizer_status_reason: String,
  organizer_approved_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  refresh_token: {
    type: String,
    select: false,
  },
  two_factor: {
    enabled: { type: Boolean, default: false },
    secret: { type: String, select: false },
    backup_codes: { type: [String], select: false },
    // Ultimo paso TOTP aceptado (anti-replay).
    last_used_step: { type: Number, select: false },
  },
  tourist_onboarding: {
    welcome_seen: { type: Boolean, default: false },
    terms_viewed: { type: Boolean, default: false },
  },
  password_reset_token: {
    type: String,
    select: false,
  },
  password_reset_expires: {
    type: Date,
    select: false,
  },
  // Por donde pidio el enlace, y si ya salio solo por correo (entonces el admin
  // no lo ve en su lista: generar otro anularia el enviado).
  password_reset_channel: { type: String, enum: ['email', 'whatsapp', 'sms'], select: false },
  password_reset_auto: { type: Boolean, select: false },
  // Los tokens emitidos antes de esta fecha dejan de valer (cambio de
  // contrasena, rechazo de la cuenta). Va redondeada al segundo, como el
  // `iat` del JWT, para no invalidar el token del login que viene justo despues.
  tokens_valid_after: Date,
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
});

const nowToTheSecond = () => new Date(Math.floor(Date.now() / 1000) * 1000);

userSchema.pre('save', async function () {
  if (!this.isModified('password_hash')) return;
  const salt = await bcrypt.genSalt(10);
  this.password_hash = await bcrypt.hash(this.password_hash, salt);
  // Con la contrasena nueva, las sesiones abiertas (p. ej. la de quien la robo)
  // se cierran al momento, no cuando vence su token.
  if (!this.isNew) this.tokens_valid_after = nowToTheSecond();
});

// Cierra al momento todas las sesiones de la cuenta (no guarda).
userSchema.methods.revokeSessions = function () {
  this.refresh_token = null;
  this.tokens_valid_after = nowToTheSecond();
};

// true si el token se emitio antes de la ultima revocacion.
userSchema.methods.tokenRevoked = function (decoded) {
  return Boolean(this.tokens_valid_after) && decoded.iat * 1000 < this.tokens_valid_after.getTime();
};

userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password_hash);
};

// Unicos solo si existen: hay cuentas sin correo y cuentas antiguas sin telefono.
userSchema.index({ tenant_id: 1, email: 1 }, { unique: true, partialFilterExpression: { email: { $gt: '' } } });
userSchema.index({ tenant_id: 1, phone: 1 }, { unique: true, partialFilterExpression: { phone: { $gt: '' } } });

module.exports = mongoose.model('User', userSchema);
