/*! WhaleLife「子代理」子插件 · 页面（运行 / 设置 / 接入说明，纯 HTML 字符串，无宿主依赖）。
 * 页面脚本是模板字符串里的纯 JS（不带 TS 类型）。
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DEFAULT_SYSTEM_PROMPT, HANDS_TOOLS } from "./config.mjs";
import { groupRunsByResume, finishedOfChain, resumeTargetOfChain, chainStatus, filterChains, chainSignature } from "./resume-chain.mjs";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const js = (v) => JSON.stringify(v);

export function renderRunnerPage({ readme = "" } = {}) {
  const defPrompt = esc(DEFAULT_SYSTEM_PROMPT);
  // 续跑链分组的纯函数源码（跟 lib/resume-chain.mjs 同一份，不手抄）
  const chainFnsSrc = [groupRunsByResume, finishedOfChain, resumeTargetOfChain, chainStatus, filterChains, chainSignature]
    .map((f) => f.toString()).join(String.fromCharCode(10) + String.fromCharCode(10));
  // 0.1.37：工具勾选项不再写死那 5 个 hands —— 由 /state 的 tools.cards 现画（带中文短名 + 分组 + 搜索）。
  const toolChips = "<div class=\"tw-empty\">正在读取宿主工具清单…</div>";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>子代理</title>
<style>
:root{--line:rgba(127,127,127,.28);--muted:#6b7181;--ok:#1f9d6b;--warn:#b0761b;--bad:#c0392b;--accent:#6158d9}
*{box-sizing:border-box}
body{margin:0;padding:14px 18px 40px;font-family:system-ui,"Segoe UI",sans-serif;font-size:13.5px;line-height:1.65;color:inherit;background:transparent}
.tabs{display:flex;gap:6px;margin:0 0 12px}
.tab{border:1px solid var(--line);background:transparent;border-radius:8px;padding:6px 14px;cursor:pointer;font-size:13px;color:inherit}
.tab.active{background:var(--accent);border-color:var(--accent);color:#fff}
.pg[hidden]{display:none}
fieldset{border:1px solid var(--line);border-radius:12px;padding:6px 16px 14px;margin:0 0 14px;min-inline-size:0}
legend{padding:0 8px;font-size:12.5px;font-weight:600}
.row{display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-top:8px}
.row>div{flex:1 1 180px;min-width:0}
label.f{display:block;margin:6px 0 3px;font-size:12px;color:var(--muted)}
input[type=text],input[type=number],select,textarea{width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:7px;background:transparent;color:inherit;font:inherit}
textarea{min-height:70px;resize:vertical}
button{border:1px solid var(--line);border-radius:8px;padding:6px 12px;background:transparent;color:inherit;cursor:pointer;font-size:13px}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
button:disabled{opacity:.45;cursor:not-allowed}
.tip{font-size:12px;color:var(--muted)}
.stats{display:flex;gap:8px;flex-wrap:wrap}
.stat{border:1px solid var(--line);border-radius:10px;padding:6px 12px;min-width:88px}
.stat b{display:block;font-size:15px}
.stat span{font-size:11.5px;color:var(--muted)}
.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11.5px;border:1px solid transparent}
.st-queued{background:rgba(127,127,127,.16)}
.st-running{background:rgba(97,88,217,.16);color:#4b43b8}
.st-completed{background:rgba(31,157,107,.16);color:var(--ok)}
.st-failed{background:rgba(192,57,43,.16);color:var(--bad)}
.st-max_steps{background:rgba(176,118,27,.18);color:var(--warn)}
.st-aborted{background:rgba(176,118,27,.18);color:var(--warn)}
.st-cancelled{background:rgba(127,127,127,.18)}
.st-interrupted{background:rgba(127,127,127,.18)}
.st-timeout{background:rgba(176,118,27,.18);color:var(--warn)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:10px}
.card{border:1px solid var(--line);border-radius:12px;padding:10px 12px;cursor:pointer}
.card.on{outline:2px solid var(--accent)}
.card .t{font-weight:600;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.card .m{font-size:12px;color:var(--muted);margin-top:3px}
.card .acts{display:flex;gap:6px;margin-top:6px}
.card .acts button{padding:3px 9px;font-size:12px}
.cbadge{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;background:rgba(97,88,217,.16);color:var(--accent);border:1px solid rgba(97,88,217,.35);white-space:nowrap}
.chist{margin-top:6px;border-top:1px dashed var(--line);padding-top:5px}
.chist-row{font-size:11.5px;color:var(--muted);padding:2px 0;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.chist-row.now{color:inherit}
.chist-row .linkbtn{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px}
.chist-row .hd{font-size:11px}
.chist-toggle{margin-left:6px;font-size:12px}
.proc{margin-top:10px;border:1px dashed var(--line);border-radius:10px;padding:8px 10px;max-height:340px;overflow:auto;font-size:12px}
.proc .ev{border-bottom:1px solid rgba(127,127,127,.14);padding:4px 0}
.proc .ev:last-child{border-bottom:0}
.ev .hd{color:var(--muted)}
.ev .args{color:var(--muted)}
.ev.err{color:var(--bad)}
.pill{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;background:rgba(127,127,127,.14);margin-right:4px}
.filters{display:flex;gap:6px;margin:8px 0}
.filters button.on{background:var(--accent);border-color:var(--accent);color:#fff}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:6px}
.chip{border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-size:12px;display:inline-flex;align-items:center;gap:4px}
.chips input{margin:0}
.tw-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0 6px}
.tw-bar input[type=text]{flex:1 1 180px;min-width:130px;padding:5px 9px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}
.tw-bar .tw-count{font-size:12px;color:var(--muted);white-space:nowrap}
.tw-bar .tw-count b{color:var(--accent);font-size:13px}
.tw-bar button{padding:4px 10px;font-size:12px;border-radius:8px}
.tw-groups{max-height:380px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:2px 10px 8px;margin-top:4px}
.tw-g{margin-top:8px}
.tw-g>h5{margin:0 0 4px;font-size:11.5px;font-weight:600;color:var(--muted);display:flex;align-items:center;gap:5px;cursor:pointer;user-select:none}
.tw-g>h5::before{content:"▾";display:inline-block;width:9px;font-size:10px;transition:transform .12s ease}
.tw-g.closed>h5::before{content:"▸"}
.tw-g.closed .tw-items{display:none}
.tw-items{display:flex;flex-wrap:wrap;gap:6px}
.tw-it{border:1px solid var(--line);border-radius:8px;padding:3px 8px;font-size:12px;display:inline-flex;align-items:baseline;gap:5px;cursor:pointer;user-select:none;line-height:1.5}
.tw-it input{margin:0;vertical-align:middle}
.tw-it .tw-n{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11.5px}
.tw-it .tw-c{color:var(--muted);font-size:11.5px}
.tw-it.on{border-color:var(--accent);background:rgba(97,88,217,.10)}
.tw-it.on .tw-c{color:var(--accent)}
.tw-it.off{opacity:.5}
.tw-it.write .tw-n::after{content:"写";margin-left:4px;font-size:10px;border:1px solid currentColor;border-radius:4px;padding:0 2px;opacity:.65;font-family:system-ui,sans-serif}
.tw-empty{border:1px dashed var(--line);border-radius:10px;padding:14px;text-align:center;color:var(--muted);font-size:12.5px}
.tw-note{font-size:12px;color:var(--muted);margin-top:6px}
.tw-note b{color:var(--accent)}
.linkbtn{border:0;background:none;padding:0;margin:0;color:var(--accent);cursor:pointer;font:inherit;text-decoration:underline}
.linkbtn:hover{text-decoration:underline}
details summary{cursor:pointer;font-size:12.5px;color:var(--muted)}
pre.doc{white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.7;border:1px solid var(--line);border-radius:8px;padding:10px;max-height:480px;overflow:auto}
mark{background:rgba(97,88,217,.18);padding:0 3px;border-radius:3px}
</style></head><body>
<div class="tabs">
  <button class="tab active" data-pg="run">运行</button>
  <button class="tab" data-pg="set">设置</button>
  <button class="tab" data-pg="doc">接入说明</button>
  <span style="flex:1 1 auto"></span>
  <a class="tab" id="back-chat" data-wl-hash="chat" href="/#chat" target="_top" title="回到 WL 的「对话」页（与鲸鲸聊天）" style="text-decoration:none;display:inline-flex;align-items:center">← 回到对话</a>
</div>

<section class="pg" id="pg-run">
  <div id="deep-banner" class="tip" hidden style="margin-bottom:10px"></div>
  <fieldset><legend>状态</legend>
    <div id="stats" class="stats"></div>
    <div id="banner" class="tip" style="margin-top:8px"></div>
  </fieldset>

  <fieldset><legend>试一句</legend>
    <div class="row">
      <div style="flex:2 1 260px"><label class="f" for="q-model">模型</label><select id="q-model"></select></div>
      <div style="flex:0 0 auto;align-self:flex-end"><button id="q-model-ok" type="button" title="确认当前选的模型，并把它存成默认模型（以后新开的运行就用它）">确认</button></div>
      <div style="flex:1 1 130px"><label class="f" for="q-mode">模式</label><select id="q-mode"><option value="read-only">只读</option><option value="workspace-write">可写（workspace-write）</option></select></div>
      <div style="flex:0 1 110px"><label class="f" for="q-steps">步数</label><input id="q-steps" type="number" min="1" max="500" value="12"></div>
      <div style="flex:0 0 auto;align-self:flex-end"><button id="q-go" class="primary" title="用全新上下文新建一个子代理；就算之前点过续跑也按新建走">＋ 创建新的子代理</button></div>
    </div>
    <div id="q-model-note" class="tip" style="margin:2px 0 0"></div>
    <div id="q-resume" class="tip" hidden style="margin:4px 0 0"></div>
    <div id="q-new-note" class="tip" hidden style="margin:4px 0 0"></div>
    <p class="tip" style="margin:4px 0 0">这里的模型来自 WhaleLife 的「模型服务」配置；没有想要的模型，去 WL 的模型服务里添加 provider 和对话模型（或让你的 AI 帮你调 <code>/api/model-config</code> 加），加好后再回这里选。<a class="linkbtn" data-wl-hash="models" href="/#models" target="_top"><b>打开模型服务 →</b></a></p>
    <label class="f" for="q-task">任务说明</label>
    <textarea id="q-task" placeholder="例如：读 E:\\whalelife-main\\README.md，用三句话总结"></textarea>
    <div id="q-msg" class="tip" style="margin-top:6px"></div>
    <div class="proc" id="q-proc" hidden></div>
  </fieldset>

  <fieldset><legend>子代理</legend>
    <div class="filters" id="filters">
      <button data-f="all" class="on">全部</button>
      <button data-f="running">运行中</button>
      <button data-f="done">已完成</button>
      <button data-f="failed">失败</button>
      <button id="clear-done" style="margin-left:auto">清空已完成</button>
    </div>
    <div class="cards" id="cards"></div>
    <div id="cards-empty" class="tip">还没有运行记录。上面试一句，或在对话里让助手派一个。</div>
  </fieldset>

  <fieldset><legend>豆包（桌面端 CDP）</legend>
    <div class="stats" id="db-stats"></div>
    <div class="tip" id="db-tip" style="margin-top:6px"></div>
    <div class="row">
      <div><button id="db-start">启动豆包（后台）</button></div>
      <div><button id="db-checkin">一键签到</button></div>
    </div>
    <div id="db-msg" class="tip" style="margin-top:6px"></div>
  </fieldset>
</section>

<section class="pg" id="pg-set" hidden>
  <fieldset><legend>模型</legend>
    <div class="row">
      <div><label class="f" for="s-default">默认模型</label><select id="s-default"></select></div>
      <div><label class="f" for="s-fallback">备用模型（一行一个，默认失败时按序换）</label><textarea id="s-fallback" style="min-height:52px"></textarea></div>
    </div>
    <p class="tip">模型本身归 WhaleLife 管：这里只列 WL 模型服务里<b>已启用、类型 chat、可调用</b>的对话模型，插件不自己配模型、也不内嵌增删。要新增/移除模型（反代或外部 API 都行），去 WL 的「模型服务」页做，或调 <code>/api/model-config</code>；加好回来刷新这个页面就能选。选 <code>doubao</code> 走豆包桌面端（不需要 WL 模型，一问一答、不带工具）。</p>
    <div class="row"><div style="flex:0 0 auto"><a class="linkbtn" data-wl-hash="models" href="/#models" target="_top">打开模型服务 →</a></div><div id="s-models-count" class="tip"></div></div>
  </fieldset>
  <fieldset><legend>运行参数</legend>
    <div class="row">
      <div><label class="f" for="s-steps">最大步数（1–500）</label><input id="s-steps" type="number" min="1" max="500"></div>
      <div><label class="f" for="s-timeout">超时（秒，10–7200 即 2 小时）</label><input id="s-timeout" type="number" min="10" max="7200"></div>
      <div><label class="f" for="s-out">输出截断（字节，1000–200000）</label><input id="s-out" type="number" min="1000" max="200000"></div>
      <div><label class="f" for="s-mode">默认模式</label><select id="s-mode"><option value="read-only">只读</option><option value="workspace-write">可写（workspace-write）</option></select></div>
    </div>
    <div class="row">
      <div><label class="f" for="s-conc">并发上限（1–12）</label><input id="s-conc" type="number" min="1" max="12"></div>
      <div><label class="f" for="s-runs">保留记录条数（1–500）</label><input id="s-runs" type="number" min="1" max="500"></div>
    </div>
    <label class="f" for="s-roots">允许根目录（一行一个；空 = 跟随「手」插件的 roots）</label>
    <textarea id="s-roots" style="min-height:52px" placeholder="E:\\whalelife-main"></textarea>
  </fieldset>
  <fieldset><legend>工具集（子代理能用哪些）</legend>
    <p class="tip">勾哪几个，子代理就只能用哪几个（列表来自 WL 当前真装了的工具）。选好后<b>只读模式</b>下会自动滤掉写类工具（写文件、跑命令、画图、发消息…，带「写」标记的那些）。</p>
    <div class="tw-bar">
      <input id="s-tool-q" type="text" placeholder="搜工具：中文名或英文名都行（例：画图 / hands）" autocomplete="off">
      <span class="tw-count" id="s-tools-count"></span>
      <button id="s-tools-all" type="button" title="把所有显示出来的工具都勾上">全选</button>
      <button id="s-tools-none" type="button" title="把所有勾去掉（只读问答用）">清空</button>
    </div>
    <div class="tw-groups" id="s-tools">${toolChips}</div>
    <div class="tw-note" id="s-tools-note"></div>
  </fieldset>
  </fieldset>
  <fieldset><legend>系统提示词（留空用内置默认）</legend>
    <textarea id="s-prompt" style="min-height:120px"></textarea>
    <details style="margin-top:6px"><summary>看内置默认提示词</summary><pre class="doc">${defPrompt}</pre></details>
  </fieldset>
  <fieldset><legend>跑完联动（可选）</legend>
    <p class="tip">和社区插件「自我迭代」（selfcare/loop）、「自我唤醒」（selfcare/wake）拼起来用：<code>subagent_run</code> 传 <code>loop</code> / <code>wake</code> 就会自动记账、叫醒。下面只在「异步运行（wait:false）」结束时生效；没装那两个插件不影响子代理本身。</p>
    <div class="row">
      <div><label class="f"><input type="checkbox" id="s-wake-on-done"> 异步运行跑完自动叫醒 WL（自我唤醒 fire）</label></div>
      <div><label class="f" for="s-wake-profile">自我唤醒分页 id（空 = 第一个分页）</label><input id="s-wake-profile" type="text" placeholder="main"></div>
    </div>
  </fieldset>
  <fieldset><legend>豆包桌面端</legend>
    <div class="row">
      <div><label class="f" for="s-db-exe">豆包可执行文件</label><input id="s-db-exe" type="text" placeholder="G:\\Doubao\\app\\Doubao.exe"></div>
      <div><label class="f" for="s-db-port">调试端口</label><input id="s-db-port" type="number" min="1024" max="65535"></div>
    </div>
    <div class="row">
      <div><label class="f"><input type="checkbox" id="s-db-auto"> 需要时由插件后台拉起豆包（最小化、不抢焦点）</label></div>
      <div><label class="f"><input type="checkbox" id="s-db-checkin"> 自动签到</label></div>
      <div><label class="f" for="s-db-time">每天时间（HH:MM）</label><input id="s-db-time" type="time" step="60"></div>
    </div>
  </fieldset>
  <div class="row">
    <div><button id="s-save" class="primary">保存</button></div>
    <div><button id="s-reset">恢复默认</button></div>
    <div id="s-msg" class="tip"></div>
  </div>
</section>

<section class="pg" id="pg-doc" hidden>
  <fieldset><legend>怎么用</legend>
    <p><b>网页对话 / QQ 私聊里直接说</b>（不用记工具名）：</p>
    <ul>
      <li>「派个子代理去 E:\\whalelife-main\\plugins 看看有哪些插件，每个一句话总结」</li>
      <li>「用 MiniMax 子代理把 README 里关于反代的段落整理成清单，只读就行」</li>
      <li>「开两个子代理：A 读 A 文件总结，B 读 B 文件总结，都只读」</li>
      <li>「异步开个子代理去审这个文件，跑完我再问你」</li>
      <li>「接着刚才那个子代理，把剩下两个文件也看完」（= <code>resume=&lt;上次的 run id&gt;</code>，同一上下文）</li>
    </ul>
    <p>也可以直接提工具名：<code>subagent_run</code>（派活）、<code>subagent_status</code>（看状态/结果）、<code>subagent_list</code>（列最近）、<code>subagent_stop</code>（停）、<code>subagent_delete</code>（删记录）。</p>
    <p><b>参数</b>：<code>task</code>（新开时必填；续跑时可以不写）、<code>label</code>、<code>model</code>、<code>max_steps</code>（1–500）、<code>mode</code>（<code>read-only</code> 默认 / <code>workspace-write</code>）、<code>tools</code>（覆盖本次工具集，只能从设置里勾的白名单里挑；选好后可能只写英文名+中文短名，界面上的「写」= 只读模式会被滤掉）、<code>wait</code>（<code>false</code> 立刻返回 id）、<code>resume</code>（填一条<b>已结束</b>运行的 id，接着它的对话历史继续干）、<code>loop</code>（自我迭代 loop id，跑完自动记一轮）、<code>wake</code>（跑完叫醒 WL，true/false 或分页 id）。</p>
    <p><b>续跑（resume）</b>：<code>subagent_run({ task: "接着把剩下两个文件看完", resume: "sa-20261229-153012-ab12" })</code>——同一个上下文接着干，不是新开一个。几点边界：① 只能接<b>已结束</b>的运行（完成 / 失败 / 超步数 / 取消 / 超时 / 中断）；正在跑或排队中的会报错，等它结束再续。② <b>0.1.35 之前跑的老运行没留对话历史，续不了</b>，只能新开。③ 豆包后端一问一答，续不了。④ <code>task</code> 可以不写（接着上次的往下走），也可以只写这次新加的话。⑤ 续跑出来是一条<b>新的运行</b>（新 id，旧的那条原样留着），结果里带 <code>resume: "&lt;旧 id&gt;"</code>；同一条旧运行可以被续多次，各自独立，不会互相串上下文。⑥ 重启后 <code>interrupted</code> 的运行只要当时落过历史，照样能续。页面上直接点卡片上的「续跑」也行（会预填这个 id）。</p>
  </fieldset>
  <fieldset><legend>权限</legend>
    <ul>
      <li>默认<b>只读</b>：只给 <code>hands_list</code> / <code>hands_read</code>；要写文件或跑命令必须在派活时给 <code>mode="workspace-write"</code>。</li>
      <li>文件与命令都经<b>「手」（hands）插件</b>执行，受 hands 的 <code>roots</code> 限制；插件的 <code>allowedRoots</code> 是额外提示与约定。</li>
      <li>危险级：<code>subagent_run</code> / <code>stop</code> / <code>delete</code> 是 <code>ask</code>，<code>status</code> / <code>list</code> 是 <code>safe</code>；走 WL 的权限机制。</li>
    </ul>
  </fieldset>
  <fieldset><legend>模型与花费</legend>
    <ul>
      <li><b>模型从哪来</b>：子代理不自己配模型，用的是 WL「模型服务」里已启用的可调用对话模型（反代或外部 API 都行）。要加/删模型，去 WL 的「模型服务」页（<a class="linkbtn" data-wl-hash="models" href="/#models" target="_top">打开模型服务 →</a>）加 provider + 对话模型，或调 <code>/api/model-config</code>。</li>
      <li>WL 里一个可调用模型都没有时，<code>subagent_run</code> 会报「没有可用的模型：……请先去模型服务加一个」。</li>
      <li>默认用设置里的默认模型（留空自动挑一个可用的）；<code>model</code> 参数可临时换；<b>调用失败时按 <code>fallbackModels</code> 实时换下一个模型</b>（比如某个反代挂了）。</li>
      <li>每次运行记录模型、步数、token（prompt / completion / cached），运行页与 <code>subagent_status</code> 里都能看。</li>
      <li>选 <code>doubao</code> 时走豆包桌面端：<b>不需要 WL 模型</b>，也不消耗反代积分。</li>
    </ul>
  </fieldset>
  <fieldset><legend>和自我迭代 / 自我唤醒拼起来</legend>
    <ul>
      <li><b>自我迭代（selfcare/loop）</b>：它每 10 分钟往主会话推一轮「下一轮」。主会话可以 <code>subagent_run({task, loop:"&lt;loopId&gt;", wait:false})</code> 把活派给子代理；这次跑完（不管成功/失败/超步数/取消/超时）会自动调 <code>loop_round</code> 记一轮：<code>by=子代理</code>（或 <code>子代理·模型</code>）、<code>did=标题+状态</code>、<code>result=最终文本摘要</code>。用了 <code>loop</code> 参数，<b>主会话就别再自己调 loop_round</b>（会记两轮）。还没配好 <code>loop</code> 时不用管它；loop 插件没装/调不通也不影响子代理运行，结果里会写「未能记到自我迭代：…」。</li>
      <li><b>自我唤醒（selfcare/wake）</b>：异步跑完（<code>wait:false</code>）会 <code>POST /plugins/selfcare/wake/fire</code>，让主会话醒来读结果：<code>{profile: 设置里的 wakeProfile 或空, source:"subagent", id:"&lt;runId&gt;", force:false}</code>。同步（<code>wait:true</code>）默认不叫醒（调用方本来就在等），除非显式 <code>wake:true</code>。顺序是先记 <code>loop_round</code> 再 fire，被叫醒的会话看到的是记好的账。</li>
      <li><b>边界档 careful 那档不派无头 agent</b>——我们也不派；这两处联动都不改 selfcare 的代码，只用它的公开工具和 <code>/plugins/selfcare/wake/fire</code> 接口。</li>
      <li>没装 / 没启用 / fire 返回非 2xx / 登录失败 / 分页不存在：只在这次运行的事件轨迹里记一条 <code>wake</code>（成没成、原因），结果里带一句「已叫醒 WL」或「未能叫醒：…」，<b>不影响子代理本身</b>。</li>
    </ul>
  </fieldset>
  <fieldset><legend>已知限制</legend>
    <ul>
      <li>独立上下文：不带人格、不带记忆；每步都会把任务与工具结果发给所选模型。</li>
      <li>到步数上限（默认 12，可设到 500）/ 总超时（默认 300 秒，可设到 7200 秒即 2 小时）会中止并说明；连续 3 次完全相同的工具调用判定为没有进展。</li>
      <li>工具输出截断（默认 16000 字节）；过程轨迹只留摘要，不保存完整正文。</li>
      <li>豆包后端是一问一答，不带工具。</li>
      <li><b>续跑（resume）有限制</b>：只能接已结束的运行；<b>0.1.35 之前的老运行没有对话历史，续不了</b>（只能新开）；豆包后端续不了；删掉运行记录（含它的 <code>.messages.json</code>）之后就再也续不了。</li>
      <li><b>群聊里别派长活</b>：群聊会话本身上下文会越堆越大（实测有堆到 32 万多 token、模型吐不出来，还反复调工具不退出的卡死），而且群聊里子代理的进展不会自动回群。<b>群聊只用来聊天；长活挪私聊，或让主会话开（异步）子代理，跑完再回群说一句</b>。</li>
    </ul>
  </fieldset>
  <fieldset><legend>免责声明</legend>
    <p>本插件通过本地反代和第三方平台（豆包桌面端、MiniMax、千问办公等）的登录态工作，用的不是各家的官方公开 API，随时可能因为上游改接口或风控而失效。它仅供个人学习、自用和体验，请遵守各平台的用户条款，由此产生的账号限流、封禁或数据变化，作者不承担责任。插件按原样提供，不保证任何功能的可用性和持续性；使用前请自行评估风险。</p>
  </fieldset>
  <fieldset><legend>README（原文）</legend>
    <details><summary>展开看</summary><pre class="doc">${esc(readme)}</pre></details>
  </fieldset>
</section>

<script>
const $ = (id) => document.getElementById(id);
const API = "/plugins/buddy-credits/subagent";
const DEFAULT_TOOLS = ${JSON.stringify(HANDS_TOOLS)};
// 续跑链分组：lib/resume-chain.mjs 的纯函数直接内联（同一份代码，不手抄、不会走样）
${chainFnsSrc}
let STATE = null, SELECTED = null, FILTER = "all", TIMER = null, PROC_TIMER = null;
// 卡片里的「过程」框是常驻节点：1.8s 轮询重绘 cards 时不能重新建它，否则展开的过程会被缩回去
let procBox = null;
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmtMs = (ms) => ms == null ? "—" : (ms < 1000 ? Math.round(ms) + "ms" : (ms < 60000 ? (ms / 1000).toFixed(1) + "s" : Math.floor(ms / 60000) + "m" + Math.round((ms % 60000) / 1000) + "s"));
const fmtK = (n) => n == null ? "0" : (n >= 10000 ? (n / 1000).toFixed(1) + "k" : String(n));
const ST = { queued: "排队", running: "运行中", completed: "完成", failed: "失败", max_steps: "超步数", aborted: "无进展中止", cancelled: "取消", interrupted: "中断", timeout: "超时" };
// 顶层控制台在哪：新版控制台路由在 /new#...，旧版在 /#...。
// iframe 里的 href="/#chat"（根路径）在 /new 里点下去会把人甩回旧版控制台，
// 所以按「上层把我嵌在哪」把 hash 路由改成绝对路径。只读本页 document.referrer
// （浏览器给 iframe 自带的上层地址），不碰宿主 DOM、不读宿主全局变量；拿不到就退回 "/"。
const WL_HOME = (() => { try { return new URL(document.referrer).pathname.replace(/[/]+$/, "") === "/new" ? "/new" : "/"; } catch { return "/"; } })();
function syncWlLinks() {
  document.querySelectorAll("a[data-wl-hash]").forEach((a) => {
    a.setAttribute("href", WL_HOME + "#" + a.getAttribute("data-wl-hash"));
  });
}
async function post(path, body) {
  const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
}
document.querySelectorAll(".tab").forEach((b) => { b.onclick = () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === b));
  document.querySelectorAll(".pg").forEach((s) => { s.hidden = s.id !== "pg-" + b.dataset.pg; });
}; });

let STATS_SIG = "";
function renderStats() {
  if (!STATE) return;
  const t = STATE.today || {};
  const db = STATE.doubao || {};
  const rows = [
    ["运行中", STATE.running || 0],
    ["排队", STATE.queued || 0],
    ["今天次数", t.runs || 0],
    ["今天 token", fmtK(t.total || 0)],
    ["手", STATE.hands && STATE.hands.installed ? "在" : "不在"],
    ["默认模型", STATE.config.defaultModel || "未设"],
    ["豆包", db.ok ? "可用" : (db.cdp ? "草稿页缺" : "没开")],
  ];
  const statsHtml = rows.map(([k, v]) => '<div class="stat"><b>' + esc(String(v)) + '</b><span>' + esc(k) + '</span></div>').join("");
  const notes = [];
  if (!STATE.hands || !STATE.hands.installed) notes.push("「手」（hands）插件没装/没启用：子代理没法读写文件或跑命令。");
  if (!STATE.config.defaultModel) notes.push("还没设默认模型：自动挑一个可用的反代模型；一个都没有就去 WL「模型服务」加一个能用的对话模型。");
  if (!(STATE.models || []).length) notes.push("WL 的模型服务里还没有可调用的对话模型（chat 且 openai-compatible）：去「模型服务」加一个 provider + 对话模型（或调 /api/model-config），加好回来刷新。");
  const bannerText = notes.join(" ");
  const dbStatsHtml = [
    ["端口", db.port || 9223],
    ["9223", db.cdp ? "通" : "不通"],
    ["对话页", db.chatPage ? "有" : "无"],
    ["可执行", db.exeExists ? "有" : "缺"],
  ].map(([k, v]) => '<div class="stat"><b>' + esc(String(v)) + '</b><span>' + esc(k) + '</span></div>').join("");
  const dbTip = db.ok
    ? "豆包在后台跑着（调试端口通、对话页在），可以直接选 doubao 试试。"
    : (db.cdp ? "端口通但没对话页：等豆包加载，或点「启动豆包（后台）」。" : "豆包没开或没带调试端口：点「启动豆包（后台）」会带 --remote-debugging-port=" + (db.port || 9223) + " 最小化拉起；如果豆包已经在运行但没带端口，请先退出它。");
  const ci = STATE.checkin;
  const dbMsg = ci ? ("上次签到：" + (ci.day || "") + " · " + (ci.checked_in ? "已签（+ " + (ci.reward_amount || 0) + " 额度，连 " + (ci.continuous_days || 0) + " 天）" : (ci.ok ? "未签" : ("失败 " + (ci.error || "")))) + " · 累计 " + (ci.total_points || 0)) : "还没签到记录。";
  // 1.8 秒轮询每次都会调这里；内容没变就一个 DOM 都别碰（重写 innerHTML 会把节点全拆了重建，页面会抖）
  const sig = [statsHtml, bannerText, notes.length ? "1" : "0", dbStatsHtml, dbTip, dbMsg].join("\u0001");
  if (sig === STATS_SIG) return;
  STATS_SIG = sig;
  $("stats").innerHTML = statsHtml;
  $("banner").textContent = bannerText;
  $("banner").style.color = notes.length ? "var(--warn)" : "";
  $("db-stats").innerHTML = dbStatsHtml;
  $("db-tip").textContent = dbTip;
  $("db-msg").textContent = dbMsg;
}

// 一张卡 = 一条「续跑链」（同一串 resume 归成一张卡，用最新那条的状态/耗时/摘要显示）。
// chain: { id(=最新那条 id), rootId, latest, root, runs[旧→新], size }
function cardHtml(chain) {
  var r = chain.latest;
  var chainSel = chain.runs.some(function (x) { return x.id === SELECTED; });
  var t = r.label || (r.task || "").slice(0, 40);
  // 跑着的卡片：用时是「此刻 - 开始」，每 1.8 秒轮询都会变 —— 不能进 html（否则签名每次不同，
  // 卡片整张重建 = 页面还在抖）。这里只放一个占位 span，文本由 1 秒定时器原地改。
  var live = r.durationMs == null && r.started && (r.status === "running" || r.status === "queued");
  var dur = r.durationMs != null ? fmtMs(r.durationMs) : (live ? "" : (r.started ? fmtMs(Date.now() - r.started) : "—"));
  var durHtml = live
    ? '<span class="el" data-since="' + esc(String(r.started)) + '">…</span>'
    : esc(dur);
  var prog = r.status === "running" ? ("第 " + (r.steps || 0) + "/" + (r.maxSteps || 0) + " 步") : ("步 " + (r.steps || 0));
  var tok = r.usage ? (fmtK(r.usage.total || 0) + " tok") : "";
  var acts = [];
  if (r.status === "running" || r.status === "queued") acts.push('<button data-stop="' + esc(r.id) + '">停止</button>');
  else {
    acts.push('<button data-open="' + esc(r.id) + '">' + (chainSel ? "收起" : "看过程") + '</button>');
    // 续跑：只接这一串**最新那条已结束**的 run（不是根、不是随手点到的旧 id）
    var rt = resumeTargetOfChain(chain);
    if (!rt.blocked) acts.push('<button data-resume="' + esc(rt.id) + '" title="接着这一串最新那次（' + esc(rt.id) + '）继续聊；同一个代理接着干，不是新开">续跑 · ' + esc(String(rt.id).slice(-6)) + '</button>');
    else if (rt.id && chain.size > 1) acts.push('<button data-resume-blocked="' + esc(rt.reason) + '" disabled title="' + esc(rt.reason) + '">续跑不可用</button>');
    acts.push('<button data-del="' + esc(r.id) + '">删除</button>');
  }
  // 链徽标：共 N 次（N>1 才显示）
  var chainBadge = chain.size > 1 ? ' <span class="cbadge" title="这一串是续跑接着来的（旧记录都还在，展开能看历次）">共 ' + chain.size + ' 次</span>' : '';
  // 展开历次（旧 → 新，最新那条单独标出来）
  var histHtml = "";
  if (CHAIN_OPEN && chain.size > 1) {
    var rows = chain.runs.map(function (x, i) {
      var isLast = i === chain.size - 1;
      var when = x.started ? new Date(x.started).toLocaleTimeString() : "—";
      var dtxt = x.durationMs != null ? fmtMs(x.durationMs) : (x.status === "running" || x.status === "queued" ? "进行中" : "—");
      return '<div class="chist-row' + (isLast ? " now" : "") + (x.id === SELECTED ? " sel" : "") + '" data-hist="' + esc(x.id) + '">'
        + '<button class="linkbtn" data-open="' + esc(x.id) + '" title="看这次的过程">' + esc(x.id) + '</button>'
        + ' <span class="badge st-' + esc(x.status) + '">' + esc(ST[x.status] || x.status) + '</span>'
        + ' <span class="hd">' + esc(when) + ' · ' + esc(dtxt) + (x.model ? ' · ' + esc(x.model) : '') + '</span>'
        + (isLast ? ' <span class="pill">最新</span>' : '')
        + '</div>';
    }).join("");
    histHtml = '<div class="chist">' + rows + '</div>';
  }
  var toggle = chain.size > 1
    ? '<button class="linkbtn chist-toggle" data-chain="' + esc(chain.id) + '" title="展开/收起这一串历次运行">' + (CHAIN_OPEN ? "收起历次" : "历次 " + chain.size + " 次") + '</button>'
    : "";
  return '<div class="card' + (chainSel ? " on" : "") + '" data-card="' + esc(r.id) + '" data-chain="' + esc(chain.id) + '">'
    + '<div class="t"><span class="badge st-' + esc(r.status) + '">' + esc(ST[r.status] || r.status) + '</span>' + esc(t) + chainBadge + '</div>'
    + '<div class="m">' + esc(r.model || "") + ' · ' + esc(prog) + ' · ' + durHtml + (tok ? " · " + esc(tok) : "") + (r.mode === "workspace-write" ? " · 可写" : " · 只读") + '</div>'
    + '<div class="acts">' + acts.join("") + toggle + '</div>'
    + histHtml
    + '</div>';
}

// 1.8 秒轮询每次都会 paint()。原来 renderCards() 无条件重写 cards.innerHTML，
// 数据一个字没变也把全部卡片节点拆了重建 —— 布局反复重算，页面就抖，滚动/悬停/选中的卡也跟着乱。
// 现在：先把「这次要画什么」拼成签名，跟上次一样就直接 return，一个 DOM 都不碰；
// 只有真的变了才动，而且尽量复用没变的卡片节点（只换变了的那张）。
let CARDS_SIG = "";
let CHAIN_OPEN = false;   // 链的「历次」展开状态（页面级，一个开关够用）
const CARD_SIGS = new Map();   // 单张卡：id -> 渲染签名
function cardSigOf(chain, html) {
  var r = chain.latest || {};
  return [chain.id, chain.size || 0, chainSignature(chain), r.id, r.status, r.steps || 0, r.maxSteps || 0, (r.usage && r.usage.total) || 0,
    r.started || 0, r.durationMs == null ? "" : r.durationMs, r.label || "", r.model || "", r.mode || "", SELECTED === r.id ? "1" : "0", html].join("\u0002");
}
/** 找到「包含 SELECTED 这条 run」的那张卡：卡片 data-card 是链里最新那条的 id，
 *  旧 run 只有 data-hist 行里有它的 id。找不到就返回 null。 */
function cardForSelected(box) {
  if (!SELECTED) return null;
  var direct = box.querySelector('[data-card="' + SELECTED + '"]');
  if (direct) return direct;
  var row = box.querySelector('[data-hist="' + SELECTED + '"]');
  if (row) return row.closest(".card");
  return null;
}
function renderCards() {
  var runs = (STATE && STATE.runs) || [];
  // 先按 resume 指针归成一串串的链（防环 / 缺父当根 / 孤儿独立一串，旧记录不丢）
  var chains = filterChains(groupRunsByResume(runs), FILTER);

  var box = $("cards");
  // 先把要渲染的内容都算出来（不碰 DOM）
  var want = chains.map(function (ch) { return { id: ch.id, html: cardHtml(ch) }; });
  want.forEach(function (w) { w.sig = cardSigOf(chains.find(function (c) { return c.id === w.id; }), w.html); });
  var sig = [FILTER, SELECTED || "", CHAIN_OPEN ? "1" : "0", want.map(function (w) { return w.id + ":" + w.sig; }).join("~")].join("\u0003");
  if (sig === CARDS_SIG) {
    // 没变：卡片区一个 DOM 都不碰。但过程框可能是刚被 selectCard 新建/还没挂进卡片的，
    // 这里只做「挂到选中的那张卡」这一件事（不重建任何卡片）。
    if (procBox) {
      var card0 = cardForSelected(box);
      if (card0) { if (procBox.parentNode !== card0) card0.appendChild(procBox); procBox.hidden = false; }
      else if (procBox.parentNode) { procBox.hidden = true; }
    }
    return;
  }
  CARDS_SIG = sig;

  // 真变了：尽量复用节点 —— 内容没变的卡直接把原节点搬过去，只有变了的才新建
  var old = new Map();
  Array.prototype.forEach.call(box.children, function (el) { var id = el.getAttribute && el.getAttribute("data-card"); if (id) old.set(id, el); });
  if (procBox && procBox.parentNode) procBox.parentNode.removeChild(procBox);   // 过程框是常驻节点，先摘下来免得被一起清掉

  var nodes = want.map(function (w) {
    var prev = old.get(w.id);
    if (prev && CARD_SIGS.get(w.id) === w.sig) return prev;          // 内容没变 → 复用原节点
    var tpl = document.createElement("template");
    tpl.innerHTML = w.html;
    return tpl.content.firstElementChild;
  });
  box.replaceChildren(...nodes);
  CARD_SIGS.clear();
  want.forEach(function (w) { CARD_SIGS.set(w.id, w.sig); });
  $("cards-empty").style.display = chains.length ? "none" : "";

  // 过程框挂回选中的卡片；滚动位置不受影响（节点没重建，只是换了父节点）
  if (procBox) {
    var card1 = cardForSelected(box);
    if (card1) { card1.appendChild(procBox); procBox.hidden = false; }
    else { procBox.hidden = true; }
  }
}

// 跑着的卡片用时：每 1 秒原地改文本节点（不重建卡片、不动签名）
function tickElapsed() {
  document.querySelectorAll("#cards [data-since]").forEach((el) => {
    const started = Number(el.getAttribute("data-since")) || 0;
    const text = started ? fmtMs(Date.now() - started) : "—";
    if (el.textContent !== text) el.textContent = text;
  });
}
function paint(j) { STATE = j; renderStats(); renderCards(); tickElapsed(); }

// 用户有没有手动改过「试一句」的模型/模式/步数；改过就不再被 1.8 秒轮询拨回默认
let RUN_FORM_TOUCHED = false;
let MODEL_LIST_SIG = "";
function fillRunModels(force) {
  if (!STATE) return;
  const sig = (STATE.models || []).map((m) => m.id).join("|") + "#" + (STATE.config.defaultModel || "");
  if (!force && sig === MODEL_LIST_SIG) return;   // 列表没变就不重建（重建会把用户选的值冲掉）
  MODEL_LIST_SIG = sig;
  const sel = $("q-model");
  const keep = sel.value;
  fillModels(sel, STATE.config);
  if (RUN_FORM_TOUCHED && keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
}
async function load() {
  try { paint(await post("/state", {})); } catch (e) { /* 下次再试 */ }
  if (!STATE || !STATE.config) return;
  fillRunModels(false);
  if (!RUN_FORM_TOUCHED) {
    if (!$("q-steps").value) $("q-steps").value = STATE.config.maxSteps;
  }
  showModelNote();
  if (DEEP_RUN && !DEEP_DONE && STATE && STATE.runs && STATE.runs.some((r) => r.id === DEEP_RUN)) {
    DEEP_DONE = true;
    showDeepBanner();
    if (!$("cards").querySelector('[data-card="' + DEEP_RUN + '"]')) CHAIN_OPEN = true;
    selectCard(DEEP_RUN);
    const card = cardForSelected($("cards"));
    if (card && card.scrollIntoView) card.scrollIntoView({ block: "center" });
  } else if (DEEP_RUN && !DEEP_DONE) {
    showDeepBanner();
  }
}
let MODEL_NOTE_SIG = "";
function showModelNote() {
  const el = $("q-model-note");
  if (!el || !STATE) return;
  const sel = $("q-model").value;
  const def = STATE.config.defaultModel || "";
  const meta = (STATE.models || []).find((m) => m.id === sel);
  const label = sel === "doubao" ? "豆包（桌面端 CDP）" : (meta ? (meta.name + "（" + sel + "）") : sel);
  const isDef = def ? sel === def : false;
  const html = "本次用：<b>" + esc(label) + "</b>" + (isDef ? "（= 设置里的默认模型）" : (def ? "（临时选的；点「确认」可存成默认模型）" : "（还没设默认模型，这是自动挑的）"));
  if (html === MODEL_NOTE_SIG) return;   // 1.8s 轮询别重复写同一个 innerHTML
  MODEL_NOTE_SIG = html;
  el.innerHTML = html;
}
/** 把当前选的模型存成默认模型（走设置接口，只改 defaultModel，不动其它字段） */
async function confirmRunModel() {
  const sel = $("q-model").value;
  if (!sel) return;
  $("q-model-ok").disabled = true;
  try {
    const j = await post("/settings", { defaultModel: sel });
    if (j.ok) { RUN_FORM_TOUCHED = false; await load(); $("q-model-note").innerHTML = "已把 <b>" + esc(sel) + "</b> 存成默认模型。"; }
    else $("q-model-note").textContent = "保存失败：" + ((j.errors || []).join("；") || j.error || "未知");
  } catch (e) { $("q-model-note").textContent = "保存失败：" + e.message; }
  finally { $("q-model-ok").disabled = false; }
}
function fillModels(select, cfg) {
  if (!STATE) return;
  const opts = (STATE.models || []).map((m) => '<option value="' + esc(m.id) + '">' + esc(m.name) + ' (' + esc(m.id) + ')</option>');
  opts.push('<option value="doubao">豆包（桌面端 CDP）</option>');
  select.innerHTML = opts.join("");
  if (cfg && cfg.defaultModel) select.value = cfg.defaultModel;
  else if (select.options.length) select.selectedIndex = 0;
}

syncWlLinks();
// 运行页控件
$("q-model").addEventListener("change", () => { RUN_FORM_TOUCHED = true; showModelNote(); });
$("q-mode").addEventListener("change", () => { RUN_FORM_TOUCHED = true; });
$("q-steps").addEventListener("input", () => { RUN_FORM_TOUCHED = true; });
$("q-model-ok").onclick = () => { void confirmRunModel(); };
// 「打开模型服务 →」「← 回到对话」都是普通 <a href="/#models|/#chat" target="_top">。
// 目标用的是 WL 控制台的绝对 hash 路由，不会像相对 #models 那样被解析成插件页自己的 URL。
// 不写 JS 去碰宿主页面。
// 深链：/plugins/buddy-credits/subagent/?run=<id> —— 主对话气泡里「查看子代理过程 →」点进来就是这里
let DEEP_RUN = "";
try { DEEP_RUN = (new URLSearchParams(location.search).get("run") || "").trim(); } catch { DEEP_RUN = ""; }
if (DEEP_RUN && !/^sa-\\d{8}-\\d{6}-[a-z0-9]{2,8}$/.test(DEEP_RUN)) DEEP_RUN = "";
let DEEP_DONE = false;
function showDeepBanner() {
  const el = $("deep-banner");
  if (!el) return;
  if (!DEEP_RUN) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = '正在看 <b>' + esc(DEEP_RUN) + '</b> 的过程（从对话点过来的）。<a class=\"linkbtn\" href=\"' + WL_HOME + '#chat\" target=\"_top\">← 回到对话</a>';
}
// 续跑：点卡片上的「续跑」→ 记下要接的那条 id，页面上出现独立的续跑条 + 单独按钮「继续这一串」；
// 主按钮「创建新的子代理」永远是全新上下文，不看这里。两者是分开的动作。
let RESUME_FROM = "";
let RESUME_STASH = "";      // 点续跑时暂时收起来的输入框旧文字（取消续跑/切回新建时还原）
function showResumeBanner() {
  const el = $("q-resume");
  if (!el) return;
  if (!RESUME_FROM) { el.hidden = true; el.innerHTML = ""; return; }
  el.hidden = false;
  el.innerHTML = '别人：接着 <b>' + esc(RESUME_FROM) + '</b> 的对话历史（同一个代理接着聊）。'
    + ' <button type="button" id="q-resume-go" class="primary" title="接着 ' + esc(RESUME_FROM) + ' 继续，不是新开">继续这一串（接着 ' + esc(String(RESUME_FROM).slice(-6)) + '）</button>'
    + ' <button type="button" id="q-resume-clear">取消续跑</button>';
  const go = $("q-resume-go");
  if (go) go.onclick = () => { void submitRun({ resumeFrom: RESUME_FROM }); };
  const btn = $("q-resume-clear");
  if (btn) btn.onclick = () => { RESUME_FROM = ""; showResumeBanner(); $("q-task").placeholder = "例如：读 E:\\whalelife-main\\README.md，用三句话总结"; };
}
// 切回全新上下文时给一句提示（用户之前点过续跑、现在决定新建）
function showNewNote(text) {
  const el = $("q-new-note");
  if (!el) return;
  if (!text) { el.hidden = true; el.textContent = ""; return; }
  el.hidden = false; el.textContent = text;
}
/** 提交一次运行。resumeFrom 为空 = 全新上下文（创建新子代理）；有值 = 接着那条续跑。 */
async function submitRun(opts) {
  const resumeFrom = (opts && opts.resumeFrom) || "";
  const task = $("q-task").value.trim();
  if (!task && !resumeFrom) { $("q-msg").textContent = "新建子代理要先写任务说明"; return; }
  const body = {
    task, model: $("q-model").value, mode: $("q-mode").value,
    max_steps: Number($("q-steps").value) || undefined,
    ...(resumeFrom ? { resume: resumeFrom } : {}),
  };
  $("q-go").disabled = true;
  const rgo = $("q-resume-go"); if (rgo) rgo.disabled = true;
  $("q-msg").textContent = resumeFrom ? ("接着 " + String(resumeFrom).slice(-6) + " 续跑，已提交…") : "新建子代理，已提交…";
  try {
    const j = await post("/run", body);
    if (!j.ok) { $("q-msg").textContent = "失败：" + (j.error || "未知"); return; }
    $("q-msg").textContent = (j.resume ? ("续跑 " + j.id + "（接着 " + j.resume + "）") : ("新建 " + j.id)) + "（" + j.model + "）";
    RESUME_FROM = "";
    RESUME_STASH = "";
    showResumeBanner();
    showNewNote("");
    SELECTED = j.id;
    await load();
    $("q-proc").hidden = false;
    watchProc(j.id, $("q-proc"), () => load());
  } catch (e) { $("q-msg").textContent = "失败：" + e.message; }
  finally { $("q-go").disabled = false; const r2 = $("q-resume-go"); if (r2) r2.disabled = false; }
}
// 主按钮：永远是全新上下文（果断清掉之前点过的续跑选择，别静默续跑）
$("q-go").onclick = () => {
  const dropped = RESUME_FROM;
  RESUME_FROM = "";
  if (RESUME_STASH !== "" && $("q-task").value === "") $("q-task").value = RESUME_STASH;
  RESUME_STASH = "";
  showResumeBanner();
  showNewNote(dropped ? ("已切回全新上下文（之前选的续跑 " + String(dropped).slice(-6) + " 已取消）") : "");
  $("q-task").placeholder = "例如：读 E:\\whalelife-main\\README.md，用三句话总结";
  void submitRun({});
};

$("filters").onclick = (ev) => {
  const b = ev.target.closest("button[data-f]");
  if (b) { FILTER = b.dataset.f; document.querySelectorAll("#filters button[data-f]").forEach((x) => x.classList.toggle("on", x === b)); renderCards(); return; }
  if (ev.target.id === "clear-done") {
    post("/clear-finished", {}).then(() => { clearProc(); return load(); }).catch(() => {});
    return;
  }
};
$("cards").onclick = async (ev) => {
  const stop = ev.target.closest("button[data-stop]");
  if (stop) { stop.disabled = true; await post("/stop", { id: stop.dataset.stop }).catch(() => {}); await load(); return; }
  const blocked = ev.target.closest("button[data-resume-blocked]");
  if (blocked) { $("q-msg").textContent = "续跑不了：" + (blocked.dataset.resumeBlocked || ""); return; }
  const res = ev.target.closest("button[data-resume]");
  if (res) {
    // 续跑时输入框里上次剩下的字会自动清掉（先存起来，取消续跑能还原）——
    // 不然每次点续跑都得先手动删一遍旧文字。
    if (!RESUME_FROM) RESUME_STASH = $("q-task").value;
    $("q-task").value = "";
    RESUME_FROM = res.dataset.resume;
    showResumeBanner();
    $("q-task").focus();
    $("q-task").placeholder = "接着这一串继续做点什么（可以留空，直接点上面「继续这一串」）";
    return;
  }
  const chBtn = ev.target.closest("button[data-chain]");
  if (chBtn) { CHAIN_OPEN = !CHAIN_OPEN; renderCards(); return; }
  const del = ev.target.closest("button[data-del]");
  if (del) {
    if (!confirm("删掉这条运行记录（含过程轨迹与对话历史，删了就不能再续跑它）？")) return;
    del.disabled = true;
    const goneId = del.dataset.del;
    const wasWatching = SELECTED === goneId;
    await post("/delete", { id: goneId }).catch(() => {});
    if (wasWatching) clearProc();     // 删的就是正在看的那条 → 过程区一起清，别留着死的事件
    await load(); return;
    await load(); return;
  }
  const open = ev.target.closest("button[data-open]");
  if (open) { selectCard(open.dataset.open); return; }
  const card = ev.target.closest(".card");
  if (card) selectCard(card.dataset.card);
};
/** 把「过程」区整套清掉：停轮询、收起卡片过程框（连内容一起清）、清空表单里的 #q-proc、取消选中。
 *  清空已完成 / 删掉正在看的那条之后用它，别让过期的事件还挂在页面上。 */
function clearProc() {
  if (PROC_TIMER) { clearInterval(PROC_TIMER); PROC_TIMER = null; }
  if (procBox) { procBox.hidden = true; procBox.innerHTML = ""; if (procBox.parentNode) procBox.parentNode.removeChild(procBox); }
  var qp = $("q-proc");
  if (qp) { qp.hidden = true; qp.innerHTML = ""; }
  SELECTED = null;
}
function ensureProcBox() {
  if (!procBox) { procBox = document.createElement("div"); procBox.className = "proc"; procBox.id = "card-proc"; }
  return procBox;
}
function selectCard(id) {
  // 链里的旧 run 也能点开看过程：卡片上的 data-card 是链里最新那条的 id，
  // 过程框挂在「包含 id 的那张卡」上。这里 SELECTED 存被点的那条 run 的 id。
  if (SELECTED === id) {
    SELECTED = null;
    if (PROC_TIMER) { clearInterval(PROC_TIMER); PROC_TIMER = null; }
    if (procBox) procBox.hidden = true;
    renderCards();
    return;
  }
  SELECTED = id;
  // 点的是链里旧 run（页面还没有哪张卡的 data-card 是它）→ 自动把「历次」摊开，过程框才有地方挂
  if (!CHAIN_OPEN && !$("cards").querySelector('[data-card="' + id + '"]')) CHAIN_OPEN = true;
  renderCards();                       // 里面已经把 procBox 挂回这张卡了
  const box = ensureProcBox();
  watchProc(id, box, null);
}
const EV_LABEL = { step: "模型", tool: "工具", created: "创建", start: "开始", end: "结束", error: "错误", step_error: "模型出错", interrupted: "中断", queued_done: "排队结束", abort: "中止", fallback: "回退" };
function renderEvents(events) {
  return events.map((e) => {
    const time = new Date(e.at || Date.now()).toLocaleTimeString();
    if (e.type === "step") {
      const calls = (e.calls || []).map((c) => '<span class="pill">' + esc(c.name) + '</span>').join("");
      return '<div class="ev"><div class="hd">[' + time + '] 第 ' + esc(e.step) + ' 步 · ' + esc(e.ms != null ? fmtMs(e.ms) : "") + (e.finish ? " · " + esc(e.finish) : "") + '</div>'
        + (e.text ? '<div>' + esc(e.text) + '</div>' : "")
        + (calls ? '<div class="args">调用：' + calls + '</div>' : "") + '</div>';
    }
    if (e.type === "tool") {
      return '<div class="ev' + (e.ok ? "" : " err") + '"><div class="hd">[' + time + '] 工具 ' + esc(e.name) + ' · ' + (e.ok ? "ok" : "失败") + ' · ' + esc(fmtMs(e.ms)) + '</div>'
        + '<div class="args">参数：' + esc(e.args || "") + '</div>'
        + '<div class="args">结果：' + esc(e.result || "") + (e.truncated ? "（已截断）" : "") + '</div></div>';
    }
    if (e.type === "end") {
      return '<div class="ev"><div class="hd">[' + time + '] 结束：' + esc(ST[e.status] || e.status) + (e.ms != null ? " · " + esc(fmtMs(e.ms)) : "") + (e.steps != null ? " · " + esc(e.steps) + " 步" : "") + '</div></div>';
    }
    if (e.type === "error") return '<div class="ev err"><div class="hd">[' + time + '] 错误：' + esc(e.note || e.error || "") + '</div></div>';
    return '<div class="ev"><div class="hd">[' + time + '] ' + esc(EV_LABEL[e.type] || e.type) + (e.note ? "：" + esc(e.note) : "") + (e.task ? "：" + esc(e.task) : "") + (e.model ? " · " + esc(e.model) : "") + '</div></div>';
  }).join("");
}
async function watchProc(id, box, onDone) {
  if (PROC_TIMER) { clearInterval(PROC_TIMER); PROC_TIMER = null; }
  let offset = 0;
  const buf = [];
  let syncKey = "";     // 上次渲染的 (事件数 + 最后一条时间)：没变就不重写 innerHTML
  const tick = async () => {
    try {
      const r = await post("/events", { id, offset, limit: 200 });
      if (!r.ok) return;
      if (Array.isArray(r.events) && r.events.length) { buf.push(...r.events); offset = r.next; }
      const last = buf.length ? (buf[buf.length - 1].at || 0) : 0;
      const key = buf.length + ":" + last;
      if (key !== syncKey) {
        syncKey = key;
        const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40;   // 原本贴底就继续贴底
        const keep = box.scrollTop;
        box.innerHTML = renderEvents(buf) || '<span class="tip">还没有事件</span>';
        box.scrollTop = stick ? box.scrollHeight : keep;
      }
      if (!r.active) { clearInterval(PROC_TIMER); PROC_TIMER = null; if (onDone) onDone(); }
    } catch (e) { /* 忽略单次失败 */ }
  };
  await tick();
  PROC_TIMER = setInterval(tick, 1400);
}

// 豆包
$("db-start").onclick = async () => {
  $("db-start").disabled = true; $("db-msg").textContent = "正在拉起豆包…";
  try {
    const j = await post("/doubao/start", {});
    $("db-msg").textContent = j.ok ? (j.already ? "豆包已经在跑了" : "已拉起（" + fmtMs(j.ms) + "）") : ("失败：" + (j.error || "") + (j.hint ? " —— " + j.hint : ""));
    await load();
  } catch (e) { $("db-msg").textContent = "失败：" + e.message; }
  finally { $("db-start").disabled = false; }
};
$("db-checkin").onclick = async () => {
  $("db-checkin").disabled = true; $("db-msg").textContent = "正在签到…";
  try {
    const j = await post("/doubao/checkin", { claim: true });
    $("db-msg").textContent = j.ok ? ("签到：" + (j.checked_in ? "已签" : "未签") + "，连续 " + (j.continuous_days || 0) + " 天，+" + (j.reward_amount || 0) + " 额度，累计 " + (j.total_points || 0)) : ("失败：" + (j.error || ""));
    await load();
  } catch (e) { $("db-msg").textContent = "失败：" + e.message; }
  finally { $("db-checkin").disabled = false; }
};

// 设置 · 工具面板（0.1.37）：清单来自 /state 的 tools.cards（含中文短名），页面只负责画 + 搜。
let TOOL_SEL = new Set();          // 当前勾了哪些（用户在页面上的临时状态）
let TOOL_Q = "";                   // 搜索词
let TOOL_CARDS = [];               // /state 给的 [{name,label,desc,group,write,selected,installed}]
let TOOL_GROUPS = [];              // [{id,title}]
let TOOL_COLLAPSED = new Set();    // 旧名保留给静态测试；0.1.37 起实现用 TOOL_OPEN
let TOOL_OPEN = new Set();         // 用户手动展开的组 id（默认全收起，刷新后记住）
const TOOL_OPEN_KEY = 'whalelife.subagent.toolGroupsOpen';
function loadToolOpen() {
  try {
    const arr = JSON.parse(localStorage.getItem(TOOL_OPEN_KEY) || '[]');
    TOOL_OPEN = new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []);
  } catch { TOOL_OPEN = new Set(); }
}
function saveToolOpen() {
  try { localStorage.setItem(TOOL_OPEN_KEY, JSON.stringify(Array.from(TOOL_OPEN))); } catch {}
}
function toolGroupTitle(id) {
  const g = (TOOL_GROUPS || []).find((x) => x.id === id);
  return g ? g.title : "其它";
}
function toolMatches(c, q) {
  if (!q) return true;
  const t = q.toLowerCase();
  return String(c.name || "").toLowerCase().includes(t)
    || String(c.label || "").toLowerCase().includes(t)
    || String(c.desc || "").toLowerCase().includes(t);
}
function renderTools() {
  var box = $('s-tools'); if (!box) return;
  var q = (TOOL_Q || '').trim().toLowerCase();
  var cards = (TOOL_CARDS || []).filter(function (c) { return toolMatches(c, q); });
  var total = (TOOL_CARDS || []).length;
  var selN = TOOL_SEL.size;
  var mode = ($('s-mode') && $('s-mode').value) || 'read-only';
  var readable = 0;
  TOOL_SEL.forEach(function (n) {
    var c = null; for (var i = 0; i < (TOOL_CARDS || []).length; i++) if (TOOL_CARDS[i].name === n) { c = TOOL_CARDS[i]; break; }
    if (!(c && c.write && mode !== 'workspace-write')) readable++;
  });
  var cnt = $('s-tools-count');
  if (cnt) cnt.innerHTML = '已选 <b>' + selN + '</b> / ' + total + (q ? ('（搜到 ' + cards.length + '）') : '');
  var note = $('s-tools-note');
  if (note) {
    if (!total) note.innerHTML = '宿主现在没有报告任何工具（插件都没装？）—— 子代理只能直接回答，没法调工具。';
    else if (mode === 'read-only') note.innerHTML = '只读模式：勾的 ' + selN + ' 个里真给模型的是 <b>' + readable + '</b> 个（写类会自动滤掉）。要能写就把上面「默认模式」改成可写。';
    else note.innerHTML = '可写（workspace-write）：勾的 <b>' + selN + '</b> 个全部给模型（' + total + ' 个可选）。';
  }
  if (!total) { box.innerHTML = '<div class="tw-empty">宿主没有可用工具。装/启用对应插件后再回来刷新。</div>'; return; }
  if (!cards.length) { box.innerHTML = '<div class="tw-empty">没有匹配「' + esc(q) + '」的工具。换个词，或点上面「清空」搜一下。</div>'; return; }
  var order = (TOOL_GROUPS || []).map(function (g) { return g.id; });
  var groups = [];
  cards.forEach(function (c) {
    var g = null; for (var i = 0; i < groups.length; i++) if (groups[i].id === c.group) { g = groups[i]; break; }
    if (!g) { g = { id: c.group, items: [] }; groups.push(g); }
    g.items.push(c);
  });
  groups.sort(function (x, y) {
    var ix = order.indexOf(x.id), iy = order.indexOf(y.id);
    return (ix < 0 ? 999 : ix) - (iy < 0 ? 999 : iy);
  });
  var parts = groups.map(function (g) {
    g.items.sort(function (x, y) {
      var d = Number(TOOL_SEL.has(y.name)) - Number(TOOL_SEL.has(x.name));
      return d || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0);
    });
    var items = g.items.map(function (c) {
      var on = TOOL_SEL.has(c.name);
      var cls = 'tw-it' + (on ? ' on' : '') + (c.write ? ' write' : '') + (c.installed === false ? ' off' : '');
      var tip = c.desc || (c.installed === false ? '宿主当前没有这个工具（可能插件没装/改名了）；留着不报错，只是不生效' : '');
      var html = '<label class="' + cls + '" title="' + esc(tip) + '">';
      html += '<input type="checkbox" data-tool value="' + esc(c.name) + '"' + (on ? ' checked' : '') + '>';
      html += '<span class="tw-n">' + esc(c.name) + '</span>';
      if (c.label) html += '<span class="tw-c">' + esc(c.label) + '</span>';
      html += '</label>';
      return html;
    }).join('');
    var closed = !q && !TOOL_OPEN.has(g.id);
    return '<div class="tw-g' + (closed ? ' closed' : '') + '" data-group="' + esc(g.id) + '"><h5 data-toggle-group="' + esc(g.id) + '" role="button" tabindex="0" aria-expanded="' + (closed ? 'false' : 'true') + '" title="点击展开或收起">' + esc(toolGroupTitle(g.id)) + ' · ' + g.items.length + '</h5>' +
      '<div class="tw-items">' + items + '</div></div>';
  }).join('');
  box.innerHTML = parts;
  Array.prototype.forEach.call(box.querySelectorAll('[data-toggle-group]'), function (el) {
    var toggle = function () {
      var id = el.getAttribute('data-toggle-group');
      if (!id) return;
      if (TOOL_OPEN.has(id)) TOOL_OPEN.delete(id); else TOOL_OPEN.add(id);
      saveToolOpen();
      renderTools();
    };
    el.onclick = toggle;
    el.onkeydown = function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } };
  });
  Array.prototype.forEach.call(box.querySelectorAll('[data-tool]'), function (el) {
    el.onchange = function () { if (el.checked) TOOL_SEL.add(el.value); else TOOL_SEL.delete(el.value); renderTools(); };
  });
}
function initToolPanel() {
  var t = (STATE && STATE.tools) || {};
  TOOL_CARDS = Array.isArray(t.cards) ? t.cards : [];
  TOOL_GROUPS = Array.isArray(t.groups) ? t.groups : [];
  if (!initToolPanel._loaded) { initToolPanel._loaded = true; loadToolOpen(); }
  TOOL_SEL = new Set(Array.isArray(t.selected) ? t.selected : (((STATE && STATE.config) || {}).allowedTools || []));
  var q = $('s-tool-q');
  if (q && !q._wired) { q._wired = true; q.oninput = function () { TOOL_Q = q.value; renderTools(); }; }
  var all = $('s-tools-all');
  if (all) all.onclick = function () { var qq = (TOOL_Q || '').trim().toLowerCase(); (TOOL_CARDS || []).filter(function (c) { return toolMatches(c, qq); }).forEach(function (c) { TOOL_SEL.add(c.name); }); renderTools(); };
  var none = $('s-tools-none');
  if (none) none.onclick = function () { var qq = (TOOL_Q || '').trim().toLowerCase(); if (qq) (TOOL_CARDS || []).filter(function (c) { return toolMatches(c, qq); }).forEach(function (c) { TOOL_SEL.delete(c.name); }); else TOOL_SEL.clear(); renderTools(); };
  var md = $('s-mode');
  if (md && !md._wired) { md._wired = true; md.onchange = function () { renderTools(); }; }
  renderTools();
}

function fillSettings() {
  if (!STATE || !STATE.config) return;
  const c = STATE.config;
  fillModels($("s-default"), c);
  const mc = $("s-models-count"); if (mc) mc.textContent = (STATE.models || []).length ? ("当前 WL 可用对话模型：" + (STATE.models || []).length + " 个") : "WL 模型服务里现在没有可调用的对话模型";
  $("s-fallback").value = (c.fallbackModels || []).join("\\n");
  $("s-steps").value = c.maxSteps; $("s-timeout").value = c.timeoutSec; $("s-out").value = c.maxOutputBytes;
  $("s-mode").value = c.defaultMode; $("s-conc").value = c.maxConcurrent; $("s-runs").value = c.maxRuns;
  $("s-roots").value = (c.allowedRoots || []).join("\\n");
  $("s-prompt").value = c.systemPrompt || "";
  $("s-wake-on-done").checked = c.wakeOnDone === true;
  $("s-wake-profile").value = c.wakeProfile || "";
  initToolPanel();
  const d = c.doubao || {};
  $("s-db-exe").value = d.exePath || ""; $("s-db-port").value = d.port || 9223;
  $("s-db-auto").checked = d.autoStart !== false; $("s-db-checkin").checked = d.autoCheckin === true;
  $("s-db-time").value = d.checkinTime || "08:00";
  MODEL_LIST_SIG = "";
  fillRunModels(true);
  if (!RUN_FORM_TOUCHED) { $("q-mode").value = c.defaultMode; $("q-steps").value = c.maxSteps; }
}
$("s-save").onclick = async () => {
  const tools = [...TOOL_SEL];
  const body = {
    defaultModel: $("s-default").value,
    fallbackModels: $("s-fallback").value.split(/[\\n,]/).map((s) => s.trim()).filter(Boolean),
    maxSteps: Number($("s-steps").value), timeoutSec: Number($("s-timeout").value), maxOutputBytes: Number($("s-out").value),
    defaultMode: $("s-mode").value, allowedRoots: $("s-roots").value.split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean),
    maxConcurrent: Number($("s-conc").value), maxRuns: Number($("s-runs").value),
    allowedTools: tools, systemPrompt: $("s-prompt").value,
    wakeOnDone: $("s-wake-on-done").checked, wakeProfile: $("s-wake-profile").value,
    doubao: { exePath: $("s-db-exe").value, port: Number($("s-db-port").value), autoStart: $("s-db-auto").checked, autoCheckin: $("s-db-checkin").checked, checkinTime: $("s-db-time").value },
  };
  $("s-save").disabled = true;
  try {
    const j = await post("/settings", body);
    if (j.ok) { $("s-msg").textContent = "已保存"; await load(); fillSettings(); }
    else $("s-msg").textContent = "保存失败：" + ((j.errors || []).join("；") || j.error || "未知");
  } catch (e) { $("s-msg").textContent = "保存失败：" + e.message; }
  finally { $("s-save").disabled = false; }
};
$("s-reset").onclick = async () => {
  if (!confirm("恢复默认设置（模型、步数、工具集、豆包路径都会回到默认）？")) return;
  try { const j = await post("/settings", { maxSteps: 12, timeoutSec: 300, maxOutputBytes: 16000, defaultMode: "read-only", maxConcurrent: 2, maxRuns: 50, allowedTools: DEFAULT_TOOLS, allowedRoots: [], fallbackModels: [], systemPrompt: "", wakeOnDone: false, wakeProfile: "", doubao: { exePath: "G:\\\\Doubao\\\\app\\\\Doubao.exe", port: 9223, autoStart: true, autoCheckin: false, checkinTime: "08:00" } });
    $("s-msg").textContent = j.ok ? "已恢复默认（默认模型保留）" : ("失败：" + ((j.errors || []).join("；") || j.error || ""));
    await load(); fillSettings();
  } catch (e) { $("s-msg").textContent = "失败：" + e.message; }
};

load().then(() => { fillSettings(); });
TIMER = setInterval(() => { load(); }, 1800);
// 跑着的卡片用时：每 1 秒原地改一次文本（只改 textContent，不重建卡片、不动签名）
setInterval(tickElapsed, 1000);
</script>
</body></html>`;
}