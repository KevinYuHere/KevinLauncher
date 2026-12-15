# 壁纸处理组件

| 组件 | 版本与来源 | 许可 |
| --- | --- | --- |
| Anime Segmentation / IS-Net IS | SkyTNT，KevinLauncher 将原始模型的卷积权重量化为 8 位。[原始模型与许可](https://huggingface.co/skytnt/anime-seg/tree/493cb60893f47441b26ec4fb9a306bce9e342982) | Apache License 2.0 |
| LaMa | Samsung AI Center 的 LaMa，本安装包使用 g-ronimo 提供的 512×512 INT8 ONNX 模型，修订 386a67cedf9b8bb4fe76798c10c8d77abc0a5cc8。[原项目](https://github.com/advimman/lama) · [ONNX 模型](https://huggingface.co/g-ronimo/lama) | Apache License 2.0 |
| ONNX Runtime Web | Microsoft，1.31.1。[项目](https://github.com/microsoft/onnxruntime) | MIT，附第三方声明 |

KevinLauncher 修改了 SkyTNT 的 `isnetis.onnx`（SHA-256 `f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99`）。主体模型使用 ONNX opset 13，对 114 组卷积权重按输出通道做非对称 UINT8 量化，通过 `DequantizeLinear` 还原为浮点数参与计算。偏置、激活、输入和输出均为 FP32。打包使用仓库中的 `subject-int8.onnx`（SHA-256 `2cce998a97b89f3d3afadbebfb39fcc41d232d7f1d1aec8fff64c9e8efc2b73a`），CPU 和 GPU 共用同一文件。

模型使用的 Apache License 2.0、ONNX Runtime v1.31.1 的 MIT 许可和第三方声明均在本目录。
