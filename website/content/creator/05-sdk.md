# 场景氛围、交互、转场与 HUD

## 启动器级场景氛围

「启动器外观」提供唯一的「场景氛围」下拉，默认「无」。内置项是「下雪」：它由启动器宿主绘制，保留原凛冬的飘雪粒子与动态顶边积雪，但不依赖霜冕主题、材质、HUD 或启动转场。切换主题或应用都不会改变这个选择。

扩展包可以在 manifest 的 capabilities 与 works 中声明 `ambience`，并在 `ambience/<id>.json` 放恰好一份配方。选中扩展后，下拉会多出该作品提供的选项；停用或卸载时选项消失，已保存的值不会被改写，重新启用后恢复。配方可用 `name` 指定下拉显示名（1–24 个字符）；省略时按 `kind` 显示通用名称。数据骇客贡献「码雨」，使用 `kind: "digital"` 并声明 `"name": "码雨"`。

```json
{"kind":"snow","density":80,"wind":0.4,"mouse":true,"accumulation":"off","thickness":0,"seconds":32,"sprite":"assets/flake.svg"}
```

density 控制粒子数量（0–300），wind 控制水平漂移（−3 到 3）。depth 可设置一至三层的相对粒子数。accumulation 可选 dynamic、static 或 off。thickness 是积雪最大厚度（0–14 px），seconds 是积聚时间（4–150 秒）。启用鼠标交互后从卡片上缘划过可拂落积雪。

数字氛围可以配置 `digitalRows`（每列 1 到 8 行）和六位十六进制 `color`。使用 `field` 切换 `drops`（运动粒子）、`dots`（静态点阵）和 `scanlines`（静态横线）。静态背景只在尺寸或画面发生变化时重绘。三个字段都可绑定到已有环境参数控件。

## 交互与转场

| 触发时机 | 配方 |
| --- | --- |
| 点击 | `effects/click.json` |
| 长按 | `effects/hold.json` |
| 长按后松开 | `effects/hold.json` 中的释放样式 |
| 切换页面 | `effects/pageTransition.json` |
| 启动应用 | `effects/launchTransition.json` |

点击和长按各有一份配方，用户通过同一项设置选择作品。每份配方可选择 frost、ring 或 spark，设置 color、count、trail，也可引用包内 SVG。切页支持 fade、bloom、ripple 或自定义片元；启动转场还可以选择 `"runtime": "freeze-shatter"`，把点击按钮作为几何中心，先冻结当前窗口画面再按连续碎面裂开。`freezeMs`、`shatterMs` 分别控制冻结与碎裂时长，`shards` 是碎面预算，`tint` 是深冰色；此时可选的自定义片元只负责冻结阶段的霜层，仍可读取 u_origin 和 u_progress。sweepMs 是整个转场的总时长。

当前窗口也可使用宿主提供的截屏转场。在 `effects/launchTransition.json` 写入 `{"runtime":"screen-pass","screenPass":"sobel"}`。宿主在绘制转场前捕获一次启动器窗口。可选 `siphon`（1050 毫秒，切片收束为光纤）、`sobel`（950 毫秒，从实景提取边缘并叠加字符瀑布）、`prism`（1100 毫秒，沿斜向光缝扭转画面）。在 `transition.launch` 作用域使用枚举绑定 `{"to":"transition","property":"screenPass"}` 可按应用切换方案。开启减少动态效果时直接启动。

宿主还提供不截屏的共享码雨扫过运行时：`{"runtime":"rain-sweep","direction":"right","sweepMs":520}`。它使用与游戏栏展开相同的 11 像素前景码雨和 62% 行走带，支持 `right`、`left`、`up`、`down` 四个方向；切页默认 `right`，启动默认 `down`。带沿运动轴从边缘自然进入、两端亮度归零，前沿短羽化、后沿长羽化。启动与切页各自独立：在 `transition.page` 声明方向枚举时按启动器保存，在 `transition.launch` 声明时按应用保存；两者都用 `{"to":"effect","property":"direction"}` 绑定，互不覆盖。第三方仍可继续使用上面的 `screen-pass`。

## 会逐字变化的指针反馈

在 `effects/click.json` 或 `effects/hold.json` 使用 `"kind": "glyphs"`。每次点击保存自己的屏幕坐标和起始时间，短按离开后字串仍会继续更新。持续按住 300 毫秒进入长按形态，松开时从释放位置播放收尾。可选参数如下。

| 配方字段 | 可用值或范围 |
| --- | --- |
| `alphabet` | 2–16 个英文字母或数字，至少两种不同字符，默认 `01` |
| `glyphLayout` | 汇聚 `converge`、双向 `duplex`、分支 `branch`、环绕 `orbit`、双轨 `rails`、堆栈 `stack` |
| `releaseLayout` | 收束 `collapse`、回波 `echo`、散射 `scatter`，适用于长按 |
| `glyphLength` | 每串 3–12 个字符 |
| `glyphStepMs` | 逐字刷新间隔，35–140 毫秒 |

主题包可以把上述轨迹绑定到 `effect.click` 或 `effect.hold` 的枚举参数，把字长和刷新速度绑定到数值参数。用户在「启动器外观」调整后，点击、长按和松开反馈及其参数对整个启动器生效。长按预览会连续演示按住和释放。减少动态效果时关闭指针反馈。

## 为 HUD 声明自己的设置

在 `modules/` 声明一个接入 `hud.skin` 的模块，由作者指定换肤入口的标题、开关或按钮、皮肤配方以及所需的环境效果。在 `hud/skin.json` 描述皮肤，在 `parameters.json` 的 `hud` 作用域声明它开放的设置。运行时使用当前应用选择的皮肤和参数。数据骇客提供码雨与发光条两种皮肤，潮汐观测站使用按钮和海图图案。切换启动器主题会保留 HUD 选择。[数据骇客换肤模块](../assets/downloads/creators.signal-deck/modules/receiver.json) · [海图换肤模块](../assets/downloads/examples/creators.tidewatch/modules/chartHud.json)

要给用户完整的渐变编辑器，可在 `hud/skin.json` 加入 `"standardControls": ["background"]`。还可组合 `border`（描边）和 `radius`（圆角）。这些控件与同一皮肤的自定义参数一起显示。

Windows HUD 可在皮肤配方的 `facets` 中声明最多十二个折射面。每个面的 `points` 含三至六个顶点，坐标为相对 HUD 左上角的 0–1 数值。两项 `offset` 指定水平和垂直取样偏移，每轴范围为 −8 至 8 个逻辑像素。未覆盖区域保持透明。系统局部放大镜从每个切面下方绘制偏移后的背景，并过滤 HUD 与折射窗自身。皮肤停用、退出及背景透明度为零时关闭折射窗。系统无法建立折射窗时继续显示皮肤透明面。[Windows 局部放大镜](https://learn.microsoft.com/windows/win32/winauto/magapi/magapi-intro)

[码雨配方](../assets/downloads/creators.signal-deck/ambience/carrier.json) · [点击反馈](../assets/downloads/creators.signal-deck/effects/click.json) · [HUD 皮肤](../assets/downloads/creators.signal-deck/hud/skin.json)
