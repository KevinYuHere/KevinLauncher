# 区域混搭与页面扩展

用户可以在「启动器外观」里按区域混搭，例如只更换启动按钮。同一处设置也管理整台启动器的点击、长按与释放反馈。作品通过 `effect.click` 和 `effect.hold` 声明指针反馈参数；点击/长按的作品选择仍是启动器级，参数可以按下面的 `storageScope` 选择保存层。应用独有的启动参数使用 `transition.launch`，HUD 皮肤参数使用 `hud`。

## 参数保存层：storageScope

`parameters.json` 的每个参数可以额外声明 `"storageScope": "app" | "launcher"`。它只决定**值保存在哪里、在哪个外观页编辑**，和 `scope` 决定画面归属是两件事：

- 省略时兼容旧包：`transition.launch`、`hud` 按应用（`app`）；`theme`、`target.*`、`material.*`、`ambience.*`、`effect.click`、`effect.hold`、`transition.page`、`module.*` 按启动器（`launcher`）。
- `app`：值随当前应用保存，在「应用外观」编辑；运行时在全局值之上覆盖，切换应用不会串值。
- `launcher`：值由整个启动器共用，在「启动器外观」编辑。
- 旧包已经保存的全局值会自动作为没有应用覆盖时的回退，不需要迁移；包更新期间暂时停用或热更新也不会丢掉应用自己的值。
- HUD 参数继续由当前应用的 HUD 设置保存。HUD 帧携带一份独立的 `appParams` 快照，不会在切换应用后借用上一个应用的颜色。

例如让信号主题色按应用编辑：

```json
{
  "scope": "theme",
  "id": "ink",
  "name": "信号主题色",
  "kind": "color",
  "default": "#17468C",
  "storageScope": "app",
  "bindings": [{ "to": "palette", "property": "brand" }]
}
```

插到页面里的设置组同样遵守 `storageScope`：在应用页面打开时写当前应用，在启动器页面打开时写全局值。宿主按 `theme` → `target.*` → `material.*` → `ambience.*` → `effect.*` → `transition.*` → `hud` → `module.*` 的设置槽顺序排列可复用控件。

## 给元素命名

创作者可以指定整页、模块或元素，例如 `page.home`、`page.gallery.body`、`module.caption.record`。在开发版的浏览器开发工具中查看元素的 `data-appearance-target` 属性。更新作品时保留模块和元素的标识，引用它们的扩展就能继续工作。下面是一组通用的区域配方：把启动按钮和卡片改成切角。

```json
{
  "targets": {
    "launchButton": { "shape": "crystal", "cut": 22, "color": "#9BE8FF" },
    "cards": { "shape": "crystal", "cut": 8, "color": "#9BE8FF" }
  }
}
```

把上面的内容放进 `areas/targets.json`，并在清单的 capabilities 中加入 `areas`。目标数量随页面和模块扩展。面向整页的修改、在模块前添加内容或移除一行，则用 `patches/`，其中 target 指向要修改的元素。

## 修改内容与布局

`modules/<id>.json` 定义模块内容、控件和状态。`pages/<id>.json` 按顺序列出本包模块。`patches/<id>.json` 可在目标之前、之后或内部插入模块，也可以替换、移除或移动目标。计时器范例演示在同一包内同时声明这三类资源。调整外观时保留模块的 id 和状态字段名，计时和位置可在下次打开时继续使用。

## 插入设置控件

设置控件也可以插到指定元素旁边。例如，截图手记在「记下一组」按钮后放置目标组数滑块。在 `patches/settings.json` 写入下面的声明，宿主会按 `parameters.json` 中的控件、默认值和绑定显示这一组设置，更改会保存到该作品名下。[截图手记示例](../assets/downloads/examples/creators.fieldnotes/patches/settings.json)

```json
{"target":"module.caption.record","op":"after","parameters":"module.caption"}
```

同一个插入声明选择 `module` 或 `parameters`。参数组必须在本包声明。HUD 专用参数由 HUD 扩展入口按当前应用读取。

截图手记的滑块还通过 `control.css` 引用了包内样式。`.surface`、`.rim`、`.facet` 分别代表设置行的底面、边框和纹理层，`.mark` 对应 `control.svg` 提供的插图。导入作品后可直接在图库中看到这些装饰。[滑块边框样例](../assets/downloads/examples/creators.fieldnotes/areas/goal.css)

## 文字与壁纸对比度

在 `tokens.json` 的 light 和 dark 中可定义 brand、fg、fg2、fg3、chrome-fg、chrome-fg2、glass、rim 和 sheen。fg 系列用于玻璃内部，chrome-fg 系列用于直接覆盖在壁纸上的文字。请在深浅壁纸上分别看一次标题、进度文字和键盘焦点。

[数据骇客目标配方](../assets/downloads/creators.signal-deck/areas/targets.json) · [模块和局部修改范例](../assets/downloads/examples/creators.timer.kltheme)

## 在同一作品中切换图案和颜色

枚举参数可用 `values` 将每个选项映射到一个包内文件。区域和 HUD 支持 `css`、`svg`，点击与长按支持 `svg`。例如选项 `dial` 和 `trace` 可绑定为：

```json
{"to":"area","property":"css","values":{"dial":"areas/dial.css","trace":"areas/trace.css"}}
```

映射值也可以填 `null`，选择该项时沿用上层或基础配方。这适用于「跟随整体」之类的区域选项。

区域可声明 `inheritArtwork: false`，保留该区域自己的 CSS 和 SVG，区域参数仍可单独切换图案。工具栏使用语义目标 `toolbar`，包含页面动作栏和卡池工具栏。所有轮廓都使用原有按钮、图标与控件，选择其它主题的子区域拥有独立的呈现边界。

| 区域属性 | 取值 | 用途 |
| --- | --- | --- |
| textStyle | sans、serif、compact | 标题和控件标签的清晰无衬线、衬线、紧凑粗体 |
| numberStyle | mono、dial、narrow | 统计、时长与滑块读数的等宽、衬线、窄体数字 |
| iconStyle | wire、solid、double | 宿主线性图标的线框、实心或双轨轮廓 |
| treatment | rail、badge、diamond | 侧栏当前项的直轨、灯牌或菱形 |
| treatment | thin、double、markers | 卡片的薄边、双层或角标 |
| treatment | round、square、stepped | 滑块、分段选择和开关的圆形、方形或刻度 |
| treatment | frame、corners、underline | 键盘焦点的细框、四角或下划线 |
| treatment | lit、inset、bevel | 启动键的高亮、内嵌或斜切表面 |
| entryMotion | rise、trace、slide | 弹窗、抽屉、菜单等装饰边缘的出现方式 |

这些字段也接受 `to: "area"` 的枚举绑定。用 `target.navSelected` 这样的作用域只调整一个区域。手动字体保留优先级。材质配方可声明 `finish` 为 `lightguide`、`matte` 或 `scan`，配合原有的模糊、饱和度、亮度和应用材质选择器使用。

装饰层可用 `mask-image: url(assets/dial.svg)`、`mask-size`、`mask-repeat` 和 `mask-position` 控制图案，用 `var(--kl-accent)` 读取区域或 HUD 的配方颜色。可用 `color-mix(in srgb, var(--kl-accent) 65%, white)` 绘制浅色刻线。主题颜色参数绑定 `palette.brand` 可调整启动器主题色，应用的手动主题色优先。再绑定 `area.color`、`effect.color` 和着色器的颜色 uniform，即可让同一个选择覆盖图案及动效。HUD 的独立色使用 `hud` 作用域绑定 `hud.color`。点击或长按 SVG 设置 `"tintSvg": true` 后以配方颜色绘制，保留图案透明度。
