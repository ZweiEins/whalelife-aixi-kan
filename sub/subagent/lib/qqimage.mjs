import { createHash } from "node:crypto";

/** QQ / 图库发图：把豆包出的图通过「图库」公开服务入库，QQ 私聊里再经「QQ」公开服务发出去。
 *
 *  两条都是对方插件**公开**的接口，不改对方插件的代码：
 *   - gallery（图库，官方）：`ctx.optional('gallery')` → `service.ingest({ base64, name, description, tags, purposes, source }, { signal })`
 *     返回 `{ id, asset }`；`id` 是图片字节的 sha256（64 位小写十六进制）。
 *   - qq（官方）：`ctx.optional('qq')` → `service.sendMedia({ sessionId, userId, actionId, parts }, { signal })`，
 *     `parts` 形如 `[{ type: 'image', id, mime, base64, asMeme: false }]`。
 *
 *  分工（0.1.33 起）：
 *   1) **入库对谁都做**（网页、QQ 私聊、QQ 群聊都一样）：只要图库服务在，就把豆包出的图收进图库，拿到 galleryId。
 *      图库没装 / 入库失败只写说明，绝不影响这次子代理运行，也不动网页端的 `[[img:本地路径]]`。
 *   2) **QQ 私聊直接发**：已经入库的图直接发给当前私聊对方（不需要主模型再调工具）。
 *      只有真的发出去了（回执 status=sent && confirmed）才把文本里的 `[[img:本地路径]]` 去掉。
 *   3) **QQ 群聊不擅自发**：群里发图是公开动作，group-chat / qq-group 两个群聊插件的约定都是
 *      「群内自动回复只发文字，图片要显式调用发图工具」。所以群聊只入库 + 给主模型一句显式提示
 *      （群号 + 图库 id + 该用哪个工具），由主模型按用户意图调用 `group_chat_image` / `qq_group_image`。
 *
 *  本文件是纯函数 + 可注入依赖，方便离线自测；不直接读宿主、不写盘。
 */

/** 稳定动作 ID：同一次运行同一张图永远是同一个，QQ 侧靠它防重。 */
export function actionIdFor(runId, index = 0) {
  return "subagent:" + String(runId || "run") + ":" + String(index);
}

/** 图片 id：sha256 小写 hex（gallery 与 qq 都用这个当图片身份）。 */
export function imageId(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** 认图片格式（按字节头）：png / jpeg / webp / gif；认不出返回空 mime。 */
export function sniffImage(buf) {
  if (!buf || !buf.length) return { mime: "", ext: "" };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: "image/png", ext: "png" };
  if (buf[0] === 0xff && buf[1] === 0xd8) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return { mime: "image/webp", ext: "webp" };
  if (buf.subarray(0, 4).toString("ascii") === "GIF8") return { mime: "image/gif", ext: "gif" };
  return { mime: "", ext: "" };
}

/** 从 QQ 私聊会话的 peer（`direct:<qq号>`）里取出对方 QQ 号；不是私聊 peer 就返回 ""。 */
export function qqUserIdOf(session) {
  try {
    const channel = String(session?.channel || "").toLowerCase();
    if (channel && channel !== "qq") return "";
    const peer = String(session?.peer || "");
    const m = /^direct:(\d{4,20})$/.exec(peer);
    return m ? m[1] : (/^\d{4,20}$/.test(peer) ? peer : "");
  } catch { return ""; }
}

/** 这次运行是不是 QQ 私聊场景（群聊是 qq-group / group-chat，不算）。 */
export function isQQSession(session) {
  const channel = String(session?.channel || "").toLowerCase();
  return channel === "qq";
}

/** QQ 群聊会话的群号；不是群聊会话返回 ""。
 *  群聊有两个插件：group-chat（群聊管家，渠道 group-chat / group-chat-<hash>）
 *  和 qq/group（渠道 qq-group / qq-group-<hash>），peer 都是 `group:<群号>`。 */
export function qqGroupIdOf(session) {
  try {
    const channel = String(session?.channel || "").toLowerCase();
    const isGroupChannel = channel === "group-chat" || channel.startsWith("group-chat-") ||
      channel === "qq-group" || channel.startsWith("qq-group-");
    if (!isGroupChannel) return "";
    const m = /^group:([1-9]\d{4,19})$/.exec(String(session?.peer || ""));
    return m ? m[1] : "";
  } catch { return ""; }
}

/** 这次运行是不是 QQ 群聊场景。 */
export function isGroupSession(session) {
  return !!qqGroupIdOf(session);
}

/** 图库里这张图的描述：任务/标题压平后截断（图库 description 上限 500，留足余量）。 */
export function galleryDescription({ label, task } = {}) {
  const raw = String(label || "").trim() || String(task || "").trim();
  const flat = raw.replace(/\s+/g, " ").trim();
  if (!flat) return "子代理（豆包桌面端）生成";
  return ("子代理·豆包生成：" + flat).slice(0, 400);
}

/** 把字节做成 gallery.ingest 要的入参。 */
export function ingestInput(buf, { name, description, source } = {}) {
  const info = sniffImage(buf);
  return {
    base64: buf.toString("base64"),
    name: name || ("doubao-" + Date.now().toString(36) + "." + (info.ext || "png")),
    description: description || "子代理（豆包桌面端）生成并自动入库的图片",
    tags: ["子代理", "豆包"],
    purposes: ["image"],
    source: source || "subagent",
  };
}

/** 把 gallery.ingest 的返回（{id, asset}）剥成我们要的。 */
export function parseIngestResult(value) {
  if (!value || typeof value !== "object") return { ok: false, note: "图库没有返回结果" };
  const id = String(value.id || value.asset?.id || "");
  if (!/^[a-f0-9]{64}$/.test(id)) return { ok: false, note: "图库返回的 id 不是合法图片 ID" };
  return { ok: true, id };
}

/** 组装 qq.sendMedia 的 parts（纯图片）。 */
export function mediaParts(buf, id) {
  const info = sniffImage(buf);
  if (!info.mime) return null;
  return [{ type: "image", id: String(id), mime: info.mime, base64: buf.toString("base64"), asMeme: false }];
}

/** 解读 qq.sendMedia 的回执。canRetry 沿用 QQ 的字段：只有明确没发出去才为 true。 */
export function parseSendReceipt(receipt) {
  if (!receipt || typeof receipt !== "object") return { ok: false, status: "", canRetry: false, messageId: "", note: "QQ 没有返回回执" };
  const status = String(receipt.status || "");
  const confirmed = receipt.confirmed === true;
  const messageId = receipt.messageId || receipt.parts?.find((p) => p?.messageId)?.messageId || "";
  const canRetry = receipt.canRetry === true;
  if (status === "sent" && confirmed) return { ok: true, status, canRetry: false, messageId: String(messageId || ""), note: "" };
  const note = String(receipt.error || ("QQ 发送未确认（" + (status || "未知") + "）")).slice(0, 200);
  return { ok: false, status, canRetry, messageId: "", note };
}

/** 给主模型的一句话：图已入图库后要不要/怎么发。已发成功或没有 id 时返回 ""。 */
export function sendHintFor({ ids = [], session, qqImage, groupTool = "" } = {}) {
  const list = (ids || []).map(String).filter(Boolean);
  if (!list.length) return "";
  const idText = list.join("、");
  if (qqImage && qqImage.ok === true) return "";
  // 只有「结果不确定」才要求先查回执、禁止重发；明确没发出去（没装 QQ / 没接口 / 被拒）照常给发图提示。
  if (qqImage && String(qqImage.status || "") === "uncertain") {
    return `图已入图库（id：${idText}），但 QQ 发送结果不确定；先用 qq_gallery_delivery 查回执，禁止换 actionId 重发。`;
  }
  const groupId = qqGroupIdOf(session);
  if (groupId) {
    const tool = groupTool || "group_chat_image";
    return `图已入图库，id：${idText}。要发到本群（群号 ${groupId}）用 ${tool}：{"groupId":"${groupId}","imageIds":["${idText.replace(/、/g, '","')}"],"actionId":"<自己起一个稳定的>","caption":"可选一句"}；群内发图是公开动作，只有用户明确要发才发，同一张别重发。`;
  }
  return `图已入图库，id：${idText}。要发到 QQ 私聊用 qq_send_gallery（先 qq_list_recipients 确认收件人，parts 里放 {"type":"image","id":"<图库 id>"}，可配一条文字）；同一张别重发。`;
}

/** 把豆包图收进图库（网页 / QQ 私聊 / QQ 群聊都一样做）。任何失败都不抛。 */
export async function ingestImages({ files, gallery, signal, description } = {}) {
  const list = Array.isArray(files) ? files : [];
  const ids = [];
  const notes = [];
  if (!gallery || typeof gallery.ingest !== "function") {
    return { attempted: false, ids, notes: ["没装「图库」插件或版本太老（要它的公开入库接口）"] };
  }
  for (let i = 0; i < list.length; i++) {
    const buf = list[i]?.buffer;
    const info = sniffImage(buf);
    if (!info.mime) { notes.push("第 " + (i + 1) + " 张格式不认识，没入库"); continue; }
    try {
      const input = ingestInput(buf, {
        name: String(list[i]?.path || "").split(/[\\/]/).pop() || undefined,
        description,
        source: "subagent",
      });
      const out = await gallery.ingest(input, signal ? { signal } : undefined);
      const parsed = parseIngestResult(out);
      if (parsed.ok) ids.push({ index: i, id: parsed.id, mime: info.mime });
      else notes.push("入库失败：" + (parsed.note || "未知"));
    } catch (e) {
      notes.push("入库失败：" + String(e?.message ?? e).slice(0, 120));
    }
  }
  return { attempted: true, ids, notes };
}

/** 把已入库的图发给当前 QQ 私聊。不是 QQ 私聊会话返回 null（网页 / 群聊不走这条路）。 */
export async function sendImagesToQQ({ runId, files, items, session, qq, signal } = {}) {
  if (!isQQSession(session)) return null;
  const list = Array.isArray(files) ? files : [];
  const prepared = Array.isArray(items) ? items : [];
  const paths = list.map((f) => f && f.path).filter(Boolean).join("、");
  const started = Date.now();
  const fail = (why, extra = {}) => ({
    ok: false, galleryIds: [], status: extra.status || "blocked", canRetry: !!extra.canRetry,
    note: `（QQ 发图没成：${why}${paths ? "；图还在本地：" + paths : ""}）`, detail: why, ms: Date.now() - started,
  });
  const userId = qqUserIdOf(session);
  const sessionId = String(session?.id || "");
  if (!userId) return fail("拿不到私聊对象");
  if (!sessionId) return fail("拿不到会话 ID");
  if (!qq || qq.outboundMediaApiVersion !== "1.0.0" || typeof qq.sendMedia !== "function") return fail("QQ 插件没开放发图接口（outboundMediaApiVersion≠1.0.0）");
  const sentIds = [];
  const notes = [];
  let status = "";
  let canRetry = prepared.length > 0;
  let uncertain = false;
  for (const item of prepared) {
    const buf = list[item.index]?.buffer;
    if (!buf) { notes.push("第 " + (Number(item.index) + 1) + " 张图不在本地，没发"); canRetry = false; continue; }
    // QQ 侧会校验 sha256(原图) === id；对不上直接不发，别让 QQ 报难懂的错。
    if (imageId(buf) !== item.id) { notes.push("第 " + (Number(item.index) + 1) + " 张图与图库 id 不符，没发"); canRetry = false; continue; }
    const parts = mediaParts(buf, item.id);
    if (!parts) { notes.push("图片格式不认识，没发"); canRetry = false; continue; }
    try {
      const receipt = await qq.sendMedia({
        sessionId, userId, actionId: actionIdFor(runId, item.index), parts,
      }, signal ? { signal } : undefined);
      const r = parseSendReceipt(receipt);
      status = r.status || status;
      if (r.ok) sentIds.push(item.id);
      else {
        notes.push(String(r.note || "发送未确认"));
        if (!r.status || r.status === "uncertain") uncertain = true;
        canRetry = canRetry && r.canRetry === true;
      }
    } catch (e) {
      // 调用本身抛了：已经提交过没有说不准（可能发出去了），按「不确定」处理，不许盲目重发。
      notes.push("发送失败：" + String(e?.message ?? e).slice(0, 120));
      uncertain = true;
      canRetry = false;
    }
  }
  const ms = Date.now() - started;
  if (sentIds.length) {
    return {
      ok: true, galleryIds: sentIds, status: "sent", canRetry: false, ms,
      note: `（图已发到你的 QQ 私聊：${sentIds.length} 张；图库 id ${sentIds.join("、")}）`,
      detail: "已发到 QQ；图库 id " + sentIds.join(","),
    };
  }
  const finalStatus = uncertain ? "uncertain" : (status || "failed");
  return {
    ok: false, galleryIds: [], status: finalStatus, canRetry: finalStatus === "uncertain" ? false : canRetry, ms,
    note: `（QQ 发图没成：${notes.join("；") || "未知原因"}${paths ? "；图还在本地：" + paths : ""}）`,
    detail: notes.join("；") || "未知原因",
  };
}

/** 豆包出图后的完整流程：先入库（谁都做），QQ 私聊直接发，QQ 群聊只给提示不擅自发。
 *  纯编排、可注入，方便离线自测；任何一步失败都不抛，也不影响子代理运行结果。
 *  返回 { gallery:{ids}|null, events:[], qq:回执|null, note, stripImgMarks, sendHint }。 */
export async function publishImages({
  runId, files, session, description, gallery, gallerySignal, qq, qqSignal, groupTool = "",
} = {}) {
  const list = Array.isArray(files) ? files : [];
  const out = { gallery: null, events: [], qq: null, note: "", stripImgMarks: false, sendHint: "" };
  const ingested = await ingestImages({ files: list, gallery, signal: gallerySignal, description });
  if (ingested.ids.length) {
    out.gallery = { ids: ingested.ids.map((x) => x.id) };
    out.events.push({ name: "gallery_ingest", ok: true, result: out.gallery.ids.join(" , ") });
  } else if (ingested.attempted) {
    out.events.push({ name: "gallery_ingest", ok: false, result: ingested.notes.join("；") || "没进图库" });
  }
  if (isGroupSession(session)) {
    // 群聊：不擅自发（群内发图是公开动作，群聊插件的约定是图片必须显式调用工具发）。
    out.sendHint = sendHintFor({ ids: out.gallery?.ids || [], session, groupTool });
    return out;
  }
  if (!isQQSession(session)) {
    // 网页等其它会话：只入库，不动 QQ、不动 [[img:本地路径]]；给一句怎么发的提示。
    out.sendHint = sendHintFor({ ids: out.gallery?.ids || [], session });
    return out;
  }
  if (!ingested.ids.length) {
    const paths = list.map((f) => f && f.path).filter(Boolean).join("、");
    const detail = ingested.notes.join("；") || "没进图库";
    out.qq = {
      ok: false, galleryIds: [], status: "blocked", canRetry: false,
      note: `（QQ 发图没成：${detail}${paths ? "；图还在本地：" + paths : ""}）`, detail, ms: 0,
    };
    out.note = out.qq.note;
    return out;
  }
  out.qq = await sendImagesToQQ({ runId, files: list, items: ingested.ids, session, qq, signal: qqSignal });
  out.note = out.qq?.note || "";
  out.stripImgMarks = out.qq?.ok === true;
  out.sendHint = sendHintFor({ ids: out.gallery?.ids || [], session, qqImage: out.qq });
  return out;
}

/** 兼容旧名：入库 + 发 QQ（只对 QQ 私聊；其它会话返回 null）。 */
export async function deliverImagesToQQ({
  runId, files, session, gallery, qq, signal, description,
} = {}) {
  if (!isQQSession(session)) return null;
  const out = await publishImages({
    runId, files, session, description,
    gallery, gallerySignal: signal, qq, qqSignal: signal,
  });
  return out.qq;
}