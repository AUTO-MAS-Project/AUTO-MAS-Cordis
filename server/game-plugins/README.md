# 外部游戏脚本执行器

每个执行器通过 Cordis 注册自己的配置字段和运行入口。用户先安装并配置对应的上游脚本，然后由 Cordis 定时发起运行、记录输出和处理取消。Windows 桌面执行器要求保留对应脚本的有效图形桌面会话。运行前应关闭与此任务共用安装目录或设备的上游进程。MAA CLI、BAAH 和 BetterGI 的账号字段支持选择上游配置，M9A 和 MSS 的账号字段支持专项任务选项，三月七支持选择它已配置的 UID。

| 执行器 | 支持的上游入口 | 配置和运行要求 |
| --- | --- | --- |
| 明日方舟 · maa-cli | `maa run <任务> --batch [--profile <配置>]` | 单独安装官方 maa-cli 和 MaaCore。任务和设备配置使用 maa-cli 的文件格式，账号可覆盖任务和配置名。需要交互输入的任务应具有可用于批处理的默认值。 [任务运行](https://docs.maa.plus/zh-cn/manual/cli/usage.html) · [批处理与 Profiles](https://github.com/MaaAssistantArknights/maa-cli/blob/main/crates/maa-cli/docs/en-US/config.md) |
| 蔚蓝档案 · BAAH | `BAAH.exe <配置名>.json` | 在 BAAH 设置模拟器、任务和完成后自动关闭程序。Cordis 校验 `BAAH_CONFIGS` 中存在所选文件，并根据本次日志里的上游完成标记结算。 [BAAH 项目](https://github.com/BlueArchiveArisHelper/BAAH) · [上游运行实现](https://github.com/BlueArchiveArisHelper/BAAH/blob/main/BAAH.py) |
| 原神 · BetterGI | `BetterGI.exe startOneDragon <配置名>` | 使用支持命名配置的版本（0.45.3 以上），在 BetterGI 建好一条龙配置，并设置完成后退出 BetterGI。Cordis 校验所选配置存在，以免上游回退到其他配置。 [BetterGI 命令行文档](https://www.bettergi.com/feats/command/introduce.html) |
| 鸣潮 · OK-WW | `python main.py -t DailyTask -e` | 使用支持任务名称的 OK-WW 源码和已安装依赖的 Windows Python 环境。任务与游戏路径在 OK-WW 设置。 [OK-WW 官方命令行文档](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/docs/en/index.md#command-line-arguments) |
| 异环 · OK-NTE | `ok-nte.exe -t 2 -e` | 使用目录下含 `_internal` 的独立本体。编号取自 AUTO-MAS 的 OK-NTE 入口映射与日常设置。 [固定日常入口映射](https://github.com/AUTO-MAS-Project/AUTO-MAS/blob/d115f788ec1d046664485608db1f1776b30b57c1/app/task/OkNte/tools/arguments.py) · [独立发行本体布局](https://github.com/AUTO-MAS-Project/AUTO-MAS/blob/d115f788ec1d046664485608db1f1776b30b57c1/app/task/OkNte/tools/runtime.py) |
| 无限暖暖 · 奇想盒 | `python-embedded/python.exe -s -m whimbox.main startOneDragon` | 使用奇想盒 Windows 安装版，执行进程继承管理员权限。上游配置决定使用的账号和任务。 [奇想盒入口](https://github.com/nikkigallery/Whimbox/blob/main/whimbox/main.py) · [日志实现](https://github.com/nikkigallery/Whimbox/blob/main/whimbox/common/logger.py) |
| 重返未来：1999 · M9A | 共用 MaaFramework Node SDK | 使用项目名为 `m9a` 的 ProjectInterface V2。账号计划可覆盖任务列表，切号字段仅用于官服。脚本支持时自动安排启停，仅 PC 端使用时需要先打开游戏。 [M9A 接口](https://github.com/MAA1999/M9A/blob/main/interface.json) · [原生切号任务](https://github.com/MAA1999/M9A/blob/main/tasks/SwitchAccount.json) |
| 星塔旅人 · MSS | 共用 MaaFramework Node SDK | 使用 `MaaStellaSora` 项目或连字符后缀的衍生项目，连接已打开的 Win32 游戏窗口。账号计划可覆盖任务列表，关卡覆盖使用上游悬赏试炼的实际选项值。已选活动任务排在试炼前，爬塔排在最后。 [MSS 接口](https://github.com/MaaStellaSora/MaaStellaSora/blob/main/assets/interface.json) · [悬赏试炼任务](https://github.com/MaaStellaSora/MaaStellaSora/blob/main/assets/interface/tasks/fight.json) |
| 崩坏：星穹铁道 · 三月七 | `m7a.exe <任务> --after-finish None --non-interactive --json` | 使用支持 `--status` 的 Windows 发行版。上游完成首次使用确认，且任务无需交互式 UAC。使用三月七现有的任务和账号配置，采用上游运行结果和退出码。此入口覆盖单引擎运行。 [三月七 CLI 文档](https://m7a.top/assets/agent/skills/march7th-assistant/SKILL.md) |

本批入口保留原生任务配置的所有权。游戏登录、模拟器启停、上游产品更新、原生配置覆写、按日期选择关卡和单步任务统计仍需分别迁移。M9A 的关闭游戏由选定控制器支持的上游任务完成，前序运行失败时按共享执行器的失败规则结束。MSS 保留用户明确选择的活动任务，活动日历插队和个人版灾变防线状态仍待移植。SRC 源码运行的是持续调度器，其旧适配通过私有配置和独立登录流程实现无人值守。 [StarRailCopilot 的进程入口](https://github.com/LmeSzinc/StarRailCopilot/blob/master/src.py#L460-L464)
