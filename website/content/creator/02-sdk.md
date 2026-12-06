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
| works | 可选，只在列出的作品选择器中展示。可填 theme、materials、ambience、click、pageTransition、launchTransition。click 同时管理点击和长按 |
| description、preview | 可选简介（最多 300 字符）和包内封面路径 |

### 目录约定

只发布独立材质和氛围时，可填写 `"works": ["materials", "ambience"]`。用户会在「应用外观」里按材质文件分别选择；氛围则统一出现在「启动器外观 → 场景氛围」，与当前应用和主题无关。停用扩展时选项消失，再次启用后恢复用户原来的选择。为整体主题制作的配套材质可以只供主题内部引用。省略 works 时，启动器按包内能力提供选择。模块、页面、布局修改和 HUD 皮肤走各自的入口。

根目录放 manifest.json、可选的 tokens.json 和 preview.png。materials/ 放材质 JSON 与片元着色器，areas/ 放区域 JSON 与样式，ambience/ 放一份环境配方（可在 JSON 内用 `name` 指定启动器下拉显示名），effects/ 放点击和转场，hud/ 放 HUD 配方。图片和法线放在 assets/。

可调外观放在 `parameters.json`。每个参数可以写 `storageScope`：`app` 随当前应用保存并显示在「应用外观」，`launcher` 由整个启动器共用并显示在「启动器外观」；省略时沿用旧包规则（启动特效与 HUD 按应用，其余按启动器）。交互模块放在 `modules/`，额外页面放在 `pages/`，修改现有页面或模块内容的声明放在 `patches/`。示例 `creators.timer` 的计时器可在主页、完整页面和单独悬浮窗共享运行。`creators.fieldnotes` 演示把可编辑的截图手记加入图库。

导入时，启动器会核对包中实际使用的能力。例如，添加独立页面要声明 `pages`，该页面引用的本包模块还要声明 `modules`。悬浮窗与主页共享本模块的状态。要在浮窗显示插画，请把图片放入包内的 `assets/`，在绘图元素中引用它的相对路径。

作品名与简介可放在 `locales/zh-CN.json` 的 name、description 字段，中文界面会优先使用；清单提供后备文案。可以随包附上其他语言的翻译，当前读取中文。未来扩展清单字段会在校验器报告中提示；格式版本和最低启动器版本会在导入时校验。

### 编辑器补全

用 VS Code 打开主题工作目录。在工作区的 json.schemas 里为 manifest.json 关联本 SDK 的 `manifest.schema.json`，也可以在开发清单的 `$schema` 写本地相对路径。编辑器检查字段，启动器还会核对引用的文件、图片尺寸、资源预算以及着色器。

[清单 Schema](../assets/downloads/manifest.schema.json) · [参数 Schema](../assets/downloads/parameters.schema.json) · [截图手记](../assets/downloads/examples/creators.fieldnotes.kltheme)
