import { Router } from 'express';
import { db } from '../db.js';
import {
  listPlanning,
  getReservationDetail,
  setReservationNote,
  moveReservation,
  adminCancelReservation,
  adminDeleteReservation,
  processStripeRefundForReservation,
  resolveRefundedReservation,
  listCancelledRefundTasks,
  dismissCancelledRefund,
  reserve,
  reserveBatch,
  listReservationHistory,
  listMemberReservationHistory,
  getReservationHistoryDetail,
} from '../lib/booking.js';
import { toUtcIso, parisDateKey } from '../lib/time.js';
import { listClosures, listClosuresOverlapping, listUpcomingClosures, createClosure, deleteClosure } from '../lib/closures.js';
import { ensureVoucherForReservation, revokeVoucherForReservation } from '../lib/unifi.js';
import { ensureAccessPinForReservation, revokeAccessForReservation } from '../lib/unifiAccess.js';
import {
  listReservationsMissingCodes,
  regenerateReservationCodes,
  finalizeReservationCodesAndNotify,
  saveManualCodes,
  hasCompleteCodes,
} from '../lib/codeRecovery.js';
import { addHold, listCart, removeHold, checkoutFree } from '../lib/cart.js';
import { listStalePendingOrders, getPendingOrder, fulfillOrder, attachReceipt, abandonOrder } from '../lib/orders.js';
import { retrieveCheckoutSession, getReceiptUrl } from '../lib/stripe.js';
import { requireAdmin, sendBusinessError } from '../middleware.js';
import { config } from '../config.js';
import { adminSetPassword, createResetToken, forcePasswordChange } from '../lib/passwords.js';
import { adminUpdateUser, adminCreateUser, deleteUserAccount, cancelAccountDeletion } from '../lib/users.js';
import {
  sendPasswordResetEmail,
  sendReservationNotification,
  sendBookingConfirmation,
  previewBookingConfirmation,
  sendMissingCodesAlert,
  buildAdminGrantedSubscriptionEmail,
  sendAdminGrantedSubscriptionEmail,
  previewAdminWelcomeEmail,
  sendAdminWelcomeEmail,
  previewForcePasswordChangeEmail,
  sendForcePasswordChangeEmail,
  sendAccountDeletionConfirmedEmail,
} from '../lib/mailer.js';
import { defaultSpaceContent } from '../lib/spaceContent.js';
import { safeName, purgeSpaceFrame } from '../lib/media.js';
import { getDashboardStats } from '../lib/dashboard.js';
import { securityEvent } from '../lib/audit.js';
import { adminMarkVerified } from '../lib/emailVerification.js';
import {
  moveToTrash,
  listTrash,
  restoreTrashItem,
  permanentlyDeleteTrashItem,
  emptyTrash,
} from '../lib/trash.js';
import {
  adminGrantSubscription,
  adminRevokeSubscription,
  expireAdminSubscriptionIfDue,
} from '../lib/subscriptions.js';
import {
  listProspects,
  countsByStatus,
  setProspectStatus,
  setProspectNote,
  deleteProspect,
  exportCsv,
} from '../lib/prospects.js';
import { listPromos, createPromo, updatePromo, deletePromo } from '../lib/promos.js';
import { syncUser, deleteContactFromBrevo } from '../lib/newsletter.js';
import { syncUserToQonto } from '../lib/qonto.js';

export const adminRouter = Router();

// TOUTES les routes de ce routeur exigent le rôle `admin`. Le contrôle est posé
// une fois, au niveau du routeur : ajouter une route ici ne peut pas, par
// oubli, créer un point d'entrée non protégé (défense en profondeur contre
// l'élévation de privilèges verticale, OWASP A01).
adminRouter.use(requireAdmin);

// ── Tableau de bord : indicateurs agrégés ────────────────────────────────────
adminRouter.get('/dashboard', (_req, res) => {
  try {
    res.json(getDashboardStats());
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

// ── Espaces : CRUD (zones et salles, une seule table) ────────────────────────
const insertSpace = db.prepare(
  `INSERT INTO spaces (name, kind, category, online_bookable, quote_available, capacity, exclusive, privatizable, credits_per_hour,
                       price_per_hour_cents, price_half_day_cents, price_day_cents,
                       color, description, tagline, amenities, photo, position, active)
   VALUES (@name, @kind, @category, @online_bookable, @quote_available, @capacity, @exclusive, @privatizable, @credits_per_hour,
           @price_per_hour_cents, @price_half_day_cents, @price_day_cents,
           @color, @description, @tagline, @amenities, @photo, @position, @active)`
);

// Euros (saisis dans l'admin) → centimes. '' ou absent → null (forfait non proposé).
const eurToCents = (v) => (v == null || v === '' ? null : Math.max(0, Math.round(Number(v) * 100)));

// Catégorie métier valide (ou null). Pilote la tarification et la réservabilité.
// Accroche : chaîne vide = pas d'accroche propre → NULL (phrase par défaut).
const normTagline = (v) => {
  const t = String(v ?? '').trim();
  return t ? t : null;
};

// Ordre d'affichage : entier positif ; toute saisie invalide retombe sur 0.
const normPosition = (v) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const SPACE_CATEGORIES = ['OPEN_SPACE', 'MEETING_ROOM', 'CONFIDENTIAL', 'PRIVATE_OFFICE'];
const normCategory = (v) => (SPACE_CATEGORIES.includes(v) ? v : null);

adminRouter.get('/spaces', (_req, res) => {
  res.json({ spaces: db.prepare(`SELECT * FROM spaces ORDER BY position, kind, name`).all() });
});

adminRouter.post('/spaces', (req, res) => {
  try {
    const b = req.body || {};
    const kind = b.kind === 'room' ? 'room' : 'zone';
    const category = normCategory(b.category);
    // Un bureau privé est une pièce unique qui se réserve en entier au forfait :
    // on force « exclusif » et on interdit la privatisation, quelles que soient
    // les valeurs reçues (sinon : sur-booking et tarif multiplié par place).
    const exclusive = category === 'PRIVATE_OFFICE' ? 1 : (b.exclusive ? 1 : 0);
    // Exclusif : la capacité = nb d'occupants (info). Inventaire : nb de places.
    const capacity = Math.max(1, Number(b.capacity) || 1);
    const defaults = defaultSpaceContent(kind);
    const space = {
      name: String(b.name || '').trim(),
      kind,
      category,
      online_bookable: b.online_bookable ? 1 : 0,
      quote_available: b.quote_available ? 1 : 0,
      capacity,
      exclusive,
      privatizable: category !== 'PRIVATE_OFFICE' && !exclusive && b.privatizable ? 1 : 0,
      price_per_hour_cents: eurToCents(b.price_per_hour) ?? 0,
      price_half_day_cents: eurToCents(b.price_half_day),
      price_day_cents: eurToCents(b.price_day),
      credits_per_hour: 0, // LEGACY (plus utilisé)
      color: b.color || '#1C3155',
      description: b.description != null ? String(b.description) : defaults.description,
      tagline: normTagline(b.tagline),
      amenities: b.amenities != null ? String(b.amenities) : defaults.amenities,
      position: normPosition(b.position),
      // Nom de fichier réduit à un nom nu : la valeur ne sert ensuite qu'à
      // construire une URL /api/media, jamais un chemin de système de fichiers.
      photo: safeName(b.photo) || null,
      active: b.active === false ? 0 : 1,
    };
    if (!space.name) return res.status(400).json({ error: 'NOM_REQUIS' });
    const info = insertSpace.run(space);
    res.status(201).json({ space: db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(info.lastInsertRowid) });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

adminRouter.put('/spaces/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id);
  if (!existing) return res.status(404).json({ error: 'ESPACE_INTROUVABLE' });

  const b = req.body || {};
  const kind = b.kind === 'room' || b.kind === 'zone' ? b.kind : existing.kind;
  const capacity = Math.max(1, Number(b.capacity ?? existing.capacity) || 1);
  const category = b.category !== undefined ? normCategory(b.category) : (existing.category ?? null);
  // Bureau privé : pièce unique réservée en entier (voir POST). Forcé à chaque
  // mise à jour, y compris quand la catégorie ne change pas.
  const exclusive = category === 'PRIVATE_OFFICE' ? 1 : (b.exclusive != null ? (b.exclusive ? 1 : 0) : existing.exclusive);
  const next = {
    name: b.name != null ? String(b.name).trim() : existing.name,
    kind,
    category,
    online_bookable: b.online_bookable != null ? (b.online_bookable ? 1 : 0) : existing.online_bookable,
    quote_available: b.quote_available != null ? (b.quote_available ? 1 : 0) : existing.quote_available,
    capacity,
    exclusive,
    privatizable: exclusive ? 0 : (b.privatizable != null ? (b.privatizable ? 1 : 0) : existing.privatizable),
    price_per_hour_cents: b.price_per_hour !== undefined ? (eurToCents(b.price_per_hour) ?? 0) : existing.price_per_hour_cents,
    price_half_day_cents: b.price_half_day !== undefined ? eurToCents(b.price_half_day) : existing.price_half_day_cents,
    price_day_cents: b.price_day !== undefined ? eurToCents(b.price_day) : existing.price_day_cents,
    credits_per_hour: existing.credits_per_hour, // LEGACY
    color: b.color ?? existing.color,
    description: b.description != null ? String(b.description) : existing.description,
    tagline: b.tagline !== undefined ? normTagline(b.tagline) : (existing.tagline ?? null),
    amenities: b.amenities != null ? String(b.amenities) : existing.amenities,
    position: b.position !== undefined ? normPosition(b.position) : existing.position,
    photo: b.photo !== undefined ? (safeName(b.photo) || null) : (existing.photo ?? null),
    active: b.active != null ? (b.active ? 1 : 0) : existing.active,
  };
  db.prepare(
    `UPDATE spaces SET name=@name, kind=@kind, category=@category, online_bookable=@online_bookable, quote_available=@quote_available, capacity=@capacity, exclusive=@exclusive, privatizable=@privatizable,
        credits_per_hour=@credits_per_hour,
        price_per_hour_cents=@price_per_hour_cents, price_half_day_cents=@price_half_day_cents, price_day_cents=@price_day_cents,
        color=@color,
        description=@description, tagline=@tagline, amenities=@amenities, photo=@photo,
        position=@position, active=@active WHERE id=@id`
  ).run({ ...next, id });
  // Le cadrage appartient à la photo affichée : photo changée ou espace
  // désactivé, il n'a plus lieu d'être.
  if (next.photo !== (existing.photo ?? null) || !next.active) purgeSpaceFrame(id);
  res.json({ space: db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) });
});

adminRouter.delete('/spaces/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id);
  if (!existing) return res.status(404).json({ error: 'ESPACE_INTROUVABLE' });

  const nowIso = new Date().toISOString();
  const activeCount = db.prepare(
    `SELECT COUNT(*) AS n FROM reservations WHERE space_id = ? AND status = 'confirmed' AND end_at > ?`,
  ).get(id, nowIso)?.n || 0;
  if (activeCount > 0) {
    return res.status(409).json({
      error: 'ESPACE_RESERVATIONS_ACTIVES',
      message: 'Impossible de supprimer cet espace : il possède encore des réservations confirmées à venir.',
    });
  }

  db.transaction(() => {
    db.prepare(`DELETE FROM reservation_holds WHERE space_id = ?`).run(id);
    const pastReservations = db.prepare(`SELECT * FROM reservations WHERE space_id = ?`).all(id);
    moveToTrash({
      entityType: 'space',
      entityId: id,
      label: existing.name,
      subtitle: `${existing.kind === 'zone' ? 'Zone inventaire' : 'Salle dédiée'} · ${existing.capacity} pl.`,
      payload: { space: existing, reservations: pastReservations },
      deletedBy: req.user?.id ?? null,
    });
    db.prepare(`DELETE FROM reservations WHERE space_id = ?`).run(id);
    purgeSpaceFrame(id);
    db.prepare(`DELETE FROM spaces WHERE id = ?`).run(id);
  })();

  res.json({ ok: true, id });
});

// ── Planning global ───────────────────────────────────────────────────────────
adminRouter.get('/planning', (req, res) => {
  try {
    // Défaut : 7 jours glissants à partir de maintenant.
    const from = req.query.from ? toUtcIso(req.query.from) : new Date().toISOString();
    const to = req.query.to
      ? toUtcIso(req.query.to)
      : new Date(Date.now() + 7 * 86_400_000).toISOString();
    const fromKey = parisDateKey(from);
    const toKey = parisDateKey(new Date(Math.max(Date.parse(from), Date.parse(to) - 1)));
    res.json({
      from,
      to,
      reservations: listPlanning({ from, to }),
      closures: listClosuresOverlapping(fromKey, toKey),
    });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Fermetures exceptionnelles (jours ponctuels ou périodes) ─────────────────
adminRouter.get('/closures', (_req, res) => {
  res.json({ closures: listClosures() });
});

adminRouter.post('/closures', (req, res) => {
  try {
    const { closure, conflicting_reservations } = createClosure({
      startDate: req.body?.start_date,
      endDate: req.body?.end_date ?? null,
      kind: req.body?.kind ?? 'closure',
      startTime: req.body?.start_time ?? null,
      endTime: req.body?.end_time ?? null,
      spaceId: req.body?.space_id ?? null,
      reason: req.body?.reason ?? null,
      createdBy: req.user.id,
    });
    securityEvent('admin_fermeture_creee', {
      adminId: req.user.id,
      closureId: closure.id,
      start_date: closure.start_date,
      end_date: closure.end_date,
      ip: req.ip,
    });
    res.status(201).json({ closure, conflicting_reservations });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.delete('/closures/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
  const existing = db.prepare(`SELECT * FROM closures WHERE id = ?`).get(id);
  if (!existing) return res.status(404).json({ error: 'FERMETURE_INTROUVABLE' });
  if (!deleteClosure(id)) return res.status(404).json({ error: 'FERMETURE_INTROUVABLE' });
  moveToTrash({
    entityType: 'closure',
    entityId: id,
    label: existing.start_date === existing.end_date
      ? `Fermeture du ${existing.start_date}`
      : `Fermeture du ${existing.start_date} au ${existing.end_date}`,
    subtitle: existing.reason || null,
    payload: { closure: existing },
    deletedBy: req.user.id,
  });
  securityEvent('admin_fermeture_supprimee', { adminId: req.user.id, closureId: id, ip: req.ip });
  res.json({ ok: true });
});

// ── Membres ──────────────────────────────────────────────────────────────────
adminRouter.get('/members', (_req, res) => {
  const users = db
    .prepare(
      `SELECT id, email, display_name, first_name, last_name, phone, role, created_at,
              client_type, siren, company_name, vat_number, billing_address,
              email_verified, totp_enabled, notify_booking, notify_marketing, open_space_quota_used,
              subscription_tier, subscription_status, subscription_source,
              subscription_admin_note, current_period_end, qonto_client_id,
              deletion_requested_at, deletion_scheduled_at,
              (SELECT COUNT(*) FROM reservations r WHERE r.user_id = users.id) AS reservation_count,
              (SELECT MAX(r.start_at) FROM reservations r WHERE r.user_id = users.id AND r.status = 'confirmed') AS last_visit_at
         FROM users ORDER BY display_name`
    )
    .all()
    .map((u) => {
      const m = expireAdminSubscriptionIfDue(u);
      return {
        ...m,
        email_verified: !!m.email_verified,
        totp_enabled: !!m.totp_enabled,
        notify_booking: !!m.notify_booking,
        notify_marketing: !!m.notify_marketing,
        open_space_quota_used: Number(m.open_space_quota_used) || 0,
        reservation_count: Number(m.reservation_count) || 0,
      };
    });
  res.json({ members: users });
});

// Réserver un ou plusieurs créneaux POUR un membre (walk-in).
adminRouter.post('/members/:id/reservations', async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const spaceId = Number(req.body?.space_id);
    const slots = req.body?.slots;
    if (!userId || !spaceId || !Array.isArray(slots) || slots.length === 0) {
      return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    }
    if (!db.prepare(`SELECT id FROM users WHERE id = ?`).get(userId)) {
      return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    }
    const result = reserveBatch(userId, spaceId, slots);
    // Réponse immédiate : voucher Wi-Fi + PIN de porte (en parallèle) puis e-mails
    // de confirmation se font hors réponse (best-effort), sans bloquer l'admin.
    res.status(201).json(result);
    (async () => {
      await Promise.all((result.reservations || []).map((r) => finalizeReservationCodesAndNotify(r.reservationId).catch(() => {})));
    })();
  } catch (err) {
    sendBusinessError(res, err, 400, err.slotIndex != null ? { slot_index: err.slotIndex } : undefined);
  }
});

// POST /admin/reservations - réservation unitaire depuis le planning, POUR un client,
// avec droits avancés (bypass) : hors horaires, surbooking, tarif/remise personnalisé.
adminRouter.post('/reservations', async (req, res) => {
  try {
    const b = req.body || {};
    const userId = Number(b.user_id);
    const spaceId = Number(b.space_id);
    if (!userId || !spaceId || !b.start_at || !b.end_at) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    if (!db.prepare(`SELECT id FROM users WHERE id = ?`).get(userId)) {
      return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    }
    const opts = {
      ignoreHours: !!b.ignore_hours,
      allowOverbooking: !!b.allow_overbooking,
      tarifType: b.tarif_type || 'heure',
      // Tarif / remise personnalisé saisi en EUROS → centimes.
      customCostCents: b.custom_cost != null && b.custom_cost !== '' ? Math.max(0, Math.round(Number(b.custom_cost) * 100)) : undefined,
      paymentStatus: 'free', // résa admin : gratuite (paiement géré hors ligne)
      createdBy: req.user.id,
    };
    const result = reserve(userId, spaceId, b.start_at, b.end_at, b.seats, opts);
    // Réponse immédiate : le post-traitement réseau (voucher Wi-Fi + PIN de porte,
    // en parallèle) et l'e-mail de confirmation ne bloquent plus l'action admin.
    res.status(201).json(result);
    finalizeReservationCodesAndNotify(result.reservationId).catch(() => {});
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Panier multi-espaces POUR un client (droits bypass par ligne) ────────────
adminRouter.get('/cart', (req, res) => {
  try {
    const userId = Number(req.query.user_id);
    if (!userId) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    res.json(listCart(userId));
  } catch (err) { sendBusinessError(res, err); }
});

adminRouter.post('/cart', (req, res) => {
  try {
    const b = req.body || {};
    const userId = Number(b.user_id);
    const spaceId = Number(b.space_id);
    if (!userId || !spaceId || !b.start_at || !b.end_at) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    if (!db.prepare(`SELECT id FROM users WHERE id = ?`).get(userId)) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    const opts = {
      adminMode: true,
      ignoreHours: !!b.ignore_hours,
      allowOverbooking: !!b.allow_overbooking,
      tarifType: b.tarif_type || 'heure',
      customCostCents: b.custom_cost != null && b.custom_cost !== '' ? Math.max(0, Math.round(Number(b.custom_cost) * 100)) : undefined,
      createdBy: req.user.id,
    };
    const hold = addHold(userId, spaceId, b.start_at, b.end_at, b.seats, opts);
    res.status(201).json({ hold, cart: listCart(userId) });
  } catch (err) { sendBusinessError(res, err); }
});

adminRouter.delete('/cart/:id', (req, res) => {
  try { removeHold(Number(req.params.id), req.user); res.json({ ok: true }); }
  catch (err) { sendBusinessError(res, err); }
});

adminRouter.post('/cart/checkout', async (req, res) => {
  try {
    const userId = Number(req.body?.user_id);
    if (!userId) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    const result = await checkoutFree(userId);
    res.status(201).json(result);
  } catch (err) { sendBusinessError(res, err); }
});

// Fiche d'un membre : informations du compte, réservations et paiements.
adminRouter.get('/members/:id', (req, res) => {
  const id = Number(req.params.id);
  const raw = db
    .prepare(
      `SELECT id, email, display_name, first_name, last_name, phone, billing_address, discovery_source, client_type, siren, company_name, vat_number, qonto_client_id, role, created_at, email_verified,
              totp_enabled, notify_booking, notify_marketing, subscription_tier, subscription_status, subscription_source, subscription_admin_note,
              current_period_start, current_period_end, open_space_quota_used,
              subscription_cancel_at_period_end, stripe_subscription_id,
              deletion_requested_at, deletion_scheduled_at
         FROM users WHERE id = ?`
    )
    .get(id);
  if (!raw) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
  const member = expireAdminSubscriptionIfDue(raw);
  const { stripe_subscription_id: _subId, ...safeMember } = member;
  const payments = db
    .prepare(
      `SELECT r.id, r.ref, s.name AS space_name, r.price_cents, r.paid_cents, r.refunded_cents,
              r.payment_status, r.payment_method, r.receipt_url, r.created_at, r.start_at
         FROM reservations r
         LEFT JOIN spaces s ON s.id = r.space_id
        WHERE r.user_id = ? AND (r.paid_cents > 0 OR r.payment_status IN ('paid', 'refunded'))
        ORDER BY r.created_at DESC LIMIT 50`
    )
    .all(id);
  res.json({
    member: {
      ...safeMember,
      email_verified: !!member.email_verified,
      totp_enabled: !!member.totp_enabled,
      notify_booking: !!member.notify_booking,
      notify_marketing: !!member.notify_marketing,
      subscription_cancel_at_period_end: !!member.subscription_cancel_at_period_end,
      open_space_quota_used: Number(member.open_space_quota_used) || 0,
    },
    reservations: listMemberReservationHistory(id),
    payments,
  });
});

// Enregistrement rapide de la note interne CRM d'un membre.
adminRouter.patch('/users/:id/note', (req, res) => {
  const id = Number(req.params.id);
  const user = db.prepare(`SELECT id FROM users WHERE id = ?`).get(id);
  if (!user) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
  db.prepare(`UPDATE users SET subscription_admin_note = ? WHERE id = ?`).run(note || null, id);
  res.json({ ok: true, note: note || null });
});

// Création d'un compte par l'admin (mot de passe par défaut + changement forcé).
adminRouter.post('/users', (req, res) => {
  try {
    const result = adminCreateUser(req.body || {});
    securityEvent('admin_compte_cree', {
      adminId: req.user.id, cibleId: result.user.id, role: result.user.role, ip: req.ip,
    });
    // Synchronisation Brevo (contact + listes configurées) : best-effort, hors réponse.
    syncUser(result.user.id).catch(() => {});
    // Synchronisation Qonto (fiche client membre) : best-effort, hors réponse.
    syncUserToQonto(result.user.id).catch(() => {});
    res.status(201).json(result);
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Édition des informations d'un compte (prénom, nom, email, téléphone, rôle).
adminRouter.put('/users/:id', (req, res) => {
  try {
    const cibleId = Number(req.params.id);
    const before = db.prepare(`SELECT role FROM users WHERE id = ?`).get(cibleId);
    const user = adminUpdateUser(cibleId, req.body || {});
    if (before && before.role !== user.role) {
      securityEvent('admin_role_change', {
        adminId: req.user.id, cibleId, avant: before.role, apres: user.role, ip: req.ip,
      });
    }
    // Synchronisation Brevo (attributs et e-mail à jour) : best-effort, hors réponse.
    syncUser(user.id).catch(() => {});
    // Synchronisation Qonto (fiche client membre) : best-effort, hors réponse.
    syncUserToQonto(user.id).catch(() => {});
    res.json({ user });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Suppression d'un membre par l'admin (confirmation "SUPPRIMER", envoyé en corbeille 30 j).
adminRouter.delete('/users/:id', async (req, res) => {
  try {
    if (String(req.body?.confirm) !== 'SUPPRIMER') {
      return res.status(400).json({ error: 'CONFIRMATION_INVALIDE' });
    }
    const cibleId = Number(req.params.id);
    const userSnapshot = db.prepare(`SELECT * FROM users WHERE id = ?`).get(cibleId);
    const userReservations = userSnapshot
      ? db.prepare(`SELECT * FROM reservations WHERE user_id = ?`).all(cibleId)
      : [];
    if (userSnapshot) {
      for (const r of userReservations) {
        if (r.status === 'confirmed') {
          await revokeVoucherForReservation(r.id);
          await revokeAccessForReservation(r.id);
        }
      }
    }
    deleteUserAccount(cibleId);
    if (userSnapshot) {
      moveToTrash({
        entityType: 'user',
        entityId: cibleId,
        label: `${userSnapshot.display_name} (${userSnapshot.email})`,
        subtitle: userReservations.length
          ? `${userReservations.length} réservation(s) associée(s)`
          : (userSnapshot.phone || null),
        payload: { user: userSnapshot, reservations: userReservations },
        deletedBy: req.user.id,
      });
      deleteContactFromBrevo(userSnapshot.email).catch(() => {});
      sendAccountDeletionConfirmedEmail({
        to: userSnapshot.email,
        firstName: userSnapshot.first_name,
      }).catch(() => {});
    }
    securityEvent('admin_compte_supprime', { adminId: req.user.id, cibleId, ip: req.ip });
    res.json({ ok: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Annulation d'une demande de suppression de compte (réactivation par l'admin).
adminRouter.post('/users/:id/cancel-deletion', (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = cancelAccountDeletion(id);
    securityEvent('admin_suppression_annulee', { adminId: req.user.id, cibleId: id, ip: req.ip });
    res.json({ ok: true, user });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Définir le mot de passe d'un membre à la volée ───────────────────────────
adminRouter.post('/users/:id/password', (req, res) => {
  try {
    const id = Number(req.params.id);
    const newPassword = String(req.body?.new_password || '');
    const r = adminSetPassword(id, newPassword);
    securityEvent('admin_mot_de_passe_defini', { adminId: req.user.id, cibleId: id, ip: req.ip });
    res.json({ ok: true, email: r.email });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Envoyer un lien de réinitialisation par email ────────────────────────────
// SMTP pas encore branché : le mailer est en stub. Tant qu'il n'envoie rien,
// on renvoie le lien à l'admin (qui est de confiance) pour transmission manuelle.
adminRouter.post('/users/:id/reset-link', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { token, user } = createResetToken(id, req.user.id);
    const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
    const resetUrl = `${base}/reset-password?token=${token}`;
    const mail = await sendPasswordResetEmail({
      to: user.email,
      displayName: user.display_name,
      resetUrl,
      userId: user.id,
    });
    res.json({
      ok: true,
      email: user.email,
      email_sent: mail.sent,
      reason: mail.reason || null,
      // Lien renvoyé uniquement quand l'email n'a pas pu partir (SMTP absent).
      reset_url: mail.sent ? undefined : resetUrl,
    });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Prévisualiser et envoyer l'e-mail de bienvenue avec mot de passe temporaire
adminRouter.post('/users/:id/welcome-email/preview', (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = db.prepare(`SELECT id, email, first_name FROM users WHERE id = ?`).get(id);
    if (!user) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    const tempPassword = typeof req.body?.temp_password === 'string' ? req.body.temp_password : '';
    if (!tempPassword.trim()) return res.status(400).json({ error: 'MOT_DE_PASSE_REQUIS' });
    const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
    const preview = previewAdminWelcomeEmail({
      firstName: user.first_name,
      email: user.email,
      tempPassword,
      loginUrl: `${base}/login`,
    });
    res.json(preview);
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.post('/users/:id/welcome-email', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = db.prepare(`SELECT id, email, first_name FROM users WHERE id = ?`).get(id);
    if (!user) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    const tempPassword = typeof req.body?.temp_password === 'string' ? req.body.temp_password : '';
    if (!tempPassword.trim()) return res.status(400).json({ error: 'MOT_DE_PASSE_REQUIS' });
    const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
    const mail = await sendAdminWelcomeEmail({
      to: user.email,
      userId: user.id,
      firstName: user.first_name,
      email: user.email,
      tempPassword,
      loginUrl: `${base}/login`,
    });
    securityEvent('admin_welcome_email_envoye', { adminId: req.user.id, cibleId: user.id, ip: req.ip });
    res.json({
      ok: true,
      email: user.email,
      email_sent: mail.sent,
      reason: mail.reason || null,
    });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Prévisualiser et forcer le changement de mot de passe ────────────────────
adminRouter.post('/users/:id/force-password-change/preview', (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = db.prepare(`SELECT id, email, first_name FROM users WHERE id = ?`).get(id);
    if (!user) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
    const preview = previewForcePasswordChangeEmail({
      firstName: user.first_name,
      loginUrl: `${base}/login`,
    });
    res.json(preview);
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.post('/users/:id/force-password-change', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = db.prepare(`SELECT id, email, first_name FROM users WHERE id = ?`).get(id);
    if (!user) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    forcePasswordChange(user.id);
    securityEvent('admin_force_password_change', { adminId: req.user.id, cibleId: user.id, ip: req.ip });
    const base = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
    const mail = await sendForcePasswordChangeEmail({
      to: user.email,
      userId: user.id,
      firstName: user.first_name,
      loginUrl: `${base}/login`,
    });
    res.json({
      ok: true,
      email: user.email,
      email_sent: mail.sent,
      reason: mail.reason || null,
      sessions_revoked: true,
    });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Marquer l'adresse d'un membre comme vérifiée ─────────────────────────────
// Recours de la gestionnaire quand le courrier de vérification ne peut pas partir
// (SMTP en panne, plafond atteint) : sans cela le membre resterait bloqué.
adminRouter.post('/users/:id/verify-email', (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = adminMarkVerified(id);
    securityEvent('admin_email_verifie', { adminId: req.user.id, cibleId: id, ip: req.ip });
    res.json({ ok: true, user });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Attribution / retrait d'un abonnement offert par l'admin ──────────────────
adminRouter.put('/users/:id/subscription', (req, res) => {
  try {
    const id = Number(req.params.id);
    const { tier, expires_at = null, note = null } = req.body || {};
    const subscription = adminGrantSubscription(id, { tier, expires_at, note });
    securityEvent('admin_abonnement_attribue', {
      adminId: req.user.id,
      cibleId: id,
      tier: subscription.tier,
      expiresAt: subscription.current_period_end,
      ip: req.ip,
    });
    res.json({ ok: true, subscription });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.delete('/users/:id/subscription', (req, res) => {
  try {
    const id = Number(req.params.id);
    const r = adminRevokeSubscription(id);
    securityEvent('admin_abonnement_retire', { adminId: req.user.id, cibleId: id, ip: req.ip });
    res.json(r);
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.get('/users/:id/subscription/preview', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    const u = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
    if (!u) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    if (u.subscription_source !== 'admin' || u.subscription_status !== 'active' || u.subscription_tier === 'NONE') {
      return res.status(409).json({ error: 'AUCUN_ABONNEMENT' });
    }
    const baseUrl = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
    const { subject, html } = buildAdminGrantedSubscriptionEmail({ user: u, baseUrl });
    res.json({ subject, html, to: u.email });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.post('/users/:id/subscription/notify', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    const u = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
    if (!u) return res.status(404).json({ error: 'UTILISATEUR_INTROUVABLE' });
    if (u.subscription_source !== 'admin' || u.subscription_status !== 'active' || u.subscription_tier === 'NONE') {
      return res.status(409).json({ error: 'AUCUN_ABONNEMENT' });
    }
    const baseUrl = config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
    const result = await sendAdminGrantedSubscriptionEmail({ user: u, baseUrl });
    if (!result?.sent) {
      return res.status(503).json({ error: 'EMAIL_ENVOI_IMPOSSIBLE', reason: result?.reason || null });
    }
    securityEvent('admin_abonnement_email_envoye', {
      adminId: req.user.id,
      cibleId: id,
      tier: u.subscription_tier,
      ip: req.ip,
    });
    res.json({ ok: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Réservations : historique global + timeline ──────────────────────────────
adminRouter.get('/reservations/history', (req, res) => {
  const q = String(req.query.q || '');
  const status = String(req.query.status || 'ALL');
  const limit = Number(req.query.limit) || 150;
  res.json({ reservations: listReservationHistory({ q, status, limit }) });
});

adminRouter.get('/reservations/:id/events', (req, res) => {
  const detail = getReservationHistoryDetail(req.params.id);
  if (!detail) return res.status(404).json({ error: 'RESA_INTROUVABLE' });
  res.json(detail);
});

// ── Réservations : note / déplacement / suppression (planning admin) ──────────
// PATCH : met à jour la note et/ou déplace le créneau. notify => email au membre.
adminRouter.patch('/reservations/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { note, start_at, end_at, notify } = req.body || {};
    const changed = [];
    let previousSlot = null;

    if (start_at && end_at) {
      // Capture l'ancien créneau AVANT le déplacement (l'e-mail met en évidence
      // l'ancien vs le nouveau ; après le move, les anciens horaires sont perdus).
      const before = getReservationDetail(id);
      if (before) previousSlot = { start_at: before.start_at, end_at: before.end_at };
      moveReservation(id, start_at, end_at, req.user);
      changed.push('horaire');
      // Le créneau a changé : on régénère le PIN de porte sur la nouvelle fenêtre
      // (révocation de l'ancien visiteur puis recréation) et on rattrape le
      // voucher Wi-Fi s'il manquait. Best-effort.
      await revokeAccessForReservation(id);
      await Promise.allSettled([
        ensureAccessPinForReservation(id),
        ensureVoucherForReservation(id),
      ]);
    }
    if (note !== undefined) {
      setReservationNote(id, note, req.user);
      changed.push('note');
    }

    const reservation = getReservationDetail(id);
    if (!reservation) return res.status(404).json({ error: 'RESA_INTROUVABLE' });

    let notifyResult = null;
    if (notify && changed.length) {
      if (changed.includes('horaire')) {
        const state = hasCompleteCodes(reservation);
        if (!state.complete) {
          await sendMissingCodesAlert(id, {
            missingWifi: state.missingWifi,
            missingAccess: state.missingAccess,
          }).catch(() => {});
          notifyResult = { sent: false, reason: 'CODES_INCOMPLETS' };
        }
      }
      if (!notifyResult) {
        notifyResult = await sendReservationNotification({
          to: reservation.member_email,
          displayName: reservation.member_name,
          action: changed.includes('horaire') ? 'modification' : 'note',
          reservation,
          previous: previousSlot,
        });
      }
    }
    res.json({ ok: true, changed, reservation, notify: notifyResult });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Annulation par l'admin (remboursement Stripe déclenché manuellement depuis les tâches). notify => email au membre.
adminRouter.post('/reservations/:id/cancel', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const reservation = getReservationDetail(id); // avant annulation, pour l'email
    const result = adminCancelReservation(id, req.user.id);
    await revokeVoucherForReservation(id); // révoque le voucher sur le UDM (best-effort)
    await revokeAccessForReservation(id); // révoque le PIN de porte (best-effort)

    let notifyResult = null;
    if (req.body?.notify && reservation) {
      notifyResult = await sendReservationNotification({
        to: reservation.member_email,
        displayName: reservation.member_name,
        action: 'annulation',
        reservation,
        refund: { refunded: result.refunded, amount: result.amount },
      });
    }
    const { paymentIntent: _pi, ...publicResult } = result;
    res.json({ ok: true, ...publicResult, notify: notifyResult });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Suppression d'une réservation (envoyée en corbeille 30 j + révocation des codes).
adminRouter.delete('/reservations/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    const existing = getReservationDetail(id);
    if (!existing) return res.status(404).json({ error: 'RESA_INTROUVABLE' });
    const rawRow = db.prepare(`SELECT * FROM reservations WHERE id = ?`).get(id);
    if (existing.status === 'confirmed') {
      await revokeVoucherForReservation(id);
      await revokeAccessForReservation(id);
    }
    adminDeleteReservation(id);
    if (rawRow) {
      moveToTrash({
        entityType: 'reservation',
        entityId: id,
        label: `${existing.space_name || 'Espace'} · ${existing.user_name || existing.user_email || `Membre #${rawRow.user_id}`}`,
        subtitle: `${rawRow.start_at.slice(0, 16).replace('T', ' ')} → ${rawRow.end_at.slice(0, 16).replace('T', ' ')}`,
        payload: { reservation: rawRow },
        deletedBy: req.user.id,
      });
    }
    securityEvent('admin_reservation_supprimee', {
      adminId: req.user.id,
      reservationId: id,
      ref: existing.ref || null,
      ip: req.ip,
    });
    res.json({ ok: true, deleted: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Déclenchement manuel d'un remboursement Stripe sur une réservation annulée.
adminRouter.post('/reservations/:id/refund', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    const reservation = getReservationDetail(id);
    if (!reservation) return res.status(404).json({ error: 'RESA_INTROUVABLE' });
    if (reservation.status !== 'cancelled') return res.status(409).json({ error: 'RESA_NON_ANNULEE' });
    if (reservation.payment_status !== 'paid') return res.status(409).json({ error: 'NON_PAYEE' });
    const amount = reservation.paid_cents ?? reservation.price_cents;
    if (!amount || amount <= 0) return res.status(400).json({ error: 'MONTANT_INVALIDE' });

    const stripeRefund = await processStripeRefundForReservation({
      reservationId: id,
      paymentIntent: reservation.payment_intent,
      amountCents: amount,
    });
    if (!stripeRefund.stripe_refunded) {
      return res.status(502).json({
        error: 'STRIPE_REFUND_FAILED',
        message: stripeRefund.stripe_refund_error,
      });
    }
    securityEvent('admin_remboursement_stripe', {
      adminId: req.user.id,
      reservationId: id,
      amountCents: amount,
      refundId: stripeRefund.stripe_refund_id,
      ip: req.ip,
    });
    res.json({ ok: true, ...stripeRefund });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Clôture sans remboursement d'une réservation annulée en attente de traitement.
adminRouter.post('/reservations/:id/refund-dismiss', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    dismissCancelledRefund(id, req.user.id);
    securityEvent('admin_remboursement_cloture', {
      adminId: req.user.id,
      reservationId: id,
      ip: req.ip,
    });
    res.json({ ok: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Qualification d'un remboursement Stripe : annulation ou geste commercial.
adminRouter.post('/reservations/:id/refund-resolution', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const resolution = req.body?.resolution;
    if (!Number.isInteger(id) || id < 1 || !['cancelled', 'goodwill'].includes(resolution)) {
      return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
    }
    const updated = resolveRefundedReservation(id, resolution, req.user.id);
    if (resolution === 'cancelled') {
      await revokeVoucherForReservation(id);
      await revokeAccessForReservation(id);
    }
    securityEvent('admin_remboursement_qualifie', {
      adminId: req.user.id,
      reservationId: id,
      resolution,
      ip: req.ip,
    });
    res.json({ ok: true, reservation: updated });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Tâches de suivi administrateur (remboursements à qualifier, codes manquants, réclamations).
adminRouter.get('/tasks', (_req, res) => {
  try {
    const unqualified_refunds = db.prepare(
      `SELECT r.id, r.ref, r.space_id, r.start_at, r.end_at, r.seats,
              r.price_cents, r.paid_cents, r.refunded_cents, r.refunded_at,
              r.status, r.payment_status, r.refund_resolution,
              s.name AS space_name, s.color AS space_color,
              u.display_name AS member_name, u.email AS member_email
         FROM reservations r
         JOIN spaces s ON s.id = r.space_id
         JOIN users  u ON u.id = r.user_id
        WHERE r.payment_status = 'refunded'
          AND r.status = 'confirmed'
          AND r.refund_resolution IS NULL
        ORDER BY COALESCE(r.refunded_at, r.start_at) DESC`
    ).all();
    const missing_codes = listReservationsMissingCodes();
    const open_claims = db.prepare(
      `SELECT id, first_name, last_name, email, phone, reservation_ref, kind, message, status, created_at
         FROM claims
        WHERE status IN ('nouveau', 'en_cours')
        ORDER BY created_at DESC`
    ).all();
    const cancelled_refunds = listCancelledRefundTasks();
    const upcoming_closures = listUpcomingClosures(parisDateKey(new Date()));
    const deletion_requests = db.prepare(
      `SELECT id, first_name, last_name, email, deletion_requested_at, deletion_scheduled_at
         FROM users
        WHERE deletion_requested_at IS NOT NULL
        ORDER BY deletion_scheduled_at ASC`
    ).all();
    res.json({
      unqualified_refunds,
      cancelled_refunds,
      missing_codes,
      open_claims,
      upcoming_closures,
      deletion_requests,
    });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

adminRouter.patch('/claims/:id', (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!Number.isInteger(id) || id < 1 || !['nouveau', 'en_cours', 'resolu'].includes(status)) {
    return res.status(400).json({ error: 'CHAMPS_INVALIDES' });
  }
  const info = db.prepare(`UPDATE claims SET status = ? WHERE id = ?`).run(status, id);
  if (!info.changes) return res.status(404).json({ error: 'ROUTE_INTROUVABLE' });
  res.json({ ok: true });
});

// Liste des réservations confirmées à venir sans code Wi-Fi ou PIN de porte.
adminRouter.get('/reservations/missing-codes', (_req, res) => {
  try {
    res.json({ reservations: listReservationsMissingCodes() });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

// Régénère les codes manquants (Wi-Fi + porte) et renvoie l'e-mail de confirmation.
adminRouter.post('/reservations/:id/resend-codes', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const reservation = getReservationDetail(id);
    if (!reservation) return res.status(404).json({ error: 'RESA_INTROUVABLE' });
    if (reservation.status !== 'confirmed') return res.status(409).json({ error: 'RESA_NON_CONFIRMEE' });
    const resendEmail = req.body?.resend_email !== false;
    const result = await regenerateReservationCodes(id, { resendEmail });
    securityEvent('admin_codes_regeneres', { reservation: id, par: req.user.id, ...result.recovered });
    res.json(result);
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Tente une régénération automatique des codes manquants SANS envoyer l'e-mail,
// afin que l'admin puisse vérifier visuellement et prévisualiser avant l'envoi.
adminRouter.post('/reservations/:id/codes/regenerate', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const reservation = getReservationDetail(id);
    if (!reservation) return res.status(404).json({ error: 'RESA_INTROUVABLE' });
    if (reservation.status !== 'confirmed') return res.status(409).json({ error: 'RESA_NON_CONFIRMEE' });
    const result = await regenerateReservationCodes(id, { resendEmail: false });
    securityEvent('admin_codes_regeneres', { reservation: id, par: req.user.id, ...result.recovered });
    res.json({ ...result, reservation: getReservationDetail(id) });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Prévisualise l'e-mail de confirmation avec les codes actuels ou saisis.
adminRouter.post('/reservations/:id/codes/preview', (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const preview = previewBookingConfirmation(id, {
      voucherCode: b.voucher_code,
      accessPin: b.access_pin,
    });
    if (!preview) return res.status(404).json({ error: 'RESA_INTROUVABLE' });
    res.json(preview);
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// Enregistre les codes saisis manuellement (si fournis) et envoie l'e-mail de
// confirmation complet au membre (refuse si un code requis reste manquant).
adminRouter.post('/reservations/:id/codes/send', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const reservation = getReservationDetail(id);
    if (!reservation) return res.status(404).json({ error: 'RESA_INTROUVABLE' });
    if (reservation.status !== 'confirmed') return res.status(409).json({ error: 'RESA_NON_CONFIRMEE' });

    const b = req.body || {};
    const saved = saveManualCodes(id, {
      voucherCode: b.voucher_code,
      accessPin: b.access_pin,
      actorUserId: req.user.id,
    });
    if (!saved?.complete) {
      return res.status(409).json({
        error: 'CODES_INCOMPLETS',
        message: 'Renseignez le code porte et le code Wi-Fi avant d’envoyer la confirmation.',
        missingWifi: Boolean(saved?.missingWifi),
        missingAccess: Boolean(saved?.missingAccess),
      });
    }

    const email = await sendBookingConfirmation(id);
    securityEvent('admin_codes_envoyes', { reservation: id, par: req.user.id, sent: Boolean(email?.sent) });
    res.json({ ok: true, reservation: getReservationDetail(id), email });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Réconciliation des paiements « en attente » ──────────────────────────────
// Une commande reste 'pending' si le webhook Stripe n'a jamais abouti (endpoint
// mal configuré, panne). Le membre a potentiellement payé sans obtenir sa
// réservation. On liste les commandes anciennes restées en attente et on offre
// de les réconcilier en interrogeant Stripe (idempotent : fulfillOrder refait
// rien si la commande est déjà 'paid').

/**
 * GET /api/admin/orders/pending - commandes payées côté membre restées en attente.
 * @returns 200 `{orders}`
 */
adminRouter.get('/orders/pending', (_req, res) => {
  try {
    res.json({ orders: listStalePendingOrders() });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

/**
 * POST /api/admin/orders/:id/reconcile - interroge Stripe pour une commande en
 * attente et crée les réservations si le paiement a bien abouti.
 * @returns 200 `{reconciled, created, status}` · 404 `COMMANDE_INTROUVABLE`
 *          · 409 `PAIEMENT_NON_ABOUTI`/`PAIEMENT_INDISPONIBLE`
 */
adminRouter.post('/orders/:id/reconcile', async (req, res) => {
  try {
    const order = getPendingOrder(Number(req.params.id));
    if (!order) return res.status(404).json({ error: 'COMMANDE_INTROUVABLE' });
    const session = await retrieveCheckoutSession(order.session_id);
    if (!session) return res.status(409).json({ error: 'PAIEMENT_INDISPONIBLE' });
    const settled = session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
    if (!settled) return res.status(409).json({ error: 'PAIEMENT_NON_ABOUTI', payment_status: session.payment_status });
    const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : null;
    const amountPaidCents = Number.isInteger(session.amount_total) ? session.amount_total : null;
    const r = fulfillOrder(order.session_id, paymentIntent, amountPaidCents);
    securityEvent('stripe_reconciliation', { session: order.session_id, created: r.created?.length || 0, par: req.user.id });
    for (const id of r.created || []) {
      await finalizeReservationCodesAndNotify(id).catch(() => {});
    }
    if (r.created?.length) getReceiptUrl(paymentIntent).then((url) => attachReceipt(order.session_id, url)).catch(() => {});
    res.json({ reconciled: true, created: r.created?.length || 0, status: session.payment_status });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

/**
 * POST /api/admin/orders/:id/abandon - clôt une commande en attente SANS créer
 * de réservation. Pour un paiement qui n'a pas abouti, ou des créneaux repris
 * autrement : le membre cesse de voir « paiement en cours de traitement ».
 * @returns 200 `{abandoned:true}` · 404 `COMMANDE_INTROUVABLE`
 */
adminRouter.post('/orders/:id/abandon', (req, res) => {
  try {
    if (!abandonOrder(Number(req.params.id))) return res.status(404).json({ error: 'COMMANDE_INTROUVABLE' });
    securityEvent('commande_close', { commande: Number(req.params.id), par: req.user.id });
    res.json({ abandoned: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Codes promotionnels internes (CRUD complet) ─────────────────────────────
adminRouter.get('/promos', (_req, res) => {
  try {
    res.json({ promos: listPromos() });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

adminRouter.post('/promos', (req, res) => {
  try {
    res.status(201).json({ promo: createPromo(req.body || {}) });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.patch('/promos/:id', (req, res) => {
  try {
    res.json({ promo: updatePromo(Number(req.params.id), req.body || {}) });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.delete('/promos/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = Number.isInteger(id) && id > 0 ? db.prepare(`SELECT * FROM promo_codes WHERE id = ?`).get(id) : null;
    deletePromo(id);
    if (existing) {
      moveToTrash({
        entityType: 'promo',
        entityId: id,
        label: `Code promo ${existing.code}`,
        subtitle: existing.description || null,
        payload: { promo: existing },
        deletedBy: req.user.id,
      });
    }
    res.json({ ok: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Prospects / pré-inscriptions (démarchage avant ouverture) ────────────────
adminRouter.get('/prospects', (req, res) => {
  try {
    const { q, status } = req.query;
    res.json({
      prospects: listProspects({ q, status }),
      counts: countsByStatus(),
    });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

/**
 * GET /api/admin/prospects/export.csv - export des pré-inscriptions.
 * Les cellules pouvant être interprétées comme des formules sont neutralisées
 * en amont (`lib/prospects.js`, injection de formule CSV).
 * Déclarée AVANT `/prospects/:id` pour éviter toute collision de motif.
 *
 * @returns 200 `text/csv`
 */
adminRouter.get('/prospects/export.csv', (_req, res) => {
  try {
    const csv = exportCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="prospects-cazalia.csv"');
    // Empêche un navigateur de tenter d'interpréter le fichier autrement.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(csv);
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

adminRouter.patch('/prospects/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (typeof req.body?.status === 'string') setProspectStatus(id, req.body.status);
    if (req.body?.note !== undefined) setProspectNote(id, req.body.note);
    res.json({ ok: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.delete('/prospects/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = Number.isInteger(id) && id > 0 ? db.prepare(`SELECT * FROM prospects WHERE id = ?`).get(id) : null;
    deleteProspect(id);
    if (existing) {
      moveToTrash({
        entityType: 'prospect',
        entityId: id,
        label: `${existing.first_name || ''} ${existing.last_name || ''}`.trim() || existing.email,
        subtitle: existing.email || null,
        payload: { prospect: existing },
        deletedBy: req.user.id,
      });
    }
    res.json({ ok: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

// ── Corbeille (rétention 30 jours) ───────────────────────────────────────────
adminRouter.get('/trash', (req, res) => {
  try {
    const items = listTrash({ type: req.query?.type, q: req.query?.q });
    res.json({ items });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});

adminRouter.post('/trash/:id/restore', async (req, res) => {
  try {
    const result = await restoreTrashItem(Number(req.params.id), req.user.id);
    securityEvent('admin_corbeille_restauree', {
      adminId: req.user.id,
      trashId: Number(req.params.id),
      entityType: result.entity_type,
      restoredId: result.restored_id,
      ip: req.ip,
    });
    res.json(result);
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.delete('/trash/:id', (req, res) => {
  try {
    permanentlyDeleteTrashItem(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    sendBusinessError(res, err);
  }
});

adminRouter.delete('/trash', (_req, res) => {
  try {
    const deleted = emptyTrash();
    res.json({ ok: true, deleted });
  } catch (err) {
    sendBusinessError(res, err, 500);
  }
});
