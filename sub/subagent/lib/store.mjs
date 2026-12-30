/*! WhaleLife「子代理」子插件 · 运行记录、过程轨迹与对话历史的落盘（纯 JS，无宿主依赖）。
 * 目录布局：data/runs/<id>.json（运行记录 + 元数据）、data/runs/<id>.events.jsonl（过程轨迹，一行一个事件）、
 *           data/runs/<id>.messages.json（这次跑下来的对话历史，resume 续跑要用）。
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { mkdir, readdir, readFile, rm, writeFile, appendFile, stat } from "node:fs/promises";
import { join } from "node:path";

const ID_RE = /^[a-z0-9][a-z0-9_-]{3,63}$/;

export function validRunId(id) {
  return typeof id === "string" && ID_RE.test(id);
}

export function newRunId(now = Date.now()) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `sa-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 截断到指定字节数以内（按 UTF-8 字节算，中文不会被切坏）。 */
export function truncateBytes(text, maxBytes) {
  const s = String(text ?? "");
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= maxBytes) return { text: s, truncated: false, bytes: buf.length };
  const head = Math.floor(maxBytes * 0.6);
  const tail = Math.floor(maxBytes * 0.3);
  const headStr = buf.subarray(0, head).toString("utf8").replace(/\uFFFD+$/, "");
  const tailStr = buf.subarray(buf.length - tail).toString("utf8").replace(/^\uFFFD+/, "");
  const omitted = buf.length - Buffer.byteLength(headStr) - Buffer.byteLength(tailStr);
  const out = `${headStr}\n\n…… 中间省略 ${omitted} 字节 ……\n\n${tailStr}`;
  return { text: out, truncated: true, bytes: buf.length };
}

/** 单行摘要：压空白、截断。用于事件里的模型文字、参数、结果。 */
export function summarize(value, maxChars = 300) {
  let s;
  if (typeof value === "string") s = value;
  else {
    try { s = JSON.stringify(value); } catch { s = String(value); }
  }
  s = String(s ?? "").replace(/\s+/g, " ").trim();
  if (s.length <= maxChars) return s;
  return s.slice(0, maxChars) + `…（共 ${s.length} 字）`;
}

/** 对话历史的文件上限（字节）。超过就只留头尾：开头是 system 提示，结尾是最近几步。
 *  没有这个上限时，一条跑满 120 步、每步 16 KB 工具输出的运行会把 messages 写到十几 MB，
 *  每次落盘都要整份重写一遍。 */
export const MAX_MESSAGES_BYTES = 1024 * 1024;

/** 把对话历史收进 MAX_MESSAGES_BYTES：
 *  保留第一条 system（身份/规则）和**最近**的若干条，中间按整条消息丢弃。
 *  返回的是「能直接交给模型继续」的数组，不动传入的 messages。
 *  两个必须守住的边界：
 *   - system 提示永远排在最前面（身份/规则不能丢）；
 *   - 裁剪后开头不能是孤立的 role=tool 消息（它对应的 assistant tool_calls 已经被丢了，
 *     发给模型会被判成非法消息）——所以往前扫到一条非 tool 消息为止。
 *  同理，结尾不会落在 assistant 的 tool_calls 上：我们从后往前按整条消息收，收的都是完整尾部。 */
export function fitMessages(messages, maxBytes = MAX_MESSAGES_BYTES) {
  const list = Array.isArray(messages) ? messages : [];
  // 每条按「JSON 本身 + 1 字节逗号」算：拼成整个数组时还会有逗号和方括号，不算进去就会顶破上限
  const sizeOf = (m) => { try { return Buffer.byteLength(JSON.stringify(m), "utf8") + 1; } catch { return 1; } };
  const sizes = list.map(sizeOf);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total <= maxBytes) return { messages: list, dropped: 0, bytes: total, truncated: false };

  const head = list.length && list[0]?.role === "system" ? 1 : 0;
  // 裁剪说明本身也占字节，先给它留出余量，免得「保住的 + 说明」一起把上限顶破
  const reserve = 200;
  const budget = Math.max(1, maxBytes - reserve);
  // 从后往前按整条消息装，装不下就停 —— 结尾一定是最新的上下文
  const tail = [];
  let bytes = head ? sizes[0] : 0;
  for (let i = list.length - 1; i >= head; i--) {
    if (bytes + sizes[i] > budget && tail.length) break;
    tail.push(i);
    bytes += sizes[i];
  }
  tail.reverse();
  // 开头别落在孤立的 tool 结果上（对应的 assistant tool_calls 已被裁掉）
  while (tail.length && list[tail[0]]?.role === "tool") tail.shift();
  if (!tail.length) tail.push(list.length - 1);   // 极端情况下至少留最后一条

  const dropped = list.length - head - tail.length;
  const note = dropped > 0
    ? `（历史已裁剪：中间 ${dropped} 条较早的对话已省略，请接着最近的上下文继续。）`
    : "";
  const out = [];
  if (head) {
    const sys = note ? { ...list[0], content: String(list[0].content ?? "") + "\n\n" + note } : list[0];
    out.push(sys);
  } else if (note) {
    out.push({ role: "user", content: note });
  }
  for (const i of tail) out.push(list[i]);
  return { messages: out, dropped, bytes, truncated: dropped > 0 };
}
export class RunStore {
  constructor(dir, logger) {
    this.dir = dir;
    this.logger = logger;
  }
  file(id) { return join(this.dir, id + ".json"); }
  eventsFile(id) { return join(this.dir, id + ".events.jsonl"); }
  messagesFile(id) { return join(this.dir, id + ".messages.json"); }

  /** 存下这次运行的对话历史（续跑 resume 要用）。messages 是 [{role, content, tool_calls?, tool_call_id?}]。
   *  按 MAX_MESSAGES_BYTES 收一遍再写，避免一份历史把磁盘写满。**失败不抛**，返回 false 让调用方自己决定。 */
  async saveMessages(id, messages) {
    if (!validRunId(id)) return false;
    try {
      await this.ensure();
      const fitted = fitMessages(messages);
      await writeFile(this.messagesFile(id), JSON.stringify(fitted.messages), "utf8");
      return true;
    } catch {
      return false;
    }
  }

  /** 读回对话历史。没有文件 / 坏文件 / 不是数组 → null（老运行就是这种，续不了）。 */
  async readMessages(id) {
    if (!validRunId(id)) return null;
    try {
      const raw = await readFile(this.messagesFile(id), "utf8");
      if (!raw || raw.length > 64 * 1024 * 1024) return null;
      const j = JSON.parse(raw);
      return Array.isArray(j) && j.length ? j : null;
    } catch { return null; }
  }

  /** 这条运行有没有留下可续的对话历史（不整份读，只看有没有、空不空）。 */
  async hasMessages(id) {
    if (!validRunId(id)) return false;
    try {
      const s = await stat(this.messagesFile(id));
      return s.isFile() && s.size > 2;
    } catch { return false; }
  }

  /** 哪些运行 id 留有可续的对话历史（一次读目录，别在列表里对每条都 stat）。 */
  async messagesIndex() {
    let names;
    try { names = await readdir(this.dir); } catch { return new Set(); }
    const out = new Set();
    for (const n of names) {
      const m = /^([a-z0-9][a-z0-9_-]{3,63})\.messages\.json$/.exec(n);
      if (m) out.add(m[1]);
    }
    return out;
  }

  async ensure() {
    await mkdir(this.dir, { recursive: true });
  }

  async save(record) {
    if (!validRunId(record?.id)) throw new Error("运行 ID 无效");
    await this.ensure();
    const copy = { ...record };
    delete copy.events;
    await writeFile(this.file(record.id), JSON.stringify(copy, null, 2), "utf8");
  }

  async appendEvent(id, event) {
    if (!validRunId(id)) throw new Error("运行 ID 无效");
    await this.ensure();
    await appendFile(this.eventsFile(id), JSON.stringify(event) + "\n", "utf8");
  }

  async readEvents(id, { offset = 0, limit = 200 } = {}) {
    if (!validRunId(id)) return { events: [], next: 0, total: 0 };
    let raw = "";
    try { raw = await readFile(this.eventsFile(id), "utf8"); } catch { return { events: [], next: 0, total: 0 }; }
    const lines = raw.split("\n").filter((l) => l.trim());
    const total = lines.length;
    const from = Math.max(0, Math.trunc(offset) || 0);
    const take = Math.min(500, Math.max(1, Math.trunc(limit) || 200));
    const events = [];
    for (let i = from; i < Math.min(total, from + take); i++) {
      try { events.push(JSON.parse(lines[i])); } catch { /* 坏行跳过，不拖垮整条轨迹 */ }
    }
    return { events, next: Math.min(total, from + take), total };
  }

  async list() {
    let names;
    try { names = await readdir(this.dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!n.endsWith(".json") || n.endsWith(".messages.json") || n === "config.json") continue;
      const id = n.slice(0, -5);
      if (!validRunId(id)) continue;
      try { out.push(JSON.parse(await readFile(join(this.dir, n), "utf8"))); } catch { /* 坏文件跳过 */ }
    }
    out.sort((a, b) => Number(b.started || 0) - Number(a.started || 0) || String(b.id).localeCompare(String(a.id)));
    return out;
  }

  /** 删除一条记录（连同过程轨迹和对话历史）。只动 data/runs 下这三个文件。 */
  async remove(id) {
    if (!validRunId(id)) return false;
    let removed = false;
    for (const f of [this.file(id), this.eventsFile(id), this.messagesFile(id)]) {
      try { await rm(f, { force: true }); removed = true; } catch { /* 文件不在就不算失败 */ }
    }
    return removed;
  }

  /** 只保留最近 maxRuns 条「已结束」的记录；正在跑的 keepIds 一律不动。
   *  连带删掉它们的 .events.jsonl 和 .messages.json（不然清理完磁盘还是越用越大）。 */
  async prune(maxRuns, keepIds = []) {
    const all = await this.list();
    const keep = new Set(keepIds);
    const finished = all.filter((r) => r.status !== "running" && r.status !== "queued");
    const overflow = finished.slice(Math.max(0, maxRuns));
    const removed = [];
    for (const r of overflow) {
      if (keep.has(r.id)) continue;
      await this.remove(r.id);
      removed.push(r.id);
    }
    return removed;
  }

  /** 没有 .json 记录、只剩孤儿文件（.messages.json / .events.jsonl）的 id → 一并清掉。
   *  插件重载/崩在写记录的半路上会留下这种东西，单看 list() 是看不见的。
   *  返回被清掉的 id；keepIds 里的不碰。 */
  async sweepOrphans(keepIds = []) {
    let names;
    try { names = await readdir(this.dir); } catch { return []; }
    const keep = new Set(keepIds);
    const known = new Set();
    const orphans = new Set();
    for (const n of names) {
      const m = /^([a-z0-9][a-z0-9_-]{3,63})\.json$/.exec(n);
      if (m && !n.endsWith(".messages.json")) { known.add(m[1]); continue; }
      const msg = /^([a-z0-9][a-z0-9_-]{3,63})\.messages\.json$/.exec(n);
      if (msg) { orphans.add(msg[1]); continue; }
      const ev = /^([a-z0-9][a-z0-9_-]{3,63})\.events\.jsonl$/.exec(n);
      if (ev) { orphans.add(ev[1]); continue; }
    }
    const gone = [];
    for (const id of orphans) {
      if (known.has(id) || keep.has(id)) continue;
      await this.remove(id);
      gone.push(id);
    }
    return gone;
  }

  /** 插件启动时调用：上次没跑完的记录（running / queued）已随进程消失，标成 interrupted。
   *  它们留下的 .messages.json 还在，所以重启之后**依然能 resume**（只要那次落过历史）。 */
  async markInterrupted(reason = "插件重载或宿主重启，这次运行已中断") {
    const all = await this.list();
    const marked = [];
    for (const r of all) {
      if (r.status !== "running" && r.status !== "queued") continue;
      r.status = "interrupted";
      r.error = r.error || reason;
      r.ended = r.ended || Date.now();
      r.durationMs = r.durationMs ?? Math.max(0, Number(r.ended) - Number(r.started || r.ended));
      await this.save(r);
      try {
        await this.appendEvent(r.id, { at: Date.now(), type: "interrupted", note: reason });
      } catch { /* 轨迹写不进也不阻断启动 */ }
      marked.push(r.id);
    }
    return marked;
  }
}