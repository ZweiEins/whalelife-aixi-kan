# 子代理（buddy-credits/subagent）的来源说明

本插件是「WorkBuddy 积分」（`buddy-credits`）父插件的子插件，由艾汐（ZweiEins）与协助者勘在 WhaleLife 上编写，不是 WhaleLife 官方组件。

- 基于 WhaleLife 公开插件接口（`web`、`tools`、`models`、`llm`）开发；
- 交付/反代/后台运行部分借鉴了同作者维护的「WorkBuddy 积分」插件的经验；
- 豆包桌面端 CDP 桥（问答、签到接口）来自本机 `doubao-bridge.mjs` 与 2026-12-26 的笔记，重写为插件内的 `lib/doubao.mjs`；
- **可选依赖**「手（hands）」插件是 SSSSmallSlimeSmile 的社区作品（<https://github.com/SSSSmallSlimeSmile/whalelife-plugin-hands>），AGPL-3.0-only，我们实测版本 v0.2.12；本插件**不改它的代码**、**不声称它是自己的**、**也不把它打进本插件的发行包**，不代表其作者为本插件背书。要用子代理读写文件/跑命令，请自行安装 hands（当前社区商店还没收录，从作者仓库的 Release 取）。

修改和再分发请保留版权声明、许可证、本来源说明与仓库地址；并如实说明自己的修改。