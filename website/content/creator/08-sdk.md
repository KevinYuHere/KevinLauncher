# 用扩展做游玩回顾、HUD 指标和游戏适配

「游玩回顾」用一个普通第三方包把四项能力串起来。它为现有游戏显示游玩回顾，还附了一份虚构游戏「星港漫游」的适配，方便你照着改。示例要求 **3.1.4-beta.2 或更高版本**。公开的 3.1.3 可以使用「专注时钟」等旧示例。[下载游玩回顾](../assets/downloads/examples/studio.playdesk.kltheme) · [查看清单](../assets/downloads/examples/studio.playdesk/manifest.json)

从 GitHub 的 `main` 分支运行开发版时，在「扩展管理」点「预览本地开发目录」，选择 `theme-sdk/examples/studio.playdesk`，就能用当前源码试这个示例。

## 做一张有真实数据的主页卡片

在「高级功能 → 扩展管理」导入示例，选一款已经记录时长、设好截图目录的游戏。游戏结束后，回到主页就能看到刚才玩了多久、这一局有几张截图。「看这次截图」打开按游玩时段筛选的图库。如果游戏还在运行，打开的是正在玩的一局。换到另一个应用，主页回顾和已记录场次跟着切换。[回顾卡片源码](../assets/downloads/examples/studio.playdesk/modules/recap.json)

在模块的 `host` 中给要读的数据起名。例如 `"lastPlay": "game.lastSessionMs"` 表示用 `lastPlay` 读取最近一次已结束的游玩时长，再让 `value` 元素以 `bind: "lastPlay"` 显示它。时长以毫秒计，`format: "duration"` 可以把它显示成时间。扩展只能读取协议列出的摘要。图片由启动器的图库打开，卡片收不到文件路径或图片内容。

| 作者想显示什么 | 可以绑定的字段 |
| --- | --- |
| 当前应用名称 | `app.name` |
| 累计时长、本周时长、本次时长、上次时长 | `playtime.totalMs`、`playtime.weekMs`、`playtime.sessionMs`、`game.lastSessionMs` |
| 正式更新、预下载进度 | `update.percent`、`preDownload.percent` |
| 图库张数、本局截图数、刚结束一局的截图数 | `gallery.count`、`gallery.sessionCount`、`gallery.lastSessionCount` |
| 游戏结束、图库发现新图的时间 | `game.endedAt`、`gallery.addedAt` |

图库按文件修改时间判断哪些图片落在本局起止时间里。从别处复制过来的图片可能保留旧时间。图库最多统计最近 3000 张。「上次游玩」指本次打开启动器后最近结束的一局，已记录场次则会保存在该应用的模块数据里。

示例也声明了 `floating`。在「模块管理 → 游玩回顾」打开悬浮窗，再到主窗口切换游戏，原悬浮窗仍显示原游戏的回顾。在另一款游戏下重新打开这个模块，浮窗就会改看新的游戏。

## 游戏结束时累计场次

示例的 `state` 从零开始记录场次。下面是模块里的两项声明。结束一局后，宿主给该应用的 `runs` 加一。扩展还可以订阅 `gallery.added`，每次发现一批新图触发一次。首次读取已有图片时只建立基线。事件可以递增、切换或重置本模块的状态。

```json
{
  "state": { "runs": 0 },
  "events": { "game.ended": { "type": "increment", "key": "runs" } }
}
```

## 让用户把同一个值放进 HUD

在模块的 `hudMetrics` 中写入 `{ "id": "sessions", "label": "已记录场次", "bind": "runs" }`，随后到当前应用的「KEVIN HUD → 指标」选中它，拖到你想要的位置。换另一种皮肤后仍可显示这一项。想显示宿主的游玩时长，可把 `bind` 换成模块声明的时长别名，并写上 `"format": "duration"`。[包含指标声明的模块](../assets/downloads/examples/studio.playdesk/modules/recap.json)

示例还附了一项「本周目标」。它从本地时间周一零点开始算，目标为十小时。累计玩到七小时十二分钟，HUD 会显示 **72%**。把下面的 `max` 换成其他毫秒数即可改目标，也可以填本模块中数值状态的名字，让用户调整它。达到目标后显示 100%。

```json
{ "id": "weekly", "label": "本周目标", "bind": "week", "format": "percent", "max": 36000000 }
```

## 让游戏栏、启动按钮和 HUD 用同一套动效

点选示例外观，展开游戏栏，再把鼠标移到启动按钮上。在 HUD 的皮肤选择框中另选「游玩回顾 · 信号码雨」即可看信息条的效果。把当前应用的主题色换成红色，再换成蓝色，可以直观看到配色跟随。相同的声明可以用于你自己的包名。

| 位置 | 示例中的声明 |
| --- | --- |
| 当前应用的配色 | 清单中的 `"accentSource": "app"` |
| 游戏栏展开、收起 | `targets.gamesBar.toggleMotion` 选 `rain-sweep` |
| 启动按钮悬停 | `targets.launchButton.hoverMotion` 选 `rain` |
| HUD 显示、收起 | `visibilityMotion` 选 `rain-sweep` |
| HUD 从启动提示切到指标 | `handoverMotion` 可选 `wipe`、`fade`、`none` |

想让启动提示和数据条有各自的外观，可在皮肤的 `phases.announce` 和 `phases.monitor` 分别声明 `css`、`svg` 或 `decoration`。例如，启动时选 `rain`，显示指标后选 `edge-glow`，就能让动效在读数时安静下来。省略的样式沿用这套皮肤的基础配方。

把视觉声明和模块分开，用户就能使用你的「已记录场次」指标，同时保留自己喜欢的 HUD 皮肤。[区域配方](../assets/downloads/examples/studio.playdesk/areas/targets.json) · [HUD 配方](../assets/downloads/examples/studio.playdesk/hud/skin.json) · [换肤入口](../assets/downloads/examples/studio.playdesk/modules/skin.json)

## 给一款游戏做基础适配

在清单的 `capabilities` 中加入 `gameProfiles`，然后在 `games/starport.json` 写下安装结构。这里的星港漫游是虚构示例，换成你的游戏在本机实际使用的名字和文件。每个文件只描述一款游戏。[完整游戏配方](../assets/downloads/examples/studio.playdesk/games/starport.json)

| 字段 | 如何填写 |
| --- | --- |
| `name` 与 `uninstallNames` | 前者给用户看，后者可选，填写 Windows「已安装的应用」中登记的准确名称 |
| `markers` | 选一到八个能辨识安装布局的文件或文件夹。例如示例要求根目录里有 `Starport_Data` |
| `launchExecutable` | 用户点击启动时打开的 EXE。示例用 `StarportLauncher.exe` |
| `monitorExecutable` | 真正在游玩期间运行的 EXE。示例用 `Bin/Starport.exe`，退出游戏后计时即可结束 |
| `screenshotDirectory` | 可选，填写游戏目录下面保存截图的文件夹，例如 `Screenshots` |

这些路径都从游戏安装根目录开始，用 `/` 连接。启动器按已安装应用的名称寻找登记的安装目录，再核对标志和程序。游戏没有登记安装位置时，可以手动选择实际安装文件夹。勾选游戏后，按提示选择你确认要打开的 EXE。想在图库看截图，再勾选导入截图目录。以后扩展更新或卸载，已经确认的启动路径仍属于这款应用。这份适配提供启动、使用时长和图库，游戏更新和抽卡记录有各自的专用模块。

通过社区适配导入的固定入口以普通用户权限运行。如果启动器无法取得普通用户身份，或这个程序要求管理员权限，本次启动会停止并提示原因。
