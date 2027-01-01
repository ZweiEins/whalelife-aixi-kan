# 子代理（WorkBuddy 的子插件）

> 子代理当前版本：**0.1.38**（随 WorkBuddy 父包一起发布；续跑链归并成一张卡 / 新建与续跑双入口 / 过程区清理）

在 **WhaleLife 进程内**用独立上下文跑一个子代理：自己组 system prompt，走 `ctx.llm.chat` 的工具循环（读文件、写文件、跑命令经「手」插件执行），到没有工具调用或步数上限时把最终文本交回主对话。

主对话的工具调用因此变少、上下文不被过程污染：适合派机械活（大范围搜索、读一堆文件、整理归类、代码审查）、长调查，以及「开几个子代理各干各的」。

作者：艾汐　协助者：勘　仓库：<https://github.com/ZweiEins/whalelife-aixi-kan>

## 装在哪

本插件是 **WorkBuddy**（`buddy-credits`）父插件的子插件，运行时完整 ID 是 `buddy-credits/subagent`：

```text
<宿主目录>/plugins/buddy-credits/
├── plugin.yaml              # 父插件（WorkBuddy）：sub: [subagent]
├── index.ts
└── sub/subagent/            # 本子插件
    ├── plugin.yaml          # id: subagent
    ├── index.ts             # 工具 + 接口 + 并发/排队/记录/自动签到
    ├── lib/                 # config / store / loop / doubao / page（纯 JS）
    ├── data/                # config.json / runs/ / checkin.json
    ├── test/selftest.mjs    # 离线自测
    └── README.md            # 本文件
```

控制台在「插件管理 → WorkBuddy」里，顶部页签会多出「子代理」；页面路径 `/plugins/buddy-credits/subagent/`。页签：**运行 / 设置 / 接入说明**。

## 和自我迭代（selfcare/loop）拼起来

社区插件「自我迭代」（`selfcare/loop`，作者 SSSSmallSlimeSmile）会按设置每 10 分钟往主会话推一轮「下一轮」，主会话自己决定这轮自己干还是派给子代理。子代理这边**不改 selfcare**，只用它的公开工具 `loop_round` 记账：

- 主会话调用：`subagent_run({ task, loop: "<loopId>", wait: false })`（`loop` 就是 selfcare 给的 loop id，比如 `lp_xxx`）。
- 这次运行结束后——不管 `completed` / `failed` / `max_steps` / `cancelled` / `timeout`——子代理会自动调
  `loop_round({ id: "<loopId>", by: "子代理"（或 "子代理·<模型>"）, did: "<label 或任务摘要>（<状态>）", result: "<最终文本摘要 / 失败原因>" })` 记一轮。
- **防重复记账**：用了 `loop` 参数、且自动记成功了，结果里会明确写「已记第 N 轮」。**用了 `loop` 参数，主会话就别再自己调 `loop_round`**，否则同一个 loop 会被记两轮（一轮子代理、一轮主会话）。
- 失败也不拖累运行：loop 插件没装 / loop id 不存在 / loop 已经结束 / `loop_round` 调用失败，只在结果里留一句「未能记到自我迭代：…」并在这条运行的事件轨迹里写一条 `loop` 事件（哪个 loop、成功没），**子代理这次运行本身照样算数**。
- 边界档 `careful`（谨）那一档 selfcare 明确说「不派无头 agent」，我们也不派——那档轮次里别把活丢给子代理；`normal` / `loose` 才用这条联动。
- 没传 `loop` 的调用：行为跟以前完全一样，不会去碰 selfcare。
- 设置页的「接入说明」里也写了同一段。

## 和自我唤醒（selfcare/wake）拼起来

社区插件「自我唤醒」（`selfcare/wake`）每个开着的分页到点会往主会话丢一轮输入，也提供公开接口 `POST /plugins/selfcare/wake/fire`（`{ profile?, source?, id?, force? }`，立刻回 202）可以叫醒它。子代理用的是这个：

- 异步运行（`wait:false`）结束时（`completed` / `failed` / `max_steps` / `cancelled` / `timeout` 都算）会发一次
  `POST /plugins/selfcare/wake/fire`，body：`{ "profile": <设置 wakeProfile 或空>, "source": "subagent", "id": "<runId>", "force": false }`——让主会话那边醒来读结果。
- 同步（`wait:true`）默认**不**叫醒（调用方本来就在等结果）；要叫就在那次调用里明确 `wake: true`。
- 顺序：**先记 `loop_round`，再 fire 唤醒**——被叫醒的那一轮看到的是已经记好的账。
- 没装 / 没启用 / 登录失败 / 返回非 2xx / 分页不存在：只记一条 `wake` 事件（成功没、原因），结果里带「已叫醒 WL」或「未能叫醒：…」，**不影响子代理本身**。
- 插件地址和密码从宿主 `config/config.json` 的 `web.host` / `web.port` / `web.password` 读，不硬编码端口。
- 这一整套和「无头代理 + 自我唤醒」是同一个套路（无头代理是终态时 POST fire）；不改 selfcare，也不改 agents 插件。
## 和「无头代理」（agents）的区别

| | 无头代理（agents） | 子代理（subagent） |
|---|---|---|
| 在哪跑 | 起外部 CLI/HTTP（codex exec / dsh headless / opencode …） | WL 进程内，`ctx.llm.chat` + 工具循环 |
| 上下文 | 外部代理自己的 | 子代理自己的（独立，不带人格/记忆） |
| 用谁的额度 | 那个 CLI 自己的登录态 | WL 里配的模型（反代 MiniMax 8788、千问 3425、WorkBuddy 8786/8377…），或豆包桌面端 |
| 工具 | 外部代理自带 | 「手」插件（hands）的 5 个工具，按模式/清单裁剪 |
| 适合 | 要那个 CLI 的能力（代码编辑、沙箱、ACP） | 花反代积分、轻量派活、多个并行 |

两者不冲突，可以都装。

## 模型从哪来（重要）

**子代理不自己配模型**，它用的是 **WhaleLife「模型服务」里已启用的对话模型**：

- 要能用，WL 的模型服务里得有一个**类型 chat、可调用（openai-compatible 协议）**的模型——本地反代（MiniMax 8788、千问 3425、WorkBuddy 8786/8377…）或外部 API 都行。
- **新增 / 移除模型在 WL 的「模型服务」页做**（加 provider + 对话模型），或者让你的 AI 调 `/api/model-config` 接口加；加好之后回子代理设置页刷新就能在下拉里选。
- 子代理设置页的「默认模型 / 备用模型」只从 WL 可用模型里选，**不内嵌增删**（模型归 WL 管）。页面上有「打开模型服务 →」链接（`#models`）。
- 没配任何模型时，`subagent_run` 会明确报「没有可用的模型：WL「模型服务」里现在没有可调用的对话模型……请先去模型服务加一个」，不会瞎编一个名字去调。
- **豆包后端不需要 WL 模型**：把 `model` 设成 `doubao`（或默认模型选 `doubao`）时走豆包桌面端 CDP，不消耗反代积分，也不需要 WL 里配豆包模型。

## 工具（给主对话用）

| 工具 | 危险级 | 干什么 | 参数 |
|---|---|---|---|
| `subagent_run` | ask | 派一个子代理（同步等结果，或 `wait:false` 异步） | `task`（新开必填；续跑可空）、`label`、`model`、`max_steps`（1–500）、`mode`、`tools`、`wait`、`resume`（接着一条**已结束**运行的对话历史继续干）、`loop`（自我迭代 loop id，跑完自动记一轮）、`wake`（跑完叫醒 WL：true/false 或分页 id） |
| `subagent_status` | safe | 看状态/结果/过程；`id` 省略列全部 + 今日花费 | `id?` |
| `subagent_list` | safe | 列最近几次（摘要） | `limit?` |
| `subagent_stop` | ask | 停一个（排队中的直接取消，运行中的中止） | `id` |
| `subagent_delete` | ask | 删一条已结束记录（含轨迹） | `id` |

## 续跑（resume）：接着一个已有子代理继续干

同一个上下文接着干，别新开一个 —— 传 `resume=<上次的 run id>`：

```js
subagent_run({ task: "接着把剩下两个文件看完", resume: "sa-20261229-153012-ab12" })
// task 也可以不写：subagent_run({ resume: "sa-20261229-153012-ab12" })
```

- 每条运行都会把这次跑下来的对话历史存一份 `data/runs/<id>.messages.json`（`role` / `content` / `tool_calls` / `tool_call_id`），resume 就是把它读回来当初始上下文。
- 续跑出来是**一条新的运行**（新 id，旧的那条原样留着），结果里带 `resume: "<旧 id>"`；`subagent_status` 的单条查询里带 `resumable: true/false` 和一句 `resumeHint`。
- **限制（都会如实报错，不会偷偷新开一条）**：
  - 只能接**已结束**的运行（`completed` / `failed` / `max_steps` / `aborted` / `cancelled` / `timeout` / `interrupted`）。还在 `running` / `queued` 的会报「还在跑/排队，等它结束再续」。
  - **0.1.35 之前跑的老运行没有 `.messages.json`，续不了**（报「没留下可续的对话历史」，只能新开）。
  - **豆包后端**（`model="doubao"`）是一问一答、不带上下文，续不了。
  - **删掉运行记录**（`subagent_delete` / 页面删除 / 「清空已完成」/ 超 `maxRuns` 被清理）会连 `.messages.json` 一起删掉，之后再也不能续它。
- 同一个旧运行可以被续多次：每次都是独立的新 run、各自一份历史上游，**互不串上下文**，旧的 `.messages.json` 只读不改。
- `interrupted`（插件重载 / 宿主重启）的运行只要当时落过历史，**重启后照样能续**。
- 续跑时沿用本次的 `mode` / `tools` / `model` / `max_steps`，system 提示按本次配置重新生成（只读改成可写、允许根目录变了，提示跟着变）。
- 对话历史超过 1 MiB 会按「保 system + 最近若干条」裁剪再写盘，中间省掉几条时会在 system 提示末尾注明；**裁剪只影响喂给模型的历史，不会改旧的运行记录**。
- 页面上：卡片上有「续跑」按钮（只对能续的显示），点了会预填 id 并显示提示条。

**怎么触发**（网页对话或 QQ 私聊里直接说，不用说工具名）：

- 「派个子代理去 E:\whalelife-main\plugins 看看有哪些插件，每个一句话总结」
- 「用 MiniMax 子代理把 README 里关于反代的段落整理成清单，只读就行」
- 「开两个子代理：A 读 A 文件，B 读 B 文件，都只读」
- 「异步开个子代理去审这个文件，跑完我再问你」（`wait:false`，结果用 `subagent_status` / `subagent_list` 查，不会自动往主对话塞消息）

**状态机**：`queued`（排队）→ `running` → `completed` / `failed` / `max_steps` / `aborted`（无进展）/ `cancelled` / `timeout` / `interrupted`（插件重载或宿主重启时把上次没跑完的标成这个）。并发上限 `maxConcurrent`（默认 2），超了排队，有空位自动开跑。

**多子代理**：一次可以同时开多个，每个有独立 id 和独立上下文，互不共享。异步完成后不会自动往主对话发消息，靠 `subagent_status` / `subagent_list` 读。

## 设置（`sub/subagent/data/config.json`）

| 键 | 默认 | 说明 |
|---|---|---|
| `defaultModel` | 空 | 默认模型配置 ID（WL 模型服务里 type=chat 且 callable 的；或 `doubao`）。留空时自动按偏好挑一个可用的反代模型（MiniMax-M3.1-Flash → 千问 deepseek-flash → WorkBuddy → 国际版 → hy4flash-free），都不在就取第一个 chat 模型；一个都没有就报错并提示去模型服务加 |
| `fallbackModels` | `[]` | 备用模型，按序使用 |
| `maxSteps` | 12 | 最大步数，**1–500**（次调用可用 `max_steps` 覆盖，同样夹在 1–500） |
| `timeoutSec` | 300 | 总超时，10–7200（2 小时） |
| `maxOutputBytes` | 16000 | 单次工具输出截断，1000–200000（按字节） |
| `defaultMode` | `read-only` | 只读 / `workspace-write` |
| `allowedRoots` | `[]` | 允许根目录（空 = 跟随 hands 的 roots 提示） |
| `maxConcurrent` | 2 | 并发上限，1–12 |
| `maxRuns` | 50 | 保留运行记录条数（含 `.events.jsonl` 与 `.messages.json`），1–500；超了删最旧的已结束记录 |
| `allowedTools` | 全部 5 个 hands | 允许子代理用的工具白名单；可用宿主当前安装的任意工具（默认仍是 5 个 hands，上限 200 个）；只读模式会自动过滤掉写类/命令类工具 |
| `systemPrompt` | 空 | 自定义系统提示词（空 = 内置默认） |
| `doubao.exePath` | `G:\Doubao\app\Doubao.exe` | 豆包可执行文件 |
| `doubao.port` | 9223 | 调试端口 |
| `doubao.autoStart` | true | 需要时由插件后台拉起豆包 |
| `doubao.autoCheckin` | false | 自动签到 |
| `doubao.checkinTime` | `08:00` | 每天时间（HH:MM） |
| `wakeOnDone` | false | 异步运行（`wait:false`）跑完自动叫醒 WL（调自我唤醒 selfcare/wake 的 fire）|
| `wakeProfile` | 空 | 叫醒哪个自我唤醒分页（profile id）；空 = 第一个分页 |

## 权限与工具集

- 默认**只读**：只给 `hands_list` / `hands_read`；写文件和跑命令的工具在只读模式下**不会**出现在给模型的清单里，就算模型自己编出来也会被拒。
- 要写/跑命令必须在派活时显式 `mode="workspace-write"`（或在设置里改默认模式）。
- 所有文件/命令都经**「手」（hands）插件**执行，受 hands 的 `roots` 限制。子代理不重写一套读写/pwsh。
- 可以按需裁剪 `allowedTools` / `tools` 参数（如只给只读三件套）。
- `subagent_run` / `stop` / `delete` 是 `ask`；`status` / `list` 是 `safe`。子代理调 hands 工具的 permission 沿用主会话的权限档，由 WL 的权限机制判定。

## 可选依赖：手（hands）

本插件**不硬依赖** hands（`depends` 里没写它）。它运行时探测 `ctx.tools.list()`：

- **装了** → 子代理能用 `hands_list / hands_read / hands_write / hands_run / hands_node`。
- **没装 / 没启用** → 不再把运行判失败：本次运行按「真的装了的工具」过滤一遍（缺的直接丢掉，清单为空就不给模型传工具），**纯问答照常跑**；事件轨迹里记一条 `tools_missing` 提示（缺哪些、还剩哪些），不会退回内置的文件/pwsh。要读写文件/跑命令还是得装 hands。

hands 是**别人（管理员）的社区插件**，**不是本插件写的、不是 WhaleLife 官方组件、也不包含在本插件包里**：

- 名称：手（hands）——**我们实测用的版本是 v0.2.12**（当前最新，2026-12-30 本机升到它；之前测的是 v0.2.9）
- 作者：SSSSmallSlimeSmile
- 仓库：<https://github.com/SSSSmallSlimeSmile/whalelife-plugin-hands>
- 许可：AGPL-3.0-only（与本插件一致）
- **要用子代理读写文件/跑命令，得自己装 hands**：它目前还没有被社区商店收录，只能去作者仓库的 Releases 下包（或把源码放到 `<宿主目录>/plugins/hands/`）再在「插件管理」里启用。
- 装好之后装的是 `<宿主目录>/plugins/hands/`（**独立顶层插件**，ID 就是 `hands`，不是 `buddy-credits` 的子插件）。子代理按 `ctx.tools.list()` 运行时探测它，不硬依赖、不改它一行代码。
- **为什么不打包带它**（按 WhaleLife 官方打包/安装机制核过，别硬塞）：
  - 商店发行包（`tools/build-community-package.mjs`）只认根目录的 `plugin.yaml` + `index.ts` 和 `sub/<子插件 ID>/`；`bundledPluginIds` 也只能写「包内子插件」（官方安装器 `community-install-receipts.ts` 会校验 `bundledPluginIds` 必须以本插件 id + "/" 开头），**没有「包里附一个别的顶层插件」这种机制**。
  - 把 hands 挪成 `sub/hands` 会变成 `buddy-credits/hands`：插件 ID 变了、它自己的页面路由 `/plugins/hands/` 和 `plugins/hands/data/` 都按顶层位置写死（改它代码 = 改别人的插件，审核也不认）。
  - 所以：**hands 不进本插件的发行包，也不改它**。要用子代理读写文件/跑命令就先自己装 hands（见上）。

## 豆包桌面端后端（CDP）

- **让豆包画图/生图**：调 `subagent_run`，传 `model="doubao"` 和画图任务；**不要调 `draw(backend="doubao")`**——studio 的 draw 没有豆包后端（会报「没有这个后端：doubao」），豆包是走子代理这里的。
- 设置里把默认模型或 `model` 参数设成 `doubao`，子代理就不走 `ctx.llm.chat`，而是把任务通过 CDP 丢给豆包桌面端，等回复当最终文本（**一问一答，不带工具**；不花反代积分，不需要 WL 模型）。
- 豆包必须带 `--remote-debugging-port=9223` 启动；插件能检测 9223 通不通、有没有对话页，也能点「启动豆包（后台）」用 `Start-Process -WindowStyle Minimized` 带端口拉起（**后台/最小化能跑，不抢焦点**）。
- 插件里的桥优化了等待：轮询 100ms + 文本稳定 500ms 就返回（原版 1500ms 轮询 + 连续两轮稳定 ≈ 4.5 秒）；实测 2.2 秒 vs 原版 5.3 秒（本机）。
- **0.1.25 修**：`Cdp.send` 之前一直用连接的 8 秒超时，`eval(expr, timeoutMs)` 的 `timeoutMs` 没生效 → 生图/长回答 8 秒就被判「CDP 调用超时」。现在按传入超时等；且「结束」要同时满足「文本稳定 500ms」**和**「豆包不在生成」（`chat_input_send_button` 的 `aria-disabled` 不再是 `true`）——豆包出图会先吐一句停几秒再续，只看文本稳定会早退。实测出图 10.9–13.4 秒 `completed`。
- **0.1.32**：修 iframe 里的顶层跳转——父插件页「子代理 →」会用绝对 hash + `target="_top"` 切到顶层（原来相对 `#` 只改了 iframe 自己的 URL，看着像点了没反应）；本页「← 回到对话」「打开模型服务 →」按 `document.referrer` 认外壳（`/new#...` 还是 `/#...`），在 `/new` 里不再被甩回旧版控制台。只读本页 referrer，不碰宿主 DOM/全局变量。
- **0.1.31**：和「自我迭代」（selfcare/loop）、「自我唤醒」（selfcare/wake）联动 —— `subagent_run` 加 `loop`（跑完自动 `loop_round` 记一轮）与 `wake`（跑完 POST `/plugins/selfcare/wake/fire` 叫醒 WL）；设置加 `wakeOnDone` / `wakeProfile`；两处失败都只记事件不影响运行；先记 loop 再 fire。新增 `lib/linkage.mjs`、`selftest.mjs` 加 12 项（共 35 项）。
- **0.1.30**：补刀 —— 运行中的卡片用时（`Date.now() - started`）原来算进了渲染签名，每轮都变导致那张卡仍被重建。现在改成 `data-since` 占位 span，由 1 秒 `tickElapsed()` 原地改文本；卡片签名不含实时用时。
- **0.1.29**：修页面抖动 —— 1.8 秒轮询的 `paint()` 原来无条件重写 `#stats` / `#cards` / `#db-stats` 的 `innerHTML`，数据没变也重建全部节点。现在三处都先比渲染签名，没变就一个 DOM 都不碰；卡片区真变了才更新，并复用没变的卡片节点。`selftest.mjs` 加了 2 条回归（内联脚本语法 + 无变化不重写 DOM），共 23 项。
- **0.1.28**：撤回 0.1.26 那种「往 WL 宿主 `core/ui/` 注入面板脚本」的做法（改宿主 = 审核不过，也不该依赖控制台内部 DOM）。现在只用插件 API 允许的入口：侧栏「子代理」（`navigation: true`）、本页深链 `?run=<id>`、以及主对话气泡里的 Markdown 链接。
- **0.1.27**：豆包生图后，子代理会把图床图片下载到 `data/images/` 并在结果末尾附 `[[img:<本地路径>]]`，这样 WL 聊天里能直接显示这张图（豆包本身只给资源 ID / 图床 URL，不给本地文件）。实现要点：发之前先记下页面上已有的 https 图 URL 集合，回复结束后再等新图挂上（豆包「文字先出、图后到」，实测差约 1 秒，最多等 6 秒）。
- **0.1.38**：页面交互修补（不动数据模型，历史记录都留着）：
  - **续跑链归并**：沿 `resume` 指针归成一串（`lib/resume-chain.mjs`），一串只画一张卡，带「共 N 次」徽标、可展开历次、点旧 run 看过程；缺父当根 / 孤儿独立 / 成环不死循环 / 独立 run 不丢；过滤按链里最新一条的状态。
  - **卡片续跑只接这一串最新那条**（`resumeTargetOfChain`）：最新在跑给「停止」；最新不可续但更早能续 → 禁用并说明。
  - **新建 / 续跑两个入口**：主按钮「＋ 创建新的子代理」（永远全新上下文）；续跑条里独立按钮「继续这一串（接着 <短 id>）」。
  - **小交互**：点续跑自动清空输入框旧文字（取消/切回新建还原）；清空已完成或删掉正在看那条时过程区一并清掉（`clearProc()`）。
  - 自测 **124 项通过**。

- **0.1.37**：**工具集可自由勾选**（0.1.36 之前 `allowedTools` 只认「手」那 5 个工具）
  - **配置**：`allowedTools` 不再被砍成 5 个 hands —— 现在能挂宿主**当前装了的任何工具**（画图、QQ、铭文、搜索…）；`validateConfigInput` 只校验写法（`/^[a-z][a-z0-9_.:-]{1,63}$/`）、去重、上限 200，不再报「未知工具」。**默认值仍是那 5 个 hands**（老用户不裸奔），显式给 `[]` 仍表示一个都不给。
  - **安全**：只读（`read-only`）模式下写类工具一律不给模型——除原来那三条 `hands_write / hands_run / hands_node`，新加 `lib/tool-labels.mjs` 的 `isWriteToolName()`：点名写类（`draw*`/`selfie`/`self_portrait`/`image_text`/`comfy_generate`/`loop_round`/`computer_task`…）+ 名字特征（`_write/_run/_say/_send/_publish/_delete/_save/_set/...`），纯查询后缀（`_list/_read/_search/_status/_view/...`）先兜掉。**宁可保守标多**。
  - **`subagent_run` 的 `tools` 参数**：不再硬编码那 5 个 hands —— 只能从「设置白名单」里挑（白名单外的名字直接忽略，不报错）；没传就用整份白名单。缺工具仍走原来的 `tools_missing` 容错（不判失败、记一条事件）。
  - **UI（设置页 · 工具集）**：候选来自 `/state` 的 `tools.cards`（宿主全部工具 + 中文短名 + 是否写类 + 是否已选 + 是否可用）；上方有**搜索框**（中英文都能搜：搜「画图」或 `hands` 都命中）、**已选计数**（已选 N / total，搜的时候还显示「搜到 M」）、**全选 / 清空**（搜着的时候只作用于搜出来的那些）；下面按**来源分组**（手 · 画图 · QQ 群聊 · 记忆 · 子代理 · 联网 · 语音 · 其它）紧凑网格，分组标题点击可展开/收起，默认全收起、用 `localStorage` 记住上次展开状态（搜索时自动展开匹配组）；已选高亮（accent）并**置顶**，写类带小「写」标；白名单里有但宿主当前没装的也列出来（半透明、hover 说明）；无工具/搜不到都有**空状态文案**；「只读/可写」切换后下面那句「勾的 N 个里真给模型的是 M 个」实时重算。运行卡片的「看过程」再点一次可收起并停掉轮询。
  - **中文短名从哪来**：`lib/tool-labels.mjs` 的 `TOOL_LABELS` 内置表（hands 5 个 + 常见内置/自带插件工具，约 150 个）→ 宿主工具的 `description` 里抽一句中文（`shortLabelFromDescription`，取第一句、≤24 字、带「…」截断）→ 都没有就**只显示英文名**（不编）。页面本身不写死中文。
  - **硬上限抬高（默认值不动）**：`MAX_STEPS` 120 → **500**（设置 `maxSteps` 与单次 `max_steps` 都夹这个，默认仍 12）；`timeoutSec` 1800 → **7200** 秒（2 小时，默认仍 300）；`maxConcurrent` 5 → **12**（默认仍 2）。`maxOutputBytes`（≤200000）与 `maxRuns`（≤500）不变。三个上限都提成 `lib/config.mjs` 的具名常量（`MAX_STEPS` / `MAX_TIMEOUT_SEC` / `MAX_CONCURRENT`），`normalizeConfig` 与 `validateConfigInput` 共用同一份，不再散魔法数字；页面 `max` 与提示文案、`subagent_run` 的 `max_steps` 说明跟着改。
  - **续跑链归并（页面展示层，不动数据）**：`resume` 每次新建一条 run、只在新条上记 `resume: 旧 id`，以前一条对话显示成一串卡片。现在页面上沿 `resume` 指针归成一串（新增 `lib/resume-chain.mjs` 纯函数 `groupRunsByResume`），**一串只画一张卡**（用最新那条的模型/状态/耗时/摘要），带「共 N 次」徽标；点「历次 N 次」可展开历次（各自 id/状态/时间/最新），点旧 run 能看它的过程。缺父当根、孤儿独立一串、成环不死循环、独立 run 照常各一张；过滤按链里最新一条的状态。
  - **卡片「续跑」接到这一串最新那条**（`resumeTargetOfChain`）：最新那条在跑/排队 → 给「停止」不给续跑；最新那条不可续（没 .messages.json）但更早的能续 → 按钮禁用并说明，避免误点到老 run。
  - **新建 / 续跑两个明确入口**：主按钮改成「＋ 创建新的子代理」（永远全新上下文，先把之前的续跑选择清掉并提示「已切回全新上下文」）；点卡片「续跑」后出现独立的续跑条 + 单独按钮「继续这一串（接着 <短 id>）」，点它才续跑。新建必须写任务，续跑可空。
  - **小交互**：点「续跑」会自动清空输入框里上次剩的字（取消续跑或切回新建会把这串字还原，不丢）；「清空已完成」或删掉正在看的那条时，卡片过程框与表单过程区一并清掉（`clearProc()`）。
  - 自测 `test/selftest.mjs` 共 **124 项通过**（涵盖旧配置三种形态 / 任意工具 / 写法过滤+上限 / 只读过滤 / `tools` 参数白名单 / 中文短名与抽句 / 分组 / 工具目录卡片 / 页面搜索与可折叠分组 / state 接口带 tools / 新上限边界 / 版本号）。
- **0.1.36**：版本号正式升到 0.1.36（0.1.35 曾同名重打、附件内容变过，从这一版起版本号与包一一对应）；本版内容与重打版 0.1.35 相同（缺 hands 不判失败 + resume 保留最终回答等）。配套父插件 WorkBuddy 也一起升到 0.1.36。
- **0.1.35（重打）**：这两个 0.1.35 的后续修复也在这个包里（同一个版本号重打）：
  - **没装「手（hands）」不会再判失败**：`subagent_run` 里 `toolsForMode` 出来的清单会先按宿主**真的装了什么**过滤一遍——缺的丢掉，清单空着也照样把活交给模型（模型没有工具可调 → 纯问答能跑）；事件轨迹记一条 `tools_missing`（缺哪些、还剩哪些）。要读写文件/跑命令仍得装 hands。
  - **续跑（resume）保留上一轮回答**：`lib/loop.mjs` 在「无工具直接答复」分支以前只落 `user`、不落 `assistant`，续跑时上一轮的最终回答就丢了、模型看到前后两条 user 挨在一起。现在答复也会 `messages.push({ role: "assistant", ... })` 再落盘。
- **0.1.35**：续跑（`resume`）+ 步数上限放到 120 + 一轮边界与清理的修补：
  - **`subagent_run` 加 `resume`**：填一条已结束运行的 id，把那次留下的对话历史（`data/runs/<id>.messages.json`）接回来接着干，同一个上下文、不是新开。`task` 可以不写或只写这次新加的话。指到不存在 / 还在跑 / 排队中 / 豆包后端 / 没留下历史的老运行，一律如实报错（不偷偷新开）。
  - **步数上限 50 → 120**：`lib/config.mjs` 的 `MAX_STEPS`（归一化与校验）、`index.ts` 的 `Math.min`、页面 `max="120"` 三处统一引用同一个常量；页面提示「1–120」。
  - **补的边界**：`resume` 校验抽成一份共用（工具入口 + 页面 `/run` 都走它，页面此前不能续跑）；`subagent_status` 单条带 `resumable` 与 `resumeHint`，列表里 `resumable` 真正去查 `.messages.json`（此前只看状态，会骗人）；`maxRuns` 此前**根本没人调 `prune`**（磁盘只涨不降）——现在每跑完一条清一次；启动时清掉没有 `.json` 记录的孤儿 `.messages.json` / `.events.jsonl`；对话历史超过 1 MiB 按「保 system + 最近若干条」裁剪再落盘（不剪会一条 120 步的运行写到十几 MB，每步整份重写）；续跑时 system 提示按**本次**的 mode/roots 重新生成（原来沿用旧的，把只读改成可写它还当自己只读）。
  - **页面**：卡片加「续跑」按钮（只对能续的显示）与「续 → 旧 id」标记；运行表单加续跑提示条（可取消）；接入说明补 resume 用法与限制、步数 1–120、群聊长活提示。
  - **README**：新增「续跑（resume）」一节；hands 说明改为「管理员/作者的社区插件、我们实测 0.2.12、要用自己装、不在本包内」；已知限制补 resume 边界与群聊卡死教训（群聊只聊天，长活挪私聊/开子代理）。
- **0.1.34**：把豆包画图怎么调写进 `subagent_run` 的工具说明和 README——让豆包画图用 `subagent_run(model="doubao")`，不是 `draw(backend="doubao")`（draw 没有豆包后端）。
- **0.1.33**：豆包出的图 **自动进 WL 图库**，QQ（私聊/群聊）就能发了。走的是对方插件**公开**的服务，不改宿主、不改 qq/gallery 源码：
  - 子插件 manifest 加 `optionalDepends: [gallery, qq]`，用 `ctx.optional('gallery')` / `ctx.optional('qq')` 接。**没装图库或 QQ 时照常跑**，只是没有这个能力；`/state` 的 `imageOut.gallery` / `imageOut.qq` / `imageOut.groupTool` 能看到当前有没有接上。
  - **入库对谁都做**（网页 / QQ 私聊 / QQ 群聊）：图下载到 `data/images/` 后调 `gallery.ingest({base64,name,description,tags:['子代理','豆包'],purposes:['image'],source:'subagent'})` 拿图库 id（= 图片字节 sha256）。`subagent_run` / `subagent_status` 的结果多了 `galleryIds`。**网页端照旧显示图**（`[[img:本地路径]]` 没动）。
  - **QQ 私聊直接发**：再接 `qq.sendMedia({sessionId,userId,actionId,parts})`（uid 从工具会话 `peer=direct:<QQ号>` 取，`actionId = subagent:<runId>:<i>` 稳定防重）。**只有回执 `status=sent && confirmed` 才算发出**，这时才把文本里的 `[[img:本地路径]]` 去掉（免得主对话再把标记当文字贴一遍）；没发成功会写清原因并保留本地图标记。
  - **QQ 群聊不擅自发**（群内发图是公开动作，群聊插件的约定是图片必须显式调工具）：群聊里豆包图**只入库**，结果里给 `sendHint`：群号 + 图库 id + 该调 `group_chat_image`（群聊管家）/ `qq_group_image`（QQ 群聊）怎么写；用户明确要发时主模型再调工具。
  - **网页 / 私聊入图库后也给一句 `sendHint`**，教主模型用 `qq_send_gallery`（先 `qq_list_recipients` 确认收件人、`parts` 里放 `{"type":"image","id":"<图库 id>"}`，可配一条文字）。
  - 失败一律**不连带**子代理运行：图库没装 / 入库抛错 / QQ 没开放接口 / 发送被拒，都只在结果和 `qqImage` 里写明原因；QQ 调用抛异常按「结果不确定」处理（提示先用 `qq_gallery_delivery` 查回执、禁止换 actionId 重发）。新增 `lib/qqimage.mjs`（纯函数、可注入、可离线测）+ `selftest.mjs` 加 23 项（共 **58 项通过**）。
- 豆包签到走页面同源接口：`POST /alice/ug/campaign/landing/checkin`（scene=default），返回 `checked_in / continuous_days / reward_amount`；额度记录读 `/alice/ug/campaign/quotas/records/`。都在页面里 fetch（cookie 由豆包自己带，不外传）。面板有豆包卡片：状态、启动、一键签到、自动签到（可选）。

## 运行记录与过程轨迹

- `data/runs/<id>.json`：一次运行（状态、模型、步数、耗时、token、任务摘要、最终文本/错误；续跑过的带 `resume`）。
- `data/runs/<id>.events.jsonl`：过程轨迹（每步模型文字摘要、工具名、参数摘要、结果摘要、耗时、token）。
- `data/runs/<id>.messages.json`：这次跑下来的对话历史（resume 续跑要用；**含工具结果正文的截断版**，所以注意别把它当公开文件分享）。1 MiB 上限，超了按「保 system + 最近若干条」裁剪。
- 保留 `maxRuns` 条（默认 50），**每次跑完自动清**一次：超了删最旧的**已结束**记录（含它的 `.events.jsonl` 和 `.messages.json`），运行中/排队中不动。删除只动 `data/runs` 下这三个文件。
- 插件启动时顺手清「只有 `.messages.json` / `.events.jsonl`、没有 `.json` 记录」的孤儿文件（上次写盘半路挂掉留下的，列表里看不见也删不掉）。
- 过程里可能含敏感内容：只存**摘要**（模型文字 240 字、参数 200 字、结果 400 字、单步输出按 `maxOutputBytes` 截断），不写完整正文。
- 页面「子代理」卡片区：每个运行一张卡，显示 label/任务摘要、状态徽章、模型、步数进度、耗时、token；展开看过程轨迹（1.4 秒轮询增量拉取，运行中自动刷新，结束停）。
- **从对话里点进来（像 DSH 那样）**：`subagent_run` / `subagent_status` 的返回值里带 `link` 和 `hint`（一行 Markdown 链接）。主对话把它贴进回答后，WL 的聊天气泡会把它渲染成可点链接（`rich.js` 支持 Markdown 链接）；点开就是这项运行的过程页（`?run=<id>` 自动展开那一条并滚过去），页面右上角有「← 回到对话」回到 WL 的「对话」页。
- WL 侧栏也有「子代理」固定入口（`navigation: true`），随时可进。
- **没有用 SSE**：WL 的 `ctx.web.page` 能处理流式响应，但插件 HTTP 桥会等处理器返回（`plugin-http-bridge` 不把 SSE 增量转出去），所以用轮询（1.4 秒），且不密集。
- **0.1.24**：子代理页支持 `?run=<id>` 深链（自动展开那次运行的过程，顶部有提示条）；`subagent_run` / `subagent_status` 的返回值带 `link` 与 `hint`（一行 Markdown 链接），主对话贴进回答后 WL 聊天气泡会渲染成可点链接，点开即看过程；页面右上角有「← 回到对话」。

## 已知限制

- 独立上下文：不带人格、不带记忆；每步都会把任务与工具结果发给所选模型。
- 到步数上限（默认 12，可设到 500）/ 总超时（默认 300 秒，可设到 7200 秒）/ 连续 3 次完全相同的工具调用（判定没进展）会中止并说明。**放开步数只是别让它走到一半被喊停；它自己不肯收口照样慢**——派活尽量让它一次看完就收，别反复摸同一个文件。
- 豆包后端是一问一答，不带工具；豆包的窗口后台/最小化能跑。
- 重载插件或重启宿主时，上次没跑完的 `running` / `queued` 会被标成 `interrupted`（不会自动续跑；但**只要它当时落过对话历史，重启后可以用 `resume` 接着干**）。
- 豆包桌面端没开或没带调试端口时，豆包相关功能会给出明确错误提示。
- **续跑（resume）的限制**：只能接已结束的运行；**0.1.35 之前跑的老运行没有 `.messages.json`，续不了**（只能新开）；豆包后端续不了；删掉运行记录后就再也续不了。
- **群聊里别派长活**：群聊会话的上下文会越堆越大（实测有堆到 32 万多 token、模型吐不出来，还反复调工具不退出的卡死），而且子代理跑完不会自动回群。**群聊只用来聊天；长活挪私聊，或主会话开（异步）子代理，跑完再回群说一句。**

## 离线自测

```text
node sub/subagent/test/selftest.mjs
```

不联网、不碰宿主、不调真实模型；覆盖配置归一化与校验、模型循环（成功/步数上限/未知工具/重复调用中止/取消/超时/截断）、运行记录落盘与清理与中断标记，以及 0.1.37 的工具白名单、中文短名、分组与页面交互静态回归。当前 **98 项通过，0 项失败**。

## 隐私

只把任务内容发给所选的模型（WL 模型服务里的反代模型，或本机豆包桌面端）。不写密钥到代码或日志；豆包走本机 CDP，cookie 不经过插件进程。插件不联网拉额外东西。

## 免责声明

本插件通过本地反代和第三方平台（豆包桌面端、MiniMax、千问办公等）的登录态工作，用的不是各家的官方公开 API，随时可能因为上游改接口或风控而失效。它仅供个人学习、自用和体验，请遵守各平台的用户条款，由此产生的账号限流、封禁或数据变化，作者不承担责任。插件按原样提供，不保证任何功能的可用性和持续性；使用前请自行评估风险。

## 许可见

AGPL-3.0-only，与 WhaleLife 主干一致。见 [LICENSE](LICENSE) 与 [LICENSE-ADDITIONAL](LICENSE-ADDITIONAL)。