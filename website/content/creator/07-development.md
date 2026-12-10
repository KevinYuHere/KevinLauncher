# 在 Windows 上开发启动器

制作扩展只需要编辑器、SDK 和已安装的启动器。[从专注时钟开始](./01-sdk.md)

## 从源码打开开发版

准备 Git、PowerShell 和仓库 `.node-version` 指定的 Node.js 24。在准备放源码的目录执行下面的命令。安装脚本按仓库锁文件安装依赖，开发脚本会在启动时请求 Windows 管理员权限。

```powershell
git clone https://github.com/KevinYuHere/KevinLauncher.git
cd KevinLauncher
powershell -ExecutionPolicy Bypass -File scripts/install.ps1
powershell -ExecutionPolicy Bypass -File scripts/dev.ps1
```

## 从一个问题找到代码

| 想改什么 | 在仓库根目录下查看 |
| --- | --- |
| 页面按钮、设置行与外观 | `src/renderer/src/components/`，主题绘制在 `src/renderer/src/theme/` |
| 页面和主进程之间的接口 | `src/shared/types.ts` 定义契约，`src/preload/` 将接口提供给页面，`src/main/ipc/` 分发请求 |
| 扩展包导入报错 | `src/main/services/themePackage.ts` 校验清单、资源和引用，`tests/themeProtocolV2.test.ts` 有相应示例 |
| 游戏更新与抽卡记录 | `src/main/update/` 和 `src/main/gacha/` |
| 官网与 SDK 共用的创作手册 | 编辑 `theme-sdk/docs/`。官网构建时同步为网页，SDK 下载包也使用这些源文档 |

例如，修改了扩展包的清单校验，可以在仓库根目录先运行 `npx vitest run tests/themeProtocolV2.test.ts` 看相关用例，再执行完整检查。

## 同步 SDK 手册和官网

例如，改了 `theme-sdk/docs/` 中的教程，先更新供下载的 SDK，再构建官网并检查下载链接和示例。请在已安装项目依赖的仓库根目录执行。

```powershell
node theme-sdk/build-example.mjs --sdk-only
node website/tools/build.mjs
node --test website/tools/site.test.mjs
```

如果还修改了示例扩展的源码，第一条命令去掉 `--sdk-only`，让新的示例也打进 SDK。网页生成在 `_site/`；首次构建会读取 GitHub 上的公开版本信息。之后可用 `node website/tools/build.mjs --offline` 复用上次的版本信息。

## 检查代码与本地成品

```powershell
npm run typecheck
npm test
npm run build
```

界面或设置需要用安装后的程序验证时，在 Windows 运行 `npm run package:test`。命令会打印本次生成的 `release-beta-*` 目录，里面有本地安装程序和哈希记录。Beta 使用 KevinLauncher 产品身份，核对安装器显示的程序与数据目录后再安装。

反馈问题时，写上版本号、操作步骤、预期和实际结果。游戏问题补上区服，HUD 显示问题补上窗口模式。可在「设置 → 启动器设置 → 更新与帮助」导出日志，分享前移除账号、临时授权链接和个人路径。[项目问题反馈](https://github.com/KevinYuHere/KevinLauncher/issues)
