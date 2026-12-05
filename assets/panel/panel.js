// nx-kv-rt 自见面板：登录 → 选工作空间 → 看共享任务 / 录入条目 / 发接入令牌。
// vanilla JS：面板只服务「数据展示 + 快速共享」，不引入构建链。
(() => {
  'use strict';

  const state = { me: null, groups: [], groupId: 0, tab: 'open', entries: [], picks: [] };

  const $ = (sel) => document.querySelector(sel);
  const main = $('#main');

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  /** ISO → 「YYYY-MM-DD HH:mm」（与 nx-kv 全站时间口径一致）。 */
  function fmt(s) {
    if (!s) return '—';
    return String(s).slice(0, 16).replace('T', ' ');
  }

  function toast(msg) {
    let el = $('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 1800);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `${res.status} ${res.statusText}`);
    return data;
  }

  // ─── 认证区 ────────────────────────────────────────────────────────

  function renderAuth() {
    const area = $('#auth-area');
    if (!state.me) {
      area.innerHTML = '<span class="notice">未登录</span>';
      return;
    }
    if (state.me.authed) {
      area.innerHTML = `
        <span>${esc(state.me.user)}${state.me.via === 'token' ? '（令牌）' : ''}</span>
        <button class="btn small" id="btn-logout">退出</button>`;
      $('#btn-logout').onclick = async () => {
        await api('/api/logout', { method: 'POST' });
        location.reload();
      };
      return;
    }
    if (state.me.mode === 'oidc') {
      area.innerHTML = `<a class="btn primary" href="/auth/login">OIDC 统一登录</a>`;
    } else {
      area.innerHTML = `
        <input type="text" id="dev-name" placeholder="用户名" style="width:130px" />
        <button class="btn primary" id="btn-dev">本地登录</button>`;
      $('#btn-dev').onclick = async () => {
        await api('/api/dev/login', { method: 'POST', body: { name: $('#dev-name').value } });
        location.reload();
      };
    }
  }

  /** 未登录空态：登录动作内联在视口 1/3 处，不和右上角隔着整个视口宽度。 */
  function renderLoginAnchor() {
    if (state.me.mode === 'oidc') {
      return `<div class="login-anchor"><p class="login-tip">统一登录后即可查看与共享任务。</p>
        <a class="btn primary" href="/auth/login">OIDC 统一登录</a></div>`;
    }
    return `<div class="login-anchor">
      <p class="login-tip">本机调试模式：填个名字就能进（生产部署走 OIDC 统一登录）。</p>
      <div class="form-row" style="justify-content:center">
        <input type="text" id="dev-name2" placeholder="用户名" style="width:180px" />
        <button class="btn primary" id="btn-dev2">本地登录</button>
      </div>
    </div>`;
  }

  function wireLoginAnchor() {
    const btn = $('#btn-dev2');
    if (!btn) return;
    btn.onclick = async () => {
      await api('/api/dev/login', { method: 'POST', body: { name: $('#dev-name2').value } });
      location.reload();
    };
  }

  // ─── 主区 ──────────────────────────────────────────────────────────

  function groupBar() {
    const opts = state.groups
      .map((g) => `<option value="${g.id}" ${g.id === state.groupId ? 'selected' : ''}>${esc(g.name)}</option>`)
      .join('');
    return `
      <div class="bar">
        <div class="form-row">
          <select id="sel-group">${opts}</select>
          <div class="seg">
            <button data-tab="open" class="${state.tab === 'open' ? 'active' : ''}">未领取</button>
            <button data-tab="done" class="${state.tab === 'done' ? 'active' : ''}">已完成</button>
          </div>
          <span class="card-meta">${state.entries.length} 条 · 主题「共享任务」</span>
        </div>
        <button class="btn primary" id="btn-new">共享一条任务</button>
      </div>`;
  }

  function entryCard(e) {
    const imgs = (e.images || [])
      .map((i) => `<div class="pick" title="${esc(i.name)}">🖼 ${esc(i.name)}</div>`)
      .join('');
    const imgThumbs = (e.images || [])
      .map((i) => `<img src="/images/${esc(i.id)}" alt="${esc(i.name)}" loading="lazy"
        onclick="window.open(this.src)" />`)
      .join('');
    return `
      <div class="card">
        <div class="card-head">
          <span class="card-title">${esc(e.title)}</span>
          <span class="badge ${e.status}">${e.status === 'open' ? '未领取' : '已完成'}</span>
          <span class="card-meta">#${e.id} · ${esc(e.createdBy)} · ${esc(e.createdAt.slice(0, 16).replace('T', ' '))}</span>
        </div>
        ${e.text ? `<p class="card-text">${esc(e.text)}</p>` : ''}
        ${imgThumbs ? `<div class="imgs">${imgThumbs}</div>` : ''}
        ${e.status === 'done' && e.doneNote ? `<div class="card-done">✓ ${esc(e.doneNote)}</div>` : ''}
        ${imgs && e.status === 'open' ? `<div class="picks">${imgs}</div>` : ''}
      </div>`;
  }

  function newEntryForm() {
    return `
      <div class="section">
        <h2>共享一条任务到「${esc(groupName())}」</h2>
        <div class="form-card">
          <label class="field"><span>标题（必填）</span>
            <input type="text" id="f-title" style="width:100%" placeholder="一句话说清要做什么" />
          </label>
          <label class="field"><span>正文</span>
            <textarea id="f-text" placeholder="细节、验收标准、相关链接…"></textarea>
          </label>
          <div class="form-row">
            <input type="file" id="f-images" multiple accept="image/*" />
            <span class="card-meta">图片会作为附件随条目共享，领取方自动下载到本地任务</span>
          </div>
          <div class="picks" id="f-picks"></div>
          <div class="form-row" style="margin-top:12px">
            <button class="btn primary" id="f-submit">共享</button>
            <button class="btn" id="f-cancel">收起</button>
          </div>
        </div>
      </div>`;
  }

  function tokenSection() {
    return `
      <div class="section">
        <h2>接入令牌（给 nx-kv 插件 / 脚本用，Bearer 认证）</h2>
        <div class="form-card">
          <div class="form-row">
            <input type="text" id="tk-name" placeholder="令牌名（如：我的工作机）" style="width:220px" />
            <button class="btn" id="tk-create">签发令牌</button>
          </div>
          <div id="tk-out"></div>
          <div id="tk-list" class="card-meta" style="margin-top:10px"></div>
        </div>
      </div>`;
  }

  function groupName() {
    return state.groups.find((g) => g.id === state.groupId)?.name || '';
  }

  async function render() {
    renderAuth();
    if (!state.me) {
      main.innerHTML = '<div class="empty">加载中…</div>';
    }
    if (!state.me || !state.me.authed) {
      main.innerHTML = renderLoginAnchor();
      wireLoginAnchor();
      return;
    }
    if (!state.groups.length) {
      main.innerHTML = `<div class="empty">还没有工作空间。</div>`;
      return;
    }
    if (!state.groupId) state.groupId = state.groups[0].id;

    main.innerHTML =
      groupBar() +
      `<div id="entries">${state.entries.length ? state.entries.map(entryCard).join('') : '<div class="empty">（空）</div>'}</div>` +
      (state.showForm ? newEntryForm() : '') +
      tokenSection();

    $('#sel-group').onchange = (ev) => {
      state.groupId = Number(ev.target.value);
      loadEntries();
    };
    for (const btn of document.querySelectorAll('.seg button')) {
      btn.onclick = () => {
        state.tab = btn.dataset.tab;
        loadEntries();
      };
    }
    $('#btn-new').onclick = () => {
      state.showForm = !state.showForm;
      render();
    };
    if (state.showForm) wireForm();
    wireTokens();
  }

  function wireForm() {
    const picks = $('#f-picks');
    $('#f-images').onchange = (ev) => {
      state.picks = Array.from(ev.target.files || []);
      picks.innerHTML = state.picks.map((f) => `<span class="pick">${esc(f.name)}</span>`).join('');
    };
    $('#f-cancel').onclick = () => {
      state.showForm = false;
      render();
    };
    $('#f-submit').onclick = async () => {
      const title = $('#f-title').value.trim();
      if (!title) return toast('标题不能为空');
      try {
        const imageIds = [];
        for (const file of state.picks) {
          const dataB64 = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result));
            r.onerror = reject;
            r.readAsDataURL(file);
          });
          const up = await api('/api/images', {
            method: 'POST',
            body: { name: file.name, contentType: file.type || 'image/png', dataB64 },
          });
          imageIds.push(up.image.id);
        }
        await api('/api/entries', {
          method: 'POST',
          body: { groupId: state.groupId, title, text: $('#f-text').value, imageIds },
        });
        state.showForm = false;
        state.picks = [];
        toast('已共享');
        await loadEntries();
      } catch (e) {
        toast(`共享失败: ${e.message}`);
      }
    };
  }

  async function wireTokens() {
    try {
      const { tokens } = await api('/api/tokens');
      $('#tk-list').innerHTML = tokens.length
        ? tokens.map((t) => `<div>#${t.id} ${esc(t.name)} · 建立 ${esc(fmt(t.createdAt))} · 最近使用 ${esc(t.lastUsedAt ? fmt(t.lastUsedAt) : '—')}</div>`).join('')
        : '还没有令牌。插件侧粘贴这里签发的令牌即可连上本服务。';
    } catch {
      $('#tk-list').textContent = '';
    }
    $('#tk-create').onclick = async () => {
      try {
        const created = await api('/api/tokens', { method: 'POST', body: { name: $('#tk-name').value } });
        $('#tk-out').innerHTML = `<div class="token-out">${esc(created.token)}</div>
          <div class="card-meta">只显示这一次，粘贴到 nx-kv 插件的「远程任务」设置页。</div>`;
      } catch (e) {
        toast(e.message);
      }
    };
  }

  async function loadEntries() {
    if (!state.groupId) return render();
    try {
      const { entries } = await api(`/api/entries?groupId=${state.groupId}&status=${state.tab}`);
      state.entries = entries;
    } catch (e) {
      state.entries = [];
      toast(e.message);
    }
    render();
  }

  async function boot() {
    try {
      state.me = await api('/api/whoami');
      renderAuth();
      if (state.me.authed) {
        state.groups = (await api('/api/groups')).groups;
      }
      await render();
      if (state.me.authed && state.groups.length) await loadEntries();
    } catch (e) {
      main.innerHTML = `<div class="notice">加载失败: ${esc(e.message)}</div>`;
    }
  }

  boot();
})();
