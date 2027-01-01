# KevinLauncher 3.1.1-beta.2 轻量更新助手（一次性兼容桥）

本目录只服务一个已冻结的安装：`3.1.1-beta.2`。助手不修改启动器代码或更新包，
不下载、不联网，也不放宽现有更新校验。

它的唯一作用是把本地 beta.2 的宿主兼容描述转换为公开 `3.1.1` 宿主描述，让启动器
现有的 **3.1.2 专用应用自动更新**按原流程继续：校验、下载应用载荷、创建更新前备份、
切换版本。助手本身不是 3.1.2 更新器。

## 用户操作

1. 从托盘正常退出 KevinLauncher。助手不会结束任何进程；若安装目录内仍有
   `KevinLauncher*` / `KevinHud*` / `KevinArchive*` 进程，会直接失败。
2. 双击 `KevinLauncher-3.1.1-beta.2轻量更新助手.exe`，通过 UAC，等待出现“完成”，
   关闭窗口。
3. 重新打开启动器。启动器会按自带更新流程自动更新到 3.1.2。若期间提示需要退出
   启动器，按提示操作即可。

助手不启动启动器、不写注册表、不写用户数据；只在全部校验通过后原子替换
`resources/release-compatibility.json`。交付 EXE 的哈希以输出目录中的
`sha256sums.txt` / `build-receipt.json` 为准。

## 安全校验

安装目录只从只读的 `HKCU\Software\KevinLauncher\InstallLocation` 解析，必须是本地
固定磁盘上的规范绝对路径，关键目录和文件不得是 reparse point。写入前逐项校验：

- `resources/app-version.txt` 精确等于 `3.1.1-beta.2`；
- `resources/app-3.1.1-beta.2` 的 57 个文件、7 个目录、4642680 字节逐项 SHA-256 匹配；
- 运行库 `KevinLauncherRuntime.exe`（246302208 字节、44.7.0、x64、asInvoker）和入口
  `KevinLauncher.exe`（47104 字节、x64、requireAdministrator）匹配置信哈希；
- `hpatchz.exe`、`icon.ico`、`icon.png`、模型二进制和许可证文本逐项匹配；
- 用安装文件加内嵌的 11 个冻结 `afterPack` 源输入重算完整宿主指纹：本地原样必须
  等于 `e2d0108e…`，CRLF 规范化后必须等于 `088525b4…`；
- 现有兼容描述必须逐字节是冻结本地描述，或已经是公开 3.1.1 描述（幂等）；
- 安装目录内无启动器进程，版本指针/激活记录最近 120 秒内未变化；
- 通过唯一临时文件加 `File.Replace` 原子替换目标，失败时原文件不变。

生产 EXE 使用 `scripts/windows-entry/elevated.manifest`（requireAdministrator）；
测试工具由同一 `Bridge.cs` 源编译，使用 asInvoker。

## 构建

构建输入全部通过环境变量显式提供，仓库内没有机器相关路径：

| 变量 | 含义 |
| --- | --- |
| `KL_BETA311_LOCAL_UNPACKED` | 冻结本地 `3.1.1-beta.2` win-unpacked 树 |
| `KL_BETA311_LOCAL_INSTALLER` | 对应安装程序 EXE（SHA-256 `1f823ff2…` 固定校验） |
| `KL_BETA311_PUBLIC_TREE` | 冻结公开 `3.1.1` win-unpacked 树 |
| `KL_BETA311_PUBLIC_MANIFEST` | 公开 `3.1.1` 的 `update-manifest.json` |
| `KL_BETA311_FROZEN_PROJECT` | 冻结项目快照（`afterPack` 源输入） |
| `KL_BETA311_LOCAL_VERIFICATION` | 可选；默认取安装程序同目录的 `beta-verification.json` |
| `KL_BETA311_OUT` | 可选输出目录；默认 `%TEMP%\kl-beta311-light-update` |

也可用 `--out <目录>` 覆盖输出。构建只写输出目录，不写输入树：

```powershell
$env:KL_BETA311_LOCAL_UNPACKED = 'C:\path\to\win-unpacked'
$env:KL_BETA311_LOCAL_INSTALLER = 'C:\path\to\KevinLauncher-Installer-3.1.1-beta.2.exe'
$env:KL_BETA311_PUBLIC_TREE = 'C:\path\to\public-3.1.1-tree'
$env:KL_BETA311_PUBLIC_MANIFEST = 'C:\path\to\public-3.1.1\update-manifest.json'
$env:KL_BETA311_FROZEN_PROJECT = 'C:\path\to\frozen-project'
node scripts/beta311-light-update/build.mjs
```

构建会交叉校验版本指针、应用包、安装程序大小/哈希、LF/CRLF 等价文本、双宿主指纹和
冻结源输入，并静态验证生产/测试 EXE 的 `requireAdministrator` / `asInvoker` 清单，
最后写出 `build-receipt.json`、`verified-manifest.json`、`sha256sums.txt` 和两个 EXE。
`node --check scripts/beta311-light-update/build.mjs` 可用于语法检查。

## 测试

测试使用同一个 `KL_BETA311_LOCAL_UNPACKED`，并从 `KL_BETA311_OUT`（或默认临时目录）
读取构建产物：

```powershell
node scripts/beta311-light-update/test.mjs
```

测试只创建全新的临时副本，位于 `%TEMP%\kl-beta311-bridge-tests-*`，结束后删除；不会
解析、读取或改写真实安装目录，也不启动启动器。运行前后比对冻结参考树，确认源输入
未被改动。覆盖成功、幂等重跑、错误版本、篡改应用包/模型/运行库/入口/许可证/外壳、
CRLF 文本、错误/缺失兼容描述、额外文件、缺少测试标记、最近切换和 junction 路径别名。
生产 EXE 只做静态清单校验，实际写入由同源 asInvoker 测试工具在一次性副本中完成；
该工具只接受目录名以 `beta311-bridge-test-` 开头、根目录含固定标记文件的显式
`--test-dir`。报告写入输出目录的 `test-report.json` / `test.log`。
