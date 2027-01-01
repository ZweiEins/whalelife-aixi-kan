/*! WhaleLife「子代理」离线自测：不联网、不碰宿主、不调真实模型。
 * 覆盖：配置归一化与校验、模型循环（成功/步数上限/只读拒写/工具不存在/重复调用中止/取消）、运行记录落盘与清理、中断标记。
 * 用法：node selftest.mjs
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfig, validateConfigInput, DEFAULTS, HANDS_TOOLS, MAX_STEPS, MAX_TIMEOUT_SEC, MAX_CONCURRENT } from "../lib/config.mjs";
import { runLoop, buildSystemPrompt } from "../lib/loop.mjs";
import { RunStore, newRunId, validRunId, truncateBytes, summarize, fitMessages, MAX_MESSAGES_BYTES } from "../lib/store.mjs";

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
  assert.equal(c.maxSteps, 500);
  assert.equal(c.timeoutSec, 10);
  assert.equal(c.maxConcurrent, 12);   // 0.1.37：并发上限抬到 12
  assert.equal(c.maxRuns, 1);
  assert.equal(c.defaultMode, "read-only");
  // 0.1.37：未知工具不再被砍掉（白名单可以挂任意宿主工具），只做去重/写法过滤
  assert.deepEqual(c.allowedTools, ["hands_read", "nope"]);
  assert.equal(c.doubao.port, 9223);
});
await check("空工具数组 = 一个工具都不给", () => {
  assert.deepEqual(normalizeConfig({ allowedTools: [] }).allowedTools, []);
});
await check("保存校验：越界数值报错", () => {
  const r = validateConfigInput({ maxSteps: 0, timeoutSec: 5, maxConcurrent: 13, doubao: { checkinTime: "25:00" } }, DEFAULTS);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 4);
});
await check("步数上限：常量与三处用法一致（1–500），正是 500 与 501 的边界", () => {
  assert.equal(MAX_STEPS, 500);
  assert.equal(normalizeConfig({ maxSteps: 500 }).maxSteps, 500);
  assert.equal(normalizeConfig({ maxSteps: 501 }).maxSteps, 500);      // 越界收回 500
  assert.equal(normalizeConfig({ maxSteps: 1 }).maxSteps, 1);
  assert.equal(normalizeConfig({ maxSteps: 0 }).maxSteps, 1);
  // 保存校验：500 通过，501 报错（错误文案里带动态的 MAX_STEPS）
  assert.equal(validateConfigInput({ maxSteps: 500 }, DEFAULTS).ok, true);
  const bad = validateConfigInput({ maxSteps: 501 }, DEFAULTS);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join("|"), /最大步数要在 1 到 500 之间/);
  // 默认值没动
  assert.equal(DEFAULTS.maxSteps, 12);
  assert.equal(normalizeConfig(null).maxSteps, 12);
});
await check("超时上限：10–7200 秒（2 小时），7200 允许、7201 拒；默认 300 没动", () => {
  assert.equal(MAX_TIMEOUT_SEC, 7200);
  assert.equal(normalizeConfig({ timeoutSec: 7200 }).timeoutSec, 7200);
  assert.equal(normalizeConfig({ timeoutSec: 7201 }).timeoutSec, 7200);    // 越界收回上限
  assert.equal(normalizeConfig({ timeoutSec: 999999 }).timeoutSec, 7200);
  assert.equal(normalizeConfig({ timeoutSec: 5 }).timeoutSec, 10);
  assert.equal(validateConfigInput({ timeoutSec: 7200 }, DEFAULTS).ok, true);
  const bad = validateConfigInput({ timeoutSec: 7201 }, DEFAULTS);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join("|"), /超时要 10 到 7200 秒/);
  assert.equal(DEFAULTS.timeoutSec, 300);
  assert.equal(normalizeConfig(null).timeoutSec, 300);
});
await check("并发上限：1–12，12 允许、13 拒；默认 2 没动", () => {
  assert.equal(MAX_CONCURRENT, 12);
  assert.equal(normalizeConfig({ maxConcurrent: 12 }).maxConcurrent, 12);
  assert.equal(normalizeConfig({ maxConcurrent: 13 }).maxConcurrent, 12);  // 越界收回上限
  assert.equal(normalizeConfig({ maxConcurrent: 99 }).maxConcurrent, 12);
  assert.equal(normalizeConfig({ maxConcurrent: 0 }).maxConcurrent, 1);
  assert.equal(validateConfigInput({ maxConcurrent: 12 }, DEFAULTS).ok, true);
  const bad = validateConfigInput({ maxConcurrent: 13 }, DEFAULTS);
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join("|"), /并发上限要 1 到 12/);
  assert.equal(DEFAULTS.maxConcurrent, 2);
  assert.equal(normalizeConfig(null).maxConcurrent, 2);
});
await check("没动的两个上限：maxOutputBytes 200000、maxRuns 500 原样", () => {
  assert.equal(normalizeConfig({ maxOutputBytes: 200000 }).maxOutputBytes, 200000);
  assert.equal(validateConfigInput({ maxOutputBytes: 200001 }, DEFAULTS).ok, false);
  assert.equal(normalizeConfig({ maxRuns: 500 }).maxRuns, 500);
  assert.equal(validateConfigInput({ maxRuns: 501 }, DEFAULTS).ok, false);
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
await check("删除连带删掉 .messages.json（删了就不能再 resume）", async () => {
  const s4 = new RunStore(join(dir, "del"), {});
  await s4.save({ id: "sa-20260102-aaaa", status: "completed", started: 1 });
  await s4.appendEvent("sa-20260102-aaaa", { at: 1, type: "x" });
  await s4.saveMessages("sa-20260102-aaaa", [{ role: "user", content: "hi" }]);
  assert.equal(await s4.hasMessages("sa-20260102-aaaa"), true);
  assert.equal(await s4.remove("sa-20260102-aaaa"), true);
  assert.equal((await s4.list()).length, 0);
  assert.equal(await s4.hasMessages("sa-20260102-aaaa"), false);
  assert.equal(await s4.readMessages("sa-20260102-aaaa"), null);
  assert.equal(await s4.remove("../etc/passwd"), false);
});
await check("对话历史：存得下、读得回；空/坏/没有文件一律 null（老运行续不了）", async () => {
  const s5 = new RunStore(join(dir, "messages"), {});
  const msgs = [{ role: "system", content: "s" }, { role: "user", content: "看文件" },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "hands_read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "内容" }];
  assert.equal(await s5.saveMessages("sa-20260103-aaaa", msgs), true);
  const back = await s5.readMessages("sa-20260103-aaaa");
  assert.equal(back.length, 4);
  assert.equal(back[3].role, "tool");
  assert.equal(back[2].tool_calls[0].function.name, "hands_read");
  assert.equal(await s5.readMessages("sa-20260103-nope"), null);
  assert.equal(await s5.saveMessages("../evil", msgs), false);
  // 空文件/坏 JSON → null，别把脏数据喂给模型
  await writeFile(join(dir, "messages", "sa-20260103-bad.json.messages.json"), "{not json", "utf8");
  assert.equal(await s5.readMessages("sa-20260103-bad"), null);
  await writeFile(join(dir, "messages", "sa-20260103-empty.messages.json"), "[]", "utf8");
  assert.equal(await s5.readMessages("sa-20260103-empty"), null);
});
await check("messagesIndex：有哪些运行留有可续历史（不用整份读）", async () => {
  const s6 = new RunStore(join(dir, "messages"), {});
  const idx = await s6.messagesIndex();
  assert.ok(idx.has("sa-20260103-aaaa"));
  assert.equal(idx.has("sa-20260102-aaaa"), false);
});
await check("history 裁剪：保 system + 最近若干条，不切碎、开头不落在孤立 tool 上", () => {
  const big = (i) => ({ role: i % 2 ? "assistant" : "user", content: "x".repeat(500) });
  const msgs = [{ role: "system", content: "规则" }];
  for (let i = 1; i <= 40; i++) msgs.push({ ...big(i), content: `m${i} ` + "x".repeat(500) });
  const r = fitMessages(msgs, 4000);
  assert.equal(r.truncated, true);
  assert.ok(r.dropped > 0);
  assert.equal(r.messages[0].role, "system");
  assert.match(r.messages[0].content, /历史已裁剪/);   // 裁剪说明写在 system 末尾
  assert.equal(r.messages[1].role !== "tool", true);
  assert.equal(r.messages[r.messages.length - 1].content, msgs[msgs.length - 1].content);   // 最新的一条一定在
  assert.ok(Buffer.byteLength(JSON.stringify(r.messages), "utf8") <= 4000);
  // 不超上限 → 原样返回，一条不动
  const small = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
  const r2 = fitMessages(small, 10000);
  assert.equal(r2.truncated, false);
  assert.equal(r2.dropped, 0);
  assert.equal(r2.messages.length, 2);
  assert.equal(r2.messages, small);
  // 裁剪后开头不能是孤立 tool（对应的 assistant tool_calls 被裁掉了）
  const withTools = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
  for (let i = 0; i < 20; i++) {
    withTools.push({ role: "assistant", content: null, tool_calls: [{ id: "c" + i, type: "function", function: { name: "hands_read", arguments: "{}" } }] });
    withTools.push({ role: "tool", tool_call_id: "c" + i, content: "x".repeat(600) });
  }
  const r3 = fitMessages(withTools, 3000);
  assert.equal(r3.messages[0].role, "system");
  assert.notEqual(r3.messages[1].role, "tool", "裁剪后开头是孤立的 tool 消息，模型会拒");
  assert.ok(MAX_MESSAGES_BYTES >= 512 * 1024);
});
await check("saveMessages 落盘前先按上限裁剪（不会把十几 MB 的历史整份写盘）", async () => {
  const s7 = new RunStore(join(dir, "cap"), {});
  const msgs = [{ role: "system", content: "s" }];
  for (let i = 0; i < 1200; i++) msgs.push({ role: i % 2 ? "assistant" : "user", content: "y".repeat(1000) });  // ≈1.2 MB，超 1 MiB 上限
  await s7.saveMessages("sa-20260104-aaaa", msgs);
  const back = await s7.readMessages("sa-20260104-aaaa");
  assert.ok(back.length < msgs.length, "没裁剪，整份写进去了");
  assert.ok(Buffer.byteLength(JSON.stringify(back), "utf8") <= MAX_MESSAGES_BYTES + 512);
});
await check("孤儿文件：没有 .json 记录的 .messages.json / .events.jsonl 会被清掉", async () => {
  const d = join(dir, "orphan");
  const s8 = new RunStore(d, {});
  await s8.save({ id: "sa-20260105-live", status: "completed", started: 1 });
  await s8.saveMessages("sa-20260105-live", [{ role: "user", content: "x" }]);
  await writeFile(join(d, "sa-20260105-orphan.messages.json"), "[]", "utf8");
  await writeFile(join(d, "sa-20260105-orphan.events.jsonl"), "{}\n", "utf8");
  const gone = await s8.sweepOrphans();
  assert.deepEqual(gone, ["sa-20260105-orphan"]);
  assert.equal(await s8.hasMessages("sa-20260105-orphan"), false);
  assert.equal(await s8.hasMessages("sa-20260105-live"), true);   // 有 .json 记录的不算孤儿，别动
});
await check("prune 连带删 .messages.json（不然清理完磁盘还是涨）", async () => {
  const d = join(dir, "prune2");
  const s9 = new RunStore(d, {});
  for (let i = 0; i < 4; i++) {
    const id = "sa-2026010" + i + "-bbbb";
    await s9.save({ id, status: "completed", started: 100 + i });
    await s9.saveMessages(id, [{ role: "user", content: "x".repeat(50) }]);
  }
  const removed = await s9.prune(2);
  assert.equal(removed.length, 2);
  assert.equal((await s9.messagesIndex()).size, 2);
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

await check("页面：步数/超时/并发输入框与提示都是新上限（500 / 7200 / 12），没有残留 120 / 1800 / 1–5", () => {
  assert.match(pageHtml, /id="s-steps"[^>]*max="500"/);
  assert.match(pageHtml, /id="q-steps"[^>]*max="500"/);
  assert.match(pageHtml, /最大步数（1–500）/);
  assert.match(pageHtml, /id="s-timeout"[^>]*max="7200"/);
  assert.match(pageHtml, /10–7200/);
  assert.match(pageHtml, /id="s-conc"[^>]*max="12"/);
  assert.match(pageHtml, /并发上限（1–12）/);
  // 旧上限不许再出现在页面里
  assert.ok(!/最大步数（1–120）/.test(pageHtml), "页面还留着 1–120");
  assert.ok(!/max="120"/.test(pageHtml), "页面还有 max=120 的输入框");
  assert.ok(!/10–1800/.test(pageHtml), "页面还留着 10–1800");
  assert.ok(!/并发上限（1–5）/.test(pageHtml), "页面还留着 1–5");
  assert.ok(!/最大步数（1–50）/.test(pageHtml), "页面还留着 1–50");
});

await check("页面：接入了 resume（续跑按钮 + 提示条 + 接入说明里的用法/限制）", () => {
  assert.match(pageHtml, /id="q-resume"/);
  assert.match(inlineScript, /data-resume=/);
  assert.match(inlineScript, /RESUME_FROM/);
  assert.match(inlineScript, /resume: resumeFrom/);          // 双入口后：submitRun 用参数传续跑目标
  assert.match(inlineScript, /submitRun\(\{ resumeFrom/);
  // 接入说明里写清用法、老运行续不了、只能接已结束的、豆包续不了
  assert.match(pageHtml, /续跑（resume）/);
  assert.match(pageHtml, /0\.1\.35 之前跑的老运行没留对话历史，续不了|0\.1\.35 之前的老运行没有对话历史，续不了/);
  assert.match(pageHtml, /只能接<b>已结束<\/b>的运行/);
  assert.match(pageHtml, /豆包后端一问一答，续不了/);
  // 群聊卡死那条教训写进已知限制
  assert.match(pageHtml, /群聊里别派长活/);
  assert.match(pageHtml, /32 万多 token/);
});

// ── 豆包图 → 图库 → QQ（gallery/qq 公开服务；群聊只入库给提示，不擅自发）──────────
const QQIMG = await import("../lib/qqimage.mjs");

await check("qqimage：按字节头认格式（png/jpeg/webp/gif）", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);
  const gif = Buffer.from("GIF89a");
  assert.equal(QQIMG.sniffImage(png).mime, "image/png");
  assert.equal(QQIMG.sniffImage(jpg).mime, "image/jpeg");
  assert.equal(QQIMG.sniffImage(webp).mime, "image/webp");
  assert.equal(QQIMG.sniffImage(gif).mime, "image/gif");
  assert.equal(QQIMG.sniffImage(Buffer.from("hello")).mime, "");
});

await check("qqimage：图片 id = sha256 小写 hex（gallery 与 qq 都认这个）", () => {
  const b = Buffer.from("abc");
  assert.equal(QQIMG.imageId(b), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.match(QQIMG.imageId(b), /^[a-f0-9]{64}$/);
});

await check("qqimage：只认 QQ 私聊，从 peer 里取 QQ 号（direct:<号>）", () => {
  assert.equal(QQIMG.isQQSession({ channel: "qq" }), true);
  assert.equal(QQIMG.isQQSession({ channel: "web" }), false);
  assert.equal(QQIMG.isQQSession(undefined), false);
  assert.equal(QQIMG.qqUserIdOf({ channel: "qq", peer: "direct:123456" }), "123456");
  assert.equal(QQIMG.qqUserIdOf({ channel: "qq", peer: "group:123" }), "");
  assert.equal(QQIMG.qqUserIdOf({ channel: "web", peer: "direct:123456" }), "");
});

await check("qqimage：认 QQ 群聊会话（group-chat / qq-group 两种渠道，peer=group:<群号>）", () => {
  assert.equal(QQIMG.qqGroupIdOf({ channel: "group-chat", peer: "group:962935021" }), "962935021");
  assert.equal(QQIMG.qqGroupIdOf({ channel: "group-chat-abc123", peer: "group:962935021" }), "962935021");
  assert.equal(QQIMG.qqGroupIdOf({ channel: "qq-group", peer: "group:1109353325" }), "1109353325");
  assert.equal(QQIMG.qqGroupIdOf({ channel: "qq-group-xyz", peer: "group:1109353325" }), "1109353325");
  assert.equal(QQIMG.qqGroupIdOf({ channel: "qq", peer: "direct:502057295" }), "");
  assert.equal(QQIMG.qqGroupIdOf({ channel: "web", peer: "group:962935021" }), "");
  assert.equal(QQIMG.qqGroupIdOf({ channel: "group-chat", peer: "direct:502057295" }), "");
  assert.equal(QQIMG.isGroupSession({ channel: "group-chat", peer: "group:962935021" }), true);
  assert.equal(QQIMG.isGroupSession({ channel: "qq", peer: "direct:502057295" }), false);
  assert.equal(QQIMG.isQQSession({ channel: "group-chat", peer: "group:962935021" }), false);
});

await check("qqimage：ingestInput / mediaParts / 回执解析", () => {
  const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const inp = QQIMG.ingestInput(buf, { name: "a.png" });
  assert.equal(inp.base64, buf.toString("base64"));
  assert.equal(inp.name, "a.png");
  assert.deepEqual(inp.purposes, ["image"]);
  assert.equal(inp.source, "subagent");
  const parts = QQIMG.mediaParts(buf, QQIMG.imageId(buf));
  assert.equal(parts.length, 1);
  assert.equal(parts[0].type, "image");
  assert.equal(parts[0].mime, "image/png");
  assert.equal(parts[0].asMeme, false);
  assert.equal(QQIMG.mediaParts(Buffer.from("x"), QQIMG.imageId(buf)), null);
  assert.deepEqual(QQIMG.parseIngestResult({ id: QQIMG.imageId(buf) }).ok, true);
  assert.equal(QQIMG.parseIngestResult({ id: "not-hex" }).ok, false);
  assert.equal(QQIMG.parseSendReceipt({ status: "sent", confirmed: true, messageId: "m1" }).ok, true);
  assert.equal(QQIMG.parseSendReceipt({ status: "not_submitted", confirmed: false, error: "白名单" }).ok, false);
  // canRetry：只有 QQ 明确说能重试才透传
  assert.equal(QQIMG.parseSendReceipt({ status: "not_submitted", confirmed: false, canRetry: true }).canRetry, true);
  assert.equal(QQIMG.parseSendReceipt({ status: "uncertain", confirmed: false, canRetry: false }).canRetry, false);
});

await check("qqimage：actionId 稳定（同 run 同图永远同一个，防重）", () => {
  assert.equal(QQIMG.actionIdFor("sa-1", 0), QQIMG.actionIdFor("sa-1", 0));
  assert.notEqual(QQIMG.actionIdFor("sa-1", 0), QQIMG.actionIdFor("sa-1", 1));
  assert.ok(QQIMG.actionIdFor("sa-1", 0).startsWith("subagent:"));
});

await check("qqimage：图库描述带上任务标题并截断（图库上限 500）", () => {
  const d = QQIMG.galleryDescription({ label: "豆包生图", task: "画一只猫" });
  assert.match(d, /豆包生图/);
  assert.ok(d.length <= 400);
  assert.match(QQIMG.galleryDescription({ task: "  画\n 一只\t猫  " }), /画 一只 猫/);
  assert.match(QQIMG.galleryDescription({}), /子代理/);
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const fakeGallery = (calls, idOf) => ({ ingest: async (input, opts) => { calls.push({ input, opts }); return { id: idOf || QQIMG.imageId(PNG) }; } });
const fakeQQ = (calls, receipt) => ({ outboundMediaApiVersion: "1.0.0", sendMedia: async (input, opts) => { calls.push({ input, opts }); return receipt || { status: "sent", confirmed: true, messageId: "qqm1" }; } });
const qqSession = { channel: "qq", peer: "direct:502057295", id: "web_sess1" };
const webSession = { channel: "web", peer: "web_sess", id: "web_sess1" };
const groupSession = { channel: "group-chat", peer: "group:962935021", id: "grp_sess1" };

await check("publishImages：网页会话 → 只入库，不碰 QQ，保留 [[img:本地路径]]", async () => {
  const g = [], q = [];
  const out = await QQIMG.publishImages({ runId: "sa-w", files: [{ path: "E:\\tmp\\a.png", buffer: PNG }], session: webSession, gallery: fakeGallery(g), qq: fakeQQ(q) });
  assert.equal(g.length, 1);
  assert.equal(q.length, 0);
  assert.deepEqual(out.gallery.ids, [QQIMG.imageId(PNG)]);
  assert.equal(out.qq, null);
  assert.equal(out.stripImgMarks, false);
  assert.equal(out.events.length, 1);
  assert.equal(out.events[0].name, "gallery_ingest");
  assert.equal(out.events[0].ok, true);
  assert.equal(g[0].input.base64, PNG.toString("base64"));
  assert.equal(g[0].input.source, "subagent");
  assert.match(g[0].input.description, /子代理/);
  assert.match(out.sendHint, /qq_send_gallery/);
  assert.ok(out.sendHint.includes(QQIMG.imageId(PNG)));
});

await check("publishImages：QQ 群聊 → 入库但不擅自发，只给 group_chat_image 提示", async () => {
  const g = [], q = [];
  const out = await QQIMG.publishImages({ runId: "sa-g", files: [{ path: "E:\\tmp\\a.png", buffer: PNG }], session: groupSession, gallery: fakeGallery(g), qq: fakeQQ(q), groupTool: "group_chat_image" });
  assert.equal(g.length, 1);
  assert.equal(q.length, 0, "群聊不该自动发图");
  assert.deepEqual(out.gallery.ids, [QQIMG.imageId(PNG)]);
  assert.equal(out.qq, null);
  assert.equal(out.stripImgMarks, false);
  assert.match(out.sendHint, /962935021/);
  assert.match(out.sendHint, /group_chat_image/);
  assert.ok(out.sendHint.includes(QQIMG.imageId(PNG)));
  // 没装群聊工具时按默认名写
  const out2 = await QQIMG.publishImages({ runId: "sa-g2", files: [{ path: "a.png", buffer: PNG }], session: { channel: "qq-group", peer: "group:1109353325", id: "s" }, gallery: fakeGallery([]), qq: fakeQQ([]) });
  assert.match(out2.sendHint, /group_chat_image/);
  assert.match(out2.sendHint, /1109353325/);
});

await check("publishImages：QQ 私聊成功 → 入库 + 直发，去掉 [[img:本地路径]]", async () => {
  const g = [], q = [];
  const out = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "E:\\tmp\\a.png", buffer: PNG }], session: qqSession, gallery: fakeGallery(g), qq: fakeQQ(q) });
  assert.equal(out.gallery.ids.length, 1);
  assert.equal(out.qq.ok, true);
  assert.equal(out.stripImgMarks, true);
  assert.equal(out.sendHint, "", "已经发出去了就不再提示主模型发图");
  assert.equal(g.length, 1);
  assert.equal(q.length, 1);
  assert.equal(q[0].input.sessionId, "web_sess1");
  assert.equal(q[0].input.userId, "502057295");
  assert.equal(q[0].input.parts[0].id, QQIMG.imageId(PNG));
  assert.equal(q[0].input.parts[0].asMeme, false);
  assert.ok(q[0].input.actionId.startsWith("subagent:sa-1:"));
  assert.match(out.qq.note, /已发到你的 QQ 私聊/);
});

await check("publishImages：图库没装 → 网页照常（不进库也不报错）；QQ 私聊如实说明、不发送", async () => {
  const q = [];
  const w = await QQIMG.publishImages({ runId: "sa-w2", files: [{ path: "a.png", buffer: PNG }], session: webSession, gallery: undefined, qq: fakeQQ(q) });
  assert.equal(w.gallery, null);
  assert.equal(w.qq, null);
  assert.equal(w.stripImgMarks, false);
  assert.equal(w.events.length, 0, "没试图入库就不写事件");
  const r = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: undefined, qq: fakeQQ(q) });
  assert.equal(r.qq.ok, false);
  assert.match(r.qq.note, /图库/);
  assert.equal(r.stripImgMarks, false);
  assert.equal(q.length, 0);
});

await check("publishImages：QQ 没开放发图接口 → 已入库并给出 qq_send_gallery 提示", async () => {
  const g = [];
  const bad = { outboundMediaApiVersion: "0.9.0", sendMedia: async () => ({ status: "sent", confirmed: true }) };
  const out = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: fakeGallery(g), qq: bad });
  assert.equal(out.gallery.ids.length, 1);
  assert.equal(out.qq.ok, false);
  assert.match(out.qq.note, /QQ/);
  assert.equal(out.stripImgMarks, false);
  assert.match(out.sendHint, /qq_send_gallery/);
});

await check("publishImages：图库或 QQ 抛异常都不连带（不 throw，只报原因）", async () => {
  const q = [];
  const bad = { ingest: async () => { throw new Error("图库忙"); } };
  const r1 = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: bad, qq: fakeQQ(q) });
  assert.equal(r1.qq.ok, false);
  assert.match(r1.qq.note, /入库失败/);
  assert.equal(r1.stripImgMarks, false);
  assert.equal(q.length, 0);
  const g2 = [];
  const badQQ = { outboundMediaApiVersion: "1.0.0", sendMedia: async () => { throw new Error("QQ 掉线"); } };
  const r2 = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: fakeGallery(g2), qq: badQQ });
  assert.equal(r2.qq.ok, false);
  assert.match(r2.qq.note, /发送失败/);
  assert.equal(r2.stripImgMarks, false);
  assert.equal(r2.gallery.ids.length, 1, "QQ 发失败也该记着已入库的 id");
});

await check("publishImages：QQ 回执未确认（not_submitted/uncertain）不算成功，也不去掉本地图标记", async () => {
  const g = [], q = [];
  const r = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: fakeGallery(g), qq: fakeQQ(q, { status: "not_submitted", confirmed: false, error: "好友不在白名单" }) });
  assert.equal(r.qq.ok, false);
  assert.match(r.qq.note, /好友不在白名单/);
  assert.equal(r.stripImgMarks, false);
  // 结果不确定：提示里要求先查回执、别换 actionId 重发
  const r2 = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: fakeGallery(g), qq: fakeQQ(q, { status: "uncertain", confirmed: false, canRetry: false, error: "结果不确定" }) });
  assert.equal(r2.qq.ok, false);
  assert.equal(r2.qq.canRetry, false);
  assert.match(r2.sendHint, /qq_gallery_delivery/);
  assert.match(r2.sendHint, /禁止换 actionId 重发/);
});

await check("publishImages：多张图 → 每张一个 actionId，分别入库发送", async () => {
  const g = [], q = [];
  const PNG2 = Buffer.concat([PNG, Buffer.from([9])]);
  const gal = { ingest: async (input) => { g.push(input); const b = Buffer.from(input.base64, "base64"); return { id: QQIMG.imageId(b) }; } };
  const r = await QQIMG.publishImages({ runId: "sa-2", files: [{ path: "a.png", buffer: PNG }, { path: "b.png", buffer: PNG2 }], session: qqSession, gallery: gal, qq: fakeQQ(q) });
  assert.equal(r.qq.ok, true);
  assert.equal(r.gallery.ids.length, 2);
  assert.equal(g.length, 2);
  assert.equal(q.length, 2);
  assert.notEqual(q[0].input.actionId, q[1].input.actionId);
  assert.equal(q[0].input.parts[0].id, QQIMG.imageId(PNG));
  assert.equal(q[1].input.parts[0].id, QQIMG.imageId(PNG2));
});

await check("publishImages：图库返回的 id 与字节不符 → 不发，别让 QQ 报难懂的错", async () => {
  const q = [];
  const wrongId = "0".repeat(64);
  const r = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: fakeGallery([], wrongId), qq: fakeQQ(q) });
  assert.equal(r.qq.ok, false);
  assert.match(r.qq.note, /不符/);
  assert.equal(q.length, 0);
});

await check("publishImages：拿不到私聊对象（peer 不是 direct:<号>）→ 不发送", async () => {
  const g = [], q = [];
  const r = await QQIMG.publishImages({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: { channel: "qq", peer: "group:1", id: "s" }, gallery: fakeGallery(g), qq: fakeQQ(q) });
  assert.equal(r.qq.ok, false);
  assert.match(r.qq.note, /私聊对象/);
  assert.equal(q.length, 0);
});

await check("deliverImagesToQQ：只对 QQ 私聊（其它会话返回 null）；入库失败时返回原因", async () => {
  const g = [], q = [];
  assert.equal(await QQIMG.deliverImagesToQQ({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: webSession, gallery: fakeGallery(g), qq: fakeQQ(q) }), null);
  assert.equal(await QQIMG.deliverImagesToQQ({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: groupSession, gallery: fakeGallery(g), qq: fakeQQ(q) }), null);
  const r = await QQIMG.deliverImagesToQQ({ runId: "sa-1", files: [{ path: "a.png", buffer: PNG }], session: qqSession, gallery: undefined, qq: fakeQQ(q) });
  assert.equal(r.ok, false);
  assert.match(r.note, /图库/);
});


// ── 联动：自我迭代（selfcare/loop）+ 自我唤醒（selfcare/wake）────────────
const LK = await import("../lib/linkage.mjs");
// 关键：index.ts 在模块加载时就算出 DATA / HOST_ROOT，所以必须在 import 之前把环境变量指好：
//  → WL_SUBAGENT_DATA_DIR = 临时目录（假运行记录绝不写进真实插件 data/）
//  → WL_SUBAGENT_HOST_ROOT = 空临时目录（没有 config.json，fire 必失败，绝不碰真实 WL 的自我唤醒）
const e2eDataDir = await mkdtemp(join(tmpdir(), "wl-sub-selftest-data-"));
const e2eHostDir = await mkdtemp(join(tmpdir(), "wl-sub-selftest-host-"));
process.env.WL_SUBAGENT_DATA_DIR = e2eDataDir;
process.env.WL_SUBAGENT_HOST_ROOT = e2eHostDir;
const { apply: applyPlugin } = await import("../index.ts");

await check("联动：loop_round 的四个字段（by / did / result）拼得对", () => {
  const run = { id: "sa-1", model: "model_waygate_deepseek_v41_flash", label: "查插件清单", task: "读 plugins 目录", status: "completed", text: "一共 41 个插件。", error: "" };
  const a = LK.buildLoopRoundArgs(run, " lp_abc ");
  assert.equal(a.id, "lp_abc");
  assert.equal(a.by, "子代理·waygate_deepseek_v41_flash");
  assert.match(a.did, /查插件清单（完成）$/);
  assert.equal(a.result, "一共 41 个插件。");
  // 没模型名 / 没标题时的退化
  const b = LK.buildLoopRoundArgs({ model: "", label: "", task: "干点活", status: "max_steps", error: "到步数上限（12 步）", text: "做到一半" }, "lp_1");
  assert.equal(b.by, "子代理");
  assert.match(b.did, /干点活（到步数上限）$/);
  assert.match(b.result, /^【到步数上限】到步数上限（12 步）/);
  assert.match(b.result, /已产出：做到一半/);
});

await check("联动：解析 loop_round 的返回（第 N 轮 / 失败 / 纯文本）", () => {
  const p1 = LK.parseLoopRoundResult({ ok: true, result: { ok: true, result: "lp_abc 第 3/5 轮已记（子代理）。\n还差 2 轮。" } });
  assert.equal(p1.ok, true); assert.equal(p1.round, 3); assert.equal(p1.maxRounds, 5);
  const p2 = LK.parseLoopRoundResult({ ok: true, result: JSON.stringify({ ok: true, result: "lp_abc 第 7/10 轮已记（子代理）。" }) });
  assert.equal(p2.round, 7);
  const p3 = LK.parseLoopRoundResult({ ok: false, result: "需要审批；M0 暂不支持审批" });
  assert.equal(p3.ok, false); assert.match(p3.note, /审批/);
  const p4 = LK.parseLoopRoundResult({ ok: true, result: { ok: false, error: "没有这个 loop：lp_zzz" } });
  assert.equal(p4.ok, false); assert.match(p4.note, /没有这个 loop/);
});

await check("联动：wake 参数按设置/显式解析（同步不 fire，除非显式 wake:true）", () => {
  assert.deepEqual(LK.resolveWakeIntent(undefined, { wakeOnDone: false, wakeProfile: "main" }), { wanted: false, profile: "main", explicit: false });
  assert.equal(LK.shouldFireWake({ intent: LK.resolveWakeIntent(undefined, { wakeOnDone: false }), isAsync: true }), false);
  assert.equal(LK.shouldFireWake({ intent: LK.resolveWakeIntent(undefined, { wakeOnDone: true }), isAsync: true }), true);
  assert.equal(LK.shouldFireWake({ intent: LK.resolveWakeIntent(undefined, { wakeOnDone: true }), isAsync: false }), false);
  assert.equal(LK.shouldFireWake({ intent: LK.resolveWakeIntent(true, {}), isAsync: false }), true);
  assert.equal(LK.shouldFireWake({ intent: LK.resolveWakeIntent(false, { wakeOnDone: true }), isAsync: true }), false);
  assert.deepEqual(LK.resolveWakeIntent("p2", {}), { wanted: true, profile: "p2", explicit: true });
  assert.equal(LK.buildWakeBody("sa-x", "main").source, "subagent");
  assert.equal(LK.buildWakeBody("sa-x", "main").id, "sa-x");
  assert.equal(LK.buildWakeBody("sa-x", "main").force, false);
});

await check("联动：loop 调不通/没装时也照常返回（带「未能记到自我迭代：…」并写 loop 事件）", async () => {
  const evs = [];
  const r1 = await LK.applyAfterRunLinks({
    run: { id: "sa-e1", model: "m", label: "活", task: "活", status: "completed", text: "ok" }, loopId: "lp_1",
    wake: { wanted: false, profile: "" }, isAsync: true,
    callTool: async () => { throw new Error("工具不存在"); }, hasTool: () => true,
    fireWake: async () => ({ ok: true, profile: "main" }), emit: async (e) => evs.push(e),
  });
  assert.equal(r1.loop.ok, false);
  assert.match(r1.loop.note, /未能记到自我迭代：工具不存在/);
  assert.equal(evs[0].type, "loop"); assert.equal(evs[0].ok, false); assert.equal(evs[0].id, "lp_1");
  const r2 = await LK.applyAfterRunLinks({
    run: { id: "sa-e2", status: "completed", text: "ok" }, loopId: "lp_2",
    wake: { wanted: false, profile: "" }, isAsync: true,
    callTool: async () => { throw new Error("不该被调用"); }, hasTool: () => false,
    fireWake: async () => ({ ok: true, profile: "main" }), emit: async () => {},
  });
  assert.equal(r2.loop.ok, false);
  assert.match(r2.loop.note, /selfcare\/loop）没装/);
});

await check("联动：先记 loop_round 再 fire 唤醒，顺序对；wake 失败不影响 loop 结果", async () => {
  const order = [];
  const evs = [];
  const r = await LK.applyAfterRunLinks({
    run: { id: "sa-o1", model: "model_x", label: "整理", task: "整理", status: "completed", text: "理好了" }, loopId: "lp_9",
    wake: { wanted: true, profile: "main" }, isAsync: true,
    callTool: async (name, args) => { order.push("call:" + name); assert.equal(args.id, "lp_9"); return { ok: true, result: { ok: true, result: "lp_9 第 2/5 轮已记（子代理·x）。" } }; },
    hasTool: () => true,
    fireWake: async (profile, runId) => { order.push("fire:" + profile + ":" + runId); return { ok: true, profile: "main" }; },
    emit: async (e) => evs.push(e),
  });
  assert.deepEqual(order, ["call:loop_round", "fire:main:sa-o1"]);
  assert.equal(r.loop.ok, true); assert.equal(r.loop.round, 2);
  assert.match(r.loop.note, /已记第 2 轮/);
  assert.equal(r.wake.ok, true);
  assert.match(r.wake.note, /已叫醒 WL（分页 main）/);
  assert.deepEqual(evs.map((e) => e.type), ["loop", "wake"]);
  // wake 失败：loop 仍然 ok，wake 事件写原因
  const r2 = await LK.applyAfterRunLinks({
    run: { id: "sa-o2", status: "completed", text: "x" }, loopId: "lp_9", wake: { wanted: true, profile: "main" }, isAsync: true,
    callTool: async () => ({ ok: true, result: { ok: true, result: "lp_9 第 3/5 轮已记（子代理）。" } }),
    hasTool: () => true, fireWake: async () => { throw new Error("wake/fire 返回 HTTP 500"); }, emit: async () => {},
  });
  assert.equal(r2.loop.ok, true); assert.equal(r2.wake.ok, false);
  assert.match(r2.wake.note, /未能叫醒：wake\/fire 返回 HTTP 500/);
});

// —— 用 mock 的 ctx 走一遍真的 apply(ctx)：全部隔离在临时目录，不碰真实 data/ 也不碰真实宿主 ——
// 关键：WL_SUBAGENT_DATA_DIR 指临时目录（运行记录不写进插件 data/）；
//       WL_SUBAGENT_HOST_ROOT 指一个空目录（没有 config.json → fire 必失败，绝不会打到真实 WL）。
// 每个端到端用例都跑在同一个隔离环境里（DATA/HOST_ROOT 已指向临时目录）；
// 这里只清掉上一轮留下的运行记录，让断言互不干扰。
async function withIsolated(fn) {
  for (const name of ["runs", "images"]) {
    await rm(join(e2eDataDir, name), { recursive: true, force: true });
  }
  return await fn();
}

function makeCtx({ tools = ["hands_list", "hands_read", "hands_write", "hands_run", "hands_node", "loop_round"], reply = "做完了", optionalServices = null } = {}) {
  const names = [...tools];
  const state = { registered: new Map(), calls: [], pages: [], apis: new Map(), optional: [], chat: null };
  const toolList = () => names.map((n) => ({ type: "function", function: { name: n, description: n, parameters: { type: "object", properties: {} } } }));
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    config: { read: async () => ({}), save: async () => {} },
    models: { list: () => [{ id: "model_test_chat", name: "测试模型", model: "test" }] },
    llm: { chat: async (o) => (state.chat ? state.chat(o) : { text: reply, toolCalls: [] }) },
    tools: {
      list: () => toolList(),
      register: (def) => { state.registered.set(def.name, def); return () => {}; },
      call: async (name, args, session) => { state.calls.push({ name, args, session }); return { ok: false, result: `工具不存在：${name}` }; },
    },
    web: {
      api: (path, handler) => { state.apis.set(path, handler); return () => {}; },
      page: (p, h, o) => { state.pages.push({ p, o }); return () => {}; },
    },
    effect: () => () => {},
  };
  if (optionalServices) {
    ctx.optional = (name, listener) => {
      state.optional.push(name);
      const service = optionalServices[name];
      if (service) listener({ service, signal: new AbortController().signal, effect: (fn) => fn() });
      return () => {};
    };
  }
  return { ctx, state };
}

await check("端到端：传 loop + wait:false，异步跑完自动记一轮（返回体提示「跑完自动记到自我迭代」）", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx();
    ctx.tools.call = async (name, args, session) => {
      state.calls.push({ name, args, session });
      if (name === "loop_round") return { ok: true, result: { ok: true, result: `${args.id} 第 4/5 轮已记（${args.by}）。` } };
      return { ok: false, result: "nope" };
    };
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "干点小事", label: "小事", wait: false, loop: "lp_e2e" }, { permission: "full" }));
    assert.equal(out.ok, true);
    assert.match(out.note, /跑完自动记到自我迭代 lp_e2e/);
    for (let i = 0; i < 80 && !state.calls.some((c) => c.name === "loop_round"); i++) await new Promise((r) => setTimeout(r, 50));
    const hit = state.calls.find((c) => c.name === "loop_round");
    assert.ok(hit, "异步跑完没调 loop_round");
    assert.equal(hit.args.id, "lp_e2e");
    assert.equal(hit.session.permission, "full");
    const st = JSON.parse(await state.registered.get("subagent_status").run({ id: out.id }));
    const loopEv = st.events.find((e) => e.type === "loop");
    assert.ok(loopEv, "事件轨迹里没有 loop 事件");
    assert.equal(loopEv.ok, true);
    assert.equal(loopEv.round, 4);
  });
});

await check("端到端：同步 wait:true 也记一轮，返回体里带「已记第 N 轮」", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "同步做完了" });
    ctx.tools.call = async (name, args, session) => {
      state.calls.push({ name, args, session });
      if (name === "loop_round") return { ok: true, result: { ok: true, result: `${args.id} 第 1/3 轮已记（${args.by}）。` } };
      return { ok: false, result: "nope" };
    };
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "同步活", label: "同步", loop: "lp_sync" }, { permission: "full" }));
    assert.equal(out.ok, true);
    assert.equal(out.status, "completed");
    assert.equal(out.loop.ok, true);
    assert.equal(out.loop.round, 1);
    assert.match(out.note, /已记第 1 轮/);
    const hit = state.calls.find((c) => c.name === "loop_round");
    assert.ok(hit, "同步运行没调 loop_round");
    assert.equal(hit.args.id, "lp_sync");
    assert.equal(hit.args.by, "子代理·test_chat");
  });
});

await check("端到端：到步数上限也照样记一轮（did/result 里带状态和错误）", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx();
    let turn = 0;
    state.chat = () => ({ text: "我继续读", toolCalls: [{ id: "c" + (turn++), name: "hands_read", arguments: JSON.stringify({ path: "a" + turn }) }] });
    ctx.tools.call = async (name, args, session) => {
      state.calls.push({ name, args, session });
      if (name === "loop_round") return { ok: true, result: { ok: true, result: `${args.id} 第 2/9 轮已记（${args.by}）。` } };
      return { ok: true, result: "文件内容" };
    };
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "读到上限", label: "超步数", loop: "lp_fail", max_steps: 2 }, { permission: "full" }));
    assert.equal(out.status, "max_steps");
    const hit = state.calls.find((c) => c.name === "loop_round");
    assert.ok(hit, "max_steps 没记 loop_round");
    assert.match(hit.args.did, /（到步数上限）$/);
    assert.match(hit.args.result, /【到步数上限】/);
    assert.equal(out.loop.ok, true);
    assert.match(out.note, /已记第 2 轮/);
  });
});

await check("端到端：resume 续跑接上旧对话历史，不是新开一个", async () => {
  await withIsolated(async () => {
    const seen = [];
    const { ctx, state } = makeCtx();
    ctx.tools.call = async (name, args, session) => {
      state.calls.push({ name, args, session });
      return { ok: true, result: "文件内容" };
    };
    let turn = 0;
    state.chat = (o) => {
      seen.push(JSON.parse(JSON.stringify(o.messages)));
      turn += 1;
      if (turn === 1) return { text: "", toolCalls: [{ id: "c1", name: "hands_list", arguments: JSON.stringify({ path: "z" }) }] };
      return { text: "第一次干完", toolCalls: [] };
    };
    await applyPlugin(ctx);
    const a = JSON.parse(await state.registered.get("subagent_run").run({ task: "第一段活", label: "第一段" }, { permission: "full" }));
    assert.equal(a.ok, true);
    assert.equal(a.resume, undefined);

    // 续跑：同一个代理接着聊
    state.chat = (o) => {
      seen.push(JSON.parse(JSON.stringify(o.messages)));
      return { text: "接着上次的干完了", toolCalls: [] };
    };
    const b = JSON.parse(await state.registered.get("subagent_run").run({ task: "接着干", resume: a.id }, { permission: "full" }));
    assert.equal(b.ok, true, JSON.stringify(b));
    assert.equal(b.resume, a.id);
    assert.equal(b.id !== a.id, true);
    assert.equal(b.text, "接着上次的干完了");
    const lastMsgs = seen[seen.length - 1];
    assert.ok(lastMsgs.some((m) => m.role === "tool" && String(m.content).includes("文件内容")), "续跑没有带上旧的工具结果");
    assert.equal(lastMsgs[lastMsgs.length - 1].role, "user");
    assert.match(lastMsgs[lastMsgs.length - 1].content, /接着干/);
    assert.equal(lastMsgs.filter((m) => m.role === "system").length, 1);
  });
});

await check("端到端：resume 指到不存在的/还在跑的运行会如实报错", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "完" });
    await applyPlugin(ctx);
    const b = JSON.parse(await state.registered.get("subagent_run").run({ task: "接着干", resume: "sa-nope" }, { permission: "full" }));
    assert.equal(b.ok, false);
    assert.match(b.error, /没有这条运行可续/);
  });
});

await check("端到端：resume 的边界——排队中/豆包/老运行没历史/非法 id 都如实报错，不偷偷新开", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "完" });
    await applyPlugin(ctx);
    // 先把仓库塞几条假运行（直接写 data/runs）
    const { RunStore } = await import("../lib/store.mjs");
    const st = new RunStore(join(e2eDataDir, "runs"), {});
    // ① 排队中（内存里 live）
    await st.save({ id: "sa-20260110-old1", status: "completed", started: 1, backend: "llm", model: "model_test_chat" });
    await st.saveMessages("sa-20260110-old1", [{ role: "system", content: "s" }, { role: "user", content: "旧任务" }]);
    // ② 老运行：有 .json、没 messages（0.1.35 之前跑的那种）
    await st.save({ id: "sa-20260110-nomsg", status: "completed", started: 2, backend: "llm", model: "model_test_chat" });
    // ③ 豆包后端
    await st.save({ id: "sa-20260110-db", status: "completed", started: 3, backend: "doubao", model: "doubao" });
    await st.saveMessages("sa-20260110-db", [{ role: "system", content: "s" }, { role: "user", content: "画图" }]);
    // ④ 还在输/排队
    await st.save({ id: "sa-20260110-run", status: "running", started: 4, backend: "llm", model: "model_test_chat" });
    await st.saveMessages("sa-20260110-run", [{ role: "user", content: "x" }]);

    const run = state.registered.get("subagent_run").run;
    const r1 = JSON.parse(await run({ resume: "sa-20260110-nomsg" }, { permission: "full" }));
    assert.equal(r1.ok, false);
    assert.match(r1.error, /没留下可续的对话历史/);
    const r2 = JSON.parse(await run({ resume: "sa-20260110-db" }, { permission: "full" }));
    assert.equal(r2.ok, false);
    assert.match(r2.error, /豆包后端/);
    const r3 = JSON.parse(await run({ resume: "sa-20260110-run" }, { permission: "full" }));
    assert.equal(r3.ok, false);
    assert.match(r3.error, /还在跑\/排队/);
    const r4 = JSON.parse(await run({ resume: "sa-..bad" }, { permission: "full" }));
    assert.equal(r4.ok, false);
    assert.match(r4.error, /ID 无效/);
    // 以上都不该私自新开一条
    const after = await st.list();
    assert.equal(after.length, 4);
    // 空的 task + 没有 resume → 照旧报 task 不能为空
    const r5 = JSON.parse(await run({}, { permission: "full" }));
    assert.equal(r5.ok, false);
    assert.match(r5.error, /task 不能为空/);
  });
});

await check("端到端：resume 时 system 提示按本次的 mode 重新生成（只读→可写不能还按旧提示）", async () => {
  await withIsolated(async () => {
    const seen = [];
    const { ctx, state } = makeCtx();
    state.chat = (o) => { seen.push(JSON.parse(JSON.stringify(o.messages))); return { text: "好", toolCalls: [] }; };
    await applyPlugin(ctx);
    const a = JSON.parse(await state.registered.get("subagent_run").run({ task: "只读活", mode: "read-only" }, { permission: "full" }));
    assert.equal(a.ok, true);
    const b = JSON.parse(await state.registered.get("subagent_run").run({ task: "改成可写", mode: "workspace-write", resume: a.id }, { permission: "full" }));
    assert.equal(b.ok, true);
    const first = seen[0][0];
    const last = seen[seen.length - 1][0];
    assert.equal(first.role, "system");
    assert.ok(/只读/.test(first.content), "第一次应当是只读提示");
    assert.ok(/可写/.test(last.content), "续跑那次应当换成可写提示");
    assert.equal(seen[seen.length - 1].filter((m) => m.role === "system").length, 1, "续跑不该带两条 system");
  });
});

await check("端到端：同一条旧运行被续两次——各自独立、互不串，旧的历史文件不被改写", async () => {
  await withIsolated(async () => {
    const seen = [];
    const { ctx, state } = makeCtx();
    let turn = 0;
    state.chat = (o) => { seen.push(JSON.parse(JSON.stringify(o.messages))); turn += 1; return { text: "第一次干完", toolCalls: [] }; };
    await applyPlugin(ctx);
    const a = JSON.parse(await state.registered.get("subagent_run").run({ task: "原本的活" }, { permission: "full" }));
    assert.equal(a.ok, true);

    const { RunStore } = await import("../lib/store.mjs");
    const st = new RunStore(join(e2eDataDir, "runs"), {});
    const before = JSON.stringify(await st.readMessages(a.id));

    state.chat = (o) => { seen.push(JSON.parse(JSON.stringify(o.messages))); return { text: "分支一", toolCalls: [] }; };
    const b1 = JSON.parse(await state.registered.get("subagent_run").run({ task: "分支一", resume: a.id }, { permission: "full" }));
    state.chat = (o) => { seen.push(JSON.parse(JSON.stringify(o.messages))); return { text: "分支二", toolCalls: [] }; };
    const b2 = JSON.parse(await state.registered.get("subagent_run").run({ task: "分支二", resume: a.id }, { permission: "full" }));

    assert.equal(b1.ok, true); assert.equal(b2.ok, true);
    assert.notEqual(b1.id, b2.id);
    assert.equal(b1.resume, a.id); assert.equal(b2.resume, a.id);
    // 旧的历史文件没被改写（只读）
    assert.equal(JSON.stringify(await st.readMessages(a.id)), before);
    // 两个续跑各自有一份历史，最后一条 user 分别是「分支一」「分支二」——没串
    const m1 = await st.readMessages(b1.id);
    const m2 = await st.readMessages(b2.id);
    assert.match(String(m1[m1.length - 1].content), /分支一/);
    assert.match(String(m2[m2.length - 1].content), /分支二/);
    assert.ok(!m1.some((m) => /分支二/.test(String(m.content))), "分支一的上下文里混进了分支二");
  });
});

await check("端到端：resume 时 task 留空也能接着跑（补一句 user，结尾不会落在 assistant 上）", async () => {
  await withIsolated(async () => {
    let msgs = null;
    const { ctx, state } = makeCtx({ reply: "做完了" });
    await applyPlugin(ctx);
    const a = JSON.parse(await state.registered.get("subagent_run").run({ task: "第一段" }, { permission: "full" }));
    assert.equal(a.ok, true);
    state.chat = (o) => { msgs = JSON.parse(JSON.stringify(o.messages)); return { text: "接着做完了", toolCalls: [] }; };
    const b = JSON.parse(await state.registered.get("subagent_run").run({ resume: a.id }, { permission: "full" }));
    assert.equal(b.ok, true, JSON.stringify(b));
    assert.equal(b.resume, a.id);
    assert.equal(msgs[msgs.length - 1].role, "user", "结尾得是 user，不能拿 assistant 结尾去调模型");
    assert.equal(msgs.filter((m) => m.role === "system").length, 1);
  });
});

await check("端到端：重启后 interrupted 的运行（落过历史）仍能 resume", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "重启后接着干完了" });
    const { RunStore } = await import("../lib/store.mjs");
    const st = new RunStore(join(e2eDataDir, "runs"), {});
    // 模拟：上次跑到一半被中断（.json 是 running，带一份历史）
    await st.save({ id: "sa-20260111-intr", status: "running", started: 1, backend: "llm", model: "model_test_chat", task: "跑一半", steps: 2, maxSteps: 12, usage: { prompt: 0, completion: 0, total: 0, cached: 0 }, text: "", mode: "read-only", tools: ["hands_list", "hands_read"] });
    await st.saveMessages("sa-20260111-intr", [{ role: "system", content: "s" }, { role: "user", content: "跑一半" }, { role: "assistant", content: "做到一半" }]);
    await applyPlugin(ctx);   // apply 会 markInterrupted
    const rows = await st.list();
    assert.equal(rows.find((r) => r.id === "sa-20260111-intr").status, "interrupted");
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "接着跑完", resume: "sa-20260111-intr" }, { permission: "full" }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.resume, "sa-20260111-intr");
    // 单条查询里 resumable 为真，且带一句 resumeHint
    const stt = JSON.parse(await state.registered.get("subagent_status").run({ id: "sa-20260111-intr" }));
    assert.equal(stt.resumable, true);
    assert.match(stt.resumeHint, /resume/);
  });
});

await check("端到端：删掉运行记录后就不能再 resume 它；列表里的 resumable 反映真实可续性", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "做完了" });
    await applyPlugin(ctx);
    const a = JSON.parse(await state.registered.get("subagent_run").run({ task: "先干一段" }, { permission: "full" }));
    const list1 = JSON.parse(await state.registered.get("subagent_list").run({}));
    assert.equal(list1.runs.find((r) => r.id === a.id).resumable, true);
    const del = JSON.parse(await state.registered.get("subagent_delete").run({ id: a.id }));
    assert.equal(del.ok, true);
    const again = JSON.parse(await state.registered.get("subagent_run").run({ task: "接着干", resume: a.id }, { permission: "full" }));
    assert.equal(again.ok, false);
    assert.match(again.error, /没有这条运行可续/);
  });
});

await check("端到端：不传 loop 就完全不调 loop_round，也不 fire 唤醒", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "普通回答" });
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "普通活", label: "普通" }, { permission: "full" }));
    assert.equal(out.status, "completed");
    assert.equal(state.calls.some((c) => c.name === "loop_round"), false);
    assert.equal(out.loop, undefined);
    assert.equal(out.wake, undefined);
    assert.equal(out.note, undefined);
  });
});

await check("端到端：wake 插件没装（工具清单里没有 self_wake_status）→ 只记 wake 事件，运行照样成功", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "完事", tools: ["hands_list", "hands_read", "hands_write", "hands_run", "hands_node", "loop_round"] });
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "要叫醒的活", label: "叫醒", wait: false, wake: true, loop: "lp_w" }, { permission: "full" }));
    assert.equal(out.ok, true);
    assert.match(out.note, /跑完自动叫醒 WL/);
    for (let i = 0; i < 80 && !state.calls.some((c) => c.name === "loop_round"); i++) await new Promise((r) => setTimeout(r, 50));
    const st = JSON.parse(await state.registered.get("subagent_status").run({ id: out.id }));
    const wakeEv = st.events.find((e) => e.type === "wake");
    assert.ok(wakeEv, "事件轨迹里没有 wake 事件");
    assert.equal(wakeEv.ok, false);
    assert.match(wakeEv.note, /未能叫醒：.*selfcare\/wake）没装/);
    assert.equal(st.run.status, "completed");
  });
});

await check("端到端：同步默认不 fire（显式 wake:true 才会试一次，且必然失败在空宿主目录）", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "同步返回", tools: ["hands_list", "hands_read", "hands_write", "hands_run", "hands_node", "self_wake_status", "loop_round"] });
    state.registered.set("self_wake_status", {});
    await applyPlugin(ctx);
    const sync = JSON.parse(await state.registered.get("subagent_run").run({ task: "同步活", label: "同步", wake: true }, { permission: "full" }));
    assert.equal(sync.wake.ok, false);
    assert.match(sync.wake.note, /未能叫醒/);
    assert.match(sync.wake.note, /config\.json/);
    const sync2 = JSON.parse(await state.registered.get("subagent_run").run({ task: "同步活2" }, { permission: "full" }));
    assert.equal(sync2.wake, undefined);
  });
});

await check("端到端：设置 wakeOnDone 打开 → 异步跑完自动尝试 fire（空宿主目录 → 降级成 wake 事件）", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "异步完", tools: ["hands_list", "hands_read", "hands_write", "hands_run", "hands_node", "self_wake_status", "loop_round"] });
    ctx.config.read = async () => ({ wakeOnDone: true, wakeProfile: "main" });
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "异步叫醒", wait: false }, { permission: "full" }));
    assert.equal(out.ok, true);
    assert.match(out.note, /跑完自动叫醒 WL/);
    for (let i = 0; i < 80; i++) {
      const st = JSON.parse(await state.registered.get("subagent_status").run({ id: out.id }));
      if (st.events.some((e) => e.type === "wake")) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const st = JSON.parse(await state.registered.get("subagent_status").run({ id: out.id }));
    const wakeEv = st.events.find((e) => e.type === "wake");
    assert.ok(wakeEv, "设置 wakeOnDone 打开后异步跑完没有 wake 事件");
    assert.equal(wakeEv.ok, false);
    assert.match(wakeEv.note, /未能叫醒/);
    assert.equal(st.run.status, "completed");
  });
});

await check("页面：设置页有 wake 开关/分页输入，接入说明里有 loop / wake / 自我迭代 / 自我唤醒", () => {
  const html = renderRunnerPage({ readme: "" });
  assert.match(html, /id="s-wake-on-done"/);
  assert.match(html, /id="s-wake-profile"/);
  assert.match(html, /跑完联动（可选）/);
  assert.match(html, /和自我迭代 \/ 自我唤醒拼起来/);
  assert.match(html, /loop_round/);
  assert.match(html, /selfcare\/wake\/fire/);
  assert.match(html, /<code>loop<\/code>（自我迭代 loop id/);
});

await check("README 里写了 loop / wake / 两节联动说明", async () => {
  const md = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.match(md, /## 和自我迭代（selfcare\/loop）拼起来/);
  assert.match(md, /## 和自我唤醒（selfcare\/wake）拼起来/);
  assert.match(md, /`loop`/);
  assert.match(md, /`wake`/);
  assert.match(md, /loop_round/);
  assert.match(md, /selfcare\/wake\/fire/);
  assert.match(md, /wakeOnDone/);
  assert.match(md, /wakeProfile/);
  assert.match(md, /别再去自己调 `loop_round`|就别再自己调 `loop_round`/);
});

await rm(dir, { recursive: true, force: true });
// ── 端到端：apply(ctx) 装配可选服务 + state.imageOut ──────────────────────────
// 豆包后端在 startRun 里直接调 lib/doubao.mjs 的 doubaoAsk（要真连豆包 CDP 9223），离线测不了；
// 所以这里只验「apply 的装配部分」，出图 → 入库 → 发 QQ 的链路由上面 publishImages 的用例覆盖。
await check("端到端：apply(ctx) 装了 ctx.optional → state.imageOut 反映图库/QQ/群聊工具", async () => {
  await withIsolated(async () => {
    const g = [], q = [];
    const { ctx, state } = makeCtx({
      optionalServices: {
        gallery: fakeGallery(g),
        qq: fakeQQ(q),
      },
    });
    await applyPlugin(ctx);
    assert.deepEqual(state.optional.sort(), ["gallery", "qq"]);
    const api = state.apis.get("/plugins/buddy-credits/subagent/state");
    assert.ok(api, "没注册 /state 接口");
    let body = null;
    await api({}, { writeHead() {}, end(s) { body = s; } });
    const j = JSON.parse(body);
    assert.equal(j.ok, true);
    assert.equal(j.imageOut.gallery, true);
    assert.equal(j.imageOut.qq, true);
  });
});

await check("端到端：图库/QQ 都没装 → state.imageOut 为 false，插件照样启动（不因可选依赖挂掉）", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx();
    await applyPlugin(ctx);
    // 老宿主没有 ctx.optional：不该抛、不该注册坏东西
    assert.equal(state.optional.length, 0);
    const api = state.apis.get("/plugins/buddy-credits/subagent/state");
    let body = null;
    await api({}, { writeHead() {}, end(s) { body = s; } });
    const j = JSON.parse(body);
    assert.equal(j.imageOut.gallery, false);
    assert.equal(j.imageOut.qq, false);
  });
});

await check("端到端：图库服务坏了（ingest 抛）→ apply 仍 active，state.imageOut 只看接口在不在", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ optionalServices: { gallery: { ingest: async () => { throw new Error("图库忙"); } } } });
    await applyPlugin(ctx);
    const api = state.apis.get("/plugins/buddy-credits/subagent/state");
    let body = null;
    await api({}, { writeHead() {}, end(s) { body = s; } });
    const j = JSON.parse(body);
    assert.equal(j.ok, true);
    assert.equal(j.imageOut.gallery, true);
    assert.equal(j.imageOut.qq, false);
  });
});


// ── 0.1.37 工具自由配置 + 中文短名 + 页面 ────────────────────────────
const TL = await import("../lib/tool-labels.mjs");
const CFG = await import("../lib/config.mjs");

await check("0.1.37 配置：allowedTools 不再被砍成那 5 个 hands（任意宿主工具都收）", () => {
  const c = normalizeConfig({ allowedTools: ["hands_read", "draw", "qq_send_gallery", "inscription_search"] });
  assert.deepEqual(c.allowedTools, ["hands_read", "draw", "qq_send_gallery", "inscription_search"]);
  // 顺序保留、去重
  const d = normalizeConfig({ allowedTools: ["draw", "hands_read", "draw", "qq_say"] });
  assert.deepEqual(d.allowedTools, ["draw", "hands_read", "qq_say"]);
});
await check("0.1.37 配置：老配置三种形态都不读坏（空 / 只有手工具 / 带未知工具）", () => {
  assert.deepEqual(normalizeConfig({ allowedTools: [] }).allowedTools, []);
  assert.deepEqual(normalizeConfig({ allowedTools: [...HANDS_TOOLS] }).allowedTools, HANDS_TOOLS);
  const legacy = normalizeConfig({ allowedTools: ["hands_read", "some_old_tool"] });
  assert.deepEqual(legacy.allowedTools, ["hands_read", "some_old_tool"]);   // 未知工具留着不报错
  // 没有 allowedTools 字段 → 默认还是那 5 个 hands（老用户不裸奔）
  assert.deepEqual(normalizeConfig({}).allowedTools, HANDS_TOOLS);
});
await check("0.1.37 配置：写法不对的工具名被丢、超长的封顶、字符串也行", () => {
  assert.deepEqual(normalizeConfig({ allowedTools: ["ok_tool", "Bad-Name!", "  ", "draw"] }).allowedTools, ["ok_tool", "draw"]);
  assert.deepEqual(normalizeConfig({ allowedTools: "draw\nqq_say,hands_read" }).allowedTools, ["draw", "qq_say", "hands_read"]);
  const many = Array.from({ length: CFG.MAX_ALLOWED_TOOLS + 20 }, (_, i) => "t" + i);
  assert.equal(normalizeConfig({ allowedTools: many }).allowedTools.length, CFG.MAX_ALLOWED_TOOLS);
  // 保存校验：超上限要报错（不是静默截断）
  const over = validateConfigInput({ allowedTools: many }, normalizeConfig(null));
  assert.equal(over.ok, false);
  assert.match(over.errors.join("|"), /工具勾太多了/);
});
await check("0.1.37 保存校验：任意工具都通过；写法不对才报错（不认「宿不认得」）", () => {
  const ok = validateConfigInput({ allowedTools: ["draw", "qq_send_gallery", "whatever_new_tool"] }, normalizeConfig(null));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.allowedTools, ["draw", "qq_send_gallery", "whatever_new_tool"]);
  const bad = validateConfigInput({ allowedTools: ["draw", "not a tool"] }, normalizeConfig(null));
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join("|"), /工具名写法不对/);
});
await check("0.1.37 写类判断：那三条 hands 一定算；画图/发消息/写盘也算；查询类不算", () => {
  for (const n of ["hands_write", "hands_run", "hands_node"]) assert.equal(TL.isWriteToolName(n), true, n);
  for (const n of ["draw", "draw_batch", "qq_send_gallery", "qq_send_message", "qq_group_say", "selfie", "self_portrait", "image_text", "loop_round", "computer_task", "whale_song_sing"]) {
    assert.equal(TL.isWriteToolName(n), true, n + " 应是写类");
  }
  for (const n of ["hands_list", "hands_read", "draw_task", "image_view", "qq_group_read", "qq_list_recipients", "inscription_search", "studio_workflow", "image_workflows", "subagent_status", "self_wake_status", "search_web"]) {
    assert.equal(TL.isWriteToolName(n), false, n + " 不该算写类");
  }
});
await check("0.1.37 中文短名：内置表覆盖 hands 5 个 + 常见工具；查不到返回空（不编）", () => {
  for (const n of HANDS_TOOLS) assert.ok(TL.TOOL_LABELS[n], n + " 应有中文短名");
  assert.equal(TL.TOOL_LABELS.hands_list, "列目录");
  assert.equal(TL.TOOL_LABELS.hands_read, "读文件");
  assert.equal(TL.TOOL_LABELS.hands_write, "写文件");
  assert.equal(TL.TOOL_LABELS.hands_run, "跑命令");
  assert.equal(TL.TOOL_LABELS.hands_node, "跑脚本");
  assert.ok(TL.TOOL_LABELS.draw && TL.TOOL_LABELS.inscription_search && TL.TOOL_LABELS.qq_send_gallery);
  assert.equal(TL.TOOL_LABELS.totally_unknown_tool, undefined);
  assert.ok(Object.keys(TL.TOOL_LABELS).length >= 80, "内置短名表太少");
});
await check("0.1.37 中文短名：宿主描述里抽一句（短、纯中文优先、不编）", () => {
  assert.equal(TL.shortLabelFromDescription("列出目录内容。path 省略时列出工作目录；depth 为递归层数，默认 1。"), "列出目录内容");
  assert.equal(TL.shortLabelFromDescription("hello world"), "");              // 纯英文不给中文
  assert.equal(TL.shortLabelFromDescription(""), "");
  const long = TL.shortLabelFromDescription("这是一段特别特别长的中文工具描述，长到超过二十四个字的上限了，应该被截断掉");
  assert.ok(long.length <= TL.SHORT_MAX, "应截到 SHORT_MAX 以内，实得 " + long.length);
  assert.ok(long.endsWith("…"), "截断了应带省略号");
});
await check("0.1.37 分组：hand/image/qq/memory/agent/web/voice/other 归得对", () => {
  assert.equal(TL.groupOfTool("hands_read"), "hand");
  assert.equal(TL.groupOfTool("draw"), "image");
  assert.equal(TL.groupOfTool("studio_workflow"), "image");
  assert.equal(TL.groupOfTool("qq_send_gallery"), "qq");
  assert.equal(TL.groupOfTool("inscription_search"), "memory");
  assert.equal(TL.groupOfTool("subagent_run"), "agent");
  assert.equal(TL.groupOfTool("search_web"), "web");
  assert.equal(TL.groupOfTool("speak"), "voice");
  assert.equal(TL.groupOfTool("whatever_else"), "other");
});
await check("0.1.37 工具目录：卡片带中文短名/是否写类/是否已选/是否可用，已选置顶", () => {
  const tools = [
    { name: "hands_read", description: "读取文本文件。offset 为起始行……" },
    { name: "draw", description: "画一张图（也用来生成照片）。" },
    { name: "custom_tool", description: "自定义工具的中文说明。其余的话。" },
    { name: "en_only", description: "do something nice" },
  ];
  const cat = TL.toolCatalog(tools, ["draw", "gone_tool"], new Set(["hands_read", "draw", "custom_tool", "en_only"]));
  const by = Object.fromEntries(cat.cards.map((c) => [c.name, c]));
  assert.equal(by.hands_read.label, "读文件");                 // 内置表优先（hands_read = 读文件）
  assert.equal(by.draw.label, "画一张图");
  assert.equal(by.custom_tool.label, "自定义工具的中文说明");   // 从宿主描述里抽
  assert.equal(by.en_only.label, "");                          // 纯英文 → 没有中文短名
  assert.equal(by.hands_read.write, false);
  assert.equal(by.draw.write, true);
  assert.equal(by.draw.selected, true);
  assert.equal(by.hands_read.selected, false);
  assert.equal(by.gone_tool.selected, true);                   // 选过但宿主没有
  assert.equal(by.gone_tool.installed, false);
  assert.equal(cat.cards[0].selected, true, "已选的应排在最前面");
  assert.ok(cat.groups.length > 0 && cat.groups.every((g) => g.id && g.title));
});
await check("0.1.37 页面：工具区有搜索框/全选/清空/计数/分组骨架，不再写死 5 个 hands 复选框", () => {
  assert.match(pageHtml, /id="s-tool-q"/);
  assert.match(pageHtml, /id="s-tools-all"/);
  assert.match(pageHtml, /id="s-tools-none"/);
  assert.match(pageHtml, /id="s-tools-count"/);
  assert.match(pageHtml, /id="s-tools"/);
  assert.match(pageHtml, /搜工具：中文名或英文名都行/);
  assert.ok(!/data-tool value="hands_list"/.test(pageHtml), "页面上不该再写死 hands_list 复选框");
});
await check("0.1.37 页面脚本：工具面板相关函数都在（renderTools/initToolPanel/toolMatches）", () => {
  assert.match(inlineScript, /function renderTools\(\)/);
  assert.match(inlineScript, /function initToolPanel\(\)/);
  assert.match(inlineScript, /function toolMatches\(/);
  assert.match(inlineScript, /function toolGroupTitle\(/);
  assert.match(inlineScript, /TOOL_SEL = new Set\(/);
  assert.match(inlineScript, /data-tool/);
  assert.match(inlineScript, /c\.label/);                       // 中文短名从接口拿，不是写死
  assert.match(inlineScript, /s-tool-q/);                        // 搜索框接线
  assert.match(inlineScript, /initToolPanel\(\);/);              // fillSettings 里调它
  assert.match(inlineScript, /const tools = \[\.\.\.TOOL_SEL\];/);   // 保存走 TOOL_SEL
});
await check("0.1.37 页面：只读/可写切换会重算「真给几个工具」，空状态有文案", () => {
  assert.match(inlineScript, /真给模型的是/);
  assert.match(inlineScript, /宿主没有可用工具/);
  assert.match(inlineScript, /没有匹配「/);
  assert.match(inlineScript, /已选 <b>/);
});
await check("过程按钮：再点一次收起过程，同时停掉轮询", () => {
  assert.match(inlineScript, /\(chainSel \? "收起" : "看过程"\)/);   // 链里任一条选中 → 这张卡显示「收起」
  assert.match(inlineScript, /if \(SELECTED === id\) \{[\s\S]*?SELECTED = null;[\s\S]*?clearInterval\(PROC_TIMER\)/);
  assert.match(inlineScript, /procBox\.hidden = true/);
});
await check("0.1.37 页面：工具分组标题可点击展开/收起，搜索时全部展开，默认全收起并记住展开状态", () => {
  assert.match(inlineScript, /TOOL_OPEN/);
  assert.match(inlineScript, /data-toggle-group/);
  assert.match(pageHtml, /\.tw-g\.closed>h5::before/);
  assert.match(inlineScript, /!q && !TOOL_OPEN\.has\(g\.id\)/);
  assert.match(inlineScript, /localStorage\.getItem\(TOOL_OPEN_KEY/);
  assert.match(inlineScript, /localStorage\.setItem\(TOOL_OPEN_KEY/);
  assert.match(inlineScript, /loadToolOpen\(\)/);
});
await check("0.1.37 state 接口：带 tools.cards（含 label/写类/已选/可用）+ groups + selectedCount", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "ok", tools: ["hands_list", "hands_read", "hands_write", "draw", "qq_send_gallery"] });
    await applyPlugin(ctx);
    const api = state.apis.get("/plugins/buddy-credits/subagent/state");
    let body = null;
    await api({}, { writeHead() {}, end(s) { body = s; } });
    const j = JSON.parse(body);
    assert.equal(j.ok, true);
    assert.ok(j.tools && Array.isArray(j.tools.cards), "state 应带 tools.cards");
    const names = j.tools.cards.map((c) => c.name);
    assert.ok(names.includes("draw") && names.includes("hands_list"));
    const draw = j.tools.cards.find((c) => c.name === "draw");
    assert.equal(draw.label, "画一张图");
    assert.equal(draw.write, true);
    assert.equal(j.tools.total, 5);
    assert.ok(Array.isArray(j.tools.groups) && j.tools.groups.length > 0);
    assert.equal(typeof j.tools.selectedCount, "number");
  });
});
await check("0.1.37 端到端：allowedTools 挂任意工具，subagent_run 能把它们给模型", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "完事", tools: ["hands_list", "draw", "qq_send_gallery", "inscription_search"] });
    // 设置里挂非 hands 工具
    ctx.config.read = async () => ({ allowedTools: ["hands_list", "draw", "qq_send_gallery", "inscription_search"], defaultMode: "read-only" });
    let seenTools = null;
    ctx.llm.chat = async (o) => { if (!seenTools) seenTools = (o.tools || []).map((t) => t.function.name); return { text: "完事", toolCalls: [] }; };
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "看看", wait: true }, { permission: "full" }));
    assert.equal(out.ok, true);
    assert.ok(seenTools, "模型应收到工具清单");
    // read-only：画图/发图是写类 → 被滤掉；只剩 hands_list
    // read-only：draw / qq_send_gallery 是写类 → 滤掉；inscription_search 是查询类 → 留着
    assert.deepEqual(seenTools.sort(), ["hands_list", "inscription_search"]);
  });
});
await check("0.1.37 端到端：可写模式下非 hands 工具真的给了模型；写类也在", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "完事", tools: ["hands_list", "draw", "qq_send_gallery"] });
    ctx.config.read = async () => ({ allowedTools: ["hands_list", "draw", "qq_send_gallery"], defaultMode: "workspace-write" });
    let seenTools = null;
    ctx.llm.chat = async (o) => { if (!seenTools) seenTools = (o.tools || []).map((t) => t.function.name); return { text: "完事", toolCalls: [] }; };
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "画张图", mode: "workspace-write", wait: true }, { permission: "full" }));
    assert.equal(out.ok, true);
    assert.deepEqual(seenTools.sort(), ["draw", "hands_list", "qq_send_gallery"]);
  });
});
await check("0.1.37 端到端：subagent_run 的 tools 参数只能从白名单里挑（白名单外的被忽略）", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "完事", tools: ["hands_list", "hands_read", "draw", "qq_send_gallery"] });
    ctx.config.read = async () => ({ allowedTools: ["hands_list", "draw"], defaultMode: "workspace-write" });
    let seenTools = null;
    ctx.llm.chat = async (o) => { if (!seenTools) seenTools = (o.tools || []).map((t) => t.function.name); return { text: "完事", toolCalls: [] }; };
    await applyPlugin(ctx);
    // 传了白名单外的 qq_send_gallery → 应被忽略；hands_read 也不在白名单里 → 忽略
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "看看", tools: ["draw", "qq_send_gallery", "hands_read"], mode: "workspace-write", wait: true }, { permission: "full" }));
    assert.equal(out.ok, true);
    assert.deepEqual(seenTools, ["draw"]);
  });
});
await check("0.1.37 端到端：白名单里的工具宿主没装 → 走 tools_missing 容错，不判失败", async () => {
  await withIsolated(async () => {
    const { ctx, state } = makeCtx({ reply: "照这样", tools: ["hands_list"] });   // draw 没装
    ctx.config.read = async () => ({ allowedTools: ["hands_list", "draw"], defaultMode: "workspace-write" });
    await applyPlugin(ctx);
    const out = JSON.parse(await state.registered.get("subagent_run").run({ task: "看看", mode: "workspace-write", wait: true }, { permission: "full" }));
    assert.equal(out.ok, true);
    const st = JSON.parse(await state.registered.get("subagent_status").run({ id: out.id }));
    const miss = st.events.find((e) => e.type === "tools_missing");
    assert.ok(miss, "应有 tools_missing 事件");
    assert.ok(JSON.stringify(miss).includes("draw"));
  });
});
await check("0.1.38 版本号：plugin.yaml 是 0.1.38", async () => {
  const yaml = await readFile(new URL("../plugin.yaml", import.meta.url), "utf8");
  assert.match(yaml, /^version:\s*"?0\.1\.38"?\s*$/m);
});

// ── 续跑链分组（纯函数）+ 页面双入口 ─────────────────────────────
const RC = await import("../lib/resume-chain.mjs");
const mkRun = (id, extra = {}) => ({ id, status: "completed", started: 1000, resumable: true, model: "m", steps: 1, maxSteps: 12, ...extra });

await check("链分组：一条 3 次的续跑串归成一张卡，latest 是最新那条，runs 旧→新", () => {
  const runs = [
    mkRun("sa-a", { started: 1000 }),
    mkRun("sa-b", { started: 2000, resume: "sa-a" }),
    mkRun("sa-c", { started: 3000, resume: "sa-b" }),
  ];
  const chains = RC.groupRunsByResume(runs);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].size, 3);
  assert.equal(chains[0].id, "sa-c");                 // 卡片 id = 最新那条
  assert.equal(chains[0].rootId, "sa-a");
  assert.deepEqual(chains[0].runs.map((r) => r.id), ["sa-a", "sa-b", "sa-c"]);
  assert.equal(chains[0].latest.id, "sa-c");
});
await check("链分组：独立 run 各自成链，不被吞掉", () => {
  const runs = [
    mkRun("s1", { started: 1000 }),
    mkRun("s2", { started: 2000, resume: "s1" }),
    mkRun("other", { started: 1500 }),
    mkRun("solo", { started: 900 }),
  ];
  const chains = RC.groupRunsByResume(runs);
  assert.equal(chains.length, 3);
  const sizes = chains.map((c) => c.size).sort();
  assert.deepEqual(sizes, [1, 1, 2]);
  // 链之间按最新那条 started 倒序
  assert.equal(chains[0].id, "s2");
});
await check("链分组：多分支（同一 root 被续两次）都收进一条链", () => {
  const runs = [
    mkRun("root", { started: 1000 }),
    mkRun("b1", { started: 2000, resume: "root" }),
    mkRun("b2", { started: 3000, resume: "root" }),
    mkRun("b2x", { started: 4000, resume: "b2" }),
  ];
  const chains = RC.groupRunsByResume(runs);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].size, 4);
  assert.deepEqual(chains[0].runs.map((r) => r.id), ["root", "b1", "b2", "b2x"]);
  assert.equal(chains[0].latest.id, "b2x");
});
await check("链分组：父不在列表里（被截断/被删）→ 自己当根，不丢", () => {
  const runs = [mkRun("only", { started: 1000, resume: "sa-gone" })];
  const chains = RC.groupRunsByResume(runs);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].rootId, "only");
  assert.equal(chains[0].size, 1);
  assert.equal(chains[0].latest.id, "only");
});
await check("链分组：孤儿（resume 指向已删除 id）→ 独立一串", () => {
  const runs = [
    mkRun("orphan", { started: 1000, resume: "sa-deleted" }),
    mkRun("normal", { started: 2000 }),
  ];
  const chains = RC.groupRunsByResume(runs);
  assert.equal(chains.length, 2);
  assert.ok(chains.some((c) => c.id === "orphan" && c.size === 1));
});
await check("链分组：成环（a→b→a）不死循环，也不把两条丢掉", () => {
  const runs = [
    mkRun("a", { started: 1000, resume: "b" }),
    mkRun("b", { started: 2000, resume: "a" }),
  ];
  const chains = RC.groupRunsByResume(runs);
  assert.equal(chains.reduce((n, c) => n + c.size, 0), 2);   // 两条都在
  assert.ok(chains.length >= 1 && chains.length <= 2);
});
await check("链分组：自环（resume 指向自己）不死循环", () => {
  const runs = [mkRun("self", { started: 1000, resume: "self" })];
  const chains = RC.groupRunsByResume(runs);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].size, 1);
});
await check("链分组：乱序输入按 started 拍平（旧→新），不依赖入参顺序", () => {
  const runs = [
    mkRun("c", { started: 3000, resume: "b" }),
    mkRun("a", { started: 1000 }),
    mkRun("b", { started: 2000, resume: "a" }),
  ];
  const chains = RC.groupRunsByResume(runs);
  assert.deepEqual(chains[0].runs.map((r) => r.id), ["a", "b", "c"]);
  assert.equal(chains[0].latest.id, "c");
});
await check("续跑目标：只接这一串最新那条已结束的 run（不是根）", () => {
  const chain = RC.groupRunsByResume([
    mkRun("r", { started: 1000 }),
    mkRun("m", { started: 2000, resume: "r" }),
    mkRun("n", { started: 3000, resume: "m" }),
  ])[0];
  const t = RC.resumeTargetOfChain(chain);
  assert.equal(t.blocked, false);
  assert.equal(t.id, "n");
});
await check("续跑目标：最新那条还在跑/排队 → blocked（页面给停止，不给续跑）", () => {
  const chain = RC.groupRunsByResume([
    mkRun("r", { started: 1000 }),
    mkRun("run2", { started: 2000, resume: "r", status: "running" }),
  ])[0];
  const t = RC.resumeTargetOfChain(chain);
  assert.equal(t.blocked, true);
  assert.equal(t.id, "");
  assert.match(t.reason, /还在跑/);
});
await check("续跑目标：最新一条不可续（无 messages）但链里更早的能续 → blocked + 说明", () => {
  const chain = RC.groupRunsByResume([
    mkRun("r", { started: 1000, resumable: true }),
    mkRun("m", { started: 2000, resume: "r", resumable: false }),
  ])[0];
  const t = RC.resumeTargetOfChain(chain);
  assert.equal(t.blocked, true);
  assert.equal(t.id, "m", "即便 blocked，id 也是最新那条（不让点到老 run）");
  assert.match(t.reason, /更早那次还能续/);
});
await check("续跑目标：全链没有可续的 → blocked", () => {
  const chain = RC.groupRunsByResume([mkRun("only", { resumable: false })])[0];
  const t = RC.resumeTargetOfChain(chain);
  assert.equal(t.blocked, true);
  assert.match(t.reason, /没有可续/);
});
await check("过滤：按链里最新那条的状态筛（不是按整链任一条）", () => {
  const chains = RC.groupRunsByResume([
    mkRun("a1", { started: 1000, status: "completed" }),
    mkRun("a2", { started: 2000, resume: "a1", status: "failed" }),
    mkRun("b1", { started: 1500, status: "completed" }),
    mkRun("c1", { started: 1800, status: "running", resumable: false }),
  ]);
  assert.equal(RC.filterChains(chains, "all").length, 3);
  assert.deepEqual(RC.filterChains(chains, "done").map((c) => c.id), ["b1"]);
  assert.deepEqual(RC.filterChains(chains, "failed").map((c) => c.id), ["a2"]);
  assert.deepEqual(RC.filterChains(chains, "running").map((c) => c.id), ["c1"]);
});
await check("过滤：链里旧 run 是 failed、最新是 completed → 「完成」里有它，「失败」里没有", () => {
  const chains = RC.groupRunsByResume([
    mkRun("x1", { started: 1000, status: "failed" }),
    mkRun("x2", { started: 2000, resume: "x1", status: "completed" }),
  ]);
  assert.equal(RC.filterChains(chains, "done").length, 1);
  assert.equal(RC.filterChains(chains, "failed").length, 0);
  assert.equal(chains[0].runs[0].status, "failed", "旧 run 自身状态还在（展开能看到）");
});
await check("链签名：同链不变、链变了签名变（页面靠它决定重建）", () => {
  const a = RC.groupRunsByResume([mkRun("r", { started: 1000 }), mkRun("s", { started: 2000, resume: "r" })])[0];
  const b = RC.groupRunsByResume([mkRun("r", { started: 1000 }), mkRun("s", { started: 2000, resume: "r" })])[0];
  const c = RC.groupRunsByResume([mkRun("r", { started: 1000 }), mkRun("s", { started: 2000, resume: "r", status: "running" })])[0];
  assert.equal(RC.chainSignature(a), RC.chainSignature(b));
  assert.notEqual(RC.chainSignature(a), RC.chainSignature(c));
});

await check("页面：主按钮是「创建新的子代理」（不是模糊的「运行」）", () => {
  assert.match(pageHtml, /id="q-go"[^>]*>[^<]*创建新的子代理/);
  assert.ok(!/id="q-go"[^>]*>\s*运行\s*<\/button>/.test(pageHtml), "主按钮还叫「运行」");
});
await check("页面：续跑条里有独立按钮「继续这一串（接着 <短 id>）」，且有取消续跑", () => {
  assert.match(inlineScript, /q-resume-go/);
  assert.match(inlineScript, /继续这一串（接着 /);
  assert.match(inlineScript, /q-resume-clear/);
  assert.match(inlineScript, /submitRun\(\{ resumeFrom: RESUME_FROM \}\)/);
});
await check("页面：点「创建新的子代理」永远清掉 RESUME_FROM 并提示切回全新上下文", () => {
  assert.match(inlineScript, /\$\("q-go"\)\.onclick = \(\) => \{[\s\S]*?const dropped = RESUME_FROM;[\s\S]*?RESUME_FROM = "";/);
  assert.match(inlineScript, /已切回全新上下文（之前选的续跑 /);
  assert.match(inlineScript, /submitRun\(\{\}\)/);                  // 主按钮走「不带 resume」那条
});
await check("页面：新建时任务为空要拦（只有续跑可以空）", () => {
  assert.match(inlineScript, /if \(!task && !resumeFrom\)/);
  assert.match(inlineScript, /新建子代理要先写任务说明/);
});
await check("页面：卡片按续跑链分组（groupRunsByResume + filterChains），一串一张卡", () => {
  assert.match(inlineScript, /filterChains\(groupRunsByResume\(runs\), FILTER\)/);
  assert.match(inlineScript, /function cardHtml\(chain\)/);
  assert.match(inlineScript, /var r = chain\.latest;/);
  assert.match(inlineScript, /共 ' \+ chain\.size \+ ' 次/);
});
await check("页面：卡片上的续跑按钮接的是 resumeTargetOfChain（链里最新可续那条）", () => {
  assert.match(inlineScript, /var rt = resumeTargetOfChain\(chain\);*/);
  assert.match(inlineScript, /!rt\.blocked/);
  assert.match(inlineScript, /data-resume="' \+ esc\(rt\.id\)/);
  assert.match(inlineScript, /续跑 · ' \+ esc\(String\(rt\.id\)\.slice\(-6\)\)/);
  assert.match(inlineScript, /data-resume-blocked/);
});
await check("页面：链的「历次」可展开/收起，展开里能点旧 run 看过程", () => {
  assert.match(inlineScript, /CHAIN_OPEN/);
  assert.match(inlineScript, /data-chain=/);
  assert.match(inlineScript, /class="chist-row/);
  assert.match(inlineScript, /data-hist=/);
  assert.match(inlineScript, /收起历次/);
  assert.match(inlineScript, /历次 /);
});
await check("页面：点链里旧 run 会自动摊开历次，过程框挂到包含它的那张卡（不动 procBox 复用）", () => {
  assert.match(inlineScript, /function cardForSelected\(box\)/);
  assert.match(inlineScript, /row\.closest\("\.card"\)/);
  assert.match(inlineScript, /if \(!CHAIN_OPEN && !\$\("cards"\)\.querySelector\(.\[data-card=/);
  assert.match(inlineScript, /procBox\.parentNode !== card0/);
});
await check("页面：链卡签名含 chainSignature + 链大小（链变了才重建卡，不抖）", () => {
  assert.match(inlineScript, /function cardSigOf\(chain, html\)/);
  assert.match(inlineScript, /chainSignature\(chain\)/);
  assert.match(inlineScript, /chain\.size \|\| 0/);
  assert.match(inlineScript, /if \(sig === CARDS_SIG\)/);
});
await check("页面：点续跑会自动清空输入框里上次的字（取消或切回新建时还原，不丢字）", () => {
  assert.match(inlineScript, /if \(!RESUME_FROM\) RESUME_STASH = \$\("q-task"\)\.value;/);
  assert.match(inlineScript, /\$\("q-task"\)\.value = "";/);
  assert.match(inlineScript, /let RESUME_STASH = "";/);
  // 取消续跑还原
  assert.match(inlineScript, /RESUME_FROM = "";[\s\S]{0,160}RESUME_STASH !== "" && \$\("q-task"\)\.value === ""[\s\S]{0,120}\$\("q-task"\)\.value = RESUME_STASH;/);
  // 主按钮新建时也还原
  assert.match(inlineScript, /const dropped = RESUME_FROM;[\s\S]{0,300}RESUME_STASH = "";/);
});
await check("页面：清空已完成 / 删掉正在看的那条 → 过程区（卡片 procBox + 表单 #q-proc）一并清掉", () => {
  assert.match(inlineScript, /function clearProc\(\)/);
  assert.match(inlineScript, /clearProc\(\)[\s\S]{0,400}clearInterval\(PROC_TIMER\)/);
  // 卡片过程框：隐藏 + 清空内容 + 摘下来
  assert.match(inlineScript, /if \(procBox\) \{ procBox\.hidden = true; procBox\.innerHTML = "";/);
  // 表单 #q-proc 也清
  assert.match(inlineScript, /var qp = \$\("q-proc"\);[\s\S]{0,90}qp\.hidden = true; qp\.innerHTML = "";/);
  // 取消选中
  assert.match(inlineScript, /SELECTED = null;\s*\}/);
  // 清空已完成：先 clearProc 再 load
  assert.match(inlineScript, /post\("\/clear-finished", \{\}\)\.then\(\(\) => \{ clearProc\(\); return load\(\); \}\)/);
  // 删单条：正在看的那条被删 → clearProc
  assert.match(inlineScript, /const wasWatching = SELECTED === goneId;[\s\S]{0,160}if \(wasWatching\) clearProc\(\);/);
});
console.log("");
console.log(`结果：${pass} 项通过，${fail} 项失败`);
process.exit(fail ? 1 : 0);
