# 制作透明材质与折射

从 materials/cryo.json 开始。blur 取 0–64 px，saturation 取 0–3，brightness 取 0.25–2，grain 取 0–1。texture 是表面图，normal 是用于描述局部切面朝向的法线图，shader 引用包内 .frag。中性法线可从 RGB(128,128,255) 起步，沿切面微调红、绿通道。让两块相邻平面朝向不同，背后壁纸产生的偏移就能显示出冰棱。

宿主依次准备背景取样、法线、着色器输出、边缘与表面图案、文字。折射量请先从 0.01 的 UV 位移试起；过大的值会使文字周围的背景难以辨认。

| 输入 | 类型与坐标 |
| --- | --- |
| v_uv、u_resolution | 局部 UV（左下为原点），画布像素宽高 |
| u_time、u_progress | 活跃秒数与启动转场进度 0–1 |
| u_cursor、u_origin | 局部指针及转场起点的归一化坐标 |
| u_brand | 三通道品牌色，范围 0–1 |
| u_backdrop、u_normal | 启动器提供的背景和法线纹理 |
| outColor | 输出 RGBA；透明区域的 alpha 设为 0 |

最小片元示例：

```glsl
void main() {
  vec2 slope = texture(u_normal, v_uv).rg * 2.0 - 1.0;
  vec3 back = texture(u_backdrop, clamp(v_uv + slope * 0.02, 0.0, 1.0)).rgb;
  outColor = vec4(mix(back, u_brand, 0.12), 0.9);
}
```

自定义滑块在材质的 sliders 数组定义 id、name、min、max、value。id 以 u_custom_ 开头，加上最多 32 个字母、数字或下划线；每个材质最多 16 项。浮点量直接在片元中读，选择颜色时 kind 设为 color，读作 vec3。宿主会注入 uniform 声明。

片元仅定义一个 main。循环从 0 开始，用整数常量作上界，单层至多 32 次，组合循环预算 128，纹理采样预算 64。连续 5 帧超 25 ms 或单次超 100 ms 会结束该效果。关闭显卡加速或减少动态效果时，也要靠基础表面、边框和文字保持可读。

材质的 `layers` 可声明最多六层包内图片。每层设 `texture`（包内图片路径）、`placement`（`cover` 铺满、`tile` 平铺或 `corners` 四角）、`opacity`（0–1）、`scale`（0.1–8）和 `rotate`。区域可以用 `material` 选用本包材质，用 `rim`（0–4）、`shimmer` 与 `ripple` 调整饰边和反馈。

[冰晶法线与滑块](../assets/downloads/official.frostcrown/materials/cryo.json) · [完整片元](../assets/downloads/official.frostcrown/materials/crystal.frag)
