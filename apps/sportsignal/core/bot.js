import { db, store, uid, nowIso, userById, chatInfo } from './store.js';
import { confirmLogin, botUsername } from './auth.js';
import { createInvite, chatTarget, chatConfigured } from './chat.js';

const API = 'https://api.telegram.org';
let running = false;
let botInfo = null;
let lastError = null;
let startedAt = null;
let offset = 0;
let pollTimer = null;

export function botStatus() {
  return {
    enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    running,
    username: botInfo?.username || botUsername(),
    name: botInfo?.first_name || 'SportSignal',
    startedAt,
    lastError,
    webhook: process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL}/api/telegram/webhook` : null,
  };
}

async function api(method, payload = null) {
  const tokenValue = process.env.TELEGRAM_BOT_TOKEN;
  if (!tokenValue) throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  const res = await fetch(`${API}/bot${tokenValue}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(data.description || `telegram_${method}_failed`);
  return data.result;
}

export async function sendTelegram(chatId, text, buttons = null) {
  if (!process.env.TELEGRAM_BOT_TOKEN) return { skipped: true };
  const extra = { parse_mode: 'HTML', disable_web_page_preview: true };
  if (buttons?.length) extra.reply_markup = { inline_keyboard: buttons };
  try {
    return await api('sendMessage', { chat_id: chatId, text, ...extra });
  } catch (err) {
    lastError = err.message;
    console.error('[bot] sendMessage failed:', err.message);
    return { error: err.message };
  }
}

export function escapeHtml(str = '') {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export async function startBot() {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.log('[bot] demo mode: no TELEGRAM_BOT_TOKEN, login links are simulated');
    return botStatus();
  }
  if (running) return botStatus();
  try {
    botInfo = await api('getMe');
    running = true;
    startedAt = new Date().toISOString();
    db().settings.botUsername = botInfo.username;
    store.save();
    console.log(`[bot] connected as @${botInfo.username}`);
    poll();
  } catch (err) {
    lastError = err.message;
    console.error('[bot] failed to start:', err.message);
  }
  return botStatus();
}

async function poll() {
  if (!running) return;
  try {
    const updates = await api('getUpdates', { timeout: 25, offset, allowed_updates: ['message', 'callback_query'] });
    for (const upd of updates || []) {
      offset = upd.update_id + 1;
      await handleUpdate(upd).catch((err) => console.error('[bot] handler error:', err.message));
    }
    lastError = null;
  } catch (err) {
    lastError = err.message;
    await new Promise((r) => setTimeout(r, 4000));
  }
  if (running) {
    pollTimer = setTimeout(poll, 500);
    if (pollTimer.unref) pollTimer.unref();
  }
}

export async function handleUpdate(upd) {
  const msg = upd.message;
  if (!msg) return;
  const chatId = msg.chat?.id;
  const text = (msg.text || '').trim();
  const from = msg.from || {};
  if (!text.startsWith('/start') && !text.startsWith('/help') && !text.startsWith('/status')) {
    await sendTelegram(chatId, 'Откройте мини-приложение и выберите прогнозы. Команды: /start, /status');
    return;
  }
  const payload = text.split(' ').slice(1).join(' ').trim();

  if (payload.startsWith('login_')) {
    const loginToken = payload.slice('login_'.length);
    try {
      const { user } = confirmLogin(loginToken, from, {});
      await sendTelegram(
        chatId,
        `✅ <b>Вход выполнен</b>\n\nПривет, ${escapeHtml(user.firstName)}! Вернитесь в браузер — вы уже авторизованы.\n\nВаша подписка активна до <b>${new Date(user.proUntil).toLocaleDateString('ru-RU')}</b>.`,
      );
    } catch (err) {
      const reason = err.code === 'login_token_expired' ? 'Ссылка истекла — получите новую на сайте.' : 'Ссылка не найдена. Получите новую на сайте.';
      await sendTelegram(chatId, `⚠️ ${reason}`);
    }
    return;
  }

  if (payload.startsWith('chat')) {
    const user = db().users.find((u) => String(u.telegramId) === String(from.id));
    if (user && chatInfo(user).active) {
      try {
        const invite = await createInvite(user);
        await sendTelegram(chatId, `🔐 Одноразовая ссылка в закрытый чат:\n${escapeHtml(invite.link)}\n\nДействует 72 часа.`);
      } catch (err) {
        await sendTelegram(chatId, `Не удалось создать ссылку: ${escapeHtml(err.message)}`);
      }
    } else {
      await sendTelegram(
        chatId,
        'Закрытый чат доступен по подписке: 1 день, неделя, месяц или навсегда.\nОформить можно в приложении → раздел «Закрытый чат».',
        [[{ text: 'Открыть тарифы чата', url: `${process.env.PUBLIC_URL || 'https://sportsignal.app'}/chat` }]],
      );
    }
    return;
  }

  if (payload.startsWith('ref_')) {
    const code = payload.slice('ref_'.length).toUpperCase();
    await sendTelegram(
      chatId,
      `🎁 Реферальный код <code>${escapeHtml(code)}</code> принят.\n\nОткройте сайт и войдите — бонусные дни начислятся автоматически.`,
      [[{ text: 'Открыть SportSignal', url: process.env.PUBLIC_URL || 'https://sportsignal.app' }]],
    );
    return;
  }

  const user = db().users.find((u) => String(u.telegramId) === String(from.id));
  await sendTelegram(
    chatId,
    [
      '🏟 <b>SportSignal</b> — прогнозы на спорт и киберспорт на основе открытых данных.',
      '',
      'Как начать:',
      '1. Откройте сайт и нажмите «Войти через Telegram».',
      '2. Подтвердите вход в этом боте.',
      '3. Выберите виды спорта и получите 3 дня бесплатно.',
      '',
      user ? `Ваш тариф активен до <b>${new Date(user.proUntil).toLocaleDateString('ru-RU')}</b>.` : 'Команды: /start, /status',
      '',
      '⚠️ Прогнозы носят информационный характер и не являются точным предсказанием результата.',
    ].join('\n'),
    [[{ text: 'Открыть приложение', url: process.env.PUBLIC_URL || 'https://sportsignal.app' }]],
  );
}

export function notifyResult(notification) {
  const user = userById(notification.userId);
  if (!user || !user.telegramId || user.demo || String(user.telegramId).startsWith('demo_')) return;
  const status = notification.meta?.status === 'won' ? '✅ прогноз зашёл' : '❌ прогноз не зашёл';
  sendTelegram(
    user.telegramId,
    `🔔 <b>${escapeHtml(notification.title)}</b>\n\n${escapeHtml(notification.body)}\n${status}\n\n<i>Прогноз не является точным предсказанием.</i>`,
  );
}

/* ===================================================================== */
/* Publications: results channel + private predictions chat               */
/* ===================================================================== */
const PICK_RU = {
  home: 'П1 · победа хозяев',
  away: 'П2 · победа гостей',
  draw: 'Х · ничья',
  home_or_draw: '1X · хозяева или ничья',
  draw_or_away: 'X2 · ничья или гости',
  over: 'ТБ',
  under: 'ТМ',
};

export function pickText(pred) {
  const base = PICK_RU[pred?.pick] || pred?.pick || '';
  if (pred?.market === 'total' && pred?.line != null) return `${base} ${pred.line}`;
  return base;
}

function fmtWhen(iso) {
  try {
    return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function formatPredictionPost(pred) {
  const reason = (pred.reasons || [])[0]?.text || '';
  return [
    `📊 <b>Новый прогноз</b> · ${escapeHtml(pred.leagueName)}`,
    `<b>${escapeHtml(pred.home)} — ${escapeHtml(pred.away)}</b> · ${fmtWhen(pred.startsAt)}`,
    '',
    `Прогноз: <b>${escapeHtml(pickText(pred))}</b>`,
    `Вероятность: <b>${Math.round(pred.probability)}%</b> · коэффициент <b>${Number(pred.bookOdds).toFixed(2)}</b>`,
    reason ? `\n<i>${escapeHtml(reason)}</i>` : '',
    '',
    '⚠️ Прогноз не является точным предсказанием результата.',
  ].filter((line) => line !== '').join('\n');
}

export function formatResultPost(pred, event) {
  const won = pred?.status === 'won';
  return [
    `${won ? '✅' : '❌'} <b>${won ? 'Прогноз зашёл' : 'Прогноз не зашёл'}</b> · ${escapeHtml(pred?.leagueName || '')}`,
    `<b>${escapeHtml(event?.home || pred?.home)} ${event?.scoreHome ?? '—'}:${event?.scoreAway ?? '—'} ${escapeHtml(event?.away || pred?.away)}</b>`,
    '',
    `Прогноз: ${escapeHtml(pickText(pred))} · кф ${Number(pred?.bookOdds || 0).toFixed(2)}`,
    '',
    '<i>Статистика по всем прогнозам открыта в приложении. Прогноз не является точным предсказанием.</i>',
  ].join('\n');
}

export function formatExpressPost(express) {
  const won = express.status === 'won';
  return [
    `${won ? '✅' : '❌'} <b>Экспресс ${won ? 'зашёл' : 'не зашёл'}</b> · ${express.legs.length} события`,
    '',
    ...express.legs.map((l, i) => `${i + 1}. ${escapeHtml(l.home)} — ${escapeHtml(l.away)} · ${escapeHtml(pickText(l))}`),
    '',
    `Итоговый коэффициент: <b>${Number(express.odds).toFixed(2)}</b>`,
    '',
    '<i>Прогнозы не являются точным предсказанием. 18+</i>',
  ].join('\n');
}

function recordPublication({ kind, type, text, chatId, ok, error, skipped }) {
  const s = db();
  s.publications = s.publications || [];
  s.publications.unshift({
    id: uid('pub_'),
    kind,
    type,
    chatId: chatId || null,
    text,
    ok: Boolean(ok),
    demo: Boolean(skipped),
    error: error || null,
    at: nowIso(),
  });
  if (s.publications.length > 500) s.publications.length = 500;
  store.save();
}

async function publish(kind, type, text) {
  const s = db();
  const auto = s.settings.autoPublish || {};
  if ((type === 'prediction' && auto.predictions === false) || (type === 'result' && auto.results === false)) {
    return { skipped: 'disabled' };
  }
  const chatId = kind === 'channel'
    ? process.env.TELEGRAM_CHANNEL_ID || s.settings.telegramChannelId || null
    : chatTarget();
  if (!process.env.TELEGRAM_BOT_TOKEN || !chatId) {
    recordPublication({ kind, type, text, chatId, ok: false, skipped: true, error: 'not_configured' });
    return { skipped: 'not_configured' };
  }
  const res = await sendTelegram(chatId, text);
  recordPublication({ kind, type, text, chatId, ok: !res?.error, error: res?.error || null });
  return res;
}

export function publishResult(pred, event) {
  const text = formatResultPost(pred, event);
  publish('channel', 'result', text).catch((err) => console.error('[bot] channel publish:', err.message));
  publish('chat', 'result', text).catch((err) => console.error('[bot] chat publish:', err.message));
}

export function publishExpress(express) {
  publish('channel', 'result', formatExpressPost(express)).catch(() => {});
}

export function publishPrediction(pred) {
  return publish('chat', 'prediction', formatPredictionPost(pred)).catch((err) => {
    console.error('[bot] prediction publish:', err.message);
    return { error: err.message };
  });
}

export function publicationFeed(limit = 40) {
  return (db().publications || []).slice(0, limit);
}

export function publicationsStatus() {
  const s = db();
  return {
    channelId: process.env.TELEGRAM_CHANNEL_ID || s.settings.telegramChannelId || null,
    chatId: chatTarget(),
    configured: Boolean(process.env.TELEGRAM_BOT_TOKEN) && Boolean(process.env.TELEGRAM_CHANNEL_ID || s.settings.telegramChannelId),
    chatConfigured: chatConfigured(),
    autoPublish: s.settings.autoPublish || { predictions: true, results: true },
    last: (s.publications || [])[0] || null,
  };
}

/** Sends a single-use invite link into the user's Telegram DM. */
export async function sendChatInvite(user, invite) {
  if (!user?.telegramId || user.demo || String(user.telegramId).startsWith('demo_')) return { skipped: true };
  return sendTelegram(
    user.telegramId,
    [
      '🔐 <b>Доступ в закрытый чат SportSignal</b>',
      '',
      'Ваша персональная ссылка (одноразовая, действует 72 часа):',
      `<a href="${escapeHtml(invite.link)}">Войти в закрытый чат</a>`,
      '',
      'Ссылка работает один раз. Не пересылайте её третьим лицам.',
    ].join('\n'),
  );
}

export function stopBot() {
  running = false;
  if (pollTimer) clearTimeout(pollTimer);
}
