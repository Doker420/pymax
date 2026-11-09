import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const DEFAULT_STATE = {
  meta: { version: 1, createdAt: new Date().toISOString(), seededFor: null },
  users: [],
  sessions: {},
  loginTokens: {},
  events: {},
  predictions: {},
  favorites: [],
  expresses: [],
  chatInvites: [],
  publications: [],
  sources: {},
  chatPlans: {
    chatDay: { key: 'chatDay', days: 1, priceRub: 149, priceUsd: 2.9 },
    chatWeek: { key: 'chatWeek', days: 7, priceRub: 690, priceUsd: 12.9 },
    chatMonth: { key: 'chatMonth', days: 30, priceRub: 1990, priceUsd: 29 },
    chatForever: { key: 'chatForever', days: 0, forever: true, priceRub: 7990, priceUsd: 99 },
  },
  payments: [],
  promos: [],
  notifications: [],
  audit: [],
  settings: {
    trialDays: 3,
    prices: {
      day: { priceUsd: 0.5, priceRub: 30, days: 1 },
      p3: { priceUsd: 1.2, priceRub: 99, days: 3 },
      p7: { priceUsd: 2.5, priceRub: 199, days: 7 },
      p30: { priceUsd: 7.9, priceRub: 590, days: 30 },
    },
    referralBonusDays: 3,
    referralRevSharePct: 15,
    paymentsEnabled: true,
  },
};

class Store {
  constructor() {
    this.state = null;
    this._timer = null;
    this._writing = false;
  }

  load() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DB_FILE)) {
      try {
        const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        this.state = { ...structuredClone(DEFAULT_STATE), ...raw };
        this.state.settings = { ...DEFAULT_STATE.settings, ...(raw.settings || {}) };
      } catch (err) {
        console.error('[store] failed to read db.json, starting fresh:', err.message);
        this.state = structuredClone(DEFAULT_STATE);
      }
    } else {
      this.state = structuredClone(DEFAULT_STATE);
    }
    return this.state;
  }

  saveNow() {
    if (!this.state) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${DB_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state));
    fs.renameSync(tmp, DB_FILE);
  }

  save() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      try {
        this.saveNow();
      } catch (err) {
        console.error('[store] save failed:', err.message);
      }
    }, 200);
    if (this._timer.unref) this._timer.unref();
  }
}

export const store = new Store();
export const db = () => store.state;

export function uid(prefix = '') {
  return `${prefix}${crypto.randomBytes(8).toString('hex')}`;
}

export function token(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function nowIso() {
  return new Date().toISOString();
}

export function addAudit(type, payload = {}) {
  const s = store.state;
  s.audit.unshift({ id: uid('a_'), type, payload, at: nowIso() });
  if (s.audit.length > 5000) s.audit.length = 5000;
}

export function track(event, meta = {}) {
  addAudit(event, meta);
}

// ------- queries -------
export function userById(id) {
  return store.state.users.find((u) => u.id === id) || null;
}

export function userByTelegramId(tgId) {
  return store.state.users.find((u) => String(u.telegramId) === String(tgId)) || null;
}

export function userByRefCode(code) {
  if (!code) return null;
  return store.state.users.find((u) => u.refCode === String(code).toUpperCase()) || null;
}

export function userByLoginToken(loginToken) {
  return store.state.users.find((u) => u.loginToken && u.loginToken.token === loginToken) || null;
}

export function userBySession(sessionToken) {
  const s = store.state.sessions[sessionToken];
  if (!s) return null;
  return userById(s.userId);
}

export function isPro(user, at = Date.now()) {
  return Boolean(user && user.proUntil && new Date(user.proUntil).getTime() > at);
}

export function subscriptionInfo(user) {
  const s = store.state;
  const trialEnd = user ? new Date(user.trialEndsAt || 0).getTime() : 0;
  const proEnd = user ? new Date(user.proUntil || 0).getTime() : 0;
  return {
    active: isPro(user),
    plan: proEnd > trialEnd ? 'paid' : user && user.trialEndsAt ? 'trial' : 'none',
    proUntil: user?.proUntil || null,
    trialEndsAt: user?.trialEndsAt || null,
    daysLeft: user?.proUntil ? Math.max(0, Math.ceil((new Date(user.proUntil).getTime() - Date.now()) / 86400000)) : 0,
    trialDays: s.settings.trialDays,
  };
}

export function grantDays(user, days, reason = 'subscription') {
  if (!user || !days) return;
  const base = Math.max(Date.now(), new Date(user.proUntil || 0).getTime());
  user.proUntil = new Date(base + days * 86400000).toISOString();
  user.subscriptionHistory = user.subscriptionHistory || [];
  user.subscriptionHistory.push({ days, reason, at: nowIso() });
  store.save();
}

export function revokePro(user) {
  user.proUntil = new Date(Math.min(Date.now(), new Date(user.trialEndsAt || 0).getTime())).toISOString();
  store.save();
}

export function chatInfo(user) {
  if (!user) return { active: false, forever: false, until: null, daysLeft: 0 };
  if (user.chatForever) return { active: true, forever: true, until: null, daysLeft: null };
  const until = user.chatUntil ? new Date(user.chatUntil).getTime() : 0;
  const active = until > Date.now();
  return {
    active,
    forever: false,
    until: user.chatUntil || null,
    daysLeft: active ? Math.ceil((until - Date.now()) / 86400000) : 0,
  };
}

export function grantChat(user, plan) {
  if (!user) return chatInfo(null);
  if (plan.forever) {
    user.chatForever = true;
    user.chatUntil = null;
  } else {
    const base = Math.max(Date.now(), new Date(user.chatUntil || 0).getTime());
    user.chatUntil = new Date(base + plan.days * 86400000).toISOString();
    user.chatForever = false;
  }
  user.chatHistory = user.chatHistory || [];
  user.chatHistory.push({ plan: plan.key, days: plan.days, forever: Boolean(plan.forever), at: nowIso() });
  store.save();
  return chatInfo(user);
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    telegramId: user.telegramId,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    photoUrl: user.photoUrl || null,
    lang: user.lang,
    sports: user.sports,
    role: user.role,
    refCode: user.refCode,
    referredByCode: user.referredByCode || null,
    createdAt: user.createdAt,
    onboardingDone: Boolean(user.onboardingDone),
    banned: Boolean(user.banned),
    chat: chatInfo(user),
  };
}
