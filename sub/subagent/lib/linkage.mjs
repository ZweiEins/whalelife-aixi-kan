/*! WhaleLife「子代理」子插件 · 联动助手：跑完自动记「自我迭代」(selfcare/loop) 与「自我唤醒」(selfcare/wake)。
 *
 * 原则：这两个联动都是「锦上添花」，任何失败都不许让子代理这次运行失败。
 * 只调用社区的公开工具/公开接口，不引 selfcare 的代码、不读它的 data。
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** 装没装这两个社区插件：用它们注册的公开工具名探一下（selfcare/loop 的 loop_round、selfcare/wake 的 self_wake_status）。 */
export const LOOP_PROBE_TOOL = "loop_round";
export const WAKE_PROBE_TOOL = "self_wake_status";

export const STATUS_TEXT = {
  queued: "排队中",
  running: "运行中",
  completed: "完成",
  failed: "失败",
  max_steps: "到步数上限",
  aborted: "无进展中止",
  cancelled: "已取消",
  timeout: "超时",
  interrupted: "中断",
};

/** 单行压平 + 截断（这里独立实现一份，避免和 store.mjs 耦合）。 */
function flat(value, maxChars = 300) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length <= maxChars ? s : s.slice(0, maxChars) + "…";
}

/** by：谁做的。默认「子代理」，能拿到模型就带上去（model_xxx -> xxx，太长截断）。 */
export function loopBy(model) {
  const m = String(model ?? "").trim().replace(/^model[_-]/i, "");
  if (!m) return "子代理";
  return "子代理·" + (m.length > 32 ? m.slice(0, 32) : m);
}

/** did：这一轮做了什么 = 标题/任务摘要 + 状态。 */
export function loopDid(run) {
  const status = STATUS_TEXT[run?.status] || String(run?.status || "未知");
  const title = flat(run?.label || "", 80) || flat(run?.task || "", 80) || "(没写任务)";
  return `${title}（${status}）`;
}

/** result：最终文本摘要；失败类把状态和错误写明白。 */
export function loopResult(run) {
  const status = run?.status || "";
  const text = flat(run?.text || "", 400);
  const error = flat(run?.error || "", 300);
  if (status === "completed") return text || "(子代理没有输出文本)";
  const head = `【${STATUS_TEXT[status] || status}】`;
  const bits = [head + (error ? error : "未给出原因")];
  if (text) bits.push("已产出：" + flat(text, 200));
  return bits.join("；");
}

/** 传给 loop_round 的四个字段（id / by / did / result）。 */
export function buildLoopRoundArgs(run, loopId) {
  return {
    id: String(loopId ?? "").trim(),
    by: loopBy(run?.model),
    did: loopDid(run),
    result: loopResult(run),
  };
}

/** 从 ctx.tools.call 回来的东西里剥出 loop_round 的真结果。
 *  宿主包装：{ok:true, result:{ok:true, result:"lp_x 第 3/5 轮已记（子代理）。…"}}；也可能是字符串。 */
export function parseLoopRoundResult(callResult) {
  const outerOk = callResult?.ok !== false;
  let value = callResult?.result;
  if (typeof value === "string") {
    try { const q = JSON.parse(value); if (q && typeof q === "object") value = q; } catch { /* 就是纯文本 */ }
  }
  if (value && typeof value === "object" && "ok" in value) {
    if (value.ok === false) {
      return { ok: false, round: 0, note: flat(value.error ?? value.result ?? "loop_round 返回失败", 300) };
    }
    const text = typeof value.result === "string" ? value.result : flat(value.result ?? "", 300);
    const m = /第\s*(\d+)\s*\/\s*(\d+)\s*轮已记/.exec(text) || /第\s*(\d+)\s*轮已记/.exec(text);
    return { ok: true, round: m ? Number(m[1]) : 0, maxRounds: m && m[2] ? Number(m[2]) : 0, note: flat(text, 300) };
  }
  const text = typeof value === "string" ? value : flat(value ?? "", 300);
  if (!outerOk) return { ok: false, round: 0, note: flat(text || "loop_round 调用失败", 300) };
  const m = /第\s*(\d+)\s*\/\s*(\d+)\s*轮已记/.exec(text || "");
  return { ok: !!text, round: m ? Number(m[1]) : 0, note: flat(text, 300) };
}

/** 传给 /plugins/selfcare/wake/fire 的 body。source 固定 subagent，id 是这次运行的 id。 */
export function buildWakeBody(runId, profile = "") {
  return { profile: String(profile ?? "").trim(), source: "subagent", id: String(runId ?? "").trim(), force: false };
}

/** 解析 subagent_run 的 wake 参数 + 设置里的 wakeOnDone/wakeProfile。
 *  返回 { wanted, profile, explicit }：explicit = 调用方自己点了（true / 分页名 / false）。 */
export function resolveWakeIntent(arg, cfg = {}) {
  const settingProfile = String(cfg?.wakeProfile ?? "").trim();
  if (arg === false) return { wanted: false, profile: "", explicit: true };
  if (arg === true) return { wanted: true, profile: settingProfile, explicit: true };
  if (typeof arg === "string") {
    const s = arg.trim();
    if (!s || /^(false|off|no|0)$/i.test(s)) return { wanted: false, profile: "", explicit: true };
    if (/^(true|on|yes|1)$/i.test(s)) return { wanted: true, profile: settingProfile, explicit: true };
    return { wanted: true, profile: s, explicit: true };
  }
  // 没传：听设置。异步运行结束才叫醒（同步那次调用方本来就在等结果）。
  return { wanted: cfg?.wakeOnDone === true, profile: settingProfile, explicit: false };
}

/** 联动要不要真叫醒：同步运行只有显式传 wake 才叫（调用方自己就在等结果）。 */
export function shouldFireWake({ intent, isAsync }) {
  if (!intent?.wanted) return false;
  return isAsync || intent.explicit === true;
}

/** 宿主地址和登录密码：读宿主 config/config.json 的 web.host / web.port / web.password，不硬编码端口。 */
export async function hostEndpoint(hostRoot) {
  let c;
  try {
    c = JSON.parse((await readFile(join(hostRoot, "config", "config.json"), "utf8")).replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`读不到宿主 config/config.json（${error?.message ?? error}）`);
  }
  const host0 = String(c?.web?.host ?? "127.0.0.1");
  const port = Number(c?.web?.port);
  if (!Number.isFinite(port) || port <= 0) throw new Error("宿主 config.json 里没有 web.port");
  const host = host0 === "0.0.0.0" || host0 === "::" ? "127.0.0.1" : host0;
  return { base: `http://${host}:${port}`, password: String(c?.web?.password ?? "") };
}

/** 带登录 cookie 往 /plugins/selfcare/wake/fire 投一轮。
 *  不 await 整轮（wake 插件自己回 202 就返回）；任何异常都收成 {ok:false, reason}，不往外抛。 */
export async function fireSelfWake({ base, password, fetchImpl, profile = "", runId = "", timeoutMs = 8000 }) {
  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== "function") return { ok: false, profile: "", reason: "当前环境没有 fetch" };
  if (!base) return { ok: false, profile: "", reason: "宿主地址缺失" };
  const dead = (ms) => (typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(ms) : undefined);
  try {
    let login;
    try {
      login = await f(`${base}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
        signal: dead(Math.min(timeoutMs, 5000)),
      });
    } catch (error) {
      return { ok: false, profile: "", reason: `调宿主登录接口失败：${flat(error?.message ?? error, 160)}` };
    }
    if (!login?.ok) return { ok: false, profile: "", reason: `宿主登录失败 HTTP ${login?.status ?? "?"}` };
    const cookie = String(login.headers?.get?.("set-cookie") ?? "").split(/;\s*/)[0] ?? "";
    const body = buildWakeBody(runId, profile);
    let res;
    try {
      res = await f(`${base}/plugins/selfcare/wake/fire`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
        signal: dead(timeoutMs),
      });
    } catch (error) {
      return { ok: false, profile: "", reason: `调 wake/fire 失败：${flat(error?.message ?? error, 160)}` };
    }
    if (!res) return { ok: false, profile: "", reason: "wake/fire 没有回应" };
    if (res.status === 404) return { ok: false, profile: "", reason: "接口 404：自我唤醒（selfcare/wake）没装或没启用" };
    if (!res.ok) return { ok: false, profile: "", reason: `wake/fire 返回 HTTP ${res.status}` };
    let json = null;
    try { json = await res.json(); } catch { /* 不是 JSON 就当空 */ }
    if (json?.ok === false) return { ok: false, profile: "", reason: flat(json.error ?? "wake/fire 拒绝", 160) };
    const target = String(json?.profile ?? "").trim();
    if (!target) {
      return { ok: false, profile: "", reason: profile ? `没有这个分页：${profile}` : "自我唤醒还没配分页" };
    }
    if (profile && target !== profile) return { ok: false, profile: target, reason: `没有这个分页：${profile}（回去的是 ${target}）` };
    return { ok: true, profile: target, reason: "" };
  } catch (error) {
    return { ok: false, profile: "", reason: flat(error?.message ?? error, 160) };
  }
}

/** 一次运行结束后要做的两件联动（先记 loop_round，再叫醒）。全程不抛。 */
export async function applyAfterRunLinks({
  run, loopId = "", wake = { wanted: false, profile: "" }, isAsync = false,
  callTool, hasTool = () => true, fireWake, emit = () => {},
}) {
  const out = { loop: null, wake: null };
  const at = () => Date.now();

  if (loopId) {
    let parsed = { ok: false, round: 0, note: "" };
    try {
      if (!hasTool(LOOP_PROBE_TOOL)) {
        parsed = { ok: false, round: 0, note: "自我迭代（selfcare/loop）没装或没启用" };
      } else {
        const args = buildLoopRoundArgs(run, loopId);
        const raw = await callTool("loop_round", args);
        parsed = parseLoopRoundResult(raw);
      }
    } catch (error) {
      parsed = { ok: false, round: 0, note: flat(error?.message ?? error, 200) };
    }
    const note = parsed.ok
      ? (parsed.round ? `已记第 ${parsed.round} 轮` : "已记一轮") + (parsed.note ? `：${parsed.note}` : "")
      : `未能记到自我迭代：${parsed.note || "原因不明"}`;
    out.loop = { id: loopId, ok: parsed.ok, round: parsed.round, maxRounds: parsed.maxRounds || 0, note };
    await emit({ at: at(), type: "loop", ok: parsed.ok, id: loopId, round: parsed.round, note: flat(note, 300) });
  }

  if (shouldFireWake({ intent: wake, isAsync })) {
    let fired = { ok: false, profile: "", reason: "" };
    try {
      if (!hasTool(WAKE_PROBE_TOOL)) {
        fired = { ok: false, profile: wake.profile || "", reason: "自我唤醒（selfcare/wake）没装或没启用" };
      } else {
        fired = await fireWake(wake.profile || "", run?.id || "");
      }
    } catch (error) {
      fired = { ok: false, profile: "", reason: flat(error?.message ?? error, 160) };
    }
    const note = fired.ok ? `已叫醒 WL（分页 ${fired.profile}）` : `未能叫醒：${fired.reason || "原因不明"}`;
    out.wake = { ok: !!fired.ok, profile: fired.profile || wake.profile || "", note };
    await emit({ at: at(), type: "wake", ok: !!fired.ok, profile: fired.profile || wake.profile || "", note: flat(note, 300) });
  }

  return out;
}

/** 拼进 subagent_run 返回给人看的那几句话。 */
export function linkNotes(out) {
  const notes = [];
  if (out?.loop) notes.push(out.loop.note);
  if (out?.wake) notes.push(out.wake.note);
  return notes;
}
