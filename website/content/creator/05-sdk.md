# 给环境添加飘雪与顶边积雪

在 ambience/ 下放一份 JSON。kind 可用 snow、petals、rain、fireflies、stars、leaves 或 digital。使用 sprite 指向透明小图，可以让近景粒子呈现雪花或叶片的轮廓。

```json
{"kind":"snow","density":80,"wind":0.4,"mouse":true,"accumulation":"dynamic","thickness":6,"seconds":32,"sprite":"assets/flake.svg"}
```

density 控制场上粒子数量（0–300），wind 控制左右漂移（−3 到 3）。粒子分为轻慢的远景、清晰的中景和较大的近景；先调整密度和风向，再缩放素材。低功耗时绘制循环休眠，静态表面保留。

accumulation 取 dynamic、static 或 off。thickness 是顶边最大厚度（0–14 px），seconds 是积聚时间（4–150 秒）。建议先用 6 px 和 32 秒，在卡片上缘静候半分钟，再用鼠标沿顶边扫过。将 mouse 关掉可以保留积雪而关闭拂雪互动。滚动、拖动模块和缩放窗口时检查雪沿与组件是否对齐。

点击效果在 effects/interaction.json 定义。kind 可选 frost、ring、spark，color 控制色彩，count 设为 1–40，trail 控制长按后是否留下轨迹。转场在 effects/transition.json 指定 shader，在片元中结合 u_origin、u_progress 绘制从启动位置扩散的图形。HUD 的 hud/skin.json 可指定 cut 和 color，分别控制切角与浅色边缘，HUD 自身的透明度仍然可调。

氛围配方可用 `depth` 定义一至三层的相对粒子数，如 `[2,3,1]`。`gravity`、`rotation`、`twinkle`、`swirl` 可从 0 调到 3。`attachment` 可选 `snow`、`petals` 或 `drops`；交互配方的 `sweepMs` 范围为 100–3500 毫秒。启动转场可在 `effects/transition.json` 写 `{"template":"bloom"}`，另有 `ripple` 和 `fade`，或用 `shader` 指向自己的包内片元。

[官方氛围配方](../assets/downloads/official.frostcrown/ambience/snow.json) · [点击配方](../assets/downloads/official.frostcrown/effects/interaction.json)
