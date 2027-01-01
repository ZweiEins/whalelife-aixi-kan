# WorkBuddy · WhaleLife 插件

在 WhaleLife 里查看 WorkBuddy 账号的积分余额、积分包到期时间、消耗走势和每日签到。

作者：艾汐　协助者：勘

## 它做什么

- 自动发现本机 `~/.waygate/wb/credential.json` 和 `~/.waygate<数字>/wb/credential.json`（每个目录一个账号；`.waygate.bak` 这种备份目录不算，编号按目录里的数字，`.waygate2` 就是「号 2」）。也可以自己在 `data/config.json` 里写 `accounts` 列表：
  ```json
  {
    "accounts": [
      { "id": "wb1", "label": "号 1", "credentialPath": "C:\\Users\\你的用户名\\.waygate\\wb\\credential.json" },
      { "id": "wb2", "label": "号 2", "credentialPath": "C:\\Users\\你的用户名\\.waygate2\\wb\\credential.json" }
    ]
  }
  ```
- 打开页面 `http://127.0.0.1:9270/plugins/buddy-credits/`（或 WL 左侧导航的「WorkBuddy」）就能看到：
  - 顶部一条汇总：合计积分、几个号、几个包、今日消耗、近 7 天消耗、7 天内到期多少分
  - 每个账号一张卡片：昵称、可用积分、反代端口在不在线、登录态到期、近 24 小时走势
  - 积分包排成网格，每个包带占比条和「剩 N 天」，7 天内到期的描黄边
- 右上角刷新按钮；60 秒内用缓存。
- 顶部「签到」按钮跑 `wb checkin`（签到领积分 + 跑成长任务），旁边显示今日是否已签、连续天数。
- 顶部「启动反代 / 停止反代」和卡片右上角的「反代 8786 在线」按钮能直接起停本机 wb（`wb --port N`）。停之前先查端口是谁在听，只有命令行里带 `waygate` 的进程才会被结束；端口被别的程序占着就报错、不动它。反代不在跑时顶部会红条提示「WL 调模型会失败」。
- 「提醒线」输入框存进 `data/config.json` 的 `lowThreshold`（默认 300）：任一账号总分低于它，页面顶部冒红条，卡片上也标红。
- 每次查询往 `data/history.json` 记一条采样，页面画余额折线；同一分钟内只留最后一条，保留 7 天。
- 反代在线状态按「号 1 = 8786、号 2 = 8787…」探端口（只连一下，不读 key），跟 `反代开关.ps1` 的顺排一致；离线时卡片右上角标红，那通常意味着 WL 调模型会失败。
- 今日 / 近 7 天消耗由 `data/history.json` 的采样算出（正数是掉的分，负数是签到领回来的）。
- **定时签到**：积分页顶栏下面一行，勾上「自动签到」、填个时间（默认 08:00），插件每分钟看一眼，到点且今天还没签过就把所有带凭证的号各签一遍。今天已经签过的号不重复敲上游（缓存里今天都显示已签就直接记「跳过」）；失败了隔 30 分钟再试一次，不会每分钟重试。上次自动签到的日期、时间、每个号的结果都记在 `data/checkin.json` 的 `auto` 里，页面上直接看得到。
- **「消耗」页签**：按天、按模型看积分花在哪儿。数据来自上游 `/billing/meter/get-user-request-usage`（国内版、国际版同一条路径，不带 `/v2`），翻最近 7 天、每页 500 条，按号汇总成「今日 N 分 / M 次」「近 7 天 N 分 / M 次」、7 天柱状图和每个模型的分数与次数。结果缓存在 `data/usage.json`，2 分钟内不重查；点「刷新」才会真去上游翻一遍。
- 注册了一个只读工具 `workbuddy_credits`，在 WL 对话里可以直接问「我还剩多少分」。

## 前置条件

- WhaleLife（0.1.30 实测通过），插件放在 `D:\WhaleLife\whalelife\plugins\buddy-credits\`。
- 凭证来自 [waygate-workbuddy](https://github.com/zhanghaojie513/waygate-workbuddy)（MIT）：先在整机上 `npm i -g waygate-workbuddy`，再 `wb login` 登录 WorkBuddy 账号。默认凭证在 `~/.waygate/wb/credential.json`；要挂第二个号时用 `WAYGATE_HOME` 换目录再登录一次即可：
  ```bat
  set WAYGATE_HOME=%USERPROFILE%\.waygate2
  wb login
  set WAYGATE_HOME=%USERPROFILE%\.waygate3
  wb login
  ```
  装了反代之后在 WL 里加一个 `openai-compatible` provider 指向它的 `http://127.0.0.1:8786/v1` 就能当模型用。插件只读这些凭证，不修改它们；凭证续期由 waygate-workbuddy 自己负责，所以请让 `wb` 保持运行。

## 其他平台（千问办公 / Qoder / MiniMax）

积分页除了 WorkBuddy 的号卡，还会有千问办公、Qoder、MiniMax 三张平台卡；账号、模型、消耗三个页签也各带它们一块。这块的数据都来自本机已有的登录态，**插件自己不负责登录、也不起反代**，凭证过期了要去对应的工具里重新登录。

- **千问办公（QwenWork）**：**必须借助别人的插件和网关才能用**，本插件只读它的登录态和额度，不自己接千问。
  - 网关本体是 [magpie](https://github.com/yetone/magpie)（配置在 `~/.config/magpie/`）。
  - 千问这一路靠社区插件 [magpie-plugin-qwenwork](https://github.com/harwinvoid/magpie-plugin-qwenwork)。装插件：`magpie plugin add harwinvoid/magpie-plugin-qwenwork`（或直接填仓库地址），再 `magpie plugin login qwenwork` 走设备码授权；登录态写在 `~/.config/magpie/plugin-auth.json` 的 `qwenwork` 里。**本插件不导入千问账号密码，也没有密码登录入口**，只能先装好上面两样、在 magpie 里授权登录，面板才读得到。
  - 使用千问模型要让 **magpie 和 qwenwork 插件都开着**（网关 `http://127.0.0.1:3425/v1`）；关掉后登录态没人续，面板读不到额度，模型也调不了。
  - 面板读额度走 `https://gateway.qwenwork.cn/api/v1/adapter/user/account-context`。千问的签到接口目前 404，卡上会写「签到接口未开放」，要签到请到千问客户端里手动签。
  - 千问卡上还有「做任务」按钮（走千问办公的任务中心）：按当前登录态读今日任务（上限/已做/剩余），把还能做的挑出来，**优先挑纯文字、一句话能交差的任务，要生成文件或调用工具的排后面**；模型优先用网关里标了免费的，没有免费的就挑倍率最便宜的，读不到清单就退回 `flash`。每个任务建一个千问会话、跑完删掉不累计；中途失败会把那个任务记下来跳过，继续下一个。运行中会显示当前在做哪个任务、用的什么模型。
- **Qoder（Qoder CN）**：靠 [waygate-qoder](https://github.com/zhanghaojie513/waygate-qoder)（`npm i -g waygate-qoder`，命令 `qoc`）。`qoc login` 浏览器设备授权登录，凭证在 `~/.waygate/qoc/credential.json`；面板读 `openapi.qoder.com.cn` 的 `/sash/api/v2/me/usage` 和活动接口，模型清单优先用 `qoc models`（免费档目前解析出 0 个，面板会如实写出来）。签到活动现在免费账号领不到，会显示「当前没有可领取的活动」，需要 Pro 试用或付费订阅。
- **MiniMax（MiniMax Code）**：靠 [waygate-mmcode](https://github.com/zhanghaojie513/waygate-mmcode)（`npm i -g waygate-mmcode`，命令 `mmcode`）。`mmcode login` 浏览器设备授权登录，凭证在 `~/.waygate/mmcode/credential.json`；面板读 `agent.minimax.cn` 的 `get_membership_info` 和 `credit/details`，模型清单来自 `mmcode models` + `model_display` 的可用状态。每日签到领积分（400，连签第 4、7 天各 1000），积分 30 天有效，只限 MiniMax Code 里用；免费积分目前能选 `MiniMax-M3`、`MiniMax-M3.1-Flash`，另外两个要订阅或买积分。**注意同一账号同时只有一个有效会话**：给 mmcode 用专用账号，别再用它登官方客户端，不然会被踢下线。

> 这三家和 WorkBuddy 不一样：面板上的「令牌到期」是 access token 的到期时间，带刷新令牌的会自动续期，不用每天重登；只有显示「没有刷新令牌」或者持续报登录态过期，才需要回去重跑一次登录命令。

## 安装

### 一键脚本（包里自带）

```bat
安装.bat
```

它会：没装 waygate-workbuddy 就先 `npm i -g` → 没登录态就 `wb login` → 跑 `setup.mjs` 把插件装进 WL 插件目录、写账号表、把每个号接成 WL 的模型 provider。

单独跑 `setup.mjs` 也行，参数：`--wl-dir <WL 根目录>`、`--no-provider`（只装面板）、`--qwen`（额外加 qwen4-max）、`--bind`（把 WL 对话绑到第一个号，默认不改）、`--test`（存完跑模型测试）。详细见 [INSTALL.md](INSTALL.md)。

起停反代用 `反代开关.bat`（已在跑就停，`-Stop` 强制停，`-NoCheckin` 跳过签到），只签到用 `checkin.bat`。想全程无黑窗就用 `反代开关.vbs` 双击：它管国内号的起停和签到，登录过国际版的话也会一起管 8377 的起停和签到。端口从 8786 顺排，被别的程序占着的端口会跳过并报出 PID，不会误杀。

### 手动装

1. 先跑 `node setup.mjs --wl-dir <你的 WL 目录>`（或双击 `安装.bat`），它会把这整个目录装到 `<WL>\plugins\buddy-credits\`；也可以手动把本目录里的文件放进 `<WL>\plugins\buddy-credits\`。
2. 重启 WhaleLife（新顶层插件只有重启才会被扫到）。
3. 刷新 WL 控制台，左侧导航出现「WorkBuddy」，点开即可。

## 积分口径

- 可用积分：每个积分包取 `CycleCapacityRemainPrecise` 求和（官方客户端「可用积分」的口径）。
- 到期时间：`CapacityType === 4`（按月发的体验版）取 `CycleEndTime`；其余一次性积分包取 `DeductionEndTime`。
- 剩余为 0 的积分包不显示。
- 页面上的「登录态到期」来自凭证里的 `expiresAt`，和积分包到期无关。

## 接口

- `POST /plugins/buddy-credits/state`：返回 `{ at, lowThreshold, usage: { today, week, hasToday, hasWeek }, summary: { accounts, loggedIn, total, pkgCount, lowCount, expireSoonPoints, expireSoonCount }, checkin: { ok, todayCheckedIn, streak, todayCredit, totalCredits, activityName, error }, accounts: [{ id, label, nickname, loggedIn, total, port, relayOnline, packages: [{ name, remain, expireAt, expireMs, daysLeft, share, type }], samples: [{ t, total }], tokenExpiresAt, tokenExpiresInHours, error }] }`。
- POST body `{"force": true}`：忽略缓存立即查（页面那个「刷新」走这条）。
- `POST /plugins/buddy-credits/settings`，body `{"lowThreshold": 300}`：存提醒线，返回新的 state。
- `POST /plugins/buddy-credits/checkin`：跑一次 `wb checkin`，返回 `{ ok, code, output, error, status }`。
- `POST /plugins/buddy-credits/relay`，body `{"id": "wb1", "action": "start"}`（或 `"stop"`）：起停这个号的反代，返回 `{ ok, port, online, already?, pid?, error? }`。同一次只能有一个起停进行中（并发返回 429）。
- `POST /plugins/buddy-credits/account-add`，body `{"name": "3"}`（也收 `waygate3`、`.waygate3`）：建 `~/.waygate3/wb` 目录，返回新的账号列表。
- `POST /plugins/buddy-credits/account-remove`，body `{"id": "wb3", "confirm": true}`：停掉该号反代 → 删 `~/.waygateN` 整个目录 → 清 config/history/checkin/relay/login 里的记录。**不带 confirm 一律不删**；号 1、主目录外的路径、目录名不合 `.waygate2–9` 的都拒绝。
- `POST /plugins/buddy-credits/auto-checkin`，body `{"enabled": true, "time": "08:00"}`：存定时签到的开关与时间（时间格式不对回 400），返回 `{ ok, autoCheckin: { enabled, time, last } }`。
- `POST /plugins/buddy-credits/usage`：返回 `{ at, ttlMs, accounts: [{ id, label, kind, ok, error, nickname, uid, today: { credit, requests }, week: { credit, requests }, days: [{ date, credit, requests }], byModel: [{ model, credit, requests }], at }] }`（days 是最近 7 天，从今天往前排）。body `{"force": true}` 忽略缓存。失败的单号 `ok: false` 并带 `error`，不影响其他号。
- `state` 里多了 `autoCheckin: { enabled, time, last: { day, at, ok, text } }`（0.1.18 起不再有 `wlFix`，插件也不自动改写宿主文件）。
- 页面：`/plugins/buddy-credits/`（导航名 WorkBuddy）。
- 工具：`workbuddy_credits`（参数 `force: boolean`，只读）。

## 开发工具

```
node tools/ui-shot.mjs out.png [--path=/plugins/buddy-credits/] [--wait=2500] [--width=1280] [--eval="<js>"]
node tools/reload.mjs          # 拿本机控制台 cookie 重载插件，然后核对页面/state/accounts
node tools/acc-test.mjs        # 假 ctx 跑一遍所有路由，看注册与页面字节
node tools/remove-test.mjs     # 建假 .waygate4，验移除账号的 11 项（含拒绝路径）
node tools/ui-pill-test.mjs    # 无头 Chrome 点账号页 pill：确认态 / 4 秒退回 / 可选真停一次
node tools/new-features-test.mjs   # 定时签到配置 + 消耗明细 + 补丁状态，17 项（会真打网络）
node tools/ui-failure-test.mjs     # 失败路径审查：无头 Chrome 全新配置目录，把每个接口打成 500 / 断网 / 垃圾 JSON
node tools/pack.mjs                # 打 release 包 + 对比作者 0.3.0 的 PR 补丁包，放到桌面
```

无头 Chrome 截插件页：先 `POST /api/login {}` 拿本机控制台的 `whale` cookie，塞进无头 Chrome，再整页截图（可截到视口以下）。用来改完页面自己核对渲染。只读，不点按钮、不改配置，截完就把 Chrome 收掉。

## 思考等级

每个反代模型在 WL 控制台 → 模型配置里都有一个「思考等级」下拉（跟随服务默认、极低、低、中、高、更高、最高），改完保存就生效，不用动源码包。各模型实测的默认行为：

- 国内反代 `deepseek-v4.1-flash`：默认不思考，选一个等级（传 `reasoning_effort`）才会出 reasoning。
- 国内 `qwen4-max`、`hy4flash-free`、`hy4std`：默认就思考。
- 国际版 `hy4.1-flash`、`kimi-k3.2-flash`、`hy4-flash`：默认就思考；带 `reasoning_effort` 也能传进去，只是思考量差别不大。

想要哪个模型开思考，就在 WL 里给它选个等级即可。

## 注意

- 它调用的是 WorkBuddy 的网页登录态接口 `https://copilot.tencent.com/v2/billing/meter/get-user-resource`，不是官方公开 API，可能随官方升级而失效；失效时页面会显示具体错误。
- 凭证文件只在本机被读取，插件不会把凭证或积分数据发到别的地方（除了这个官方接口本身）。
- 查询的是你自己的登录态，请只在自己的机器上部署。

## 免责声明

本插件通过本地反代和第三方平台（WorkBuddy、千问办公、Qoder、MiniMax 等）的登录态工作，用的不是各家的官方公开 API，随时可能因为上游改接口或风控而失效。它仅供个人学习、自用和体验，请遵守各平台的用户条款，由此产生的账号限流、封禁或数据变化，作者不承担责任。插件按原样提供，不保证任何功能的可用性和持续性；使用前请自行评估风险。

## 本机 WL 侧补丁（可选，手动）

`apply-wl-fixes.mjs` 是**手动**工具，插件启用和运行时不会自动调用它，也不会改写 WhaleLife 的宿主或任何其他插件的文件。需要的人自己跑（幂等、先备份、`--dry-run` 只看不改、`--only core|pond` 只打一处）：

- `core/model-response-error.ts`：反代流式返回的空串 `finish_reason` 也按 `missing` 处理，否则带工具的请求会整批被拒（日志「工具调用不完整或结束状态异常」）。
- `plugins/pond-letter/main.js`：鱼塘唤醒失败从固定 1 秒重试改成指数退避（1s 起翻倍，上限 30 分钟），成功一次清零。`main.js` 是构建产物，插件更新会覆盖这两行，到时重跑脚本。

定位顺序是 `<WL>/core` → 更新器里 `active` 的版本 → 最新发布目录，先认正在跑的工作区；作者原版在本机 `state.json` 的 `active` 为 `null` 时会去改没在用的 `releases/0.1.6`。

## 更新

### 0.1.42

- **随包子代理升到 0.1.38**（页面交互修补；父插件自身行为与 0.1.40 / 0.1.41 一致）：
  - **续跑链归并成一张卡**：`resume` 每次新建 run、只在新的那条上记 `resume: 旧 id`，页面上沿 `resume` 归成一串（`lib/resume-chain.mjs` 的 `groupRunsByResume`）——一串只画一张卡（显示最新那条的模型/状态/耗时/摘要），带「共 N 次」徽标，可展开看历次（点旧 run 能看它的过程）。缺父当根、孤儿独立一串、成环不死循环、独立 run 不丢；过滤按链里最新一条的状态。
  - **卡片「续跑」只接这一串最新那条**（`resumeTargetOfChain`）：最新那条还在跑/排队 → 给「停止」不给续跑；最新那条不可续但更早的能续 → 按钮禁用并说明，免得误点到最老的丢中间轮次。
  - **新建 / 续跑两个明确入口**：主按钮改成「＋ 创建新的子代理」（永远全新上下文，先清掉之前点过的续跑选择并提示「已切回全新上下文」）；点卡片「续跑」后出现独立续跑条 + 单独按钮「继续这一串（接着 <短 id>）」，点它才续跑。
  - **小交互**：点「续跑」会自动清空输入框里上次剩的字（取消或切回新建会还原，不丢字）；「清空已完成」或删掉正在看的那条时，卡片过程框与表单过程区一并清掉（`clearProc()`），不再留着过期的事件。
  - 子代理自测 `test/selftest.mjs` 共 **124 项通过**。
  - 独立子代理仓库 tag **v0.1.38**。

### 0.1.40

- **随包子代理升到 0.1.37**（独立仓库 `whalelife-plugin-subagent` tag **v0.1.37**；附件 `buddy-credits-subagent-0.1.37.wlpkg.gz`，228129 字节，sha256 `0a942bca472ee6f0f97c7cee39fc7b7dcd9067754d8757a8ee3f9302dab25426`）。父插件本身的行为不变，只把 0.1.36 的子代理换成 0.1.37。
  - **工具集可自由勾选宿主全部工具**：`allowedTools` 不再被砍成「手」那 5 个 hands——现在可以挂 WL 当前装了的**任何工具**（画图、QQ、铭文、搜索…）；`validateConfigInput` 只校验写法、去重、上限 200，不再报「未知工具」。**默认值仍是那 5 个 hands**（老用户不裸奔），显式给 `[]` 仍表示一个都不给。
  - **中文短名 + 分组 + 搜索 + 可折叠分组**：设置页「工具集」改成搜索框（中英文都能搜，搜「画图」或 `hands` 都命中）+ 已选计数 + 全选/清空 + 按来源分组的紧凑网格（手 / 画图 / QQ 群聊 / 记忆 / 子代理 / 联网 / 语音 / 其它），已选高亮并置顶；分组标题可点击展开/收起，**默认收起并用 `localStorage` 记住上次展开状态**（搜索时自动展开匹配组）。每项显示 `英文名 + 灰字中文短名`（中文来自内置表 `lib/tool-labels.mjs`，其次宿主工具描述里抽一句中文，都没有就只显示英文名、不编造）。
  - **只读过滤写类工具**：只读模式下除原来那三条 `hands_write / hands_run / hands_node`，新增 `isWriteToolName()` 判断——画图（`draw*`/`selfie`/`self_portrait`/`image_text`…）、发消息（`qq_send_*` / `group_chat_*`…）、`loop_round`、`computer_task` 等一律不给模型；`subagent_run` 的 `tools` 参数也只能从设置白名单里挑。
  - **运行上限抬高（默认值不动）**：`MAX_STEPS` 120 → **500**、`timeoutSec` 1800 → **7200 秒（2 小时）**、`maxConcurrent` 5 → **12**；默认值仍 12 步 / 300 秒 / 2 并发。`maxOutputBytes`（≤200000）与 `maxRuns`（≤500）不变。
  - **其余 WorkBuddy 功能不变**：积分、消耗、模型、反代、签到（含 0.1.39 的基线校验与到账同刷）全部保持 0.1.39 的行为。

### 0.1.39

- **删掉 0.1.38 里留下的「只能去官网签」的误导文案**（0.1.38 补 UA 后插件已能自己签到）。0.1.38 补上 Chrome User-Agent 之后，插件自己就能走网页同款请求签到入账；但当时卡片上还留着 UA 修好之前写的「积分只在官网网页登录态下才入账，插件只能跟着复核」，还挂了一个「去官网签到 ↗」按钮——现在都能自己签了，这些就过时了。
  - **去掉**：「去官网签到 ↗」链接按钮（连同它的 title、以及只为它加的 `a.pill.link` 样式）；卡片说明里的「积分只在官网网页登录态下才入账，插件只能跟着复核」改成准确说法 —— **「按网页同款请求（网关参数+签名+Chrome UA）代签，以账本新发放笔核对到账」**。
  - **待复核文案改中性**：原来满屏「请到官网签到」「上游只在网页登录时入账」；现在统一改成「回执成功，积分还在核对（稍后自动复查）」「签到状态显示已签，但积分还没在账本里见到，稍后会自动复查」。自动签到记录同理（「回执成功、积分还在核对（稍后自动复查）」）。
  - 卡片状态标签从「已签·积分未到账」改成更中性的「**已签·积分待复核**」，也不再引导用户去网页。
- **修「缺基线时把旧发放当成今天新增」（社区管理员离线模拟抓到的漏子）**：上一版 `minimaxAmountConfirmed` 把 `before.latestAt || 0` 当分界——待确认记录里 `baseline` 为 `null`（建记录时账本读失败）时就变成「所有发放都晚于 0」，昨天的旧发放 600 也会被算成今天这 400，于是自动签到记成「MiniMax 今天已签过（已核对 +400）」并把待确认记录清掉。现在加 `minimaxBaselineValid()`：**`latestAt` 必须是个真实时间戳（>0）**，没有有效基线一律返回未确认（理由「缺少基线，无法确认是否本次新增」）；复查时遇到无基线的旧记录，只把**当前**账本补记为基线，继续留在待确认，等之后真出现新发放笔才认。
- **修「延迟到账要刷两次才恢复」**：`minimaxRecheckPending` 确认到账、清掉待确认记录后，原来仍然把那条 pending 对象返回给本次 `/state`，卡片这一拍还挂着「已签·积分待复核」，得再刷一次才变「今日已签」。现在确认后返回 `null`，同一次刷新里余额、状态、徽标就一起更新。
- **其余行为保持不变**：Chrome UA + 网页 17 参数 + `x-timestamp` / `x-signature` / `yy` 签名、裸 OAuth 兜底、`claim_result` 1=Claimed / 2=AlreadyClaimed、签到状态与到账金额分离、只认新发放笔（`granted_at_ms > 基线 latestAt` 且 `granted_amount` 合计 ≥ 本次 points）、待确认记录 + 每次刷新复查、autoStamp 保存提示，全部保持 0.1.38 的行为。

### 0.1.38

- **找到并修好 MiniMax 签到到不了账的根因：上游要浏览器 User-Agent + 网页网关参数**。实测：只带 `Bearer` 和 `timezone_id`（或只带 17 个网页参数）时，`POST /minimax-cloud/api/v1/signin/claim` 会回一个**假回执** —— `claim_result:1`、`claim_id` 都有、`panel` 里今天也写「已签」，但紧接着 `signin/status` 还是 `status:2`（可领）、`credit/details` 也没有新发放、余额不动。**缺的是 `User-Agent`**：Node 自带的 `fetch` 默认 UA 被上游当非浏览器，给的是模板回执；换成 Chrome UA 就真入账了。
  - 现在两处都加上了同款 Chrome UA（`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36`）：网页网关请求 `minimaxGatewayFetch`（17 个网关参数 + `x-timestamp` / `x-signature` / `yy` 签名）以及裸 OAuth 兜底 `mmcodeUpstream`。
  - **到账按账本核对**：claim 之后查 `credit/details`，只认**新出现的发放笔**（`granted_at_ms > 基线 latestAt`），其 `granted_amount` 合计 ≥ 本次 `points` 才算到账；对不上就不写 +分。
  - 实测（2027-01-01）：`credits/details` 从 6 笔变 7 笔，最新一笔 `2027/1/1 01:17:41 +1000`，`signin/status` 今日从 2 变 3。
- **按社区评审意见：签到状态与实际到账金额分开显示**。
  - 状态已签但账本里没见到这笔发放 → 只写「已签·积分未到账 / 请到官网签到」，**不再报「签到成功 +400」**，也不写进自动签到记录（记「已签但积分未到账」）；状态与金额都确认了才写 +分。
  - **无关的小额入账不再误判**：旧逻辑只要 `latestAt/grants/remaining` 有变化就当本次到账，一笔无关的 +1 分也能让它误以为领到了 400 分；现在只认「新发放笔 ≥ 本次 points」。
  - `claim_result` 语义：**1 = Claimed（本次领到）、2 = AlreadyClaimed（今天已领过）**，回 `ALREADY_CLAIMED` 且不再报 +400；两者都不是就不算签成功。
  - 面板 `status` 已经是「已签」（当天在网页签过）时，也会去账本里核对这笔金额够不够，见不到就标「未到账」。
  - 没核实的金额会留一条待确认记录（`data/minimax-pending.json`），之后每次刷新（含 60 秒自动刷新）复查账本，真到账就自动确认掉。
- **自动签到保存提示不再被覆盖**：以前点「存」闪一下就被整页刷新的 paint() 冲掉，看着像没保存；现在固定显示「当前设置（自动签到已开/已关，每天 HH:MM）｜ 上次自动签到 …」，保存后回显「已保存 · …」。
- **更正了一条旧假记录**：`data/checkin.json` 里 2026-12-31 那条「MiniMax 已签 +400」是假回执写下的，已改成「已受理，积分待确认（原记录的 +400 未在账本里核实，已更正）」并加了说明。
- **兜底保留**：网关请求失败会自动回退裸 OAuth 老路（同样带 Chrome UA），两条路都不通才报错。

### 0.1.37

- **MiniMax 网页端改了签到接口 —— 签到改走网页同款「带签名的网关请求」**：现在网页端要求请求带上整组网关参数（`device_platform=web / biz_id=3 / app_id=3001 / version_code=22201 / unix / timezone_offset / sys_language / lang / uuid / device_id / os_name / browser_name / browser_language / browser_platform / user_id / screen_width / screen_height / client=web` + `token`）以及 `authorization: Bearer`、`x-timestamp`（秒）、`x-signature = md5(timestamp + 盐 + body)`、`yy = md5(encodeURIComponent(带 query 的完整路径) + "_" + body + md5(ms) + "ooui")` 两个签名头。**只带 `Bearer` + `timezone_id` 的裸 OAuth 调 `signin/claim` 会被上游「受理但不落账」**：回执是 `claim_result=1`、`points=400`，可紧接着 `signin/status` 里今天仍是「可领取」、`credit/details` 也没多出新发放、余额不变——界面就会「报签到成功 +400、刷新又显示今日未签」。
  - 本版新增 `minimaxGatewayFetch`（拼参数 + 算两个签名）给 `signin/status`、`signin/claim` 和 `credit/details` 用；**裸 OAuth 老路保留作兜底**（网关请求失败自动回退）。
  - `claim_result` 语义按网页端枚举处理：**1 = Claimed（本次真领到）、2 = AlreadyClaimed（今天已领过）**，所以 `2` 统一回「今天已签到」、**不再报 +400**；只有 `1` 才继续往下核对。
  - 拿到 `1` 也不再盲信：短轮询 `signin/status`（3 × 1.5 秒）看到今天变「已签」才算成功；状态没变就查 `credit/details` 有没有新增发放/剩余变多（有则算成功并标注「积分已到账、上游状态滞后」）；两样都没变 → 返回 `STALE_UPSTREAM`（`ok:false`，不报成功）。
  - 面板 `status` 已经是「已签」（当天在网页端签过）时直接回「今天已签到」，不再去 `claim`、也不再显示「今日未签」。
- **修复「自动签到」保存提示被冲掉**：以前点了「存」只闪一下「自动签到已开：每天 HH:MM」，紧接着整页刷新就把提示覆盖成「上次自动签到 2026-12-30 08:00:29：…」，看起来像没存住。现在 `autoStamp` 固定显示两段——「当前设置（自动签到已开/已关，每天 HH:MM）｜ 上次自动签到 …」——保存成功后还会回显「已保存 · …」，刷新后也不会被冲掉。

### 0.1.36

- 版本号正式升到 0.1.36（0.1.35 曾同名重打过，附件内容变过，这次起版本号与包一一对应）。
- **千问办公说明改通用**：README / INSTALL 里原来写死的本机路径 `G:\麻雀\plugins\qwenwork` 去掉，改成通用装法 `magpie plugin add harwinvoid/magpie-plugin-qwenwork`；并写明**本插件不导入千问账号密码、没有密码登录入口**，要先装 magpie 和 qwenwork 插件、在 magpie 里设备码授权登录，面板才读得到。
- 0.1.35 的全部修复都在本包里（端口避让 8788、`isWb` 不误认 waygate-mmcode、`反代开关.ps1` 同步、缺 hands 不判失败、resume 保留最终回答、三页 UI 重排）。

### 0.1.35

- **修「停反代杀错进程」**：`portOwner` 原来用 `/waygate|wb-proxy/i` 判「是不是自家反代」，而 `waygate-mmcode`（MiniMax 反代）的命令行里也带 `waygate` → 端口被它占着时会被当成号自己的 wb 反代，点「停止反代」就把 MiniMax 进程杀了。现在判定改成 `isWb = !isMm && /waygate|wb-proxy/i`，且 `isMm` 保留；拒绝文案也点明「这是 MiniMax 反代 waygate-mmcode，没动它」。
- **端口分配避让 8788**：`accountPort()` 与 `discoverAccounts()` 统一走一个实现（`p >= MMCODE_PORT ? p + 1 : p`）——号 1 = 8786、号 2 = 8787、**号 3 = 8789**（8788 是 waygate-mmcode 默认端口），国际版仍从 8377 起。配套修了 `反代开关.ps1`：`Get-PortOwner` 先排 `waygate-mmcode` 再判 wb、新增 `IsMm`，排端口循环跳过 8788。
- **UI 重排（积分 / 消耗 / 模型三页）**：三页统一到一套视觉语言（圆角 + 阴影 + 卡片分区 + `tabular-nums`），只改 CSS 与 HTML 拼接，数据逻辑/接口/排序函数没动。
  - 积分页：顶栏汇总拆成「浅底小标签 + 加粗数值」小方块；卡片加圆角阴影、头部下分隔线；平台卡 3px 左侧色条与账号卡区分。
  - 消耗页：账号卡与平台卡**分区**（账号区两列等高等宽网格、平台区单列宽版「左数值 / 右明细」）；模型行按消耗从高到低排，0 分收进 `<details>`；批次列表限高内部滚动；qwenwork 卡改「只有余额」小面板，不再用「剩余积分」大数字装消耗。
  - 模型页：有清单/可用的卡排前面、没清单和报错沉底（同档保序）；长报错（命令行原文）折叠进 `<details>` 只留一句人话；模型行状态合一个彩色 pill、倍率单独小灰字；「可选 N 个」进头部。
- **子代理**：缺「手（hands）」插件时不再把运行判失败（按真的装了的工具过滤清单，纯问答照常跑，事件里记 `tools_missing`）；续跑时无工具答复也会把最终回答写进 `.messages.json`，`resume` 后模型能看到上一轮的答案。

### 0.1.32

- **修「子代理 →」点不动、以及「← 回到对话」把你甩回旧版控制台**：两处都发生在插件页的 iframe 里。
  - 父插件页的「子代理 →」原来是 `<a href="#plugin:buddy-credits%2Fsubagent">`——iframe 里的相对 `#` 按**本 iframe 自己的 URL**解析，点下去只是插件页自己原地打了个 hash（`/plugins/buddy-credits/#plugin:...`），宿主控制台根本没收到，看起来就是「点了没反应」。现在改成绝对 hash 路由 + `target="_top"`，点一下真的切到宿主顶层、同一个标签页里进子代理页。
  - 子代理页的「← 回到对话」「打开模型服务 →」原来写死 `/#chat` / `/#models`。WL 现在有**两套外壳**：旧版 `/#...`、新版 `/new#...`（`/new` 是 Vue 控制台）。在 `/new` 里点 `/#chat` 会连壳一起换成旧版控制台。现在页面用 iframe 自带的 `document.referrer` 判断自己被哪个壳嵌着，把 hash 路由补成 `/new#chat` 或 `/#chat`——**不读宿主 DOM、不碰宿主全局变量、不改宿主任何文件**；单独打开插件页（没有 referrer）时退回原来的 `/#chat`。
  - 实测（无头 Chrome，两套壳都跑）：`/` 外壳里 父插件页 →「子代理 →」→ 子代理页（列表 + 过程）→「← 回到对话」→ 对话页；`/new` 外壳里同一条链路全程留在 `/new`，iframe 只有一个、标签页没多开。
- 顺带确认：0.1.30 的「轮询不整块重绘」没被这次改动碰到——`/new` 里子代理页 `#cards` 6.5 秒内 DOM 变更 **0 次**，卡片还是 5 张。

### 0.1.30

- **再修页面抖动（运行中的卡片）**：0.1.29 的签名里 `cardHtml()` 对「运行中」的卡用了 `Date.now() - started` 算用时，每次 1.8 秒轮询这个值都变 → 该卡签名每次不同 → 整张卡仍被重建（页面照样抖，只是范围缩到运行中的那张）。现在运行中/排队的用时改成占位 `<span class="el" data-since=...>`，**不进签名**；用时文字由 1 秒定时器 `tickElapsed()` 原地改 `textContent`（不重建节点）。实测：运行中的卡在 4~5 次轮询里是**同一个 DOM 节点**（`same:true`），用时文本 `3.3s → 11.0s` 原地增长，卡片节点没被替换。
- 静态（没有运行中的卡）时已完全不重绘：`#cards` 的 MutationObserver 在 6.5 秒内记录 **0 次变更**，`#stats`/`#db-stats` 节点保持同一批。

### 0.1.29

- **修子代理页「页面上下乱抖」**：`load()` 每 1.8 秒 `paint()` → `renderStats()` / `renderCards()` 无条件重写 `#stats`、`#cards`、`#db-stats` 的 `innerHTML`，数据一个字没变也把节点全拆了重建 → 布局反复重算，页面抖、滚动/悬停/选中也跟着乱。现在 `renderStats()`（含 `#banner`/`#db-stats`/`#db-tip`/`#db-msg`）、`renderCards()`、`showModelNote()` 都先算渲染签名，跟上次一样就直接 `return` 一个 DOM 都不碰；卡片区真变了才动，而且复用没变的卡片节点（只换变了的那张），`#card-proc` 常驻节点照旧挂回选中的卡。实测：6.5 秒内（3~4 次轮询）卡片/状态节点全部没被替换，`#cards` 的 MutationObserver 记录 **0 次变更**。
- 豆包回复里豆包自己写的 `[[img:<图片资源ID>]]`（不是路径）被剥掉，只留我们保存到本地的真路径 —— 否则 WL 会拿那个 ID 去 `/api/media` 请求（403），气泡里会留一个破图占位。
- 去掉 `subagent_run` / `subagent_status` 返回里的 `link` 与 `hint`（「查看子代理过程 →」那行），主对话不再往气泡里贴这条链接（看过程走侧栏入口/独立页面即可）；工具描述里相应的话也删了。

### 0.1.28

- **回滚对 WL 宿主的改动**：0.1.26/0.1.27 曾往宿主 `core/ui/` 塞过一份面板脚本、改过 `index.html` 和 `core/web.ts`——那是改 WL 本体，插件审核过不了（`architecture/PLUGINS.md` 也写明插件不得依赖控制台内部 DOM/API）。现已**全部还原**（`index.html`、`web.ts`、`tools/wl-upgrade-patch.mjs` 都回到改动前，`core/ui/subagent-panel.js` 删除），插件不再碰宿主任何文件。
- 保留的合规入口：① 侧栏「子代理」固定入口（`navigation: true`，插件 API 原生支持）；② 插件自己的页面 `/plugins/buddy-credits/subagent/`（含 `?run=<id>` 深链、看过程、返回对话）；③ 对话气泡里的 Markdown 深链（`subagent_run` 返回的 `hint`，点开即看那次过程）；④ 父插件 WorkBuddy 页面右上角「子代理 →」。
- **保留的修复**：豆包生图存本地 + `[[img:本地路径]]`（0.1.27 那部分，不碰宿主）；子插件页面「看过程」滚轮不回到顶部（0.1.23 起的 `scrollTop` 保留逻辑）。

### 0.1.25

- **修豆包生图/长回答在子代理里失败**（`CDP 调用超时：Runtime.evaluate`，约 8 秒就挂）：`Cdp.send()` 一直用连接时的 8 秒超时，`eval(expr, timeoutMs)` 传进来的 `timeoutMs` 根本没生效（代码里 `...(timeoutMs ? {} : {})` 是个空操作）。现在 `send/eval` 会按传进来的超时等，生图/长文不再被 8 秒截断。
- **同行判「回答结束」的逻辑也改了**：原来只看「文本连续 500ms 不变」就收工 → 豆包出图/长回答常「先吐一句、停好几秒再续」，会早退报「没等到回复」。现在同时看豆包自己的生成态（`chat_input_send_button` 存在且 `aria-disabled=true` 表示还在生成），文本稳定 **且** 不在生成才收工。
- 实测：豆包出图从「8.1 秒超时失败」变成 10.9–13.4 秒 `completed`，连跑 4 次全成功。

### 0.1.24

- **子代理页支持深链**：`/plugins/buddy-credits/subagent/?run=<id>` 打开时自动展开那次运行的过程（顶部提示条），不带参数行为不变。
- **`subagent_run` / `subagent_status` 返回值新增 `link` 与 `hint`**（一行 Markdown 链接 `[查看子代理过程 →](...)`），工具说明里让主对话把它贴给用户；WL 聊天气泡会把 Markdown 链接渲染成可点链接，点开就看过程。
- **子代理页右上角新增「← 回到对话」**：iframe 里切顶层控制台到「对话」页；独立打开时跳回控制台对话页。

### 0.1.23

- **修「看过程」展开后自己缩回去**：`paint()` 每 1.8 秒调 `renderCards()`，里面 `$("cards").innerHTML = ...` 把整块卡片重画，挂在卡片里的过程框（`#card-proc`）跟着被销毁 → 展开不到 2 秒就没了。现在过程框是常驻节点：`renderCards()` 重绘后按 `SELECTED` 挂回那张卡（已在卡里就不动），只有选中的卡不在当前筛选里时才隐藏。
- 顺带：过程框没有新事件时不重写 `innerHTML`（避免闪、也保住滚动位置）；原本贴底就继续自动贴底，翻上去看旧内容不会被拽回来。

### 0.1.22

- **子代理页两个 UI 修复**（`buddy-credits/subagent`）：
  - 运行页「模型」下拉旁边加了「**确认**」按钮：点它把当前选的模型存成默认模型（只改 `defaultModel`）。原来下拉**选了会被 1.8 秒轮询拨回默认值**（`load()` 里无条件覆盖 select 的 bug），所以看着像选不住、也没有确认。现在用户手动改了就不再被覆盖，旁边还有一行「本次用：xxx」的说明。
  - 「**打开模型服务 →**」不再是 `a href="#models" target="_top"`：iframe 里相对 hash 会按 iframe 自己的 URL 解析（变成 `/plugins/buddy-credits/subagent/#models`），把插件页单独铺满整屏（看着像页面放大）。改成按钮 + JS：把**顶层**控制台的 hash 设成 `models`，控制台自己切到「模型服务」页（三处入口都改了：运行页、设置页、接入说明）。

### 0.1.21

- **修 MiniMax 反复要重新登录（invalid_grant）**：根因是 refresh token 一次性轮换却在两处各刷各的（插件自己 POST oauth2/token 写 credential.json；waygate-mmcode 的 TokenManager 把凭证缓存在内存里 `this.cached ?? readSavedCredential()`，从不再读盘）。谁先用旧 refresh 刷，另一边就作废 → 8788 502 invalid_grant，手动 stop→start 才好。
- 现在**插件不再自己刷新、也不再写 credential.json**：读盘拿 accessToken 直接用；快过期 / 401 时走「协调刷新」——停掉 8788 → 跑官方 `waygate-mmcode credits --json`（它内部 TokenManager 独占刷新并写回）→ 再启动 8788 让它重读凭证 → 重试一次。同一时刻只允许一个协调刷新；停止前记下原 relay 意图，刷新完照原样恢复。
- MiniMax 重新登录写回新凭证后，自动重启 8788 让它重读（不再需要手动 stop→start）。
- 实测：把 `credential.json` 的 `expiresAt` 改成 30 秒后触发 4 轮协调刷新，每轮 refresh token 都正常轮换、查询 200、8788 自动回到在线（约 9.3 秒/轮，其中含停 8788 与 CLI 刷新）；刷新后立刻用 8788 聊天返回 200（不再是 502 invalid_grant）；WL 子里程碑子代理用 MiniMax-M3.1-Flash 也正常出话。`state.minimaxRelay` 新增 `tokenLeftMinutes` 与 `refreshMode`。

### 0.1.20

- 新增子插件 **子代理**（`buddy-credits/subagent`，页面 `/plugins/buddy-credits/subagent/`）：在 WL 进程内用独立上下文跑模型工具循环（文件/命令经「手」插件执行），把最终结果交回主对话。工具 `subagent_run` / `subagent_status` / `subagent_list` / `subagent_stop` / `subagent_delete`。父插件 `plugin.yaml` 加了 `sub: [subagent]` 与 `console.groupChildren: true`，控制台在 WorkBuddy 里多一个「子代理」页签。
- 子代理默认只读（只给 `hands_list`/`hands_read`）、`workspace-write` 才给写/命令；多并发排队；运行记录与过程轨迹落 `sub/subagent/data/runs/`；支持豆包桌面端 CDP 一问一答与每日签到。详见 `sub/subagent/README.md`。
- 模型来自 WL「模型服务」里已启用的可调用对话模型（子代理不自己配模型）；`fallbackModels` 在模型调用失败时会实时回退。

### 0.1.19

- MiniMax 也能一键起停反代了：MiniMax 卡片右上角多了「反代 8788 在线/离线」按钮，状态接口 `state.minimaxRelay` 带端口、在线、有没有找到 waygate-mmcode 入口、有没有登录态；页面顶部离线时也会红条提示。
- `POST /plugins/buddy-credits/relay` 加了 `id: "minimax"` 这一路（WorkBuddy 号的逻辑照旧）。启动用 `process.execPath` 跑 `waygate-mmcode/dist/index.js serve --port 8788`（插件进程 PATH 里没有 npm 全局 bin）；端口被别的程序占着就报错不动它；停止只结束命令行里带 waygate-mmcode 的进程。`healRelays` 里也兜底把 MiniMax 反代拉起来（用户点过停止的除外）。

### 0.1.18

- **不再自动改写宿主和其他插件**：去掉插件加载时和每 30 分钟对 `apply-wl-fixes.mjs` 的自动调用，页面上的「WL 补丁」状态条一并去掉。`apply-wl-fixes.mjs` 保留为手动工具，README 里写明了用法。
- **MiniMax 登录态自动续期**：MiniMax Code 的 access token 快过期（2 分钟内）或被拒（401/403）时，用 refresh_token 换新的并写回 `~/.waygate/mmcode/credential.json`，不用再手动跑 `mmcode login`。
- **MiniMax 签到不再误报**：claim 返回 `claim_result=1` 或拿到积分就记成功，状态接口滞后不再报「服务器那边还是未签」。

### 0.1.17

- 合入朋友的 PR #1（SSSSmallSlimeSmile）：反代子进程改用 `detached: true` + `unref()` 启动（`windowsHide` 不变），插件 reload 不再把 8786/8377 带走，「聊到一半就中断」不再出现。`wb login` 仍走普通 spawn。本地实测 detached + windowsHide 不弹窗、conhost 数量不变。
- 加上 0.1.16 的两处：MiniMax「签到（全部）」领完复核状态、失败写明原因；积分包区限高滚动，不再拖长卡片。
- **千问办公「做任务」（0.1.16 里带的，之前漏写说明）**：千问卡上多了「做任务」按钮，读任务中心后优先做能写文字的任务（文件/工具类排后），模型优先免费、其次最便宜，建会话跑完即删。说明补在「其他平台」一节。

### 0.1.16

- 修 **「签到（全部）」里 MiniMax 没签上**：MiniMax 签到状态接口给出可领，点到头部「签到（全部）」时也会走到它；现在领完会再读一次状态复核，没变已签就如实报错。顶部提示里「今天已签过」和失败原因也写得明白了。
- 积分包不再把卡片拉长：积分包区限制高度（约两行）后内部滚动，`auto-fill` 列宽调窄到 180px，多了也只在框里滚，不会把整张卡越拖越长。

### 0.1.15

- 积分页多了三张平台卡：**千问办公、Qoder、MiniMax**。每张卡跟号卡同一套结构：顶部光溜的摘要、可用积分、令牌到期（自动续期）、签到状态、按「包」排的积分明细；按钮收进顶部「签到（全部）」，跟定时签到一起也会带这三家。
- 顶部合计改成**跨平台总分**（含三家的积分），后面跟一行分平台明细；三家的数字不参与 WorkBuddy 的走势、提醒线和到期统计。
- 账号、模型、消耗三个页签也各加了三家的只读卡片：账号页有凭证路径、uid、令牌到期（含刷新令牌提示）、签到状态，以及「重新登录 / 签到 / 标签 / 存」；模型页列三家的模型清单和可用状态（Qoder 免费档清单解析出 0 个会如实写）；消耗页 Qoder 有近 7 天柱状图和累计消耗，MiniMax 是积分批次账本，千问只有余额（上游不给按天/按模型明细）。
- 千问办公必须配合 [magpie](https://github.com/yetone/magpie) 和 [magpie-plugin-qwenwork](https://github.com/harwinvoid/magpie-plugin-qwenwork) 才能用（见「其他平台」一节）；Qoder 靠 [waygate-qoder](https://github.com/zhanghaojie513/waygate-qoder)，MiniMax 靠 [waygate-mmcode](https://github.com/zhanghaojie513/waygate-mmcode)。
- 三家当前状态：Qoder 免费档 0 分、没有可领的签到活动；MiniMax 免费 400 分、每日签到 400；千问 2989 分、签到接口 404 未开放。

### 0.1.14

- **定时签到**：积分页顶栏下面多一行「自动签到 + 时间」，存进 `data/config.json` 的 `autoCheckin`（默认开、08:00）。插件每分钟看一眼，到点且今天没签过就跑一遍所有带凭证的号；缓存里今天都显示已签时记「跳过」而不重复请求；失败隔 30 分钟再试。上次结果（日期 + 每号结果）存在 `data/checkin.json` 的 `auto`，页面直接显示。
- **「消耗」页签**：按天、按模型的积分消耗。上游 `/billing/meter/get-user-request-usage`（国内 `copilot.tencent.com`、国际 `www.workbuddy.ai` 同一条路径，作者 0.3.0 的写法少了这个前缀会 404）。翻 7 天、每页 500；卡片给今日/近 7 天的分数与次数、7 天柱状图、每个模型的分数与次数；缓存 `data/usage.json` 2 分钟，`force` 才重查。
- **WL 两处补丁改成幂等的**（0.1.18 起不再自动运行，`apply-wl-fixes.mjs` 只作手动工具）：`apply-wl-fixes.mjs` 加 `--json`（静音，末尾一行 `###{wl,core,pond,changed}`），插件加载 8 秒后自动跑一次并把结果存 `data/wlfix.json`，页面顶栏显示「WL 补丁：core ✓ · 鱼塘 ✓」，`core`/`pond` 任何一处对不上就在红条里提示；每 30 分钟复查一次——鱼塘 `main.js` 是构建产物，插件更新冲掉后会被自动补回来。
- `setup.mjs` 装插件改成**整目录复制**（index.ts、plugin.yaml、README.md、intl/、tools/ …，跳过 `data`/`.git`/`node_modules`）。以前只拷三个文件，0.1.11 起的 `intl/wb-proxy.mjs` 会被漏掉，装完国际版就找不到脚本。
- `tools/new-features-test.mjs`（17 项，含真打 7 天用量）与 `tools/ui-failure-test.mjs`（18 项：接口 500 / 断网 / 垃圾 JSON / 空对象 / 缺字段卡片 / 按钮失败恢复 / 全程无 JS 异常）。
- `tools/pack.mjs`：打 release 包和对比 0.3.0 的 PR 补丁包（diff -u，文件对文件）。

### 0.1.13

- 新页签「模型」：每个号列出能选哪些模型、倍率（`x0.29` = 每次调用按 0.29 倍扣积分）、徽标（限时免费 / 夜间折扣）和默认模型。
  - 国内版：清单来自上游 `GET /v2/enterprises/personal/models`（按账号返回，自带 `credits` 倍率），列出来的就是能选的。
  - 国际版：wb-proxy 只有一张静态表、没有清单接口；点「探测可用性」对每个模型发一次最小请求（max_tokens 8），200 即可选，回 `not allowed for user type [xxx]` 记为不可选，并把账号类型（订阅）记下来。
- 订阅不同、可用模型不同：可用性按**账号**分开缓存在 `data/models.json`（含账号类型 `plan`），换订阅后点一下「重新探测」就行，不会串到别的号。
- 新接口 `POST /plugins/buddy-credits/models`、`POST /plugins/buddy-credits/models-probe`；移除账号时一并清掉该号的模型记录。

### 0.1.12

- 账号页「新增账号」区分**国内版 / 国际版**：国内版建 `.waygateN`（反代 8786 起顺排），国际版建 `.wb-proxyN`（8377 起顺排，凭证是 `auth.json`）。
- 国际版不再固定只有一个号：`.wb-proxy` 是号 1，`.wb-proxy2…9` 依次往后，各有独立目录、端口、登录态、签到与移除按钮（号 1 不在页面里删）。
- 国际版卡的 `uid` 从 JWT 的 `sub` 解（凭证里没有 uid 字段，之前显示「uid ?」）。
- 修：登录成功后旧的授权链接还挂在卡片上（现在只在登录中或失败时显示）。
- 插件不再硬编码国际版单号那套常量之外的东西；`data/login.json`/`relay.json`/`history.json`/`checkin.json` 都按号 id 分开记。

### 0.1.11


- **国际版（workbuddy.ai）接进来**：收作者 0.3.0 包里那套自带的 `intl/wb-proxy.mjs`（自家 OpenAI 兼容反代，含 `/v1/responses`、token 自动 refresh、DoH 解真 IP）和 `intl/wb-intl-checkin.mjs`。插件里加 `kind: "intl"` 这一路：凭证读 `~/.wb-proxy/auth.json`，uid 从 JWT 的 `sub` 解，接口换 `www.workbuddy.ai`，端口固定 8377。不依赖 waygate。
- 页面上多一张「海外版」卡：独立登录（授权链接直接显示在卡里）、独立起停反代、独立签到。没登录也列出来，点卡上的「登录」就行。
- 修 `wb-proxy.mjs` 在 Windows 上的一个真会崩的地方：登录成功后用 `exec('open <url>')` 开浏览器，`open` 是 macOS 的命令，Windows 上直接失败且没人接，整个进程会退掉。改成 `cmd /c start`，两种都吞错。
- 国际版凭证里没有昵称字段（JWT 只有 `sub`，`get-user-resource` 里也只有 Uin），卡标题兜底显示「国际版 + uid 前 8 位」，不再顶着一个空名字。
- 修 state 的 60 秒缓存：以前会把「反代离线」一起冻住，reload 后那 60 秒一直红条报离线，其实自愈早就把反代拉起来了。现在积分数据照旧缓存，`relayOnline` 每次请求实时探端口。

### 0.1.10

- **账号页能移除号**：卡片右下多一个「移除」按钮（只出现在 `.waygate2`–`.waygate9` 这些号上，号 1 不显示）。要连点两次才动，第一次只提示「再点一次…」；点了先停该号反代，再删目录（`rm -rf ~/.waygateN`），然后从 `data/config.json`、`history.json`、`checkin.json`、`relay.json`、`login.json` 里清掉它的记录。接口 `POST /plugins/buddy-credits/account-remove`，**不带 `confirm: true` 一律不删**；号 1、主目录之外的路径、名字不合 `.waygate2–9` 的都拒绝。
- 修一处点了没反应的 bug：卡片右上角的「反代 8786 在线」按钮只写了 `data-acc-relay`，前端却把 `dataset.accRelay2` 当 action 发出去，于是拿到空 action、返回「action 只能是 start 或 stop」。现在两个属性都认。
- `tools/remove-test.mjs`：假目录走一遍 缺 confirm → 号 1 → 真删 的 11 项自测。

### 0.1.9

- 新增账号不再要求带前导点：填 `3`、`waygate3`、`.waygate3` 都认，统一建成 `.waygate3`。后端同一套规范化；号 1（`.waygate` 本身）和已存在的号会明确拒绝并说明原因。输入框改成固定前缀 `.waygate` + 只填数字，回车即提交。
- 结果提示和「更新于」分开了：新增 / 签到 / 反代的结果写在独立的提示行，不会再被列表刷新（`paintAcc`）冲掉。
- 修账号页卡片右上「反代 N 在线」点了没反应：模板写的是 `data-acc-relay`，处理函数只认 `data-acc-relay2`。
- 签到改成按号存：`data/checkin.json` 变成 `{ at, byId: { wb1: {...} } }`，老格式能直接读。顶部「签到（全部号）」逐号跑 `wb checkin` 并逐个报结果；每张卡也有自己的「签到」和「今日已签 · 连续 N 天」。`POST /checkin` 带 `id` 只签那一个号；`wb status / checkin` 通过 `WAYGATE_HOME` 指向对应目录。
- 顶部工具条分组（刷新 / 签到 · 启动 / 停止反代 · 今日签到 pill · 提醒线 · 更新于）；账号页顶部拆成「一行控件 + 一行提示」。

### 0.1.8

- 反代不再弹控制台窗口：根因是 `detached: true`（Windows 会给它单开一个控制台），改成直接 `node` 跑 waygate 入口、`windowsHide` + 不 detached。
- wb 的输出改走 `data/logs/relay-<端口>.log` 的**文件句柄**（不是管道）——管道在父进程退出时会断，wb 再写日志就 EPIPE；文件句柄不依赖父进程。账号页可看「反代日志」「登录日志」。
- 新增账号页（插件页里的第二个页签，不另开导航项）：按号列目录/端口/反代/凭证/登录态，支持新增目录（`.waygateN`）、改标签、每号登录/重新登录、起停反代、看日志。
- `POST /plugins/buddy-credits/accounts`、`/account-add`、`/account-label`、`/login`、`/log`。
- 登录：插件起 `wb login`，从日志里捞授权链接给页面点；成功后凭证由 wb 自己写回该号目录，页面轮询到就变绿。登录进程记录在 `data/login.json`，插件重载后标「上次登录被中断」。
- 号列表改为以磁盘目录为准（`.waygate`、`.waygate2`…），`data/config.json` 只存标签；编号仍是 `wb<N>`，历史采样不断。

### 0.1.7

- 「停止反代」和卡片上的「反代 N 在线」都改成**两次点击**：第一次只变成「再点一次确认」（4 秒不点自动退回），第二次才真停。
- 起停互斥：任一动作进行中，顶部「启动反代 / 停止反代」和所有卡片按钮一律禁用，做完再放开——同一时刻只有一个起停请求在飞。
- 新增 `tools/ui-relay-test.mjs`：无头 Chrome 真点按钮，逐条核确认态、超时退回、互斥禁用、真停真起，最后走 state 接口核对。

### 0.1.6

- 页面加「启动反代 / 停止反代」：管所有号，按号序 8786、8787 顺排。
- 卡片右上「反代 N 在线」变成按钮，点一下停、离线点一下起；反代不在跑时顶部冒红条。
- 停之前先看端口是谁在听、再读进程命令行，只有带 `waygate` 的才结束；端口被别人占着就报错不动。起完最多等十秒看端口通没通；多号同时点返回 429。

### 0.1.5

- 顶部汇总条：合计分、号数、包数、今日/近 7 天消耗、7 天内到期合计。
- 积分包改网格排列，每包一条占比条 + 「剩 N 天」，7 天内到期的描黄边；包名去掉重复的「Buddy AI」前缀。
- 整页收成 1240 宽居中；新增 `tools/ui-shot.mjs`（无头 Chrome 整页截图）。
- 提醒线、昵称、走势、签到沿用 0.1.4。

### 0.1.4

- 插件名从「Buddy 积分」改成「WorkBuddy」，页面里不再重复写一遍名字。
- 页面加昵称、近 24 小时走势、提醒线红条、签到按钮和今日签到状态。
- 新增 `POST /plugins/buddy-credits/settings`、`POST /plugins/buddy-credits/checkin` 和只读工具 `workbuddy_credits`。
- 采样落在 `data/history.json`（保留 7 天）；签到状态缓存在 `data/checkin.json`（5 分钟）。

### 0.1.3

- 接口改 POST（跟宿主 `ctx.web.api` 注册的 method 一致），页面请求带 body；原来的 GET 会 404。
- 收进 `apply-wl-fixes.mjs`（修好定位，加 `--dry-run` / `--only`）。
- 保留编号与积分口径两处修复，不收作者 0.1.0(2) 里退步的 `startsWith(".waygate")` + `found.length + 1`。

### 0.1.2

- 接收作者的 `setup.mjs` / `安装.bat` / `反代开关` / `checkin` 四个脚本，并修掉它们的坑：
  - `setup.mjs`：WL 目录不再写死 `E:\`/`D:\`，按 `--wl-dir` → 环境变量 → 脚本位置 → 常见盘符依次找；账号表**合并写**，不覆盖手改的条目；密钥先找 `wb/key` 再扫 `wb` 目录里的 `sk-wb-…`；端口占用会跳过；插件目录是 junction 时用 realpath 判断、不重复复制。
  - `反代开关.ps1`：不再 `taskkill /F` 见谁杀谁——只有命令行里带 `waygate` 的进程才结束，别人的端口只报告并跳过。
  - `checkin.bat`：中文路径和 `.waygate.bak` 的处理挪进 PowerShell（`checkin.ps1`），只认 `.waygate` 与 `.waygate<数字>`。
- 三个 bug 沿用 0.1.1 的修法：体验包口径（先取 `CycleCapacityRemainPrecise` 再判 0）、号编号、已有 provider 更新 api_key。
