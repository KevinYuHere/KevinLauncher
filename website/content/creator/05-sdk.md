# 飘雪、交互、转场与 HUD

在 `ambience/snow.json` 中组合飘雪与顶边积雪，sprite 可指定随包提供的透明图片。

```json
{"kind":"snow","density":80,"wind":0.4,"mouse":true,"accumulation":"dynamic","thickness":6,"seconds":32,"sprite":"assets/flake.svg"}
```

density 控制粒子数量（0–300），wind 控制水平漂移（−3 到 3）。depth 可设置一至三层的相对粒子数。accumulation 可选 dynamic、static 或 off。thickness 是积雪最大厚度（0–14 px），seconds 是积聚时间（4–150 秒）。启用鼠标交互后从卡片上缘划过可拂落积雪。

## 独立的四种反馈

| 触发时机 | 配方 |
| --- | --- |
| 点击 | `effects/click.json` |
| 长按 | `effects/hold.json` |
| 切换页面 | `effects/pageTransition.json` |
| 启动应用 | `effects/launchTransition.json` |

点击和长按分别选择 frost、ring 或 spark，设置 color、count、trail，也可引用包内 SVG。转场支持 fade、bloom、ripple 或自定义片元。sweepMs 以毫秒控制时长；自绘转场可读取 u_origin 和 u_progress。用户能在混搭面板逐一选择、关闭或恢复跟随。

## 为 HUD 声明自己的设置

默认 HUD 提供背景、渐变、边框与圆角设置。第三方包在 `hud/skin.json` 中指定装饰和材质，在 `parameters.json` 的 hud 作用域声明可调能力。「凛冬霜冕」把积雪厚度作为滑块。每个应用保存自己的主题选择以及各主题的调整。背景透明度控制底色，文字与边框透明度控制前景；请在两者为零时检查自绘装饰。

要给用户完整的渐变编辑器，可在 `hud/skin.json` 加入 `"standardControls": ["background"]`。还可组合 `border`（描边）和 `radius`（圆角）。这些控件与同一皮肤的自定义参数一起显示。

[积雪配方](../assets/downloads/official.frostcrown/ambience/snow.json) · [点击反馈](../assets/downloads/official.frostcrown/effects/click.json) · [HUD 皮肤](../assets/downloads/official.frostcrown/hud/skin.json)
