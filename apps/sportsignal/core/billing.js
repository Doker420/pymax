import crypto from 'node:crypto';
import { store, db, uid, nowIso, userById, grantDays, grantChat, chatInfo, track, addAudit } from './store.js';
import { httpError } from './auth.js';
import { getChatPlan, ensureInvite, publicInvite, chatConfigured } from './chat.js';

export const PLAN_KEYS = ['day', 'p3', 'p7', 'p30'];
export const PROVIDERS = [
  { id: 'cryptobot', name: 'CryptoBot', asset: 'USDT', currency: 'USD', tag: 'crypto' },
  { id: 'xrocket', name: 'xRocket', asset: 'USDT', currency: 'USD', tag: 'crypto' },
  { id: 'platega', name: 'Platega', asset: 'RUB', currency: 'RUB', tag: 'fiat' },
];

export function providerById(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

export function listPlans() {
  const prices = db().settings.prices;
  return PLAN_KEYS.map((key) => {
    const p = prices[key];
    return {
      key,
      days: p.days,
      priceRub: p.priceRub,
      priceUsd: p.priceUsd,
      perDayRub: Math.round((p.priceRub / p.days) * 10) / 10,
      perDayUsd: Math.round((p.priceUsd / p.days) * 100) / 100,
      popular: key === 'p7',
      savePct: Math.round((1 - p.priceRub / p.days / (prices.day.priceRub / prices.day.days)) * 100),
    };
  });
}

export function getPlan(key) {
  const plan = listPlans().find((p) => p.key === key);
  if (!plan) throw httpError(400, 'unknown_plan');
  return plan;
}

export function promoState(promo) {
  if (!promo) return { valid: false, reason: 'not_found' };
  if (!promo.active) return { valid: false, reason: 'inactive' };
  if (promo.expiresAt && new Date(promo.expiresAt).getTime() < Date.now()) return { valid: false, reason: 'expired' };
  if (promo.maxUses && promo.uses >= promo.maxUses) return { valid: false, reason: 'limit_reached' };
  return { valid: true };
}

export function findPromo(code) {
  if (!code) return null;
  return db().promos.find((p) => p.code.toUpperCase() === String(code).trim().toUpperCase()) || null;
}

export function validatePromo(user, code) {
  const promo = findPromo(code);
  const state = promoState(promo);
  if (!state.valid) {
    const reasons = {
      not_found: 'Промокод не найден',
      inactive: 'Промокод отключён',
      expired: 'Срок действия промокода истёк',
      limit_reached: 'Лимит использований исчерпан',
    };
    return { ok: false, error: state.reason, message: reasons[state.reason] || 'Промокод недоступен' };
  }
  const usedByUser = (promo.usedBy || []).filter((u) => u.userId === user.id).length;
  if (usedByUser >= (promo.perUser || 1)) {
    return { ok: false, error: 'already_used', message: 'Вы уже использовали этот промокод' };
  }
  return { ok: true, promo };
}

export function quote({ planKey, provider, promoCode, user }) {
  const plan = getPlan(planKey);
  const prov = providerById(provider) || PROVIDERS[0];
  const isRub = prov.currency === 'RUB';
  let base = isRub ? plan.priceRub : plan.priceUsd;
  let discount = 0;
  let promo = null;
  let discountPct = 0;

  if (promoCode) {
    const res = validatePromo(user, promoCode);
    if (!res.ok) throw httpError(400, res.message);
    promo = res.promo;
    if (promo.type === 'percent') discountPct = promo.value;
    if (promo.type === 'fixed') {
      const rubDiscount = promo.value;
      discountPct = Math.min(100, (rubDiscount / plan.priceRub) * 100);
    }
    if (promo.type === 'days') {
      // handled separately as a free-days activation
      throw httpError(400, 'Этот промокод начисляет дни подписки — активируйте его в разделе «Промокоды».');
    }
    discount = Math.round(base * (discountPct / 100) * 100) / 100;
  }
  const total = Math.max(0, Math.round((base - discount) * 100) / 100);

  return {
    kind: 'app',
    plan,
    provider: prov,
    base,
    discount,
    total,
    currency: prov.currency,
    amountRub: isRub ? total : Math.round(total * (plan.priceRub / plan.priceUsd)),
    amountUsd: isRub ? Math.round((total / (plan.priceRub / plan.priceUsd)) * 100) / 100 : total,
    promo: promo ? { code: promo.code, type: promo.type, value: promo.value } : null,
  };
}

export function redeemDaysPromo(user, code) {
  const res = validatePromo(user, code);
  if (!res.ok) throw httpError(400, res.message);
  const promo = res.promo;
  if (promo.type !== 'days') throw httpError(400, 'Этот промокод даёт скидку — примените его при оплате.');
  const days = promo.value;
  grantDays(user, days, `promo:${promo.code}`);
  promo.uses = (promo.uses || 0) + 1;
  promo.usedBy = promo.usedBy || [];
  promo.usedBy.push({ userId: user.id, at: nowIso() });
  user.promosUsed = user.promosUsed || [];
  user.promosUsed.push({ code: promo.code, at: nowIso(), days });
  db().notifications.unshift({
    id: uid('ntf_'),
    userId: user.id,
    type: 'promo',
    title: 'Промокод активирован',
    body: `Код ${promo.code} добавил ${days} дн. подписки.`,
    meta: { code: promo.code, days },
    createdAt: nowIso(),
    read: false,
  });
  track('promo.redeemed', { userId: user.id, code: promo.code, days });
  store.save();
  return { days, proUntil: user.proUntil };
}

export function quoteChat({ planKey, provider, promoCode, user }) {
  const plan = getChatPlan(planKey);
  const prov = providerById(provider) || PROVIDERS[0];
  const isRub = prov.currency === 'RUB';
  const base = isRub ? plan.priceRub : plan.priceUsd;
  let discount = 0;
  let promo = null;
  if (promoCode) {
    const res = validatePromo(user, promoCode);
    if (!res.ok) throw httpError(400, res.message);
    promo = res.promo;
    if (promo.type === 'days') throw httpError(400, 'Этот промокод начисляет дни подписки — активируйте его в разделе «Промокоды».');
    const pct = promo.type === 'percent'
      ? promo.value
      : Math.min(100, (promo.value / (plan.priceRub || 1)) * 100);
    discount = Math.round(base * (pct / 100) * 100) / 100;
  }
  const total = Math.max(0, Math.round((base - discount) * 100) / 100);
  return {
    kind: 'chat',
    plan,
    provider: prov,
    base,
    discount,
    total,
    currency: prov.currency,
    amountRub: isRub ? total : Math.round(total * (plan.priceRub / (plan.priceUsd || 1))),
    amountUsd: isRub ? Math.round((total / (plan.priceRub / (plan.priceUsd || 1))) * 100) / 100 : total,
    promo: promo ? { code: promo.code, type: promo.type, value: promo.value } : null,
  };
}

function describeQuote(q) {
  if (q.kind === 'chat') {
    return `SportSignal · закрытый чат · ${q.plan.forever ? 'навсегда' : `${q.plan.days} дн.`}`;
  }
  return `SportSignal · ${q.plan.days} дн. подписки`;
}

async function createCryptoBotInvoice(quoteData, payment, user) {
  const tokenValue = process.env.CRYPTOBOT_TOKEN;
  if (!tokenValue) return null;
  const res = await fetch('https://pay.crypto.bot/api/createInvoice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Crypto-Pay-API-Token': tokenValue },
    body: JSON.stringify({
      asset: 'USDT',
      amount: String(quoteData.amountUsd),
      description: describeQuote(quoteData),
      payload: payment.id,
      allow_comments: false,
      allow_anonymous: true,
      expires_in: 1800,
    }),
    signal: AbortSignal.timeout(12000),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error?.description || 'cryptobot_error');
  return {
    externalId: String(data.result.invoice_id),
    payUrl: data.result.pay_url || data.result.mini_app_invoice_url,
    raw: data.result,
  };
}

async function createXRocketInvoice(quoteData, payment) {
  const tokenValue = process.env.XROCKET_TOKEN;
  if (!tokenValue) return null;
  const res = await fetch('https://pay.xrocket.io/api/createInvoice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Rocket-Pay-Api-Token': tokenValue },
    body: JSON.stringify({
      amount: Number(quoteData.amountUsd),
      currency: 'USDT',
      description: describeQuote(quoteData),
      payload: payment.id,
      expiredIn: 1800,
    }),
    signal: AbortSignal.timeout(12000),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || 'xrocket_error');
  return { externalId: String(data.data.id), payUrl: data.data.link, raw: data.data };
}

async function createPlategaInvoice(quoteData, payment) {
  const merchantId = process.env.PLATEGA_MERCHANT_ID;
  const secret = process.env.PLATEGA_SECRET;
  if (!merchantId || !secret) return null;
  const res = await fetch('https://app.platega.io/api/v2/invoice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-MerchantId': merchantId, 'X-Secret': secret },
    body: JSON.stringify({
      paymentMethod: 2,
      id: payment.id,
      paymentDetails: { amount: quoteData.amountRub, currency: 'RUB' },
      description: describeQuote(quoteData),
      return: `${publicBaseUrl()}/?payment=success&paymentId=${payment.id}`,
      failedUrl: `${publicBaseUrl()}/?payment=failed&paymentId=${payment.id}`,
      payload: payment.id,
    }),
    signal: AbortSignal.timeout(12000),
  });
  const data = await res.json();
  const payUrl = data.redirect || data.url || data.paymentUrl;
  if (!payUrl) throw new Error(data.message || 'platega_error');
  return { externalId: String(data.transactionId || data.id || payment.id), payUrl, raw: data };
}

export function publicBaseUrl() {
  return process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`;
}

export async function createInvoice(user, { planKey, provider, promoCode = null, kind = 'app' }) {
  if (!db().settings.paymentsEnabled) throw httpError(403, 'payments_disabled');
  const q = kind === 'chat'
    ? quoteChat({ planKey, provider, promoCode, user })
    : quote({ planKey, provider, promoCode, user });
  if (q.total <= 0) {
    // 100% promo — activate immediately
    if (kind === 'chat') {
      grantChat(user, q.plan);
      const invite = await ensureInvite(user);
      registerPromoUse(q.promo, user, null);
      track('payment.free_activated', { userId: user.id, planKey, kind });
      store.save();
      return { free: true, kind, chat: chatInfo(user), invite: publicInvite(invite) };
    }
    grantDays(user, q.plan.days, `promo:${q.promo?.code || 'free'}`);
    registerPromoUse(q.promo, user, null);
    track('payment.free_activated', { userId: user.id, planKey, days: q.plan.days });
    store.save();
    return { free: true, days: q.plan.days, proUntil: user.proUntil };
  }

  const payment = {
    id: uid('pay_'),
    userId: user.id,
    kind,
    provider: q.provider.id,
    planKey,
    days: q.plan.days,
    chatForever: Boolean(q.plan.forever),
    amountRub: q.amountRub,
    amountUsd: q.amountUsd,
    currency: q.currency,
    asset: q.provider.asset,
    base: q.base,
    discount: q.discount,
    promoCode: q.promo?.code || null,
    status: 'pending',
    mode: 'demo',
    payUrl: null,
    externalId: null,
    createdAt: nowIso(),
    paidAt: null,
    expiresAt: new Date(Date.now() + 30 * 60000).toISOString(),
  };

  let created = null;
  let gatewayError = null;
  try {
    if (provider === 'cryptobot') created = await createCryptoBotInvoice(q, payment, user);
    if (provider === 'xrocket') created = await createXRocketInvoice(q, payment);
    if (provider === 'platega') created = await createPlategaInvoice(q, payment);
  } catch (err) {
    gatewayError = err.message;
    console.error(`[billing] ${provider} error:`, err.message);
  }

  if (created?.payUrl) {
    payment.mode = 'live';
    payment.payUrl = created.payUrl;
    payment.externalId = created.externalId;
    payment.gatewayRaw = created.raw;
  } else {
    // Demo checkout — lets the whole flow be tested without merchant keys.
    payment.mode = 'demo';
    payment.payUrl = `/pay/${payment.id}`;
    if (gatewayError) payment.gatewayError = gatewayError;
  }

  db().payments.unshift(payment);
  track('payment.created', { userId: user.id, paymentId: payment.id, provider, kind, mode: payment.mode, amountRub: payment.amountRub });
  store.save();

  return {
    free: false,
    kind,
    payment: publicPayment(payment),
    quote: q,
    gatewayConfigured: payment.mode === 'live',
  };
}

export function createChatInvoice(user, { planKey, provider, promoCode = null }) {
  return createInvoice(user, { planKey, provider, promoCode, kind: 'chat' });
}

export function publicPayment(p) {
  if (!p) return null;
  return {
    id: p.id,
    provider: p.provider,
    kind: p.kind || 'app',
    planKey: p.planKey,
    days: p.days,
    chatForever: Boolean(p.chatForever),
    amountRub: p.amountRub,
    amountUsd: p.amountUsd,
    currency: p.currency,
    asset: p.asset,
    status: p.status,
    mode: p.mode,
    payUrl: p.payUrl,
    createdAt: p.createdAt,
    paidAt: p.paidAt,
  };
}

export function registerPromoUse(promoRef, user, paymentId) {
  if (!promoRef?.code) return;
  const promo = findPromo(promoRef.code);
  if (!promo) return;
  promo.uses = (promo.uses || 0) + 1;
  promo.usedBy = promo.usedBy || [];
  promo.usedBy.push({ userId: user.id, at: nowIso(), paymentId });
  store.save();
}

export async function fulfillPayment(paymentId, { externalId = null, demo = false } = {}) {
  const s = db();
  const payment = s.payments.find((p) => p.id === paymentId);
  if (!payment) throw httpError(404, 'payment_not_found');
  if (payment.status === 'paid') return { alreadyPaid: true, payment: publicPayment(payment) };
  if (payment.mode === 'live' && demo) throw httpError(403, 'live_payment_requires_gateway');
  const user = userById(payment.userId);
  if (!user) throw httpError(404, 'user_not_found');

  payment.status = 'paid';
  payment.paidAt = nowIso();
  if (externalId) payment.externalId = externalId;
  const isChat = payment.kind === 'chat';
  let invite = null;
  if (isChat) {
    grantChat(user, { key: payment.planKey, days: payment.days, forever: Boolean(payment.chatForever) });
    invite = await ensureInvite(user);
  } else {
    grantDays(user, payment.days, `payment:${payment.provider}`);
  }
  registerPromoUse({ code: payment.promoCode }, user, payment.id);

  // referral revenue share (credited as bonus days)
  if (user.referredById && !isChat) {
    const inviter = userById(user.referredById);
    if (inviter) {
      const sharePct = s.settings.referralRevSharePct || 15;
      const daily = s.settings.prices.day.priceRub || 30;
      const bonusDays = Math.max(1, Math.round((payment.amountRub * sharePct) / 100 / daily));
      const base = Math.max(Date.now(), new Date(inviter.proUntil || 0).getTime());
      inviter.proUntil = new Date(base + bonusDays * 86400000).toISOString();
      inviter.referralEarnings.push({
        kind: 'payment',
        days: bonusDays,
        amountRub: Math.round(payment.amountRub * sharePct) / 100,
        userId: user.id,
        at: nowIso(),
      });
      s.notifications.unshift({
        id: uid('ntf_'),
        userId: inviter.id,
        type: 'referral',
        title: 'Реферальное начисление',
        body: `Ваш реферал оплатил подписку — начислено +${bonusDays} дн.`,
        meta: { userId: user.id, paymentId: payment.id },
        createdAt: nowIso(),
        read: false,
      });
    }
  }

  s.notifications.unshift(
    isChat
      ? {
          id: uid('ntf_'),
          userId: user.id,
          type: 'chat',
          title: 'Доступ в закрытый чат открыт',
          body: payment.chatForever
            ? 'Оплата прошла. Доступ в закрытый чат — навсегда. Ссылка ниже, она одноразовая.'
            : `Оплата прошла. Доступ в закрытый чат — ${payment.days} дн. Ссылка ниже, она одноразовая.`,
          meta: { paymentId: payment.id, inviteLink: invite?.link || null },
          createdAt: nowIso(),
          read: false,
        }
      : {
          id: uid('ntf_'),
          userId: user.id,
          type: 'payment',
          title: 'Подписка активирована',
          body: `Оплата ${payment.amountRub} ₽ прошла успешно. Подписка продлена на ${payment.days} дн.`,
          meta: { paymentId: payment.id },
          createdAt: nowIso(),
          read: false,
        },
  );

  addAudit('payment.paid', {
    paymentId: payment.id,
    userId: user.id,
    amountRub: payment.amountRub,
    provider: payment.provider,
    kind: payment.kind || 'app',
    mode: payment.mode,
  });
  store.save();
  return {
    payment: publicPayment(payment),
    user: isChat ? { chat: chatInfo(user) } : { proUntil: user.proUntil },
    invite: publicInvite(invite),
    adminNotify: user,
  };
}

export function verifyPlategaSignature(rawBody, headers) {
  const secret = process.env.PLATEGA_SECRET;
  if (!secret) return false;
  const signature = headers['x-signature'] || headers['x-platega-signature'];
  if (!signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(String(signature), 'hex'));
  } catch {
    return false;
  }
}

export function promoListForAdmin() {
  return db().promos.map((p) => ({
    ...p,
    usedCount: p.uses || 0,
    status: promoState(p).valid ? 'active' : promoState(p).reason,
  }));
}

export function createPromo({ code, type, value, maxUses = 0, perUser = 1, expiresAt = null, active = true, note = '' }) {
  if (!code || !/^[A-Z0-9_-]{3,24}$/i.test(code)) throw httpError(400, 'Некорректный формат промокода');
  if (findPromo(code)) throw httpError(409, 'Такой промокод уже существует');
  const promo = {
    code: String(code).toUpperCase(),
    type: ['percent', 'fixed', 'days'].includes(type) ? type : 'percent',
    value: Number(value) || 0,
    maxUses: Number(maxUses) || 0,
    perUser: Number(perUser) || 1,
    expiresAt,
    active: Boolean(active),
    note,
    uses: 0,
    usedBy: [],
    createdAt: nowIso(),
  };
  db().promos.unshift(promo);
  store.save();
  return promo;
}
