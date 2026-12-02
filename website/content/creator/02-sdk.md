# 清单、资源与版本

`.kltheme` 是 ZIP 文件。文件名使用 UTF-8，引用用相对包根的正斜杠路径，大小写一致。最多 256 项、解压合计 30 MiB，每张纹理最长边 4096 像素，总纹理像素数最多 32×1024²。请按实际显示尺寸出图，缩略封面通常用 640×320 就够。

| 清单字段 | 值与用途 |
| --- | --- |
| schemaVersion | 整数 2 |
| id | 形如 `作者.作品`，每段以小写字母开头，段内可有小写字母、数字和连字符。总长至多 80。`official.` 为内置包专用 |
| name、author、license | 显示名称、署名、授权名称，每项 1–96 个字符 |
| version | 作品自身的版本，例如 2.0.0 |
| minLauncherVersion | 支持这个作品的最低启动器版本，支持 Beta 后缀 |
| capabilities | 按实际文件声明 materials、areas、ambience、effects、transitions、hud、parameters、modules、pages、patches |
| description、preview | 可选简介（最多 300 字符）和包内封面路径 |

### 目录约定

根目录放 manifest.json、可选的 tokens.json 和 preview.png。materials/ 放材质 JSON 与片元着色器，areas/ 放区域 JSON 与样式，ambience/ 放一份环境配方，effects/ 放点击和转场，hud/ 放 HUD 配方。图片和法线放在 assets/。

可调外观放在 `parameters.json`。交互模块放在 `modules/`，额外页面放在 `pages/`，修改现有页面或模块内容的声明放在 `patches/`。示例 `creators.timer` 的计时器可在主页、完整页面和单独悬浮窗共享运行。`creators.fieldnotes` 演示把可编辑的截图手记加入图库。

作品名与简介可放在 `locales/zh-CN.json` 的 name、description 字段，中文界面会优先使用；清单提供后备文案。可以随包附上其他语言的翻译，当前读取中文。未来扩展清单字段会在校验器报告中提示；格式版本和最低启动器版本会在导入时校验。

### 编辑器补全

用 VS Code 打开主题工作目录。在工作区的 json.schemas 里为 manifest.json 关联本 SDK 的 `manifest.schema.json`，也可以在开发清单的 `$schema` 写本地相对路径。编辑器检查字段，启动器还会核对引用的文件、图片尺寸、资源预算以及着色器。

[清单 Schema](../assets/downloads/manifest.schema.json) · [参数 Schema](../assets/downloads/parameters.schema.json) · [截图手记](../assets/downloads/examples/creators.fieldnotes.kltheme)
