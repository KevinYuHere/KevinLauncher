# 做出第一个扩展包

1. 下载 SDK 并解压，复制 `examples/creators.timer/`。用自己的文本编辑器打开副本，在 `manifest.json` 中填写 id、name 和 author，例如 `lin.focus-clock`，再修改页面和参数中的文案。
2. 在 `modules/focus.json` 调整计时器，在 `pages/focus.json` 安排页面；保存源文件后进入「高级功能 → 扩展管理」，选择本地开发目录查看效果。需要完整主题时，可参考 `creators.signal-deck/` 的清单、区域与 HUD 配方。
3. 把副本目录里的文件压缩为 ZIP，打开压缩包时应当直接看到 `manifest.json`。将文件扩展名从 `.zip` 改为 `.kltheme`，即可在启动器中导入。
4. 在「启动器外观」按区域混搭，并选择全局点击、长按与松开反馈及其参数。在「应用外观」为当前应用设置启动特效与参数，HUD 皮肤则在该应用的 HUD 设置中启用。

## 体验带交互的作品

在 SDK 的 `examples/` 中打开「专注时钟」。它包含可以导入的包和同名源码目录。开启模块，开始计时，再切换到另一个显示位置，两个位置会显示同一计时进度。

「潮汐观测站」把材质、点击与长按效果、HUD 皮肤和观潮手帐放在同一个作品中。导入后，在主页记录一次潮次，再打开「海岸日志」或观潮计悬浮窗，就能看到同一个计数。[下载潮汐观测站](../assets/downloads/examples/creators.tidewatch.kltheme)

从 3.1.0-beta.3 开始，启动器内置官方作品「经典外观」「KEVIN HUD」和「数据骇客」：经典外观与数据骇客可在「启动器外观」选用，KEVIN HUD 在扩展管理与 HUD 设置中启用。经典外观包含霆骇列律与星轨手记；数据骇客提供码雨、线框切页和数据骇客 HUD。SDK 的 `official.classics/` 和 `creators.signal-deck/` 中保留完整源码。[查看数据骇客清单](../assets/downloads/creators.signal-deck/manifest.json)

[清单与版本](./02-sdk.md) · [经典外观清单](../assets/downloads/official.classics/manifest.json)
