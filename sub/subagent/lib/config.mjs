/*! WhaleLife「子代理」子插件 · 配置常量、归一化与校验（纯 JS，无宿主依赖，离线可测）。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

/** 「手」插件提供的工具名（可选依赖，运行时探测）。
 *  0.1.37 起：这 5 个**只是默认白名单**，不再是 allowedTools 的唯一合法值——
 *  设置里可以从宿主当前所有工具里任挑（见 lib/tool-labels.mjs 与 index.ts 的 toolCatalog）。 */
export const HANDS_TOOLS = ["hands_list", "hands_read", "hands_write", "hands_run", "hands_node"];
/** 工具名样式：字母开头的小写标识符，最长 64。校验只认这个，不认「是不是宿主认识的名字」——
 *  白名单里可以先留着一个暂时没装的工具（换插件/换机子也能用那份配置）。 */
export const TOOL_NAME_RE = /^[a-z][a-z0-9_.:-]{1,63}$/;
/** 白名单最多多少个（防手滑贴一整页 JSON）。 */
export const MAX_ALLOWED_TOOLS = 200;
/** 只读档位默认给这三件（hands 里 danger=safe 的那几个）。 */
export const READONLY_TOOLS = ["hands_list", "hands_read"];

export const DOUBAO_DEFAULT_EXE = "G:\\Doubao\\app\\Doubao.exe";
export const DOUBAO_DEFAULT_PORT = 9223;

/** 最大步数的硬上限（设置里的 maxSteps 与单次 max_steps 都夹在 1–MAX_STEPS）。
 *  写在一处，别在 index.ts / page.mjs 各抄一个数字，改漏一处就出现「能设不能跑」。 */
export const MAX_STEPS = 500;
/** 总超时的硬上限（秒）：10–MAX_TIMEOUT_SEC，默认 DEFAULTS.timeoutSec。 */
export const MAX_TIMEOUT_SEC = 7200;
/** 并发上限的硬上限：1–MAX_CONCURRENT，默认 DEFAULTS.maxConcurrent。 */
export const MAX_CONCURRENT = 12;

export const DEFAULT_SYSTEM_PROMPT = [
  "你是 WhaleLife 的子代理：在一个独立上下文里替主对话把一件事干完，然后把结果交回去。",
  "",
  "规则：",
  "- 只做交给你的任务，不要扩大范围；不确定就直说。",
  "- 需要看目录、读文件、跑命令、写文件时，用本次提供给你的工具；只能用这些工具。",
  "- 当前模式：{mode}。只读模式下不能改文件或跑会改东西的命令；做不到就直接说明，不要想办法绕过。",
  "- 路径必须在允许的根目录内：{roots}。",
  "- 结论要具体：做了什么、看到什么、结果是什么；失败或受阻如实说明原因，不要编造。",
  "- 用简洁中文回答，不要贴大段原文，关键片段可以引一行。",
  "- 完成后直接给最终答复，不要再调用工具。",
].join("\n");

export const DEFAULTS = {
  defaultModel: "",
  fallbackModels: [],
  maxSteps: 12,
  timeoutSec: 300,
  maxOutputBytes: 16000,
  defaultMode: "read-only",
  allowedRoots: [],
  maxConcurrent: 2,
  maxRuns: 50,
  allowedTools: [...HANDS_TOOLS],
  systemPrompt: "",
  /** 异步运行结束时叫醒 WL（selfcare/wake）。默认关：要显式开或在 subagent_run 里传 wake。 */
  wakeOnDone: false,
  /** 叫醒用哪个分页（selfcare/wake 的 profile id）；空 = 第一个分页。 */
  wakeProfile: "",
  doubao: {
    exePath: DOUBAO_DEFAULT_EXE,
    port: DOUBAO_DEFAULT_PORT,
    autoStart: true,
    autoCheckin: false,
    checkinTime: "08:00",
  },
};

const str = (v) => (typeof v === "string" ? v.trim() : "");
const intIn = (v, lo, hi, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  return Math.min(hi, Math.max(lo, i));
};
const strList = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
/** 工具名清单清洗：去空白、去重（保序）、只留写法合法的、封顶 MAX_ALLOWED_TOOLS。 */
export function cleanToolList(v) {
  const raw = Array.isArray(v) ? v : (typeof v === "string" ? v.split(/[\n,]/) : []);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const t = str(item);
    if (!t || seen.has(t)) continue;
    if (!TOOL_NAME_RE.test(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= MAX_ALLOWED_TOOLS) break;
  }
  return out;
}
const hhmm = (v) => (/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(str(v)) ? str(v) : "08:00");

/** 读进来的 config.json 也许缺字段、写错类型；一律收成合法值，绝不保留非法值。 */
export function normalizeConfig(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const d = r.doubao && typeof r.doubao === "object" ? r.doubao : {};
  // 0.1.37：不再把 allowedTools 砍成 HANDS_TOOLS（老配置照样通，任意外来工具也收）
  const tools = cleanToolList(r.allowedTools);
  return {
    defaultModel: str(r.defaultModel),
    fallbackModels: [...new Set(strList(r.fallbackModels))],
    maxSteps: intIn(r.maxSteps, 1, MAX_STEPS, DEFAULTS.maxSteps),
    timeoutSec: intIn(r.timeoutSec, 10, MAX_TIMEOUT_SEC, DEFAULTS.timeoutSec),
    maxOutputBytes: intIn(r.maxOutputBytes, 1000, 200000, DEFAULTS.maxOutputBytes),
    defaultMode: r.defaultMode === "workspace-write" ? "workspace-write" : "read-only",
    allowedRoots: [...new Set(strList(r.allowedRoots))],
    maxConcurrent: intIn(r.maxConcurrent, 1, MAX_CONCURRENT, DEFAULTS.maxConcurrent),
    maxRuns: intIn(r.maxRuns, 1, 500, DEFAULTS.maxRuns),
    // 显式给了空数组 = 一个工具都不给（只读问答档）；没给这个字段 = 默认全给
    // 0.1.37：数组或字符串都收（字符串按行/逗号切）；没给这个字段 = 默认 5 个 hands
    allowedTools: r.allowedTools === undefined || r.allowedTools === null ? [...HANDS_TOOLS] : tools,
    systemPrompt: typeof r.systemPrompt === "string" ? r.systemPrompt : "",
    wakeOnDone: r.wakeOnDone === true,
    wakeProfile: str(r.wakeProfile).slice(0, 64),
    doubao: {
      exePath: str(d.exePath) || DOUBAO_DEFAULT_EXE,
      port: intIn(d.port, 1024, 65535, DOUBAO_DEFAULT_PORT),
      autoStart: d.autoStart !== false,
      autoCheckin: d.autoCheckin === true,
      checkinTime: hhmm(d.checkinTime),
    },
  };
}

/** 设置页保存时的校验：返回 {ok, value} 或 {ok:false, errors:[...]}。 */
export function validateConfigInput(input, current) {
  const errors = [];
  const base = normalizeConfig(current);
  const src = input && typeof input === "object" ? input : {};
  const out = { ...base, doubao: { ...base.doubao } };

  if ("defaultModel" in src) out.defaultModel = str(src.defaultModel);
  if ("fallbackModels" in src) {
    const list = Array.isArray(src.fallbackModels)
      ? src.fallbackModels
      : str(src.fallbackModels).split(/[\n,]/);
    out.fallbackModels = [...new Set(strList(list))];
  }
  if ("maxSteps" in src) {
    const n = Number(src.maxSteps);
    if (!Number.isFinite(n) || n < 1 || n > MAX_STEPS) errors.push(`最大步数要在 1 到 ${MAX_STEPS} 之间`);
    else out.maxSteps = Math.trunc(n);
  }
  if ("timeoutSec" in src) {
    const n = Number(src.timeoutSec);
    if (!Number.isFinite(n) || n < 10 || n > MAX_TIMEOUT_SEC) errors.push(`超时要 10 到 ${MAX_TIMEOUT_SEC} 秒`);
    else out.timeoutSec = Math.trunc(n);
  }
  if ("maxOutputBytes" in src) {
    const n = Number(src.maxOutputBytes);
    if (!Number.isFinite(n) || n < 1000 || n > 200000) errors.push("输出截断要在 1000 到 200000 字节之间");
    else out.maxOutputBytes = Math.trunc(n);
  }
  if ("defaultMode" in src) {
    if (src.defaultMode !== "read-only" && src.defaultMode !== "workspace-write") errors.push("默认模式只能是 read-only 或 workspace-write");
    else out.defaultMode = src.defaultMode;
  }
  if ("allowedRoots" in src) {
    const list = Array.isArray(src.allowedRoots) ? src.allowedRoots : str(src.allowedRoots).split(/\r?\n/);
    out.allowedRoots = [...new Set(strList(list))];
  }
  if ("maxConcurrent" in src) {
    const n = Number(src.maxConcurrent);
    if (!Number.isFinite(n) || n < 1 || n > MAX_CONCURRENT) errors.push(`并发上限要 1 到 ${MAX_CONCURRENT}`);
    else out.maxConcurrent = Math.trunc(n);
  }
  if ("maxRuns" in src) {
    const n = Number(src.maxRuns);
    if (!Number.isFinite(n) || n < 1 || n > 500) errors.push("保留记录条数要 1 到 500");
    else out.maxRuns = Math.trunc(n);
  }
  if ("allowedTools" in src) {
    // 0.1.37：不再限定「必须是那 5 个 hands 工具」。只校验：是字符串、写法像工具名、去重、封顶。
    // 白名单里留着当前没装的工具是允许的（换了插件/换机子那份配置还能用）。
    const raw = Array.isArray(src.allowedTools)
      ? src.allowedTools
      : (typeof src.allowedTools === "string" ? src.allowedTools.split(/[\n,]/) : []);
    const bad = raw.map(str).filter((t) => t && !TOOL_NAME_RE.test(t));
    if (bad.length) errors.push("工具名写法不对：" + bad.slice(0, 5).join("、"));
    // 先按「不限量」数一遍（cleanToolList 会自己封顶，拿它比不出超没超）
    const uniqCount = new Set(raw.map(str).filter((t) => t && TOOL_NAME_RE.test(t))).size;
    if (uniqCount > MAX_ALLOWED_TOOLS) errors.push(`工具勾太多了（${uniqCount} 个，上限 ${MAX_ALLOWED_TOOLS} 个）`);
    out.allowedTools = cleanToolList(raw);
  }
  if ("systemPrompt" in src) out.systemPrompt = typeof src.systemPrompt === "string" ? src.systemPrompt : "";
  if ("wakeOnDone" in src) out.wakeOnDone = src.wakeOnDone === true;
  if ("wakeProfile" in src) out.wakeProfile = str(src.wakeProfile).slice(0, 64);

  if (src.doubao && typeof src.doubao === "object") {
    const d = src.doubao;
    if ("exePath" in d) out.doubao.exePath = str(d.exePath) || DOUBAO_DEFAULT_EXE;
    if ("port" in d) {
      const n = Number(d.port);
      if (!Number.isFinite(n) || n < 1024 || n > 65535) errors.push("豆包调试端口要在 1024 到 65535 之间");
      else out.doubao.port = Math.trunc(n);
    }
    if ("autoStart" in d) out.doubao.autoStart = d.autoStart !== false;
    if ("autoCheckin" in d) out.doubao.autoCheckin = d.autoCheckin === true;
    if ("checkinTime" in d) {
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(str(d.checkinTime))) errors.push("自动签到时间格式要 HH:MM");
      else out.doubao.checkinTime = str(d.checkinTime);
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: out };
}