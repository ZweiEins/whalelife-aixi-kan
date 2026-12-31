/*! WhaleLife「WorkBuddy」插件：查看 WorkBuddy 账号的积分余额、消耗走势与每日签到状态。 */
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "data");
const CONFIG_FILE = join(DATA, "config.json");
const HISTORY_FILE = join(DATA, "history.json");
const CHECKIN_FILE = join(DATA, "checkin.json");
const API = "https://copilot.tencent.com/v2/billing/meter/get-user-resource";
const DEFAULT_THRESHOLD = 300;
const DAY = 86400000;
const BASE_PORT = 8786;
const INTL_PORT = 8377;
const INTL_DIR = join(homedir(), ".wb-proxy");
const INTL_AUTH = join(INTL_DIR, "auth.json");
/** 国际版号目录：.wb-proxy → 号 1（8377），.wb-proxy2 → 号 2（8378）…；.wb-proxy.bak 这类不算 */
const INTL_ACCOUNT_DIR = /^\.wb-proxy(\d+)?$/;
const API_INTL = "https://www.workbuddy.ai/v2/billing/meter/get-user-resource";
const API_INTL_CHECKIN = "https://www.workbuddy.ai/v2/billing/meter/checkin-activity-status";
const LOG_DIR = join(DATA, "logs");
const LOGIN_FILE = join(DATA, "login.json");
const RELAY_FILE = join(DATA, "relay.json");
const LOG_MAX = 256 * 1024;
const MODELS_FILE = join(DATA, "models.json");
const QWENWORK_AUTH_FILE = join(homedir(), ".config", "magpie", "plugin-auth.json");
const QWENWORK_GATEWAY = "https://gateway.qwenwork.cn";
const QWENWORK_CONTEXT_PATH = "/api/v1/adapter/user/account-context?include=user,plan,quota";
const QWENWORK_CHECKIN_STATUS = "/sash/api/v1/me/daily-check-in/status";
const QWENWORK_CHECKIN_CLAIM = "/sash/api/v1/me/daily-check-in/claim";
function qwenworkAuth() {
  try {
    const all = readJson(QWENWORK_AUTH_FILE, {}) || {};
    const a = all.qwenwork;
    if (!a || a.type !== "oauth" || !a.access) return null;
    return a;
  } catch { return null; }
}
function qwenworkHeaders(a: any, post = false) {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "QoderWork",
    Authorization: "Bearer " + a.access,
    ...(post ? { "X-QwenWork-Version": "2.9.3", "X-QwenWork-Platform": "win32", "X-QwenWork-Arch": "x64", "X-QwenWork-Channel": "stable" } : {})
  };
}
async function fetchQwenworkCredits() {
  const a = qwenworkAuth();
  if (!a) return { ok: false, error: "没在 magpie 里找到千问办公登录态", at: Date.now() };
  try {
    const res = await fetch(QWENWORK_GATEWAY + QWENWORK_CONTEXT_PATH, { headers: qwenworkHeaders(a), signal: AbortSignal.timeout(15000) });
    if (res.status === 401 || res.status === 403) return { ok: false, error: "千问登录态过期，去 magpie 重登", at: Date.now() };
    if (!res.ok) return { ok: false, error: "额度接口 HTTP " + res.status, at: Date.now() };
    const body: any = await res.json();
    const d = body?.data ?? body ?? {};
    const q = d.quota || {};
    return {
      ok: true, at: Date.now(),
      user: d.user?.name || d.user?.username || "",
      plan: d.plan?.name || "",
      remaining: Number(q.remaining ?? 0),
      total: Number.isFinite(Number(q.total)) ? Number(q.total) : null,
      used: Number.isFinite(Number(q.used)) ? Number(q.used) : null,
      refreshAt: d.plan?.next_refresh_date || "",
      tokenExpiresAt: a.expires ? Number(a.expires) : null,
      canRefresh: !!(a.refresh || a.deviceRefresh)
    };
  } catch (e: any) {
    return { ok: false, error: "额度查询失败：" + String(e?.message || e), at: Date.now() };
  }
}
async function qwenworkCheckinStatus() {
  const a = qwenworkAuth();
  if (!a) return { ok: false, error: "没有千问登录态" };
  try {
    const res = await fetch(QWENWORK_GATEWAY + QWENWORK_CHECKIN_STATUS, { headers: qwenworkHeaders(a), signal: AbortSignal.timeout(15000) });
    if (res.status === 404) return { ok: false, status: "unavailable", error: "签到接口未开放（HTTP 404）" };
    if (!res.ok) return { ok: false, error: "签到状态 HTTP " + res.status };
    const body: any = await res.json();
    const d = body?.data ?? body ?? {};
    const s = d.dailyCheckIn ?? d;
    return { ok: true, status: s.status || "UNKNOWN", rewardCredits: s.rewardCredits ?? null, streak: s.currentStreakDays ?? null, todayChecked: s.status === "CLAIMED_TODAY" || s.status === "CLAIMED" };
  } catch (e: any) { return { ok: false, error: "签到状态查询失败：" + String(e?.message || e) }; }
}
async function qwenworkClaim() {
  const a = qwenworkAuth();
  if (!a) return { ok: false, error: "没有千问登录态" };
  try {
    const res = await fetch(QWENWORK_GATEWAY + QWENWORK_CHECKIN_CLAIM, { method: "POST", headers: qwenworkHeaders(a, true), body: "{}", signal: AbortSignal.timeout(15000) });
    if (res.status === 404) return { ok: false, status: "unavailable", error: "签到接口未开放（HTTP 404）" };
    if (!res.ok) return { ok: false, error: "签到 HTTP " + res.status };
    const body: any = await res.json();
    const d = body?.data ?? body ?? {};
    return { ok: true, result: d.result || "UNKNOWN", rewardCredits: d.rewardCredits ?? null };
  } catch (e: any) { return { ok: false, error: "签到失败：" + String(e?.message || e) }; }
}
// ── 千问办公 每日任务（任务中心）─────────────────────────
const QWENWORK_ORIGIN = "https://qwenwork.cn";
const QWENWORK_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36";
let qwenTaskRunning = false;
let qwenTaskRun: any = null;
let qwenTaskInvalidate: (() => void) | null = null;
const qwenTaskSkip = new Set<string>();
function qwenTaskHeaders(a: any, extra: any = {}) {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": QWENWORK_WEB_UA,
    Authorization: "Bearer " + a.access,
    ...extra
  };
}
async function qwenTaskFetch(path: string, opts: any = {}) {
  const a = qwenworkAuth();
  if (!a) throw new Error("没有千问登录态");
  const res = await fetch(QWENWORK_ORIGIN + path, {
    method: opts.method || "GET",
    headers: qwenTaskHeaders(a, opts.headers || {}),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts.timeout || 15000)
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const detail = body?.message || body?.code || text || "";
    throw new Error("HTTP " + res.status + (detail ? " " + String(detail).slice(0, 120) : ""));
  }
  return body;
}
async function fetchQwenworkTaskCenter() {
  if (!qwenworkAuth()) return { ok: false, error: "没有千问登录态" };
  try {
    const list = await qwenTaskFetch("/api/marketing/v1/campaigns/task-center/tasks?include=task-center-presentation&defer_repeat_rewards=true&include_reward_claims=true");
    const tasks = Array.isArray(list?.tasks) ? list.tasks : [];
    let limit: number | null = null;
    let used: number | null = null;
    try {
      const rules = await qwenTaskFetch("/api/marketing/v1/campaigns/task-center/task-rules");
      const rule = (Array.isArray(rules?.items) ? rules.items : []).find((r: any) => r && r.rule_type === "OFFICE_DAILY_PER_USER");
      if (rule && rule.rule_id) {
        const detail = await qwenTaskFetch("/api/marketing/v1/campaigns/task-center/task-rules/" + encodeURIComponent(rule.rule_id));
        limit = Number.isFinite(Number(detail?.params?.limit)) ? Number(detail.params.limit) : null;
        used = Number.isFinite(Number(detail?.progress?.used)) ? Number(detail.progress.used) : null;
      }
    } catch {}
    const out = tasks.map((t: any) => ({
      task_id: String(t.task_id || ""),
      name: String(t.name || ""),
      description: String(t.description || ""),
      prompt: String(t.prompt || ""),
      status: String(t.status || ""),
      task_status: String(t.task_status || ""),
      can_execute: !!t.can_execute,
      sold_out: !!t.sold_out,
      latest: String(t.latest_execution_status || ""),
      points: (Array.isArray(t.benefits) ? t.benefits : []).filter((b: any) => b && b.benefit_type === "POINTS").reduce((s: number, b: any) => s + Number(b.quantity || 0), 0),
      session_id: t.session_id || null,
      allow_repeat: !!t.allow_repeat_execution
    }));
    const ready = out.filter((t: any) => t.can_execute && t.status !== "COMPLETED" && t.task_status === "ENABLED" && !t.sold_out).length;
    return {
      ok: true, at: Date.now(), limit, used,
      remaining: limit != null && used != null ? Math.max(0, limit - used) : null,
      ready, tasks: out
    };
  } catch (e: any) {
    return { ok: false, error: "任务中心读取失败：" + String(e?.message || e), at: Date.now() };
  }
}
async function qwenTaskPickModel() {
  try {
    const res = await fetch("http://127.0.0.1:3425/v1/models", { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const body: any = await res.json();
      const rows = (Array.isArray(body?.data) ? body.data : [])
        .filter((m: any) => m && String(m.id || "").startsWith("qwenwork/"))
        .map((m: any) => ({
          mode: String(m.id).slice("qwenwork/".length),
          free: m.free === true || Number(m.rate) === 0,
          rate: Number.isFinite(Number(m.rate)) ? Number(m.rate) : null
        }));
      const freeOnes = rows.filter((r: any) => r.free).sort((a: any, b: any) => (a.rate ?? 0) - (b.rate ?? 0));
      if (freeOnes.length) return { mode: freeOnes[0].mode, free: true, rate: freeOnes[0].rate ?? 0, note: "免费模型 " + freeOnes[0].mode };
      const paid = rows.filter((r: any) => r.rate != null && r.rate > 0).sort((a: any, b: any) => a.rate - b.rate);
      if (paid.length) return { mode: paid[0].mode, free: false, rate: paid[0].rate, note: "最便宜模型 " + paid[0].mode + "（倍率 " + paid[0].rate + "）" };
    }
  } catch {}
  return { mode: "flash", free: true, rate: 0, note: "没读到模型清单，先用 flash" };
}
function qwenTaskPrompt(raw: string) {
  let text = String(raw || "").trim();
  const cut = text.indexOf("信息不足时");
  if (cut >= 0) {
    const end = text.indexOf("调整。", cut);
    if (end > 0) text = (text.slice(0, cut) + text.slice(end + 3)).trim();
  }
  if (text.endsWith("：") || text.endsWith(":")) text = text.slice(0, -1);
  text += "\n\n补充：文中【…】里的占位内容，请直接按合理常识补全成具体内容。只用文字在这次回复里直接把成品给出来，不要调用任何工具或技能、不要创建或生成文件、不要设待办或定时任务，也不要向我提问或等我补充。";
  return text;
}
async function qwenTaskCreateSession(task: any, mode: string) {
  const body = {
    marketing_task_id: task.task_id,
    marketing_prompt_source: "task",
    marketing_task_name: task.name,
    marketing_reward_points: String(task.points || 30),
    initial_prompt: { text: qwenTaskPrompt(task.prompt || "") },
    mode
  };
  return await qwenTaskFetch("/api/chat-sessions", { method: "POST", body, timeout: 30000 });
}
async function qwenTaskEventHint(sessionId: string) {
  try {
    const a = qwenworkAuth();
    if (!a) return "";
    const r = await fetch(QWENWORK_ORIGIN + "/api/chat-sessions/" + encodeURIComponent(sessionId) + "/events?limit=80", { headers: qwenTaskHeaders(a), signal: AbortSignal.timeout(10000) });
    const text = await r.text();
    const kinds = [...text.matchAll(/"sessionUpdate":"([a-z_]+)"/g)].map((m: any) => m[1]);
    const titles = [...text.matchAll(/"title":"([^"]{1,40})"/g)].map((m: any) => m[1]);
    return (kinds.slice(-6).join(",") + (titles.length ? " | " + titles.slice(-4).join(" / ") : "")).slice(0, 200);
  } catch { return ""; }
}
async function qwenTaskWait(sessionId: string, taskId: string) {
  const started = Date.now();
  const maxMs = 15 * 60 * 1000;
  while (Date.now() - started < maxMs) {
    await sleep(4000);
    let sess: any = null;
    try { sess = await qwenTaskFetch("/api/chat-sessions/" + encodeURIComponent(sessionId), { timeout: 10000 }); }
    catch (e: any) { return { ok: false, error: "会话读不到：" + String(e?.message || e) }; }
    const st = String(sess?.session_status || "");
    let task: any = null;
    try { task = await qwenTaskFetch("/api/marketing/tasks/" + encodeURIComponent(taskId), { timeout: 10000 }); } catch {}
    if (task && task.latest_execution_status === "COMPLETED" && task.status === "COMPLETED") return { ok: true };
    if (st === "action_required") {
      const hint = await qwenTaskEventHint(sessionId);
      return { ok: false, needQuestion: true, error: "会话停下来问问题了" + (hint ? "（" + hint + "）" : "") };
    }
    if (st === "failed" || st === "error" || st === "terminated") return { ok: false, error: "会话失败：" + st };
    if (st === "idle") {
      // idle 只是这一轮回了话，等一会儿它可能又接着跑（比如写完文件还要收个尾）。
      // 一直保持 idle 且任务 5 分钟不变完成，才算失败。
      let resumed = false;
      for (let i = 0; i < 100; i++) {
        await sleep(3000);
        try { task = await qwenTaskFetch("/api/marketing/tasks/" + encodeURIComponent(taskId), { timeout: 10000 }); } catch {}
        if (task && task.latest_execution_status === "COMPLETED") return { ok: true };
        let s2: any = null;
        try { s2 = await qwenTaskFetch("/api/chat-sessions/" + encodeURIComponent(sessionId), { timeout: 10000 }); } catch {}
        if (s2 && s2.session_status && s2.session_status !== "idle") { resumed = true; break; }
      }
      if (resumed) continue;
      const hint = await qwenTaskEventHint(sessionId);
      return { ok: false, error: "会话结束了但任务没完成（" + (task?.latest_execution_status || task?.status || "?") + "）" + (hint ? "（" + hint + "）" : "") };
    }
  }
  return { ok: false, error: "超时（15 分钟）" };
}
async function qwenTaskDeleteSession(sessionId: string) {
  try { await qwenTaskFetch("/api/chat-sessions/" + encodeURIComponent(sessionId), { method: "DELETE", timeout: 10000 }); return true; } catch { return false; }
}
async function runQwenTasks() {
  if (qwenTaskRunning) return;
  qwenTaskRunning = true;
  const run: any = { running: true, startedAt: Date.now(), phase: "读取任务中心", results: [], done: 0, total: 0 };
  qwenTaskRun = run;
  try {
    const center = await fetchQwenworkTaskCenter();
    if (!center.ok) { run.phase = ""; run.error = center.error || "任务中心读不到"; return; }
    run.limit = center.limit; run.used = center.used; run.remaining = center.remaining;
    if (center.limit == null) { run.phase = ""; run.error = "没读到每日任务规则"; return; }
    if (!center.remaining) { run.phase = ""; run.message = "今日任务已做完（" + center.used + "/" + center.limit + "）"; return; }
    const pool = (center.tasks || []).filter((t: any) => t.can_execute && t.status !== "COMPLETED" && t.task_status === "ENABLED" && !t.sold_out && !qwenTaskSkip.has(t.task_id));
    // 优先挑纯文本产出的任务（文档、表格、步骤、文案、手册、复盘、翻译、思维导图），
    // 网页/音乐/定时/提醒/群聊这类要额外工具或后续确认的不先碰，跑稳了再说。
    // 先挑纯文字、一句话就能交差的任务（快），要生成文件/用工具的排后面。
    const fast = /话写得|步骤|复盘|翻译|学明白|会议|避坑手册|查清楚/;
    const slow = /网页|音乐|资讯|提醒|定时|群|自动|看板|图片|对话|电话|文档|表格|PDF|文件|数据|思维导图|提示|清单/;
    const rank = (t: any) => (fast.test(t.name) && !slow.test(t.name) ? 0 : 1);
    pool.sort((a: any, b: any) => rank(a) - rank(b));
    run.total = Math.min(pool.length, center.remaining);
    if (!run.total) { run.phase = ""; run.error = "没有可执行的任务"; return; }
    run.phase = "准备跑 " + run.total + " 个任务";
    for (let i = 0; i < run.total; i++) {
      const t = pool[i];
      run.current = t.name;
      run.taskId = t.task_id;
      run.phase = "做「" + t.name + "」";
      const pick = await qwenTaskPickModel();
      run.model = pick.mode;
      run.modelNote = pick.note;
      let sess: any = null;
      try { sess = await qwenTaskCreateSession(t, pick.mode); }
      catch (e: any) {
        if (pick.mode !== "flash") {
          try { sess = await qwenTaskCreateSession(t, "flash"); run.model = "flash"; run.modelNote = "换回 flash 重试"; }
          catch (e2: any) { run.error = "建会话失败：" + String(e2?.message || e2); }
        } else run.error = "建会话失败：" + String(e?.message || e);
      }
      if (!sess || !sess.id) { run.results.push({ ok: false, name: t.name, error: run.error || "建会话失败" }); break; }
      run.sessionId = sess.id;
      run.phase = "「" + t.name + "」跑着（" + run.model + "）";
      const w = await qwenTaskWait(sess.id, t.task_id);
      await qwenTaskDeleteSession(sess.id);
      run.sessionId = "";
      if (w.ok) {
        run.done += 1;
        run.results.push({ ok: true, name: t.name, points: t.points, model: run.model });
        run.message = "「" + t.name + "」完成，+" + (t.points || 0) + " 分";
      } else {
        run.results.push({ ok: false, name: t.name, error: w.error });
        run.error = "「" + t.name + "」" + w.error;
        run.phase = "";
        qwenTaskSkip.add(t.task_id);
        break;
      }
    }
  } catch (e: any) {
    run.error = "任务出了点问题：" + String(e?.message || e);
  } finally {
    run.running = false;
    run.finishedAt = Date.now();
    run.phase = "";
    qwenTaskRunning = false;
    qwenTaskRun = run;
    if (qwenTaskInvalidate) qwenTaskInvalidate();
  }
}
const QODER_AUTH_FILE = join(homedir(), ".waygate", "qoc", "credential.json");
const QODER_OPENAPI = "https://openapi.qoder.com.cn";
const MMCODE_AUTH_FILE = join(homedir(), ".waygate", "mmcode", "credential.json");
/** MiniMax Code 本地反代端口（waygate-mmcode 默认 8788） */
const MMCODE_PORT = 8788;
const MMCODE_API = "https://agent.minimax.cn";
// 关键：上游用 User-Agent 判定「是不是浏览器」。Node fetch 默认 UA 会被当成非浏览器 → claim 只回假回执
// （claim_result=1、有 claim_id，但 status 仍可领、credit/details 没有新发放）。带 Chrome UA 才真入账。
const MM_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36";
function qoderAuth() {
  try {
    const c = readJson(QODER_AUTH_FILE, null);
    if (!c || !c.token) return null;
    return c;
  } catch { return null; }
}
function qoderHeaders(a: any, post = false) {
  return {
    Accept: "application/json",
    Authorization: "Bearer " + a.token,
    "User-Agent": "Qoder",
    "Cosy-ClientType": "10",
    ...(post ? { "Content-Type": "application/json" } : {})
  };
}
async function qoderFetch(path: string, init: any = {}) {
  let lastErr: any = null;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(QODER_OPENAPI + path, { ...init, signal: AbortSignal.timeout(15000) });
      const text = await res.text();
      let body: any = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }
      if (res.status === 401 || res.status === 403) return { ok: false, auth: true, error: "Qoder 登录态过期，重新跑一次 qoc login" };
      if (!res.ok) {
        const detail = body?.errorMessage || body?.error || "";
        return { ok: false, error: "Qoder 接口 HTTP " + res.status + (detail ? "：" + detail : "") };
      }
      return { ok: true, body };
    } catch (e: any) {
      lastErr = e;
      if (i < 2) await new Promise((r) => setTimeout(r, 800));
    }
  }
  return { ok: false, error: "Qoder 接口连不上：" + String(lastErr?.message || lastErr) };
}
async function fetchQoderCredits() {
  const a = qoderAuth();
  if (!a) return { ok: false, error: "没找到 Qoder 登录态（~/.waygate/qoc）", at: Date.now() };
  const r: any = await qoderFetch("/sash/api/v2/me/usage", { headers: qoderHeaders(a) });
  if (!r.ok) return { ok: false, error: r.error, at: Date.now() };
  const u = r.body?.qoderUsage && typeof r.body.qoderUsage === "object" ? r.body.qoderUsage : {};
  const plan = u.userQuota || {};
  const addOn = u.addOnQuota || null;
  const planRemaining = Number(plan.remaining || 0);
  const addOnRemaining = addOn ? Number(addOn.remaining || 0) : 0;
  const typeName: Record<string, string> = { personal_standard: "免费", personal_pro: "Pro", personal_pro_trial: "Pro 试用" };
  return {
    ok: true, at: Date.now(),
    user: a.name || "",
    plan: typeName[String(u.userType || "")] || String(u.userType || "Qoder CN"),
    remaining: planRemaining + addOnRemaining,
    total: plan.total ?? null,
    used: plan.used ?? null,
    unit: plan.unit || "credits",
    addOnRemaining: addOn ? addOnRemaining : null,
    addOnTotal: addOn ? (addOn.total ?? null) : null,
    quotaExceeded: u.isQuotaExceeded === true,
    expiresAt: Number(u.expiresAt || 0) > 0 ? Number(u.expiresAt) : null,
    refreshAt: Number(u.refreshAt || 0) > 0 ? Number(u.refreshAt) : null,
    tokenExpiresAt: a.expiresAt ? Number(a.expiresAt) : null,
    canRefresh: !!a.refreshToken
  };
}
async function qoderCampaigns(a: any) {
  const r: any = await qoderFetch("/sash/api/v1/me/campaigns", { headers: qoderHeaders(a) });
  if (!r.ok) return r;
  const list = Array.isArray(r.body?.campaigns) ? r.body.campaigns : [];
  return { ok: true, list };
}
async function qoderCheckinStatus() {
  const a = qoderAuth();
  if (!a) return { ok: false, error: "没有 Qoder 登录态" };
  const r: any = await qoderCampaigns(a);
  if (!r.ok) return { ok: false, error: r.error };
  const claimable = r.list.filter((c: any) => c && c.actionType === "CLAIM_BENEFIT" && c.claimStatus === "CLAIMABLE");
  const claimed = r.list.some((c: any) => c && c.claimStatus === "CLAIMED");
  const status = claimable.length ? "claimable" : (claimed ? "claimed" : "none");
  return { ok: true, status, todayChecked: status !== "claimable", claimable: claimable.length };
}
async function qoderClaim() {
  const a = qoderAuth();
  if (!a) return { ok: false, error: "没有 Qoder 登录态" };
  const r: any = await qoderCampaigns(a);
  if (!r.ok) return { ok: false, error: r.error };
  const claimable = r.list.filter((c: any) => c && c.actionType === "CLAIM_BENEFIT" && c.claimStatus === "CLAIMABLE");
  if (!claimable.length) {
    const claimed = r.list.some((c: any) => c && c.claimStatus === "CLAIMED");
    return claimed
      ? { ok: true, result: "ALREADY_CLAIMED", message: "今天已签到" }
      : { ok: true, result: "NONE", message: "当前没有可领取的活动" };
  }
  let total = 0;
  let replayed = false;
  for (const c of claimable) {
    const cr: any = await qoderFetch("/sash/api/v1/me/campaigns/" + encodeURIComponent(String(c.campaignId || "")) + "/claim", { method: "POST", headers: qoderHeaders(a, true), body: "{}" });
    if (!cr.ok) return { ok: false, error: cr.error };
    if (cr.body?.replayed === true) replayed = true;
    const amt = Number(cr.body?.benefit?.amount);
    if (Number.isFinite(amt)) total += amt;
  }
  return { ok: true, result: replayed ? "ALREADY_CLAIMED" : "CLAIMED", rewardCredits: total || null };
}
function mmcodeAuth() {
  try {
    const c = readJson(MMCODE_AUTH_FILE, null);
    if (!c || !c.accessToken) return null;
    return c;
  } catch { return null; }
}

/** MiniMax Code OAuth 刷新 —— 插件不再自己刷新（2026-12-29 修）。
 *
 * 根因：refresh token 是一次性轮换，原来有两方各持一份缓存、各刷各的、都写同一个 credential.json：
 *   1) 这里（插件）在快过期 / 401 时自己 POST account.minimax.cn/oauth2/token 并写回文件；
 *   2) waygate-mmcode 的 MinimaxTokenManager 把凭证缓存进 this.cached，accessToken() 里
 *      `const cred = this.cached ?? readSavedCredential()` —— 它从不再读盘，感知不到插件已轮换。
 * 谁先用旧 refresh token 去刷，另一边的 refresh token 就作废 → 8788 之后 502 invalid_grant，
 * 手动 stop→start（新进程重新 readSavedCredential）才好。
 *
 * 现在：**只有一个刷新方** —— 8788 里的 waygate-mmcode（或它的 CLI）。
 * 插件只做「读凭证 → 用当前 accessToken 打上游 → 过期/被拒时走协调刷新」：
 *   · 停掉 8788（stopMinimaxRelay）；
 *   · 跑一次官方 `waygate-mmcode credits --json`（它内部 MinimaxTokenManager 独占刷新并写回文件）；
 *   · 重新启动 8788（它新进程会 readSavedCredential 拿到新 token）；
 *   · 再读盘拿新 accessToken 打上游。
 * 全程插件不写 credential.json，不碰 refresh token。同一时刻只允许一个协调刷新（单飞）。
 */
const MMCODE_REFRESH_MARGIN_MS = 120_000;
let mmcodeRefreshInFlight: Promise<any> | null = null;

/** 用当前 accessToken 直接打 MiniMax 上游（只读）。 */
async function mmcodeUpstream(path: string, opts: any = {}, token?: string): Promise<any> {
  const a = mmcodeAuth();
  const t = token || a?.accessToken;
  if (!t) return { ok: false, error: "没找到 MiniMax Code 登录态（~/.waygate/mmcode）", status: 0 };
  try {
    const res = await fetch(MMCODE_API + path, {
      ...opts,
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + t,
        "User-Agent": MM_WEB_UA,
        ...(opts.method === "POST" ? { "Content-Type": "application/json" } : {}),
        ...(opts.headers || {}),
      },
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { ok: res.ok, status: res.status, body, raw: text.slice(0, 200) };
  } catch (e: any) {
    return { ok: false, status: 0, error: "MiniMax 接口连不上：" + String(e?.message || e) };
  }
}

/** 让 8788 里的 waygate-mmcode 用官方 CLI 抢一次刷新（唯一刷新方），然后重启 8788 让它重读凭证。 */
async function mmcodeCoordinatedRefresh() {
  if (mmcodeRefreshInFlight) return mmcodeRefreshInFlight;
  mmcodeRefreshInFlight = (async () => {
    const entry = mmcodeEntry();
    if (!entry) return { ok: false, error: "没找到 waygate-mmcode（~/.npm 全局目录里没有 waygate-mmcode/dist/index.js），先 npm i -g waygate-mmcode" };
    const wasOnline = await probePort(MMCODE_PORT);
    // 停止会把 relay 意图写成 false，先记下「本来开不开」，刷新完照原样恢复
    const wantRelay = wasOnline || readRelayIntent()["minimax"] !== false;
    const before = mmcodeAuth();
    const beforeRefresh = String(before?.refreshToken || "");
    // 1) 停掉 8788：这样刷新时只有官方 CLI 一个刷新方（8788 的 TokenManager 缓存也就一起清掉了）
    const stop = await stopMinimaxRelay();
    if (!stop.ok && !stop.already) {
      return { ok: false, error: "协调刷新前停不掉 MiniMax 反代：" + (stop.error || "未知") };
    }
    try {
      // 2) 官方 CLI：credits --json 会先过 MinimaxTokenManager.accessToken()，过期/余量不足就独占刷新并写回
      const r = await new Promise<{ code: number; out: string; err: string }>((resolve) => {
        execFile(process.execPath, [entry, "credits", "--json"], { windowsHide: true, timeout: 40000, maxBuffer: 1024 * 1024 },
          (error: any, stdout: string, stderr: string) => resolve({
            code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
            out: String(stdout || "").trim(), err: String(stderr || "").trim(),
          }));
      });
      const after = mmcodeAuth();
      const rotated = !!after && String(after.refreshToken || "") !== beforeRefresh;
      const fresh = !!after && !!after.expiresAt && Number(after.expiresAt) > Date.now() + 60_000;
      if (r.code !== 0 && !fresh && !rotated) {
        // 3) 官方 CLI 失败：把 8788 按原样拉回来，错误如实报
        if (wasOnline) await startMinimaxRelay();
        const why = (r.err || r.out || "退出码 " + r.code).split(/\r?\n/).pop();
        return { ok: false, error: "MiniMax 令牌刷新失败（waygate-mmcode 返回）：" + String(why || "").slice(0, 220) };
      }
      // 4) 重新启动 8788（新进程 readSavedCredential 拿到新 token；TokenManager 的 cached 也就没了）
      let started: any = { ok: true };
      if (wantRelay) started = await startMinimaxRelay();
      else setRelayIntent("minimax", false);
      return { ok: true, rotated, started: !!started.ok, relay: started.ok ? undefined : started.error };
    } finally {
      mmcodeRefreshInFlight = null;
    }
  })();
  return mmcodeRefreshInFlight;
}

/** 只读 MiniMax 上游：先拿磁盘里的 accessToken 试；快过期 / 401 时**不自己刷新**，
 * 而是让 8788 里的 waygate-mmcode 独占刷新（mmcodeCoordinatedRefresh → 停 8788 → 官方 CLI → 起 8788），
 * 再读盘拿新 token 重试一次。插件全程不写 credential.json。 */
async function minimaxFetch(path: string, opts: any = {}) {
  let a = mmcodeAuth();
  if (!a) return { ok: false, error: "没找到 MiniMax Code 登录态（~/.waygate/mmcode）" };
  let refreshed = false;
  const nearExpiry = !!a.expiresAt && Number(a.expiresAt) - Date.now() < MMCODE_REFRESH_MARGIN_MS;
  if (nearExpiry) {
    const rr = await mmcodeCoordinatedRefresh();
    if (!rr.ok) return { ok: false, error: rr.error || "MiniMax 令牌刷新失败" };
    a = mmcodeAuth();
    refreshed = true;
    if (!a) return { ok: false, error: "刷新后读不到 MiniMax 登录态" };
  }
  const use = (r: any) => {
    if (r.status === 401 || r.status === 403) return null;
    if (r.ok === false && r.status === 0) return { ok: false, error: r.error };
    if (!r.ok) return { ok: false, error: "MiniMax 接口 HTTP " + r.status };
    const body = r.body;
    const code = body?.base_resp?.status_code;
    if (typeof code === "number" && code !== 0) return { ok: false, error: "MiniMax：" + (body?.base_resp?.status_msg || ("错误码 " + code)) };
    return { ok: true, body };
  };
  let r = await mmcodeUpstream(path, opts, a.accessToken);
  let done = use(r);
  if (!done && !refreshed) {
    const rr = await mmcodeCoordinatedRefresh();
    if (!rr.ok) return { ok: false, error: rr.error || "MiniMax 令牌刷新失败" };
    const a2 = mmcodeAuth();
    if (!a2) return { ok: false, error: "刷新后读不到 MiniMax 登录态" };
    r = await mmcodeUpstream(path, opts, a2.accessToken);
    done = use(r);
  }
  if (!done) return { ok: false, error: "MiniMax 登录态过期，重新跑一次 mmcode login" };
  return done;
}
async function fetchMinimaxCredits() {
  if (!mmcodeAuth()) return { ok: false, error: "没找到 MiniMax Code 登录态（~/.waygate/mmcode）", at: Date.now() };
  const r: any = await minimaxFetch("/matrix/api/v1/commerce/get_membership_info", { method: "POST", body: "{}" });
  if (!r.ok) return { ok: false, error: r.error, at: Date.now() };
  const core = r.body || {};
  const summary = core.op_credit_summary && typeof core.op_credit_summary === "object" ? core.op_credit_summary : null;
  const num = (v: any) => Number.isFinite(Number(v)) ? Number(v) : null;
  const remaining = summary ? num(summary.total_remaining_amount) : null;
  const freeCredits = summary ? num(summary.free_remaining_amount) : null;
  const purchased = summary ? num(summary.purchased_remaining_amount) : null;
  let grants: any[] = [];
  try {
    const d: any = await minimaxFetch("/minimax-cloud/api/v1/credit/details");
    if (d.ok && Array.isArray(d.body?.details)) {
      grants = d.body.details.map((g: any) => ({
        granted: Number(g.granted_amount || 0),
        remaining: Number(g.remaining_amount || 0),
        consumed: Number(g.consumed_amount || 0),
        grantedAt: Number(g.granted_at_ms || 0),
        expireAt: Number(g.expire_at_ms || 0)
      })).filter((g: any) => g.granted > 0);
    }
  } catch {}
  const auth = mmcodeAuth();
  return {
    ok: true, at: Date.now(),
    plan: String(core.plan_name || "MiniMax"),
    remaining: remaining != null ? remaining : Number(core.total_remains_credit || 0),
    freeCredits, purchased,
    pending: num(core.pending_credit),
    renewal: core.will_renewal === true,
    expiresAt: core.expires_at || null,
    tokenExpiresAt: auth && auth.expiresAt ? Number(auth.expiresAt) : null,
    canRefresh: !!(auth && auth.refreshToken),
    grants
  };
}
// ── MiniMax 网页网关请求（v0.14）─────────────────────────────
// 从 agent.minimax.cn 生产 bundle 里还原出来的签名（模块 52724 / 65776 / 62377）：
//   x-signature = md5("<x-timestamp 秒>" + "I*7Cf%WZ#S&%1RlZJ&C2" + bodyStr)
//   yy          = md5(encodeURIComponent(hasSearchParamsPath) + "_" + bodyStr + md5(ms) + "ooui")
// 其中 hasSearchParamsPath = 路径 + "?" + 拼好的全部 query；bodyStr：GET 用 ""，POST 用 "{}"。
// 网页版请求带这些参数+签名才走真实领取；只有 Bearer + timezone_id 的裸 OAuth 调会被当成"已受理但没落账"
// （claim_result=1 却 status 仍 2、积分账本不动）。裸 OAuth 保留作兜底。
const MM_GATEWAY_API = "https://agent.minimax.cn";
const MM_WEB_SALT = "I*7Cf%WZ#S&%1RlZJ&C2";
const MM_SIGNIN_STATUS = "/minimax-cloud/api/v1/signin/status";
const MM_SIGNIN_CLAIM = "/minimax-cloud/api/v1/signin/claim";
const MM_DAY_STATUS = { 1: "Upcoming", 2: "Claimable", 3: "Claimed", 4: "Disabled" }; // 面板 day status 枚举
const MM_CLAIM_RESULT = { 1: "Claimed", 2: "AlreadyClaimed" }; // claim_result 枚举
function mmMd5(s: string): string { return createHash("md5").update(String(s), "utf8").digest("hex"); }
// 设备/会话标识：网页取 localStorage/sessionStorage，这里进程内固定一份（实测随机值不影响结果）
const MM_WEB_UUID = mmMd5("wm-buddy-credits-uuid-" + Math.random()).slice(0, 32);
const MM_WEB_DEVICE_ID = String(10000000 + Math.floor(Math.random() * 90000000));
function mmWebParams(nowMs: number, token: string): Record<string, string> {
  const sec = Math.floor(nowMs / 1000);
  const tz = -60 * new Date().getTimezoneOffset();
  return {
    device_platform: "web", biz_id: "3", app_id: "3001", version_code: "22201",
    unix: String(sec), timezone_offset: String(tz),
    sys_language: "zh", lang: "zh",
    uuid: MM_WEB_UUID, device_id: MM_WEB_DEVICE_ID,
    os_name: "Windows", browser_name: "Chrome",
    browser_language: "zh-CN", browser_platform: "Win32",
    user_id: "0", screen_width: "1920", screen_height: "1080",
    client: "web", token
  };
}
/** 网页网关式请求：返回 { ok, body } 或 { ok:false, error, status }（形状同 minimaxFetch 的结果）。 */
async function minimaxGatewayFetch(path: string, opts: any = {}): Promise<any> {
  const a = mmcodeAuth();
  if (!a || !a.accessToken) return { ok: false, error: "没有 MiniMax 登录态", status: 0 };
  const method = String(opts.method || "GET").toUpperCase();
  const bodyStr = method === "POST" ? (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body ?? {})) : "";
  const nowMs = Date.parse(new Date().toString());
  const sec = Math.floor(nowMs / 1000);
  const params = mmWebParams(nowMs, a.accessToken);
  const qs = new URLSearchParams(params).toString();
  const full = path + (path.includes("?") ? "&" : "?") + qs;
  const yy = mmMd5(encodeURIComponent(full) + "_" + bodyStr + mmMd5(String(nowMs)) + "ooui");
  const sig = mmMd5(String(sec) + MM_WEB_SALT + bodyStr);
  const headers: any = {
    accept: "application/json",
    "content-type": "application/json",
    "user-agent": MM_WEB_UA,
    authorization: "Bearer " + a.accessToken,
    token: a.accessToken,
    yy,
    "x-timestamp": String(sec),
    "x-signature": sig
  };
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => { try { ac.abort(); } catch {} }, 20000);
    let res: any;
    try {
      res = await fetch(MM_GATEWAY_API + full, { method, headers, ...(method === "POST" ? { body: bodyStr } : {}), signal: ac.signal });
    } finally { clearTimeout(timer); }
    if (!res || !res.ok) return { ok: false, error: "MiniMax 网关 HTTP " + (res ? res.status : "?"), status: res ? res.status : 0 };
    const txt = await res.text();
    let body: any = null;
    try { body = JSON.parse(txt); } catch { return { ok: false, error: "MiniMax 网关返回不是 JSON" }; }
    const code = body?.base_resp?.status_code;
    if (typeof code === "number" && code !== 0) return { ok: false, error: "MiniMax：" + (body?.base_resp?.status_msg || ("错误码 " + code)) };
    return { ok: true, body };
  } catch (e: any) {
    return { ok: false, error: "MiniMax 网关连接失败：" + String(e?.message || e) };
  }
}
/** signin 两接口专用：先走网页网关（带签名），失败就退回裸 OAuth 老路。 */
async function minimaxSigninFetch(path: string, opts: any = {}): Promise<any> {
  const g: any = await minimaxGatewayFetch(path, opts);
  if (g && g.ok) return g;
  const legacy = path + (path.includes("?") ? "&" : "?") + "timezone_id=Asia/Shanghai";
  const r: any = await minimaxFetch(legacy, opts);
  if (r && r.ok) return r;
  // 两边都失败：优先报网关的原因（更能说明问题），带上兜底的错误
  return g && g.error ? { ok: false, error: g.error + (r && r.error ? "（裸 OAuth 兜底也失败：" + r.error + "）" : "") } : r;
}
async function minimaxCheckinStatus() {
  if (!mmcodeAuth()) return { ok: false, error: "没有 MiniMax 登录态" };
  const r: any = await minimaxSigninFetch(MM_SIGNIN_STATUS);
  if (!r.ok) return { ok: false, error: r.error };
  // 两个接口的 data 段都在 body.data 下（网关 / 裸 OAuth 都是这个形状）
  const dd = r.body?.data ?? r.body ?? {};
  const days = Array.isArray(dd.days) ? dd.days : [];
  const today = days.find((d: any) => d && d.is_today === true);
  // day status：1=Upcoming 2=Claimable 3=Claimed 4=Disabled
  const st = today ? Number(today.status) : 0;
  const claimed = st === 3;
  return { ok: true, todayChecked: claimed, status: st === 3 ? "claimed" : st === 2 ? "claimable" : st === 4 ? "disabled" : "unavailable", points: today?.points ?? null, bonus: today?.bonus_points ?? null };
}

/** MiniMax 待确认记录：claim 回了「已受理/已领」但账本还没见到积分时存这里，
 *  之后每次刷新（getState / 手动刷新）复查一次：看到新发放就确认，确认不了就如实说「待确认」。 */
function mmPendingFile() { return join(DATA, "minimax-pending.json"); }
function readMmPending(): any {
  try { const j = readJson(mmPendingFile(), null); return j && typeof j === "object" ? j : null; } catch { return null; }
}
function writeMmPending(v: any) {
  try {
    if (v == null) { try { rmSync(mmPendingFile(), { force: true }); } catch {} return; }
    writeJson(mmPendingFile(), v);
  } catch {}
}
function clearMmPending() { writeMmPending(null); }

/** MiniMax 积分账本快照（credit/details）：最新发放时间 + 发放笔数 + 剩余合计 + 明细。
 *  对账用：只看「新出现的发放笔」（granted_at_ms > before.latestAt）。 */
async function minimaxCreditSnapshot(): Promise<any> {
  try {
    const r: any = await minimaxGatewayFetch("/minimax-cloud/api/v1/credit/details").then((g: any) => (g && g.ok ? g : minimaxFetch("/minimax-cloud/api/v1/credit/details")));
    if (!r.ok) return { ok: false, error: r.error };
    const list = Array.isArray(r.body?.details) ? r.body.details : [];
    let latestAt = 0;
    let grants = 0;
    let remaining = 0;
    const rows: any[] = [];
    for (const g of list) {
      const ga = Number(g?.granted_at_ms || 0);
      const granted = Number(g?.granted_amount || 0);
      if (ga > latestAt) latestAt = ga;
      remaining += Number(g?.remaining_amount || 0);
      if (granted > 0) grants++;
      rows.push({ at: ga, granted, remaining: Number(g?.remaining_amount || 0) });
    }
    rows.sort((a, b) => b.at - a.at);
    return { ok: true, latestAt, grants, remaining: Math.round(remaining * 100) / 100, rows };
  } catch (e: any) { return { ok: false, error: String(e?.message || e) }; }
}

/** 按「新出现的发放笔」核对到账：details 里 granted_at_ms > before.latestAt 的新条目，
 *  其 granted_amount 合计 ≥ 本次 points 才算真到账。返回 { confirmed, credited }。
 *  ⚠ 不再用 latestAt/grants/remaining 的整体变化判到账——无关的 +1 也能让它变，会误判。 */
function minimaxBaselineValid(b: any): boolean {
  return !!(b && Number.isFinite(Number(b.latestAt)) && Number(b.latestAt) > 0);
}
/** 基线是否有效：latestAt 必须是个真实时间戳（>0）。拿不到基线（账本读失败 / 旧记录没存）
 *  就**没法判断哪些发放是本次新增** —— 这时一律返回未确认，绝不把旧发放当今天这笔。 */
function minimaxAmountConfirmed(before: any, after: any, points: number, atMs: number): any {
  if (!before || !before.ok || !after || !after.ok) return { confirmed: false, credited: 0, reason: "账本读不到" };
  if (!minimaxBaselineValid(before)) return { confirmed: false, credited: 0, reason: "缺少基线，无法确认是否本次新增" };
  const pts = Number(points || 0);
  const cut = Number(before.latestAt);
  const rows: any[] = Array.isArray(after.rows) ? after.rows : [];
  const fresh = rows.filter((g) => Number(g.at || 0) > cut);
  let credited = 0;
  for (const g of fresh) credited += Number(g.granted || 0);
  credited = Math.round(credited * 100) / 100;
  if (!fresh.length) return { confirmed: false, credited: 0, reason: "没有新的发放笔" };
  if (pts > 0 && credited + 0.001 < pts) return { confirmed: false, credited, reason: "新发放 " + credited + " 分，不足本次 " + pts + " 分" };
  if (pts <= 0 && credited <= 0) return { confirmed: false, credited: 0, reason: "新发放为 0" };
  return { confirmed: true, credited, reason: "" };
}

async function minimaxClaim() {
  if (!mmcodeAuth()) return { ok: false, error: "没有 MiniMax 登录态" };
  const st: any = await minimaxCheckinStatus();
  // 1) 面板已经说"今日已签"（网页/别处签过）→ 只算「状态已签」；
  //    金额必须在 credit/details 里按「新发放笔」见到才算到账，见不到只能写「积分待确认」，绝不报 +N。
  if (st.ok && st.todayChecked) {
    const pend = readMmPending();
    const pts = Number((pend && pend.points) || st.points || 0);
    const after: any = await minimaxCreditSnapshot();
    let chk: any = { confirmed: false, credited: 0, reason: "账本读不到" };
    if (after.ok) {
      if (pend) {
        // 之前留过待确认：按当时的基线核对新发放笔；基线缺失/无效 → 不确认（旧发放不能当今天新增）
        chk = minimaxBaselineValid(pend.baseline)
          ? minimaxAmountConfirmed({ ok: true, latestAt: Number(pend.baseline.latestAt) }, after, pts, Number(pend.at || 0))
          : { confirmed: false, credited: 0, reason: "缺少基线，无法确认是否本次新增" };
      } else {
        // 没留过待确认（今天在别处签过）：看「今天本地日期内的发放笔」是否够本次分
        const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
        const dayEnd = dayStart.getTime() + DAY;
        let todayCredited = 0;
        for (const g of (after.rows || [])) {
          const at = Number(g.at || 0);
          if (at >= dayStart.getTime() && at < dayEnd) todayCredited += Number(g.granted || 0);
        }
        todayCredited = Math.round(todayCredited * 100) / 100;
        chk = (pts > 0 && todayCredited + 0.001 >= pts)
          ? { confirmed: true, credited: todayCredited, reason: "" }
          : { confirmed: false, credited: todayCredited, reason: "今日发放 " + todayCredited + " 分，未达本次 " + pts + " 分" };
      }
    }
    if (chk.confirmed) {
      clearMmPending();
      return { ok: true, result: "ALREADY_CLAIMED", amountConfirmed: true, rewardCredits: pts || null,
        streak: pend ? (pend.streak ?? null) : null,
        message: "今天已签到（已核对到账 +" + (pts || chk.credited) + " 分）" };
    }
    // 状态已签但金额还没见到：写一条待确认记录，之后每次刷新复查；基线取「当前最新发放时间」，
    // 这样之后真出现新发放笔时能认出来（若今天已有发放但不足额，也记录当前 latestAt 继续等）
    const pendRec = {
      at: Date.now(), day: dayKey(), points: pts || null, streak: pend ? (pend.streak ?? null) : null,
      claimId: pend ? (pend.claimId || null) : null,
      status: "claimed",
      baseline: (pend && pend.baseline) ? pend.baseline
        : (after && after.ok ? { latestAt: after.latestAt, grants: after.grants, remaining: after.remaining } : null),
      note: chk.reason || "状态已签，账本里还没见到这笔"
    };
    writeMmPending(pendRec);
    return { ok: true, result: "ALREADY_CLAIMED", amountConfirmed: false, rewardCredits: 0, pending: pendRec,
      message: "签到状态显示已签，但积分还没在账本里见到，稍后会自动复查",
      detail: { status: "claimed", amount: chk, after: after && after.ok ? { latestAt: after.latestAt, grants: after.grants, remaining: after.remaining } : null }
    };
  }
  // 2) 记一份账本基线（claim 前）—— 后面用来核对"到底到没到账"
  const before: any = await minimaxCreditSnapshot();
  const r: any = await minimaxSigninFetch(MM_SIGNIN_CLAIM, { method: "POST", body: "{}" });
  if (!r.ok) return { ok: false, error: r.error };
  const d = r.body?.data || {};
  const cr = Number(d.claim_result);
  const streak = d.day_no ?? null;
  const pts = Number(d.points || 0);
  // claim_result 枚举（bundle 模块 81781）：1 = Claimed（本次真领到） / 2 = AlreadyClaimed（今天已领过，幂等重放）
  if (cr === 2) {
    return { ok: true, result: "ALREADY_CLAIMED", rewardCredits: 0, amountConfirmed: false, streak, already: true,
      message: "今天已签到" + (streak != null ? "（连续 " + streak + " 天）" : "") };
  }
  if (cr !== 1) {
    return { ok: false, result: "UNKNOWN_CLAIM_RESULT", rewardCredits: 0, amountConfirmed: false,
      error: "上游没给出可识别的领取结果（claim_result=" + (d.claim_result ?? "空") + "），这次不算签成功" };
  }
  // cr === 1（Claimed，仅表示「上游受理」）：**不能直接当到账**。
  // 复核：① 短轮询 signin/status 看是否变「已签」；② 无论状态如何，都去 credit/details 按「新发放笔 ≥ points」核对金额；
  // ③ 金额没见到 → PENDING（ok:true 但 amountConfirmed:false，绝不报 +N），并留一条待确认记录供之后复查。
  const nap = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
  let afterSt: any = null;
  let statusClaimed = false;
  for (let i = 0; i < 3; i++) {
    await nap(1500);
    afterSt = await minimaxCheckinStatus();
    if (afterSt && afterSt.ok && afterSt.todayChecked) { statusClaimed = true; break; }
  }
  let after: any = await minimaxCreditSnapshot();
  let chk = minimaxAmountConfirmed(before, after, pts, Date.now());
  let amountOk = !!chk.confirmed;
  if (statusClaimed && !amountOk) {
    // 状态已签但金额还没见到：再等一次（入账有延迟史：12-30 那次 granted_at 比签到晚 1 小时多）
    await nap(2000);
    after = await minimaxCreditSnapshot();
    chk = minimaxAmountConfirmed(before, after, pts, Date.now());
    amountOk = !!chk.confirmed;
  }
  if (amountOk) {
    clearMmPending();
    return {
      ok: true, result: "CLAIMED", amountConfirmed: true, rewardCredits: pts || null, streak,
      ...(statusClaimed ? {} : { staleStatus: true }),
      message: "签到成功 +" + (pts || "?") + " 积分" + (statusClaimed ? "" : "（积分已到账；签到状态还没刷新）")
    };
  }
  // 金额没核实 → 待确认（不报 +N）
  const pend = {
    at: Date.now(), day: dayKey(), points: pts || null, streak, claimId: d.claim_id || null,
    status: statusClaimed ? "claimed" : ((afterSt && afterSt.ok && afterSt.status) || "unknown"),
    baseline: before && before.ok ? { latestAt: before.latestAt, grants: before.grants, remaining: before.remaining } : null,
    note: chk.reason || ""
  };
  writeMmPending(pend);
  return {
    ok: true, result: "PENDING", amountConfirmed: false, rewardCredits: 0, pending: pend, streak,
    // 说明：claim 回执 ≠ 到账。缺 UA / 缺网页网关参数时上游只给模板回执，账本不动 —— 如实说「还在核对」
    message: "MiniMax 签到回执成功，但积分还没在账本里见到，稍后自动复查（也可以再点一次签到）",
    error: "",
    detail: {
      status: statusClaimed ? "claimed" : ((afterSt && afterSt.ok && afterSt.status) || "unknown"),
      amount: chk,
      before: before && before.ok ? { latestAt: before.latestAt, grants: before.grants, remaining: before.remaining } : null,
      after: after && after.ok ? { latestAt: after.latestAt, grants: after.grants, remaining: after.remaining } : null
    }
  };
}

/** 复查待确认的 MiniMax 签到：看到「新发放笔 ≥ 当时 points」就确认并清掉待确认记录。
 *  在 getState（含 60 秒刷新 / 手动刷新）时调用；不敲 claim，只读 status + credit/details。 */
async function minimaxRecheckPending(): Promise<any> {
  const pend = readMmPending();
  if (!pend || !pend.at) return null;
  if (pend.day && pend.day !== dayKey()) { clearMmPending(); return null; }
  const pts = Number(pend.points || 0);
  const after: any = await minimaxCreditSnapshot();
  if (!after.ok) return { ...pend, confirmed: false, note: "账本读不到" };
  if (!minimaxBaselineValid(pend.baseline)) {
    // 没有基线（建这条 pending 时账本读失败）：不能把任何旧发放当成今天新增 —— 保持待确认，
    // 顺手把当前账本记成基线，这样之后真出现新发放笔才认。
    const fixed = { ...pend, baseline: { latestAt: after.latestAt, grants: after.grants, remaining: after.remaining }, note: "原记录缺少基线，已补记当前账本；等新发放笔再确认" };
    writeMmPending(fixed);
    return { ...fixed, confirmed: false, credited: 0, note: fixed.note };
  }
  const before: any = { ok: true, latestAt: Number(pend.baseline.latestAt) };
  const chk = minimaxAmountConfirmed(before, after, pts, Number(pend.at || 0));
  if (chk.confirmed) {
    // 已确认到账：清掉记录并返回 null —— 同一次刷新里卡片就直接显示「今日已签」，
    // 别再拖着一条 pending 让用户刷新第二次才恢复。
    clearMmPending();
    return null;
  }
  return { ...pend, confirmed: false, credited: chk.credited || 0, note: chk.reason || pend.note || "" };
}
// ── 其他平台（千问办公 / Qoder / MiniMax）在 账号、模型、消耗 三页的只读数据 ──
function qwenworkAuthInfo() {
  const a = qwenworkAuth();
  if (!a) return { ok: false, error: "没在 magpie 里找到千问办公登录态（~/.config/magpie/plugin-auth.json）" };
  return {
    ok: true,
    path: QWENWORK_AUTH_FILE,
    name: a.name || a.accountId || "",
    uid: a.uid || "",
    expiresAt: a.expires || 0,
    canRefresh: !!(a.refresh || a.deviceRefresh)
  };
}
function qoderAuthInfo() {
  const a = qoderAuth();
  if (!a) return { ok: false, error: "没找到 Qoder 登录态（~/.waygate/qoc/credential.json）" };
  return {
    ok: true,
    path: QODER_AUTH_FILE,
    name: a.name || "",
    uid: a.uid || "",
    plan: a.userType || "",
    expiresAt: a.expiresAt || 0,
    canRefresh: !!a.refreshToken
  };
}
function mmcodeAuthInfo() {
  const a = mmcodeAuth();
  if (!a) return { ok: false, error: "没找到 MiniMax 登录态（~/.waygate/mmcode/credential.json）" };
  return { ok: true, path: MMCODE_AUTH_FILE, expiresAt: a.expiresAt || 0, canRefresh: !!a.refreshToken };
}
async function platformAccounts() {
  const [qwSt, qdSt, mmSt] = await Promise.all([qwenworkCheckinStatus(), qoderCheckinStatus(), minimaxCheckinStatus()]);
  const pack = (s: any, extra: any) => {
    if (!s || !s.ok) return { ok: false, status: s?.status || "", error: s?.error || "" };
    return { ok: true, todayChecked: !!s.todayChecked, status: s.status || "", streak: s.streak ?? null, rewardCredits: s.rewardCredits ?? s.points ?? null, ...extra };
  };
  const stamp = (ms: any) => {
    const n = Number(ms || 0);
    if (!n) return { tokenExpiresAt: "", tokenExpiresInHours: null };
    return { tokenExpiresAt: fmtTime(n), tokenExpiresInHours: Math.round((n - Date.now()) / 3600000) };
  };
  const labels = platformLabels();
  const logins = readLogins();
  const withLogin = (p: any) => {
    const lg = logins[p.id];
    if (lg) {
      p.login = { ...lg };
      if (p.login.running && !loginRuns.has(p.id)) { p.login.running = false; p.login.stale = true; }
    }
    return p;
  };
  return [
    withLogin({ id: "qwenwork", label: labels.qwenwork || "千问办公", sub: "QwenWork", ...qwenworkAuthInfo(), ...stamp(qwenworkAuth()?.expires), checkin: pack(qwSt, { streak: qwSt?.streak ?? null, rewardCredits: qwSt?.rewardCredits ?? null }) }),
    withLogin({ id: "qoder", label: labels.qoder || "Qoder", sub: "Qoder CN", ...qoderAuthInfo(), ...stamp(qoderAuth()?.expiresAt), checkin: pack(qdSt, {}) }),
    withLogin({ id: "minimax", label: labels.minimax || "MiniMax", sub: "MiniMax Code", ...mmcodeAuthInfo(), ...stamp(mmcodeAuth()?.expiresAt), checkin: pack(mmSt, { rewardCredits: mmSt?.points ?? null }) })
  ];
}
async function platformModels() {
  const out: any[] = [];
  // 千问办公：本地 magpie 网关的模型清单
  const qw: any = { id: "qwenwork", label: "千问办公", sub: "QwenWork", rows: [], error: "" };
  if (!qwenworkAuth()) qw.error = "没有千问办公登录态";
  else {
    try {
      const res = await fetch("http://127.0.0.1:3425/v1/models", { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error("magpie 网关 HTTP " + res.status);
      const body: any = await res.json();
      const list = Array.isArray(body?.data) ? body.data : [];
      qw.rows = list.filter((m: any) => m && String(m.id || "").startsWith("qwenwork/")).map((m: any) => ({
        id: String(m.id).slice("qwenwork/".length),
        name: m.display_name || m.name || m.id,
        credits: "",
        free: m.free === true,
        badge: "",
        desc: [m.context_length ? ("上下文 " + m.context_length) : "", Array.isArray(m.modalities?.input) ? ("输入 " + m.modalities.input.join("/")) : ""].filter(Boolean).join(" · "),
        modality: "",
        available: true,
        reason: ""
      }));
      if (!qw.rows.length) qw.error = "网关里没有 qwenwork/* 模型";
    } catch (e: any) {
      qw.error = "读 magpie 网关模型清单失败（magpie 要开着）：" + String(e?.message || e);
    }
  }
  out.push(qw);
  const npmBin = join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "npm", "node_modules");
  const runCliJson = (entry: string, args: string[]) => new Promise<any>((resolve, reject) => {
    execFile(process.execPath, [entry, ...args], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 }, (error: any, stdout: string, stderr: string) => {
      if (error) reject(new Error(error.message + (stderr ? "：" + String(stderr).slice(0, 120) : ""))); else resolve(JSON.parse(String(stdout || "{}")));
    });
  });
  // Qoder CN：qoc 内置调用；模型清单接口按免费档可能返回空
  const qd: any = { id: "qoder", label: "Qoder", sub: "Qoder CN", rows: [], error: "" };
  if (!qoderAuth()) qd.error = "没有 Qoder 登录态";
  else {
    try {
      const body = await runCliJson(join(npmBin, "waygate-qoder", "dist", "index.js"), ["models", "--json"]);
      const list = Array.isArray(body?.models) ? body.models : [];
      qd.rows = list.map((m: any) => ({
        id: String(m.id || ""), name: m.displayName || m.id || "", credits: "", free: false, badge: "",
        desc: "", modality: "", available: true, reason: ""
      }));
      if (!qd.rows.length) qd.error = "模型清单解析出 0 个（免费档或上游响应变化）";
    } catch (e: any) {
      const msg = String(e?.message || e);
      qd.error = /解析出 0 个模型/.test(msg) ? "模型清单解析出 0 个模型（免费档或上游响应变化）" : ("qoc models 没跑到：" + msg.slice(0, 160));
    }
  }
  out.push(qd);
  // MiniMax：mmcode 内置清单 + membership 的可用状态
  const mm: any = { id: "minimax", label: "MiniMax", sub: "MiniMax Code", rows: [], error: "" };
  if (!mmcodeAuth()) mm.error = "没有 MiniMax 登录态";
  else {
    try {
      const accessState: Record<string, string> = {};
      const mr: any = await minimaxFetch("/matrix/api/v1/commerce/get_membership_info", { method: "POST", body: "{}" });
      if (mr.ok && mr.body?.model_display && typeof mr.body.model_display === "object") {
        for (const [k, v] of Object.entries<any>(mr.body.model_display)) accessState[k] = String(v?.access_state || "");
      }
      const body = await runCliJson(join(npmBin, "waygate-mmcode", "dist", "index.js"), ["models", "--json"]);
      const list = Array.isArray(body?.models) ? body.models : [];
      mm.rows = list.map((m: any) => {
        const state = accessState["minimax/" + String(m.id || "")] || "";
        const avail = state ? state === "available" : null;
        return {
          id: String(m.id || ""), name: m.displayName || m.id || "", credits: state === "available" ? "可选" : (state ? "需订阅" : ""), free: avail === true, badge: "",
          desc: state === "upgrade" ? "订阅或购买积分后可用" : "", modality: "",
          available: avail, reason: state || ""
        };
      });
      if (!mm.rows.length) mm.error = "模型清单是空的";
    } catch (e: any) {
      mm.error = "读 MiniMax 模型清单失败：" + String(e?.message || e).slice(0, 160);
    }
  }
  out.push(mm);
  return { at: Date.now(), accounts: out };
}
async function platformUsage() {
  const out: any[] = [];
  // 千问办公：只有余额，没有按天明细接口
  const qw: any = { id: "qwenwork", label: "千问办公", sub: "QwenWork", ok: false, error: "" };
  const qwc: any = await fetchQwenworkCredits();
  if (qwc.ok) {
    qw.ok = true;
    qw.remaining = qwc.remaining;
    qw.plan = qwc.plan;
    qw.extra = "上游只给余额，没有按天或按模型的消耗明细";
  } else qw.error = qwc.error;
  out.push(qw);
  // Qoder：credits-heatmap + credits-summary
  const qd: any = { id: "qoder", label: "Qoder", sub: "Qoder CN", ok: false, error: "" };
  const qa: any = qoderAuth();
  if (!qa) qd.error = "没有 Qoder 登录态";
  else {
    const h = await qoderFetch("/sash/api/v1/ai-conversations/credits-heatmap", { headers: qoderHeaders(qa) });
    const sm = await qoderFetch("/sash/api/v1/ai-conversations/credits-summary", { headers: qoderHeaders(qa) });
    if (!h.ok) qd.error = h.error;
    else {
      qd.ok = true;
      const items = Array.isArray(h.body?.items) ? h.body.items : [];
      const map = new Map<string, number>();
      for (const it of items) if (it && typeof it.date === "string") map.set(it.date, Number(it.value) || 0);
      const days: any[] = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
        const key = dayKey(d);
        days.push({ date: key, credit: map.get(key) || 0 });
      }
      qd.days = days;
      qd.total = sm.ok ? Number(sm.body?.totalCredits || 0) : null;
      qd.extra = "按天来自 credits-heatmap；上游不按模型拆分";
    }
  }
  out.push(qd);
  // MiniMax：credit/details 是批次账本，不是按天
  const mm: any = { id: "minimax", label: "MiniMax", sub: "MiniMax Code", ok: false, error: "" };
  if (!mmcodeAuth()) mm.error = "没有 MiniMax 登录态";
  else {
    const r: any = await minimaxFetch("/minimax-cloud/api/v1/credit/details");
    if (!r.ok) mm.error = r.error;
    else {
      mm.ok = true;
      const list = Array.isArray(r.body?.details) ? r.body.details : [];
      mm.grants = list.map((d: any) => ({
        granted: Number(d.granted_amount || 0), remaining: Number(d.remaining_amount || 0), consumed: Number(d.consumed_amount || 0),
        grantedAt: Number(d.granted_at_ms || 0), expireAt: Number(d.expire_at_ms || 0)
      }));
      mm.extra = "上游只给发放批次（账本），不按天也不按模型拆分，单次消耗不回报";
    }
  }
  out.push(mm);
  return { at: Date.now(), accounts: out };
}
const CN_MODELS_API = "https://copilot.tencent.com/v2/enterprises/personal/models";
const INTL_PROXY_SCRIPT = join(HERE, "intl", "wb-proxy.mjs");
const MODELS_TTL = 10 * 60 * 1000;
const USAGE_FILE = join(DATA, "usage.json");
const USAGE_TTL = 120000; // 消耗明细缓存 2 分钟（要翻 7 天的账，不便宜）

function readJson(path: string, fallback: any) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJson(path: string, value: any) {
  try {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(path, JSON.stringify(value, null, 2), "utf8");
    return true;
  } catch {
    return false;
  }
}
const round2 = (n: number) => Math.round(Number(n) * 100) / 100;

/** 号目录：.waygate → 号 1，.waygate2 → 号 2…；.waygate.bak 这类备份不算 */
const ACCOUNT_DIR = /^\.waygate(\d+)?$/;
function discoverAccounts() {
  const home = homedir();
  const found: any[] = [];
  const add = (homeDir: string, index: number) => {
    const credentialPath = join(homeDir, "wb", "credential.json");
    found.push({ id: `wb${index}`, label: `号 ${index}`, home: homeDir, credentialPath, hasCred: existsSync(credentialPath), removable: index >= 2 });
  };
  add(join(home, ".waygate"), 1);
  const idx = (name: string) => Number((name.match(ACCOUNT_DIR) || [])[1] || 0);
  let dirs: string[] = [];
  try {
    dirs = readdirSync(home).filter((name) => ACCOUNT_DIR.test(name) && name !== ".waygate");
  } catch {}
  dirs.sort((x, y) => idx(x) - idx(y));
  for (const name of dirs) {
    try {
      const full = join(home, name);
      if (!statSync(full).isDirectory()) continue;
      add(full, idx(name));
    } catch {}
  }
  for (let i = 0; i < found.length; i++) if (!Number(found[i].port)) found[i].port = accountPort(i);
  // 国际版：.wb-proxy 是号 1，.wb-proxy2… 依次往后，端口从 8377 顺排；没登录的也列出来，页面上点「登录」就行
  const addIntl = (homeDir: string, index: number) => {
    const credentialPath = join(homeDir, "auth.json");
    found.push({
      id: index === 1 ? "intl" : `intl${index}`,
      label: index === 1 ? "国际版" : `国际版 ${index}`,
      kind: "intl",
      port: INTL_PORT + Math.max(0, index - 1),
      home: homeDir,
      credentialPath,
      hasCred: existsSync(credentialPath),
      removable: index >= 2
    });
  };
  addIntl(INTL_DIR, 1);
  const intlIdx = (name: string) => Number((name.match(INTL_ACCOUNT_DIR) || [])[1] || 0);
  let intlDirs: string[] = [];
  try {
    intlDirs = readdirSync(home).filter((name) => INTL_ACCOUNT_DIR.test(name) && name !== ".wb-proxy");
  } catch {}
  intlDirs.sort((x, y) => intlIdx(x) - intlIdx(y));
  for (const name of intlDirs) {
    try {
      const full = join(home, name);
      if (!statSync(full).isDirectory()) continue;
      addIntl(full, intlIdx(name));
    } catch {}
  }
  return found;
}
/** 号的列表以磁盘上的目录为准，config.json 只提供自定义标签 */
function loadAccounts() {
  const cfg = readJson(CONFIG_FILE, {}) || {};
  const labels: Record<string, string> = {};
  for (const a of Array.isArray(cfg.accounts) ? cfg.accounts : []) {
    if (!a) continue;
    const cp = String(a.credentialPath || "");
    const home = cp ? dirname(dirname(cp)) : "";
    if (home) labels[home.toLowerCase()] = String(a.label || "");
  }
  return discoverAccounts().map((a) => {
    const lbl = labels[String(a.home).toLowerCase()];
    return { ...a, label: lbl && lbl.trim() ? lbl.trim() : a.label };
  });
}
function saveAccountLabels(list: any[]) {
  const cfg = readJson(CONFIG_FILE, {}) || {};
  cfg.accounts = list.map((a) => ({ id: a.id, label: a.label, credentialPath: a.credentialPath }));
  return writeJson(CONFIG_FILE, cfg);
}
function lowThreshold() {
  const v = Number(readJson(CONFIG_FILE, {})?.lowThreshold);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_THRESHOLD;
}
function saveThreshold(value: number) {
  const cfg = readJson(CONFIG_FILE, {});
  cfg.lowThreshold = value;
  return writeJson(CONFIG_FILE, cfg);
}
function deriveStableId(uid: string, purpose: string) {
  return createHash("sha256").update(`wb:${purpose}:${uid}`).digest("hex").slice(0, 36);
}
function headers(token: string, uid: string, kind = "cn"): Record<string, string> {
  if (kind === "intl") {
    return {
      "content-type": "application/json",
      accept: "application/json, text/plain, */*",
      authorization: `Bearer ${token}`,
      ...(uid ? { "x-user-id": uid } : {}),
      "x-requested-with": "XMLHttpRequest",
      origin: "https://www.workbuddy.ai",
      referer: "https://www.workbuddy.ai/"
    };
  }
  return {
    "content-type": "application/json",
    accept: "application/json, text/plain, */*",
    "x-requested-with": "XMLHttpRequest",
    origin: "https://www.codebuddy.cn",
    referer: "https://www.codebuddy.cn/",
    "user-agent": "CLI/2.63.2 CodeBuddy/2.63.2",
    "x-codebuddy-request": "1",
    "accept-language": "zh-CN",
    "x-machine-id": deriveStableId(uid, "machine"),
    "x-session-id": deriveStableId(uid, "session"),
    authorization: `Bearer ${token}`,
    "x-user-id": uid
  };
}
function fmtTime(value: any) {
  if (value === null || value === undefined || value === "") return "";
  const ms = typeof value === "number" ? value : Date.parse(String(value).replace(" ", "T") + (String(value).includes("+") ? "" : "+08:00"));
  if (!Number.isFinite(ms)) return String(value);
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function expireMs(pkg: any) {
  if (Number(pkg.CapacityType) === 4 && pkg.CycleEndTime) {
    const ms = Date.parse(String(pkg.CycleEndTime).replace(" ", "T") + "+08:00");
    if (Number.isFinite(ms)) return ms;
  }
  const ded = Number(pkg.DeductionEndTime);
  if (Number.isFinite(ded) && ded > 0) return ded;
  if (pkg.ExpiredTime) {
    const ms = Date.parse(String(pkg.ExpiredTime).replace(" ", "T") + "+08:00");
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

/** 反代端口：号 1 是 8786，号 2 是 8787，之后顺排；8788 是 MiniMax 反代 waygate-mmcode 的默认端口，必须跳过（号 3 = 8789）。国际版固定 8377，不占这一段 */
function accountPort(index: number) {
  const p = BASE_PORT + Math.max(0, index);
  return p >= MMCODE_PORT ? p + 1 : p;
}
function portOf(account: any, index: number) {
  const p = Number(account?.port);
  return Number.isFinite(p) && p > 0 ? p : accountPort(index);
}
function isIntl(account: any) {
  return account?.kind === "intl";
}
function jwtUid(token: string) {
  try {
    const p = String(token || "").split(".")[1];
    if (!p) return "";
    const padded = p.padEnd(p.length + ((4 - (p.length % 4)) % 4), "=");
    const j = JSON.parse(Buffer.from(padded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return String(j?.sub || "");
  } catch {
    return "";
  }
}
/** 只探端口有没有人在听，不请求、不读 key */
function probePort(port: number, timeoutMs = 600) {
  return new Promise<boolean>((resolve) => {
    let done = false;
    const sock = connect({ host: "127.0.0.1", port });
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {}
      resolve(v);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });
}

async function fetchAccount(account: any, index: number) {
  const out: any = { id: account.id, label: account.label, credentialPath: account.credentialPath, loggedIn: false, error: "" };
  out.port = portOf(account, index);
  out.relayOnline = await probePort(out.port);
  if (!account.credentialPath || !existsSync(account.credentialPath)) {
    out.error = "凭证文件不存在";
    return out;
  }
  let cred: any;
  try {
    cred = JSON.parse(readFileSync(account.credentialPath, "utf8"));
  } catch {
    out.error = "凭证文件读不了";
    return out;
  }
  const intl = isIntl(account);
  const uid = intl ? jwtUid(String(cred.accessToken || "")) : String(cred.uid || "");
  if (!cred.accessToken || !uid) {
    out.error = intl ? "国际版登录态里解不出 accessToken / uid，重新登录一次" : "凭证缺字段";
    return out;
  }
  out.loggedIn = true;
  out.kind = intl ? "intl" : "cn";
  out.nickname = cred.nickname || "";
  out.uid = uid;
  out.domain = cred.domain || (intl ? "workbuddy.ai" : "");
  out.tokenExpiresAt = cred.expiresAt ? fmtTime(cred.expiresAt) : "";
  out.tokenExpiresInHours = cred.expiresAt ? Math.max(0, Math.round((cred.expiresAt - Date.now()) / 3600000)) : null;
  try {
    const res = await fetch(intl ? API_INTL : API, { method: "POST", headers: headers(String(cred.accessToken), uid, intl ? "intl" : "cn"), body: "{}", signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    let j: any;
    try {
      j = JSON.parse(text);
    } catch {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!res.ok || (typeof j.code === "number" && j.code !== 0)) throw new Error(j.msg || `HTTP ${res.status}`);
    const d = j?.data?.Response?.Data || {};
    const list = Array.isArray(d.Accounts) ? d.Accounts : [];
    const packages = [];
    let total = 0;
    for (const a of list) {
      const perCycle = Number(a.CycleCapacityRemainPrecise ?? a.CapacityRemainPrecise ?? a.CapacityRemain ?? 0) || 0;
      if (perCycle <= 0) continue;
      total += perCycle;
      const ms = expireMs(a);
      packages.push({
        name: a.PackageName || a.PackageCode || "积分包",
        remain: round2(perCycle),
        expireAt: ms ? fmtTime(ms) : "",
        expireMs: ms,
        daysLeft: ms ? Math.ceil((ms - Date.now()) / DAY) : null,
        type: Number(a.CapacityType) || 0
      });
    }
    packages.sort((x, y) => (x.expireMs || Infinity) - (y.expireMs || Infinity));
    out.total = round2(total);
    for (const p of packages) p.share = total > 0 ? Math.round((p.remain / total) * 1000) / 1000 : 0;
    out.packages = packages;
    out.totalMs = d.TotalDosage ?? null;
  } catch (e: any) {
    out.error = e?.message || "查询失败";
  }
  return out;
}

// ── 模型清单：每个号能选哪些模型、倍率多少 ─────────────────────
type ModelRow = { id: string; name: string; credits: string; creditNum: number | null; free: boolean; badge: string; desc: string; modality: string; available: boolean | null; reason: string };
function creditNumOf(raw: any): number | null {
  const m = /x\s*([0-9]+(?:\.[0-9]+)?)/i.exec(String(raw || ""));
  return m ? Number(m[1]) : null;
}
function creditLabel(raw: any): string {
  const n = creditNumOf(raw);
  return n === null ? "" : "x" + n.toFixed(2);
}
/** 国际版没有清单接口，模型表在 wb-proxy.mjs 的 MODELS 里，直接从源码抠 */
function intlModelCatalog(): any[] {
  try {
    const src = readFileSync(INTL_PROXY_SCRIPT, "utf8");
    const m = /const MODELS = \[([\s\S]*?)\];/.exec(src);
    if (!m) return [];
    const rows: any[] = [];
    for (const line of m[1].split(/\r?\n/)) {
      const id = /\bid:\s*'([^']+)'/.exec(line);
      if (!id) continue;
      const cr = /credits:\s*'([^']*)'/.exec(line);
      const fr = /free:\s*(true|false)/.exec(line);
      const nt = /note:\s*'([^']*)'/.exec(line);
      rows.push({ id: id[1], credits: cr ? cr[1] : "", free: !!(fr && fr[1] === "true"), note: nt ? nt[1] : "" });
    }
    return rows;
  } catch {
    return [];
  }
}
function cnModality(tags: string[]): string {
  const t = tags.join(" ");
  if (/image-to-image|text-to-image/.test(t)) return "图片";
  if (/to-video/.test(t)) return "视频";
  return "";
}
/** 国内版模型清单：上游按账号返回，带 credits 倍率（x0.29 credits）和 badge 徽标 */
async function fetchCnModelRows(uid: string, token: string): Promise<ModelRow[]> {
  const res = await fetch(CN_MODELS_API, { headers: headers(token, uid, "cn"), signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("模型清单返回的不是 JSON（HTTP " + res.status + "）");
  }
  if (!res.ok || (typeof j.code === "number" && j.code !== 0)) throw new Error(j.msg || ("HTTP " + res.status));
  const rows = Array.isArray(j && j.data && j.data.models) ? j.data.models : [];
  const out: ModelRow[] = [];
  for (const r of rows) {
    if (!r || typeof r.id !== "string" || !r.id) continue;
    const tags: string[] = Array.isArray(r.tags) ? r.tags.filter((t: any) => typeof t === "string") : [];
    let badge = "";
    for (const t of tags) {
      const b = /^badge:([^:]+):/.exec(t);
      if (b && !badge) badge = b[1];
    }
    const n = creditNumOf(r.credits);
    out.push({
      id: r.id,
      name: typeof r.name === "string" && r.name ? r.name : r.id,
      credits: creditLabel(r.credits),
      creditNum: n,
      free: n === 0,
      badge,
      desc: String(r.descriptionZh || r.descriptionEn || "").slice(0, 200),
      modality: cnModality(tags),
      available: true,
      reason: ""
    });
  }
  return out;
}
function readModelsStore(): any {
  const s = readJson(MODELS_FILE, {});
  return s && typeof s === "object" ? s : {};
}
async function modelsOverview(force = false) {
  const list = loadAccounts();
  const store = readModelsStore();
  let touched = false;
  const out: any[] = [];
  for (let i = 0; i < list.length; i++) {
    const a: any = list[i];
    const base: any = { id: a.id, label: a.label, kind: isIntl(a) ? "intl" : "cn", port: portOf(a, i), loggedIn: false, nickname: "", uid: "", plan: "", probedAt: 0, rows: [] as ModelRow[], error: "" };
    if (!a.credentialPath || !existsSync(a.credentialPath)) { out.push({ ...base, error: "凭证文件不存在" }); continue; }
    let cred: any;
    try {
      cred = JSON.parse(readFileSync(a.credentialPath, "utf8"));
    } catch {
      out.push({ ...base, error: "凭证文件读不了" });
      continue;
    }
    const intl = isIntl(a);
    const uid = intl ? jwtUid(String(cred.accessToken || "")) : String(cred.uid || "");
    if (!cred.accessToken || !uid) { out.push({ ...base, error: "凭证缺字段" }); continue; }
    base.loggedIn = true;
    base.uid = uid;
    base.nickname = cred.nickname || "";
    const prev: any = store[a.id] && typeof store[a.id] === "object" ? store[a.id] : null;
    base.plan = prev && prev.plan ? String(prev.plan) : "";
    base.probedAt = prev && prev.probeAt ? Number(prev.probeAt) || 0 : 0;
    if (intl) {
      const cat = intlModelCatalog();
      const probe: any = prev && prev.probe && typeof prev.probe === "object" ? prev.probe : {};
      base.rows = cat.map((m: any) => {
        const pr = probe[m.id];
        const n = creditNumOf(m.credits);
        return { id: m.id, name: m.id, credits: creditLabel(m.credits), creditNum: n, free: !!m.free || n === 0, badge: "", desc: m.note || "", modality: "", available: pr ? !!pr.ok : null, reason: pr ? String(pr.reason || "") : "" } as ModelRow;
      });
    } else {
      const fresh = !!prev && !force && Array.isArray(prev.rows) && typeof prev.at === "number" && Date.now() - prev.at < MODELS_TTL;
      if (fresh) {
        base.rows = prev.rows;
      } else {
        try {
          base.rows = await fetchCnModelRows(uid, String(cred.accessToken));
          store[a.id] = { at: Date.now(), rows: base.rows };
          touched = true;
        } catch (e: any) {
          base.error = e && e.message ? e.message : "模型清单拉不到";
          base.rows = prev && Array.isArray(prev.rows) ? prev.rows : [];
        }
      }
    }
    out.push(base);
  }
  if (touched) writeJson(MODELS_FILE, store);
  return { at: Date.now(), accounts: out, platforms: await platformModels() };
}
let probeRunning = false;
/** 国际版可用性只能试：每个模型发一次最小请求，看上游答不答 */
async function probeIntlModels(id: string) {
  if (probeRunning) throw new Error("上一次探测还在跑，等它完");
  const list = loadAccounts();
  const index = list.findIndex((a: any) => String(a.id) === id);
  if (index < 0) throw new Error("没这个号：" + (id || "空"));
  const a: any = list[index];
  if (!isIntl(a)) throw new Error("国内版不用探测——清单是上游按账号返回的");
  const port = portOf(a, index);
  if (!(await probePort(port))) throw new Error("这个号的反代 " + port + " 没在跑，先启动反代再探测");
  const cat = intlModelCatalog();
  if (!cat.length) throw new Error("读不到 wb-proxy 的模型表");
  probeRunning = true;
  try {
    const probe: Record<string, any> = {};
    let plan = "";
    let cursor = 0;
    const one = async (m: any) => {
      let status = 0;
      let text = "";
      try {
        const r = await fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: m.id, messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: false }),
          signal: AbortSignal.timeout(30000)
        });
        status = r.status;
        text = await r.text();
      } catch (e: any) {
        probe[m.id] = { ok: false, reason: "探测超时或连不上：" + (e && e.message ? e.message : e) };
        return;
      }
      if (status === 200) { probe[m.id] = { ok: true, reason: "" }; return; }
      let msg = text.slice(0, 200);
      try {
        const j = JSON.parse(text);
        if (j && j.error && j.error.detail) {
          try { msg = String(JSON.parse(j.error.detail).msg || j.error.detail); } catch { msg = String(j.error.detail); }
        } else if (j && j.error && j.error.message) {
          msg = String(j.error.message);
        } else if (j && j.msg) {
          msg = String(j.msg);
        }
      } catch {}
      const pu = /not allowed for user type \[([^\]]+)\]/.exec(msg);
      if (pu) {
        if (!plan) plan = pu[1];
        probe[m.id] = { ok: false, reason: "当前账号类型不支持（" + pu[1] + "）" };
      } else {
        probe[m.id] = { ok: false, reason: "HTTP " + status + "：" + msg.slice(0, 120) };
      }
    };
    const workers = [];
    for (let w = 0; w < Math.min(4, cat.length); w++) {
      workers.push((async () => {
        while (cursor < cat.length) {
          const m = cat[cursor++];
          await one(m);
        }
      })());
    }
    await Promise.all(workers);
    const store = readModelsStore();
    store[id] = { at: Date.now(), probeAt: Date.now(), plan, probe };
    writeJson(MODELS_FILE, store);
    let ok = 0;
    for (const k of Object.keys(probe)) if (probe[k].ok) ok++;
    return { ok: true, id, total: cat.length, available: ok, plan };
  } finally {
    probeRunning = false;
  }
}

/** 每次成功查到余额就往 data/history.json 追一条采样，同一分钟内只保留最后一条 */
function recordSamples(results: any[]) {
  const all = readJson(HISTORY_FILE, {});
  const now = Date.now();
  let changed = false;
  for (const a of results) {
    if (!a || typeof a.total !== "number" || a.error) continue;
    const arr: any[] = Array.isArray(all[a.id]) ? all[a.id] : [];
    const last = arr[arr.length - 1];
    if (last && now - Number(last.t) < 60000) {
      if (Number(last.total) !== a.total) {
        last.total = a.total;
        last.t = now;
        changed = true;
      }
    } else {
      arr.push({ t: now, total: a.total });
      changed = true;
    }
    all[a.id] = arr.filter((s) => Number(s?.t) >= now - 7 * DAY).slice(-3000);
  }
  if (changed) writeJson(HISTORY_FILE, all);
  return all;
}

/** 今日 / 近 7 天掉了多少分（负数表示反而涨了，比如签到领到分） */
function computeUsage(history: any) {
  const now = Date.now();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  let today = 0;
  let week = 0;
  let hasToday = false;
  let hasWeek = false;
  for (const id of Object.keys(history || {})) {
    const arr = (history[id] || [])
      .filter((s: any) => typeof s?.total === "number" && Number.isFinite(Number(s?.t)))
      .sort((x: any, y: any) => Number(x.t) - Number(y.t));
    if (arr.length < 1) continue;
    const latest = Number(arr[arr.length - 1].total);
    const baseSince = (since: number) => {
      const hit = arr.find((s: any) => Number(s.t) >= since);
      return hit ? Number(hit.total) : null;
    };
    const d = baseSince(dayStart.getTime());
    if (d !== null) {
      today += d - latest;
      hasToday = true;
    }
    const w = baseSince(now - 7 * DAY);
    if (w !== null) {
      week += w - latest;
      hasWeek = true;
    }
  }
  return { today: round2(today), week: round2(week), hasToday, hasWeek };
}

function summarize(accounts: any[], usage: any) {
  let total = 0;
  let pkgCount = 0;
  let loggedIn = 0;
  let lowCount = 0;
  let expirePoints = 0;
  let expireCount = 0;
  const now = Date.now();
  for (const a of accounts) {
    if (!a.loggedIn || a.error) continue;
    loggedIn++;
    total += Number(a.total) || 0;
    for (const p of a.packages || []) {
      pkgCount++;
      if (p.expireMs && p.expireMs - now <= 7 * DAY) {
        expirePoints += Number(p.remain) || 0;
        expireCount++;
      }
    }
  }
  return {
    accounts: accounts.length,
    loggedIn,
    total: round2(total),
    pkgCount,
    lowCount,
    expireSoonPoints: round2(expirePoints),
    expireSoonCount: expireCount,
    todayUsage: usage.today,
    weekUsage: usage.week
  };
}

function runWb(args: string[], home?: string) {
  const opts: any = { windowsHide: true, timeout: 180000, maxBuffer: 4 * 1024 * 1024 };
  if (home) opts.env = { ...process.env, WAYGATE_HOME: home };
  return new Promise<{ code: number; out: string; err: string; error: string }>((resolve) => {
    execFile("cmd.exe", ["/c", "wb", ...args], opts, (error: any, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, out: String(stdout || ""), err: String(stderr || ""), error: error ? String(error.message || error) : "" });
    });
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 跑一段 PowerShell，拿 stdout（一行 JSON 或纯文本） */
function psRun(script: string) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: 25000, maxBuffer: 1024 * 1024 },
      (error: any, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, out: String(stdout || "").trim(), err: String(stderr || "").trim() });
      }
    );
  });
}

type PortOwner = { pid: number; name: string; cmd: string; isWb: boolean; isMm?: boolean; unknown?: boolean };

/** 查端口被谁占着；没人听返回 null。isWb 看命令行里有没有 waygate */
async function portOwner(port: number): Promise<PortOwner | null> {
  const script = [
    "$c = Get-NetTCPConnection -State Listen -LocalPort " + port + " -ErrorAction SilentlyContinue | Select-Object -First 1;",
    "if (-not $c) { '{\"live\":false}'; exit 0 };",
    "$p = Get-CimInstance Win32_Process -Filter (\"ProcessId = \" + $c.OwningProcess) -ErrorAction SilentlyContinue;",
    "@{ live = $true; pid = [int]$c.OwningProcess; name = [string]$p.Name; cmd = [string]$p.CommandLine } | ConvertTo-Json -Compress"
  ].join(" ");
  const r = await psRun(script);
  const line = (r.out || "").split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith("{")).pop() || "";
  if (!line) return { pid: 0, name: "", cmd: "", isWb: false, unknown: true };
  try {
    const j = JSON.parse(line);
    if (!j.live) return null;
    const cmd = String(j.cmd || "");
    const isMm = /waygate-mmcode/i.test(cmd);
    // waygate-mmcode 的命令行里也有 waygate，先把 mmcode 排掉，否则 MiniMax 反代会被当成某个号的 wb 反代
    const isWb = !isMm && /waygate|wb-proxy/i.test(cmd);
    return { pid: Number(j.pid) || 0, name: String(j.name || ""), cmd, isWb, isMm };
  } catch {
    return { pid: 0, name: "", cmd: "", isWb: false, unknown: true };
  }
}

/** 号的 waygate 目录：…/.waygate/wb/credential.json 往上两级 */
function accountHome(account: any) {
  const cp = String(account?.credentialPath || "");
  return cp ? dirname(dirname(cp)) : "";
}

let relayBusy = false;

/** 启动某个号的反代（端口按号序 8786、8787…）。端口被别的程序占着就报错，不动它 */
async function startRelay(account: any, index: number) {
  const port = portOf(account, index);
  const owner = await portOwner(port);
  if (owner && owner.unknown) return { ok: false, port, error: "查不出端口 " + port + " 被谁占着，没动" };
  if (owner && owner.isWb) {
    setRelayIntent(account.id, true);
    return { ok: true, port, online: true, already: true };
  }
  if (owner) return { ok: false, port, error: "端口 " + port + " 被 " + (owner.name || "别的程序") + "（PID " + owner.pid + "）占着，" + (owner.isMm ? "是 MiniMax 反代 waygate-mmcode，不是这个号的 wb 反代" : "不是 wb") + "，没动它" };
  const home = accountHome(account);
  const intl = isIntl(account);
  if (!intl && (!home || !existsSync(home))) return { ok: false, port, error: "找不到这个号的 waygate 目录（" + (home || "空") + "）" };
  const { log } = intl
    ? spawnNode([intlScript("wb-proxy.mjs"), "serve", "--port", String(port)], intlEnv(account), "relay-" + port, false, true)
    : spawnWb(["--port", String(port), "--verbose"], home, "relay-" + port, false, true);
  for (let i = 0; i < 24; i++) {
    await sleep(250);
    if (await probePort(port)) {
      setRelayIntent(account.id, true);
      return { ok: true, port, online: true, already: false, log: tailLog(log, 12) };
    }
  }
  const tail = tailLog(log, 20);
  return {
    ok: false,
    port,
    online: false,
    log: tail,
    error: "反代起来了但 " + port + " 十秒内没在听" + (tail ? "（日志末尾：" + tail.split(/\r?\n/).pop() + "）" : "")
  };
}

/** 停掉反代：只结束命令行里带 waygate 的那个进程，别人的端口不碰 */
async function stopRelay(account: any, index: number) {
  const port = portOf(account, index);
  const owner = await portOwner(port);
  if (!owner) {
    setRelayIntent(account.id, false);
    return { ok: true, port, online: false, already: true };
  }
  if (owner.unknown) return { ok: false, port, error: "查不出端口 " + port + " 上是谁，没动" };
  if (!owner.isWb) return { ok: false, port, error: "端口 " + port + " 上是 " + (owner.name || "别的程序") + "（PID " + owner.pid + "），" + (owner.isMm ? "命令行是 waygate-mmcode（MiniMax 反代）" : "命令行里没有 waygate") + "，没动它" };
  const r = await psRun("Stop-Process -Id " + owner.pid + " -Force -ErrorAction SilentlyContinue; 'ok'");
  if (!/ok/.test(r.out)) return { ok: false, port, error: (r.err || "停止进程失败").slice(0, 300) };
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    if (!(await portOwner(port))) {
      setRelayIntent(account.id, false);
      return { ok: true, port, online: false, already: false, pid: owner.pid };
    }
  }
  return { ok: false, port, error: "发了停止（PID " + owner.pid + "），但 " + port + " 还占着" };
}

// ── MiniMax 反代（waygate-mmcode，默认 8788）────────────────
/** 探 MiniMax 反代状态：端口在不在听、入口找没找到、有没有登录态。只读，不动进程。 */
async function minimaxRelayInfo() {
  const a = mmcodeAuth();
  const expiresAt = Number(a?.expiresAt) || 0;
  return {
    port: MMCODE_PORT,
    online: await probePort(MMCODE_PORT),
    entry: !!mmcodeEntry(),
    hasCred: existsSync(MMCODE_AUTH_FILE),
    // access token 还剩多久（分钟）；<=0 表示已过期，等下一次请求会走「协调刷新」
    tokenLeftMinutes: expiresAt ? Math.round((expiresAt - Date.now()) / 60000) : null,
    refreshMode: "waygate-mmcode 独占（插件只做协调刷新，不写 credential.json）"
  };
}
/** 启动 MiniMax 反代：端口被别的程序占着就报错不动它。用 process.execPath 跑入口 js（插件进程 PATH 里没有 npm 全局 bin） */
async function startMinimaxRelay() {
  const port = MMCODE_PORT;
  const owner = await portOwner(port);
  if (owner && owner.unknown) return { ok: false, port, error: "查不出端口 " + port + " 被谁占着，没动" };
  if (owner && owner.isMm) {
    setRelayIntent("minimax", true);
    return { ok: true, port, online: true, already: true };
  }
  if (owner) return { ok: false, port, error: "端口 " + port + " 被 " + (owner.name || "别的程序") + "（PID " + owner.pid + "）占着，不是 waygate-mmcode，没动它" };
  const entry = mmcodeEntry();
  if (!entry) return { ok: false, port, error: "没找到 waygate-mmcode（~/.npm 全局目录里没有 waygate-mmcode/dist/index.js），先 npm i -g waygate-mmcode" };
  const { log } = spawnNode([entry, "serve", "--port", String(port)], {}, "relay-mm-" + port, false, true);
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (await probePort(port)) {
      setRelayIntent("minimax", true);
      return { ok: true, port, online: true, already: false, log: tailLog(log, 12) };
    }
  }
  const tail = tailLog(log, 20);
  return {
    ok: false,
    port,
    online: false,
    log: tail,
    error: "MiniMax 反代起来了但 " + port + " 十秒内没在听" + (tail ? "（日志末尾：" + tail.split(/\r?\n/).pop() + "）" : "")
  };
}
/** 停掉 MiniMax 反代：只结束命令行里带 waygate-mmcode 的那个进程，别人的端口不碰 */
async function stopMinimaxRelay() {
  const port = MMCODE_PORT;
  const owner = await portOwner(port);
  if (!owner) {
    setRelayIntent("minimax", false);
    return { ok: true, port, online: false, already: true };
  }
  if (owner.unknown) return { ok: false, port, error: "查不出端口 " + port + " 上是谁，没动" };
  if (!owner.isMm) return { ok: false, port, error: "端口 " + port + " 上是 " + (owner.name || "别的程序") + "（PID " + owner.pid + "），命令行里没有 waygate-mmcode，没动它" };
  const r = await psRun("Stop-Process -Id " + owner.pid + " -Force -ErrorAction SilentlyContinue; 'ok'");
  if (!/ok/.test(r.out)) return { ok: false, port, error: (r.err || "停止进程失败").slice(0, 300) };
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    if (!(await portOwner(port))) {
      setRelayIntent("minimax", false);
      return { ok: true, port, online: false, already: false, pid: owner.pid };
    }
  }
  return { ok: false, port, error: "发了停止（PID " + owner.pid + "），但 " + port + " 还占着" };
}

// ── 反代日志与进程 ───────────────────────────────
function safeName(s: any) {
  return String(s || "x").replace(/[^\w.-]+/g, "_");
}
function shrinkLog(path: string) {
  try {
    if (statSync(path).size > LOG_MAX) writeFileSync(path, "", "utf8");
  } catch {}
}
function tailLog(path: string, lines = 60) {
  try {
    const arr = readFileSync(path, "utf8").split(/\r?\n/);
    while (arr.length && !arr[arr.length - 1].trim()) arr.pop();
    return arr.slice(-lines).join("\n");
  } catch {
    return "";
  }
}
/** mmcode 的 JS 入口（waygate-mmcode/dist/index.js）：插件进程 PATH 里没有 npm 全局 bin，只能自己找绝对路径 */
function mmcodeEntry() {
  const rel = join("node_modules", "waygate-mmcode", "dist", "index.js");
  const roots = [process.env.APPDATA ? join(String(process.env.APPDATA), "npm") : "", join(homedir(), "AppData", "Roaming", "npm")];
  for (const r of roots) {
    const p = r ? join(r, rel) : "";
    if (p && existsSync(p)) return p;
  }
  return "";
}
/** wb 的 JS 入口：直接 node 跑它，就不再经 cmd */
function wbEntry() {
  const rel = join("node_modules", "waygate-workbuddy", "dist", "index.js");
  const roots = [process.env.APPDATA ? join(String(process.env.APPDATA), "npm") : "", join(homedir(), "AppData", "Roaming", "npm")];
  for (const r of roots) {
    const p = r ? join(r, rel) : "";
    if (p && existsSync(p)) return p;
  }
  return "";
}
/**
 * 起一个 wb。压住控制台窗口，也不给它自己的控制台：
 * · windowsHide 让 cmd/node 不弹窗
 * · detach 只给反代用（detached + unref）：Windows 2026-12-28 实测 detached + windowsHide 不弹窗、conhost 不变；reload 不再把反代带走
 * · 输出直接写 data/logs/<名字>.log 的**文件句柄**，不走管道：
 *   管道在父进程退出时会断，wb 再写日志就 EPIPE 崩掉；文件句柄不依赖父进程，
 *   插件重载、宿主重启都不影响已经在跑的反代。
 */
function spawnWb(args: string[], home: string, logName: string, fresh = false, detach = false) {
  mkdirSync(LOG_DIR, { recursive: true });
  const log = join(LOG_DIR, safeName(logName) + ".log");
  if (fresh) {
    try {
      writeFileSync(log, "", "utf8");
    } catch {}
  } else {
    shrinkLog(log);
  }
  const fd = openSync(log, "a");
  const entry = wbEntry();
  const env = { ...process.env, WAYGATE_HOME: home };
  const opts: any = { windowsHide: true, stdio: ["ignore", fd, fd], env, ...(detach ? { detached: true } : {}) };
  const child = entry
    ? spawn(process.execPath, [entry, ...args], opts)
    : spawn("cmd.exe", ["/c", "wb", ...args], opts);
  if (detach) child.unref();
  child.on("error", () => {});
  try {
    closeSync(fd);
  } catch {}
  return { child, log };
}
/** 国际版的脚本就在仓库 intl/ 下，直接用 node 跑，不依赖任何外部命令 */
function intlScript(name: string) {
  return join(HERE, "intl", name);
}
function intlEnv(account: any) {
  return { WB_AUTH_FILE: String(account?.credentialPath || "") || INTL_AUTH };
}
/** 跑一个后台 node 进程（用 spawnNode 起反代/登录时不用 wb） */
function spawnNode(args: string[], env: Record<string, string>, logName: string, fresh = false, detach = false) {
  mkdirSync(LOG_DIR, { recursive: true });
  const log = join(LOG_DIR, safeName(logName) + ".log");
  if (fresh) {
    try {
      writeFileSync(log, "", "utf8");
    } catch {}
  } else {
    shrinkLog(log);
  }
  const fd = openSync(log, "a");
  const opts: any = { windowsHide: true, stdio: ["ignore", fd, fd], env: { ...process.env, ...env }, ...(detach ? { detached: true } : {}) };
  const child = spawn(process.execPath, args, opts);
  if (detach) child.unref();
  child.on("error", () => {});
  try {
    closeSync(fd);
  } catch {}
  return { child, log };
}
/** 同步等一个 node 脚本跑完（签到用） */
function runNode(args: string[], env: Record<string, string>) {
  const opts: any = { windowsHide: true, timeout: 180000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env } };
  return new Promise<{ code: number; out: string; err: string; error: string }>((resolve) => {
    execFile(process.execPath, args, opts, (error: any, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, out: String(stdout || ""), err: String(stderr || ""), error: error ? String(error.message || error) : "" });
    });
  });
}
const LOGIN_URL = /https?:\/\/[^\s"'<>]+/;

// ── 登录（多号）────────────────────────────────────
const loginRuns = new Map<string, any>();
function readLogins() {
  const all = readJson(LOGIN_FILE, {});
  return all && typeof all === "object" ? all : {};
}
function writeLogin(id: string, patch: any) {
  const all = readLogins();
  all[id] = { ...(all[id] || {}), ...patch };
  writeJson(LOGIN_FILE, all);
  return all[id];
}
/** 发起 wb login：把授权链接抓出来交给页面，进程在后台等授权 */
async function startLogin(account: any) {
  const home = String(account?.home || accountHome(account) || "");
  if (!home) return { ok: false, error: "这个号没有目录" };
  const running = loginRuns.get(account.id);
  if (running && running.child && running.child.exitCode === null) {
    return { ok: true, running: true, reuse: true, url: running.url || "" };
  }
  try {
    mkdirSync(join(home, "wb"), { recursive: true });
  } catch (e: any) {
    return { ok: false, error: "建不出目录：" + String(e?.message || e) };
  }
  const startedAt = Date.now();
  writeLogin(account.id, { id: account.id, home, startedAt, running: true, url: "", ok: null, code: null, error: "" });
  const run: any = { url: "", child: null };
  // 每次登录清空自己的日志，这样抓到的链接一定是这次的
  const intlAcc = isIntl(account);
  const started = intlAcc
    ? spawnNode([intlScript("wb-proxy.mjs"), "login"], intlEnv(account), "login-" + account.id, true)
    : spawnWb(["login"], home, "login-" + account.id, true);
  run.child = started.child;
  loginRuns.set(account.id, run);
  started.child.on("close", (code: number | null) => {
    loginRuns.delete(account.id);
    const cred = intlAcc ? String(account.credentialPath || INTL_AUTH) : join(home, "wb", "credential.json");
    let fresh = false;
    try {
      fresh = existsSync(cred) && statSync(cred).mtimeMs >= startedAt - 2000;
    } catch {}
    writeLogin(account.id, {
      running: false,
      code,
      doneAt: Date.now(),
      ok: fresh,
      error: fresh ? "" : code === 0 ? "登录进程结束了，但没写新凭证（多半是授权超时）" : "登录进程退出码 " + code
    });
  });
  // wb login 会把授权链接打进自己的日志，轮询捞它（不靠管道，插件重载也不受影响）
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const m = tailLog(started.log, 40).match(LOGIN_URL);
    if (m && m[0] !== run.url) {
      run.url = m[0];
      writeLogin(account.id, { url: m[0] });
      return { ok: true, running: started.child.exitCode === null, url: m[0], log: tailLog(started.log, 12) };
    }
    if (started.child.exitCode !== null) break;
  }
  return { ok: false, running: started.child.exitCode === null, url: run.url, error: "没从 wb login 的日志里抓到授权链接", log: tailLog(started.log, 12) };
}
// ── 其他平台登录（千问办公 / Qoder / MiniMax），复用 startLogin 的 LOGIN_FILE 与日志 ──
const MAGPIE_EXE = join("G:", "麻雀", "magpie", "magpie.exe");
function platformLoginSpec(id: string): { args: string[]; command?: string; cred: string; ttl?: number } | null {
  const npmBin = join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "npm", "node_modules");
  if (id === "qwenwork") return { args: ["plugin", "login", "qwenwork", "--no-open"], command: MAGPIE_EXE, cred: QWENWORK_AUTH_FILE };
  if (id === "qoder") return { args: [join(npmBin, "waygate-qoder", "dist", "index.js"), "login"], cred: QODER_AUTH_FILE };
  if (id === "minimax") return { args: [join(npmBin, "waygate-mmcode", "dist", "index.js"), "login"], cred: MMCODE_AUTH_FILE };
  return null;
}
async function startPlatformLogin(id: string) {
  const spec = platformLoginSpec(id);
  if (!spec) return { ok: false, error: "没这个平台：" + id };
  const running = loginRuns.get(id);
  if (running && running.child && running.child.exitCode === null) return { ok: true, running: true, reuse: true, url: running.url || "" };
  const startedAt = Date.now();
  writeLogin(id, { id, startedAt, running: true, url: "", ok: null, code: null, error: "" });
  const run: any = { url: "", child: null };
  let started: { child: any; log: string };
  try {
    if (spec.command) {
      mkdirSync(LOG_DIR, { recursive: true });
      const log = join(LOG_DIR, safeName("login-" + id) + ".log");
      writeFileSync(log, "", "utf8");
      const fd = openSync(log, "a");
      const child = spawn(spec.command, spec.args, { windowsHide: true, stdio: ["ignore", fd, fd], env: { ...process.env } });
      child.on("error", () => {});
      try { closeSync(fd); } catch {}
      started = { child, log };
    } else {
      started = spawnNode(spec.args, {}, "login-" + id, true);
    }
  } catch (e: any) {
    writeLogin(id, { running: false, doneAt: Date.now(), ok: false, error: String(e?.message || e) });
    return { ok: false, error: String(e?.message || e) };
  }
  run.child = started.child;
  loginRuns.set(id, run);
  started.child.on("close", (code: number | null) => {
    loginRuns.delete(id);
    let fresh = false;
    try { fresh = existsSync(spec.cred) && statSync(spec.cred).mtimeMs >= startedAt - 2000; } catch {}
    writeLogin(id, { running: false, code, doneAt: Date.now(), ok: fresh, error: fresh ? "" : (code === 0 ? "登录进程结束了，但没写新凭证（多半是授权超时）" : "登录进程退出码 " + code) });
    // MiniMax 重新登录写了新凭证：8788 里的 TokenManager 还攥着旧的 cached，重启它才会重读文件
    if (fresh && id === "minimax") {
      void (async () => {
        try {
          if (await probePort(MMCODE_PORT)) await stopMinimaxRelay();
          if (readRelayIntent()["minimax"] !== false) await startMinimaxRelay();
        } catch { /* 起停失败不影响登录结果 */ }
      })();
    }
  });
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    const m = tailLog(started.log, 40).match(LOGIN_URL);
    if (m && m[0] !== run.url) {
      run.url = m[0];
      writeLogin(id, { url: m[0], running: started.child.exitCode === null });
      return { ok: true, running: started.child.exitCode === null, url: m[0] };
    }
    if (started.child.exitCode !== null) break;
  }
  return { ok: false, running: started.child.exitCode === null, url: run.url, error: "没从登录日志里抓到授权链接" };
}
function platformLabels(): Record<string, string> {
  const cfg = readJson(CONFIG_FILE, {}) || {};
  return cfg.platformLabels && typeof cfg.platformLabels === "object" ? cfg.platformLabels : {};
}
function savePlatformLabel(id: string, label: string) {
  const cfg = readJson(CONFIG_FILE, {}) || {};
  const cur = cfg.platformLabels && typeof cfg.platformLabels === "object" ? cfg.platformLabels : {};
  cur[id] = label;
  cfg.platformLabels = cur;
  return writeJson(CONFIG_FILE, cfg);
}
// ── 反代意图与自愈 ───────────────────────────────
/** 用户希望每个号的反代开着还是关着（页面点过才算数，没点过默认开着） */
function readRelayIntent() {
  const j = readJson(RELAY_FILE, {});
  return j && typeof j === "object" ? j : {};
}
function setRelayIntent(id: string, on: boolean) {
  const j = readRelayIntent();
  j[id] = !!on;
  writeJson(RELAY_FILE, j);
}
let healing = false;
/**
 * 宿主重启、插件重载时，现在反代已用 detached + unref 起（2026-12-28 实测不会弹窗），
 * 不会再被带走；healRelays 留着当兜底，加载后检查端口没在听就拉起来。
 */
async function healRelays() {
  if (healing) return { healed: [] as string[], skipped: [] as string[] };
  healing = true;
  const healed: string[] = [];
  const skipped: string[] = [];
  try {
    const intent = readRelayIntent();
    const accounts = loadAccounts();
    for (let i = 0; i < accounts.length; i++) {
      const a = accounts[i];
      const want = intent[a.id] === undefined ? true : !!intent[a.id];
      if (!want || !existsSync(a.credentialPath)) continue;
      const port = portOf(a, i);
      if (await probePort(port)) {
        skipped.push(a.id + ":" + port + " 已在");
        continue;
      }
      if (await portOwner(port)) {
        skipped.push(a.id + ":" + port + " 被别人占着");
        continue;
      }
      try {
        if (isIntl(a)) {
          spawnNode([intlScript("wb-proxy.mjs"), "serve", "--port", String(port)], intlEnv(a), "relay-" + port, false, true);
        } else {
          spawnWb(["--port", String(port), "--verbose"], String(a.home || accountHome(a)), "relay-" + port, false, true);
        }
        healed.push(a.id + ":" + port);
      } catch {}
    }
    // MiniMax：默认也开着（用户点过停止才不拉）；登录态不在就跳过
    if (intent["minimax"] !== false && existsSync(MMCODE_AUTH_FILE) && mmcodeEntry()) {
      const port = MMCODE_PORT;
      if (await probePort(port)) {
        skipped.push("minimax:" + port + " 已在");
      } else if (await portOwner(port)) {
        skipped.push("minimax:" + port + " 被别人占着");
      } else {
        try {
          spawnNode([mmcodeEntry(), "serve", "--port", String(port)], {}, "relay-mm-" + port, false, true);
          healed.push("minimax:" + port);
        } catch {}
      }
    }
    return { healed, skipped };
  } finally {
    healing = false;
  }
}

/** 账号页要的全量信息：目录、端口、反代、凭证、登录进度 */
async function accountsOverview() {
  const accounts = loadAccounts();
  const logins = readLogins();
  const out: any[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const a = accounts[i];
    const port = portOf(a, i);
    const info: any = {
      id: a.id,
      label: a.label,
      home: a.home,
      credentialPath: a.credentialPath,
      port,
      hasCred: existsSync(a.credentialPath),
      removable: (a as any).removable === true,
      relayOnline: await probePort(port),
      kind: isIntl(a) ? "intl" : "cn"
    };
    if (info.hasCred) {
      try {
        const c = JSON.parse(readFileSync(a.credentialPath, "utf8"));
        info.nickname = c.nickname || "";
        info.uid = c.uid || (isIntl(a) ? jwtUid(String(c.accessToken || "")) : "");
        info.domain = c.domain || "";
        info.tokenExpiresAt = c.expiresAt ? fmtTime(c.expiresAt) : "";
        info.tokenExpiresInHours = c.expiresAt ? Math.round((c.expiresAt - Date.now()) / 3600000) : null;
      } catch {}
    }
    const lg = logins[a.id];
    if (lg) {
      info.login = { ...lg };
      if (info.login.running && !loginRuns.has(a.id)) {
        info.login.running = false;
        info.login.stale = true;
      }
    }
    info.checkin = checkinCacheFor(a.id);
    out.push(info);
  }
  return { at: Date.now(), accounts: out, platforms: await platformAccounts() };
}

/** 签到快照：{ at, byId:{ wb1:{...} }, ...号1的字段 }，老格式（整份就是一个号）也能读 */
function readCheckinStore() {
  const c = readJson(CHECKIN_FILE, null);
  if (!c || typeof c !== "object") return { at: 0, byId: {} };
  if (c.byId && typeof c.byId === "object") return { ...c, byId: c.byId };
  return { at: Number(c.at) || 0, byId: { wb1: c }, ...c };
}
function checkinCacheFor(id: string) {
  return readCheckinStore().byId[String(id)] || null;
}
async function intlCheckinStatus(account: any) {
  const cred = readJson(String(account?.credentialPath || INTL_AUTH), null) || {};
  const token = String(cred.accessToken || "");
  if (!token) throw new Error("国际版登录态里没有 accessToken");
  const uid = jwtUid(token);
  const res = await fetch(API_INTL_CHECKIN, { method: "POST", headers: headers(token, uid, "intl"), body: "{}", signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status}`);
  }
  if (!res.ok || (typeof j?.code === "number" && j.code !== 0)) throw new Error(j?.msg || `HTTP ${res.status}`);
  const d = j?.data || {};
  return {
    todayCheckedIn: !!d.today_checked_in,
    streak: Number(d.streak_days ?? 0) || 0,
    todayCredit: Number(d.daily_credit ?? 0) || 0,
    totalCredits: Number(d.total_credits ?? 0) || 0
  };
}
async function readCheckinOne(id: string, target?: any, force = false) {
  const store = readCheckinStore();
  const cached = store.byId[String(id)];
  if (!force && cached && cached.at && Date.now() - Number(cached.at) < 300000) return cached;
  const acc = target && typeof target === "object" ? target : null;
  if (acc && isIntl(acc)) {
    let snap: any;
    try {
      const s = await intlCheckinStatus(acc);
      snap = { at: Date.now(), id: String(id), ok: true, ...s, activityName: "", error: "" };
    } catch (e: any) {
      snap = { at: Date.now(), id: String(id), ok: false, todayCheckedIn: false, streak: 0, todayCredit: 0, totalCredits: 0, activityName: "", error: String(e?.message || e).slice(0, 300) };
    }
    store.byId[String(id)] = snap;
    store.at = snap.at;
    writeJson(CHECKIN_FILE, store);
    return snap;
  }
  const home = typeof target === "string" ? target : "";
  const r = home ? await runWb(["status", "--json"], home) : await runWb(["status", "--json"]);
  let data: any = null;
  try {
    data = JSON.parse((r.out || "").trim());
  } catch {}
  const snap: any = {
    at: Date.now(),
    id: String(id),
    ok: r.code === 0 && !!data,
    todayCheckedIn: !!data?.todayCheckedIn,
    streak: Number(data?.streak ?? 0) || 0,
    todayCredit: Number(data?.todayCredit ?? 0) || 0,
    totalCredits: Number(data?.totalCredits ?? 0) || 0,
    activityName: String(data?.activityName || ""),
    error: r.code === 0 && data ? "" : (r.err || r.error || "wb status 失败").slice(0, 300)
  };
  store.byId[String(id)] = snap;
  store.at = snap.at;
  if (String(id) === "wb1") Object.assign(store, snap);
  writeJson(CHECKIN_FILE, store);
  return snap;
}
async function readCheckin(force = false) {
  const list = loadAccounts();
  const first = list.find((a) => String(a.id) === "wb1") || list[0];
  return first ? readCheckinOne(String(first.id), first, force) : readCheckinOne("wb1", undefined, force);
}

let checkinRunning = false;
async function doCheckinOne(id: string) {
  const hit = loadAccounts().find((a) => String(a.id) === String(id));
  if (!hit) return { ok: false, id: String(id), error: "没这个号：" + id };
  const r = isIntl(hit)
    ? await runNode([intlScript("wb-intl-checkin.mjs")], intlEnv(hit))
    : await runWb(["checkin"], hit.home);
  const status = await readCheckinOne(hit.id, hit, true);
  return {
    ok: r.code === 0,
    id: hit.id,
    label: hit.label,
    code: r.code,
    output: (r.out || "").trim().slice(-1500),
    error: (r.err || r.error || "").trim().slice(-600),
    status
  };
}
/** id 省略 = 每个带凭证的号各签一次 */
async function doCheckin(id?: string) {
  if (checkinRunning) return { ok: false, error: "签到正在进行中，别急。" };
  checkinRunning = true;
  try {
    if (id) return await doCheckinOne(id);
    const results: any[] = [];
    for (const a of loadAccounts()) {
      if (!existsSync(a.credentialPath)) {
        results.push({ ok: false, id: a.id, label: a.label, skipped: "没凭证" });
        continue;
      }
      results.push(await doCheckinOne(a.id));
    }
    const qw = await qwenworkClaim();
    results.push({ ...qw, id: "qwenwork", label: "千问办公" });
    const qd = await qoderClaim();
    results.push({ ...qd, id: "qoder", label: "Qoder" });
    const mm = await minimaxClaim();
    results.push({ ...mm, id: "minimax", label: "MiniMax" });
    return { ok: results.some((r) => r.ok), all: true, results };
  } finally {
    checkinRunning = false;
  }
}

// ── 定时签到 ────────────────────────────────────────
function autoCheckinCfg() {
  const cfg = readJson(CONFIG_FILE, {}) || {};
  const a = cfg.autoCheckin && typeof cfg.autoCheckin === "object" ? cfg.autoCheckin : {};
  const time = /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(String(a.time || "")) ? String(a.time) : "08:00";
  return { enabled: a.enabled !== false, time };
}
function saveAutoCheckinCfg(enabled: boolean, time: string) {
  const cfg = readJson(CONFIG_FILE, {}) || {};
  cfg.autoCheckin = { enabled: !!enabled, time: /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time) ? time : "08:00" };
  writeJson(CONFIG_FILE, cfg);
  return autoCheckinCfg();
}
const dayKey = (d: Date = new Date()) => {
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
function autoCheckinLast(): any {
  const store: any = readCheckinStore();
  return store && typeof store === "object" ? (store.auto || null) : null;
}
let autoCheckinRunning = false;
/** 到点了、今天还没签过，就签一遍所有号。插件每分钟调一次。 */
async function maybeAutoCheckin() {
  if (autoCheckinRunning) return null;
  const cfg = autoCheckinCfg();
  if (!cfg.enabled) return null;
  const now = new Date();
  const today = dayKey(now);
  const last = autoCheckinLast();
  if (last && last.day === today) {
    // 今天失败过：隔 30 分钟再试一次，别每分钟敲上游
    if (last.ok !== false || Date.now() - Number(last.at || 0) < 30 * 60 * 1000) return null;
  }
  const [hh, mm] = cfg.time.split(":").map(Number);
  if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm) return null;
  // 今天已经签过的号不重复敲上游：缓存里每个号的今天都是已签，就直接记一笔跳过
  const store0: any = readCheckinStore();
  const ready = loadAccounts().filter((x: any) => existsSync(x.credentialPath));
  const qwSt = await qwenworkCheckinStatus();
  const qwDone = !qwSt || !qwSt.ok || qwSt.status === "unavailable" || !!qwSt.todayChecked;
  const qdSt: any = await qoderCheckinStatus();
  const qdDone = !qdSt || !qdSt.ok || !!qdSt.todayChecked;
  const mmSt: any = await minimaxCheckinStatus();
  const mmDone = !mmSt || !mmSt.ok || !!mmSt.todayChecked;
  const wbDone = ready.length && ready.every((x: any) => {
    const c = store0.byId[String(x.id)];
    return c && c.todayCheckedIn && c.at && dayKey(new Date(Number(c.at))) === today;
  });
  if (wbDone && qwDone && qdDone && mmDone) {
    store0.auto = { day: today, at: Date.now(), ok: true, text: "今天已经签过了，跳过" };
    writeJson(CHECKIN_FILE, store0);
    return store0.auto;
  }
  autoCheckinRunning = true;
  try {
    const r: any = await doCheckin();
    if (r && r.error && !r.results) return null; // 正在手动签，等下一分钟
    const bits: string[] = (r && r.results ? r.results : [r]).map((x: any) => {
      const who = x.label || x.id;
      if (x.skipped) return `${who} 跳过（${x.skipped}）`;
      if (x.status === "unavailable") return `${who} 签到接口未开放`;
      if (!x.ok) return `${who} 失败`;
      if (x.result === "NONE" || x.result === "none") return `${who} 没活动可领`;
      // ⚠ 未核实金额的绝不写 +N（PENDING = 上游已受理但账本里还没见到积分）
      if (x.result === "PENDING") return `${who} 回执成功、积分还在核对（稍后自动复查）`;
      if (x.result === "ALREADY_CLAIMED") {
        if (x.id === "minimax") {
          if (x.amountConfirmed && x.rewardCredits) return `${who} 今天已签过（已核对 +${x.rewardCredits}）`;
          return `${who} 已签、积分还在核对（稍后自动复查）`;
        }
        return `${who} 今天已签过`;
      }
      if (x.id === "minimax" && x.amountConfirmed === false) return `${who} 已签、积分还在核对（稍后自动复查）`;
      const got = (x.status && x.status.todayCredit ? ` +${x.status.todayCredit}` : "") || (x.rewardCredits != null && Number(x.rewardCredits) > 0 ? ` +${x.rewardCredits}` : "");
      return `${who} 已签${got}`;
    });
    const snap = { day: today, at: Date.now(), ok: !!(r && r.ok), text: bits.join("；") };
    const store: any = readCheckinStore();
    store.auto = snap;
    writeJson(CHECKIN_FILE, store);
    return snap;
  } catch (e: any) {
    const store: any = readCheckinStore();
    store.auto = { day: today, at: Date.now(), ok: false, text: "出错：" + String(e?.message || e).slice(0, 120) };
    writeJson(CHECKIN_FILE, store);
    return store.auto;
  } finally {
    autoCheckinRunning = false;
  }
}

// ── 消耗明细：按天、按模型（上游 request-usage）──────────
async function fetchUsageDay(base: string, hdrs: Record<string, string>, day: string) {
  const rows: any[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await fetch(base + "/billing/meter/get-user-request-usage", {
      method: "POST", headers: hdrs,
      body: JSON.stringify({ startTime: `${day} 00:00:00`, endTime: `${day} 23:59:59`, pageNum: page, pageSize: 500 }),
      signal: AbortSignal.timeout(20000)
    });
    const text = await res.text();
    let j: any;
    try { j = JSON.parse(text); } catch { throw new Error(`HTTP ${res.status}`); }
    if (!res.ok || (typeof j?.code === "number" && j.code !== 0)) throw new Error(j?.msg || `HTTP ${res.status}`);
    const d = j?.data || {};
    const list = Array.isArray(d.data) ? d.data : [];
    rows.push(...list);
    const total = Number(d.total) || rows.length;
    if (list.length < 500 || rows.length >= total) break;
  }
  return rows;
}
async function computeUsageAccount(account: any): Promise<any> {
  const intl = isIntl(account);
  const out: any = { id: account.id, label: account.label, kind: intl ? "intl" : "cn", ok: false, error: "", days: [], byModel: [], today: { credit: 0, requests: 0 }, week: { credit: 0, requests: 0 }, at: 0 };
  let cred: any;
  try { cred = JSON.parse(readFileSync(String(account.credentialPath || ""), "utf8")); } catch { out.error = "凭证文件读不了"; return out; }
  const token = String(cred?.accessToken || "");
  const uid = intl ? jwtUid(token) : String(cred?.uid || "");
  if (!token || !uid) { out.error = intl ? "国际版登录态缺 accessToken / uid" : "凭证缺字段"; return out; }
  out.nickname = cred.nickname || "";
  out.uid = uid;
  const base = intl ? "https://www.workbuddy.ai" : "https://copilot.tencent.com";
  const hdrs = headers(token, uid, intl ? "intl" : "cn");
  const days: any[] = [];
  const byModel = new Map<string, { credit: number; requests: number }>();
  let bad = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const key = dayKey(d);
    let rows: any[];
    try { rows = await fetchUsageDay(base, hdrs, key); }
    catch (e: any) {
      bad++;
      days.push({ date: key, credit: 0, requests: 0, error: String(e?.message || e).slice(0, 120) });
      continue;
    }
    let credit = 0;
    for (const r of rows) {
      const c = Number(r?.credit ?? 0) || 0;
      credit += c;
      const m = String(r?.model || "未知");
      const cur = byModel.get(m) || { credit: 0, requests: 0 };
      cur.credit += c;
      cur.requests++;
      byModel.set(m, cur);
    }
    days.push({ date: key, credit: round2(credit), requests: rows.length });
    if (i === 0) out.today = { credit: round2(credit), requests: rows.length };
  }
  out.days = days;
  out.week = { credit: round2(days.reduce((t, x) => t + (Number(x.credit) || 0), 0)), requests: days.reduce((t, x) => t + (Number(x.requests) || 0), 0) };
  out.byModel = [...byModel.entries()].map(([model, v]) => ({ model, credit: round2(v.credit), requests: v.requests }))
    .sort((a, b) => b.credit - a.credit || b.requests - a.requests);
  if (bad === 7) { out.error = "7 天都查不到：" + String(days[0]?.error || ""); return out; }
  out.ok = true;
  out.at = Date.now();
  return out;
}
async function usageOverview(force = false) {
  const store: any = readJson(USAGE_FILE, {}) || {};
  const list = loadAccounts();
  const out: any[] = [];
  let changed = false;
  for (const a of list) {
    const c = store[a.id];
    if (!force && c && c.at && Date.now() - Number(c.at) < USAGE_TTL) { out.push(c); continue; }
    const v = await computeUsageAccount(a);
    store[a.id] = v;
    out.push(v);
    changed = true;
  }
  const ids = new Set(list.map((a: any) => String(a.id)));
  for (const k of Object.keys(store)) if (!ids.has(k)) { delete store[k]; changed = true; }
  if (changed) writeJson(USAGE_FILE, store);
  return { at: Date.now(), ttlMs: USAGE_TTL, accounts: out, platforms: await platformUsage() };
}

function renderPage() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WorkBuddy</title>
<style>
:root{color-scheme:light dark;--accent:#3f7ad6;--warn:#b42318;--ok:#15803d;--card:#fff;--line:#e2e8f0;--bg:#f5f7fa;--fg:#1f2933;--muted:#667085;--soft:#f8fafc;--track:#eef2f6;--radius:14px;--shadow:0 1px 2px rgba(16,24,40,.05),0 8px 20px -12px rgba(16,24,40,.16)}
@media(prefers-color-scheme:dark){:root{--card:#1e2128;--line:#2c313a;--bg:#15171c;--fg:#e6e8eb;--muted:#98a2b3;--soft:#232730;--accent:#7aa7ec;--warn:#f97066;--ok:#4ade80;--track:#2a2f38;--shadow:0 1px 2px rgba(0,0,0,.45),0 8px 22px -12px rgba(0,0,0,.75)}}
*{box-sizing:border-box}
.wrap{max-width:1240px;margin:0 auto}
.tabs{display:flex;gap:6px;margin-bottom:12px}
.tabs button{padding:5px 16px;border-radius:8px 8px 0 0;background:var(--card)}
.tabs button.on{border-color:var(--accent);color:var(--accent);font-weight:600}
.rowbtns{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:10px;border-top:1px solid var(--line);padding-top:10px}
#accList{grid-template-columns:repeat(auto-fill,minmax(430px,660px))}
.accnew{display:flex;align-items:stretch;gap:0}
.pfx{font:12px/1.6 ui-monospace,Consolas,monospace;color:var(--muted);background:var(--soft);border:1px solid var(--line);border-right:0;border-radius:6px 0 0 6px;padding:4px 7px;user-select:none}
.seg{display:flex;border:1px solid var(--line);border-radius:6px;overflow:hidden}
.segbtn{border:0;border-radius:0;background:var(--soft);color:var(--muted);padding:4px 9px;font-size:12px;cursor:pointer}
.segbtn.on{background:var(--accent);color:#fff}
#accName{width:64px;padding:3px 7px;border:1px solid var(--line);border-radius:0 6px 6px 0;background:var(--soft);color:var(--fg);font:inherit;font-size:13px;text-align:center}
#accName:focus{outline:2px solid color-mix(in srgb,var(--accent) 40%,transparent);outline-offset:-1px}
.acc-hint{display:flex;gap:10px;flex-wrap:wrap;align-items:baseline;margin:-4px 0 12px 2px;min-height:18px}
#accMsg{font-size:12px;color:var(--fg)}
#accMsg.err{color:var(--warn)} #accMsg.ok{color:var(--ok)}
pre.log{margin:8px 0 0;padding:8px 10px;background:var(--soft);border:1px solid var(--line);border-radius:8px;font:12px/1.45 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-all;max-height:260px;overflow:auto;color:var(--muted)}
.ok{color:var(--ok);font-size:12px;margin-top:2px}
body{margin:0;padding:16px 18px 28px;font:14px/1.55 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--fg)}
.top{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;padding:10px 12px;background:var(--card);border:1px solid var(--line);border-radius:10px}
button{padding:5px 12px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer;font:inherit;font-size:13px}
button:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}
.btn-primary{background:var(--accent);color:#fff;border-color:var(--accent)}
.btn-primary:hover:not(:disabled){background:var(--accent);color:#fff;border-color:var(--accent)}
button:disabled{opacity:.55;cursor:default}
.thr{display:flex;align-items:center;gap:5px;color:var(--muted);font-size:12px}
.thr input{width:66px;padding:3px 6px;border:1px solid var(--line);border-radius:6px;background:var(--soft);color:var(--fg);font:inherit;font-size:12px}
.grow{flex:1}
.tools{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.vsep{width:1px;height:20px;background:var(--line);flex:0 0 auto}
.stamp.ci{padding:1px 9px;border:1px solid var(--line);border-radius:999px;white-space:nowrap}
.stamp{color:var(--muted);font-size:12px}
.banner{border:1px solid var(--warn);color:var(--warn);border-radius:8px;padding:8px 12px;margin-bottom:12px;font-size:13px;display:none;background:color-mix(in srgb,var(--warn) 7%,transparent)}
.summary{display:flex;gap:18px;flex-wrap:wrap;align-items:baseline;padding:10px 14px;margin-bottom:14px;background:var(--card);border:1px solid var(--line);border-radius:10px;font-size:13px;color:var(--muted)}
.summary b{color:var(--fg);font-size:15px}
.summary .up{color:var(--ok)} .summary .down{color:var(--warn)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(430px,1fr));gap:16px;align-items:start}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.card.low{border-color:var(--warn)}
.head{display:flex;align-items:center;gap:8px;margin-bottom:2px}
.name{font-weight:600;font-size:15px}
.sub{font-size:12px;color:var(--muted)}
.pill{margin-left:auto;font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}
.pill.on{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 45%,transparent)}
.pill.off{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 45%,transparent)}
button.pill.link{background:transparent;cursor:pointer}
button.danger{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 45%,var(--line))}
button.danger:hover{border-color:var(--warn)}
button.danger.arming{color:#fff;background:var(--warn);border-color:var(--warn)}
button.arming{color:var(--warn);border-color:var(--warn);background:color-mix(in srgb,var(--warn) 12%,transparent)}
#stopAll.arming{border-color:var(--warn);color:var(--warn)}
button:disabled{opacity:.45;cursor:not-allowed}
button.pill.link:hover{border-color:var(--accent);color:var(--accent)}
.big{font-size:26px;font-weight:700;margin:4px 0 0;line-height:1.2;font-variant-numeric:tabular-nums}
.big small{font-size:13px;font-weight:400;color:var(--muted);margin-left:4px}
.muted{color:var(--muted);font-size:12px}
.spark{margin:10px 0 4px;color:var(--accent)}
.spark svg{display:block;width:100%;height:44px}
.pkgs{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:6px;margin-top:10px;max-height:120px;overflow:auto;padding-right:2px}
.pkgs::-webkit-scrollbar{width:6px}
.pkgs::-webkit-scrollbar-thumb{background:var(--line);border-radius:999px}
.pkg{background:var(--soft);border:1px solid transparent;border-radius:8px;padding:7px 9px;min-width:0}
.pkg.soon{border-color:color-mix(in srgb,var(--warn) 40%,transparent)}
.pkg .r1{display:flex;align-items:flex-start;gap:6px}
.pkg .n{font-size:12px;flex:1;min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.35;min-height:2.7em;word-break:break-word}
.pkg .v{font-size:12px;white-space:nowrap;padding-top:1px}
.pkg .v b{font-size:13px}
.bar{height:4px;border-radius:999px;background:var(--track);margin:5px 0 4px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--accent);border-radius:999px}
.pkg.soon .bar i{background:var(--warn)}
.pkg .m{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.err{color:var(--warn);font-size:12px}
.low{color:var(--warn);font-size:12px;font-weight:600;margin-top:2px}
.empty{color:var(--muted);font-size:12px;margin-top:10px}
#viewModels .card{grid-column:1/-1}
.mdl .head{flex-wrap:wrap;align-items:baseline}
.mdl .head button{margin-left:auto}
.mlist{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:6px;margin-top:10px}
.mrow{display:flex;align-items:center;gap:6px;background:var(--soft);border:1px solid transparent;border-radius:8px;padding:5px 8px;font-size:12px}
.mrow.no{opacity:.55}
.mrow .mn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mrow .mn em{font-style:normal;font-size:10px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:0 5px;margin-left:4px}
.mrow .mx{font-size:11px;color:var(--muted);white-space:nowrap}
.mrow .mk{font-size:11px;white-space:nowrap}
.mrow .mk.ok{color:var(--ok)}
.mrow .mk.no{color:var(--warn)}
.mrow .mk.unk{color:var(--muted)}
.uchart{display:flex;align-items:flex-end;gap:6px;height:44px;margin:8px 0 2px}
.ubar{flex:1;display:flex;align-items:flex-end;height:44px;background:var(--track);border-radius:4px;overflow:hidden}
.ubar i{display:block;width:100%;background:var(--accent);border-radius:4px}
.udays{display:flex;gap:6px}
.udays span{flex:1;text-align:center;font-size:10px;color:var(--muted)}
.urow{display:flex;align-items:center;gap:8px;font-size:12px;margin-top:5px}
.urow .un{width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.urow .ub{flex:1;height:6px;background:var(--track);border-radius:999px;overflow:hidden}
.urow .ub i{display:block;height:100%;background:var(--accent);border-radius:999px}
.urow .uv{width:130px;text-align:right;color:var(--muted);white-space:nowrap}
/* ==== 积分页视觉重排（作用域 #viewCredits，其它页签不受影响）==== */
#viewCredits .ctop{border-radius:var(--radius);box-shadow:var(--shadow);padding:10px 14px;gap:10px}
#viewCredits .ctop.sub{padding:8px 14px;margin-top:8px;background:var(--soft);box-shadow:none}
#viewCredits .banner{border-radius:10px;border-left-width:3px;padding:10px 14px;line-height:1.6}
#viewCredits .summary{display:flex;flex-wrap:wrap;gap:8px;align-items:stretch;padding:10px;margin-bottom:14px;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);font-size:13px;color:var(--muted)}
#viewCredits .summary .sitem{display:flex;flex-direction:column;gap:3px;flex:1 1 auto;min-width:0;padding:7px 12px;background:var(--soft);border:1px solid color-mix(in srgb,var(--line) 65%,transparent);border-radius:10px}
#viewCredits .summary .sl{font-size:11px;line-height:1.25;color:var(--muted)}
#viewCredits .summary .sv{font-size:15px;font-weight:700;line-height:1.3;color:var(--fg);font-variant-numeric:tabular-nums;word-break:break-word}
#viewCredits .summary .sv.sm{font-size:13px;font-weight:600}
#viewCredits .summary .sv .up{color:var(--ok)}
#viewCredits .summary .sv .down{color:var(--warn)}
#viewCredits .grid{grid-template-columns:repeat(auto-fit,minmax(430px,1fr));gap:16px;align-items:start}
#viewCredits .grid>*{min-width:0}
#viewCredits .card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px;box-shadow:var(--shadow)}
#viewCredits .card.low{border-color:color-mix(in srgb,var(--warn) 55%,var(--line));background:color-mix(in srgb,var(--warn) 4%,var(--card))}
#viewCredits .card.muted{background:var(--soft);border-style:dashed;box-shadow:none;text-align:center;padding:22px 16px;font-size:13px}
#viewCredits .card.err{border-color:color-mix(in srgb,var(--warn) 55%,var(--line));background:color-mix(in srgb,var(--warn) 6%,var(--card));box-shadow:none;color:var(--warn);font-size:13px;padding:16px 18px}
#viewCredits .head{align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:9px;margin-bottom:11px;border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent)}
#viewCredits .name{font-weight:600;font-size:15px}
#viewCredits .pill{font-size:11px;font-weight:600;padding:2px 9px;border-radius:999px}
#viewCredits .cbal{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
#viewCredits .big{margin:0;font-size:25px;font-weight:700;line-height:1.15;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
#viewCredits .big small{font-size:12px;font-weight:400;color:var(--muted);margin-left:5px;letter-spacing:0}
#viewCredits .cbal .low{margin-top:0}
#viewCredits .cmeta{margin-top:3px;line-height:1.5}
#viewCredits .err{margin-top:4px;line-height:1.55}
#viewCredits .spark{margin:12px 0 2px}
#viewCredits .spark .muted{font-size:12px}
#viewCredits .spark svg+.muted{margin-top:4px}
#viewCredits .spark .up{color:var(--ok)}
#viewCredits .spark .down{color:var(--warn)}
#viewCredits .pkgs{grid-template-columns:repeat(auto-fill,minmax(min(170px,100%),1fr));gap:8px;margin-top:12px;max-height:136px;padding-right:2px}
#viewCredits .pkgs .empty{grid-column:1/-1;margin-top:2px}
#viewCredits .pkg{background:var(--soft);border:1px solid color-mix(in srgb,var(--line) 55%,transparent);border-radius:10px;padding:8px 10px}
#viewCredits .bar{height:5px;margin:6px 0 5px}
#viewCredits .pkg .v b{font-size:13px;font-weight:700;font-variant-numeric:tabular-nums}
#viewCredits .rowbtns{margin-top:12px;padding-top:10px;border-top:1px dashed var(--line)}
#viewCredits #platforms .card{border-left:3px solid color-mix(in srgb,var(--accent) 65%,var(--line));background:linear-gradient(180deg,color-mix(in srgb,var(--accent) 5%,var(--card)),var(--card) 66px)}
#viewCredits #platforms .card.low{border-left-color:color-mix(in srgb,var(--warn) 65%,var(--line))}
#viewCredits #platforms .head{border-bottom-style:dashed;border-bottom-color:color-mix(in srgb,var(--accent) 28%,var(--line))}
/* ==== 消耗页视觉重排（作用域 #viewUsage，与积分页同一套语言）==== */
#viewUsage .top{border-radius:var(--radius);box-shadow:var(--shadow);padding:10px 14px;gap:10px}
#viewUsage .grid{display:block}
#viewUsage .ugrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(430px,1fr));gap:16px;align-items:stretch}
#viewUsage .ugrid>*{min-width:0}
#viewUsage .ugrid.plat{grid-template-columns:1fr;gap:12px}
#viewUsage .usum{display:flex;flex-wrap:wrap;gap:8px;align-items:stretch;padding:10px;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);font-size:13px;color:var(--muted)}
#viewUsage .usum .sitem{display:flex;flex-direction:column;gap:3px;flex:1 1 auto;min-width:0;padding:7px 12px;background:var(--soft);border:1px solid color-mix(in srgb,var(--line) 65%,transparent);border-radius:10px}
#viewUsage .usum .sl{font-size:11px;line-height:1.25;color:var(--muted)}
#viewUsage .usum .sv{font-size:15px;font-weight:700;line-height:1.3;color:var(--fg);font-variant-numeric:tabular-nums;word-break:break-word}
#viewUsage .usec{display:flex;align-items:center;gap:10px;margin:18px 0 10px;font-size:12px;font-weight:600;color:var(--muted)}
#viewUsage .usum+.usec{margin-top:14px}
#viewUsage .usec::after{content:'';flex:1;height:1px;background:var(--line)}
#viewUsage .card{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px;box-shadow:var(--shadow)}
#viewUsage .ugrid>.card{height:100%}
#viewUsage .ugrid>.card>.ufoot{margin-top:auto}
#viewUsage .card.muted{background:var(--soft);border-style:dashed;box-shadow:none;text-align:center;padding:22px 16px;font-size:13px}
#viewUsage .card.err{border-color:color-mix(in srgb,var(--warn) 55%,var(--line));background:color-mix(in srgb,var(--warn) 6%,var(--card));box-shadow:none;color:var(--warn);font-size:13px;padding:16px 18px}
#viewUsage .head{align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:9px;margin-bottom:11px;border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent)}
#viewUsage .name{font-weight:600;font-size:15px}
#viewUsage .pill{font-size:11px;font-weight:600;padding:2px 9px;border-radius:999px}
#viewUsage .big{margin:0;font-size:25px;font-weight:700;line-height:1.15;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
#viewUsage .big small{font-size:12px;font-weight:400;color:var(--muted);margin-left:5px;letter-spacing:0}
#viewUsage .cmeta{margin-top:3px;line-height:1.5}
#viewUsage .ufoot{margin-top:10px;padding-top:9px;border-top:1px dashed var(--line)}
#viewUsage .err{margin-top:4px;line-height:1.55}
#viewUsage .usub{margin:14px 0 6px;font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--muted)}
#viewUsage .ulist{max-height:220px;overflow:auto;padding-right:2px}
#viewUsage .uplt{display:flex;gap:16px;align-items:stretch}
#viewUsage .uplt-main{flex:0 0 180px;min-width:0;display:flex;flex-direction:column;justify-content:center}
#viewUsage .uplt-side{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;justify-content:center}
#viewUsage .uplt-side .usub{margin-top:0}
#viewUsage .uplt .ulist{max-height:104px}
#viewUsage .ulist::-webkit-scrollbar{width:6px}
#viewUsage .ulist::-webkit-scrollbar-thumb{background:var(--line);border-radius:999px}
#viewUsage .uchart{display:flex;align-items:flex-end;gap:6px;height:56px;margin:10px 0 4px;padding:6px 8px;background:var(--soft);border:1px solid color-mix(in srgb,var(--line) 55%,transparent);border-radius:10px}
#viewUsage .ubar{flex:1;display:flex;align-items:flex-end;height:44px;background:color-mix(in srgb,var(--track) 70%,transparent);border-radius:5px;overflow:hidden}
#viewUsage .ubar i{display:block;width:100%;background:var(--accent);border-radius:5px}
#viewUsage .udays{display:flex;gap:6px;padding:0 8px}
#viewUsage .udays span{flex:1;text-align:center;font-size:10px;color:var(--muted);font-variant-numeric:tabular-nums}
#viewUsage .urow{display:flex;align-items:center;gap:10px;font-size:12px;margin-top:5px;padding:6px 8px;background:var(--soft);border:1px solid color-mix(in srgb,var(--line) 45%,transparent);border-radius:8px}
#viewUsage .urow .un{flex:1 1 auto;width:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg)}
#viewUsage .urow .ub{flex:0 0 84px;width:auto;height:6px;background:var(--track);border-radius:999px;overflow:hidden}
#viewUsage .urow .ub i{display:block;height:100%;background:var(--accent);border-radius:999px}
#viewUsage .urow .uv{flex:0 0 auto;width:auto;min-width:96px;text-align:right;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}
#viewUsage .urow .uv b{color:var(--fg);font-weight:700}
#viewUsage .urow.z{opacity:.55}
#viewUsage .urow.z .ub i{background:var(--muted)}
#viewUsage .uzero{margin-top:8px}
#viewUsage .uzero summary{cursor:pointer;font-size:11px;color:var(--muted);padding:4px 2px;user-select:none}
#viewUsage .uzero summary:hover{color:var(--accent)}
#viewUsage .uonly{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;padding:10px 12px;background:var(--soft);border:1px solid color-mix(in srgb,var(--line) 55%,transparent);border-radius:10px}
#viewUsage .uonly .ul{font-size:11px;color:var(--muted)}
#viewUsage .uonly .uv2{font-size:17px;font-weight:700;color:var(--fg);font-variant-numeric:tabular-nums}
#viewUsage .empty{margin-top:6px}
/* ==== 模型页视觉重排（作用域 #viewModels，与积分/消耗页同一套语言）==== */
#viewModels .top{border-radius:var(--radius);box-shadow:var(--shadow);padding:10px 14px;gap:10px}
#viewModels .mnote{margin:0 0 12px 2px;line-height:1.6;color:var(--muted);font-size:12px}
#viewModels .grid{grid-template-columns:repeat(auto-fit,minmax(430px,1fr));gap:16px;align-items:start}
#viewModels .grid>*{min-width:0}
#viewModels .card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px;box-shadow:var(--shadow)}
#viewModels .card.muted{background:var(--soft);border-style:dashed;box-shadow:none;text-align:center;padding:22px 16px;font-size:13px}
#viewModels .card.err{border-color:color-mix(in srgb,var(--warn) 55%,var(--line));background:color-mix(in srgb,var(--warn) 6%,var(--card));box-shadow:none;color:var(--warn);font-size:13px;padding:16px 18px}
#viewModels .head{align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:9px;margin-bottom:11px;border-bottom:1px solid color-mix(in srgb,var(--line) 70%,transparent)}
#viewModels .name{font-weight:600;font-size:15px}
#viewModels .sub{font-size:12px;color:var(--muted)}
#viewModels .mdl .head{align-items:center;flex-wrap:wrap;margin-bottom:11px}
#viewModels .mdl .head button{margin-left:auto}
#viewModels .mhint{flex:0 0 auto;font-size:11px;font-weight:600;padding:2px 9px;border-radius:999px;border:1px solid color-mix(in srgb,var(--warn) 45%,transparent);color:var(--warn)}
#viewModels .merr{margin:0 0 10px;padding:8px 12px;font-size:12px;line-height:1.55;color:var(--warn);background:color-mix(in srgb,var(--warn) 6%,var(--card));border:1px solid color-mix(in srgb,var(--warn) 28%,var(--line));border-radius:10px}
#viewModels .merr.plain{color:var(--muted);background:var(--soft);border-color:color-mix(in srgb,var(--line) 60%,transparent)}
#viewModels details.mraw{margin-top:8px;font-size:11px;color:var(--muted)}
#viewModels details.mraw summary{cursor:pointer;user-select:none;color:var(--muted)}
#viewModels details.mraw summary:hover{color:var(--accent)}
#viewModels details.mraw pre{margin:6px 0 0;padding:8px 10px;background:var(--soft);border:1px solid var(--line);border-radius:8px;font:11px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-all;max-height:150px;overflow:auto;color:var(--muted)}
#viewModels .mlist{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:6px;margin-top:10px}
@media(max-width:760px){#viewModels .mlist{grid-template-columns:1fr}}
#viewModels .mrow{display:flex;align-items:center;gap:10px;background:var(--soft);border:1px solid color-mix(in srgb,var(--line) 45%,transparent);border-radius:8px;padding:6px 10px;font-size:12px}
#viewModels .mrow.no{opacity:.62}
#viewModels .mrow .mn{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg)}
#viewModels .mrow .mn em{font-style:normal;font-size:10px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:0 5px;margin-left:4px}
#viewModels .mrow .mx{flex:0 0 auto;min-width:44px;text-align:right;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
#viewModels .mrow .mk{flex:0 0 auto;min-width:56px;text-align:center;font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;border:1px solid var(--line)}
#viewModels .mrow .mk.ok{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 45%,transparent);background:color-mix(in srgb,var(--ok) 8%,transparent)}
#viewModels .mrow .mk.no{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 40%,transparent)}
#viewModels .mrow .mk.unk{color:var(--muted)}
#viewModels .mstat{flex:0 0 auto;font-size:11px;font-weight:600;color:var(--muted);font-variant-numeric:tabular-nums}
#viewModels .empty{margin-top:6px}
#viewModels .usec{grid-column:1/-1;display:flex;align-items:center;gap:10px;margin:2px 0 -4px;font-size:12px;font-weight:600;color:var(--muted)}
#viewModels .usec::after{content:'';flex:1;height:1px;background:var(--line)}
@media(max-width:760px){
  #viewModels .grid{grid-template-columns:1fr}
  #viewModels .card{padding:14px}
  #viewModels .mrow{gap:8px;padding:6px 8px}
  #viewModels .mrow .mk{min-width:48px}
}
@media(max-width:760px){
  #viewUsage .ugrid{grid-template-columns:1fr}
  #viewUsage .uplt{flex-direction:column;gap:10px}
  #viewUsage .uplt-main{flex:0 0 auto}
  #viewUsage .uplt .ulist{max-height:150px}
  #viewUsage .card{padding:14px}
  #viewUsage .usum{gap:6px;padding:8px}
  #viewUsage .usum .sitem{flex:1 1 calc(50% - 6px);padding:6px 10px}
  #viewUsage .big{font-size:23px}
  #viewUsage .urow{gap:8px;padding:6px}
  #viewUsage .urow .ub{flex:0 0 48px}
  #viewUsage .urow .uv{min-width:0}
}
@media(max-width:760px){
  #viewCredits .grid{grid-template-columns:1fr}
  #viewCredits .card{padding:14px}
  #viewCredits .summary{gap:6px;padding:8px}
  #viewCredits .summary .sitem{flex:1 1 calc(50% - 6px);padding:6px 10px}
  #viewCredits .pkgs{grid-template-columns:1fr}
  #viewCredits .big{font-size:23px}
}
@media(max-width:760px){.grid{grid-template-columns:1fr}#accList{grid-template-columns:1fr}.urow .un{width:110px}.urow .uv{width:92px}.mlist{grid-template-columns:1fr}}
</style></head><body>
<div class="wrap">
<div class="tabs"><button data-tab="credits" class="on">积分</button><button data-tab="accounts">账号</button><button data-tab="models">模型</button><button data-tab="usage">消耗</button><a class="tab link" data-wl-hash="plugin:buddy-credits%2Fsubagent" href="/#plugin:buddy-credits%2Fsubagent" target="_top" style="text-decoration:none;display:inline-flex;align-items:center">子代理 →</a></div>
<div id="viewCredits">
<div class="top ctop">
  <span class="tools"><button id="refresh" class="btn-primary">刷新</button><button id="checkin" class="btn-primary">签到（全部）</button></span>
  <span class="vsep"></span>
  <span class="tools"><button id="startAll">启动反代</button><button id="stopAll">停止反代</button></span>
  <span id="ciStamp" class="stamp ci"></span>
  <span class="grow"></span>
  <span class="thr">提醒线 <input id="thr" type="number" min="0" step="50" title="总分低于这个数就在页面上变红"> 分 <button id="thrSave">存</button></span>
  <span class="vsep"></span>
  <span id="stamp" class="stamp"></span>
</div>
<div class="top ctop sub">
  <span class="thr"><label><input type="checkbox" id="autoOn"> 自动签到</label> 每天 <input id="autoTime" type="time" step="60" style="width:96px"> <button id="autoSave">存</button></span>
  <span id="autoStamp" class="stamp"></span>
  <span class="grow"></span>
</div>
<div id="banner" class="banner"></div>
<div id="summary" class="summary"></div>
<div id="platforms" class="grid" style="margin-bottom:14px"></div>
<div id="list" class="grid">加载中…</div>
</div>
<div id="viewAccounts" style="display:none">
<div class="top">
  <span class="muted">新增账号</span>
  <span class="seg"><button id="accTypeCn" class="segbtn on" type="button">国内版</button><button id="accTypeIntl" class="segbtn" type="button">国际版</button></span>
  <span class="accnew"><span class="pfx" id="accPfx">.waygate</span><input id="accName" placeholder="3" inputmode="numeric" title="只填数字：3 会建成 .waygate3"></span>
  <button id="accAdd">建目录</button>
  <span class="grow"></span>
  <button id="accRefresh">刷新</button>
  <span id="accStamp" class="stamp"></span>
</div>
<div class="acc-hint">
  <span id="accMsg"></span>
  <span class="muted">只填数字：国内版 3 就是 .waygate3，国际版 2 就是 .wb-proxy2；号 1 是主目录，不用建。</span>
</div>
<div class="muted" style="margin-bottom:10px">建目录 → 点卡片上的「登录」→ 浏览器里登完就自动回来。国内版反代端口按号序排 8786、8787…；国际版从 8377 起顺排。凭证由各自的登录进程写回该号目录。</div>
<div id="accList" class="grid"></div>
</div>
<div id="viewModels" style="display:none">
<div class="top">
  <span class="muted">每个号能选哪些模型 · 倍率（x = 每次调用扣多少倍积分）</span>
  <span class="grow"></span>
  <span id="mdlStamp" class="stamp"></span>
  <button id="mdlRefresh">刷新清单</button>
</div>
<div class="muted mnote">国内版：清单由上游按账号返回，列出来就是能选的。国际版：wb-proxy 里是一张静态表，得对每个模型发一次最小请求问上游，才知道能不能选（点卡片上的「探测可用性」）。</div>
<div id="mdlList" class="grid">加载中…</div>
</div>
<div id="viewUsage" style="display:none">
<div class="top">
  <span class="muted">按天、按模型的积分消耗（上游 request-usage，缓存 2 分钟；刷新会真去上游翻 7 天）</span>
  <span class="grow"></span>
  <span id="useStamp" class="stamp"></span>
  <button id="useRefresh">刷新</button>
</div>
<div id="useList" class="grid">加载中…</div>
</div>
<script>
// 页签里跳去别的插件页（「子代理 →」）必须改顶层控制台的 hash：
// 相对 href="#" 在 iframe 里会按 iframe 自己的 URL 解析，结果只是本页原地打个 hash，跳不过去。
// 宿主有两种外壳：旧版 /#...，新版 /new#...。document.referrer 是浏览器给 iframe 自带的上层地址，
// 拿它判断外壳；不读宿主 DOM、不碰宿主全局变量，拿不到就退回 "/"。
const WL_HOME = (() => { try { return new URL(document.referrer).pathname.replace(/[/]+$/, "") === "/new" ? "/new" : "/"; } catch { return "/"; } })();
function syncWlLinks() {
  document.querySelectorAll('a[data-wl-hash]').forEach((a) => {
    a.setAttribute('href', WL_HOME + '#' + a.getAttribute('data-wl-hash'));
  });
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const rnd = (n) => Math.round(Number(n) * 100) / 100;
const fmt = (n) => Number(n) >= 10000 ? (Math.round(Number(n) / 100) / 100) + ' 万' : String(rnd(n));
// j.platforms 有两种形态：数组（models/usage/accounts 接口）或带 accounts 的对象
function platList(p){ return Array.isArray(p) ? p : (p && Array.isArray(p.accounts) ? p.accounts : []); }
// 稳定排序：rank 小的排前面，同 rank 保持原来的相对顺序
function stableSort(list, rank){
  return (list || []).map((v, i) => ({ v, i })).sort((a, b) => (rank(a.v) - rank(b.v)) || (a.i - b.i)).map((x) => x.v);
}
function delta(n){
  const v = rnd(n);
  if (!v) return { text: '±0', cls: '' };
  if (v > 0) return { text: '−' + v, cls: 'down' };
  return { text: '+' + rnd(-v), cls: 'up' };
}
function spark(samples){
  const pts = (samples || []).filter((s) => typeof s.total === 'number' && Number.isFinite(Number(s.t)));
  if (pts.length < 2) return '<div class="spark"><div class="muted" style="line-height:44px">采样还不够，过一会儿再刷新就能看到走势。</div></div>';
  const w = 300, h = 44, pad = 3;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
  let lo = Math.min(...pts.map((p) => p.total)), hi = Math.max(...pts.map((p) => p.total));
  if (hi === lo) { hi = lo + 1; lo = lo - 1; }
  const span = hi - lo;
  const x = (t) => ((t - t0) / Math.max(1, t1 - t0) * w).toFixed(1);
  const y = (v) => (h - pad - (v - lo) / span * (h - pad * 2)).toFixed(1);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + x(p.t) + ' ' + y(p.total)).join(' ');
  const area = line + ' L' + x(t1) + ' ' + h + ' L' + x(t0) + ' ' + h + ' Z';
  const first = pts[0].total, last = pts[pts.length - 1].total;
  const d = delta(first - last);
  const hours = Math.max(0, Math.round((t1 - t0) / 3600000));
  const span2 = hours >= 24 ? (Math.round(hours / 24 * 10) / 10) + ' 天' : Math.max(1, hours) + ' 小时';
  return '<div class="spark"><svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">'
    + '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'
    + '<path d="' + area + '" fill="url(#g)"/>'
    + '<path d="' + line + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>'
    + '<div class="muted">近 ' + span2 + '：<span class="' + d.cls + '">' + d.text + '</span> 分（' + rnd(first) + ' → ' + rnd(last) + '）</div></div>';
}
function pkgHtml(p){
  const soon = typeof p.daysLeft === 'number' && p.daysLeft <= 7;
  const pct = Math.max(2, Math.min(100, Math.round((Number(p.share) || 0) * 100)));
  const due = typeof p.daysLeft === 'number' ? (p.daysLeft <= 0 ? '已到期' : '剩 ' + p.daysLeft + ' 天') : '到期未知';
  const short = String(p.name || '').replace('Buddy AI', '').trim() || p.name;
  return '<div class="pkg' + (soon ? ' soon' : '') + '" title="' + esc(p.name) + '">'
    + '<div class="r1"><span class="n">' + esc(short) + '</span><span class="v"><b>' + esc(p.remain) + '</b> 分</span></div>'
    + '<div class="bar"><i style="width:' + pct + '%"></i></div>'
    + '<div class="m">' + esc(p.expireAt || '未知') + ' · ' + esc(due) + '</div></div>';
}
function card(a, threshold){
  const title = esc(a.nickname || (a.kind === 'intl' && a.uid ? '国际版 ' + String(a.uid).slice(0, 8) : a.label));
  const sub = (a.nickname && a.nickname !== a.label ? '<span class="sub">' + esc(a.label) + '</span>' : '')
    + (a.kind === 'intl' ? '<span class="sub">海外版</span>' : '');
  const relay = '<button class="pill link ' + (a.relayOnline ? 'on' : 'off') + '" data-relay="' + (a.relayOnline ? 'stop' : 'start') + '" data-id="' + esc(a.id) + '" title="' + (a.relayOnline ? '停掉这个号的 wb 反代' : '启动这个号的 wb 反代') + '">反代 ' + esc(a.port) + (a.relayOnline ? ' 在线' : ' 离线') + '</button>';
  if (!a.loggedIn) return '<div class="card acct low"><div class="head"><span class="name">' + title + '</span>' + sub + relay + '</div><div class="err">' + esc(a.error || '未登录') + '</div></div>';
  const low = typeof a.total === 'number' && a.total < threshold;
  const pkgs = (a.packages || []).map(pkgHtml).join('') || '<div class="empty">这个号当下没有剩余积分包。</div>';
  return '<div class="card acct' + (low ? ' low' : '') + '">'
    + '<div class="head"><span class="name">' + title + '</span>' + sub + relay + '</div>'
    + (a.error ? '<div class="err">' + esc(a.error) + '</div>' : '')
    + '<div class="cbal"><div class="big">' + fmt(a.total ?? 0) + '<small>可用积分</small></div>'
    + (low ? '<div class="low">低于提醒线 ' + threshold + ' 分</div>' : '') + '</div>'
    + '<div class="muted cmeta">登录态到期：' + esc(a.tokenExpiresAt || '未知') + (a.tokenExpiresInHours != null ? '（剩 ' + a.tokenExpiresInHours + ' 小时）' : '') + '</div>'
    + spark(a.samples)
    + '<div class="pkgs">' + pkgs + '</div></div>';
}
function summaryHtml(s){
  if (!s) return '';
  const t = delta(s.todayUsage), w = delta(s.weekUsage);
  const item = (label, value) => '<div class="sitem"><span class="sl">' + label + '</span><b class="sv">' + value + '</b></div>';
  const parts = [item('合计', fmt(s.grandTotal != null ? s.grandTotal : s.total) + ' 分')];
  if (s.platforms && s.platforms.length) {
    parts.push('<div class="sitem"><span class="sl">含</span><b class="sv sm">' + s.platforms.map((p) => esc(p.name) + ' ' + fmt(p.remaining)).join(' · ') + '</b></div>');
  }
  parts.push(item('账号', s.loggedIn + ' 个号 · ' + s.pkgCount + ' 个积分包'),
    item('今日', '<span class="' + t.cls + '">' + t.text + '</span>'),
    item('近 7 天', '<span class="' + w.cls + '">' + w.text + '</span>'));
  if (s.expireSoonCount) parts.push(item('7 天内到期', '<span class="down">' + fmt(s.expireSoonPoints) + '</span> 分（' + s.expireSoonCount + ' 个包）'));
  return parts.join('');
}
function barHtml(remaining, total) {
  if (remaining == null || total == null || !(total > 0)) return '';
  const pct = Math.max(0, Math.min(100, Math.round((Number(remaining) / Number(total)) * 100)));
  return '<div class="bar" title="还剩 ' + pct + '%"><i style="width:' + pct + '%"></i></div>';
}
function platformCard(o) {
  const pill = o.pill ? '<span class="pill ' + (o.pillOn ? 'on' : 'off') + '">' + esc(o.pill) + '</span>' : '';
  const pkgs = (o.packages || []).map(pkgHtml).join('') || (o.emptyPkgs ? '<div class="empty">' + esc(o.emptyPkgs) + '</div>' : '');
  return '<div class="card' + (o.low ? ' low' : '') + '">'
    + '<div class="head"><span class="name">' + esc(o.name) + '</span><span class="sub">' + esc(o.sub || '') + '</span>' + pill + '</div>'
    + '<div class="cbal"><div class="big">' + esc(o.remaining) + '<small>可用积分</small></div></div>'
    + (o.lines || []).filter(Boolean).map((l) => '<div class="muted cmeta">' + l + '</div>').join('')
    + (pkgs ? '<div class="pkgs">' + pkgs + '</div>' : '')
    + (o.foot || '')
    + '</div>';
}
function qwenworkHtml(q, tk, run){
  if (!q) return '';
  if (!q.ok) return '<div class="card low"><div class="head"><span class="name">千问办公</span><span class="sub">QwenWork</span></div><div class="err">' + esc(q.error || '读不到') + '</div></div>';
  const ci = q.checkin || {};
  const st = ci.ok ? (ci.todayChecked ? '今日已签' : '今日未签') : (ci.status === 'unavailable' ? '签到接口未开放' : '签到状态读不到');
  const refresh = q.refreshAt ? new Date(q.refreshAt).toLocaleString() : '未知';
  const qw = (q.remaining != null) ? fmt(q.remaining) : '—';
  const tokExp = q.tokenExpiresAt ? new Date(q.tokenExpiresAt).toLocaleString() : '';
  const tokHours = q.tokenExpiresAt ? Math.round((q.tokenExpiresAt - Date.now()) / 3600000) : null;
  const packages = q.remaining != null ? [{
    name: (q.plan || '千问办公') + ' 积分包', remain: qw, share: 1, expireAt: refresh, daysLeft: q.refreshAt ? Math.max(0, Math.ceil((new Date(q.refreshAt).getTime() - Date.now()) / 86400000)) : null
  }] : [];
  const useTask = tk && tk.ok && tk.limit != null;
  const line = useTask
    ? '每日任务：已做 ' + tk.used + '/' + tk.limit + (tk.remaining > 0 ? '，还可做 ' + tk.remaining + ' 个' : ' · 今日已做完')
    : (tk && tk.error ? '每日任务：' + esc(tk.error) : '每日任务：读不到');
  const running = !!(run && run.running);
  const stampText = running ? (run.phase || '任务进行中') : (run && run.message ? run.message : (run && run.error ? run.error : ''));
  const foot = '<div class="rowbtns">'
    + '<button data-qw-task="1"' + (running || !useTask ? ' disabled' : '') + '>做任务</button>'
    + '<span id="qwTaskStamp" class="stamp">' + esc(stampText) + '</span>'
    + '</div>';
  return platformCard({
    name: '千问办公', sub: (q.plan || 'QwenWork') + (q.user ? ' · ' + q.user : ''),
    remaining: qw, low: q.remaining != null && q.remaining <= 0,
    pill: useTask ? ('任务 ' + tk.used + '/' + tk.limit) : st, pillOn: useTask ? (tk.remaining <= 0) : !!(ci.ok && ci.todayChecked),
    lines: [
      tokExp ? '令牌到期：' + esc(tokExp) + (tokHours != null ? '（剩 ' + tokHours + ' 小时）' : '') + ' · ' + (q.canRefresh ? '有刷新令牌，自动续期' : '没有刷新令牌，过期要重登') : '',
      line,
      '签到：' + esc(st) + (ci.ok && ci.rewardCredits != null ? ' · 今日 ' + ci.rewardCredits + ' 分' : '') + (ci.ok && ci.streak != null ? ' · 连续 ' + ci.streak + ' 天' : '')
    ],
    packages,
    emptyPkgs: '千问这边没有积分包明细，只有总余额。',
    foot
  });
}
function qoderHtml(q){
  if (!q) return '';
  if (!q.ok) return '<div class="card low"><div class="head"><span class="name">Qoder</span><span class="sub">Qoder CN</span></div><div class="err">' + esc(q.error || '读不到') + '</div></div>';
  const ci = q.checkin || {};
  const st = ci.ok ? (ci.todayChecked ? (ci.status === 'none' ? '当前没有可领取的活动' : '今日已签') : '今日未签') : '签到状态读不到';
  const tokExp = q.tokenExpiresAt ? new Date(q.tokenExpiresAt).toLocaleString() : '';
  const tokHours = q.tokenExpiresAt ? Math.round((q.tokenExpiresAt - Date.now()) / 3600000) : null;
  const neverExp = q.expiresAt && q.expiresAt > 4102444800000;
  const due = neverExp ? '不过期' : (q.expiresAt ? new Date(q.expiresAt).toLocaleString() : '未知');
  const packages = [];
  const planRemain = Number(q.total != null ? Math.max(0, Number(q.total) - Number(q.used || 0)) : 0);
  if (Number(q.total) > 0) packages.push({ name: '套餐内积分', remain: fmt(planRemain), share: 1, expireAt: due, daysLeft: null });
  if (q.addOnRemaining != null && Number(q.addOnRemaining) > 0) {
    const addOnRemain = Number(q.addOnRemaining), addOnTotal = Number(q.addOnTotal || addOnRemain);
    packages.push({ name: '资源包积分', remain: fmt(addOnRemain), share: addOnTotal > 0 ? addOnRemain / (planRemain + addOnRemain || 1) : 1, expireAt: due, daysLeft: null });
    if (Number(q.total) > 0) packages[0].share = planRemain / (planRemain + addOnRemain || 1);
  }
  return platformCard({
    name: 'Qoder', sub: (q.plan || 'Qoder CN') + (q.user ? ' · ' + q.user : ''),
    remaining: fmt(q.remaining ?? 0),
    low: q.quotaExceeded === true,
    pill: q.quotaExceeded ? '额度已用尽' : st, pillOn: q.quotaExceeded ? false : !!(ci.ok && ci.todayChecked),
    lines: [
      tokExp ? '令牌到期：' + esc(tokExp) + (tokHours != null ? '（剩 ' + tokHours + ' 小时）' : '') + ' · ' + (q.canRefresh ? '有刷新令牌，自动续期' : '没有刷新令牌，过期要重登') : '',
      '签到：' + esc(st)
    ],
    packages,
    emptyPkgs: '这个号当下没有剩余积分包。',
    btnId: 'qocCheckin', btnText: 'Qoder 签到', stampId: 'qocStamp'
  });
}
function minimaxHtml(m, relay){
  if (!m) return '';
  const rl = relay || null;
  const relayBtn = rl
    ? '<button class="pill link ' + (rl.online ? 'on' : 'off') + '" data-mm-relay="' + (rl.online ? 'stop' : 'start') + '" title="' + (rl.online ? '停掉 MiniMax 本地反代（8788）' : '启动 MiniMax 本地反代（8788）') + '">反代 ' + esc(rl.port) + (rl.online ? ' 在线' : ' 离线') + '</button>'
    : '';
  if (!m.ok) return '<div class="card low"><div class="head"><span class="name">MiniMax</span><span class="sub">MiniMax Code</span></div>' + relayBtn + '<div class="err">' + esc(m.error || '读不到') + '</div></div>';
  const ci = m.checkin || {};
  // 待确认：上游说已签/已受理，但积分账本里还没见到这笔 → 明确标「金额待确认」，不写 +N
  const pend = m.pending || (STATE && STATE.minimaxPending) || null;
  const pendPts = pend && Number(pend.points || 0) > 0 ? Number(pend.points) : null;
  const pendTip = pend ? ('这 ' + (pendPts || '签到') + ' 分还没在账本里见到，点刷新会自动复查') : '';
  // 账本里没见到这笔就不算「已签」：状态栏写「已签·积分待复核」，不让人以为已经到账
  const st = ci.ok ? (ci.todayChecked ? (pend ? '已签·积分待复核' : '今日已签') : '今日未签（可领）') : '签到状态读不到';
  const now = Date.now();
  const grants = (m.grants || []).slice().sort((a, b) => Number(a.expireAt || 0) - Number(b.expireAt || 0));
  const totalGranted = grants.reduce((s, g) => s + Number(g.granted || 0), 0);
  const packages = grants.map((g, i) => {
    const exp = g.expireAt ? new Date(g.expireAt).toLocaleString() : '';
    const days = g.expireAt ? Math.ceil((g.expireAt - now) / 86400000) : null;
    const expired = g.expireAt && g.expireAt < now;
    const label = g.granted === 400 ? '签到积分包' : ('积分包 #' + (i + 1));
    const left = g.remaining > 0 ? fmt(g.remaining) : (expired ? 0 : fmt(g.remaining));
    return { name: label, remain: left, share: g.granted > 0 ? g.remaining / g.granted : 0, expireAt: exp || '未知', daysLeft: days };
  });
  const tokExp = m.tokenExpiresAt ? new Date(m.tokenExpiresAt).toLocaleString() : '';
  const tokHours = m.tokenExpiresAt ? Math.round((m.tokenExpiresAt - now) / 3600000) : null;
  return platformCard({
    name: 'MiniMax', sub: (m.plan && m.plan !== 'MiniMax') ? m.plan : 'MiniMax Code',
    remaining: fmt(m.remaining ?? 0),
    pill: st, pillOn: !!(ci.ok && ci.todayChecked) && !pend,
    lines: [
      tokExp ? '令牌到期：' + esc(tokExp) + (tokHours != null ? '（剩 ' + tokHours + ' 小时）' : '') + ' · ' + (m.canRefresh ? '有刷新令牌，自动续期' : '没有刷新令牌，过期要重登') : '',
      '签到：' + esc(st) + (ci.ok && ci.points != null ? ' · 今日 ' + ci.points + ' 分' : '') + (ci.ok && ci.bonus ? ' · 加分 ' + ci.bonus : '') + (pend ? ' · ' + esc(pendTip) : ' · 按网页同款请求（网关参数+签名+Chrome UA）代签，以账本新发放笔核对到账'),
      '本地反代：' + (rl ? (rl.online ? '8788 在线' : (rl.entry ? '8788 离线（点右上角反代按钮启动）' : '8788 离线，且本机没装 waygate-mmcode（npm i -g waygate-mmcode）')) : '未知')
    ],
    packages,
    emptyPkgs: '这个号当下没有剩余积分包。',
    foot: '<div class="rowbtns"><button data-mm-checkin="1">MiniMax 签到</button>' + relayBtn + '</div>'
  });
}
let STATE = null;
// 积分页排序 rank：0 = 有余额，2 = 读不到，3 = 没余额 / 没登录（都沉底，同 rank 保持原顺序），4 = 没数据
function creditPlatRank(o){
  if (!o) return 4;
  if (!o.ok) return /登录/.test(String(o.error || '')) ? 3 : 2;
  if (o.quotaExceeded === true) return 3;
  return (o.remaining != null && Number(o.remaining) > 0) ? 0 : 3;
}
// 账号卡 rank：0 = 有余额且反代在线，1 = 有余额但反代离线，2 = 0 分，3 = 查询出错，4 = 未登录
function creditAccRank(a){
  if (!a || !a.loggedIn) return 4;
  if (a.error) return 3;
  if (typeof a.total === 'number' && a.total > 0) return a.relayOnline === false ? 1 : 0;
  return 2;
}
function paint(j){
  STATE = j;
  document.getElementById('stamp').textContent = '更新于 ' + new Date(j.at).toLocaleTimeString();
  document.getElementById('thr').value = j.lowThreshold;
  const ci = j.checkin || {};
  document.getElementById('ciStamp').textContent = ci.ok
    ? (ci.todayCheckedIn ? '今日已签 · 连续 ' + ci.streak + ' 天' : '今日未签 · 连续 ' + ci.streak + ' 天（今日 ' + ci.todayCredit + ' 分）')
    : '签到状态读不到';
  const ac = j.autoCheckin || {};
  document.getElementById('autoOn').checked = ac.enabled !== false;
  if (ac.time) document.getElementById('autoTime').value = ac.time;
  const al = ac.last;
  const autoSet = (ac.enabled === false ? '自动签到已关' : ('自动签到已开：每天 ' + (ac.time || '08:00')));
  const autoLast = al ? ('上次自动签到 ' + al.day + ' ' + new Date(al.at).toLocaleTimeString() + '：' + (al.text || (al.ok ? '完成' : '失败'))) : '上次自动签到：还没跑过';
  document.getElementById('autoStamp').textContent = autoSet + ' ｜ ' + autoLast;
  document.getElementById('summary').innerHTML = summaryHtml(j.summary);
  // 有数据的平台卡排前面，未登录 / 读不到的挪到末尾（同 rank 保持固定顺序）
  const platSeqs = [
    { d: j.qwenwork, html: qwenworkHtml(j.qwenwork, j.qwenworkTask, j.qwenTaskRun) },
    { d: j.qoder, html: qoderHtml(j.qoder) },
    { d: j.minimax, html: minimaxHtml(j.minimax, j.minimaxRelay) }
  ].filter((x) => x.html);
  const sortedPlats = stableSort(platSeqs, (x) => creditPlatRank(x.d));
  const platGood = sortedPlats.filter((x) => creditPlatRank(x.d) < 2);
  const platSunk = sortedPlats.filter((x) => creditPlatRank(x.d) >= 2);
  document.getElementById('platforms').innerHTML = platGood.map((x) => x.html).join('');
  const lowOnes = (j.accounts || []).filter((a) => a.loggedIn && typeof a.total === 'number' && a.total < j.lowThreshold);
  const offline = (j.accounts || []).filter((a) => a.loggedIn && !a.relayOnline);
  const notes = [];
  if (lowOnes.length) notes.push(lowOnes.map((a) => (a.nickname || a.label) + ' 只剩 ' + a.total + ' 分').join('；') + '，低于提醒线 ' + j.lowThreshold + ' 分。');
  if (offline.length) notes.push(offline.map((a) => (a.nickname || a.label) + ' 的反代 ' + a.port + ' 没在跑，WL 调模型会失败').join('；') + '。');
  if (j.minimaxRelay && !j.minimaxRelay.online && j.minimax && j.minimax.ok) notes.push('MiniMax 反代 ' + j.minimaxRelay.port + ' 没在跑，MiniMax 模型调不了（点 MiniMax 卡上的反代按钮可启动）。');
  const ghosts = (j.accounts || []).filter((a) => !a.loggedIn);
  if (ghosts.length) notes.push(ghosts.map((a) => a.label).join('、') + ' 还没登录（去「账号」页点「登录」）。');
  const banner = document.getElementById('banner');
  if (notes.length) {
    banner.style.display = 'block';
    banner.textContent = notes.join(' ');
  } else { banner.style.display = 'none'; }
  const logged = stableSort((j.accounts || []).filter((a) => a.loggedIn), creditAccRank);
  document.getElementById('list').innerHTML = (logged.length
    ? logged.map((a) => card(a, j.lowThreshold)).join('')
    : '<div class="card muted">还没有登录的号，去「账号」页点「登录」。</div>')
    + platSunk.map((x) => x.html).join('');
}
async function postJson(url, body){
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), cache: 'no-store' });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
async function load(force){
  document.getElementById('stamp').textContent = '查询中…';
  try { paint(await postJson('/plugins/buddy-credits/state', { force: !!force })); }
  catch (e) {
    document.getElementById('stamp').textContent = '';
    document.getElementById('list').innerHTML = '<div class="card err">读取失败：' + esc(e.message) + '</div>';
  }
}
document.getElementById('refresh').onclick = () => load(true);
document.getElementById('thrSave').onclick = async () => {
  const v = Number(document.getElementById('thr').value);
  if (!Number.isFinite(v) || v < 0) return;
  try { paint(await postJson('/plugins/buddy-credits/settings', { lowThreshold: v })); document.getElementById('stamp').textContent = '提醒线已存为 ' + v + ' 分'; }
  catch (e) { document.getElementById('stamp').textContent = '保存失败：' + e.message; }
};
document.getElementById('checkin').onclick = async () => {
  const btn = document.getElementById('checkin');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '签到中…';
  try {
    const j = await postJson('/plugins/buddy-credits/checkin', {});
    const bits = (j.results || []).map((r) => {
      const who = r.label || r.id;
      if (r.skipped) return who + ' 跳过（' + r.skipped + '）';
      if (r.status === 'unavailable') return who + ' 签到接口未开放';
      if (r.ok && (r.result === 'NONE' || r.result === 'none')) return who + ' 没活动可领';
      // 未核实金额的一律不写 +N（PENDING = 上游已受理但账本里还没见到积分）
      if (r.result === 'PENDING') return who + ' 回执成功，积分还在核对（稍后自动复查）';
      if (r.ok && r.result === 'ALREADY_CLAIMED') return who + ' 今天已签过' + (r.id === 'minimax' ? (r.amountConfirmed && r.rewardCredits ? '（已核对 +' + r.rewardCredits + '）' : '（积分还在核对，稍后自动复查）') : '');
      if (r.id === 'minimax' && r.amountConfirmed === false) return who + (r.ok ? ' 回执成功，积分还在核对（稍后自动复查）' : ' 失败' + (r.error ? '：' + r.error : ''));
      const got = (r.status && r.status.todayCredit ? ' +' + r.status.todayCredit : '') || (r.rewardCredits != null && Number(r.rewardCredits) > 0 ? ' +' + r.rewardCredits : '');
      return who + (r.ok ? ' 已签' + got : ' 失败' + (r.error ? '：' + r.error : ''));
    });
    document.getElementById('stamp').textContent = bits.length ? bits.join('；') : (j.ok ? '签到完成' : ('签到失败：' + (j.error || j.code)));
    load(true);
  } catch (e) {
    document.getElementById('stamp').textContent = '签到失败：' + e.message;
  } finally { btn.disabled = false; btn.textContent = old; }
};
let qwTaskTimer = null;
document.getElementById('platforms').addEventListener('click', async (ev) => {
  const rb = ev.target.closest('button[data-mm-relay]');
  if (rb) {
    const action = rb.dataset.mmRelay;
    if (action === 'stop' && !arm(rb, '确认停止？')) {
      document.getElementById('stamp').textContent = '再点一次就停掉 MiniMax 反代（4 秒内有效）';
      return;
    }
    disarm(rb);
    if (relayBusy) return;
    relayBusy = true;
    rb.disabled = true;
    rb.textContent = action === 'start' ? '启动中…' : '停止中…';
    try {
      const j = await postJson('/plugins/buddy-credits/relay', { id: 'minimax', action });
      document.getElementById('stamp').textContent = j.ok ? ('MiniMax 反代' + (action === 'start' ? '已启动' : '已停止') + (j.already ? '（本来就是）' : '')) : ('没成功：' + (j.error || ''));
      await load(true);
    } catch (e) {
      document.getElementById('stamp').textContent = '操作失败：' + e.message;
    } finally { relayBusy = false; rb.disabled = false; }
    return;
  }
  const cb = ev.target.closest('button[data-mm-checkin]');
  if (cb) {
    cb.disabled = true;
    const old = cb.textContent;
    cb.textContent = '签到中…';
    try {
      const j = await postJson('/plugins/buddy-credits/minimax-checkin', {});
      // 文案分层：只有 amountConfirmed===true 才报 +N；PENDING 明确写「积分待确认」
      const mmTxt = !j.ok
        ? ('MiniMax 签到失败：' + (j.error || ''))
        : (j.result === 'PENDING'
          ? ('MiniMax 签到：' + (j.message || '回执成功，积分还在核对（稍后自动复查）'))
          : (j.result === 'ALREADY_CLAIMED'
            ? ('MiniMax 签到：' + (j.message || '今天已签过'))
            : (j.amountConfirmed && j.rewardCredits != null
              ? ('MiniMax 签到：' + (j.message || ('签到成功 +' + j.rewardCredits + ' 分')))
              : ('MiniMax 签到：' + (j.message || '回执成功，积分还在核对（稍后自动复查）')))));
      document.getElementById('stamp').textContent = mmTxt;
      await load(true);
    } catch (e) {
      document.getElementById('stamp').textContent = 'MiniMax 签到失败：' + e.message;
    } finally { cb.disabled = false; cb.textContent = old; }
    return;
  }
  const b = ev.target.closest('[data-qw-task]');
  if (!b) return;
  const setStamp = (t) => { const el = document.getElementById('qwTaskStamp'); if (el) el.textContent = t; };
  b.disabled = true;
  setStamp('正在开始…');
  try {
    const r = await postJson('/plugins/buddy-credits/qwenwork-task', {});
    if (r.done) { setStamp(r.message || '今日任务已做完'); load(true); return; }
    setStamp('任务已开始…');
    if (qwTaskTimer) clearInterval(qwTaskTimer);
    qwTaskTimer = setInterval(async () => {
      try {
        const s = await postJson('/plugins/buddy-credits/qwenwork-task-status', {});
        const run = s.run || {};
        const el = document.getElementById('qwTaskStamp');
        if (run.running) {
          if (el) el.textContent = (run.phase || '任务进行中') + (run.total ? '（' + run.done + '/' + run.total + '）' : '');
        } else {
          clearInterval(qwTaskTimer); qwTaskTimer = null;
          if (el) el.textContent = run.message || run.error || '完成';
          load(true);
        }
      } catch (e) {}
    }, 3000);
  } catch (e) {
    setStamp(e.message || '启动失败');
    b.disabled = false;
  }
});
const armTimers = new WeakMap();
function disarm(btn){
  const t = armTimers.get(btn);
  if (t) { clearTimeout(t); armTimers.delete(btn); }
  if (btn.dataset.armed === '1') {
    delete btn.dataset.armed;
    btn.classList.remove('arming');
    if (btn.dataset.orig) btn.textContent = btn.dataset.orig;
  }
}
function arm(btn, label){
  if (btn.dataset.armed === '1') return true;
  btn.dataset.orig = btn.textContent;
  btn.dataset.armed = '1';
  btn.classList.add('arming');
  btn.textContent = label;
  armTimers.set(btn, setTimeout(() => disarm(btn), 4000));
  return false;
}
let relayBusy = false;
function setRelayBusy(on){
  relayBusy = on;
  ['startAll', 'stopAll'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = on;
  });
  document.querySelectorAll('button[data-relay]').forEach((el) => { el.disabled = on; });
}
async function relayAll(action, btn){
  if (relayBusy) return;
  if (action === 'stop' && btn && !arm(btn, '再点一次确认')) {
    document.getElementById('stamp').textContent = '再点一次就停掉所有号的反代（4 秒内有效）';
    return;
  }
  if (btn) disarm(btn);
  const ids = ((STATE && STATE.accounts) || []).map((a) => a.id);
  if (!ids.length) return;
  setRelayBusy(true);
  const tips = [];
  document.getElementById('stamp').textContent = (action === 'start' ? '启动' : '停止') + '反代中…';
  try {
    for (const id of ids) {
      try {
        const j = await postJson('/plugins/buddy-credits/relay', { id, action });
        if (!j.ok) tips.push(j.error || '失败');
      } catch (e) { tips.push(e.message); }
    }
  } finally {
    setRelayBusy(false);
  }
  document.getElementById('stamp').textContent = tips.length ? ('没成功：' + tips.join('；')) : ('反代' + (action === 'start' ? '已启动' : '已停止'));
  await load(true);
}
document.getElementById('startAll').onclick = (ev) => relayAll('start', ev.currentTarget);
document.getElementById('stopAll').onclick = (ev) => relayAll('stop', ev.currentTarget);
document.getElementById('list').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('button[data-relay]');
  if (!btn || btn.disabled || relayBusy) return;
  const action = btn.dataset.relay;
  if (action === 'stop' && !arm(btn, '确认停止？')) {
    document.getElementById('stamp').textContent = '再点一次就停掉这个号的反代（4 秒内有效）';
    return;
  }
  disarm(btn);
  setRelayBusy(true);
  btn.textContent = action === 'start' ? '启动中…' : '停止中…';
  try {
    const j = await postJson('/plugins/buddy-credits/relay', { id: btn.dataset.id, action });
    document.getElementById('stamp').textContent = j.ok ? ((action === 'start' ? '反代已启动' : '反代已停止') + (j.already ? '（本来就是）' : '')) : ('没成功：' + (j.error || ''));
    await load(true);
  } catch (e) {
    document.getElementById('stamp').textContent = '操作失败：' + e.message;
  } finally {
    setRelayBusy(false);
  }
});
// ── 账号页 ──────────────────────────────────────────
let TAB = 'credits';
let accTimer = null;
function setTab(t){
  TAB = t;
  document.getElementById('viewCredits').style.display = t === 'credits' ? '' : 'none';
  document.getElementById('viewAccounts').style.display = t === 'accounts' ? '' : 'none';
  document.getElementById('viewModels').style.display = t === 'models' ? '' : 'none';
  document.getElementById('viewUsage').style.display = t === 'usage' ? '' : 'none';
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  if (t === 'accounts') loadAccounts();
  if (t === 'models') loadModels(false);
  if (t === 'usage') loadUsage(false);
}
document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });
function loginLine(a){
  const L = a.login || {};
  if (L.running) return '<div class="muted">登录中：点开下面的链接，在浏览器里完成授权（120 秒内有效）</div>';
  if (L.stale) return '<div class="err">上次发起的登录被中断了（插件重载过），点「登录」重来</div>';
  if (L.doneAt && L.ok) return '<div class="ok">登录成功（' + new Date(L.doneAt).toLocaleTimeString() + '）</div>';
  if (L.doneAt && L.error) return '<div class="err">' + esc(L.error) + '</div>';
  return '';
}
function ciLine(a){
  const c = a.checkin || {};
  if (!c || !c.at) return '签到：还没查过，点下面的「签到」';
  if (!c.ok) return '签到：读不到状态';
  return '签到：' + (c.todayCheckedIn ? '今日已签' : '今日未签') + ' · 连续 ' + c.streak + ' 天';
}
function accCard(a){
  const on = !!a.relayOnline;
  const relayPill = '<button class="pill link ' + (on ? 'on' : 'off') + '" data-acc-relay="' + (on ? 'stop' : 'start') + '" data-id="' + esc(a.id) + '">反代 ' + a.port + (on ? ' 在线' : ' 离线') + '</button>';
  const who = (a.nickname ? esc(a.nickname) : (a.kind === 'intl' && a.uid ? '国际版 ' + esc(String(a.uid).slice(0, 8)) : (a.hasCred ? '凭证里没昵称' : '未登录'))) + (a.kind === 'intl' ? ' · 海外版' : '');
  const meta = a.hasCred
    ? 'uid ' + esc(a.uid || '?') + ' · 登录态到期 ' + esc(a.tokenExpiresAt || '未知') + (a.tokenExpiresInHours != null ? '（剩 ' + a.tokenExpiresInHours + ' 小时）' : '')
    : '这个目录里还没有 ' + (a.kind === 'intl' ? 'auth.json' : 'credential.json');
  const url = a.login && a.login.url && (a.login.running || a.login.ok !== true)
    ? '<div class="muted" style="margin-top:6px;word-break:break-all">授权链接（点开登录）：<a href="' + esc(a.login.url) + '" target="_blank" rel="noreferrer">' + esc(a.login.url) + '</a></div>'
    : '';
  return '<div class="card"><div class="head"><span class="name">' + esc(a.label) + '</span><span class="sub">' + who + '</span>' + relayPill + '</div>'
    + '<div class="muted" style="word-break:break-all">' + esc(a.home) + '</div>'
    + '<div class="muted">' + meta + '</div>'
    + loginLine(a) + url
    + '<div class="muted">' + ciLine(a) + '</div>'
    + '<div class="rowbtns">'
    + '<button class="btn-primary" data-acc-login="' + esc(a.id) + '">' + (a.hasCred ? '重新登录' : '登录') + '</button>'
    + '<button data-acc-checkin="' + esc(a.id) + '">签到</button>'
    + '<button data-acc-relay2="' + (on ? 'stop' : 'start') + '" data-id="' + esc(a.id) + '">' + (on ? '停止反代' : '启动反代') + '</button>'
    + '<button data-acc-log="relay" data-id="' + esc(a.id) + '">反代日志</button>'
    + '<button data-acc-log="login" data-id="' + esc(a.id) + '">登录日志</button>'
    + '<label class="thr">标签 <input data-acc-label="' + esc(a.id) + '" value="' + esc(a.label) + '" size="6"></label>'
    + '<button data-acc-savelabel="' + esc(a.id) + '">存</button>'
    + (a.removable ? '<button class="danger" data-acc-remove="' + esc(a.id) + '">移除</button>' : '')
    + '</div><pre class="log" id="log-' + esc(a.id) + '" hidden></pre></div>';
}
function platformAccCard(p){
  const sub = (p.name ? esc(p.name) : esc(p.sub || '')) + (p.plan ? ' · ' + esc(p.plan) : '');
  const ci = p.checkin || {};
  if (!p.ok) {
    return '<div class="card"><div class="head"><span class="name">' + esc(p.label) + '</span><span class="sub">' + esc(p.sub || '') + '</span></div>'
      + '<div class="err">' + esc(p.error || '未登录') + '</div></div>';
  }
  const loggedPill = ci.ok
    ? '<span class="pill ' + (ci.todayChecked ? 'on' : 'off') + '">' + (ci.todayChecked ? '今日已签' : '今日未签') + '</span>'
    : '<span class="pill on">已登录</span>';
  const meta = 'uid ' + esc(p.uid || '?') + ' · 登录态到期 ' + esc(p.tokenExpiresAt || '未知') + (p.tokenExpiresInHours != null ? '（剩 ' + p.tokenExpiresInHours + ' 小时）' : '')
    + (p.canRefresh ? ' · 自动续期' : ' · 过期要重登');
  const ciText = ci.ok
    ? ('签到：' + (ci.status === 'none' || ci.status === 'unavailable' ? '当前没有可领取的活动' : (ci.todayChecked ? '今日已签' : '今日未签'))
      + (ci.streak != null ? ' · 连续 ' + ci.streak + ' 天' : '')
      + (ci.rewardCredits != null ? ' · ' + ci.rewardCredits + ' 分' : ''))
    : (ci.status === 'unavailable' ? '签到：签到接口未开放' : '签到：状态读不到');
  const L = p.login || {};
  const loginMsg = L.running
    ? '<div class="muted">登录中：点开下面的链接，在浏览器里完成授权（120 秒内有效）</div>'
    : (L.stale ? '<div class="err">上次发起的登录被中断了（插件重载过），点「重新登录」重来</div>'
      : (L.doneAt && L.ok ? '<div class="ok">登录成功（' + new Date(L.doneAt).toLocaleTimeString() + '）</div>'
        : (L.doneAt && L.error ? '<div class="err">' + esc(L.error) + '</div>' : '')));
  const url = L.url && (L.running || L.ok !== true)
    ? '<div class="muted" style="margin-top:6px;word-break:break-all">授权链接（点开登录）：<a href="' + esc(L.url) + '" target="_blank" rel="noreferrer">' + esc(L.url) + '</a></div>'
    : '';
  return '<div class="card"><div class="head"><span class="name">' + esc(p.label) + '</span><span class="sub">' + sub + '</span>' + loggedPill + '</div>'
    + '<div class="muted" style="word-break:break-all">' + esc(p.path || '') + '</div>'
    + '<div class="muted">' + meta + '</div>'
    + loginMsg + url
    + '<div class="muted">' + ciText + '</div>'
    + '<div class="rowbtns">'
    + '<button data-plat-login="' + esc(p.id) + '">重新登录</button>'
    + '<button data-plat-checkin="' + esc(p.id) + '">签到</button>'
    + '<label class="thr">标签 <input data-plat-label="' + esc(p.id) + '" value="' + esc(p.label) + '" size="6"></label>'
    + '<button data-plat-savelabel="' + esc(p.id) + '">存</button>'
    + '</div></div>';
}
function paintAcc(j){
  const el = document.getElementById('accList');
  const plats = platList(j.platforms);
  const total = (j.accounts || []).length + plats.length;
  // ok 的排前面，未登录 / 读不到 / error 的挪到末尾（同 rank 保持原顺序）
  const accRank = (a) => (a && a.hasCred ? ((a.checkin && a.checkin.ok) ? 0 : 1) : 3);
  const platRank = (p) => (p && p.ok ? ((p.checkin && p.checkin.ok) ? 0 : 1) : 2);
  el.innerHTML = stableSort(j.accounts || [], accRank).map(accCard).join('')
    + stableSort(plats, platRank).map(platformAccCard).join('')
    + (total ? '' : '<div class="muted">还没有任何号。</div>');
  document.getElementById('accStamp').textContent = j.at ? '更新于 ' + new Date(j.at).toLocaleTimeString() : '';
}
async function loadAccounts(){
  try { paintAcc(await postJson('/plugins/buddy-credits/accounts', {})); }
  catch (e) { document.getElementById('accList').innerHTML = '<div class="card err">读取失败：' + esc(e.message) + '</div>'; }
}
function accPoll(){
  if (accTimer) return;
  accTimer = setInterval(async () => {
    if (TAB !== 'accounts') { clearInterval(accTimer); accTimer = null; return; }
    try {
      const j = await postJson('/plugins/buddy-credits/accounts', {});
      paintAcc(j);
      if (![...(j.accounts || []), ...(j.platforms || [])].some((a) => a.login && a.login.running)) { clearInterval(accTimer); accTimer = null; }
    } catch { clearInterval(accTimer); accTimer = null; }
  }, 3000);
}
document.getElementById('accRefresh').onclick = () => loadAccounts();
function accMsg(text, cls){
  const el = document.getElementById('accMsg');
  el.textContent = text || '';
  el.className = cls || '';
}
let accType = 'cn';
function accPfxUpdate(){
  const intl = accType === 'intl';
  document.getElementById('accPfx').textContent = intl ? '.wb-proxy' : '.waygate';
  document.getElementById('accName').placeholder = intl ? '2' : '3';
  document.getElementById('accTypeCn').className = 'segbtn' + (intl ? '' : ' on');
  document.getElementById('accTypeIntl').className = 'segbtn' + (intl ? ' on' : '');
  document.getElementById('accName').title = intl ? '只填数字：2 会建成 .wb-proxy2' : '只填数字：3 会建成 .waygate3';
}
document.getElementById('accTypeCn').onclick = () => { if (accType === 'intl') { accType = 'cn'; accPfxUpdate(); accMsg('', ''); } };
document.getElementById('accTypeIntl').onclick = () => { if (accType !== 'intl') { accType = 'intl'; accPfxUpdate(); accMsg('', ''); } };
document.getElementById('accAdd').onclick = async () => {
  const intl = accType === 'intl';
  const input = document.getElementById('accName');
  const raw = (input.value || '').trim();
  const re = intl ? /^[.]?wb-?proxy([0-9]{1,2})$/i : /^[.]?waygate([0-9]{1,2})$/i;
  const m = raw.match(re) || raw.match(/^([0-9]{1,2})$/);
  const num = m ? m[1] : '';
  const prefix = intl ? '.wb-proxy' : '.waygate';
  if (!num) { accMsg('只填数字就行，比如 ' + (intl ? '2' : '3'), 'err'); return; }
  if (Number(num) === 1) { accMsg('号 1 就是 ' + prefix + ' 本身，已经在下面了', 'err'); return; }
  if (!(Number(num) >= 2 && Number(num) <= 9)) { accMsg('号数填 2 到 9 之间，比如 ' + (intl ? '2' : '3'), 'err'); return; }
  const name = prefix + Number(num);
  accMsg('建目录中…', '');
  try {
    paintAcc(await postJson('/plugins/buddy-credits/account-add', { name, type: intl ? 'intl' : 'cn' }));
    input.value = '';
    accMsg('建好了：' + name + '，点那张卡上的「登录」', 'ok');
  } catch (e) { accMsg('没建成：' + e.message, 'err'); }
};
document.getElementById('accName').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') document.getElementById('accAdd').click();
});
document.getElementById('viewAccounts').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  const id = b.dataset.id || '';
  const st = document.getElementById('accMsg');
  try {
    if (b.dataset.accLogin) {
      st.textContent = '正在起登录…';
      const r = await postJson('/plugins/buddy-credits/login', { id: b.dataset.accLogin });
      await loadAccounts();
      if (r.url) st.textContent = '授权链接在卡片里，点开登录';
      accPoll();
    } else if (b.dataset.accSavelabel) {
      const inp = document.querySelector('[data-acc-label="' + b.dataset.accSavelabel + '"]');
      await postJson('/plugins/buddy-credits/account-label', { id: b.dataset.accSavelabel, label: inp ? inp.value : '' });
      await loadAccounts();
    } else if (b.dataset.accLog) {
      const pre = document.getElementById('log-' + id);
      if (!pre) return;
      if (!pre.hidden) { pre.hidden = true; return; }
      const r = await postJson('/plugins/buddy-credits/log', { id, kind: b.dataset.accLog });
      pre.textContent = r.text || r.error || '（日志还是空的）';
      pre.hidden = false;
    } else if (b.dataset.platLogin) {
      st.textContent = '正在起登录…';
      const r = await postJson('/plugins/buddy-credits/platform-login', { id: b.dataset.platLogin });
      await loadAccounts();
      if (r.url) st.textContent = '授权链接在卡片里，点开登录';
      else if (!r.ok) st.textContent = '发起登录失败：' + (r.error || '') + (r.url ? '' : '');
      accPoll();
    } else if (b.dataset.platSavelabel) {
      const inp = document.querySelector('[data-plat-label="' + b.dataset.platSavelabel + '"]');
      await postJson('/plugins/buddy-credits/platform-label', { id: b.dataset.platSavelabel, label: inp ? inp.value : '' });
      await loadAccounts();
    } else if (b.dataset.platCheckin) {
      const pid = b.dataset.platCheckin;
      b.disabled = true;
      accMsg('签到中…', '');
      try {
        const r = await postJson('/plugins/buddy-credits/' + (pid === 'qwenwork' ? 'qwenwork' : pid) + '-checkin', {});
        // 未核实金额不写 +N；PENDING 明确「积分待确认」
        const got = r.ok && r.amountConfirmed !== false && r.rewardCredits != null ? ' +' + r.rewardCredits : '';
        const tail = r.result === 'PENDING' ? '回执成功，积分还在核对（稍后自动复查）' : (r.result === 'ALREADY_CLAIMED' ? ('今天已签过' + (r.id === 'minimax' ? (r.amountConfirmed ? got : '（积分还在核对，稍后自动复查）') : '')) : r.result === 'NONE' ? '没活动可领' : (r.ok ? ('已签' + (r.id === 'minimax' && r.amountConfirmed === false ? '（积分还在核对，稍后自动复查）' : got)) : ''));
        const msg = r.ok ? ((r.label || pid) + ' 签到：' + tail) : ((r.label || pid) + ' 签到失败：' + (r.error || r.status || ''));
      } finally { b.disabled = false; }
      await loadAccounts();
    } else if (b.dataset.accCheckin) {
      b.disabled = true;
      accMsg('签到中（要跑十几秒）…', '');
      try {
        const r = await postJson('/plugins/buddy-credits/checkin', { id: b.dataset.accCheckin });
        const got = r.status && r.status.todayCredit ? '（今日 +' + r.status.todayCredit + '）' : '';
        accMsg(r.ok ? ((r.label || '') + ' 签到完成' + got) : ('签到失败：' + (r.error || r.code || '')), r.ok ? 'ok' : 'err');
      } finally { b.disabled = false; }
      await loadAccounts();
    } else if (b.dataset.accRemove) {
      const card = b.closest('.card');
      const title = card ? (card.querySelector('.name') || {}).textContent : '';
      if (!arm(b, '再点一次移除')) {
        accMsg('再点一次就删掉「' + (title || b.dataset.accRemove) + '」：目录连同 credential.json 一起没，反代先停', 'err');
        return;
      }
      disarm(b);
      b.disabled = true;
      accMsg('移除中…', '');
      try {
        const r = await postJson('/plugins/buddy-credits/account-remove', { id: b.dataset.accRemove, confirm: true });
        accMsg(r.ok ? ('已移除：' + ((r.removed || {}).home || '')) : ('没删成：' + (r.error || '')), r.ok ? 'ok' : 'err');
      } finally { b.disabled = false; }
      await loadAccounts();
    } else if (b.dataset.accRelay2 || b.dataset.accRelay) {
      const act = b.dataset.accRelay2 || b.dataset.accRelay;
      if (act === 'stop' && !arm(b, '确认停止？')) {
        accMsg('再点一次就停掉这号的反代（4 秒内有效）', 'err');
        return;
      }
      if (act === 'stop') disarm(b);
      b.disabled = true;
      const j = await postJson('/plugins/buddy-credits/relay', { id, action: act });
      st.textContent = j.ok ? (j.already ? '本来就是那个状态' : '反代已' + (act === 'start' ? '启动' : '停止')) : ('没成功：' + (j.error || ''));
      if (!j.ok) accMsg('没成功：' + (j.error || ''), 'err');
      await loadAccounts();
    }
  } catch (e) {
    st.textContent = '操作失败：' + e.message;
    b.disabled = false;
  }
});
// ── 模型页 ──
function mrowHtml(m){
  const st = m.available === true ? 'ok' : (m.available === false ? 'no' : 'unk');
  const lab = st === 'ok' ? '可选' : (st === 'no' ? '不可选' : '未探测');
  const raw = String(m.credits == null ? '' : m.credits).trim();
  const cr = /^x\s*[0-9]/i.test(raw) ? raw.replace(/\s+/g, '') : (m.free ? '免费' : '');
  const tip = [m.name, m.id, m.desc, (raw && raw !== lab ? raw : ''), m.reason].filter(Boolean).join(' · ');
  return '<div class="mrow ' + st + '" title="' + esc(tip) + '">'
    + '<span class="mn">' + esc(m.name || m.id) + (m.badge ? ' <em>' + esc(m.badge) + '</em>' : '') + (m.modality ? ' <em>' + esc(m.modality) + '</em>' : '') + '</span>'
    + '<span class="mx">' + esc(cr || '—') + '</span>'
    + '<span class="mk ' + st + '">' + lab + '</span></div>';
}
// 把命令行 / 上游的长报错收敛成一句人话，原文收进 <details> 里
function mdlErrInfo(e, who){
  const s = String(e || '').trim();
  if (!s) return null;
  if (/登录态/.test(s)) return { hint: '未登录', line: '', raw: s };
  const cmd = /Command failed|index\.js|没跑到|node\.exe/i.test(s);
  let line;
  if (cmd) line = who + ' 模型清单读不到（命令跑了但没吐东西）';
  else if (/解析出 0|清单是空的|没有 qwenwork/.test(s)) line = who + ' 这次没拿到模型清单（上游返回空）';
  else if (/magpie/i.test(s)) line = who + ' 模型清单读不到（magpie 网关要开着）';
  else if (/凭证/.test(s)) line = who + '：' + s.slice(0, 60);
  else line = who + ' 模型清单读不到：' + (s.length > 54 ? s.slice(0, 54) + '…' : s);
  return { hint: '清单读不到', line: line, raw: s.length > 16 ? s : '' };
}
function mdlErrHtml(ei){
  if (!ei) return '';
  return (ei.line ? '<div class="merr">' + esc(ei.line) + '</div>' : '')
    + (ei.raw ? '<details class="mraw"><summary>看原始报错</summary><pre>' + esc(ei.raw) + '</pre></details>' : '');
}
function mdlCard(a){
  const plain = a.nickname || (a.kind === 'intl' && a.uid ? '国际版 ' + String(a.uid).slice(0, 8) : a.label);
  const who = esc(plain);
  const kind = a.kind === 'intl' ? '' : '国内版';
  const rank = (m) => (m.available === true ? 0 : (m.available === null ? 1 : 2));
  const rows = (a.rows || []).slice().sort((x, y) => rank(x) - rank(y) || (Number(x.creditNum) || 0) - (Number(y.creditNum) || 0));
  const okN = rows.filter((m) => m.available === true).length;
  const noN = rows.filter((m) => m.available === false).length;
  const unk = rows.filter((m) => m.available === null).length;
  const stat = a.kind === 'intl'
    ? ('可选 ' + okN + ' · 不可选 ' + noN + (unk ? ' · 未探测 ' + unk : ''))
    : ('可选 ' + okN + ' 个');
  const meta = [kind, a.plan ? '订阅 ' + a.plan : '', rows.length ? stat : '', a.probedAt ? '探测于 ' + new Date(a.probedAt).toLocaleString() : ''].filter(Boolean).join(' · ');
  const btn = a.kind === 'intl' ? '<button data-mdl-probe="' + esc(a.id) + '">' + (a.probedAt ? '重新探测' : '探测可用性') + '</button>' : '';
  const ei = mdlErrInfo(a.error, plain);
  return '<div class="card mdl"><div class="head"><span class="name">' + who + '</span>'
    + (meta ? '<span class="sub">' + esc(meta) + '</span>' : '')
    + (ei ? '<span class="mhint">' + esc(ei.hint) + '</span>' : '')
    + btn + '</div>'
    + mdlErrHtml(ei)
    + (rows.length ? '<div class="mlist">' + rows.map(mrowHtml).join('') + '</div>' : '<div class="empty">' + (a.loggedIn ? '这个号没有返回模型清单。' : '还没登录，去「账号」页点「登录」。') + '</div>')
    + '</div>';
}
function platformMdlCard(p){
  const rank = (m) => (m.available === true ? 0 : (m.available === null ? 1 : 2));
  const rows = (p.rows || []).slice().sort((x, y) => rank(x) - rank(y) || (Number(x.creditNum) || 0) - (Number(y.creditNum) || 0));
  const okN = rows.filter((m) => m.available === true).length;
  const n = rows.length;
  const meta = n ? ('可选 ' + okN + ' 个' + (n !== okN ? ' / 共 ' + n + ' 个' : '')) : '';
  const ei = mdlErrInfo(p.error, p.label);
  return '<div class="card mdl plat"><div class="head"><span class="name">' + esc(p.label) + '</span>'
    + (p.sub ? '<span class="sub">' + esc(p.sub) + '</span>' : '')
    + (meta ? '<span class="mstat">' + esc(meta) + '</span>' : '')
    + (ei ? '<span class="mhint">' + esc(ei.hint) + '</span>' : '')
    + '</div>'
    + mdlErrHtml(ei)
    + (n ? '<div class="mlist">' + rows.map(mrowHtml).join('') + '</div>' : '<div class="empty">' + (p.error ? (ei && ei.hint === '未登录' ? '还没登录，暂时没有模型清单。' : '这次没拿到模型清单。') : '没有模型清单。') + '</div>')
    + '</div>';
}
function paintModels(j){
  document.getElementById('mdlStamp').textContent = j.at ? '更新于 ' + new Date(j.at).toLocaleTimeString() : '';
  const list = j.accounts || [];
  // models 接口的 j.platforms 是数组（platformModels 返回 [...]），也兼容老的 { accounts: [...] } 形态
  const plats = platList(j.platforms);
  // 有清单 / 可选的排前面，没清单、error 的挪到末尾（同档保持原顺序）
  const accRank = (a) => (a && a.rows && a.rows.length ? (a.error ? 1 : 0) : (a && a.error ? 2 : 1));
  const platRank = (p) => (p && p.rows && p.rows.length ? (p.error ? 1 : 0) : (p && p.error ? 2 : 1));
  document.getElementById('mdlList').innerHTML = (list.length ? stableSort(list, accRank).map(mdlCard).join('') : '<div class="card muted">还没有账号。</div>')
    + (plats.length ? '<div class="usec">其他平台</div>' + stableSort(plats, platRank).map(platformMdlCard).join('') : '');
}
async function loadModels(force){
  try { paintModels(await postJson('/plugins/buddy-credits/models', { force: !!force })); }
  catch (e) { document.getElementById('mdlList').innerHTML = '<div class="card err">读取失败：' + esc(e.message) + '</div>'; }
}
document.getElementById('mdlRefresh').onclick = () => loadModels(true);
document.getElementById('mdlList').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button[data-mdl-probe]');
  if (!b) return;
  b.disabled = true;
  const old = b.textContent;
  b.textContent = '探测中…';
  try {
    const r = await postJson('/plugins/buddy-credits/models-probe', { id: b.dataset.mdlProbe });
    document.getElementById('mdlStamp').textContent = r.ok ? ('探测完成：可选 ' + r.available + ' / ' + r.total + (r.plan ? '（账号类型 ' + r.plan + '）' : '')) : ('探测失败：' + (r.error || ''));
    await loadModels(false);
  } catch (e) { document.getElementById('mdlStamp').textContent = '探测失败：' + e.message; }
  finally { b.disabled = false; b.textContent = old; }
});
document.getElementById('autoSave').onclick = async () => {
  const enabled = document.getElementById('autoOn').checked;
  const time = document.getElementById('autoTime').value || '08:00';
  try {
    const j = await postJson('/plugins/buddy-credits/auto-checkin', { enabled, time });
    const saved = (j && j.autoCheckin) || { enabled, time, last: null };
    const autoSet = (saved.enabled === false ? '自动签到已关' : ('自动签到已开：每天 ' + (saved.time || time)));
    const al = saved.last;
    const autoLast = al ? ('上次自动签到 ' + al.day + ' ' + new Date(al.at).toLocaleTimeString() + '：' + (al.text || (al.ok ? '完成' : '失败'))) : '上次自动签到：还没跑过';
    // v0.14：保存后立刻回显「当前设置 ｜ 上次自动签到」——别再 load() 把提示冲掉
    const savedMsg = '已保存 · ' + autoSet + ' ｜ ' + autoLast;
    document.getElementById('autoStamp').textContent = savedMsg;
    // 刷新整页数据后，把「已保存 + 当前设置 + 上次自动签到」写回（paint() 不会把这两行弄丢）
    await load(false);
    document.getElementById('autoStamp').textContent = savedMsg;
  } catch (e) { document.getElementById('autoStamp').textContent = '保存失败：' + e.message; }
};
// ── 消耗页 ──
function useCard(a){
  const who = esc(a.nickname || (a.kind === 'intl' && a.uid ? '国际版 ' + String(a.uid).slice(0, 8) : a.label));
  const kind = a.kind === 'intl' ? '海外版' : '国内版';
  if (!a.ok) return '<div class="card mdl"><div class="head"><span class="name">' + who + '</span><span class="sub">' + kind + '</span></div><div class="err">' + esc(a.error || '查不到') + '</div></div>';
  const days = (a.days || []).slice().reverse();
  const max = Math.max(1, ...days.map((d) => Number(d.credit) || 0));
  const bars = days.map((d) => '<div class="ubar" title="' + esc(d.date) + ' · ' + rnd(d.credit) + ' 分 · ' + d.requests + ' 次"><i style="height:' + Math.round((Number(d.credit) || 0) / max * 44) + 'px"></i></div>').join('');
  const labs = days.map((d) => '<span>' + esc(String(d.date || '').slice(5)) + '</span>').join('');
  const models = a.byModel || [];
  const top = Math.max(1, ...models.map((m) => Number(m.credit) || 0));
  const rowOf = (m, dim) => '<div class="urow' + (dim ? ' z' : '') + '"><span class="un" title="' + esc(m.model) + '">' + esc(m.model) + '</span><span class="ub"><i style="width:' + Math.max(2, Math.round((Number(m.credit) || 0) / top * 100)) + '%"></i></span><span class="uv"><b>' + rnd(m.credit) + '</b> 分 · ' + m.requests + ' 次</span></div>';
  const sorted = models.slice().sort((x, y) => ((Number(y.credit) || 0) - (Number(x.credit) || 0)) || ((Number(y.requests) || 0) - (Number(x.requests) || 0)));
  const used = sorted.filter((m) => Number(m.credit) > 0);
  const zero = sorted.filter((m) => !(Number(m.credit) > 0));
  const mrows = models.length
    ? used.map((m) => rowOf(m, false)).join('')
      + (zero.length ? '<details class="uzero"><summary>' + (used.length ? '还有 ' : '') + zero.length + ' 个模型 0 分</summary>' + zero.map((m) => rowOf(m, true)).join('') + '</details>' : '')
    : '<div class="empty">这 7 天没有消耗记录。</div>';
  return '<div class="card mdl"><div class="head"><span class="name">' + who + '</span><span class="sub">' + kind + '</span></div>'
    + '<div class="big">' + fmt(a.today ? a.today.credit : 0) + '<small>今日消耗</small></div>'
    + '<div class="muted cmeta">今日 ' + ((a.today && a.today.requests) || 0) + ' 次 · 近 7 天 ' + rnd(a.week ? a.week.credit : 0) + ' 分 · ' + ((a.week && a.week.requests) || 0) + ' 次</div>'
    + '<div class="usub">近 7 天</div>'
    + '<div class="uchart">' + bars + '</div><div class="udays">' + labs + '</div>'
    + '<div class="usub">按模型</div>'
    + '<div class="ulist">' + mrows + '</div>'
    + '<div class="muted ufoot">查询于 ' + (a.at ? new Date(a.at).toLocaleTimeString() : '—') + '</div></div>';
}
function platformUseCard(p){
  const head = '<div class="head"><span class="name">' + esc(p.label) + '</span><span class="sub">' + esc(p.sub || '') + '</span></div>';
  const foot = p.extra ? '<div class="muted ufoot">' + esc(p.extra || '') + '</div>' : '';
  if (!p.ok) return '<div class="card mdl plat">' + head + '<div class="err">' + esc(p.error || '查不到') + '</div></div>';
  if (p.id === 'qoder') {
    const days = p.days || [];
    const max = Math.max(1, ...days.map((d) => Number(d.credit) || 0));
    const bars = days.map((d) => '<div class="ubar" title="' + esc(d.date) + ' · ' + rnd(d.credit) + ' 分"><i style="height:' + Math.round((Number(d.credit) || 0) / max * 44) + 'px"></i></div>').join('');
    const labs = days.map((d) => '<span>' + esc(String(d.date || '').slice(5)) + '</span>').join('');
    return '<div class="card mdl plat">' + head
      + '<div class="uplt"><div class="uplt-main">'
      + '<div class="big">' + fmt(p.total != null ? p.total : 0) + '<small>累计消耗</small></div>'
      + '<div class="muted cmeta">近 7 天合计 ' + rnd(days.reduce((s, d) => s + (Number(d.credit) || 0), 0)) + ' 分</div>'
      + '</div><div class="uplt-side">'
      + '<div class="usub">近 7 天</div>'
      + '<div class="uchart">' + bars + '</div><div class="udays">' + labs + '</div>'
      + '</div></div>' + foot + '</div>';
  }
  if (p.id === 'minimax') {
    const gs = p.grants || [];
    const rows = gs.map((g) => '<div class="urow"><span class="un">' + new Date(g.grantedAt).toLocaleDateString() + ' 发放</span><span class="ub"><i style="width:' + Math.max(2, Math.round((g.remaining / Math.max(1, g.granted)) * 100)) + '%"></i></span><span class="uv"><b>' + rnd(g.remaining) + '</b> / ' + rnd(g.granted) + ' 分</span></div>').join('');
    const remaining = gs.reduce((s, g) => s + g.remaining, 0);
    const consumed = gs.reduce((s, g) => s + g.consumed, 0);
    return '<div class="card mdl plat">' + head
      + '<div class="uplt"><div class="uplt-main">'
      + '<div class="big">' + fmt(remaining) + '<small>剩余积分</small></div>'
      + '<div class="muted cmeta">已消耗 ' + rnd(consumed) + ' 分 · ' + gs.length + ' 个批次</div>'
      + '</div><div class="uplt-side">'
      + '<div class="usub">发放批次</div>'
      + '<div class="ulist">' + (rows || '<div class="empty">账本里没有批次。</div>') + '</div>'
      + '</div></div>' + foot + '</div>';
  }
  if (p.id === 'qwenwork') {
    return '<div class="card mdl plat"><div class="head"><span class="name">' + esc(p.label) + '</span><span class="sub">' + esc(p.sub || '') + '</span><span class="pill">只有余额</span></div>'
      + '<div class="uonly"><span class="ul">余额</span><span class="uv2">' + fmt(p.remaining != null ? p.remaining : 0) + ' 分</span></div>'
      + (p.plan ? '<div class="muted cmeta">' + esc(p.plan) + '</div>' : '')
      + foot + '</div>';
  }
  return '<div class="card mdl plat">' + head
    + '<div class="big">' + fmt(p.remaining != null ? p.remaining : 0) + '<small>剩余积分</small></div>'
    + (p.plan ? '<div class="muted cmeta">' + esc(p.plan) + '</div>' : '')
    + foot + '</div>';
}
function paintUsage(j){
  document.getElementById('useStamp').textContent = j.at ? '更新于 ' + new Date(j.at).toLocaleTimeString() : '';
  const list = j.accounts || [];
  // usage 接口的 j.platforms 是数组（platformUsage 返回 [...]），也兼容老的 { accounts: [...] } 形态
  const plats = platList(j.platforms);
  // ok=false / error 的放最后，空的也照原样显示出来，不丢信息
  const accRank = (a) => (a && a.ok ? 0 : 1);
  const platRank = (p) => (p && p.ok ? 0 : 1);
  const daySum = list.reduce((s, a) => s + (Number(a && a.today && a.today.credit) || 0), 0);
  const weekSum = list.reduce((s, a) => s + (Number(a && a.week && a.week.credit) || 0), 0);
  const models = new Set();
  for (const a of list) for (const m of ((a && a.byModel) || [])) models.add(String(m.model));
  const sitem = (label, value) => '<div class="sitem"><span class="sl">' + label + '</span><b class="sv">' + value + '</b></div>';
  const sum = (list.length || plats.length)
    ? '<div class="usum">'
      + sitem('今日合计', rnd(daySum) + ' 分')
      + sitem('近 7 天合计', rnd(weekSum) + ' 分')
      + sitem('模型数', models.size + ' 个')
      + sitem('账号', list.length + ' 个号' + (plats.length ? ' · ' + plats.length + ' 个平台' : ''))
      + '</div>'
    : '';
  document.getElementById('useList').innerHTML = sum
    + '<div class="usec">账号</div><div class="ugrid">'
    + (list.length ? stableSort(list, accRank).map(useCard).join('') : '<div class="card muted">还没有账号。</div>') + '</div>'
    + (plats.length ? '<div class="usec">其他平台</div><div class="ugrid plat">' + stableSort(plats, platRank).map(platformUseCard).join('') + '</div>' : '');
}
async function loadUsage(force){
  document.getElementById('useStamp').textContent = '查询中（要翻 7 天的账，慢一点）…';
  try { paintUsage(await postJson('/plugins/buddy-credits/usage', { force: !!force })); }
  catch (e) { document.getElementById('useStamp').textContent = ''; document.getElementById('useList').innerHTML = '<div class="card err">读取失败：' + esc(e.message) + '</div>'; }
}
document.getElementById('useRefresh').onclick = () => loadUsage(true);
load(false);
syncWlLinks();
</script>
</div></body></html>`;
}

export async function apply(ctx: any) {
  // 加载后过几秒把该开的反代拉起来（宿主重启/插件重载会把它们带走）
  setTimeout(() => {
    healRelays().catch(() => {});
  }, 4000);
  // 定时签到：每分钟看一眼，到点且今天没签过就跑一遍
  setTimeout(() => { maybeAutoCheckin().catch(() => {}); }, 12000);
  setInterval(() => { maybeAutoCheckin().catch(() => {}); }, 60000);
  let cache: any = null;
  qwenTaskInvalidate = () => { cache = null; };
  const getState = async (force = false) => {
    // 反代在不在线随时会变（手动起停、reload 后自愈），不跟着积分一起缓存 60 秒
    if (cache) {
      await Promise.all(cache.accounts.map(async (a: any) => { if (a.loggedIn) a.relayOnline = await probePort(a.port); }));
      if (cache.minimaxRelay) cache.minimaxRelay.online = await probePort(cache.minimaxRelay.port);
    }
    if (!force && cache && Date.now() - cache.at < 60000) return { ...cache, qwenTaskRun };
    const accounts = await Promise.all(loadAccounts().map((a, i) => fetchAccount(a, i)));
    const history = recordSamples(accounts);
    const checkin = await readCheckin(force);
    const [qwenwork, qwenworkCheckin, qwenworkTask, qoder, qoderCheckin, minimax, minimaxCheckin] = await Promise.all([
      fetchQwenworkCredits(), qwenworkCheckinStatus(), fetchQwenworkTaskCenter(),
      fetchQoderCredits(), qoderCheckinStatus(),
      fetchMinimaxCredits(), minimaxCheckinStatus()
    ]);
    if (qwenwork && qwenwork.ok) (qwenwork as any).checkin = qwenworkCheckin;
    if (qoder && qoder.ok) (qoder as any).checkin = qoderCheckin;
    if (minimax && minimax.ok) (minimax as any).checkin = minimaxCheckin;
    // 待确认的 MiniMax 签到：每次刷新都复查一次账本（不敲 claim），到账就确认掉
    let minimaxPending: any = null;
    try { minimaxPending = await minimaxRecheckPending(); } catch {}
    if (minimax && minimax.ok) (minimax as any).pending = minimaxPending;
    const usage = computeUsage(history);
    const now = Date.now();
    for (const a of accounts) (a as any).samples = (history[a.id] || []).filter((s: any) => now - Number(s.t) < DAY).slice(-400);
    const threshold = lowThreshold();
    const summary: any = summarize(accounts, usage);
    summary.lowCount = accounts.filter((a: any) => a.loggedIn && typeof a.total === "number" && a.total < threshold).length;
    const platformCredits: any[] = [];
    if (qwenwork && qwenwork.ok && qwenwork.remaining != null) platformCredits.push({ name: "千问办公", remaining: Number(qwenwork.remaining) });
    if (qoder && qoder.ok && qoder.remaining != null) platformCredits.push({ name: "Qoder", remaining: Number(qoder.remaining) });
    if (minimax && minimax.ok && minimax.remaining != null) platformCredits.push({ name: "MiniMax", remaining: Number(minimax.remaining) });
    summary.platforms = platformCredits;
    summary.platformTotal = round2(platformCredits.reduce((s, p) => s + p.remaining, 0));
    summary.grandTotal = round2((Number(summary.total) || 0) + summary.platformTotal);
    cache = { at: now, lowThreshold: threshold, checkin, usage, summary, accounts, qwenwork, qwenworkTask, qoder, minimax,
      minimaxRelay: await minimaxRelayInfo(),
      autoCheckin: { ...autoCheckinCfg(), last: autoCheckinLast() }, minimaxPending };
    return { ...cache, qwenTaskRun };
  };
  const readBody = async (req: any) => {
    let raw = "";
    try {
      for await (const chunk of req) raw += chunk;
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  };
  const json = (res: any, code: number, body: any) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };

  ctx.web.page("/plugins/buddy-credits/", async (_req: any, res: any) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(renderPage());
  }, { title: "WorkBuddy", navigation: true });

  ctx.web.api("/plugins/buddy-credits/state", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const force = input.force === true || input.force === "1";
      json(res, 200, await getState(force));
    } catch (e: any) {
      json(res, 500, { error: e?.message || "查询失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/relay", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const action = String(input.action || "");
      const id = String(input.id || "");
      if (action !== "start" && action !== "stop") {
        json(res, 400, { ok: false, error: "action 只能是 start 或 stop" });
        return;
      }
      if (relayBusy) {
        json(res, 429, { ok: false, error: "上一个起停还没走完，等两秒再点" });
        return;
      }
      relayBusy = true;
      try {
        // id === "minimax" 走 MiniMax 本地反代（8788）；其余按 WorkBuddy 号走原来的逻辑
        if (id === "minimax") {
          const out = action === "start" ? await startMinimaxRelay() : await stopMinimaxRelay();
          cache = null;
          json(res, 200, out);
          return;
        }
        const accounts = loadAccounts();
        const index = accounts.findIndex((a: any) => String(a.id) === id);
        if (index < 0) {
          json(res, 400, { ok: false, error: "没这个号：" + (id || "空") });
          return;
        }
        const out = action === "start" ? await startRelay(accounts[index], index) : await stopRelay(accounts[index], index);
        cache = null;
        json(res, 200, out);
      } finally {
        relayBusy = false;
      }
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "反代操作失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/accounts", async (req: any, res: any) => {
    try {
      await readBody(req);
      json(res, 200, await accountsOverview());
    } catch (e: any) {
      json(res, 500, { error: e?.message || "账号读取失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/account-add", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const raw = String(input?.name ?? "").trim();
      // type 省略按国内版处理；国际版建 .wb-proxyN（auth.json 由 wb-proxy 自己写）
      const intl = String(input?.type ?? "").toLowerCase() === "intl";
      const re = intl ? /^[.]?wb-?proxy([0-9]{1,2})$/i : /^[.]?waygate([0-9]{1,2})$/i;
      const digits = /^[0-9]{1,2}$/.test(raw) ? raw : ((raw.match(re) || [])[1] || "");
      const n = Number(digits);
      if (!digits || !(n >= 2 && n <= 9)) {
        json(res, 400, { error: intl ? "号数填 2 到 9 之间，比如 2（会建成 .wb-proxy2）" : "号数填 2 到 9 之间，比如 3（会建成 .waygate3）" });
        return;
      }
      if (intl) {
        const iname = `.wb-proxy${n}`;
        const ihome = join(homedir(), iname);
        if (existsSync(join(ihome, "auth.json"))) {
          json(res, 400, { error: `已经有 ${iname} 了（国际版 ${n}）` });
          return;
        }
        if (!existsSync(ihome)) mkdirSync(ihome, { recursive: true });
        json(res, 200, await accountsOverview());
        return;
      }
      const name = `.waygate${n}`;
      const home = join(homedir(), name);
      if (existsSync(join(home, "wb", "credential.json"))) {
        json(res, 400, { error: `已经有 ${name} 了（号 ${n}）` });
        return;
      }
      if (!existsSync(home)) mkdirSync(join(home, "wb"), { recursive: true });
      json(res, 200, await accountsOverview());
    } catch (e: any) {
      json(res, 500, { error: e?.message || "建目录失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/account-label", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input.id || "");
      const label = String(input.label || "").trim().slice(0, 24);
      const list = loadAccounts();
      const hit = list.find((a) => String(a.id) === id);
      if (!hit) {
        json(res, 400, { error: "没这个号：" + (id || "空") });
        return;
      }
      hit.label = label || hit.label;
      if (!saveAccountLabels(list)) {
        json(res, 500, { error: "标签没写进去" });
        return;
      }
      cache = null;
      json(res, 200, { ok: true, label: hit.label });
    } catch (e: any) {
      json(res, 500, { error: e?.message || "存标签失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/account-remove", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input.id || "");
      if (input.confirm !== true && input.confirm !== "1") {
        json(res, 400, { ok: false, error: "要带 confirm:true 才会删" });
        return;
      }
      const list = loadAccounts();
      const index = list.findIndex((a: any) => String(a.id) === id);
      if (index < 0) {
        json(res, 400, { ok: false, error: "没这个号：" + (id || "空") });
        return;
      }
      const hit: any = list[index];
      const home = String(hit.home || "");
      if (!/(?:\.waygate|\.wb-proxy)[2-9]$/.test(basename(home))) {
        json(res, 400, { ok: false, error: "只删 .waygate2–9 或 .wb-proxy2–9 这种号目录；号 1 不在页面里动" });
        return;
      }
      if (dirname(home).toLowerCase() !== homedir().toLowerCase()) {
        json(res, 400, { ok: false, error: "目录不在用户主目录下，不敢删" });
        return;
      }
      try { await stopRelay(hit, index); } catch {}
      rmSync(home, { recursive: true, force: true });
      if (existsSync(home)) {
        json(res, 500, { ok: false, error: "目录还在，可能有文件被占用（反代进程？）" });
        return;
      }
      const cfg = readJson(CONFIG_FILE, {}) || {};
      if (Array.isArray(cfg.accounts)) {
        const low = home.toLowerCase();
        cfg.accounts = cfg.accounts.filter((a: any) => {
          const cp = String((a && a.credentialPath) || "").toLowerCase();
          return String(a && a.id) !== id && !(cp && cp.startsWith(low));
        });
      }
      writeJson(CONFIG_FILE, cfg);
      const hist = readJson(HISTORY_FILE, {});
      if (hist && typeof hist === "object" && hist[id]) { delete hist[id]; writeJson(HISTORY_FILE, hist); }
      const ci: any = readCheckinStore();
      if (ci && ci.byId && ci.byId[id]) { delete ci.byId[id]; writeJson(CHECKIN_FILE, ci); }
      const relay = readJson(RELAY_FILE, {});
      if (relay && typeof relay === "object" && relay[id]) { delete relay[id]; writeJson(RELAY_FILE, relay); }
      const lg = readJson(LOGIN_FILE, {});
      if (lg && typeof lg === "object" && lg[id]) { delete lg[id]; writeJson(LOGIN_FILE, lg); }
      const md = readJson(MODELS_FILE, {});
      if (md && typeof md === "object" && md[id]) { delete md[id]; writeJson(MODELS_FILE, md); }
      const us = readJson(USAGE_FILE, {});
      if (us && typeof us === "object" && us[id]) { delete us[id]; writeJson(USAGE_FILE, us); }
      cache = null;
      json(res, 200, { ok: true, removed: { id, home }, accounts: await accountsOverview() });
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "移除失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/platform-label", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input.id || "");
      if (!platformLoginSpec(id)) {
        json(res, 400, { error: "没这个平台：" + (id || "空") });
        return;
      }
      const label = String(input.label || "").trim().slice(0, 24);
      if (!savePlatformLabel(id, label)) {
        json(res, 500, { error: "标签没写进去" });
        return;
      }
      cache = null;
      json(res, 200, { ok: true, label });
    } catch (e: any) {
      json(res, 500, { error: e?.message || "存标签失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/platform-login", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      json(res, 200, await startPlatformLogin(String(input.id || "")));
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "发起登录失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/login", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input.id || "");
      const hit = loadAccounts().find((a) => String(a.id) === id);
      if (!hit) {
        json(res, 400, { ok: false, error: "没这个号：" + (id || "空") });
        return;
      }
      json(res, 200, await startLogin(hit));
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "发起登录失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/log", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input.id || "");
      const kind = String(input.kind || "relay");
      const list = loadAccounts();
      const index = list.findIndex((a) => String(a.id) === id);
      if (index < 0) {
        json(res, 400, { error: "没这个号：" + (id || "空") });
        return;
      }
      const file = kind === "login"
        ? join(LOG_DIR, safeName("login-" + list[index].id) + ".log")
        : join(LOG_DIR, "relay-" + portOf(list[index], index) + ".log");
      json(res, 200, { kind, path: file, exists: existsSync(file), text: tailLog(file, 80) });
    } catch (e: any) {
      json(res, 500, { error: e?.message || "读日志失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/settings", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const v = Number(input.lowThreshold);
      if (!Number.isFinite(v) || v < 0) {
        json(res, 400, { error: "提醒线要是一个不小于 0 的数" });
        return;
      }
      if (!saveThreshold(v)) {
        json(res, 500, { error: "提醒线没写进去" });
        return;
      }
      cache = null;
      json(res, 200, await getState(false));
    } catch (e: any) {
      json(res, 500, { error: e?.message || "保存失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/auto-checkin", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const cur = autoCheckinCfg();
      const time = String(input.time ?? cur.time);
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) {
        json(res, 400, { error: "时间要写成 HH:MM，比如 08:00" });
        return;
      }
      const cfg = saveAutoCheckinCfg(input.enabled === undefined ? cur.enabled : (input.enabled === true || input.enabled === "1"), time);
      cache = null;
      json(res, 200, { ok: true, autoCheckin: { ...cfg, last: autoCheckinLast() } });
    } catch (e: any) {
      json(res, 500, { error: e?.message || "保存失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/usage", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      json(res, 200, await usageOverview(input.force === true || input.force === "1"));
    } catch (e: any) {
      json(res, 500, { error: e?.message || "消耗明细读取失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/checkin", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const result = await doCheckin(input?.id ? String(input.id) : undefined);
      cache = null;
      json(res, 200, result);
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "签到失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/qwenwork-checkin", async (req: any, res: any) => {
    try {
      await readBody(req);
      const result = await qwenworkClaim();
      cache = null;
      json(res, 200, result);
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "千问签到失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/qwenwork-task", async (req: any, res: any) => {
    try {
      await readBody(req);
      if (qwenTaskRunning) return json(res, 200, { ok: false, error: "任务正在跑，别急", run: qwenTaskRun });
      const r = await fetchQwenworkTaskCenter();
      if (!r.ok) return json(res, 200, { ok: false, error: r.error || "任务中心读不到", run: qwenTaskRun });
      if (r.remaining == null) return json(res, 200, { ok: false, error: "没读到每日任务规则", run: qwenTaskRun });
      if (!r.remaining) return json(res, 200, { ok: true, done: true, message: "今日任务已做完（" + r.used + "/" + r.limit + "）", run: qwenTaskRun });
      runQwenTasks().catch(() => {});
      json(res, 200, { ok: true, started: true, run: qwenTaskRun });
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "启动任务失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/qwenwork-task-status", async (req: any, res: any) => {
    try {
      await readBody(req);
      json(res, 200, { ok: true, run: qwenTaskRun });
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "读任务状态失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/qoder-checkin", async (req: any, res: any) => {
    try {
      await readBody(req);
      const result = await qoderClaim();
      cache = null;
      json(res, 200, result);
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "Qoder 签到失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/minimax-checkin", async (req: any, res: any) => {
    try {
      await readBody(req);
      const result = await minimaxClaim();
      cache = null;
      json(res, 200, result);
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "MiniMax 签到失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/models", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      json(res, 200, await modelsOverview(input.force === true || input.force === "1"));
    } catch (e: any) {
      json(res, 500, { error: e?.message || "模型清单读取失败" });
    }
  });

  ctx.web.api("/plugins/buddy-credits/models-probe", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      json(res, 200, await probeIntlModels(String(input.id || "")));
    } catch (e: any) {
      json(res, 500, { ok: false, error: e?.message || "探测失败" });
    }
  });

  ctx.tools.register({
    name: "workbuddy_credits",
    displayName: "WorkBuddy 积分",
    description: "查 WorkBuddy 账号的积分余额、各积分包到期时间、消耗走势和今日签到状态（只读，不签到）。force=true 跳过 60 秒缓存立即重查。",
    schema: { force: { type: "boolean", description: "跳过缓存，立即重查" } },
    danger: "safe",
    category: "查询",
    async run(args: any) {
      try {
        const st = await getState(args?.force === true);
        const lines = [];
        const s = st.summary || {};
        if (s.loggedIn > 1) lines.push(`合计 ${s.total} 分，${s.loggedIn} 个号，${s.pkgCount} 个包`);
        for (const a of st.accounts || []) {
          const who = a.nickname || a.label;
          if (!a.loggedIn || a.error) {
            lines.push(`${who}：查不到（${a.error || "未登录"}）`);
            continue;
          }
          lines.push(`${who}：可用 ${a.total} 分，${(a.packages || []).length} 个包${typeof a.total === "number" && a.total < st.lowThreshold ? `，低于提醒线 ${st.lowThreshold}` : ""}`);
          lines.push(`  反代 ${a.port} ${a.relayOnline ? "在线" : "离线"}`);
          for (const p of (a.packages || []).slice(0, 10)) {
            const due = typeof p.daysLeft === "number" ? (p.daysLeft <= 0 ? "已到期" : `剩 ${p.daysLeft} 天`) : "到期未知";
            lines.push(`  · ${p.name} ${p.remain} 分，${p.expireAt || "未知"}（${due}）`);
          }
          if (a.tokenExpiresAt) lines.push(`  登录态到期 ${a.tokenExpiresAt}`);
          if (a.checkin && a.checkin.at) lines.push(`  签到：${a.checkin.todayCheckedIn ? "今日已签" : "今日未签"}，连续 ${a.checkin.streak} 天`);
        }
        const u = st.usage || {};
        if (u.hasToday || u.hasWeek) lines.push(`消耗：今日 ${u.today ?? 0} 分，近 7 天 ${u.week ?? 0} 分（正数是掉的分，负数是签到赚回来的）`);
        if (s.expireSoonCount) lines.push(`7 天内到期 ${s.expireSoonPoints} 分（${s.expireSoonCount} 个包）`);
        const ci = st.checkin || {};
        if (ci.ok) lines.push(ci.todayCheckedIn ? `签到：今日已签，连续 ${ci.streak} 天` : `签到：今日未签，连续 ${ci.streak} 天`);
        else lines.push("签到状态读不到");
        return lines.join("\n") || "没有可用的账号。";
      } catch (e: any) {
        return `查积分失败：${e?.message || e}`;
      }
    }
  });
}
