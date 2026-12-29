/*! WhaleLife「子代理」子插件 · 豆包桌面端 CDP 桥（对话 + 签到/额度）。
 * 只在本机通过 http://127.0.0.1:<port> 的 CDP 操作豆包自己的输入框和按钮，凭证不出本机。
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 查豆包桌面端在不在：调试端口通不通、有没有对话页。 */
export async function doubaoStatus(port = 9223, timeoutMs = 2500) {
  const base = `http://127.0.0.1:${port}`;
  let list;
  try {
    const r = await fetch(base + "/json/list", { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { ok: false, port, cdp: false, chatPage: false, error: `调试端口 ${port} 返回 HTTP ${r.status}` };
    list = await r.json();
  } catch (error) {
    const msg = String(error?.name === "TimeoutError" ? "超时" : (error?.cause?.code || error?.message || error));
    return { ok: false, port, cdp: false, chatPage: false, error: `调试端口 ${port} 连不上（${msg}）` };
  }
  const pages = Array.isArray(list) ? list : [];
  const chat = pages.find((x) => x.type === "page" && typeof x.url === "string" && x.url.includes("doubao-chat/chat"));
  const web = pages.find((x) => typeof x.url === "string" && /^https:\/\/www\.doubao\.com\//.test(x.url));
  if (!chat) {
    return { ok: false, port, cdp: true, chatPage: false, error: `调试端口 ${port} 通了，但没找到豆包对话页（豆包可能还在启动）` };
  }
  return { ok: true, port, cdp: true, chatPage: true, webPage: !!web, title: chat.title || "", url: String(chat.url).slice(0, 120) };
}

class Cdp {
  constructor(wsUrl, timeoutMs = 15000) {
    this.wsUrl = wsUrl;
    this.timeoutMs = timeoutMs;
    this.id = 0;
    this.pending = new Map();
  }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP 连接超时")), this.timeoutMs);
      this.ws.onopen = () => { clearTimeout(timer); resolve(); };
      this.ws.onerror = () => { clearTimeout(timer); reject(new Error("CDP 连接失败")); };
    });
    this.ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); }
    };
    this.ws.onclose = () => {
      for (const [, fn] of this.pending) fn({ error: "CDP 连接已断开" });
      this.pending.clear();
    };
  }
  /** timeoutMs 省略 = 用连接的超时；长任务（豆包出图/长回答）要显式传大一点。 */
  send(method, params = {}, timeoutMs) {
    const wait = Number(timeoutMs) > 0 ? Number(timeoutMs) : this.timeoutMs;
    return new Promise((resolve) => {
      const i = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(i); resolve({ error: "CDP 调用超时：" + method }); }, wait);
      this.pending.set(i, (m) => { clearTimeout(timer); resolve(m); });
      try { this.ws.send(JSON.stringify({ id: i, method, params })); }
      catch { clearTimeout(timer); this.pending.delete(i); resolve({ error: "CDP 发送失败" }); }
    });
  }
  async eval(expression, timeoutMs) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    if (r.error) throw new Error("CDP 出错：" + (typeof r.error === "string" ? r.error : JSON.stringify(r.error)));
    if (r.result?.exceptionDetails) {
      const d = r.result.exceptionDetails;
      throw new Error("页面脚本出错：" + String(d.exception?.description || d.text || JSON.stringify(d)).slice(0, 200));
    }
    return r.result?.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* 已关 */ } }
}

async function connectPage(port, predicate, timeoutMs) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) })).json();
  const target = (Array.isArray(list) ? list : []).find(predicate);
  if (!target) throw new Error("找不到豆包的页面：确认豆包已带 --remote-debugging-port 启动");
  const c = new Cdp(target.webSocketDebuggerUrl, timeoutMs);
  await c.open();
  return c;
}

/**
 * 让豆包桌面端回答一句话（一问一答，不带工具）。
 * 优化点：等待循环整段跑在页面里（Runtime.evaluate + awaitPromise），轮询 100ms，
 * 文本稳定 500ms 即返回；原版是外层每 1500ms 一轮、连续两轮稳定（约 4.5 秒）。
 */
export async function doubaoAsk({ port = 9223, prompt, timeoutMs = 120000, useNewChat = false }) {
  const text = String(prompt ?? "").trim();
  if (!text) throw new Error("任务文本是空的");
  const t0 = Date.now();
  const c = await connectPage(port, (p) => p.type === "page" && String(p.url || "").includes("doubao-chat/chat"), 8000);
  try {
    // 等输入框就绪（快轮询，100ms）
    let ready = false;
    for (let i = 0; i < 80; i++) {
      ready = await c.eval(`!!document.querySelector('[contenteditable=true]')`);
      if (ready) break;
      await sleep(100);
    }
    if (!ready) throw new Error("豆包输入框还没就绪（页面可能还在加载）");

    if (useNewChat) {
      try {
        await c.eval(`(()=>{const b=document.querySelector('[data-testid="create_conversation_button"]'); if(b) b.click(); return !!b;})()`);
        await sleep(600);
      } catch { /* 新对话点不动就接着在当前会话发 */ }
    }

    const reply = await c.eval(`(async () => {
      const getReply = () => {
        const rec = [...document.querySelectorAll('[data-testid="receive_message"]')];
        const last = rec[rec.length - 1];
        const node = last && (last.querySelector('[data-testid="message_text_content"]') || last);
        return node ? node.innerText.trim() : '';
      };
      const ce = document.querySelector('[contenteditable=true]');
      if (!ce) return JSON.stringify({ error: '没有输入框' });
      ce.focus();
      const range = document.createRange();
      range.selectNodeContents(ce);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('insertText', false, ${JSON.stringify(text)});
      const typed = (ce.innerText || '').trim();
      if (!typed) return JSON.stringify({ error: '没能往输入框写文字' });
      const before = getReply();
      // 记下发之前已有哪些 https 图（豆包生图给的是图床 URL，不是本地文件；不存下来主对话就发不出图）。
      // 注意不能只记「数量」：豆包发完消息会把列表重排/清空再重建，数量会变。
      const httpsImgs = () => [...document.querySelectorAll('[data-testid="receive_message"] img')]
        .map((i) => i.currentSrc || i.src || '').filter((u) => /^https?:/i.test(u));
      const seenBefore = new Set(httpsImgs());
      let clicked = false;
      for (let i = 0; i < 40; i++) {
        const b = document.querySelector('[data-testid="chat_input_send_button"]');
        if (b && b.getAttribute('aria-disabled') !== 'true') { b.click(); clicked = true; break; }
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!clicked) return JSON.stringify({ error: '没找到可用的发送按钮' });
      // 豆包还在生成时，发送按钮存在且 aria-disabled=true（空输入则按钮不渲染，即 null）。
      const generating = () => {
        const b = document.querySelector('[data-testid="chat_input_send_button"]');
        return !!b && b.getAttribute('aria-disabled') === 'true';
      };
      const start = Date.now();
      const limit = ${Math.max(5000, Math.trunc(timeoutMs))};
      let firstAt = 0, lastChange = 0, lastText = '', done = false, sawGen = false, stableSince = 0;
      while (Date.now() - start < limit) {
        const now = Date.now();
        const gen = generating();
        if (gen) sawGen = true;
        const cur = getReply();
        if (cur && cur !== before) {
          if (!firstAt) firstAt = now - start;
          if (cur !== lastText) { lastText = cur; lastChange = now; stableSince = 0; }
          else if (now - lastChange >= 500) {
            // 文本 500ms 没变还不够：豆包出图/长回答会先吐一句、停好几秒再续。
            // 必须同时确认「不在生成」才收工（0.1.24 之前只按文本稳定 => 早退 + 超时）。
            if (!gen) { stableSince = stableSince || now; if (now - stableSince >= 200) { done = true; break; } }
            else { stableSince = 0; }
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      // 这次新出现的图片：豆包是「先出文字、图后到」（实测文字完 t+14.4s，图 t+15.3s 才挂上），
      // 所以结束后再多等一会儿，直到有新 https 图出现或等满 6 秒。
      let imgUrls = [];
      const collectNew = () => httpsImgs().filter((u) => !seenBefore.has(u));
      for (let w = 0; w < 60; w++) {
        imgUrls = collectNew();
        if (imgUrls.length) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      return JSON.stringify({ done, reply: lastText, firstAt, waited: Date.now() - start, sawGen, imgUrls });
    })()`, timeoutMs + 20000);

    const out = JSON.parse(reply);
    if (out.error) throw new Error(out.error);
    if (!out.done || !out.reply) throw new Error(`等了 ${Math.round((Date.now() - t0) / 1000)} 秒没等到回复`);
    return { text: out.reply, ms: Date.now() - t0, firstTextMs: out.firstAt, waitedMs: out.waited, imgUrls: Array.isArray(out.imgUrls) ? out.imgUrls : [] };
  } finally {
    c.close();
  }
}

/** 豆包签到 + 额度记录 + 今日状态。返回 {ok, checked_in, continuous_days, reward, records, ...}。 */
export async function doubaoCheckin({ port = 9223, claim = true, timeoutMs = 15000 } = {}) {
  const base = `http://127.0.0.1:${port}`;
  let list;
  try {
    const r = await fetch(base + "/json/list", { signal: AbortSignal.timeout(3000) });
    list = await r.json();
  } catch (error) {
    return { ok: false, error: `豆包调试端口 ${port} 连不上：先带 --remote-debugging-port=${port} 启动豆包` };
  }
  const page = (Array.isArray(list) ? list : []).find((p) => typeof p.url === "string" && /^https:\/\/www\.doubao\.com\//.test(p.url));
  if (!page) return { ok: false, error: "没找到 doubao.com 的页面（豆包可能还没加载完）" };

  // 页面同源 fetch，cookie 由浏览器自己带，不经过插件进程。
  const script = `(async () => {
    const q = '?version_code=20800&language=zh&device_platform=web&aid=497858&pc_version=2.41.16&samantha_web=1&web_platform=desktop&use-olympus-account=1&runtime=web';
    const post = async (path, body) => {
      const r = await fetch(path + q, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body || {}) });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: r.status, json, text: text.slice(0, 300) };
    };
    const out = {};
    out.checkin = ${claim ? "await post('/alice/ug/campaign/landing/checkin', { scene: 'default' })" : "null"};
    out.records = await post('/alice/ug/campaign/quota/records/', {});
    return JSON.stringify(out);
  })()`;

  const c = await connectPage(port, (p) => typeof p.url === "string" && /^https:\/\/www\.doubao\.com\//.test(p.url), timeoutMs);
  try {
    const raw = await c.eval(script, timeoutMs);
    const out = JSON.parse(raw);

    const ci = out.checkin?.json;
    const recs = out.records?.json?.data?.records;
    const list = Array.isArray(recs) ? recs : [];
    const today = new Date().toLocaleDateString("sv-SE");
    const signRecords = list.filter((r) => r && r.task_code === "daily_signin");
    const lastSign = signRecords[0] || null;
    const lastSignDate = lastSign ? new Date(Number(lastSign.create_time_ms)).toLocaleDateString("sv-SE") : "";
    const total = list.reduce((s, r) => s + (Number(r.amount) || 0), 0);

    const code = ci?.code;
    const data = ci?.data || null;

    // 连续签到天数：从今天往前数连续的日期（records 里可能有缺天）
    const daySet = new Set();
    for (const r of signRecords) {
      const t = Number(r.create_time_ms);
      if (t > 0) daySet.add(new Date(t).toLocaleDateString("sv-SE"));
    }
    let streak = 0;
    for (let d = new Date(); ; d.setDate(d.getDate() - 1)) {
      const key = d.toLocaleDateString("sv-SE");
      if (!daySet.has(key)) break;
      streak += 1;
      if (streak > 400) break;
    }
    return {
      ok: code === 0 || code === undefined,
      source: "api",
      checked_in: data ? data.checked_in !== false : lastSignDate === today,
      checkin_date: data?.checkin_date || lastSignDate || "",
      continuous_days: typeof data?.continuous_days === "number" ? data.continuous_days : streak,
      signin_total: signRecords.length,
      reward_amount: data?.reward_amount ?? (lastSignDate === today ? Number(lastSign?.amount || 0) : 0),
      idempotent: data?.idempotent === true,
      last_sign: lastSign ? { amount: Number(lastSign.amount) || 0, at: Number(lastSign.create_time_ms) || 0 } : null,
      total_points: total,
      records: list.slice(0, 20).map((r) => ({ task: r.task_code, name: r.task_name, amount: Number(r.amount) || 0, at: Number(r.create_time_ms) || 0 })),
      error: code === 0 || code === undefined ? "" : (ci?.message || ci?.msg || `签到接口返回 code=${code}`),
    };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  } finally {
    c.close();
  }
}

/** 只看签到状态（不签到）：读一次额度记录，看今天有没有 daily_signin。 */
export async function doubaoCheckinStatus({ port = 9223 } = {}) {
  return doubaoCheckin({ port, claim: false });
}

/** 用带调试端口的参数后台拉起豆包（最小化窗口，不抢焦点）。 */
export async function launchDoubao({ exePath, port = 9223, timeoutMs = 45000 } = {}) {
  if (!exePath || !existsSync(exePath)) {
    return { ok: false, error: `找不到豆包程序：${exePath || "（未填）"}；请在设置里改成实际路径` };
  }
  const args = [`--remote-debugging-port=${port}`];
  await new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
      `Start-Process -FilePath '${String(exePath).replace(/'/g, "''")}' -ArgumentList '${args.join(" ")}' -WindowStyle Minimized | Out-Null; 'ok'`,
    ], { windowsHide: true, timeout: 15000 }, () => resolve());
  });
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(700);
    const st = await doubaoStatus(port, 1200);
    if (st.ok) return { ok: true, port, ms: Date.now() - started, status: st };
  }
  return { ok: false, port, error: `等了 ${Math.round(timeoutMs / 1000)} 秒，调试端口 ${port} 还没就绪（豆包可能一直在弹登录或不支持该参数）` };
}