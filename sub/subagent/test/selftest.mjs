/*! WhaleLife「子代理」离线自测：不联网、不碰宿主、不调真实模型。
 * 覆盖：配置归一化与校验、模型循环（成功/步数上限/只读拒写/工具不存在/重复调用中止/取消）、运行记录落盘与清理、中断标记。
 * 用法：node selftest.mjs
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfig, validateConfigInput, DEFAULTS, HANDS_TOOLS } from "../lib/config.mjs";
import { runLoop, buildSystemPrompt } from "../lib/loop.mjs";
import { RunStore, newRunId, validRunId, truncateBytes, summarize } from "../lib/store.mjs";

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass += 1; console.log("  ok   " + name); }
  catch (e) { fail += 1; console.log("  FAIL " + name + " :: " + (e?.message || e)); }
}

const toolDefs = HANDS_TOOLS.map((n) => ({ type: "function", function: { name: n, description: n, parameters: { type: "object", properties: {} } } }));

// ── 1. 配置 ─────────────────────────────────────────
await check("默认配置：只读、12 步、2 并发、全部工具", () => {
  const c = normalizeConfig(null);
  assert.equal(c.defaultMode, "read-only");
  assert.equal(c.maxSteps, 12);
  assert.equal(c.maxConcurrent, 2);
  assert.equal(c.maxRuns, 50);
  assert.deepEqual(c.allowedTools, HANDS_TOOLS);
  assert.equal(c.doubao.port, 9223);
  assert.equal(c.doubao.autoStart, true);
  assert.equal(c.doubao.autoCheckin, false);
});
await check("非法值收成合法值，不保留脏数据", () => {
  const c = normalizeConfig({ maxSteps: 999, timeoutSec: -1, maxConcurrent: 99, maxRuns: 0, defaultMode: "hack", allowedTools: ["hands_read", "nope"], doubao: { port: "abc" } });
  assert.equal(c.maxSteps, 50);
  assert.equal(c.timeoutSec, 10);
  assert.equal(c.maxConcurrent, 5);
  assert.equal(c.maxRuns, 1);
  assert.equal(c.defaultMode, "read-only");
  assert.deepEqual(c.allowedTools, ["hands_read"]);
  assert.equal(c.doubao.port, 9223);
});
await check("空工具数组 = 一个工具都不给", () => {
  assert.deepEqual(normalizeConfig({ allowedTools: [] }).allowedTools, []);
});
await check("保存校验：越界数值报错", () => {
  const r = validateConfigInput({ maxSteps: 0, timeoutSec: 5, maxConcurrent: 9, doubao: { checkinTime: "25:00" } }, DEFAULTS);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 4);
});
await check("保存校验：合法值通过并保留未提到的字段", () => {
  const cur = normalizeConfig({ defaultModel: "model_x", allowedTools: ["hands_read"] });
  const r = validateConfigInput({ maxSteps: 20 }, cur);
  assert.equal(r.ok, true);
  assert.equal(r.value.maxSteps, 20);
  assert.equal(r.value.defaultModel, "model_x");
  assert.deepEqual(r.value.allowedTools, ["hands_read"]);
});

// ── 2. 系统提示词 ────────────────────────────────────
await check("系统提示词填入模式与根目录，不含人格/记忆字样", () => {
  const p = buildSystemPrompt("", { mode: "read-only", roots: ["E:\\a"] });
  assert.ok(p.includes("只读"));
  assert.ok(p.includes("E:\\a"));
  assert.ok(!/人格|记忆/.test(p));
});

// ── 3. 循环 ─────────────────────────────────────────
const scripted = (replies) => {
  let i = 0;
  return async (opts) => {
    const r = replies[Math.min(i++, replies.length - 1)];
    return typeof r === "function" ? r(opts) : r;
  };
};

await check("一问一答：没有 toolCalls 直接返回文本", async () => {
  const res = await runLoop({ chat: scripted([{ text: "答案在这", toolCalls: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }]),
    toolDefs, task: "问题", systemPrompt: "系统", model: "m", maxSteps: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.status, "completed");
  assert.equal(res.text, "答案在这");
  assert.equal(res.steps, 1);
  assert.equal(res.usage.total, 12);
});
await check("调一次工具后给最终答案", async () => {
  const calls = [];
  const res = await runLoop({
    chat: scripted([
      { text: "", toolCalls: [{ id: "c1", name: "hands_list", arguments: "{\"path\":\"E:\\\\x\"}" }] },
      { text: "目录里有 a.txt", toolCalls: [] },
    ]),
    toolDefs, task: "看目录", systemPrompt: "系统", model: "m", maxSteps: 5,
    callTool: async (name, args) => { calls.push([name, args]); return { ok: true, result: "a.txt" }; },
  });
  assert.equal(res.ok, true);
  assert.equal(res.steps, 2);
  assert.deepEqual(calls, [["hands_list", { path: "E:\\x" }]]);
});
await check("模型自造工具名：拒掉但不崩，结果里明说不在清单", async () => {
  let called = false;
  const seen = [];
  const res = await runLoop({
    chat: scripted([
      { text: "", toolCalls: [{ id: "c1", name: "evil_tool", arguments: "{}" }] },
      { text: "好的", toolCalls: [] },
    ]),
    toolDefs, task: "x", systemPrompt: "s", model: "m", maxSteps: 4,
    callTool: async () => { called = true; return { ok: true, result: "x" }; },
    onEvent: (e) => seen.push(e),
  });
  assert.equal(called, false);
  assert.equal(res.ok, true);
  const toolEv = seen.find((e) => e.type === "tool");
  assert.equal(toolEv.ok, false);
  assert.ok(String(toolEv.result).includes("不在本次允许的工具里"));
});
await check("到步数上限：返回 max_steps 并报错", async () => {
  const calls = [];
  const res = await runLoop({
    chat: scripted([() => ({ text: "", toolCalls: [{ id: "c" + Math.random(), name: "hands_list", arguments: JSON.stringify({ path: "/x" + Math.random() }) }] })]),
    toolDefs, task: "x", systemPrompt: "s", model: "m", maxSteps: 3,
    callTool: async () => ({ ok: true, result: "ok" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "max_steps");
  assert.equal(res.steps, 3);
  assert.ok(res.error.includes("步数上限"));
});
await check("只读：模型要求写文件时 callTool 拒绝（这里验证插件侧过滤，见 index.ts）", async () => {
  // 这里只验证 loop 把未知/不允许的工具拒掉；模式过滤由 index.ts 的 toolsForMode 处理。
  const res = await runLoop({
    chat: scripted([{ text: "", toolCalls: [{ id: "c1", name: "hands_write", arguments: "{}" }] }, { text: "写不了", toolCalls: [] }]),
    toolDefs: toolDefs.filter((t) => t.function.name !== "hands_write"),
    task: "x", systemPrompt: "s", model: "m", maxSteps: 4,
    callTool: async () => { throw new Error("不该被调用"); },
  });
  assert.equal(res.ok, true);
});
await check("连续 3 次完全相同的调用：判定无进展并中止", async () => {
  const res = await runLoop({
    chat: scripted([() => ({ text: "", toolCalls: [{ id: "same", name: "hands_list", arguments: '{"path":"/x"}' }] })]),
    toolDefs, task: "x", systemPrompt: "s", model: "m", maxSteps: 10,
    callTool: async () => ({ ok: true, result: "ok" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "aborted");
  assert.ok(res.error.includes("没有进展"));
});
await check("取消（AbortSignal）", async () => {
  const ac = new AbortController();
  ac.abort();
  const res = await runLoop({ chat: async () => ({ text: "x", toolCalls: [] }), toolDefs, task: "x", systemPrompt: "s", model: "m", maxSteps: 5, signal: ac.signal });
  assert.equal(res.ok, false);
  assert.equal(res.status, "cancelled");
});
await check("模型调用抛错：如实返回 failed", async () => {
  const res = await runLoop({ chat: async () => { throw new Error("上游 500"); }, toolDefs, task: "x", systemPrompt: "s", model: "m", maxSteps: 5 });
  assert.equal(res.ok, false);
  assert.equal(res.status, "failed");
  assert.ok(res.error.includes("上游 500"));
});
await check("总超时", async () => {
  const res = await runLoop({
    chat: async () => { await new Promise((r) => setTimeout(r, 30)); return { text: "", toolCalls: [{ id: "a", name: "hands_list", arguments: "{}" }] }; },
    toolDefs, task: "x", systemPrompt: "s", model: "m", maxSteps: 5, deadline: Date.now() + 10,
    callTool: async () => ({ ok: true, result: "ok" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "timeout");
});
await check("输出截断：超过上限时截断并标注", async () => {
  let seen = "";
  const res = await runLoop({
    chat: scripted([() => ({ text: "", toolCalls: [{ id: "a", name: "hands_read", arguments: "{}" }] }), (opts) => { seen = opts.messages.find((m) => m.role === "tool").content; return { text: "done", toolCalls: [] }; }]),
    toolDefs, task: "x", systemPrompt: "s", model: "m", maxSteps: 5, maxOutputBytes: 1000,
    callTool: async () => ({ ok: true, result: "字".repeat(3000) }),
  });
  assert.equal(res.ok, true);
  assert.ok(seen.includes("已截断"));
  assert.ok(Buffer.byteLength(seen, "utf8") < 3000);
});

// ── 4. 运行记录 ─────────────────────────────────────
const dir = await mkdtemp(join(tmpdir(), "sa-selftest-"));
const store = new RunStore(dir, { warn() {}, info() {}, error() {} });
await check("保存/读取/追加事件", async () => {
  const id = newRunId(1700000000000);
  assert.ok(validRunId(id));
  await store.save({ id, status: "completed", started: 1, ended: 2, task: "t", steps: 1, usage: {} });
  await store.appendEvent(id, { at: 1, type: "step", step: 1, text: "hi" });
  await store.appendEvent(id, { at: 2, type: "end", status: "completed" });
  const rows = await store.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "completed");
  const ev = await store.readEvents(id);
  assert.equal(ev.total, 2);
  assert.equal(ev.events[0].text, "hi");
});
await check("保留上限：超了删最旧的已完成，运行中不动", async () => {
  const s2 = new RunStore(join(dir, "prune"), {});
  for (let i = 0; i < 5; i++) await s2.save({ id: "sa-2026010" + i + "-aaaa", status: "completed", started: 100 + i });
  await s2.save({ id: "sa-20260109-live", status: "running", started: 1 });
  await s2.prune(3);
  const left = (await s2.list()).map((r) => r.id).sort();
  assert.equal(left.length, 4);
  assert.ok(left.includes("sa-20260109-live"));
});
await check("中断标记：插件启动把 running/queued 标成 interrupted", async () => {
  const s3 = new RunStore(join(dir, "interrupt"), {});
  await s3.save({ id: "sa-20260101-run", status: "running", started: 10 });
  await s3.save({ id: "sa-20260101-q", status: "queued", started: 11 });
  await s3.save({ id: "sa-20260101-done", status: "completed", started: 12 });
  const marked = await s3.markInterrupted();
  assert.equal(marked.length, 2);
  const rows = await s3.list();
  assert.equal(rows.filter((r) => r.status === "interrupted").length, 2);
  assert.equal(rows.find((r) => r.id === "sa-20260101-done").status, "completed");
});
await check("删除只删对应两个文件", async () => {
  const s4 = new RunStore(join(dir, "del"), {});
  await s4.save({ id: "sa-20260102-aaaa", status: "completed", started: 1 });
  await s4.appendEvent("sa-20260102-aaaa", { at: 1, type: "x" });
  assert.equal(await s4.remove("sa-20260102-aaaa"), true);
  assert.equal((await s4.list()).length, 0);
  assert.equal(await s4.remove("../etc/passwd"), false);
});
await check("截断按字节、不切坏中文；摘要压空白", () => {
  const t = truncateBytes("中".repeat(2000), 1000);
  assert.ok(t.truncated);
  assert.ok(!t.text.includes("\uFFFD"));
  assert.ok(Buffer.byteLength(t.text, "utf8") <= 1000);
  assert.equal(summarize("a  \n b\tc", 100), "a b c");
});

// ── 页面抖动回归 ─────────────────────────────────
const { renderRunnerPage } = await import("../lib/page.mjs");
const pageHtml = renderRunnerPage({ readme: "" });
const inlineScript = (pageHtml.match(/<script>([\s\S]*?)<\/script>/) || [])[1] || "";

await check("页面内联脚本：语法能过（new Function 不抛）", () => {
  assert.ok(inlineScript.length > 2000, "内联脚本太短");
  assert.doesNotThrow(() => new Function(inlineScript));
});

await check("页面内联脚本：无变化时不重写 DOM（防 1.8s 轮询重绘抖动）", () => {
  // renderStats / renderCards / showModelNote 都先算签名，命中就 return，不再写 innerHTML
  assert.match(inlineScript, /if \(sig === STATS_SIG\) return;/);
  assert.match(inlineScript, /if \(sig === CARDS_SIG\)/);
  assert.match(inlineScript, /if \(html === MODEL_NOTE_SIG\) return;/);
  // 卡片区只在签名变化后才动；并且用 replaceChildren 一次性换、复用没变的节点
  assert.match(inlineScript, /box\.replaceChildren\(\.\.\.nodes\)/);
  // 不许再有无条件的整块 innerHTML 重写卡片区
  assert.ok(!/\$\("cards"\)\.innerHTML\s*=/.test(inlineScript), "renderCards 仍在无条件重写 cards.innerHTML");
});

await rm(dir, { recursive: true, force: true });
console.log("");
console.log(`结果：${pass} 项通过，${fail} 项失败`);
process.exit(fail ? 1 : 0);