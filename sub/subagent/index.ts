/*! WhaleLife「子代理」子插件 · 入口：注册工具与接口，管并发、排队、运行记录与过程轨迹。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import type { Context } from "whalelife";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { renderRunnerPage } from "./lib/page.mjs";
import { normalizeConfig, validateConfigInput, MAX_STEPS, HANDS_TOOLS } from "./lib/config.mjs";
import { toolCatalog, isWriteToolName, TOOL_LABELS } from "./lib/tool-labels.mjs";
import { RunStore, newRunId, validRunId, summarize, truncateBytes } from "./lib/store.mjs";
import { runLoop, buildSystemPrompt } from "./lib/loop.mjs";
import { doubaoStatus, doubaoAsk, doubaoCheckin, doubaoCheckinStatus, launchDoubao } from "./lib/doubao.mjs";
import { applyAfterRunLinks, fireSelfWake, hostEndpoint, linkNotes, resolveWakeIntent } from "./lib/linkage.mjs";
import { galleryDescription, publishImages } from "./lib/qqimage.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** 宿主根：sub/subagent -> plugins/buddy-credits -> plugins -> 宿主根（读 config/config.json 找 web.port）。
 *  WL_SUBAGENT_HOST_ROOT 只是自测用：指到临时目录，别碰真实宿主的 config。 */
const HOST_ROOT = process.env.WL_SUBAGENT_HOST_ROOT?.trim() || join(HERE, "..", "..", "..", "..");
/** 自测用：WL_SUBAGENT_DATA_DIR 指到临时目录，别把假运行写进真实 data/。 */
const DATA = process.env.WL_SUBAGENT_DATA_DIR?.trim() || join(HERE, "data");
const RUNS_DIR = join(DATA, "runs");
const CHECKIN_FILE = join(DATA, "checkin.json");
const DOUBAO_MODEL_ID = "doubao";
const CONFIG_FILE = "config.json";
/** 子代理页深链：?run=<id> 打开时自动展开那次运行的过程。 */
const RUN_PAGE = "/plugins/buddy-credits/subagent/";
const IMAGES_DIR = join(DATA, "images");
/** 豆包生图只给图床 URL（不是本地文件）；WL 的对话里要 [[img:本地路径]] 才能显示，
 *  所以把它下载到插件 data/images/（在宿主的 /api/media 允许根 plugins/ 下）。 */
async function saveDoubaoImages(urls: string[]): Promise<{ path: string; buffer: Buffer }[]> {
  const saved: { path: string; buffer: Buffer }[] = [];
  if (!urls || !urls.length) return saved;
  await mkdir(IMAGES_DIR, { recursive: true });
  for (const url of urls.slice(0, 6)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 200) continue;
      // 按字节头认格式（图床的 content-type 有时和实际不一致）
      const isPng = buf[0] === 0x89 && buf[1] === 0x50;
      const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
      const isWebp = buf.subarray(0, 4).toString("ascii") === "RIFF";
      const ext = isPng ? "png" : isJpg ? "jpg" : isWebp ? "webp" : "";
      if (!ext) continue;
      const name = "doubao-" + Date.now().toString(36) + "-" + (saved.length + 1) + "." + ext;
      const file = join(IMAGES_DIR, name);
      await writeFile(file, buf);
      saved.push({ path: file, buffer: buf });
    } catch { /* 单张失败不影响整次运行 */ }
  }
  return saved;
}
// 以前这里会拼一个「查看子代理过程 →」的 Markdown 深链让主对话贴给用户；
// 用户说不需要（子代理看过程已经有侧栏入口和独立页面），所以去掉了。

type Run = {
  id: string;
  label: string;
  task: string;
  model: string;
  backend: "llm" | "doubao";
  status: "queued" | "running" | "completed" | "failed" | "max_steps" | "aborted" | "cancelled" | "interrupted" | "timeout";
  started: number;
  ended?: number;
  durationMs?: number;
  steps: number;
  maxSteps: number;
  usage: { prompt: number; completion: number; total: number; cached: number };
  text: string;
  error?: string;
  mode: string;
  tools: string[];
  truncated?: boolean;
  origin?: string;
  /** 续跑：从哪条已有运行接上的（subagent_run 传 resume=<id>）。 */
  resume?: string;
  /** 记到哪个自我迭代循环（selfcare/loop 的 loop id）。 */
  loop?: string;
  /** 跑完要不要叫醒 WL：undefined 听设置 wakeOnDone，true/false 是这次显式说的。 */
  wake?: boolean | string;
  /** 豆包图进了图库的 id（网页和 QQ 会话都会记）。 */
  galleryIds?: string[];
  /** QQ 私聊发图的回执（这次运行往 QQ 发了图）。 */
  qqImage?: { ok: boolean; galleryIds: string[]; status?: string; canRetry?: boolean; note: string; detail?: string; ms?: number };
  /** 给主模型的发图提示（图已入图库时怎么写 qq_send_gallery / group_chat_image / qq_group_image）。 */
  sendHint?: string;
};

type Live = { run: Run; controller: AbortController; queue: (() => void)[]; loopDone?: Promise<any>; syncWait?: boolean; resumeMessages?: any[] };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function apply(ctx: Context) {
  const logger = ctx.logger;
  const store = new RunStore(RUNS_DIR, logger);
  const live = new Map<string, Live>();
  /** 别的插件的公开服务（可选）：gallery=图库、qq=QQ。只当它们装着且开放了对应接口时才用。 */
  const optionalServices: { gallery?: any; qq?: any } = {};
  try {
    if (typeof (ctx as any).optional === "function") {
      (ctx as any).optional("gallery", (b: any) => { optionalServices.gallery = b && !b.signal?.aborted ? b.service : undefined; });
      (ctx as any).optional("qq", (b: any) => { optionalServices.qq = b && !b.signal?.aborted ? b.service : undefined; });
    }
  } catch { /* 老宿主没有 ctx.optional：QQ 发图功能自动不生效，其它照旧 */ }
  const sessionPerms = new Map<string, string>();
  /** 这次运行是从哪个会话来的（channel/peer/id），QQ 发图要用它。 */
  const sessionCtxs = new Map<string, any>();
  const autoChains = new Map<string, string[]>();
  const queue: string[] = [];
  let running = 0;
  let cfg: any = normalizeConfig(null);

  const reload = async () => {
    try { cfg = normalizeConfig(await ctx.config.read(CONFIG_FILE)); }
    catch { cfg = normalizeConfig(null); }
  };
  await reload();
  await mkdir(RUNS_DIR, { recursive: true });

  // 上次没跑完的记录：进程已经没了，如实标成 interrupted（它们留下的 .messages.json 还在，所以重启后仍能 resume）
  const interrupted = await store.markInterrupted().catch(() => [] as string[]);
  if (interrupted.length) logger.warn("子代理：把上次中断的运行标成 interrupted", { ids: interrupted });
  // 没有 .json 只有孤儿 .messages.json / .events.jsonl 的（上次写盘半路挂掉留下的）清掉，不然看不见也删不掉
  const orphans = await store.sweepOrphans(interrupted).catch(() => [] as string[]);
  if (orphans.length) logger.warn("子代理：清掉没有运行记录的孤儿文件", { ids: orphans });

  // ── 模型 ────────────────────────────────────────────
  const chatModels = () => {
    try {
      const list = ctx.models.list("chat");
      return Array.isArray(list) ? list.filter((m: any) => m && m.callable !== false) : [];
    } catch { return []; }
  };
  const modelLabel = (id: string) => {
    if (id === DOUBAO_MODEL_ID) return "豆包（桌面端 CDP）";
    const m = chatModels().find((x: any) => x.id === id);
    return m ? `${m.name}（${m.id}）` : id;
  };
  /** 没配默认模型时的自动挑选顺序：优先便宜/免费的反代模型，挑一个 WL 里真能调的。 */
  const AUTO_MODEL_PREFERENCE = [
    "model_waygate_8788_minimax_m3_1_flash",
    "model_waygate_3425_qwenwork_deepseek_flash",
    "model_waygate_deepseek_v41_flash",
    "model_waygate_8377_deepseek_v4_1_flash",
    "model_waygate_hy4flash_free",
  ];
  /** 校验模型配置 ID：必须是可用的 chat 且 callable；doubao 走独立后端。没配时自动挑一个能用的反代模型。 */
  const resolveModel = (wanted?: string) => {
    const asked = typeof wanted === "string" ? wanted.trim() : "";
    const cands = [...new Set([asked, cfg.defaultModel, ...cfg.fallbackModels].filter(Boolean))];
    for (const id of cands) {
      if (id === DOUBAO_MODEL_ID) return { ok: true, id, backend: "doubao" as const };
      const hit = chatModels().find((m: any) => m.id === id);
      if (hit) return { ok: true, id, backend: "llm" as const };
    }
    // 明确指定了模型却找不到 → 如实报错，不悄悄换别的
    if (asked) return { ok: false, error: "找不到可用的模型配置：" + asked + "（要在 WL「模型服务」里存在、类型 chat 且可调用；没有就去模型服务加一个，或调 /api/model-config）" };
    // 没指定、默认也没配 → 按偏好挑一个可用的
    const list = chatModels();
    const chain: string[] = [];
    for (const id of AUTO_MODEL_PREFERENCE) {
      if (list.some((m: any) => m.id === id)) chain.push(id);
    }
    for (const m of list) if (!chain.includes(m.id)) chain.push(m.id);
    if (chain.length) return { ok: true, id: chain[0], backend: "llm" as const, auto: true, chain };
    return { ok: false, error: "没有可用的模型：WL「模型服务」里现在没有可调用的对话模型（chat 且 openai-compatible）。请先去模型服务加一个 provider + 对话模型（或调 /api/model-config），加好再回来选；也可以把 model 设成 doubao 走豆包桌面端（不需要 WL 模型）。" };
  };

  // ── 工具清单：只把本次允许的工具给模型 ──────────────
  /** 宿主现在真装了的工具名（原来是「手」的 5 个，0.1.37 起是全部）。 */
  const handsAvailable = () => {
    try {
      const list = ctx.tools.list();
      return Array.isArray(list) ? list.map((t: any) => t?.function?.name).filter(Boolean) : [];
    } catch { return []; }
  };
  /** 宿主现在的全部工具：name + description（页面里当中文短名/提示用）。 */
  const installedTools = (): Array<{ name: string; description: string }> => {
    try {
      const list = ctx.tools.list();
      if (!Array.isArray(list)) return [];
      return list
        .map((t: any) => ({ name: String(t?.function?.name ?? "").trim(), description: String(t?.function?.description ?? "") }))
        .filter((t: any) => t.name);
    } catch { return []; }
  };
  /** 只读模式：永远不给写类工具——模型连看都看不到，也不会执行。
   *  0.1.37 起白名单可以挂任意工具（不只是 hands_*），写类的判断挪到 lib/tool-labels.mjs 的 isWriteToolName：
   *  原来那三条 hands_write / hands_run / hands_node 一定算，另外再加「画图/发消息/写盘」那一类名字特征。 */
  const WRITE_TOOLS = ["hands_write", "hands_run", "hands_node"];   // 保留导出给旧断言/日志用
  const isWriteTool = (name: string) => isWriteToolName(name);
  const toolsForMode = (names: string[], mode: string) =>
    mode === "workspace-write" ? [...names] : names.filter((n) => !isWriteToolName(n));
  const toolDefs = (names: string[]) => {
    const all = new Map<string, any>();
    for (const t of (ctx.tools.list() || [])) {
      const n = t?.function?.name;
      if (n) all.set(n, t);
    }
    return names.map((n) => all.get(n)).filter(Boolean);
  };

  // ── 运行生命周期 ────────────────────────────────────
  const pushEvent = async (id: string, ev: any) => {
    try { await store.appendEvent(id, ev); } catch { /* 轨迹写失败不影响运行 */ }
  };
  /** 读宿主地址/密码，投一轮自我唤醒（不抛；失败只在事件和返回里说）。 */
  const fireWake = async (profile: string, runId: string) => {
    try {
      const ep = await hostEndpoint(HOST_ROOT);
      return await fireSelfWake({ base: ep.base, password: ep.password, profile, runId });
    } catch (error: any) {
      return { ok: false, profile: "", reason: String(error?.message ?? error).slice(0, 160) };
    }
  };
  /** 跑完的联动：先记 loop_round，再 fire 叫醒。任何失败都不影响这次运行的成败。 */
  const runLinks = (run: Run, isAsync: boolean) => applyAfterRunLinks({
    run,
    loopId: String(run.loop ?? "").trim(),
    wake: resolveWakeIntent(run.wake, cfg),
    isAsync,
    callTool: (name: string, args2: any) => ctx.tools.call(name, args2, { permission: "full" } as any),
    hasTool: (name: string) => handsAvailable().includes(name),
    fireWake,
    emit: (ev: any) => pushEvent(run.id, ev),
  });
  /** 去掉文本里指向本机路径的 [[img:...]]（QQ 发图成功后用，免得主对话再把标记当文字贴一遍）。 */
  const stripLocalImgMarks = (text: string) =>
    String(text || "").replace(/\n*\[\[img:([^\]]*)\]\]/g, (whole: string, p: string) => (/^[A-Za-z]:[\\/]|^[\\/]/.test(p) ? "" : whole)).replace(/\n{3,}/g, "\n\n").trim();

  /** 群聊发图工具名：装了哪个群聊插件就用它的工具（都不装则留空，提示里按默认名写）。 */
  const groupImageTool = () => {
    const names = handsAvailable();
    if (names.includes("group_chat_image")) return "group_chat_image";
    if (names.includes("qq_group_image")) return "qq_group_image";
    return "";
  };

  /** 豆包出图后：先入图库（网页 / QQ 私聊 / QQ 群聊都做），QQ 私聊再直接发出去。
   *  流程本身在 lib/qqimage.mjs（纯函数、可离线自测）；这里只把可选服务的当前绑定喂进去。
   *  任何失败都不抛、不影响这次子代理运行的成败。 */
  const publishRunImages = async (run: Run, files: { path: string; buffer: Buffer }[], session: any, groupTool = "") =>
    publishImages({
      runId: run.id,
      files,
      session,
      description: galleryDescription({ label: run.label, task: run.task }),
      gallery: optionalServices.gallery,
      gallerySignal: ctx.signal,
      qq: optionalServices.qq,
      qqSignal: ctx.signal,
      groupTool,
    });

  const saveRun = async (run: Run) => {
    try { await store.save(run); } catch (e: any) { logger.warn("子代理：保存运行记录失败", { id: run.id, error: String(e?.message ?? e) }); }
  };
  const updateRun = async (run: Run) => { await saveRun(run); };

  const pump = () => {
    while (running < cfg.maxConcurrent && queue.length) {
      const id = queue.shift()!;
      const slot = live.get(id);
      if (!slot || slot.run.status !== "queued") continue;
      running += 1;
      startRun(slot, sessionPerms.get(id)).catch((e) => logger.error("子代理：启动运行失败", { id, error: String(e?.message ?? e) }));
    }
  };

  const startRun = async (slot: Live, sessionPerm?: string) => {
    const { run, controller } = slot;
    run.status = "running";
    run.started = Date.now();
    await updateRun(run);
    await pushEvent(run.id, { at: Date.now(), type: "queued_done", note: "开始执行" });

    const runSession = sessionCtxs.get(run.id) || undefined;
    // 本次真正能用的工具：按模式裁掉写/命令类，再**按宿主现在真的装了什么**裁一遍。
    // 没装「手（hands）」插件（或它没启用）时，不要因为「默认工具清单里的东西不存在」就把运行判失败——
    // 纯问答根本用不到工具；把缺的丢掉、清单空着照样把活交给模型（模型没有工具可调，只能直接回答）。
    const wantedTools = toolsForMode(run.tools, run.mode);
    const installed = new Set(handsAvailable());
    const effectiveTools = wantedTools.filter((n) => installed.has(n));
    const missing = wantedTools.filter((n) => !installed.has(n));
    const defs = toolDefs(effectiveTools);
    if (missing.length) {
      const msg = `「手」插件不可用：缺少工具 ${missing.join("、")}。本次运行已按可用的工具继续（`
        + (effectiveTools.length ? `只给 ${effectiveTools.join("、")}` : `没有工具可用，只能直接回答`)
        + `）；要读写文件/跑命令请先启用「手（hands）」插件，或在设置里把本次的工具清单改掉。`;
      // 只记一条提示事件，不拦运行：这次仍然会正常跑到模型。
      run.tools = effectiveTools;
      await pushEvent(run.id, { at: Date.now(), type: "tools_missing", note: msg, missing, usable: effectiveTools });
    }

    const deadline = cfg.timeoutSec > 0 ? Date.now() + cfg.timeoutSec * 1000 : 0;
    const systemPrompt = buildSystemPrompt(cfg.systemPrompt, { mode: run.mode, roots: cfg.allowedRoots });

    try {
      if (run.backend === "doubao") {
        // 豆包后端：一问一答，不带工具
        const out = await doubaoAsk({ port: cfg.doubao.port, prompt: run.task, timeoutMs: cfg.timeoutSec * 1000 });
        run.steps = 1;
        // 豆包会说「[[img:img_xxx]]」这种「图片资源 ID」——那不是文件路径，WL 会拿它当
        // /api/media?path=... 去请求（403）并在气泡里留一个破图。先把它剥掉，等下换成真路径。
        let finalText = String(out.text || "")
          .replace(/\[\[img:([^\]]*)\]\]/g, (whole: string, p: string) => (/^[A-Za-z]:[\\/]|^[\\/]/.test(p) ? whole : ""))
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        // 豆包生图：图在它的图床 URL 上，不是本地文件 → 下载存到 data/images/，再把
        // [[img:本地路径]] 附在结果后面，这样 WL 的对话里能直接显示这张图。
        const imgUrls: string[] = Array.isArray((out as any).imgUrls) ? (out as any).imgUrls : [];
        if (imgUrls.length) {
          const files = await saveDoubaoImages(imgUrls);
          if (files.length) {
            finalText = (finalText ? finalText + "\n\n" : "") + files.map((p) => "[[img:" + p.path + "]]").join("\n");
            await pushEvent(run.id, { at: Date.now(), type: "tool", name: "doubao_image_save", ok: true, ms: 0, args: imgUrls.length + " 张图", result: files.map((p) => p.path).join(" , "), step: 1 });
            // 先入图库（gallery.ingest，公开服务）——网页 / QQ 私聊 / QQ 群聊都一样入库，拿到图库 id。
            // QQ 私聊再直接经 QQ 公开服务发出去；群聊不擅自发（群内发图要显式调工具），只写提示。
            const pub = await publishRunImages(run, files, runSession, groupImageTool());
            for (const ev of pub.events) {
              await pushEvent(run.id, { at: Date.now(), type: "tool", name: ev.name, ok: ev.ok === true, ms: 0, args: String(files.length) + " 张图", result: ev.result, step: 1 });
            }
            if (pub.gallery?.ids?.length) {
              // 图库 id 记进 run（结果/事件里都有）；正文里不重复贴一遍，提示里已经带了 id。
              run.galleryIds = pub.gallery.ids;
            }
            if (pub.qq) {
              run.qqImage = pub.qq;
              if (pub.note) finalText = finalText + "\n\n" + pub.note;
              await pushEvent(run.id, { at: Date.now(), type: "tool", name: "qq_send_image", ok: pub.qq.ok === true, ms: pub.qq.ms || 0, args: String(files.length) + " 张图", result: pub.qq.detail || pub.qq.note, step: 1 });
              if (pub.stripImgMarks) {
                // QQ 里图片已经发出去了：把本地路径标记从文本里去掉，别再让主对话贴一遍 [[img:...]]
                finalText = stripLocalImgMarks(finalText);
              }
            }
            if (pub.sendHint) {
              run.sendHint = pub.sendHint;
              finalText = finalText + "\n\n" + pub.sendHint;
            }
          }
        }
        run.text = finalText;
        run.status = "completed";
        await pushEvent(run.id, { at: Date.now(), type: "step", step: 1, ms: out.ms, text: summarize(out.text, 240), finish: "stop", calls: [], usage: { prompt: 0, completion: 0, total: 0 } });
      } else {
        // 模型回退链：本次的模型 + 设置里的备用模型（去重、去掉不可用的）
        const autoChain = autoChains.get(run.id) || [];
        const chain = [...new Set([run.model, ...autoChain, ...cfg.fallbackModels].filter(Boolean))]
          .filter((id) => id === run.model || chatModels().some((m: any) => m.id === id));
        let res: any = null;
        const failedModels: string[] = [];
        for (let ci = 0; ci < Math.max(1, chain.length); ci++) {
          const modelId = chain[ci] || run.model;
          const attempt = await runLoop({
            chat: (opts: any) => ctx.llm.chat(opts),
            toolDefs: defs,
            task: run.task,
            systemPrompt,
            model: modelId,
            maxSteps: run.maxSteps,
            maxOutputBytes: cfg.maxOutputBytes,
            deadline,
            signal: controller.signal,
            onEvent: (ev: any) => { void pushEvent(run.id, ev); },
            messages: slot.resumeMessages || null,
            onMessages: async (msgs: any[]) => { await store.saveMessages(run.id, msgs); },
            callTool: async (name: string, args: any) => {
              // 只读模式兜底：模型就算自己编出写工具也不执行
              if (run.mode !== "workspace-write" && isWriteToolName(name)) {
                return { ok: false, result: `当前是只读模式，不允许调用 ${name}。要写文件/跑命令请在派活时给 mode="workspace-write"。` };
              }
              // 走宿主工具：permission 用主会话的权限档，危险级交给宿主判定
              const perm = (sessionPerm || "ask") as any;
              return await ctx.tools.call(name, args, { permission: perm } as any);
            },
          });
          res = attempt;
          run.model = modelId;
          // 只有「模型调用失败」且还有下一个才回退；已产出文本/工具步骤的不重试
          const retryable = attempt.status === "failed" && attempt.steps === 0 && !attempt.text;
          if (retryable && ci + 1 < chain.length) {
            failedModels.push(modelId + "：" + String(attempt.error || "失败").slice(0, 120));
            await pushEvent(run.id, { at: Date.now(), type: "fallback", note: `${modelId} 失败（${String(attempt.error || "").slice(0, 120)}），换下一个模型 ${chain[ci + 1]}`, from: modelId, to: chain[ci + 1] });
            continue;
          }
          if (failedModels.length) run.error = "备用模型回退：" + failedModels.join("; ") + "；最终用 " + modelId + (attempt.ok ? "" : "（也失败：" + String(attempt.error || "").slice(0, 200) + "）");
          break;
        }
        if (!res) res = { ok: false, status: "failed", text: "", steps: 0, usage: run.usage, error: "没有可用模型" };
        run.steps = res.steps;
        run.usage = res.usage;
        run.text = truncateBytes(res.text || "", cfg.maxOutputBytes).text;
        run.error = res.ok ? undefined : res.error;
        run.truncated = res.truncated;
        run.status = res.status as Run["status"];
        if (run.truncated) run.error = (run.error ? run.error + "；" : "") + "模型输出被截断（finish_reason=length）";
      }
    } catch (error: any) {
      run.status = controller.signal.aborted ? "cancelled" : "failed";
      run.error = String(error?.message ?? error);
      await pushEvent(run.id, { at: Date.now(), type: "error", note: summarize(run.error, 300) });
    } finally {
      run.ended = Date.now();
      run.durationMs = run.ended - run.started;
      await updateRun(run);
      await pushEvent(run.id, { at: Date.now(), type: "end", status: run.status, ms: run.durationMs, steps: run.steps, usage: run.usage });
      // 跑完的联动（自我迭代记账 → 自我唤醒）：失败只在事件里记一笔，绝不影响这次运行。
      slot.loopDone = runLinks(run, !slot.syncWait).catch((e: any) => {
        logger.warn("子代理：跑完联动出错（不影响运行结果）", { id: run.id, error: String(e?.message ?? e) });
        return null;
      });
      finish(slot);
      // 保留上限：跑完顺手清一次，只删最旧的已结束记录（含 .events.jsonl 与 .messages.json）。
      // finish() 之后再清，保证正在跑/排队的不会被碰到。失败只记日志。
      try {
        const liveIds = [...live.keys()];
        const pruned = await store.prune(cfg.maxRuns, liveIds);
        if (pruned.length) logger.info("子代理：清掉超出保留上限的旧记录", { maxRuns: cfg.maxRuns, removed: pruned.length, ids: pruned.slice(0, 10) });
      } catch (e: any) {
        logger.warn("子代理：清理旧运行记录失败（不影响运行结果）", { error: String(e?.message ?? e) });
      }
    }
  };

  const finish = (slot: Live) => {
    running = Math.max(0, running - 1);
    live.delete(slot.run.id);
    sessionCtxs.delete(slot.run.id);
    for (const fn of slot.queue.splice(0)) fn();
    pump();
  };

  // ── 新建运行（可能直接跑，也可能排队）───────────────
  const createRun = (args: any, origin = "", session?: any, resumeMessages?: any[] | null, resumeFrom?: string) => {
    const task = String(args?.task ?? args?.text ?? args?.prompt ?? "").trim();
    // 续跑：task 可以不给（接着上次那段对话往下走）；新开则必填
    if (!task && !(Array.isArray(resumeMessages) && resumeMessages.length)) return { error: "task 不能为空" };
    if (task.length > 20000) return { error: "task 太长了（上限 20000 字）" };
    const pick = resolveModel(args?.model);
    if (!pick.ok) return { error: pick.error };
    const id = newRunId();
    const mode = args?.mode === "workspace-write" || args?.mode === "write" ? "workspace-write" : (args?.mode === "read-only" ? "read-only" : cfg.defaultMode);
    // 0.1.37：tools 参数只能从「设置里的白名单」里挑（不再额外硬编码那 5 个 hands）。
    // 传了白名单外的名字 → 直接忽略（不报错，老调用方照旧）；没传 → 用整份白名单。
    const wanted = Array.isArray(args?.tools) ? args.tools.map(String).map((t: string) => t.trim()).filter(Boolean) : [];
    const allowedInCfg = new Set(cfg.allowedTools);
    const tools = wanted.length
      ? [...new Set(wanted.filter((t: string) => allowedInCfg.has(t)))]
      : [...cfg.allowedTools];
    const maxSteps = Number.isFinite(Number(args?.max_steps)) ? Math.min(MAX_STEPS, Math.max(1, Math.trunc(Number(args.max_steps)))) : cfg.maxSteps;
    const run: Run = {
      id,
      label: String(args?.label ?? "").trim().slice(0, 60),
      task,
      model: pick.id,
      backend: pick.backend,
      status: "queued",
      started: Date.now(),
      steps: 0,
      maxSteps,
      usage: { prompt: 0, completion: 0, total: 0, cached: 0 },
      text: "",
      mode,
      tools,
      origin: origin || undefined,
      loop: String(args?.loop ?? "").trim().slice(0, 80) || undefined,
      wake: args?.wake === undefined ? undefined : (typeof args.wake === "string" ? args.wake.trim().slice(0, 64) : args.wake === true),
      ...(resumeFrom ? { resume: resumeFrom } : {}),
    };
    const slot: Live = { run, controller: new AbortController(), queue: [] };
    if (Array.isArray(resumeMessages) && resumeMessages.length) slot.resumeMessages = resumeMessages.map((m) => ({ ...m }));
    live.set(id, slot);
    if (session?.permission) sessionPerms.set(id, String(session.permission));
    if (session) sessionCtxs.set(id, { channel: session.channel, peer: session.peer, id: session.id, account: session.account });
    if ((pick as any).auto && Array.isArray((pick as any).chain)) autoChains.set(id, [...(pick as any).chain]);
    return { slot, run, pick };
  };

  /** 续跑前置检查：给 resume=<某条运行 id>，把它留下的对话历史读回来。
   *  校验都在这里做（工具和小圆页面两条入口共用同一套），任何一条不满足都如实报错、绝不偷偷新开一条：
   *   - 没这条运行 → 报「没有这条运行可续」
   *   - 它还在跑/排队 → 报「等它结束再续」
   *   - 它是豆包后端（一问一答，不带上下文）→ 报「续不了」
   *   - 它是老版本跑的、没留 .messages.json → 报「只能新开一条」
   *  同一条旧运行可以被续多次（每次都是一个新 id 的新 run），但**不会**互相干扰：
   *  历史是读进内存副本（每个 run 一份），各自写各自的 <新 id>.messages.json，旧的 <id>.messages.json 只读不改。 */
  const resolveResume = async (args: any): Promise<{ ok: true; messages: any[] | null; from: string } | { ok: false; error: string }> => {
    const resumeId = String(args?.resume ?? "").trim();
    if (!resumeId) return { ok: true, messages: null, from: "" };
    if (!validRunId(resumeId)) return { ok: false, error: "要续跑的那条运行 ID 无效：" + resumeId };
    const all = await listAll();
    const old = all.find((r) => r.id === resumeId);
    if (!old) return { ok: false, error: "没有这条运行可续：" + resumeId };
    if (old.status === "running" || old.status === "queued") return { ok: false, error: `运行 ${resumeId} 还在跑/排队（${old.status === "running" ? "运行中" : "排队中"}），等它结束再续` };
    if (old.backend === "doubao") return { ok: false, error: `运行 ${resumeId} 是豆包后端（一问一答、不带上下文），续不了` };
    if (!(await store.hasMessages(resumeId))) {
      return { ok: false, error: `运行 ${resumeId} 没留下可续的对话历史（只有 0.1.34 之后跑过、且真的走过模型循环的运行才有），只能新开一条` };
    }
    const messages = await store.readMessages(resumeId);
    if (!messages || !messages.length) {
      return { ok: false, error: `运行 ${resumeId} 的对话历史读不出来（文件损坏或为空），只能新开一条` };
    }
    return { ok: true, messages, from: resumeId };
  };

  const runTool = async (args: any, session: any) => {
    const resumed = await resolveResume(args);
    if (!resumed.ok) return { ok: false, error: resumed.error };
    const made = createRun(args, String(session?.channel || session?.origin?.platform || ""), session, resumed.messages, resumed.from);
    if ("error" in made) return { ok: false, error: made.error };
    const { slot, run } = made as any;
    void saveRun(run);
    void pushEvent(run.id, { at: Date.now(), type: "created", task: summarize(run.task, 200), model: run.model, mode: run.mode, label: run.label, ...(run.resume ? { resume: run.resume } : {}) });
    queue.push(run.id);
    pump();

    const wait = args?.wait !== false;
    const wakeIntent = resolveWakeIntent(args?.wake, cfg);
    const loopId = String(args?.loop ?? "").trim();
    if (!wait) {
      const bits = ["异步运行中"];
      if (run.resume) bits.push(`接着 ${run.resume} 的上下文跑`);
      if (loopId) bits.push(`跑完自动记到自我迭代 ${loopId}`);
      if (wakeIntent.wanted) bits.push("跑完自动叫醒 WL");
      return {
        ok: true,
        id: run.id,
        status: live.get(run.id)?.run.status || run.status,
        model: run.model,
        backend: run.backend,
        ...(run.resume ? { resume: run.resume } : {}),
        note: bits.join("；") + "。结果不会自动发回对话，用 subagent_status（id 或不带 id）或 subagent_list 查。",
        loop: loopId || undefined,
        wake: wakeIntent.wanted ? (wakeIntent.profile || "(第一个分页)") : undefined,
      };
    }
    // 同步等结果：跟 run 对象绑定，结束后 resolve
    slot.syncWait = true;
    const done = new Promise<void>((resolve) => {
      slot.queue.push(resolve);
      if (!live.has(run.id)) resolve();
    });
    await done;
    const latest = (await store.list().then((rows: Run[]) => rows.find((r) => r.id === run.id))) || run;
    // 等这一步的联动做完再返回，调用方拿到的就已包含「记到第几轮 / 叫醒没」。
    const links = (await slot.loopDone) || null;
    return {
      ok: latest.status === "completed",
      id: latest.id,
      status: latest.status,
      model: latest.model,
      steps: latest.steps,
      usage: latest.usage,
      text: latest.text,
      error: latest.error,
      durationMs: latest.durationMs,
      ...(latest.galleryIds?.length ? { galleryIds: latest.galleryIds } : {}),
      ...(latest.qqImage ? { qqImage: latest.qqImage } : {}),
      ...(latest.sendHint ? { sendHint: latest.sendHint } : {}),
      ...(latest.resume ? { resume: latest.resume } : {}),
      ...(links?.loop ? { loop: { id: links.loop.id, ok: links.loop.ok, round: links.loop.round, note: links.loop.note } } : {}),
      ...(links?.wake ? { wake: { ok: links.wake.ok, profile: links.wake.profile, note: links.wake.note } } : {}),
      ...(linkNotes(links).length ? { note: linkNotes(links).join("；") } : {}),
    };
  };

  // ── 注册工具 ────────────────────────────────────────
  ctx.tools.register({
    name: "subagent_run",
    description: "派一个子代理：在独立上下文里用指定模型跑一件事，把最终结果交回来。适合机械活（大范围搜索、读一堆文件、整理归类、代码审查）、需要干净上下文的长调查；简单问答、要你亲自和用户来回确认的事别派。可以一次同时开多个（每个都会返回独立 id），也可以用 wait:false 异步开来后各干各的。默认只读；改文件要显式 mode=\"workspace-write\"。**接着一个已有子代理继续干（同一个上下文）用 resume=<上次的 run id>，别再另开一个。**工具（读/写/命令）经「手」插件执行，不传则用设置里的工具清单/tools 参数覆盖。模型来自 WL「模型服务」里已启用的可调用对话模型（没有就去模型服务加一个，或 model=\"doubao\" 走豆包桌面端；**用户说让豆包画图/生图时，用本工具并传 model=\"doubao\"，不要调 draw(backend=\"doubao\")——draw 没有豆包后端**）。可选联动（默认都不开）：传 loop=<loopId> 会在这次运行结束后自动调 loop_round 记一轮（记不上不影响运行，结果里会写「未能记到自我迭代：…」；用了它就**别**在主会话里再自己调 loop_round，免得记两轮）；传 wake:true 会在跑完后调自我唤醒（selfcare/wake）的 fire 叫醒 WL（异步运行默认就会叫醒，见设置 wakeOnDone）。",
    schema: {
      type: "object",
      properties: {
        task: { type: "string", description: "要子代理做的具体任务，越清楚越好" },
        label: { type: "string", description: "短标题（可选，页面显示用）" },
        model: { type: "string", description: "模型配置 ID（可选，省略用设置里的默认模型；可用 doubao 走豆包桌面端；让豆包画图/生图就用它这个 model，不用 draw）" },
        max_steps: { type: "integer", description: "最多几步（1–500，默认用设置里的 maxSteps；放开步数只是别让它走到一半被喊停，活还是尽量一次看完就收）" },
        mode: { type: "string", description: "read-only（默认，只读）或 workspace-write（可写）" },
        tools: { type: "array", items: { type: "string" }, description: "本次允许的工具名（可选，省略用设置里的白名单全部）。从设置页勾的那份白名单里挑；白名单外的名字会被忽略。只读模式下写类工具（写文件/跑命令/画图/发消息）一律不给" },
        wait: { type: "boolean", description: "true（默认）同步等结果；false 立刻返回 id，结果稍后自己查" },
        loop: { type: "string", description: "自我迭代（selfcare/loop）的 loop id：这次跑完自动调 loop_round 记一轮（by=子代理、did=标题+状态、result=最终结果）。用了它主会话就别再自己调 loop_round" },
        wake: { type: ["boolean", "string"], description: "跑完要不要叫醒 WL（selfcare/wake 的 fire）。不传：听设置 wakeOnDone（默认关）；true：叫醒；false：不叫；也可以直接填分页 id" },
        resume: { type: "string", description: "续跑：填一条已结束运行的 id，把那次留下的对话历史接回来接着干（同一个代理接着聊，不是新开）。传了它 task 可以只写这次新的话，也可以不写" },
      },
      required: [],
    },
    danger: "ask",
    async run(args: any, session: any) {
      try {
        const out = await runTool(args, session);
        return JSON.stringify(out);
      } catch (error: any) {
        return JSON.stringify({ ok: false, error: String(error?.message ?? error) });
      }
    },
  });

  /** 一条运行能不能被 resume：
   *  已结束（不是 running/queued）、不是豆包后端、而且真的留下了 .messages.json。
   *  老运行没有历史，光看状态会骗人，所以必须查 messages 索引。 */
  const canResume = (r: Run, has: Set<string>) =>
    r.backend !== "doubao" && r.status !== "running" && r.status !== "queued" && has.has(r.id);

  const runSummary = (r: Run, has: Set<string> = new Set()) => ({
    id: r.id, label: r.label, status: r.status, model: r.model, backend: r.backend, steps: r.steps, maxSteps: r.maxSteps,
    usage: r.usage, started: r.started, ended: r.ended, durationMs: r.durationMs,
    task: summarize(r.task, 80), error: r.error, text: r.status === "completed" ? summarize(r.text, 600) : undefined,
    ...(r.resume ? { resume: r.resume } : {}),
    resumable: canResume(r, has),
  });

  ctx.tools.register({
    name: "subagent_status",
    description: "查子代理的运行状态与结果。带 id 看某一次的进度/结果（还有最近的过程事件）；不带 id 看全部（运行中/排队在前，其余按时间倒序）和今天的花费汇总。",
    schema: {
      type: "object",
      properties: { id: { type: "string", description: "运行 ID（subagent_run 返回的），省略列全部" } },
    },
    danger: "safe",
    async run(args: any) {
      await reload();
      try {
        if (args?.id) {
          const id = String(args.id);
          if (!validRunId(id)) return JSON.stringify({ ok: false, error: "运行 ID 无效" });
          const liveSlot = live.get(id);
          const rec = liveSlot ? { ...liveSlot.run } : (await store.list()).find((r: Run) => r.id === id);
          if (!rec) return JSON.stringify({ ok: false, error: "没有这个运行：" + id });
          const ev = await store.readEvents(id, { offset: 0, limit: 60 });
          const has = await store.messagesIndex();
          const resumable = canResume(rec as Run, has);
          return JSON.stringify({
            ok: true, run: rec, events: ev.events.slice(-40), eventsTotal: ev.total,
            resumable,
            ...(resumable ? { resumeHint: `要接着这次继续干：subagent_run({ task, resume: "${id}" })` } : {}),
          });
        }
        const rows = await listAll();
        const has = await store.messagesIndex();
        return JSON.stringify({
          ok: true,
          running: rows.filter((r) => r.status === "running").length,
          queued: rows.filter((r) => r.status === "queued").length,
          maxConcurrent: cfg.maxConcurrent,
          today: todayStats(rows),
          runs: rows.slice(0, 20).map((r) => runSummary(r, has)),
        });
      } catch (error: any) {
        return JSON.stringify({ ok: false, error: String(error?.message ?? error) });
      }
    },
  });

  ctx.tools.register({
    name: "subagent_list",
    description: "列出最近几次子代理运行（摘要：id、状态、模型、步数、耗时、token、任务摘要）。",
    schema: { type: "object", properties: { limit: { type: "integer", description: "最多列几条，默认 10" } } },
    danger: "safe",
    async run(args: any) {
      try {
        await reload();
        const rows = await listAll();
        const has = await store.messagesIndex();
        const n = Math.min(50, Math.max(1, Number(args?.limit) || 10));
        return JSON.stringify({ ok: true, runs: rows.slice(0, n).map((r) => runSummary(r, has)) });
      } catch (error: any) {
        return JSON.stringify({ ok: false, error: String(error?.message ?? error) });
      }
    },
  });

  ctx.tools.register({
    name: "subagent_stop",
    description: "停掉一个子代理：排队中的直接取消，运行中的中止（不发消息污染主对话，结果状态记为 cancelled）。",
    schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    danger: "ask",
    async run(args: any) {
      try {
        const id = String(args?.id || "");
        if (!validRunId(id)) return JSON.stringify({ ok: false, error: "运行 ID 无效" });
        const slot = live.get(id);
        if (!slot) {
          const rows = await store.list();
          const rec = rows.find((r: Run) => r.id === id);
          if (!rec) return JSON.stringify({ ok: false, error: "没有这个运行：" + id });
          return JSON.stringify({ ok: false, error: "这个运行已经结束了（" + rec.status + "）" });
        }
        if (slot.run.status === "queued") {
          const i = queue.indexOf(id);
          if (i >= 0) queue.splice(i, 1);
          slot.run.status = "cancelled";
          slot.run.error = "排队中被取消";
          slot.run.ended = Date.now();
          slot.run.durationMs = slot.run.ended - slot.run.started;
          await saveRun(slot.run);
          await pushEvent(id, { at: Date.now(), type: "end", status: "cancelled", note: "排队中被取消" });
          finish(slot);
          return JSON.stringify({ ok: true, id, status: "cancelled" });
        }
        slot.controller.abort(new Error("用户停止"));
        return JSON.stringify({ ok: true, id, status: "cancelling", note: "已发出取消，稍后用 subagent_status 确认" });
      } catch (error: any) {
        return JSON.stringify({ ok: false, error: String(error?.message ?? error) });
      }
    },
  });

  ctx.tools.register({
    name: "subagent_delete",
    description: "删掉一条已结束（完成/失败/取消/超步数/中断…）的子代理记录（连同过程轨迹与对话历史 .messages.json，删了就不能再 resume 它）。运行中或排队中的要先 subagent_stop 或等它结束。",
    schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    danger: "ask",
    async run(args: any) {
      try {
        const id = String(args?.id || "");
        if (!validRunId(id)) return JSON.stringify({ ok: false, error: "运行 ID 无效" });
        const slot = live.get(id);
        if (slot && (slot.run.status === "running" || slot.run.status === "queued")) {
          return JSON.stringify({ ok: false, error: "这个运行还在跑/排队，先 subagent_stop 或等它结束再删" });
        }
        const removed = await store.remove(id);
        return JSON.stringify({ ok: true, id, removed });
      } catch (error: any) {
        return JSON.stringify({ ok: false, error: String(error?.message ?? error) });
      }
    },
  });

  // ── 列表、统计 ──────────────────────────────────────
  const listAll = async (): Promise<Run[]> => {
    const rows = (await store.list()) as Run[];
    // 运行中的内存状态优先（磁盘上的可能落后一两步）
    return rows.map((r) => {
      const s = live.get(r.id);
      return s ? { ...s.run } : r;
    }).sort((a, b) => {
      const ra = a.status === "running" ? 0 : a.status === "queued" ? 1 : 2;
      const rb = b.status === "running" ? 0 : b.status === "queued" ? 1 : 2;
      return ra - rb || Number(b.started || 0) - Number(a.started || 0);
    });
  };
  const todayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const todayStats = (rows: Run[]) => {
    const t0 = todayStart();
    const todays = rows.filter((r) => Number(r.started || 0) >= t0);
    return {
      runs: todays.length,
      prompt: todays.reduce((s, r) => s + (Number(r.usage?.prompt) || 0), 0),
      completion: todays.reduce((s, r) => s + (Number(r.usage?.completion) || 0), 0),
      total: todays.reduce((s, r) => s + (Number(r.usage?.total) || 0), 0),
      cached: todays.reduce((s, r) => s + (Number(r.usage?.cached) || 0), 0),
    };
  };

  // ── HTTP：状态 / 列表 / 详情 / 事件 / 运行 / 停止 / 删除 / 设置 / 豆包 ──
  const readBody = async (req: any) => {
    let raw = "";
    try { for await (const chunk of req) raw += chunk; } catch { return {}; }
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { return {}; }
  };
  const json = (res: any, code: number, body: any) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const doubaoProbe = async () => {
    const st = await doubaoStatus(cfg.doubao.port);
    return {
      ...st,
      exePath: cfg.doubao.exePath,
      exeExists: !!cfg.doubao.exePath && (await import("node:fs")).existsSync(cfg.doubao.exePath),
      autoStart: cfg.doubao.autoStart,
      autoCheckin: cfg.doubao.autoCheckin,
      checkinTime: cfg.doubao.checkinTime,
    };
  };

  ctx.web.api("/plugins/buddy-credits/subagent/state", async (_req: any, res: any) => {
    try {
      await reload();
      const rows = await listAll();
      const has = await store.messagesIndex();
      const models = chatModels().map((m: any) => ({ id: m.id, name: m.name, model: m.model }));
      const hands = HANDS_TOOLS.filter((n: string) => handsAvailable().includes(n));
      // 0.1.37：把「宿主现在的全部工具」连中文短名一起给页面（页面只负责画，不自己猜/不写死中文）
      const allTools = installedTools();
      const installedNames = new Set(allTools.map((t) => t.name));
      const catalog = toolCatalog(allTools, cfg.allowedTools, installedNames);
      json(res, 200, {
        ok: true,
        at: Date.now(),
        config: cfg,
        models,
        hands: { installed: hands.length > 0, tools: hands },
        tools: {
          total: allTools.length,
          cards: catalog.cards,                       // [{name,label,desc,group,write,selected,installed}]
          groups: catalog.groups,                     // [{id,title}]
          selected: cfg.allowedTools,                 // 设置里的白名单（含当前没装的）
          selectedCount: cfg.allowedTools.length,
          labels: TOOL_LABELS,                        // 内置中文短名表（页面判断「有没有中文」用得上）
        },
        running: rows.filter((r) => r.status === "running").length,
        queued: rows.filter((r) => r.status === "queued").length,
        maxConcurrent: cfg.maxConcurrent,
        today: todayStats(rows),
        last: rows[0] ? { id: rows[0].id, status: rows[0].status, at: rows[0].started, label: rows[0].label, task: summarize(rows[0].task, 60) } : null,
        doubao: await doubaoProbe(),
        checkin: await readCheckin(),
        // 发图要用的公开服务在不在：图库入库（谁都做）+ QQ 私聊直发；群聊只入库、不直发（见 README）。
        imageOut: {
          gallery: !!(optionalServices.gallery && typeof optionalServices.gallery.ingest === "function"),
          qq: !!(optionalServices.qq && optionalServices.qq.outboundMediaApiVersion === "1.0.0" && typeof optionalServices.qq.sendMedia === "function"),
          groupTool: groupImageTool() || undefined,
        },
        runs: rows.slice(0, 30).map((r) => ({ ...r, text: undefined, resumable: canResume(r, has) })),
      });
    } catch (error: any) {
      json(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/runs", async (_req: any, res: any) => {
    try {
      const rows = await listAll();
      const limit = Number((await readBody(_req))?.limit) || 50;
      json(res, 200, { ok: true, runs: rows.slice(0, Math.min(200, limit)) });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/run", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      // 页面上的「续跑」走同一条路：传 resume=<旧 run id> 就把那次的对话历史接回来（校验和工具入口一致）
      const resumed = await resolveResume(input);
      if (!resumed.ok) return json(res, 400, { ok: false, error: resumed.error });
      const made = createRun(input, "web", { permission: "full" }, resumed.messages, resumed.from);
      if ("error" in made) return json(res, 400, { ok: false, error: made.error });
      const { run } = made as any;
      await saveRun(run);
      await pushEvent(run.id, { at: Date.now(), type: "created", task: summarize(run.task, 200), model: run.model, mode: run.mode, label: run.label, ...(run.resume ? { resume: run.resume } : {}) });
      queue.push(run.id);
      pump();
      json(res, 200, { ok: true, id: run.id, status: run.status, model: run.model, ...(run.resume ? { resume: run.resume } : {}) });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/stop", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input?.id || "");
      if (!validRunId(id)) return json(res, 400, { ok: false, error: "运行 ID 无效" });
      const slot = live.get(id);
      if (!slot) return json(res, 200, { ok: false, error: "这个运行已经结束了" });
      if (slot.run.status === "queued") {
        const i = queue.indexOf(id);
        if (i >= 0) queue.splice(i, 1);
        slot.run.status = "cancelled";
        slot.run.error = "排队中被取消";
        slot.run.ended = Date.now();
        slot.run.durationMs = slot.run.ended - slot.run.started;
        await saveRun(slot.run);
        await pushEvent(id, { at: Date.now(), type: "end", status: "cancelled", note: "排队中被取消" });
        slot.loopDone = runLinks(slot.run, true).catch(() => null);
        finish(slot);
        return json(res, 200, { ok: true, id, status: "cancelled" });
      }
      slot.controller.abort(new Error("用户停止"));
      json(res, 200, { ok: true, id, status: "cancelling" });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/delete", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input?.id || "");
      if (!validRunId(id)) return json(res, 400, { ok: false, error: "运行 ID 无效" });
      const slot = live.get(id);
      if (slot && (slot.run.status === "running" || slot.run.status === "queued")) {
        return json(res, 409, { ok: false, error: "这个运行还在跑/排队，先停止或等它结束" });
      }
      const removed = await store.remove(id);
      json(res, 200, { ok: true, id, removed });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/clear-finished", async (_req: any, res: any) => {
    try {
      const rows = await listAll();
      const keep = rows.filter((r) => r.status === "running" || r.status === "queued").map((r) => r.id);
      let removed = 0;
      for (const r of rows) {
        if (keep.includes(r.id)) continue;
        if (await store.remove(r.id)) removed += 1;
      }
      json(res, 200, { ok: true, removed, kept: keep.length });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/events", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      const id = String(input?.id || "");
      if (!validRunId(id)) return json(res, 400, { ok: false, error: "运行 ID 无效" });
      const offset = Math.max(0, Number(input?.offset) || 0);
      const limit = Math.min(500, Math.max(1, Number(input?.limit) || 200));
      const ev = await store.readEvents(id, { offset, limit });
      const slot = live.get(id);
      json(res, 200, { ok: true, id, events: ev.events, next: ev.next, total: ev.total, active: !!slot, status: slot ? slot.run.status : undefined });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/runs-page", async (req: any, res: any) => {
    try {
      const rows = await listAll();
      json(res, 200, { ok: true, runs: rows });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  // 设置读写
  ctx.web.api("/plugins/buddy-credits/subagent/settings", async (req: any, res: any) => {
    try {
      const input = await readBody(req);
      await reload();
      const result = validateConfigInput(input, cfg);
      if (!result.ok) return json(res, 400, { ok: false, errors: result.errors });
      cfg = normalizeConfig(result.value);
      await ctx.config.save(CONFIG_FILE, cfg);
      json(res, 200, { ok: true, config: cfg });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  // 豆包：状态 / 起停 / 问答 / 签到
  ctx.web.api("/plugins/buddy-credits/subagent/doubao/status", async (_req: any, res: any) => {
    try { await reload(); json(res, 200, { ok: true, doubao: await doubaoProbe(), checkin: await readCheckin() }); }
    catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/doubao/start", async (_req: any, res: any) => {
    try {
      await reload();
      const st = await doubaoStatus(cfg.doubao.port);
      if (st.ok) return json(res, 200, { ok: true, already: true, doubao: st });
      const launched = await launchDoubao({ exePath: cfg.doubao.exePath, port: cfg.doubao.port });
      if (!launched.ok) {
        // 有豆包进程但端口没通：多半是没带 --remote-debugging-port 起的
        return json(res, 200, { ok: false, error: launched.error, hint: `请完全退出豆包，再由插件重启；或手动执行：${cfg.doubao.exePath} --remote-debugging-port=${cfg.doubao.port}` });
      }
      json(res, 200, { ok: true, already: false, ms: launched.ms, doubao: await doubaoProbe() });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/doubao/ask", async (req: any, res: any) => {
    try {
      await reload();
      const input = await readBody(req);
      const prompt = String(input?.prompt || "").trim();
      if (!prompt) return json(res, 400, { ok: false, error: "prompt 不能为空" });
      const out = await doubaoAsk({ port: cfg.doubao.port, prompt, timeoutMs: Math.max(10000, Number(input?.timeoutMs) || 120000) });
      json(res, 200, { ok: true, ...out });
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  ctx.web.api("/plugins/buddy-credits/subagent/doubao/checkin", async (req: any, res: any) => {
    try {
      await reload();
      const input = await readBody(req);
      const claim = input?.claim !== false;
      const out = claim
        ? await doubaoCheckin({ port: cfg.doubao.port, claim: true })
        : await doubaoCheckinStatus({ port: cfg.doubao.port });
      await saveCheckin(out);
      json(res, 200, out);
    } catch (error: any) { json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
  });

  // 页面
  const readCheckin = async () => {
    try { return JSON.parse(await (await import("node:fs/promises")).readFile(CHECKIN_FILE, "utf8")); }
    catch { return null; }
  };
  const saveCheckin = async (out: any) => {
    try {
      const fs = await import("node:fs/promises");
      const prev = await readCheckin();
      const at = new Date();
      const day = at.toLocaleDateString("sv-SE");
      const next = {
        at: Date.now(), day, ok: !!out?.ok, checked_in: !!out?.checked_in,
        continuous_days: out?.continuous_days ?? 0, reward_amount: out?.reward_amount ?? 0,
        total_points: out?.total_points ?? 0, error: out?.error || "",
        last: prev && prev.day === day ? (prev.last || prev) : { ...(out || {}) },
      };
      await mkdir(DATA, { recursive: true });
      await fs.writeFile(CHECKIN_FILE, JSON.stringify(next, null, 2), "utf8");
    } catch { /* 记录失败不影响签到结果 */ }
  };

  // ── 页面 ────────────────────────────────────────────
  ctx.web.page("/plugins/buddy-credits/subagent/", async (_req: any, res: any) => {
    let readme = "";
    try { readme = await readFile(join(DATA, "..", "README.md"), "utf8"); } catch { readme = "（README.md 缺失）"; }
    const html = renderRunnerPage({ readme });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'",
    });
    res.end(html);
  }, { title: "子代理", settings: true, navigation: true });

  // ── 自动签到（默认关；时间到且今天没签过就跑一次）──
  const maybeAutoCheckin = async () => {
    try {
      await reload();
      if (!cfg.doubao.autoCheckin) return;
      const now = new Date();
      const day = now.toLocaleDateString("sv-SE");
      const prev = await readCheckin();
      if (prev && prev.day === day && prev.checked_in) return;
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      if (hhmm < cfg.doubao.checkinTime) return;
      const st = await doubaoStatus(cfg.doubao.port);
      if (!st.ok) return; // 豆包没开就不吵
      const out = await doubaoCheckin({ port: cfg.doubao.port, claim: true });
      await saveCheckin(out);
      logger.info("豆包自动签到", { ok: out.ok, checked_in: out.checked_in, reward: out.reward_amount });
    } catch (error: any) {
      logger.warn("豆包自动签到失败", { error: String(error?.message ?? error) });
    }
  };
  ctx.effect(() => {
    const t = setInterval(() => { void maybeAutoCheckin(); }, 60000);
    return () => clearInterval(t);
  });

  // 启动后 5 秒试一次自动签到（不等待）
  ctx.effect(() => {
    const t = setTimeout(() => { void maybeAutoCheckin(); }, 8000);
    return () => clearTimeout(t);
  });
}