// Private Telegram chat: paid access, single-use invite links.
//
// The bot must be an administrator of the private chat with the "invite users"
// right. Chat id is read from TELEGRAM_CHAT_ID (e.g. -1001234567890) or from
// settings.telegramChatId. Without a token the module works in demo mode and
// issues simulated links so the whole purchase flow stays testable.

import crypto from 'node:crypto';
import { store, db, uid, nowIso, chatInfo, grantChat, track, userById } from './store.js';
import { httpError } from './auth.js';

export const CHAT_PLAN_KEYS = ['chatDay', 'chatWeek', 'chatMonth', 'chatForever'];

export function chatPlansRaw() {
  return db().chatPlans || {};
}

export function listChatPlans() {
  const plans = chatPlansRaw();
  const base = plans.chatDay?.priceRub || 149;
  return CHAT_PLAN_KEYS.map((key) => {
    const p = plans[key];
    if (!p) return null;
    const days = p.forever ? 0 : Number(p.days) || 1;
    return {
      key,
      days,
      forever: Boolean(p.forever),
      priceRub: Number(p.priceRub) || 0,
      priceUsd: Number(p.priceUsd) || 0,
      perDayRub: days ? Math.round((p.priceRub / days) * 10) / 10 : null,
      perDayUsd: days ? Math.round((p.priceUsd / days) * 100) / 100 : null,
      savePct: days ? Math.max(0, Math.round((1 - p.priceRub / days / base) * 100)) : null,
      popular: key === 'chatMonth',
    };
  }).filter(Boolean);
}

export function getChatPlan(key) {
  const plan = listChatPlans().find((p) => p.key === key);
  if (!plan) throw httpError(400, 'unknown_plan');
  return plan;
}

export function chatAccess(user) {
  return chatInfo(user);
}

export function chatTarget() {
  return process.env.TELEGRAM_CHAT_ID || db().settings.telegramChatId || null;
}

export function chatConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && chatTarget());
}

export async function botApi(method, payload) {
  const tokenValue = process.env.TELEGRAM_BOT_TOKEN;
  if (!tokenValue) throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  const res = await fetch(`https://api.telegram.org/bot${tokenValue}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(data.description || `telegram_${method}_failed`);
  return data.result;
}

function demoLink() {
  return `https://t.me/+ss${crypto.randomBytes(7).toString('base64url')}`;
}

/**
 * Creates a single-use invite link for the private chat and stores it.
 * Previous unused invites of the same user are revoked so a leaked link
 * cannot be reused by a third party.
 */
export async function createInvite(user, { hours = 72 } = {}) {
  if (!user) throw httpError(401, 'unauthorized');
  const access = chatInfo(user);
  if (!access.active) throw httpError(402, 'chat_subscription_required');
  const expiresAt = new Date(Date.now() + hours * 3600000);
  let link = null;
  let demo = true;
  let error = null;

  if (chatConfigured()) {
    try {
      const result = await botApi('createChatInviteLink', {
        chat_id: chatTarget(),
        name: `SS ${user.id.slice(-6)}`,
        member_limit: 1,
        expire_date: Math.floor(expiresAt.getTime() / 1000),
      });
      link = result.invite_link;
      demo = false;
    } catch (err) {
      error = err.message;
      console.error('[chat] createChatInviteLink failed:', err.message);
    }
  }
  if (!link) link = demoLink();

  const s = db();
  s.chatInvites = s.chatInvites || [];
  for (const inv of s.chatInvites) {
    if (inv.userId === user.id && !inv.revoked && !inv.used) inv.revoked = true;
  }
  const invite = {
    id: uid('inv_'),
    userId: user.id,
    link,
    demo,
    error,
    memberLimit: 1,
    expiresAt: expiresAt.toISOString(),
    createdAt: nowIso(),
    revoked: false,
    used: false,
  };
  s.chatInvites.unshift(invite);
  if (s.chatInvites.length > 500) s.chatInvites.length = 500;
  track('chat.invite_created', { userId: user.id, demo, error });
  store.save();
  return invite;
}

export function activeInvite(user) {
  if (!user) return null;
  const now = Date.now();
  return (
    (db().chatInvites || []).find(
      (i) =>
        i.userId === user.id &&
        !i.revoked &&
        !i.used &&
        new Date(i.expiresAt).getTime() > now,
    ) || null
  );
}

export function publicInvite(invite) {
  if (!invite) return null;
  return {
    id: invite.id,
    link: invite.link,
    demo: Boolean(invite.demo),
    expiresAt: invite.expiresAt,
    createdAt: invite.createdAt,
    memberLimit: invite.memberLimit,
    error: invite.error || null,
  };
}

/** Idempotent helper: ensure the user has a fresh link after payment. */
export async function ensureInvite(user) {
  const existing = activeInvite(user);
  if (existing) return existing;
  return createInvite(user);
}

export function revokeInvites(userId) {
  for (const inv of db().chatInvites || []) {
    if (inv.userId === userId && !inv.used) inv.revoked = true;
  }
  store.save();
}

export function chatStats() {
  const s = db();
  const users = s.users || [];
  const active = users.filter((u) => chatInfo(u).active);
  const invites = (s.chatInvites || []).filter((i) => !i.revoked);
  const payments = (s.payments || []).filter((p) => p.kind === 'chat' && p.status === 'paid');
  return {
    members: active.length,
    forever: active.filter((u) => chatInfo(u).forever).length,
    invites: invites.length,
    invitesUsed: (s.chatInvites || []).filter((i) => i.used).length,
    revenueRub: payments.reduce((sum, p) => sum + (p.amountRub || 0), 0),
    payments: payments.length,
    configured: chatConfigured(),
    chatId: chatTarget() || null,
  };
}

export { grantChat, userById };
