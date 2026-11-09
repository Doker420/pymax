import { store, db, uid, token, nowIso, userByTelegramId, userByLoginToken, userByRefCode, track, userById } from './store.js';

export const COOKIE = 'ss_sid';
const LOGIN_TTL = 15 * 60 * 1000;
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function botUsername() {
  return process.env.TELEGRAM_BOT_USERNAME || db().settings.botUsername || 'SportSignalBot';
}

function makeRefCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => REF_ALPHABET[Math.floor(Math.random() * REF_ALPHABET.length)]).join('');
  } while (db().users.some((u) => u.refCode === code));
  return code;
}

export function telegramLoginUrl(tokenValue) {
  return `https://t.me/${botUsername()}?start=login_${tokenValue}`;
}

export function createLoginToken({ refCode = null, lang = 'ru' } = {}) {
  const s = db();
  // clean up old tokens
  for (const [t, v] of Object.entries(s.loginTokens)) {
    if (v.expiresAt < Date.now() || v.usedAt && Date.now() - v.usedAt > LOGIN_TTL) delete s.loginTokens[t];
  }
  const value = token(18);
  const payload = {
    token: value,
    refCode,
    lang,
    status: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + LOGIN_TTL,
    sessionToken: null,
  };
  s.loginTokens[value] = payload;
  track('auth.login_link_created', { refCode });
  store.save();
  return {
    token: value,
    url: telegramLoginUrl(value),
    botUsername: botUsername(),
    expiresAt: payload.expiresAt,
    deepLink: `tg://resolve?domain=${botUsername()}&start=login_${value}`,
  };
}

export function confirmLogin(loginToken, tgUser = {}, { demo = false, admin = false } = {}) {
  const s = db();
  const entry = s.loginTokens[loginToken];
  if (!entry) throw httpError(404, 'login_token_not_found');
  if (entry.expiresAt < Date.now()) throw httpError(410, 'login_token_expired');
  if (entry.status === 'confirmed' && entry.sessionToken) {
    return { sessionToken: entry.sessionToken, user: userById(entry.userId) };
  }

  const telegramId = demo ? `demo_${Math.random().toString(36).slice(2, 10)}` : String(tgUser.id);
  if (!demo && !tgUser.id) throw httpError(400, 'telegram_user_required');

  let user = demo ? null : userByTelegramId(telegramId);
  const isFirstUser = s.users.length === 0;
  if (!user) {
    user = createUser({
      telegramId,
      username: tgUser.username || (demo ? 'demo_user' : `user${telegramId}`),
      firstName: tgUser.first_name || (demo ? 'Demo' : 'Player'),
      lastName: tgUser.last_name || '',
      photoUrl: tgUser.photo_url || null,
      lang: entry.lang || tgUser.language_code || 'ru',
      refCode: entry.refCode,
      role: admin || (isFirstUser && !demo) ? 'admin' : 'user',
      demo,
    });
  }

  const sessionToken = token(24);
  s.sessions[sessionToken] = { userId: user.id, createdAt: nowIso(), demo };
  entry.status = 'confirmed';
  entry.usedAt = Date.now();
  entry.userId = user.id;
  entry.sessionToken = sessionToken;
  user.lastLoginAt = nowIso();
  user.logins = (user.logins || 0) + 1;
  track('auth.login', { userId: user.id, demo });
  store.save();
  return { sessionToken, user };
}

export function createUser({ telegramId, username, firstName, lastName, photoUrl, lang = 'ru', refCode = null, role = 'user', demo = false, sports = null }) {
  const s = db();
  const settings = s.settings;
  const createdAt = new Date();
  const user = {
    id: uid('u_'),
    telegramId: String(telegramId),
    username: username || '',
    firstName: firstName || 'Player',
    lastName: lastName || '',
    photoUrl: photoUrl || null,
    lang: lang || 'ru',
    sports: sports || [],
    role,
    refCode: makeRefCode(),
    referredByCode: null,
    createdAt: createdAt.toISOString(),
    lastLoginAt: null,
    logins: 0,
    demo: Boolean(demo),
    banned: false,
    onboardingDone: false,
    trialEndsAt: new Date(createdAt.getTime() + (settings.trialDays || 3) * 86400000).toISOString(),
    proUntil: new Date(createdAt.getTime() + (settings.trialDays || 3) * 86400000).toISOString(),
    subscriptionHistory: [{ days: settings.trialDays || 3, reason: 'trial', at: createdAt.toISOString() }],
    referralEarnings: [],
    promosUsed: [],
    notificationPrefs: { results: true, daily: true, favorites: true },
  };

  if (refCode) {
    const inviter = userByRefCode(refCode);
    if (inviter && inviter.telegramId !== user.telegramId) {
      user.referredByCode = inviter.refCode;
      user.referredById = inviter.id;
      // welcome bonus for the invited user
      user.proUntil = new Date(new Date(user.proUntil).getTime() + 2 * 86400000).toISOString();
      user.trialEndsAt = user.proUntil;
      user.subscriptionHistory.push({ days: 2, reason: 'referral_welcome', at: createdAt.toISOString() });
      // reward the inviter for a qualified signup
      const bonus = s.settings.referralBonusDays || 3;
      const base = Math.max(Date.now(), new Date(inviter.proUntil || 0).getTime());
      inviter.proUntil = new Date(base + bonus * 86400000).toISOString();
      inviter.referralEarnings.push({ kind: 'signup', days: bonus, userId: user.id, at: createdAt.toISOString() });
      inviter.subscriptionHistory.push({ days: bonus, reason: 'referral', at: createdAt.toISOString() });
      s.notifications.unshift({
        id: uid('ntf_'),
        userId: inviter.id,
        type: 'referral',
        title: 'Новый реферал',
        body: `По вашей ссылке зарегистрировался ${user.firstName}. Начислено +${bonus} дн. подписки.`,
        meta: { userId: user.id },
        createdAt: createdAt.toISOString(),
        read: false,
      });
    }
  }

  s.users.push(user);
  track('user.created', { userId: user.id, role, demo, refCode });
  store.save();
  return user;
}

export function destroySession(sessionToken) {
  if (!sessionToken) return;
  delete db().sessions[sessionToken];
  store.save();
}

export function cookieSetHeader(sessionToken) {
  return `${COOKIE}=${sessionToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`;
}

export function cookieClearHeader() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = message;
  Object.assign(err, extra);
  return err;
}

export function requireUser(ctx) {
  if (!ctx.user) throw httpError(401, 'unauthorized');
  if (ctx.user.banned) throw httpError(403, 'banned');
  return ctx.user;
}

export function requireAdmin(ctx) {
  requireUser(ctx);
  if (ctx.user.role !== 'admin') throw httpError(403, 'admin_only');
  return ctx.user;
}

export function onboard(user, { sports, lang }) {
  if (Array.isArray(sports)) {
    user.sports = sports.filter((x) => typeof x === 'string').slice(0, 20);
  }
  if (lang) user.lang = lang;
  user.onboardingDone = true;
  track('onboarding.completed', { userId: user.id, sports: user.sports, lang: user.lang });
  store.save();
  return user;
}
