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
      '.sa-panel{margin:6px 0 10px;background:var(--panel,#fff);border:1px solid var(--line,#e4e4ee);border-radius:12px;box-shadow:inset 0 0 0 1px rgba(97,88,217,.06);padding:10px 14px;max-height:min(32vh,320px);overflow:hidden;display:flex;flex-direction:column;flex:0 0 auto}',
      // 面板展开时把整个对话面板拉高，别让消息区被压没
      '.chat-panel.sa-open{height:calc(100vh - 130px)}',
      '@media (max-width:900px){.chat-panel.sa-open{height:calc(100dvh - 120px)}}',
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
    if (!header || !header.parentNode) return null;
    var panel = document.getElementById('sa-panel');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'sa-panel';
      panel.className = 'sa-panel';
      panel.hidden = true;
      panel.innerHTML = [
        '<div class="sa-panel-head">',
        '  <strong>子代理</strong>',
        '  <button type="button" class="sa-tab" data-sa-f="all">全部</button>',
        '  <button type="button" class="sa-tab" data-sa-f="running">运行中</button>',
        '  <button type="button" class="sa-tab" data-sa-f="done">已完成</button>',
        '  <button type="button" class="sa-tab" data-sa-f="failed">失败</button>',
        '  <span class="sp"></span>',
        '  <button type="button" class="sa-back" id="sa-back">← 返回对话</button>',
        '</div>',
        '<div class="sa-body" id="sa-body"></div>',
        '<div class="sa-panel-foot"><span id="sa-foot-tip"></span><span class="sp" style="flex:1 1 auto"></span><a href="/plugins/buddy-credits/subagent/" target="_blank" rel="noopener">在完整页面打开 ↗</a></div>'
      ].join('');
      // 插到 chat-header 后面：.chat-panel 是 flex column，面板展开时消息区自动被挤下去，不遮挡对话
      header.parentNode.insertBefore(panel, header.nextSibling);
      syncTabUI(panel);
      // 记录用户是否停在底部（只有停在底部，新事件来了才自动跟随；否则保持用户的位置）
      panel.addEventListener('scroll', function (ev) {
        var t = ev.target;
        if (!t || t.id !== 'sa-body') return;
        state.autoStick = t.scrollHeight - t.scrollTop - t.clientHeight < 24;
        if (!state.autoStick) UI.scrollTop = t.scrollTop;   // 记住用户看到哪了（贴底时不记，交给自动跟随）
      }, true);
      panel.addEventListener('click', function (ev) {
        var f = ev.target.closest ? ev.target.closest('[data-sa-f]') : null;
        if (f) {
          state.filter = f.getAttribute('data-sa-f');
          UI.filter = state.filter;
          syncTabUI(panel);
          renderBody();
          return;
        }
        if (ev.target.id === 'sa-back' || (ev.target.closest && ev.target.closest('#sa-back'))) { close(); return; }
        var row = ev.target.closest ? ev.target.closest('[data-sa-run]') : null;
        if (row) { openRun(row.getAttribute('data-sa-run')); return; }
        if (ev.target.id === 'sa-back-to-list') { state.runId = null; UI.runId = null; UI.scrollTop = 0; state.events = []; state.eventsKey = ''; stopEvPoll(); lastRunId = ''; renderBody(); return; }
      });
    }
    return panel;
  }

  // 每 1.8s 刷新会重绘 #sa-body（它自己就是滚动容器），直接 innerHTML 会把 scrollTop 清零
  // = 用户滑下去看过程会被弹回最顶。这里统一走 paintHtml：html 没变不重写，变了先记住
  // 原来的 scrollTop 和「是否贴底」，重写完再还原（贴底就继续跟随新事件）。
  var lastHtml = '';
  var lastRunId = '';
  // 宿主控制台在对话进行中会 this.content.innerHTML = markup 整块重绘对话页（收到 context 事件时），
  // 我们注入的入口和面板会被一起销毁重建 —— 表现为「滚轮被拉回原位 / 面板自己收回去」。
  // 这里记住现场（开着没、看着哪条、筛选、滚动位置），重绘后立刻照原样恢复。
  var UI = { open: false, runId: null, filter: 'all', scrollTop: 0 };
  function paintHtml(body, html, resetTop, restoreTop) {
    if (html === lastHtml && !resetTop && restoreTop == null) return;
    lastHtml = html;
    var keep = restoreTop != null ? restoreTop : body.scrollTop;
    body.innerHTML = html;
    if (resetTop) { body.scrollTop = 0; state.autoStick = false; }
    else if (state.autoStick) body.scrollTop = body.scrollHeight;   // 用户本来就在底部才跟随新事件
    else body.scrollTop = keep;
  }

  function syncTabUI(panel) {
    if (!panel) return;
    var f = state.filter || 'all';
    panel.querySelectorAll('[data-sa-f]').forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-sa-f') === f); });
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
    var listReset = lastRunId !== '';
    lastRunId = '';
    if (!list.length) {
      paintHtml(body, '<div class="sa-empty">' + (state.lastError ? ('读不到状态：' + esc(state.lastError)) : '还没有子代理运行记录。让艾汐派一个：说「派个子代理去…」就行。') + '</div>', listReset);
      return;
    }
    var listHtml = list.slice(0, 30).map(function (r) {
      var t = r.label || String(r.task || '').slice(0, 40);
      var dur = r.durationMs != null ? fmtMs(r.durationMs) : (r.started ? fmtMs(Date.now() - r.started) : '—');
      var prog = r.status === 'running' ? ('第 ' + (r.steps || 0) + '/' + (r.maxSteps || 0) + ' 步') : ('步 ' + (r.steps || 0));
      var tok = r.usage ? (fmtK(r.usage.total || 0) + ' tok') : '';
      return '<div class="sa-row" data-sa-run="' + esc(r.id) + '">'
        + '<div class="t"><span class="sa-badge ' + esc(r.status) + '">' + esc(ST[r.status] || r.status) + '</span>' + esc(t) + '</div>'
        + '<div class="m">' + esc(r.model || '') + ' · ' + esc(prog) + ' · ' + esc(dur) + (tok ? ' · ' + esc(tok) : '') + (r.mode === 'workspace-write' ? ' · 可写' : ' · 只读') + '</div>'
        + '</div>';
    }).join('');
    paintHtml(body, listHtml, listReset);
  }

  var restoring = false;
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
    var html = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">'
      + '<button type="button" class="sa-back" id="sa-back-to-list">← 返回列表</button>'
      + '<span class="sa-badge ' + esc(r.status || '') + '">' + esc(ST[r.status] || r.status || '') + '</span>'
      + '<strong style="font-size:12.5px">' + esc(t) + '</strong></div>'
      + (evs || '<div class="sa-empty">还没有事件</div>');
    // 只有「刚点进这一次运行」才回到顶部；之后每 1.8s 的刷新保留用户的滚动位置。
    // restoring=true（宿主整块重绘后恢复现场）时连「切换」也不算，直接回原位置。
    var switched = lastRunId !== state.runId && !restoring;
    lastRunId = state.runId;
    paintHtml(body, html, switched, restoring ? UI.scrollTop : null);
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
    UI.runId = id;
    UI.scrollTop = 0;
    state.events = [];
    state.eventsKey = '';
    state.autoStick = false;
    renderBody();
    startEvPoll();
  }
  function markChat(open) {
    var cp = document.querySelector('.chat-panel');
    if (cp) cp.classList.toggle('sa-open', !!open);
  }
  function open(restoring) {
    ensureStyle();
    var panel = ensurePanel();
    if (!panel) return;
    state.open = true;
    UI.open = true;
    panel.hidden = false;
    markChat(true);
    if (restoring) { renderBody(); }
    refresh();
    if (state.runId) startEvPoll();
  }
  function close() {
    state.open = false;
    UI.open = false;
    stopEvPoll();
    var panel = document.getElementById('sa-panel');
    if (panel) panel.hidden = true;
    markChat(false);
  }
  function toggle() { if (state.open) close(); else open(); }

  /** 宿主整块重绘后：把入口 + 面板按原样补回来（展开状态/选中的 run/筛选/滚动位置）。 */
  function restoreUI() {
    if (window.location.hash.replace(/^#/, '') !== 'chat') return;
    if (!document.querySelector('.chat-header')) return;
    ensureStyle();
    if (!ensureEntry()) return;
    var panel = ensurePanel();
    if (!panel) return;
    syncTabUI(panel);
    if (UI.open) {
      state.open = true;
      state.runId = UI.runId;
      state.filter = UI.filter || 'all';
      restoring = true;
      try {
        panel.hidden = false;
        markChat(true);
        renderBody();
        var b = document.getElementById('sa-body');
        if (b) b.scrollTop = UI.scrollTop || 0;
      } finally { restoring = false; }
      if (state.runId) startEvPoll();
    } else {
      panel.hidden = true;
      markChat(false);
    }
  }

  /* ── 路由变化：进/出对话页 ── */
  function onHashChange() {
    var onChat = window.location.hash.replace(/^#/, '') === 'chat';
    if (!onChat) {
      // 离开对话页：把面板收起来（但记住状态，回来还能接着看）
      var panel = document.getElementById('sa-panel');
      if (panel) panel.hidden = true;
      state.open = false;
      stopEvPoll();
      markChat(false);
      var old = document.getElementById('sa-entry');
      if (old) old.remove();
      var p2 = document.getElementById('sa-panel');
      if (p2) p2.remove();
      UI.open = false; UI.runId = null; UI.scrollTop = 0;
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
    // 宿主在对话中收到 context 事件会 content.innerHTML = markup 整块重绘对话页，
    // 我们注入的东西会被销毁 → 用 MutationObserver 立刻按现场恢复（不等轮询）。
    var pending = 0;
    try {
      var mo = new MutationObserver(function () {
        if (pending) return;
        pending = setTimeout(function () {
          pending = 0;
          if (window.location.hash.replace(/^#/, '') !== 'chat') return;
          if (!document.getElementById('sa-entry') || (UI.open && !document.getElementById('sa-panel'))) restoreUI();
          else if (UI.open) {
            var p = document.getElementById('sa-panel');
            if (p && p.hidden) { p.hidden = false; markChat(true); }
          }
        }, 30);
      });
      var content = document.getElementById('content') || document.body;
      mo.observe(content, { childList: true, subtree: true });
    } catch (e) {
      // 老浏览器没有 MutationObserver：退回定时检查
      setInterval(function () {
        if (window.location.hash.replace(/^#/, '') === 'chat' && !document.getElementById('sa-entry')) restoreUI();
      }, 800);
    }
    // 兜底：万一 observer 没触发（例如 content 节点本身被换掉）
    setInterval(function () {
      if (window.location.hash.replace(/^#/, '') !== 'chat') return;
      var e = document.getElementById('sa-entry'), p = document.getElementById('sa-panel');
      if (!e || (UI.open && (!p || p.hidden))) restoreUI();
    }, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();