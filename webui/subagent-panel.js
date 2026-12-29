/*! WhaleLife 对话页「子代理」页内面板.
 * 属于 WorkBuddy（buddy-credits）子插件 buddy-credits/subagent 的前端。
 * 目标：像 DSH 那样在「对话」页顶部显示「N 个子代理」，点开就在当前页展开面板看过程，
 * 再点「返回对话」收起——不切页面、不开新标签。
 * 数据来源：插件自己的 HTTP 接口（/plugins/buddy-credits/subagent/*），同源、带登录 cookie。
 */
(function () {
  'use strict';
  var API = '/plugins/buddy-credits/subagent';
  var POLL_MS = 1800;
  var EV_POLL_MS = 1400;

  var state = { open: false, runId: null, runs: [], events: [], eventsKey: '', timer: null, evTimer: null, lastError: '' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function fmtMs(ms) {
    if (ms == null) return '—';
    if (ms < 1000) return Math.round(ms) + 'ms';
    if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
    return Math.floor(ms / 60000) + 'm' + Math.round((ms % 60000) / 1000) + 's';
  }
  function fmtK(n) {
    if (n == null) return '0';
    return n >= 10000 ? (n / 1000).toFixed(1) + 'k' : String(n);
  }
  var ST = { queued: '排队', running: '运行中', completed: '完成', failed: '失败', max_steps: '超步数', aborted: '无进展中止', cancelled: '取消', interrupted: '中断', timeout: '超时' };
  var EV_LABEL = { step: '模型', tool: '工具', created: '创建', start: '开始', end: '结束', error: '错误', step_error: '模型出错', interrupted: '中断', queued_done: '排队结束', abort: '中止', fallback: '回退' };

  async function post(path, body) {
    var r = await fetch(API + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body || {})
    });
    var j = {};
    try { j = await r.json(); } catch (e) {}
    return Object.assign({ status: r.status }, j);
  }

  /* ── 样式（只加一次） ── */
  function ensureStyle() {
    if (document.getElementById('sa-panel-style')) return;
    var st = document.createElement('style');
    st.id = 'sa-panel-style';
    st.textContent = [
      '.sa-entry{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line,#e4e4ee);background:transparent;border-radius:999px;padding:4px 10px;font-size:12px;color:inherit;cursor:pointer}',
      '.sa-entry:hover{border-color:var(--accent,#6158d9);color:var(--accent,#6158d9)}',
      '.sa-entry b{font-weight:600}',
      '.sa-entry .sa-dot{width:7px;height:7px;border-radius:50%;background:#35c07a;display:inline-block}',
      '.sa-entry .sa-dot.busy{background:#e0a030;animation:sa-pulse 1.1s infinite}',
      '@keyframes sa-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '.sa-panel{position:absolute;z-index:40;left:0;right:0;top:100%;margin-top:8px;background:var(--panel,#fff);border:1px solid var(--line,#e4e4ee);border-radius:14px;box-shadow:0 18px 44px rgba(20,18,45,.18);padding:12px 14px;max-height:min(62vh,560px);overflow:hidden;display:flex;flex-direction:column}',
      '.sa-panel[hidden]{display:none}',
      '.sa-panel-head{display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}',
      '.sa-panel-head strong{font-size:13px}',
      '.sa-panel-head .sp{flex:1 1 auto}',
      '.sa-tab{border:1px solid var(--line,#e4e4ee);background:transparent;border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer;color:inherit}',
      '.sa-tab.on{background:var(--accent,#6158d9);border-color:var(--accent,#6158d9);color:#fff}',
      '.sa-body{overflow:auto;min-height:0;flex:1 1 auto}',
      '.sa-row{border:1px solid var(--line,#e4e4ee);border-radius:10px;padding:8px 10px;margin-bottom:8px;cursor:pointer}',
      '.sa-row.on{border-color:var(--accent,#6158d9)}',
      '.sa-row .t{display:flex;align-items:center;gap:6px;font-size:13px}',
      '.sa-row .m{font-size:11.5px;color:var(--muted,#777);margin-top:3px}',
      '.sa-badge{font-size:11px;border-radius:999px;padding:1px 8px;border:1px solid var(--line,#e4e4ee)}',
      '.sa-badge.running{background:#fff4dd;border-color:#f0cf8a;color:#8a6100}',
      '.sa-badge.completed{background:#e8f8ee;border-color:#a8dfbe;color:#1c6b41}',
      '.sa-badge.failed,.sa-badge.timeout,.sa-badge.max_steps,.sa-badge.aborted,.sa-badge.cancelled,.sa-badge.interrupted{background:#fdecec;border-color:#f0b4b4;color:#8c2020}',
      '.sa-ev{border-bottom:1px solid rgba(127,127,127,.14);padding:5px 0;font-size:12px}',
      '.sa-ev:last-child{border-bottom:0}',
      '.sa-ev .hd{color:var(--muted,#777);font-size:11.5px}',
      '.sa-ev .args{color:var(--muted,#777);word-break:break-word}',
      '.sa-ev.err .hd{color:#b3261e}',
      '.sa-empty{color:var(--muted,#777);font-size:12px;padding:10px 2px}',
      '.sa-panel-foot{font-size:11px;color:var(--muted,#777);margin-top:6px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}',
      '.sa-panel-foot a{color:var(--accent,#6158d9)}',
      '.sa-back{border:1px solid var(--line,#e4e4ee);background:transparent;border-radius:8px;padding:3px 10px;font-size:12px;cursor:pointer;color:inherit}'
    ].join('\n');
    document.head.appendChild(st);
  }

  /* ── 入口按钮（挂在对话页 chat-header 里） ── */
  function ensureEntry() {
    if (window.location.hash.replace(/^#/, '') !== 'chat') return null;
    var header = document.querySelector('.chat-header');
    if (!header) return null;
    var btn = document.getElementById('sa-entry');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'sa-entry';
      btn.className = 'sa-entry';
      btn.title = '查看子代理（在当前页展开，不跳转）';
      btn.innerHTML = '<span class="sa-dot"></span><span>子代理 <b id="sa-entry-count">0</b></span>';
      btn.addEventListener('click', function () { toggle(); });
      // 插在「更换模型」按钮前面
      var link = header.querySelector('a[href="#bindings"]');
      if (link && link.parentNode === header) header.insertBefore(btn, link);
      else header.appendChild(btn);
    }
    return btn;
  }

  /* ── 面板 ── */
  function ensurePanel() {
    var header = document.querySelector('.chat-header');
    if (!header) return null;
    var panel = document.getElementById('sa-panel');
    if (!panel) {
      // chat-header 需要 relative 定位，面板才能贴在它下面
      if (getComputedStyle(header).position === 'static') header.style.position = 'relative';
      panel = document.createElement('div');
      panel.id = 'sa-panel';
      panel.className = 'sa-panel';
      panel.hidden = true;
      panel.innerHTML = [
        '<div class="sa-panel-head">',
        '  <strong>子代理</strong>',
        '  <button type="button" class="sa-tab on" data-sa-f="all">全部</button>',
        '  <button type="button" class="sa-tab" data-sa-f="running">运行中</button>',
        '  <button type="button" class="sa-tab" data-sa-f="done">已完成</button>',
        '  <button type="button" class="sa-tab" data-sa-f="failed">失败</button>',
        '  <span class="sp"></span>',
        '  <button type="button" class="sa-back" id="sa-back">← 返回对话</button>',
        '</div>',
        '<div class="sa-body" id="sa-body"></div>',
        '<div class="sa-panel-foot"><span id="sa-foot-tip"></span><span class="sp" style="flex:1 1 auto"></span><a href="/plugins/buddy-credits/subagent/" target="_blank" rel="noopener">在完整页面打开 ↗</a></div>'
      ].join('');
      header.appendChild(panel);
      panel.addEventListener('click', function (ev) {
        var f = ev.target.closest ? ev.target.closest('[data-sa-f]') : null;
        if (f) {
          panel.querySelectorAll('[data-sa-f]').forEach(function (x) { x.classList.toggle('on', x === f); });
          state.filter = f.getAttribute('data-sa-f');
          renderBody();
          return;
        }
        if (ev.target.id === 'sa-back' || (ev.target.closest && ev.target.closest('#sa-back'))) { close(); return; }
        var row = ev.target.closest ? ev.target.closest('[data-sa-run]') : null;
        if (row) { openRun(row.getAttribute('data-sa-run')); return; }
        if (ev.target.id === 'sa-back-to-list') { state.runId = null; state.events = []; state.eventsKey = ''; stopEvPoll(); renderBody(); return; }
      });
    }
    return panel;
  }

  function renderBody() {
    var body = document.getElementById('sa-body');
    if (!body) return;
    if (state.runId) { renderRun(body); return; }
    var runs = state.runs || [];
    var f = state.filter || 'all';
    var list = runs;
    if (f === 'running') list = runs.filter(function (r) { return r.status === 'running' || r.status === 'queued'; });
    if (f === 'done') list = runs.filter(function (r) { return r.status === 'completed'; });
    if (f === 'failed') list = runs.filter(function (r) { return ['completed', 'running', 'queued'].indexOf(r.status) < 0; });
    if (!list.length) {
      body.innerHTML = '<div class="sa-empty">' + (state.lastError ? ('读不到状态：' + esc(state.lastError)) : '还没有子代理运行记录。让艾汐派一个：说「派个子代理去…」就行。') + '</div>';
      return;
    }
    body.innerHTML = list.slice(0, 30).map(function (r) {
      var t = r.label || String(r.task || '').slice(0, 40);
      var dur = r.durationMs != null ? fmtMs(r.durationMs) : (r.started ? fmtMs(Date.now() - r.started) : '—');
      var prog = r.status === 'running' ? ('第 ' + (r.steps || 0) + '/' + (r.maxSteps || 0) + ' 步') : ('步 ' + (r.steps || 0));
      var tok = r.usage ? (fmtK(r.usage.total || 0) + ' tok') : '';
      return '<div class="sa-row" data-sa-run="' + esc(r.id) + '">'
        + '<div class="t"><span class="sa-badge ' + esc(r.status) + '">' + esc(ST[r.status] || r.status) + '</span>' + esc(t) + '</div>'
        + '<div class="m">' + esc(r.model || '') + ' · ' + esc(prog) + ' · ' + esc(dur) + (tok ? ' · ' + esc(tok) : '') + (r.mode === 'workspace-write' ? ' · 可写' : ' · 只读') + '</div>'
        + '</div>';
    }).join('');
  }

  function renderRun(body) {
    var r = (state.runs || []).filter(function (x) { return x.id === state.runId; })[0] || { id: state.runId };
    var t = r.label || String(r.task || '').slice(0, 60);
    var evs = (state.events || []).map(function (ev) {
      var time = new Date(ev.at || Date.now()).toLocaleTimeString();
      if (ev.type === 'step') {
        var calls = (ev.calls || []).map(function (c) { return '<span class="sa-badge">' + esc(c.name) + '</span>'; }).join(' ');
        return '<div class="sa-ev"><div class="hd">[' + time + '] 第 ' + esc(ev.step) + ' 步 · ' + esc(ev.ms != null ? fmtMs(ev.ms) : '') + (ev.finish ? ' · ' + esc(ev.finish) : '') + '</div>'
          + (ev.text ? '<div>' + esc(ev.text) + '</div>' : '') + (calls ? '<div class="args">调用：' + calls + '</div>' : '') + '</div>';
      }
      if (ev.type === 'tool') {
        return '<div class="sa-ev' + (ev.ok ? '' : ' err') + '"><div class="hd">[' + time + '] 工具 ' + esc(ev.name) + ' · ' + (ev.ok ? 'ok' : '失败') + ' · ' + esc(fmtMs(ev.ms)) + '</div>'
          + '<div class="args">参数：' + esc(ev.args || '') + '</div>'
          + '<div class="args">结果：' + esc(ev.result || '') + (ev.truncated ? '（已截断）' : '') + '</div></div>';
      }
      if (ev.type === 'end') {
        return '<div class="sa-ev"><div class="hd">[' + time + '] 结束：' + esc(ST[ev.status] || ev.status) + (ev.ms != null ? ' · ' + esc(fmtMs(ev.ms)) : '') + (ev.steps != null ? ' · ' + esc(ev.steps) + ' 步' : '') + '</div></div>';
      }
      if (ev.type === 'error') return '<div class="sa-ev err"><div class="hd">[' + time + '] 错误：' + esc(ev.note || ev.error || '') + '</div></div>';
      return '<div class="sa-ev"><div class="hd">[' + time + '] ' + esc(EV_LABEL[ev.type] || ev.type) + (ev.note ? '：' + esc(ev.note) : '') + (ev.task ? '：' + esc(ev.task) : '') + (ev.model ? ' · ' + esc(ev.model) : '') + '</div></div>';
    }).join('');
    body.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">'
      + '<button type="button" class="sa-back" id="sa-back-to-list">← 返回列表</button>'
      + '<span class="sa-badge ' + esc(r.status || '') + '">' + esc(ST[r.status] || r.status || '') + '</span>'
      + '<strong style="font-size:12.5px">' + esc(t) + '</strong></div>'
      + (evs || '<div class="sa-empty">还没有事件</div>');
    var box = body;
    box.scrollTop = 0;
  }

  function updateEntryBadge() {
    var c = document.getElementById('sa-entry-count');
    var btn = document.getElementById('sa-entry');
    if (!c || !btn) return;
    var runs = state.runs || [];
    var busy = runs.filter(function (r) { return r.status === 'running' || r.status === 'queued'; }).length;
    c.textContent = String(runs.length);
    var dot = btn.querySelector('.sa-dot');
    if (dot) dot.classList.toggle('busy', busy > 0);
    btn.title = '子代理 ' + runs.length + ' 个' + (busy ? ('（' + busy + ' 个在跑）') : '') + ' · 点击在当前页展开';
  }

  async function refresh() {
    try {
      var j = await post('/state', {});
      if (j && j.ok) { state.runs = j.runs || []; state.lastError = ''; }
      else state.lastError = (j && j.error) || '状态接口失败';
    } catch (e) { state.lastError = String(e && e.message || e); }
    updateEntryBadge();
    if (state.open) renderBody();
  }

  function stopEvPoll() {
    if (state.evTimer) { clearInterval(state.evTimer); state.evTimer = null; }
  }
  async function pollEvents() {
    if (!state.runId) return;
    try {
      var r = await post('/events', { id: state.runId, offset: 0, limit: 300 });
      if (r && r.ok) {
        var evs = Array.isArray(r.events) ? r.events : [];
        var last = evs.length ? (evs[evs.length - 1].at || 0) : 0;
        var key = evs.length + ':' + last;
        if (key !== state.eventsKey) { state.eventsKey = key; state.events = evs; if (state.open) renderBody(); }
      }
    } catch (e) {}
  }
  function startEvPoll() {
    stopEvPoll();
    pollEvents();
    state.evTimer = setInterval(pollEvents, EV_POLL_MS);
  }

  function openRun(id) {
    state.runId = id;
    state.events = [];
    state.eventsKey = '';
    renderBody();
    startEvPoll();
  }
  function open() {
    ensureStyle();
    var panel = ensurePanel();
    if (!panel) return;
    state.open = true;
    panel.hidden = false;
    refresh();
    if (state.runId) startEvPoll();
  }
  function close() {
    state.open = false;
    stopEvPoll();
    var panel = document.getElementById('sa-panel');
    if (panel) panel.hidden = true;
  }
  function toggle() { if (state.open) close(); else open(); }

  /* ── 路由变化：进/出对话页 ── */
  function onHashChange() {
    var onChat = window.location.hash.replace(/^#/, '') === 'chat';
    if (!onChat) {
      // 离开对话页：把面板收起来（但记住状态，回来还能接着看）
      var panel = document.getElementById('sa-panel');
      if (panel) panel.hidden = true;
      state.open = false;
      stopEvPoll();
      var old = document.getElementById('sa-entry');
      if (old) old.remove();
      var p2 = document.getElementById('sa-panel');
      if (p2) p2.remove();
      return;
    }
    setTimeout(function () { ensureStyle(); if (ensureEntry()) { ensurePanel(); if (state.open) { var p = document.getElementById('sa-panel'); if (p) p.hidden = false; } } }, 60);
    refresh();
  }

  function startPoll() {
    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(function () {
      if (window.location.hash.replace(/^#/, '') === 'chat') { if (ensureEntry()) { ensurePanel(); refresh(); } }
    }, POLL_MS);
  }

  window.addEventListener('hashchange', onHashChange);
  // 首次进入（可能是 #chat）
  function boot() {
    ensureStyle();
    onHashChange();
    startPoll();
    // 页面里偶尔会整块重绘对话（切会话/刷新状态），补挂入口
    setInterval(function () {
      if (window.location.hash.replace(/^#/, '') === 'chat' && document.querySelector('.chat-header') && !document.getElementById('sa-entry')) { ensureEntry(); ensurePanel(); }
    }, 1200);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();