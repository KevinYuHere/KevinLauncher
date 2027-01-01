# KevinPatch

Windows x64 单文件差量解码器。输入为基文件、补丁文件和目标临时文件。完整预下载归档还会传入十进制偏移与长度，解码器直接在归档上读取指定范围。单独下载的片段按完整文件读取。没有基文件时传空字符串。

使用 [HDiffPatch v5.1.3](https://github.com/sisong/HDiffPatch/tree/v5.1.3) 的文件输入边界，并让从偏移零开始的首段也受长度约束。各库版本、源码摘要和构建参数在 `rebuild.py` 中，许可声明随工具分发。代码和依赖与 Starward 独立。

## 重新构建

在 Windows 上使用 Python 3.12 或更高版本和 Zig 0.14.1。在仓库根目录运行以下命令。

```powershell
python scripts/hoyo-patch/rebuild.py --zig zig --cache "$env:TEMP\kevin-patch-source"
```

只有显式重新构建才需要获取源码。脚本逐一核对源码归档 SHA-256，在临时目录构建。审核产物后同步 `stage.mjs` 的 SHA-256，并执行 `npm test -- tests/hoyoSteps.test.ts tests/sophonPatchReuse.test.ts`。正常开发、测试、打包都直接校验并复制仓库中的成品，无需编译器或网络。
