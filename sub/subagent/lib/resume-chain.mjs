/*! WhaleLife「子代理」子插件 · 续跑链分组（纯函数，无宿主依赖，离线可测）。
 *
 * 为什么要有这个：
 *   `resume` 每次都会 newRunId() 新建一条 run，只在新的那条上记 `resume: 旧 id`。
 *   历史记录不删（数据层不动），所以页面上原本是一条对话一串卡（151952 → 152011 → 152026），
 *   而且每张旧卡各有一个「续跑」按钮，点到最老的那条就会把中间轮次丢掉。
 *
 * 这里只做**展示分组**：把沿 resume 指针连起来的 run 归成一串（chain），页面一串只画一张卡，
 * 用最新那条的状态/耗时/摘要显示，卡上带「共 N 次」，展开能看历次。
 *
 * 规则：
 *   - 根（root）= 顺 resume 指针向上找不到父，或父不在本次给的列表里（被最近 30 条截断了 / 父被删了）。
 *   - 后代：`resume` 指向这一串里某条的其他 run。多分支也收进来（同一 root 的所有后代是一串）。
 *   - 防环：向上走时记 visited，遇到环就停（不会死循环）。
 *   - 孤儿：`resume` 指向不存在的 id → 它自己就是一条根（独立一串，不丢）。
 *   - 串内按 started 升序（旧 → 新）；`latest` = 串内最后一条（按 started，平手按 id 兜底）。
 *
 * 只依赖 run 的这几个字段：id / resume / started / status / resumable。
 * 注意：这几个函数是**自包含**的（不互相调用、不用模块级 helper）——
 * 页面会把它们的源码 toString() 后直接塞进内联脚本里用，两边就是同一份代码，不会走样。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

/** 把一组 run 沿 `resume` 指针归成一串串的「链」（纯函数，不改输入）。 */
export function groupRunsByResume(runs) {
  const list = (Array.isArray(runs) ? runs : []).filter((r) => r && r.id);
  const byId = new Map();
  for (const r of list) if (!byId.has(r.id)) byId.set(r.id, r);

  // 找根：顺 resume 往上走，父不在列表里 / 没 resume / 遇到环 → 这条就是根。
  const rootOf = (r) => {
    const seen = new Set([r.id]);
    let cur = r;
    while (cur && cur.resume) {
      const parentId = String(cur.resume);
      if (!parentId || seen.has(parentId)) break;        // 环 → 停在这
      const parent = byId.get(parentId);
      if (!parent) break;                                 // 父不在列表里 → 当根
      seen.add(parentId);
      cur = parent;
    }
    return cur.id;
  };

  const buckets = new Map();   // rootId -> runs[]
  for (const r of list) {
    const root = rootOf(r);
    let bucket = buckets.get(root);
    if (!bucket) { bucket = []; buckets.set(root, bucket); }
    bucket.push(r);
  }

  const out = [];
  for (const entry of buckets) {
    const rootId = entry[0];
    const items = entry[1];
    // 串内按 started 升序（旧 → 新），平手按 id 稳定排
    items.sort((a, b) => ((Number(a && a.started) || 0) - (Number(b && b.started) || 0)) || String(a.id).localeCompare(String(b.id)));
    const rootRun = byId.get(rootId) || items[0];
    const latest = items[items.length - 1];
    out.push({
      id: latest.id,                 // 一张卡用最新那条的 id（data-card / 选中态 / 过程框都挂它）
      rootId: rootRun.id,
      latest,
      root: rootRun,
      runs: items,                   // 旧 → 新，含根与所有后代
      size: items.length,            // 共 N 次
    });
  }

  // 链之间的顺序：按最新那条的 started 倒序（跟原来 runs 的倒序一致）
  out.sort((a, b) => ((Number(b.latest && b.latest.started) || 0) - (Number(a.latest && a.latest.started) || 0)) || String(b.id).localeCompare(String(a.id)));
  return out;
}

/** 链里所有「已结束」的 run（旧 → 新）。 */
export function finishedOfChain(chain) {
  const runs = (chain && Array.isArray(chain.runs) ? chain.runs : (chain && chain.latest ? [chain.latest] : []));
  return runs.filter((r) => r && r.status !== "running" && r.status !== "queued");
}

/** 链里最新那条的状态（过滤用）。 */
export function chainStatus(chain) {
  const runs = (chain && Array.isArray(chain.runs) ? chain.runs : []);
  const latest = chain && chain.latest ? chain.latest : runs[runs.length - 1];
  return latest ? String(latest.status || "") : "";
}

/**
 * 这条链的「续跑」该接谁：最新一条**已结束**的 run。
 * - 最新一条还在跑/排队 → 不给续跑（blocked），页面照旧给「停止」。
 * - 最新一条已结束但 resumable=false（没留下 .messages.json / 豆包后端），而链里更早的能续 →
 *   不让用户误点到老 run：blocked + 说明。
 * - 全链没有可续的 → blocked，说明没有可续的。
 * 返回 { id, blocked, reason }：id 是「点续跑会提交给 /run 的 resume」那一条。
 */
export function resumeTargetOfChain(chain) {
  const runs = (chain && Array.isArray(chain.runs) ? chain.runs : []);
  const latest = chain && chain.latest ? chain.latest : runs[runs.length - 1];
  if (!latest) return { id: "", blocked: true, reason: "这条链没有运行记录" };
  if (latest.status === "running" || latest.status === "queued") {
    return { id: "", blocked: true, reason: "最新一次还在跑，先等它结束（或停止）再续" };
  }
  if (latest.resumable) return { id: latest.id, blocked: false, reason: "" };
  const earlier = runs.filter((r) => r && r.id !== latest.id && r.status !== "running" && r.status !== "queued" && r.resumable);
  if (earlier.length) {
    return { id: latest.id, blocked: true, reason: "最新一次没留下对话历史，续不了；更早那次还能续，但接着它跑会丢中间轮次" };
  }
  return { id: latest.id, blocked: true, reason: "这条链没有可续的对话历史（豆包后端或老运行没有 .messages.json）" };
}

/** 按页面过滤档位筛链：以**链里最新那条的状态**为准。 */
export function filterChains(chains, filter) {
  const all = Array.isArray(chains) ? chains : [];
  if (!filter || filter === "all") return all;
  const statusOf = (c) => {
    const runs = (c && Array.isArray(c.runs) ? c.runs : []);
    const latest = c && c.latest ? c.latest : runs[runs.length - 1];
    return latest ? String(latest.status || "") : "";
  };
  if (filter === "running") return all.filter((c) => statusOf(c) === "running" || statusOf(c) === "queued");
  if (filter === "done") return all.filter((c) => statusOf(c) === "completed");
  if (filter === "failed") return all.filter((c) => !["completed", "running", "queued"].includes(statusOf(c)));
  return all;
}

/** 链的一个短签名：旧 → 新，各自 id/状态/可续/开始时间。页面放进卡片签名里，链变了才重建。 */
export function chainSignature(chain) {
  const runs = (chain && Array.isArray(chain.runs) ? chain.runs : []);
  return runs.map((r) => [r.id, r.status, r.resumable ? "1" : "0", Number(r && r.started) || 0].join(":")).join("|");
}

export default { groupRunsByResume, finishedOfChain, resumeTargetOfChain, chainStatus, filterChains, chainSignature };
