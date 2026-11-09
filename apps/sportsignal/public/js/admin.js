// Admin panel: statistics, users, payments, predictions, promos, referrals, settings.

const TABS = ['overview', 'users', 'payments', 'predictions', 'promos', 'referrals', 'publishing', 'settings'];

export async function renderAdmin(ctx) {
  const { root, t, esc, api, toast, fmtDateTime } = ctx;
  const ICONS = ctx.icons;
  const qs = (sel, scope = root) => scope.querySelector(sel);
  let active = sessionStorage.getItem('ss_admin_tab') || 'overview';
  if (!TABS.includes(active)) active = 'overview';

  root.innerHTML = `
    <div class="admin-tabs">
      ${TABS.map((tab) => `<button class="admin-tab ${tab === active ? 'active' : ''}" data-tab="${tab}">${t(`admin.tab.${tab}`)}</button>`).join('')}
    </div>
    <div id="admin-content"><div class="loading"><span class="spinner"></span>${t('common.loading')}</div></div>`;

  root.querySelector('.admin-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    active = btn.dataset.tab;
    sessionStorage.setItem('ss_admin_tab', active);
    root.querySelectorAll('.admin-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === active));
    load();
  });

  async function load() {
    const content = root.querySelector('#admin-content');
    content.innerHTML = `<div class="loading"><span class="spinner"></span>${t('common.loading')}</div>`;
    try {
      if (active === 'overview') await overview(content);
      else if (active === 'users') await users(content);
      else if (active === 'payments') await payments(content);
      else if (active === 'predictions') await predictions(content);
      else if (active === 'promos') await promos(content);
      else if (active === 'referrals') await referrals(content);
      else if (active === 'publishing') await publishing(content);
      else await settings(content);
    } catch (err) {
      content.innerHTML = `<div class="empty-state"><div class="icon-badge warn">${ICONS.warning}</div><h3>${t('common.error')}</h3><p>${esc(err.message)}</p><button class="btn btn-ghost" data-retry style="margin-top:12px">${t('common.retry')}</button></div>`;
      content.querySelector('[data-retry]')?.addEventListener('click', load);
    }
  }

  /* ----------------------------- publishing ----------------------------- */
  async function publishing(content) {
    const [src, pubs, chat] = await Promise.all([
      api('/api/admin/sources'),
      api('/api/admin/publications'),
      api('/api/admin/chat'),
    ]);
    const st = pubs.status;
    const status = src.status || {};
    const srcRow = (id, name, covers, configured, extra = '') => `<div class="source-card">
      <div class="source-head">
        <div><b>${esc(name)}</b><small>${esc(covers)}</small></div>
        <span class="status-dot ${configured ? 'ok' : ''}"></span>
      </div>
      <div class="source-meta">${configured ? t('admin.sourceReady') : t('admin.sourceNotConfigured')}${extra}</div>
    </div>`;
    const pubRow = (p) => `<tr>
      <td><span class="badge">${p.kind === 'channel' ? t('admin.channel') : t('admin.chatTarget')}</span></td>
      <td>${p.type === 'result' ? t('admin.resultsPub') : t('admin.predictionsPub')}</td>
      <td class="mono">${fmtDateTime(p.at)}</td>
      <td>${p.ok ? `<span class="badge badge-win">${t('admin.statusSent')}</span>` : p.demo ? `<span class="badge">${t('admin.demoSkipped')}</span>` : `<span class="badge badge-loss">${esc(p.error || t('common.error'))}</span>`}</td>
    </tr>`;
    content.innerHTML = `
      <div class="kpi-grid kpi-grid-3">
        <div class="kpi"><div class="k-label">${t('admin.liveEvents')}</div><div class="k-value">${src.counts.liveEvents}</div><div class="k-delta">${t('admin.mode')}: ${esc(src.mode)}</div></div>
        <div class="kpi"><div class="k-label">${t('admin.providerSettled')}</div><div class="k-value">${src.counts.providerSettled}</div><div class="k-delta">${t('admin.providerSettledSub')}</div></div>
        <div class="kpi"><div class="k-label">${t('admin.chatMembers')}</div><div class="k-value">${chat.stats.members}</div><div class="k-delta">${chat.stats.revenueRub.toLocaleString('ru-RU')} ₽</div></div>
      </div>
      <div class="two-col">
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.sources')}</h3><button class="btn btn-ghost btn-sm" id="sync-sources">${t('admin.sync')}</button></div>
          <p class="muted small" style="margin-bottom:12px">${t('admin.sourcesSub')}</p>
          ${src.providers.map((p) => srcRow(p.id, p.name, p.covers, p.id === 'pandascore' ? src.configured.pandascore : true)).join('')}
          ${status.espn ? `<div class="source-log mono small">${t('admin.lastSync')}: ${fmtDateTime(status.espn.at)} · ${status.espn.ok ? `${status.espn.count} ESPN / ${status.espn.pandascore || 0} PandaScore` : esc((status.espn.errors || []).slice(0, 2).join(' · ') || status.espn.error || '—')}</div>` : `<div class="source-log muted small">${t('admin.neverSynced')}</div>`}
        </div>
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.publishingSetup')}</h3></div>
          <div class="field"><label>${t('admin.channelId')}</label><input class="input" id="pub-channel" placeholder="-1001234567890 / @channel" value="${esc(st.channelId || '')}" /></div>
          <div class="field"><label>${t('admin.chatId')}</label><input class="input" id="pub-chat" placeholder="-1009876543210" value="${esc(st.chatId || '')}" /></div>
          <div class="field"><label>${t('admin.autoPredictions')}</label><button class="switch ${st.autoPublish.predictions !== false ? 'on' : ''}" id="pub-auto-pred"></button></div>
          <div class="field"><label>${t('admin.autoResults')}</label><button class="switch ${st.autoPublish.results !== false ? 'on' : ''}" id="pub-auto-res"></button></div>
          <div class="row-actions">
            <button class="btn btn-primary btn-sm" id="pub-save">${t('admin.saveSettings')}</button>
            <button class="btn btn-ghost btn-sm" data-test-pub="channel">${t('admin.testChannel')}</button>
            <button class="btn btn-ghost btn-sm" data-test-pub="chat">${t('admin.testChat')}</button>
          </div>
        </div>
      </div>
      <div class="chart-card" style="margin-top:14px">
        <div class="chart-head"><h3>${t('admin.publications')}</h3><span class="muted small">${pubs.items.length}</span></div>
        ${pubs.items.length ? `<div class="table-wrap"><table class="admin-table"><thead><tr>
          <th>${t('admin.target')}</th><th>${t('admin.type')}</th><th>${t('admin.time')}</th><th>${t('admin.status')}</th>
        </tr></thead><tbody>${pubs.items.map(pubRow).join('')}</tbody></table></div>` : `<div class="empty-state"><div class="icon-badge">${ICONS.megaphone}</div><h3>${t('admin.noPublications')}</h3><p>${t('admin.noPublicationsSub')}</p></div>`}
      </div>
      <div class="chart-card" style="margin-top:14px">
        <div class="chart-head"><h3>${t('admin.chatAccess')}</h3></div>
        <div class="kv"><span>${t('admin.chatMembers')}</span><b>${chat.stats.members} (${chat.stats.forever} ${t('chat.planForever').toLowerCase()})</b></div>
        <div class="kv"><span>${t('admin.chatRevenue')}</span><b>${chat.stats.revenueRub.toLocaleString('ru-RU')} ₽</b></div>
        <div class="kv"><span>${t('admin.invitesIssued')}</span><b>${chat.stats.invites} · ${chat.stats.invitesUsed} ${t('admin.used')}</b></div>
        <div class="kv"><span>${t('admin.chatConfigured')}</span><b>${chat.stats.configured ? t('admin.configured') : t('admin.notConfigured')}</b></div>
      </div>`;

    const state = { pred: st.autoPublish.predictions !== false, res: st.autoPublish.results !== false };
    qs('#pub-auto-pred', content).addEventListener('click', (e) => {
      state.pred = !state.pred;
      e.currentTarget.classList.toggle('on', state.pred);
    });
    qs('#pub-auto-res', content).addEventListener('click', (e) => {
      state.res = !state.res;
      e.currentTarget.classList.toggle('on', state.res);
    });
    qs('#sync-sources', content).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await api('/api/admin/sources/sync', { method: 'POST', body: {} });
        toast(res.added ? t('admin.syncDone', { n: res.added }) : t('admin.syncEmpty'), res.added ? 'success' : 'info');
        await load();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
    qs('#pub-save', content).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await api('/api/admin/settings', {
          method: 'PATCH',
          body: {
            telegramChannelId: qs('#pub-channel', content).value.trim(),
            telegramChatId: qs('#pub-chat', content).value.trim(),
            autoPublish: { predictions: state.pred, results: state.res },
          },
        });
        toast(t('admin.saved'), 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
      btn.disabled = false;
    });
    content.querySelectorAll('[data-test-pub]').forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await api('/api/admin/publications/test', { method: 'POST', body: { target: btn.dataset.testPub } });
        toast(res.ok ? t('admin.testSent') : (res.message || t('admin.notConfigured')), res.ok ? 'success' : 'error');
      } catch (err) {
        toast(err.message, 'error');
      }
      btn.disabled = false;
    }));
  }

  /* ------------------------------ overview ------------------------------ */
  async function overview(content) {
    const d = await api('/api/admin/overview');
    const kpi = (label, value, delta = '') => `<div class="kpi"><div class="k-label">${label}</div><div class="k-value">${value}</div>${delta ? `<div class="k-delta">${delta}</div>` : ''}</div>`;
    content.innerHTML = `
      <div class="kpi-grid">
        ${kpi(t('admin.users'), d.users.total, `+${d.users.new7d} / 7d`)}
        ${kpi(t('admin.activeSubs'), d.users.activeSubs, `${d.users.trial} ${t('admin.trials').toLowerCase()}`)}
        ${kpi(t('admin.revenue'), `${d.revenue.totalRub.toLocaleString('ru-RU')} ₽`, `$${d.revenue.totalUsd} · ${t('admin.conversion')} ${d.users.conversion}%`)}
        ${kpi(t('admin.accuracy'), `${d.predictions.accuracy}%`, `${d.predictions.total} ${t('result.checked').toLowerCase()}`)}
      </div>
      <div class="two-col">
        <div class="chart-card">
          <div class="chart-head">
            <h3>${t('admin.chartRevenue')}</h3>
            <div class="legend"><span><i style="background:#5eead4"></i>${t('admin.revenue')}, ₽</span><span><i style="background:#a78bfa"></i>${t('admin.signups')}</span></div>
          </div>
          ${revenueChart(d.series, t)}
        </div>
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.chartAccuracy')}</h3><span class="muted" style="font-size:11px">${t('result.thisWeek')}</span></div>
          ${accuracyChart(d.series, t)}
        </div>
      </div>
      <div class="two-col">
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.bySport')}</h3></div>
          <div class="sport-bars">
            ${Object.entries(d.predictions.bySport || {}).sort((a, b) => b[1].total - a[1].total).map(([id, v]) => `
              <div class="bar-row">
                <span class="bar-label">${ctx.sportEmoji(id)} ${esc(ctx.sportName(ctx.sportMeta(id)))}</span>
                <span class="bar-track"><i class="bar-fill" style="width:${v.accuracy}%"></i></span>
                <span class="bar-value">${v.accuracy}%</span>
              </div>`).join('') || `<p class="muted">${t('admin.noData')}</p>`}
          </div>
        </div>
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.byConfidence')}</h3></div>
          <div class="sport-bars">
            ${Object.entries(d.predictions.byConfidence || {}).map(([k, v]) => `
              <div class="bar-row">
                <span class="bar-label">${t(`confidence.${k}`)}</span>
                <span class="bar-track"><i class="bar-fill" style="width:${v.accuracy}%"></i></span>
                <span class="bar-value">${v.accuracy}%</span>
              </div>`).join('') || `<p class="muted">${t('admin.noData')}</p>`}
          </div>
          <div class="summary-box" style="margin-top:16px">
            <div class="summary-line"><span>${t('admin.paidPayments')}</span><b>${d.payments.paid}</b></div>
            <div class="summary-line"><span>${t('admin.avgCheck')}</span><b>${d.revenue.avgCheck} ₽</b></div>
            <div class="summary-line"><span>${t('admin.arpu')}</span><b>${d.revenue.arpu} ₽</b></div>
            <div class="summary-line"><span>${t('admin.revenueToday')}</span><b>${d.revenue.todayRub} ₽</b></div>
          </div>
        </div>
      </div>
      <div class="two-col">
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.recentPayments')}</h3><span class="muted" style="font-size:11px">${d.payments.demo} demo / ${d.payments.live} live</span></div>
          <div class="table-wrap" style="border:none">
            <table class="data">
              <thead><tr><th>${t('admin.user')}</th><th>${t('admin.plan')}</th><th>${t('admin.providerCol')}</th><th>${t('admin.amountCol')}</th><th>${t('admin.statusCol')}</th></tr></thead>
              <tbody>
                ${d.payments.recent.slice(0, 8).map((p) => `<tr>
                  <td>${esc(p.user?.firstName || '—')}</td>
                  <td>${p.days} ${t('common.daysShort')}</td>
                  <td>${esc(p.provider)}</td>
                  <td class="mono">${p.amountRub} ₽</td>
                  <td><span class="badge ${p.status === 'paid' ? 'badge-win' : 'badge-amber'}" style="font-size:9px">${p.status}</span></td>
                </tr>`).join('') || `<tr><td colspan="5" class="muted">${t('admin.noData')}</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.topReferrers')}</h3></div>
          ${(d.referrals.topReferrers || []).length ? `<div class="table-wrap" style="border:none"><table class="data">
            <thead><tr><th>${t('admin.user')}</th><th>${t('admin.invited')}</th><th>${t('admin.earned')}</th></tr></thead>
            <tbody>${d.referrals.topReferrers.map((r) => `<tr>
              <td><div class="user-cell"><span class="mini-avatar">${esc((r.user?.firstName || '?')[0])}</span>${esc(r.user?.firstName || r.code)} <span class="muted">${esc(r.code)}</span></div></td>
              <td>${r.count}</td>
              <td class="mono">${r.earnedDays} ${t('common.daysShort')}</td>
            </tr>`).join('')}</tbody>
          </table></div>` : `<p class="muted" style="font-size:12px">${t('admin.noData')}</p>`}
          <div class="summary-box" style="margin-top:14px">
            <div class="summary-line"><span>${t('profile.invited')}</span><b>${d.referrals.total}</b></div>
            <div class="summary-line"><span>${t('profile.earnedDays')}</span><b>${d.referrals.earnedDays}</b></div>
            <div class="summary-line"><span>${t('admin.promosCreate')}</span><b>${d.promos.total} / ${d.promos.redemptions}</b></div>
          </div>
        </div>
      </div>`;

    // quick actions
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px';
    actions.innerHTML = `
      <button class="btn btn-ghost btn-sm" data-seed>${t('admin.seed')}</button>
      <button class="btn btn-ghost btn-sm" data-go="predictions">${t('admin.tab.predictions')}</button>
      <button class="btn btn-ghost btn-sm" data-go="promos">${t('admin.tab.promos')}</button>
      <span class="badge ${d.bot.running ? 'badge-win' : 'badge-amber'}" style="align-self:center">${d.bot.running ? t('admin.botConnected') : t('admin.botDemo')} · @${esc(d.bot.username)}</span>
      <span class="badge" style="align-self:center">${t('admin.sourceLabel')}: ${esc(d.servers.source)}</span>`;
    content.prepend(actions);
    actions.querySelector('[data-seed]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try { await api('/api/admin/seed', { method: 'POST', body: {} }); toast(t('admin.seeded'), 'success'); load(); }
      catch (err) { toast(err.message, 'error'); btn.disabled = false; }
    });
    actions.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => {
      active = b.dataset.go;
      sessionStorage.setItem('ss_admin_tab', active);
      root.querySelectorAll('.admin-tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === active));
      load();
    }));
  }

  /* ------------------------------- users -------------------------------- */
  async function users(content) {
    let page = 1;
    let search = '';
    content.innerHTML = `
      <div class="toolbar">
        <div class="search-box">${ctx.icons.search}<input id="admin-user-search" placeholder="${t('admin.searchUsers')}" /></div>
        <div style="flex:1"></div>
        <span class="badge" id="users-total">—</span>
      </div>
      <div id="users-table"><div class="loading"><span class="spinner"></span></div></div>`;
    let debounce;
    content.querySelector('#admin-user-search').addEventListener('input', (e) => {
      search = e.target.value;
      clearTimeout(debounce);
      debounce = setTimeout(() => fetchUsers(1), 300);
    });

    async function fetchUsers(p = 1) {
      page = p;
      const data = await api(`/api/admin/users?search=${encodeURIComponent(search)}&page=${page}`);
      content.querySelector('#users-total').textContent = `${data.total} ${t('admin.users').toLowerCase()}`;
      const wrap = content.querySelector('#users-table');
      wrap.innerHTML = `
        <div class="table-wrap">
          <table class="data">
            <thead><tr>
              <th>${t('admin.user')}</th><th>Telegram</th><th>${t('profile.subscription')}</th>
              <th>${t('admin.payments')}</th><th>${t('admin.invited')}</th><th>${t('admin.dateCol')}</th><th>${t('admin.actionsCol')}</th>
            </tr></thead>
            <tbody>
              ${data.items.map((u) => `<tr>
                <td><div class="user-cell"><span class="mini-avatar">${esc((u.firstName || '?')[0])}</span><div><div>${esc(u.firstName)} ${esc(u.lastName || '')}</div><div class="muted" style="font-size:10px">${esc(u.refCode)} ${u.role === 'admin' ? '· admin' : ''} ${u.banned ? '· ' + ICONS.lock : ''}</div></div></div></td>
                <td class="mono" style="font-size:11px">${u.username ? '@' + esc(u.username) : esc(u.telegramId)}</td>
                <td>${u.pro ? `<span class="badge badge-win" style="font-size:9px">${t('pricing.daysLeft', { days: Math.max(0, Math.ceil((new Date(u.proUntil) - new Date()) / 86400000)) })}</span>` : `<span class="badge" style="font-size:9px">${t('pricing.expired')}</span>`}</td>
                <td>${u.payments} · <span class="mono">${u.spentRub} ₽</span></td>
                <td>${u.invitedCount}</td>
                <td class="mono" style="font-size:10.5px">${ctx.fmtDate(u.createdAt)}</td>
                <td><div class="table-actions">
                  <button class="tiny-btn ok" data-act="grant_days" data-id="${u.id}">+30d</button>
                  <button class="tiny-btn" data-act="revoke" data-id="${u.id}">−</button>
                  <button class="tiny-btn ${u.banned ? 'ok' : 'danger'}" data-act="${u.banned ? 'unban' : 'ban'}" data-id="${u.id}">${u.banned ? t('admin.unban') : t('admin.ban')}</button>
                  <button class="tiny-btn" data-act="${u.role === 'admin' ? 'make_user' : 'make_admin'}" data-id="${u.id}">${u.role === 'admin' ? t('admin.makeUser') : t('admin.makeAdmin')}</button>
                </div></td>
              </tr>`).join('') || `<tr><td colspan="7" class="muted">${t('admin.noData')}</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="pagination">
          <button class="tiny-btn" data-page="${Math.max(1, page - 1)}" ${page === 1 ? 'disabled' : ''}>←</button>
          <span>${page} / ${Math.max(1, Math.ceil(data.total / data.perPage))}</span>
          <button class="tiny-btn" data-page="${page + 1}" ${page * data.perPage >= data.total ? 'disabled' : ''}>→</button>
        </div>`;
      wrap.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', async () => {
        const { act, id } = btn.dataset;
        let days;
        if (act === 'grant_days') {
          const input = prompt(t('admin.grant'), '30');
          if (!input) return;
          days = Number(input);
        }
        btn.disabled = true;
        try {
          await api(`/api/admin/users/${id}`, { method: 'PATCH', body: { action: act, days } });
          fetchUsers(page);
        } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
      }));
      wrap.querySelectorAll('[data-page]').forEach((btn) => btn.addEventListener('click', () => fetchUsers(Number(btn.dataset.page))));
    }
    await fetchUsers(1);
  }

  /* ------------------------------ payments ------------------------------ */
  async function payments(content) {
    const data = await api('/api/admin/payments');
    content.innerHTML = `
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>ID</th><th>${t('admin.user')}</th><th>${t('admin.plan')}</th><th>${t('admin.providerCol')}</th><th>${t('admin.amountCol')}</th><th>${t('admin.mode')}</th><th>${t('admin.statusCol')}</th><th>${t('admin.dateCol')}</th><th></th></tr></thead>
          <tbody>
            ${data.items.map((p) => `<tr>
              <td class="mono" style="font-size:10px">${esc(p.id.slice(0, 12))}</td>
              <td>${esc(p.user?.firstName || '—')}<div class="muted" style="font-size:10px">${esc(p.user?.username || '')}</div></td>
              <td>${p.days} ${t('common.daysShort')}</td>
              <td>${esc(p.provider)}</td>
              <td class="mono">${p.amountRub} ₽ / $${p.amountUsd}</td>
              <td><span class="badge" style="font-size:9px">${p.mode}</span></td>
              <td><span class="badge ${p.status === 'paid' ? 'badge-win' : p.status === 'pending' ? 'badge-amber' : 'badge-loss'}" style="font-size:9px">${p.status}</span></td>
              <td class="mono" style="font-size:10px">${ctx.fmtDateTime(p.createdAt)}</td>
              <td>${p.status === 'pending' ? `<button class="tiny-btn ok" data-confirm="${p.id}">${t('admin.confirmPayment')}</button>` : ''}</td>
            </tr>`).join('') || `<tr><td colspan="9" class="muted">${t('admin.noData')}</td></tr>`}
          </tbody>
        </table>
      </div>`;
    content.querySelectorAll('[data-confirm]').forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/api/admin/payments/${btn.dataset.confirm}/confirm`, { method: 'POST', body: {} });
        toast(t('pricing.paySuccess'), 'success');
        payments(content);
      } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
    }));
  }

  /* ----------------------------- predictions ---------------------------- */
  async function predictions(content) {
    const data = await api('/api/admin/predictions');
    content.innerHTML = `
      <div class="kpi-grid" style="grid-template-columns:repeat(4,1fr)">
        <div class="kpi"><div class="k-label">${t('admin.accuracy')}</div><div class="k-value" style="color:var(--teal)">${data.stats.accuracy}%</div></div>
        <div class="kpi"><div class="k-label">${t('admin.upcoming')}</div><div class="k-value">${data.items.filter((p) => p.status === 'pending').length}</div></div>
        <div class="kpi"><div class="k-label">${t('result.won')}</div><div class="k-value" style="color:var(--win)">${data.stats.won}</div></div>
        <div class="kpi"><div class="k-label">${t('result.lost')}</div><div class="k-value" style="color:var(--loss)">${data.stats.lost}</div></div>
      </div>
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>${t('admin.dateCol')}</th><th>${t('result.bySport')}</th><th>${t('admin.user')} / ${t('feed.details')}</th><th>${t('detail.market')}</th><th>${t('feed.probability')}</th><th>${t('feed.odds')}</th><th>${t('admin.predictionResult')}</th><th>${t('admin.statusCol')}</th><th></th></tr></thead>
          <tbody>
            ${data.items.map((p) => `<tr>
              <td class="mono" style="font-size:10px">${ctx.fmtDateTime(p.startsAt)}</td>
              <td>${ctx.sportEmoji(p.sportId)} ${esc(ctx.sportName(ctx.sportMeta(p.sportId)))}</td>
              <td>${esc(p.home)} — ${esc(p.away)}<div class="muted" style="font-size:10px">${esc(p.leagueName)}</div></td>
              <td><span class="badge" style="font-size:9px">${esc(ctx.pickLabel(p))}</span></td>
              <td class="mono">${p.probability}%</td>
              <td class="mono">${Number(p.bookOdds).toFixed(2)}</td>
              <td class="mono">${p.scoreHome != null ? `${p.scoreHome}:${p.scoreAway}` : '—'}</td>
              <td><span class="badge ${p.status === 'won' ? 'badge-win' : p.status === 'lost' ? 'badge-loss' : 'badge-amber'}" style="font-size:9px">${p.status === 'won' ? t('result.won') : p.status === 'lost' ? t('result.lost') : t('result.pending')}</span></td>
              <td>${p.status === 'pending' ? `<button class="tiny-btn" data-settle="${p.id}">${t('admin.settle')}</button>` : ''}</td>
            </tr>`).join('') || `<tr><td colspan="9" class="muted">${t('admin.noData')}</td></tr>`}
          </tbody>
        </table>
      </div>`;
    content.querySelectorAll('[data-settle]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm(t('admin.settleConfirm'))) return;
      btn.disabled = true;
      try {
        await api(`/api/admin/predictions/${btn.dataset.settle}/settle`, { method: 'POST', body: {} });
        toast(t('admin.settled'), 'success');
        predictions(content);
      } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
    }));
  }

  /* -------------------------------- promos ------------------------------ */
  async function promos(content) {
    const data = await api('/api/admin/promos');
    content.innerHTML = `
      <div class="two-col">
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.promosCreate')}</h3></div>
          <div class="field"><label>${t('admin.promoCode')}</label><input class="input" id="p-code" placeholder="SPRING25" /></div>
          <div class="input-row">
            <div class="field" style="flex:1"><label>${t('admin.promoType')}</label>
              <select class="select" id="p-type" style="width:100%">
                <option value="percent">${t('admin.type.percent')}</option>
                <option value="fixed">${t('admin.type.fixed')}</option>
                <option value="days">${t('admin.type.days')}</option>
              </select>
            </div>
            <div class="field" style="flex:1"><label>${t('admin.promoValue')}</label><input class="input" id="p-value" type="number" value="20" /></div>
          </div>
          <div class="input-row">
            <div class="field" style="flex:1"><label>${t('admin.promoMax')}</label><input class="input" id="p-max" type="number" value="100" /></div>
            <div class="field" style="flex:1"><label>${t('admin.promoPerUser')}</label><input class="input" id="p-per" type="number" value="1" /></div>
          </div>
          <div class="field"><label>${t('admin.promoNote')}</label><input class="input" id="p-note" /></div>
          <button class="btn btn-primary btn-block" id="p-create">${t('admin.create')}</button>
        </div>
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.tab.promos')}</h3><span class="muted" style="font-size:11px">${data.items.length}</span></div>
          <div class="table-wrap" style="border:none">
            <table class="data" style="min-width:0">
              <thead><tr><th>${t('admin.promoCode')}</th><th>${t('admin.promoType')}</th><th>${t('admin.promoValue')}</th><th>${t('admin.promoMax')}</th><th>${t('admin.statusCol')}</th><th></th></tr></thead>
              <tbody>
                ${data.items.map((p) => `<tr>
                  <td class="mono">${esc(p.code)}<div class="muted" style="font-size:9.5px">${esc(p.note || '')}</div></td>
                  <td>${t(`admin.type.${p.type}`)}</td>
                  <td>${p.type === 'percent' ? p.value + '%' : p.type === 'fixed' ? p.value + ' ₽' : p.value + ' ' + t('common.daysShort')}</td>
                  <td>${p.uses}${p.maxUses ? ' / ' + p.maxUses : ''}</td>
                  <td><span class="badge ${p.status === 'active' ? 'badge-win' : 'badge-amber'}" style="font-size:9px">${p.status}</span></td>
                  <td><div class="table-actions">
                    <button class="tiny-btn" data-toggle-promo="${p.code}" data-active="${p.active ? '1' : '0'}">${p.active ? 'off' : 'on'}</button>
                    <button class="tiny-btn danger" data-del-promo="${p.code}">×</button>
                  </div></td>
                </tr>`).join('') || `<tr><td colspan="6" class="muted">${t('admin.noData')}</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>`;
    content.querySelector('#p-create').addEventListener('click', async () => {
      const body = {
        code: content.querySelector('#p-code').value.trim(),
        type: content.querySelector('#p-type').value,
        value: Number(content.querySelector('#p-value').value),
        maxUses: Number(content.querySelector('#p-max').value),
        perUser: Number(content.querySelector('#p-per').value),
        note: content.querySelector('#p-note').value.trim(),
      };
      try {
        await api('/api/admin/promos', { method: 'POST', body });
        toast(t('admin.promoCreated'), 'success');
        promos(content);
      } catch (err) { toast(err.message, 'error'); }
    });
    content.querySelectorAll('[data-toggle-promo]').forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api(`/api/admin/promos/${btn.dataset.togglePromo}`, { method: 'PATCH', body: { active: btn.dataset.active !== '1' } });
        promos(content);
      } catch (err) { toast(err.message, 'error'); }
    }));
    content.querySelectorAll('[data-del-promo]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm(`${t('admin.delete')} ${btn.dataset.delPromo}?`)) return;
      try {
        await api(`/api/admin/promos/${btn.dataset.delPromo}`, { method: 'DELETE' });
        promos(content);
      } catch (err) { toast(err.message, 'error'); }
    }));
  }

  /* ------------------------------ referrals ----------------------------- */
  async function referrals(content) {
    const data = await api('/api/admin/referrals');
    content.innerHTML = `
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>${t('admin.user')}</th><th>${t('admin.invited')}</th><th>${t('profile.paying')}</th><th>${t('admin.earned')}</th><th>${t('admin.promoCode')}</th></tr></thead>
          <tbody>
            ${data.items.map((r) => `<tr>
              <td><div class="user-cell"><span class="mini-avatar">${esc((r.user?.firstName || '?')[0])}</span><div>${esc(r.user?.firstName || '')}<div class="muted" style="font-size:10px">@${esc(r.user?.username || '')}</div></div></div></td>
              <td>${r.invited.length}</td>
              <td>${r.paying ? ICONS.check : '—'}</td>
              <td class="mono">${r.earnedDays} ${t('common.daysShort')} ${r.earnedRub ? `· ${Math.round(r.earnedRub)} ₽` : ''}</td>
              <td class="mono">${esc(r.user?.refCode || '')}</td>
            </tr>`).join('') || `<tr><td colspan="5" class="muted">${t('admin.noData')}</td></tr>`}
          </tbody>
        </table>
      </div>`;
  }

  /* ------------------------------- settings ----------------------------- */
  async function settings(content) {
    const data = await api('/api/admin/settings');
    const s = data.settings;
    const envRow = (label, ok) => `<div class="status-line"><span class="status-dot ${ok ? 'ok' : ''}"></span>${label}: <b style="margin-left:auto">${ok ? t('admin.configured') : t('admin.notConfigured')}</b></div>`;
    content.innerHTML = `
      <div class="settings-grid">
        <div class="chart-card">
          <div class="chart-head"><h3>${t('admin.settingsPayments')}</h3></div>
          <div class="field"><label>${t('admin.trialDays')}</label><input class="input" id="s-trial" type="number" value="${s.trialDays}" /></div>
          <div class="field"><label>${t('admin.referralBonus')}</label><input class="input" id="s-refbonus" type="number" value="${s.referralBonusDays}" /></div>
          <div class="field"><label>${t('admin.revShare')}</label><input class="input" id="s-revshare" type="number" value="${s.referralRevSharePct}" /></div>
          <div class="field"><label>${t('admin.paymentsEnabled')}</label>
            <button class="switch ${s.paymentsEnabled ? 'on' : ''}" id="s-payments"></button>
          </div>
          <h3 style="margin:18px 0 10px;font-size:12.5px">${t('admin.prices')}</h3>
          ${['day', 'p3', 'p7', 'p30'].map((key) => `<div class="input-row" style="margin-bottom:8px">
            <span class="badge" style="min-width:56px;justify-content:center">${s.prices[key].days}${t('common.daysShort')}</span>
            <input class="input" id="price-${key}-rub" type="number" value="${s.prices[key].priceRub}" placeholder="₽" />
            <input class="input" id="price-${key}-usd" type="number" step="0.1" value="${s.prices[key].priceUsd}" placeholder="$" />
          </div>`).join('')}
          <button class="btn btn-primary btn-block" id="s-save" style="margin-top:12px">${t('admin.saveSettings')}</button>
        </div>
        <div>
          <div class="chart-card">
            <div class="chart-head"><h3>${t('admin.integrations')}</h3></div>
            ${envRow('CryptoBot', data.env.cryptobot)}
            ${envRow('xRocket', data.env.xrocket)}
            ${envRow('Platega', data.env.platega)}
            ${envRow('Telegram Bot', data.env.telegramBot)}
            <div class="status-line"><span class="status-dot ${data.bot.running ? 'ok' : ''}"></span>Bot: <b style="margin-left:auto">@${esc(data.bot.username)}</b></div>
            <div class="status-line"><span class="status-dot ${data.env.source === 'live' ? 'ok' : ''}"></span>${t('admin.sourceLabel')}: <b style="margin-left:auto">${esc(data.env.source)}</b></div>
            <div class="kv" style="margin-top:8px"><span>PUBLIC_URL</span><b style="font-size:10.5px">${esc(data.env.publicUrl)}</b></div>
            ${data.bot.lastError ? `<p class="demo-note" style="color:var(--loss)">${esc(data.bot.lastError)}</p>` : ''}
          </div>
          <div class="chart-card">
            <div class="chart-head"><h3>${t('admin.broadcast')}</h3></div>
            <div class="field"><textarea class="textarea" id="broadcast-text" placeholder="${t('admin.broadcastPlaceholder')}"></textarea></div>
            <button class="btn btn-ghost btn-block" id="broadcast-send">${t('admin.send')}</button>
          </div>
        </div>
      </div>`;
    let paymentsOn = s.paymentsEnabled;
    content.querySelector('#s-payments').addEventListener('click', (e) => {
      paymentsOn = !paymentsOn;
      e.currentTarget.classList.toggle('on', paymentsOn);
    });
    content.querySelector('#s-save').addEventListener('click', async () => {
      const prices = {};
      for (const key of ['day', 'p3', 'p7', 'p30']) {
        prices[key] = {
          priceRub: Number(content.querySelector(`#price-${key}-rub`).value),
          priceUsd: Number(content.querySelector(`#price-${key}-usd`).value),
        };
      }
      try {
        await api('/api/admin/settings', {
          method: 'PATCH',
          body: {
            trialDays: Number(content.querySelector('#s-trial').value),
            referralBonusDays: Number(content.querySelector('#s-refbonus').value),
            referralRevSharePct: Number(content.querySelector('#s-revshare').value),
            paymentsEnabled: paymentsOn,
            prices,
          },
        });
        toast(t('profile.saved'), 'success');
        await ctx.refreshBoot();
        settings(content);
      } catch (err) { toast(err.message, 'error'); }
    });
    content.querySelector('#broadcast-send').addEventListener('click', async (e) => {
      const text = content.querySelector('#broadcast-text').value.trim();
      if (!text) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await api('/api/admin/broadcast', { method: 'POST', body: { text } });
        toast(t('admin.sent', { n: res.recipients }), 'success');
        content.querySelector('#broadcast-text').value = '';
      } catch (err) { toast(err.message, 'error'); }
      btn.disabled = false;
    });
  }

  await load();
}

/* ------------------------------------------------------------------ */
/* SVG charts                                                          */
/* ------------------------------------------------------------------ */
function revenueChart(series, t) {
  const W = 640;
  const H = 200;
  const pad = { l: 34, r: 8, t: 10, b: 24 };
  if (!series?.length) return `<p class="muted">${t('admin.noData')}</p>`;
  const maxRev = Math.max(10, ...series.map((d) => d.revenue || 0));
  const maxSign = Math.max(2, ...series.map((d) => d.signups || 0));
  const stepX = (W - pad.l - pad.r) / (series.length - 1 || 1);
  const y = (v) => H - pad.b - (v / maxRev) * (H - pad.t - pad.b);
  const ys = (v) => H - pad.b - (v / maxSign) * (H - pad.t - pad.b);

  const revPts = series.map((d, i) => [pad.l + i * stepX, y(d.revenue || 0)]);
  const signPts = series.map((d, i) => [pad.l + i * stepX, ys(d.signups || 0)]);
  const line = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const area = `${line(revPts)} L${pad.l + (series.length - 1) * stepX},${H - pad.b} L${pad.l},${H - pad.b} Z`;

  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs>
      <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#5eead4" stop-opacity="0.35"/>
        <stop offset="100%" stop-color="#5eead4" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${[0, 0.25, 0.5, 0.75, 1].map((f) => `<line class="chart-grid-line" x1="${pad.l}" y1="${pad.t + f * (H - pad.t - pad.b)}" x2="${W - pad.r}" y2="${pad.t + f * (H - pad.t - pad.b)}" />`).join('')}
    <path d="${area}" fill="url(#revGrad)" />
    <path d="${line(revPts)}" fill="none" stroke="#5eead4" stroke-width="2" stroke-linejoin="round" />
    <path d="${line(signPts)}" fill="none" stroke="#a78bfa" stroke-width="1.6" stroke-dasharray="3 3" />
    ${revPts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="2.4" fill="#5eead4" />`).join('')}
    ${series.map((d, i) => i % 3 === 0 ? `<text class="chart-axis" x="${pad.l + i * stepX}" y="${H - 6}" text-anchor="middle">${new Date(d.date).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}</text>` : '').join('')}
    <text class="chart-axis" x="4" y="${pad.t + 8}">${Math.round(maxRev)}₽</text>
  </svg>`;
}

function accuracyChart(series, t) {
  const W = 640;
  const H = 200;
  const pad = { l: 28, r: 8, t: 10, b: 24 };
  const data = (series || []).filter((d) => d.accuracy != null);
  if (!data.length) return `<p class="muted">${t('admin.noData')}</p>`;
  const barW = (W - pad.l - pad.r) / data.length - 6;
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    ${[0, 0.25, 0.5, 0.75, 1].map((f) => `<line class="chart-grid-line" x1="${pad.l}" y1="${pad.t + f * (H - pad.t - pad.b)}" x2="${W - pad.r}" y2="${pad.t + f * (H - pad.t - pad.b)}" />`).join('')}
    <line class="chart-grid-line" x1="${pad.l}" y1="${H - pad.b - ((H - pad.t - pad.b) * 0.7)}" x2="${W - pad.r}" y2="${H - pad.b - ((H - pad.t - pad.b) * 0.7)}" stroke="#5eead4" stroke-opacity="0.25" stroke-dasharray="4 4" />
    ${data.map((d, i) => {
      const h = ((H - pad.t - pad.b) * d.accuracy) / 100;
      return `<rect x="${pad.l + i * ((W - pad.l - pad.r) / data.length) + 3}" y="${H - pad.b - h}" width="${barW}" height="${h}" rx="3" fill="${d.accuracy >= 65 ? '#34d399' : d.accuracy >= 55 ? '#fbbf24' : '#fb7185'}" opacity="0.85" />`;
    }).join('')}
    ${data.map((d, i) => i % 3 === 0 ? `<text class="chart-axis" x="${pad.l + i * ((W - pad.l - pad.r) / data.length) + barW / 2 + 3}" y="${H - 6}" text-anchor="middle">${new Date(d.date).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}</text>` : '').join('')}
    <text class="chart-axis" x="4" y="${pad.t + 8}">100%</text>
  </svg>`;
}
