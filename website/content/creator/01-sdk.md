# 做出第一个主题包

1. 在「外观」打开主题管理和主题工坊，为作品设置名称和唯一标识，例如 `lin.first-snow`。唯一标识用于找回用户保存的搭配。
2. 下载 SDK 并解压。复制 `official.frostcrown/`，修改副本中 `manifest.json` 的 id、name、author，再修改 `locales/zh-CN.json` 的显示名称。
3. 将 `tokens.json` 中的品牌色改为喜欢的颜色，在主题管理中预览这个本地目录，应用后观察启动按钮。在 `areas/targets.json` 中单独修改 `launchButton` 的切角，可以直接比较按钮与其他卡片。
4. 导出 `.kltheme`，在新的测试配置中导入同一文件。用户可以直接应用整套主题，也可以只取其中的 HUD、材质或特效。

## 体验带交互的作品

在 SDK 的 `examples/` 中打开挑战计时器。它包含可以导入的包和同名源码目录。开启模块，开始计时，再切换到另一个显示位置，两个位置会显示同一计时进度。

[清单与版本](./02-sdk.md) · [官方范例清单](../assets/downloads/official.frostcrown/manifest.json)
