/*! WhaleLife「子代理」子插件 · 运行记录与过程轨迹的落盘（纯 JS，无宿主依赖）。
 * 目录布局：data/runs/<id>.json（运行记录 + 元数据）、data/runs/<id>.events.jsonl（过程轨迹，一行一个事件）。
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { mkdir, readdir, readFile, rm, writeFile, appendFile } from "node:fs/promises";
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

export class RunStore {
  constructor(dir, logger) {
    this.dir = dir;
    this.logger = logger;
  }
  file(id) { return join(this.dir, id + ".json"); }
  eventsFile(id) { return join(this.dir, id + ".events.jsonl"); }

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
      if (!n.endsWith(".json") || n === "config.json") continue;
      const id = n.slice(0, -5);
      if (!validRunId(id)) continue;
      try { out.push(JSON.parse(await readFile(join(this.dir, n), "utf8"))); } catch { /* 坏文件跳过 */ }
    }
    out.sort((a, b) => Number(b.started || 0) - Number(a.started || 0) || String(b.id).localeCompare(String(a.id)));
    return out;
  }

  /** 删除一条记录（连同事件文件）。只动 data/runs 下的这两个文件。 */
  async remove(id) {
    if (!validRunId(id)) return false;
    let removed = false;
    for (const f of [this.file(id), this.eventsFile(id)]) {
      try { await rm(f, { force: true }); removed = true; } catch { /* 文件不在就不算失败 */ }
    }
    return removed;
  }

  /** 只保留最近 maxRuns 条「已结束」的记录；正在跑的 kept 一律不动。 */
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

  /** 插件启动时调用：上次没跑完的记录（running / queued）已随进程消失，标成 interrupted。 */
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