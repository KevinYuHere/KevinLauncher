# 点选混搭与修改页面

先给启动器选整套主题，再进入混搭并点选想改变的文字、按钮或卡片。沿着所选元素上方的层级可以回到所属模块或整页。只改启动按钮时，其他控件继续跟随上层主题；恢复跟随后，这个按钮会从例外列表消失。点击、长按、切页和启动四种效果可直接在同一面板选择。

## 给元素命名

一个目标标识描述页面、模块或其中的元素，例如 `page.home`。在你自己的页面和模块中使用稳定的标识，更新作品时尽量保留名字，已有的本地搭配会继续指向它。实际目标可在启动器里点选查看。以下是「凛冬霜冕」的两个配方，材质与色彩可以继续和其他包混搭。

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

## 让文字在壁纸上也清楚

在 `tokens.json` 的 light 和 dark 中可定义 brand、fg、fg2、fg3、chrome-fg、chrome-fg2、glass、rim 和 sheen。fg 系列用于玻璃内部，chrome-fg 系列用于直接覆盖在壁纸上的文字。请在深浅壁纸上分别看一次标题、进度文字和键盘焦点。

[完整目标配方](../assets/downloads/official.frostcrown/areas/targets.json) · [模块和局部修改范例](../assets/downloads/examples/creators.timer.kltheme)
