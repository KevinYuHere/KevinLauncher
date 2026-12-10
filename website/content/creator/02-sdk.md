# 清单、资源与最低版本

`.kltheme` 是一个 ZIP 包。打开包时应当直接看到 `manifest.json`，它告诉启动器作品叫什么、由谁制作、需要哪些能力。

## 做一个只提供氛围的小包

在一个空文件夹里创建下面两个文件。文件名用英文，内容用 UTF-8 保存。第一份是包根目录的 `manifest.json`。

```json
{
  "schemaVersion": 2,
  "id": "lin.evening-lights",
  "name": "晚灯",
  "author": "Lin",
  "license": "MIT",
  "version": "1.0.0",
  "minLauncherVersion": "3.1.0",
  "capabilities": ["ambience"],
  "works": ["ambience"]
}
```

第二份保存为 `ambience/lights.json`。文件夹 `ambience` 与清单在同一层。

```json
{
  "name": "傍晚萤火",
  "kind": "fireflies",
  "density": 24,
  "wind": 0.2,
  "accumulation": "off"
}
```

在「高级功能 → 扩展管理」预览这个文件夹。进入「外观 → 启动器外观 → 场景氛围」，选择「傍晚萤火」。切换到另一款应用后，仍会沿用同一片萤火。

## 从文件决定要声明哪些能力

| 想添加的内容 | 包内路径举例 | 加到 capabilities 的值 |
| --- | --- | --- |
| 材质和局部外观 | `materials/lagoon.json`、`areas/targets.json` | `materials`、`areas` |
| 场景氛围 | `ambience/lights.json`，每包最多一份 | `ambience` |
| 点击或长按、页面或启动转场 | `effects/click.json`、`effects/launchTransition.json` | 指针反馈用 `effects`，转场用 `transitions` |
| HUD 皮肤与换肤入口 | `hud/skin.json`、`modules/chartHud.json` | `hud`、`modules` |
| 可编辑参数 | `parameters.json` | `parameters` |
| 模块、新页面、修改现有页面 | `modules/focus.json`、`pages/focus.json`、`patches/playtime.json` | 按实际使用添加 `modules`、`pages`、`patches` |
| 游戏识别与导入 | `games/starport.json` | `gameProfiles`，需 3.1.4-beta.2 或更高版本 |

同一版本开始，模块可以在自己的声明中读取当前应用的摘要、订阅事件及提供 HUD 指标。希望色彩跟随当前应用时，可在清单中设置 `"accentSource": "app"`。[游玩回顾的完整示例](./08-sdk.md)

可选的 `works` 决定作品出现在哪些外观选择器。可填 `theme`、`materials`、`ambience`、`click`、`pageTransition`、`launchTransition`。例如，单独发布材质时填 `["materials"]`。省略时按资源和能力推断。模块页面和 HUD 有自己的入口。

## 命名、路径和资源大小

- 取形如 `lin.evening-lights` 的 ID。每段以小写字母开头，段内可含小写字母、数字和连字符，每段最多 32 个字符，总长最多 80。给自己制作的包选独立 ID，`official.` 开头以及 `creators.signal-deck` 由内置扩展保留。
- `version` 是作品版本，`minLauncherVersion` 是用户至少需要的启动器版本。两者可使用语义化版本号，例如 `1.2.0` 或 `3.1.0-beta.4`。可选 `description` 提供简介，`preview` 可指向包内的 `preview.png` 或图片资源。
- `name`、`author`、`license` 各为 1–96 个字符，简介最多 300 个字符。需要单独维护中文文案时，`locales/zh-CN.json` 可用 `name` 和 `description` 覆盖清单里的名称和简介。
- 图片和样式均使用相对于包根的路径，如 `assets/buoy.svg`。引用大小写须与实际文件一致。开发目录中只放要装进作品的文件，把编辑器配置留在上一级。
- 每包最多 256 项、解压内容合计 30 MiB，单份文本最多 512 KiB。PNG、JPEG 和 WebP 合计最多 32 张，每张最长边 4096 像素，合计最多 32 × 1024² 像素。SVG 和 CSS 也会接受内容检查。

官网的「清单预检器」可以检查清单字段。用 VS Code 打开解压后的 SDK，可在工作区的 `json.schemas` 为作品清单与参数文件分别关联 SDK 根目录里的两个 Schema。引用文件是否存在、材质或模块能否找到、最低版本是否兼容，要用启动器预览整个目录来检查。[清单 Schema](../assets/downloads/manifest.schema.json) · [参数 Schema](../assets/downloads/parameters.schema.json)
