# 咕咕

一个用 Obsidian 打开的个人管理库：看清自己 → 定方向 → 拆成最短路径 → 执行 → 记录 → 复盘。所有数据都是 Markdown 文件。

## 怎么开始
1. 在电脑上装一个 AI 命令行并登录：Claude Code、Codex CLI 或 Antigravity CLI（`agy`，不支持中国大陆）任选一个（装法见各自官网；插件设置里选用哪个）。主页上的 AI 按钮都靠它，只记录不用装。
2. 用 Obsidian 打开这个文件夹，信任库里预装的「咕咕」插件。
3. 在主页「开始」卡点「开始」，弹窗一步步带你：看示例库、检查 AI 登录、导入旧材料、连苹果日历、答几道题建出第一个小项目。想先看成品，点侧栏底部的「指南」。
4. 之后每天在主页记录、签到、整理、回答追问。

## 目录
- `我的/`：你写的原件。`收件箱/`、`日记/`、`想法/`、`笔记/`、`附件/`、`资料/`、`作品/`、`问答/`。
- `整理/`：AI 帮你整理的结果，按编号模块分层：方向、执行、记录、复盘。总目录在 `整理/索引.md`。
- `系统/`：技能（含模板）和术语表（`系统/GLOSSARY.md`）。外部 AI 用的命令行在 `.lifesystem/cli.mjs`，由插件维护。

## 怎么更新
插件和模板一起更新，共用一个版本号。只在电脑上更新，手机同步后重开 Obsidian 生效。
1. 先等 iCloud 或你用的同步工具同步完，关掉手机和平板上的 Obsidian。
2. 有新版时，主页右上角会出现「有更新」；也可以在「设置 → 咕咕」里点「检查更新」。没查成、连不上 GitHub 时，到 https://github.com/otyswkydo/gugu-obsidian/releases/latest 下载 `gugu-vX-zh.zip`，在「从本地包更新…」那行点「选择文件」选它。
3. 看完更新说明，点「更新」。更新会自动完成，不用再操作。
4. 你改过的技能、规则文件不会被直接覆盖：和新版改的不是同一处，就把两边的改动合在一起；改到同一处的会列出来，可以「改用新版」或「交给 AI 合并」，不处理就保留你的版本。
5. 更新出问题时，在设置里「回退到 X.Y.Z」那行点「回退」，撤销最近一次更新。

`我的/`、`整理/` 里你的内容不在更新范围内。大版本可能挪动文件夹或改属性名，更新说明里会写明，你的文件会自动挪好。

## 备份和回退
AI 改坏了文件想退回去：
- 库不在 iCloud 里、你会用 Git 的，装社区插件 Obsidian Git，设成每 10 分钟自动提交一次。
- 库在 iCloud 里的，库本身不要加 Git（iCloud 同步 `.git` 容易出错）；流程台写了 `产物目录:` 的库外文件夹，可以单独用 Git。
- Obsidian 自带的「文件恢复」核心插件会给在 Obsidian 里改过的笔记留快照，打开即可。

## 给 AI 的入口
`AGENTS.md`：按任务直达该读的文件。

## 需要
Node.js 20+。官方支持 macOS 和 iOS/iPadOS。

## 手机和 iPad
- 打开新库：Obsidian 左上角打开库列表，选这个库（和电脑上同一个 iCloud 文件夹；解压发布包后把整个文件夹放进 iCloud 里的 Obsidian 文件夹）。
- 主屏幕放一个「今天」图标：打开「快捷指令」，新建一个「打开 URL」动作，地址写 `obsidian://open?vault=<库名>`，点分享 →「添加到主屏幕」。点它直接打开主页的今天；点 Obsidian 本身的图标打开的是当天日记。
- 插件三台设备都装，设置跟着库同步。手机上点 AI 按钮只是写一个请求到 `整理/待 AI/`，等电脑打开主页时处理。

## 量表出处与许可

两份量表均为自译，无中文常模。

### TwIVI

Sandy, C. J., Gosling, S. D., Schwartz, S. H., & Koelkebeck, T. (2017). The Development and Validation of Brief and Ultrabrief Measures of Values. Journal of Personality Assessment, 99(4), 435–455.（网络首发 2016）

Twenty Item Values Inventory（20 题，6 级；题序和计分键照作者计分表：遵从 1、11，传统 2、12，关爱 3、13，普世 4、14，自主 5、15，刺激 6、16，享乐 7、17，成就 8、18，权力 9、19，安全 10、20）

论文：https://doi.org/10.1080/00223891.2016.1231115

> WANT TO USE THE TIVI or TwIVI? GO AHEAD. ANYONE CAN USE IT FOR ANY PURPOSE. NO NEED TO ASK ME FOR PERMISSION.

授权出处：https://gosling.psy.utexas.edu/two-short-measures-of-values-tivi-and-twivi/

### FS

Diener, E., Wirtz, D., Tov, W., Kim-Prieto, C., Choi, D., Oishi, S., & Biswas-Diener, R. (2010). New Well-being Measures: Short Scales to Assess Flourishing and Positive and Negative Feelings. Social Indicators Research, 97, 143–156.

Flourishing Scale（FS），8 题，7 级

论文：https://doi.org/10.1007/s11205-009-9493-y

> The Satisfaction With Life Scale (SWLS) is in public domain, and may be used if proper citation is given. Although copyrighted, the Scale of Positive and Negative Experience (SPANE) and Flourishing Scale (FS) may be used as long as proper credit is given. Permission is not needed to employ the scales and requests to use the scales will not be answered on an individual basis because permission is granted here. Feel free to translate the FS into other languages.

授权出处：https://labs.psychology.illinois.edu/~ediener/scales.html、https://labs.psychology.illinois.edu/~ediener/FS.html
