# 开发环境与贡献指南

## 在 Windows 上启动
从 GitHub 克隆项目。使用仓库 .nvmrc 和 package.json 中约定的 Node 24，在 PowerShell 中执行下列命令。脚本会使用锁文件安装依赖，开发启动时 Windows 可能请求管理员权限。

```powershell
git clone https://github.com/KevinYuHere/KevinLauncher.git
cd KevinLauncher
powershell -ExecutionPolicy Bypass -File scripts/install.ps1
powershell -ExecutionPolicy Bypass -File scripts/dev.ps1
```

## 找到需要修改的代码
React 界面在 src/renderer，Electron 的 preload 负责向界面开放有限接口。src/shared/types.ts 定义应用、设置和接口的共用类型。src/main/ipc 按功能接收并验证请求，文件写入、设置、备份和系统操作由 src/main/services 负责。游戏更新和抽卡逻辑分别在 src/main/update 与 src/main/gacha。

## 验证更改
```powershell
npm run typecheck
npm test
npm run build
```

下载逻辑的单元测试使用本地 HTTP 服务和独立目录。涉及写入和迁移的改动要覆盖中断与重试。涉及渲染的改动可在新的测试数据目录重现。游戏兼容性问题请在 GitHub Issues 写明启动器版本、游戏区服、窗口模式、重现步骤；日志请先移除账号、授权链接及个人路径。

## 测试安装包与发布
本地 Beta 构建使用 npm run package:test，生成的单文件安装程序可以选择安装位置。正式版和公开 Beta 由维护者在 GitHub Releases 发布；项目主页的下载数据取自已发布的文件。公开仓库中可查看 CI、安装包验证与发布工作流。
