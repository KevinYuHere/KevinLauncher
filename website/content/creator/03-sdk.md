# 区域、模块与可调参数

## 只给启动按钮加上切角

1. 在 SDK 的 `examples/creators.tidewatch/` 上制作副本，更换 `manifest.json` 中的 `id` 与 `name`，例如 `lin.tide` 和「我的海图」。
2. 打开副本的 `areas/targets.json`，在 `targets.launchButton` 中将 `shape` 设为 `"crystal"`，增加 `"cut": 20`，保留同一对象中的图案、色彩等原有字段。
3. 预览该开发目录，在「启动器外观 → 区域混搭 → 选择区域主题」给「启动按钮」选「我的海图」。回主页观察启动按钮的四角。把它选回「跟随整体设置」即可恢复。

`launchButton`、`cards`、`toolbar`、`focusRing` 都是宿主已命名的目标。在开发版检查对应元素的 `data-appearance-target` 可以读到更细的名字，如 `page.gallery.body`。区域可以用 `material` 引用本包材质，用 `css` 或 `svg` 添加装饰。[潮汐观测站区域配方](../assets/downloads/examples/creators.tidewatch/areas/targets.json)

## 在图库中插入手记和滑块

「截图手记」用三个文件完成这件事。下面的路径都从 `examples/creators.fieldnotes/` 开始。

| 文件 | 做了什么 |
| --- | --- |
| `modules/caption.json` | 声明备注输入框、显示计数的字段，以及把 `saved` 加 1 的按钮 `record` |
| `patches/gallery.json` | 用 `target: "page.gallery.body"`、`op: "before"`、`module: "caption"` 把模块放在图库内容之前 |
| `patches/settings.json` | 把参数组 `module.caption` 插在该模块的 `record` 按钮之后，参数来自包根的 `parameters.json` |

导入示例，选一款应用，打开「图库」。点「记下一组」会看到「已整理组数」增加，拖动「目标组数」滑块则会更新「整理目标」。如果只想把手记移到图库内容之后，复制示例并使用自己的 ID，将 `patches/gallery.json` 里的 `before` 改成 `after`，再预览。[图库插入声明](../assets/downloads/examples/creators.fieldnotes/patches/gallery.json) · [滑块参数](../assets/downloads/examples/creators.fieldnotes/parameters.json)

独立页面用 `pages/<页面名>.json` 的 `modules` 数组排列本包模块。比如「专注记录」只列出 `focus`，显示的就是主页和悬浮窗中那只时钟。[专注记录页面](../assets/downloads/examples/creators.timer/pages/focus.json)

## 让颜色按应用保存

把下面的对象添加到「我的海图」副本的 `parameters.json` 的 `parameters` 数组末尾，与前一个对象用逗号隔开。它控制启动按钮区域的颜色。

```json
{
  "scope": "target.launchButton",
  "id": "accent",
  "name": "按钮装饰色",
  "kind": "color",
  "default": "#66DEC3",
  "storageScope": "app",
  "bindings": [{ "to": "area", "property": "color" }]
}
```

在「启动器外观」把「我的海图」选作整体主题。进入「应用外观 → 扩展参数（按应用）」，改动「按钮装饰色」。选另一款应用，再回到第一款检查选中的颜色。这里 `scope` 指定要改变的区域，`storageScope` 指定把用户的选择存在哪里。用 `launcher` 时由整个启动器共享。省略时，启动转场和 HUD 默认按应用，其他参数默认全局。

## 深浅壁纸下的文字颜色

`tokens.json` 的 `light`、`dark` 各保存一组颜色。卡片里的文字看 `fg`、`fg2`、`fg3`。直接叠在壁纸上的标题看 `chrome-fg`、`chrome-fg2`。可以从潮汐观测站的两套色板开始，在明暗两张壁纸上观察标题和卡片，再分别改对应颜色。[潮汐观测站色板](../assets/downloads/examples/creators.tidewatch/tokens.json)

## 让按钮图案继承主题选择

把下面数组中的两个对象追加到「我的海图」的 `parameters` 数组中。`motif` 选择整套主题的默认图案，`buttonMark` 继承它，并将两个选项映射到示例包里已有的 SVG。

```json
[
  {
    "scope": "theme", "id": "motif", "name": "默认图案",
    "kind": "enum", "default": "buoy",
    "options": [{"value":"buoy","label":"浮标"},{"value":"chart","label":"海图"}],
    "bindings": []
  },
  {
    "scope": "target.launchButton", "id": "buttonMark", "name": "按钮图案",
    "kind": "enum", "default": "buoy", "inherit": {"parameter":"motif"},
    "options": [{"value":"buoy","label":"浮标"},{"value":"chart","label":"海图"}],
    "bindings": [{
      "to":"area", "property":"svg",
      "values":{"buoy":"assets/buoy.svg","chart":"assets/chart.svg"}
    }]
  }
]
```

把整体主题设为「我的海图」，在「启动器外观」将「默认图案」改成「海图」，回主页看启动按钮。再给启动按钮区域单独选择「我的海图」，将该区域的「按钮图案」改成「浮标」。重置区域参数后会重新跟随整体选项。

| 设置 | 用法 |
| --- | --- |
| `inherit` | 引用本包中独立的 `theme` 参数。需要转换取值时用 `inherit.values` 映射来源枚举的每一项，例如把「柔和」「清晰」分别映射为模糊半径 20 和 4 |
| `bindings[].values` | 枚举中的每项都要给出包内资源路径或 `null`。区域和 HUD 支持 CSS 或 SVG，指针反馈支持 SVG。设为 `null` 时不覆盖基础资源 |
| `visibleWhen` | 根据同一作用域中另一个参数的值显示控件。例如数据骇客的「码雨方向」使用 `{"parameter":"pattern","equals":"rain"}`，选中码雨才显示。[HUD 参数示例](../assets/downloads/creators.signal-deck/parameters.json) |
| `inheritArtwork` | 区域配方设为 `false` 时，不采用主题级参数映射的 CSS/SVG，区域本身的样式和图案仍可用 |

## 区域与页面字段速查

| 区域字段 | 取值与作用 |
| --- | --- |
| `shape`、`cut`、`radius`、`rim` | 轮廓选 `native` 或 `crystal`，切角 0–32，圆角 0–48，边缘宽度 0–4 |
| `textStyle`、`numberStyle`、`iconStyle` | 文字可选 sans、serif、compact。数字可选 mono、dial、narrow。图标可选 wire、solid、double |
| `treatment` | 侧栏当前项可选 rail、badge、diamond，卡片可选 thin、double、markers，控件可选 round、square、stepped，焦点可选 frame、corners、underline，启动键可选 lit、inset、bevel |
| `entryMotion`、`opticalStyle` | 出场边饰选 rise、trace、slide。光学风格选 filament、spectrum、prism |
| `css`、`svg`、`shader` | 指向包内的局部样式、装饰图、着色器。局部 CSS 可用 `.surface`、`.rim`、`.facet` 对应底面、边框和纹理层，用 `var(--kl-accent)` 取区域颜色 |

页面声明在 `patches/` 中用 `target` 指名目标。`before`、`after`、`append`、`replace` 分别在目标前、后、内部末尾插入内容，或替换目标。每条声明选择本包的 `module` 或已声明的 `parameters` 参数组。`remove` 只需目标和操作。`move` 要给出另一个目标 `destination`，原元素会移到它前面。HUD 参数在 HUD 设置中编辑。[图库中的插入位置](../assets/downloads/examples/creators.fieldnotes/patches/settings.json) · [数据骇客区域实例](../assets/downloads/creators.signal-deck/areas/targets.json)
