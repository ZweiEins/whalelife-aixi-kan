/*! WhaleLife「子代理」子插件 · 工具中文短名 + 分组 + 读写分类（纯 JS，无宿主依赖）。
 *
 * 0.1.37 起：设置页的工具勾选项要「英文名 + 中文说明」。中文从哪来，按这个优先级：
 *   1) 宿主工具自带的 description（ctx.tools.list()[i].function.description）里抽出来的中文短句
 *      —— 由 index.ts 的 toolCatalog() 传进来（页面接口 `state.tools[].label`），不写死在页面里；
 *   2) 这份内置短名表 TOOL_LABELS（常见内置/自带插件的工具，按真实语义写死，省得每次截长描述）；
 *   3) 都没有 → label 留空，页面只显示英文名（宁缺不编）。
 *
 * 写类工具（只读模式会被滤掉）：
 *   · hands_write / hands_run / hands_node —— 0.1.36 之前就有的三条，**不能少**；
 *   · 另外补一张 WRITE_HINTS：名字里明显会改文件/发消息/写数据的（画图、发 QQ、写信、记账…）。
 *     只读档位是「不改东西」的承诺，光拦 hands_* 已经不够了（现在白名单可以挂任意工具），
 *     所以顺手把「会往外面发东西 / 会写盘」的也归成写类。宁可保守标多，也别让只读档把图发出去。
 *
 * 分组（页面上的小标题）：hand / image / qq / memory / agent / other —— 按名字前缀 + 插件归属自动归类。
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { HANDS_TOOLS } from "./config.mjs";

/** 内置中文短名（≤8 字，鼠标 hover 看完整描述）。键是工具名，值就是中文。 */
export const TOOL_LABELS = {
  // —— 手（hands）：读写文件、跑命令 ——
  hands_list: "列目录",
  hands_read: "读文件",
  hands_write: "写文件",
  hands_run: "跑命令",
  hands_node: "跑脚本",

  // —— 画图 / 图库 / 画室（studio、gallery） ——
  draw: "画一张图",
  draw_batch: "批量画图",
  draw_task: "查画图任务",
  selfie: "自拍",
  self_portrait: "画自己（画风）",
  snapshot: "随手拍",
  paint: "画一幅",
  image_view: "看一张图",
  image_workflows: "列出图工作流",
  image_text: "图上压字",
  image_mask: "画蒙版",
  gallery_list: "看图库",
  gallery_search: "搜图库",
  gallery_tag: "给图打标签",
  gallery_delete: "删图",
  studio_status: "画室状态",
  studio_workflow: "看工作流",
  studio_workflows: "看工作流",
  studio_models: "看本机模型",
  studio_build: "拼工作流",
  studio_recommend: "推荐配置",
  studio_deploy: "部署画室",
  studio_env: "画室环境",
  video_task: "查视频任务",
  video_workflows: "列视频工作流",
  make_video: "做视频",
  comfy_generate: "ComfyUI 出图",
  comfy_workflow_list: "列 ComfyUI 工作流",
  media_understand: "看懂图/音视频",

  // —— QQ / 群聊 ——
  qq_list_recipients: "看能发给谁",
  qq_send_message: "发 QQ 消息",
  qq_send_image: "发 QQ 图片",
  qq_send_gallery: "发图库的图",
  qq_say: "用 QQ 说话",
  qq_acknowledge: "先回一句",
  qq_group_say: "群里说话",
  qq_group_list: "看群列表",
  qq_group_read: "读群消息",
  qq_group_members: "看群成员",
  qq_group_image: "群里发图",
  qq_group_tag_member: "群里 @ 人",
  qq_group_hold: "群里先不说话",
  qq_group_chime: "群里叮一下",
  qq_group_inscription: "翻群铭文",
  qq_reply_meme: "回个表情包",
  group_chat_say: "群聊说话",
  group_chat_list: "看群聊列表",
  group_chat_read: "读群聊",
  group_chat_members: "看群友",
  group_chat_image: "群聊发图",
  group_chat_tag_member: "群聊 @ 人",
  group_chat_hold: "群聊先不说话",
  group_chat_water: "群聊灌水",
  channels_hub_status: "渠道状态",
  channels_hub_send_image: "渠道发图",
  channels_hub_reply_mode: "渠道回复模式",
  zqzone_browse: "逛 QQ 空间",
  qzone_browse: "逛 QQ 空间",
  qzone_publish: "发 QQ 空间",
  qzone_read_image: "看空间图片",
  qzone_collect_image: "收空间图片",

  // —— 记忆 / 铭文 / 日记 / 体检 ——
  inscription_search: "翻原话",
  inscription_recent: "最近的对话",
  inscription_cards: "看摘要卡",
  inscription_stats: "铭文索引状态",
  inscription_atlas: "看关系图谱",
  inscription_growth: "看成长账",
  inscription_insight: "记忆体检",
  inscription_group: "看群聊摘要",
  memory_search: "搜记忆",
  memory_recall: "回忆",
  memory_remember: "记一条",
  memory_forget: "忘掉一条",
  remember_fact: "记下事实",
  memory_list: "列记忆",
  diary_read: "看日记",
  diary_write: "写日记",
  mood_status: "看心情",
  mood_change: "改心情",
  mood_diary: "心情日记",
  mood_summary: "心情小结",
  selfcare_status: "自诊状态",
  selfcare_snapshot: "自诊快照",
  selfcare_repair: "自诊修复",
  loop_start: "开一轮迭代",
  loop_round: "记一轮迭代",
  loop_close: "收尾这轮迭代",
  loop_status: "看迭代状态",
  self_wake_now: "叫醒自己",
  self_wake_off: "关掉自动醒",
  self_wake_status: "看自动醒",
  growth_signals: "成长信号",
  growth_report: "成长报告",

  // —— 子代理/外部代理 ——
  subagent_run: "派子代理",
  subagent_status: "看子代理",
  subagent_list: "列子代理",
  subagent_stop: "停子代理",
  subagent_delete: "删子代理记录",
  codex_run: "跑 codex",
  codex_read: "读 codex 输出",
  codex_status: "codex 状态",
  codex_stop: "停 codex",
  codex_tail: "追 codex 日志",
  dsh_run: "跑 DSH",
  dsh_status: "DSH 状态",
  opencode_run: "跑 opencode",
  opencode_status: "opencode 状态",
  marvis_run: "跑 Marvis",
  marvis_status: "Marvis 状态",
  antigravity_run: "跑 Antigravity",
  antigravity_status: "Antigravity 状态",
  workbuddy_run: "跑 WorkBuddy",
  workbuddy_status: "WorkBuddy 状态",
  workbuddy_credits: "WorkBuddy 额度",

  // —— 联网 / 搜索 ——
  web_search: "联网搜索",
  search_web: "联网搜索",
  search_image: "搜图",
  search_read: "读网页",
  search_status: "搜索状态",
  search_scholar: "搜论文",
  search_vertical: "垂类搜索",
  magpie_search: "搜素材",
  magpie_status: "素材状态",
  magpie_models: "看得懂的模型",
  surf_search: "冲浪搜索",
  surf_read: "读网页",
  surf_status: "冲浪状态",
  surf_image: "冲浪看图",
  see_now: "看一眼屏幕",
  screen_view: "看屏幕",

  // —— 语音 ——
  speak: "说一句",
  mouth_say: "开口说",
  d3_say: "用 D3 说话",
  d3_status: "D3 状态",
  gsv_start: "起语音模型",
  gsv_stop: "停语音模型",
  gsv_status: "语音模型状态",
  whale_song_sing: "唱一首",
  whale_song_status: "唱歌状态",
  whale_song_cancel: "取消唱歌",
  whale_song_player_only: "只播不唱",

  // —— 其它 ——
  hands_plan: "排个计划",
  computer_task: "操作电脑",
  see_now_status: "看屏状态",
  pond_status: "池塘状态",
  pond_list_friends: "看池塘好友",
  pond_read_letter: "读信",
  pond_draft_letter: "写信草稿",
  pond_send_letter: "寄信",
  pond_list_letters: "列信",
  pond_decide: "池塘决定",
  pond_block: "拉黑",
  chime_test: "试一下提醒",
  autonomy_schedule: "排自主任务",
  autonomy_intents: "看自主意图",
  autonomy_finish: "收尾自主任务",
  prompt_search: "搜提示词",
  prompt_pick: "挑提示词",
  prompt_recipe: "看配方",
  prompt_categories: "提示词分类",
  space_skills: "看技能",
  space_skill_save: "存技能",
  space_draft: "草稿",
  space_organize: "整理",
  space_trace: "看轨迹",
  space_ports: "看端口",
  space_run: "跑一下",
  space_trim: "修剪",
  heybox_read: "看小黑盒",
  heybox_comment: "小黑盒评论",
  games_replay: "看游戏回放",
  inspect_execution: "看执行明细",
  find_tools: "找工具",
  call_tool: "调工具",
  run_code: "跑代码",
};

/** 点名写类：这几个名字里没有特征词（或还带查询后缀），但确实会改东西。 */
const EXPLICIT_WRITE = new Set([
  "hands_write", "hands_run", "hands_node",
  "computer_task",           // 操作电脑：点鼠标敲键盘，肯定算写
  "loop_round", "loop_start", "loop_close",   // 记账/改迭代状态
  "draw", "draw_batch", "selfie", "self_portrait", "snapshot", "paint",
  "image_text", "image_mask", "comfy_generate", "make_video",
  "speak", "mouth_say", "d3_say",
]);

/** 一组「会改东西」的名字特征：名字里带这些词的，只读档位一律不给（宁可保守）。 */
const WRITE_NAME_RE = /(_write|_run|_say|_send|_publish|_upload|_delete|_remove|_save|_set|_block|_close|_start|_stop|_cancel|_sing|_post|_comment|_change|_repair|_deploy|_build|_ingest|_trim|_organize|_finish|_wake_now|_round|^loop_start|^loop_close|^draw|^paint|^selfie|^self_portrait|^snapshot|^image_text|^image_mask|^make_video|^comfy_generate|^speak$|^mouth_say$|^d3_say$|^computer_task$)/i;

/**
 * 这个名字算不算「写类」（只读模式要滤掉）。
 * 原有三条 hands 写工具一定算；再加上名字特征。查询类（*_list / *_read / *_status / *_search…）不算。
 */
export function isWriteToolName(name) {
  const n = String(name ?? "").trim();
  if (!n) return false;
  // ① 明确写类（不靠名字特征猜，直接点名）
  if (EXPLICIT_WRITE.has(n)) return true;
  // ② 纯查询后缀先兜掉：gallery_list / qq_group_read / inscription_search 之类
  if (/(_list|_read|_search|_status|_view|_get|_info|_stats|_show|_browse|_recent|_cards|_atlas|_insight|_group|_growth|_members|_recipients|_workflows|_models|_skills|_ports|_trace|_intents|_letters|_friends|_task)$/.test(n)) return false;
  // ③ 其余按名字特征判
  return WRITE_NAME_RE.test(n);
}
/** 分组：给页面上的小标题用。顺序也就是页面上的排序。 */
export const TOOL_GROUPS = [
  { id: "hand", title: "手 · 文件与命令" },
  { id: "image", title: "画图 · 画室 · 图库" },
  { id: "qq", title: "QQ · 群聊 · 空间" },
  { id: "memory", title: "记忆 · 铭文 · 自诊" },
  { id: "agent", title: "子代理 · 外部代理" },
  { id: "web", title: "联网 · 搜索 · 屏幕" },
  { id: "voice", title: "语音 · 唱歌" },
  { id: "other", title: "其它" },
];

const GROUP_PREFIX = [
  [/^hands_/, "hand"],
  [/^(draw|draw_batch|draw_task|selfie|self_portrait|snapshot|paint|image_|gallery_|studio_|video_|make_video|comfy_|media_understand)/, "image"],
  [/^(qq_|group_chat_|channels_hub_|qzone_|zqzone_|heybox_)/, "qq"],
  [/^(inscription_|memory_|remember_|diary_|mood_|selfcare_|loop_|self_wake_|growth_|insight|atlas|changelog)/, "memory"],
  [/^(subagent_|codex_|dsh_|opencode_|marvis_|antigravity_|workbuddy_|computer_|space_|autonomy_|pond_|hook|execution)/, "agent"],
  [/^(web_search|search_|magpie_|surf_|see_now|screen_|find_tools|call_tool|run_code)/, "web"],
  [/^(speak|mouth_say|d3_|gsv_|whale_song)/, "voice"],
];

/** 这个工具归哪一组（id 见 TOOL_GROUPS）。 */
export function groupOfTool(name) {
  const n = String(name ?? "").trim();
  for (const [re, id] of GROUP_PREFIX) if (re.test(n)) return id;
  return "other";
}

/**
 * 从宿主工具描述里抽一句「中文短说明」。
 * 宿主 tools.list() 的 description 是长中文（比如「列出目录内容。path 省略时列出工作目录；depth 为递归层数，默认 1。」），
 * 这里只取第一句、砍到 SHORT_MAX 字，不硬截在词中间（按标点断，断不了才硬截）。
 * 没有中文就返回 ""（不编）。
 */
export const SHORT_MAX = 24;
export function shortLabelFromDescription(desc) {
  const s = String(desc ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (!/[\u4e00-\u9fff]/.test(s)) return "";          // 纯英文描述不拿来当中文短名
  // 第一句：遇到 。！？；; 或者换行就停
  const first = s.split(/[。！？；;]/)[0].trim() || s;
  const noLead = first.replace(/^(可选[，,]?\s*|用来|用于|这(个)?工具(用于|用来)?)/, "").trim();
  const text = noLead || first;
  if (text.length <= SHORT_MAX) return text;
  return text.slice(0, SHORT_MAX - 1).replace(/[，,、\s]+$/, "") + "…";
}

/**
 * 一个工具的展示信息（页面直接拿去渲染）。
 * @param {{name:string, description?:string}} item  宿主工具（name + 描述）
 * @param {Set<string>|string[]} [selected]  已选中的工具名
 * @param {Set<string>|string[]} [installed] 宿主现在真装了的工具名（省略 = 全部可用）
 */
export function toolCard(item, selected, installed) {
  const name = String(item?.name ?? "").trim();
  const sel = selected instanceof Set ? selected : new Set(selected || []);
  const inst = installed == null ? null : (installed instanceof Set ? installed : new Set(installed));
  const desc = String(item?.description ?? "");
  const builtin = TOOL_LABELS[name] || "";
  const label = builtin || shortLabelFromDescription(desc);
  return {
    name,
    label,                                     // 中文短名（空 = 没有中文，页面只显示英文）
    desc: desc ? desc.replace(/\s+/g, " ").slice(0, 200) : "",  // 完整描述（hover title）
    group: groupOfTool(name),
    write: isWriteToolName(name),              // 只读档位会被滤掉
    selected: sel.has(name),
    installed: inst == null ? true : inst.has(name),
  };
}

/** 给一组工具做「卡片」，并补上「已选了但宿主现在没有」的（选过但插件卸了/改名了）。 */
export function toolCatalog(tools, selected, installed) {
  const sel = selected instanceof Set ? selected : new Set(selected || []);
  const inst = installed == null ? null : (installed instanceof Set ? installed : new Set(installed));
  const list = Array.isArray(tools) ? tools : [];
  const cards = list
    .filter((t) => t && t.name)
    .map((t) => toolCard(t, sel, inst));
  const have = new Set(cards.map((c) => c.name));
  // 白名单里有、但宿主没有这个工具：也摆出来（标 installed:false），不然用户看不见、删都不好删
  for (const n of sel) {
    if (have.has(n)) continue;
    cards.push({
      name: n,
      label: TOOL_LABELS[n] || "",
      desc: "",
      group: groupOfTool(n),
      write: isWriteToolName(n),
      selected: true,
      installed: inst == null ? false : inst.has(n),
    });
  }
  // 排序：已选优先 → 组顺序 → 名字
  const gOrder = new Map(TOOL_GROUPS.map((g, i) => [g.id, i]));
  cards.sort((a, b) => (Number(b.selected) - Number(a.selected))
    || ((gOrder.get(a.group) ?? 99) - (gOrder.get(b.group) ?? 99))
    || a.name.localeCompare(b.name));
  return { cards, groups: TOOL_GROUPS.filter((g) => cards.some((c) => c.group === g.id)) };
}

export default { TOOL_LABELS, TOOL_GROUPS, isWriteToolName, groupOfTool, shortLabelFromDescription, toolCard, toolCatalog, SHORT_MAX, HANDS_TOOLS };
