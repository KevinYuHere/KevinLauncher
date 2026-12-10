# 场景氛围、指针反馈、转场与 HUD

## 给氛围起一个用户能找到的名字

打开 `examples/creators.tidewatch/` 的副本，更换清单中的 `id` 和 `name`，例如 `lin.tide` 和「我的海图」。在 `ambience/tide.json` 的对象里加上 `"name": "岸边萤火"` 并保存。预览开发目录，在「启动器外观 → 场景氛围」选「岸边萤火」。调高同一文件的 `density`，回到启动器观察粒子数量。

一个扩展包最多定义一种场景氛围。除了萤火，还支持雪、花瓣、雨、星光、落叶和数字字符。场景氛围由整个启动器共用。数据骇客的「码雨」用 `kind: "digital"`，还可用 `field` 选择 `drops`、`dots` 或 `scanlines`。[萤火配方](../assets/downloads/examples/creators.tidewatch/ambience/tide.json) · [码雨配方](../assets/downloads/creators.signal-deck/ambience/carrier.json)

## 分别预览点击、长按和松开

1. 在「我的海图」副本中，把 `effects/click.json` 的 `color` 改为 `"#FFAA44"`。保留示例的 `"kind": "ring"`。长按由同目录的 `hold.json` 控制。
2. 在「启动器外观 → 点击与长按特效」选择「我的海图」。点「预览点击」看橙色圆环，点「预览长按」看另一套按住和松开反馈。
3. 想让字符持续变化，可从数据骇客的两份文件查看 `kind: "glyphs"` 和 `glyphLayout: "rain"`。在长按配方里用 `releaseLayout` 控制松手轨迹。自定义字符集 `alphabet` 可填 2–16 个英文字母或数字，至少含两种字符。[数据骇客点击](../assets/downloads/creators.signal-deck/effects/click.json) · [数据骇客长按](../assets/downloads/creators.signal-deck/effects/hold.json)

## 让启动动画向上扫过

把「我的海图」副本的 `effects/launchTransition.json` 整个替换成下面的内容。示例清单已经声明 `transitions`。

```json
{
  "runtime": "rain-sweep",
  "direction": "up",
  "sweepMs": 800
}
```

为当前应用打开「应用外观 → 启动特效」，选「我的海图」并点「预览」。码雨会从下向上扫过。这个变动只作用于启动。切页仍由 `effects/pageTransition.json` 控制。两种文件都可用 `rain-sweep` 的四个方向。也可以用 `template` 选 `fade`、`bloom`、`ripple`，或用 `shader` 指定包内片元。选择 `rain-sweep` 时只写该运行方式支持的字段。

启动转场还可选 `freeze-shatter` 或 `screen-pass`。后者捕获启动器窗口画面，例如用 `{"runtime":"screen-pass","screenPass":"sobel"}` 提取画面边缘。预览动效时，请同时检查系统「减少动态效果」设置。

## 把自己的皮肤加进 HUD 列表

| 示例文件（从潮汐观测站包根开始） | 用户最终看到什么 |
| --- | --- |
| `modules/chartHud.json` | 模块声明 `hud.skin` 插槽，`entry.label` 为下拉选项「海图浮标皮肤」，`render.recipe` 指向皮肤文件 |
| `hud/skin.json` | 海图配色、切角和浮标图案。示例的 `standardControls` 同时开放背景、边框和圆角 |
| `parameters.json` | 作用域 `hud` 中的「HUD 切角」绑定 `hud.cut`，皮肤选中后可在当前应用的 HUD 设置里调节 |

启用官方 KEVIN HUD 和「我的海图」扩展，选中一款应用，进入「高级功能 → 模块管理 → KEVIN HUD」。在「HUD 皮肤」选「海图浮标皮肤」，点「预览 HUD」，调节「HUD 切角」观察边缘。同一作品可以用 `entry.variants` 提供多个命名选项，数据骇客的码雨和发光条就是这样声明的。[海图换肤模块](../assets/downloads/examples/creators.tidewatch/modules/chartHud.json) · [海图皮肤](../assets/downloads/examples/creators.tidewatch/hud/skin.json) · [多皮肤示例](../assets/downloads/creators.signal-deck/modules/receiver.json)

皮肤还可用 `facets` 声明最多 12 个折射面。每面用 3–6 个归一化顶点描述轮廓，`offset` 两轴各为 −8 到 8 个逻辑像素。Windows 局部放大镜不可用时，皮肤仍显示基础透明表面。

## 氛围和动效字段速查

| 配方与字段 | 可用值与作用 |
| --- | --- |
| 氛围 `density`、`depth`、`wind` | 粒子密度 0–300。`depth` 给 1–3 层填写相对权重，每项 0–100，至少一项大于零。水平风力 −3 到 3 |
| 氛围 `accumulation`、`thickness`、`seconds` | 堆积方式 dynamic、static、off。最大厚度 0–14 像素。积聚时间 4–150 秒。用 `mouse` 控制指针互动 |
| 数字氛围 `digitalRows`、`field`、`color` | 每列 1–8 行。drops 表示运动粒子，dots 和 scanlines 分别为静态点阵和横线。颜色示例为 `#17468C` |
| 指针 `kind`、`count`、`trail` | 样式可选 frost、ring、spark、glyphs，数量 1–40，拖尾用布尔值。引用 SVG 时，`tintSvg: true` 可用配方色给图案着色 |
| 字符 `glyphLayout`、`releaseLayout` | 出现轨迹可选 converge、duplex、branch、orbit、rails、stack、rain。松开轨迹可选 collapse、echo、scatter、rain |
| 字符 `glyphLength`、`glyphStepMs` | 每串 3–12 个字符，逐字刷新间隔 35–140 毫秒。字表和刷新间隔用于可配置的字符轨迹，内置码雨另有自己的绘制节奏 |
| 转场 `sweepMs`、`direction` | 总时长 100–3500 毫秒。`rain-sweep` 的方向可选 left、right、up、down |
| 启动 `freeze-shatter` | `freezeMs` 120–1800 毫秒，`shatterMs` 160–2400 毫秒，`shards` 16–160 个碎面。可用 `tint` 设染色 |

例如，把 `ambience/tide.json` 的 `depth` 设为 `[2, 1]`，让远近两层按 2∶1 分配粒子。若想从实际参数看如何独立编辑两种转场方向，可对照同一份参数清单里的 `transition.page` 和 `transition.launch`。[数据骇客参数](../assets/downloads/creators.signal-deck/parameters.json) · [切页转场](../assets/downloads/creators.signal-deck/effects/pageTransition.json) · [启动转场](../assets/downloads/creators.signal-deck/effects/launchTransition.json)
