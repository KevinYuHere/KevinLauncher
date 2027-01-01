# 制作玻璃材质与着色器

## 做一块能自己调模糊的玻璃

在一个新目录里创建三个文件。先用「清单、资源与最低版本」里的完整清单，把 `id` 改为 `lin.sea-glass`、`name` 改为「海玻璃」，`capabilities` 改为 `["materials", "parameters"]`，`works` 改为 `["materials"]`。第二个文件是 `materials/sea.json`。

```json
{
  "name": "浅海",
  "blur": 10,
  "saturation": 1.15,
  "brightness": 1.08,
  "grain": 0
}
```

第三个文件是包根的 `parameters.json`。这里用 `material.sea` 指向刚刚创建的材质，滑块改变它的 `blur`。

```json
{
  "parameters": [{
    "scope": "material.sea",
    "id": "softness",
    "name": "雾面模糊",
    "kind": "number",
    "storageScope": "app",
    "default": 10,
    "min": 0,
    "max": 48,
    "step": 1,
    "bindings": [{ "to": "material", "property": "blur" }],
    "control": { "kind": "slider" }
  }]
}
```

预览作品目录，选中一款应用，在「应用外观 → 玻璃材质」选择「海玻璃 · 浅海」。展开「调整玻璃细节」并拖动「雾面模糊」，看卡片后方壁纸的边缘逐渐变柔。选轮廓清楚的壁纸最容易看出区别。[创建清单](./02-sdk.md) · [SDK 中的玻璃材质](../assets/downloads/examples/creators.tidewatch/materials/lagoon.json)

材质支持 `blur` 0–64 像素、`saturation` 0–3、`brightness` 0.25–2、`grain` 0–1。需要表面图案时，`texture` 可引用包内图片，或用 `layers` 叠加最多六张图。每层可选 `cover` 铺满、`tile` 平铺或 `corners` 放在四角。

## 给启动按钮画一条高光

1. 使用「区域、模块与可调参数」里的「我的海图」副本。在 `areas/targets.json` 的 `targets.launchButton` 对象里添加 `"shader": "areas/edge.frag"`。
2. 创建 `areas/edge.frag`，写入下面的片元代码。它按每个像素的横坐标算透明度，只在按钮左侧约四分之一的区域叠加主题色。
3. 保存并选用这个作品的启动按钮区域，回主页观察左边缘。也可以把 `0.25` 改成 `0.5` 并保存，观察高光变宽。

```glsl
void main() {
  float strength = 1.0 - smoothstep(0.0, 0.25, v_uv.x);
  outColor = vec4(u_brand, 0.6 * strength);
}
```

宿主提供 `v_uv`（局部坐标）、`u_resolution`（画布像素尺寸）、`u_brand`（主题色）、`u_time`、`u_cursor`，以及转场使用的 `u_origin` 和 `u_progress`。需要折射时，在材质中用 `normal` 引用法线图、`shader` 引用片元，以 `u_normal` 的红绿通道改变 `u_backdrop` 的取样坐标。中性法线颜色可取 RGB(128,128,255)。自定义数值或颜色可通过参数绑定 `to: "uniform"` 传入以 `u_custom_` 开头的变量。

片元只写一个 `void main()`。循环须从 0 开始，固定上限最多 32 次，合计计算预算 128，纹理取样预算 64。着色器依赖图形加速，基础颜色、图案和文字仍应各自清楚。

## 一个手柄调两项属性

在潮汐观测站的 `parameters.json` 中，数值参数 `mist` 使用 `control.kind: "surface"`。它的手柄横轴绑定 `mist`，纵轴绑定 `radius`，两个参数分别控制模糊和圆角。选「潮汐观测站」为整体主题，在「启动器外观」拖动「雾面深度」里的海图手柄，可查看两个方向各自改变的数值。[双轴面板与绑定](../assets/downloads/examples/creators.tidewatch/parameters.json)
