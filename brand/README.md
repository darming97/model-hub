# 模型坞标识

![模型坞标识](mark.svg)

## 含义：三轨入坞

三条竖向模型轨（Claude Desktop 的三个位置）收进同一条坞座（本地网关）。
中间一条用暖琥珀色，表示当前被选中的模型；两侧是待选/其他位置。
外底仍是产品唯一的云杉绿，和界面里的选中态、主按钮同源。

- 图形名：**三轨入坞**
- 主标识：`mark.svg`（圆角方底，用于应用内、头像、文档）
- 应用图标：`app-icon.svg`（带 macOS 留白和轻微落影，`app/make-icons.mjs` 生成 1024 PNG）
- 单色版：`mark-mono.svg`（菜单栏模板，不含颜色）
- 主色：云杉绿 `#0E674E`；轨 `#F7F4E9`；选中轨 `#F0C477`；坞座 `#8FC6B3`
- 最小尺寸：彩色方底 ≥ 24px；更小请用单色版
- 不要：改色、拉伸、旋转、把选中轨当品牌唯一主色、在标识上叠字或描边

## 落在产品里

- 应用侧栏 / 加载页：`src/renderer/src/components/BrandMark.tsx` 内联 SVG，与 `mark.svg` 同一几何。
- macOS 菜单栏：`app/assets/tray-template*.png`（`mark-mono.svg` 生成，`setTemplateImage(true)`，系统负责浅/深色反色）。
- Windows / Linux 托盘与旧版兼容图：`app/assets/tray-active*.png`（彩色圆角方底）。
- 应用图标与打包图标：`app/assets/icon.png` 1024（由 `app-icon.svg` 生成，`electron-builder` 使用）。
- 生成脚本：`node app/make-icons.mjs`（`npm run icons` / 构建前自动执行），SVG 是唯一源文件。
