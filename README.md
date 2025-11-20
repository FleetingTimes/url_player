# URL Player

一个轻量的网页视频播放器与解析工具，支持输入常见视频页面/直链地址进行播放，并提供本地文件/目录播放、播放列表自动下一条与循环播放等功能。前端为纯静态页面，后端提供跨域代理与基础提取端点以提升兼容性。

> 说明：本文档不包含任何站点的专用解析说明。

## 功能
- 输入网页视频地址后自动识别来源并播放。
- 本地播放：选择文件、选择目录或拖拽到右侧库，支持内部滚动列表。
- 播放选项：循环播放、当播放列表视频结束时自动播放下一条。
- 响应式布局：桌面两列，手机单列，状态与开关在同排/同块自适应显示。

## 支持来源
- 直链文件：`mp4`、`webm`、`ogg/ogv`
- 流媒体：`HLS (m3u8)`、`DASH (mpd)`
- 平台嵌入：`YouTube`、`Vimeo`、`Dailymotion`、`PeerTube`、`Twitch`、`Facebook`、`Bilibili`

> 平台播放通过嵌入 `iframe` 完成；直链与 HLS/DASH 通过 `<video>` 播放（HLS 使用 `hls.js`，DASH 使用 `dash.js`）。

## 本地播放格式
- 列表识别的扩展名：`mp4`、`webm`、`ogg`、`ogv`、`mkv`、`mov`
- 实际能否播放取决于浏览器编解码支持（例如：`MP4(H.264 + AAC)`兼容性最佳）。
- 常见不支持或不稳定：`AVI`、`WMV`、`RM/RMVB`、`FLV`、不常见音频（如 `AC3/DTS`）或 `HEVC/H.265` 在部分浏览器上。

## 运行
1. 安装 Python 3.8+（建议 3.10+）。
2. 在项目根目录启动后端服务：
   - 基本启动：`python server.py`
   - 指定地址与端口：`python server.py --host 0.0.0.0 --port 9000`
   - 部署到子路径：`python server.py --base /player`
3. 浏览器访问：
   - `http://localhost:8000/`
   - 设置了 `--base /player` 时也可通过 `http://localhost:8000/player/` 访问（静态与接口均支持带前缀与不带前缀两种路径）

> 注意：不要使用 `python -m http.server` 直接启动静态服务，因为前端依赖的 `/proxy`、`/extract` 等端点仅由 `server.py` 提供。

## 修改访问地址
- 推荐使用命令行参数：
  - 端口：`python server.py --port 9000`
  - 绑定地址：`python server.py --host 127.0.0.1`（仅本机）或 `python server.py --host 0.0.0.0`（局域网）
  - 基础前缀：`python server.py --base /player`
- 代码修改方式（可选）：
  - 如需硬编码，也可在 `server.py` 中调整默认值，但建议使用命令行参数以减少改动。

## 使用
- 输入视频链接后点击“解析并播放”。
- 本地播放：点击“选择本地视频”或“选择视频目录”，或将文件/文件夹拖拽到右侧“本地视频”库区域。
- 开关：在播放器状态栏右侧勾选“循环播放”与“自动播放下一个”。当播放的是列表中的视频时，结束后按顺序播放下一条；到达末尾停止。

## 可选依赖（动态提取）
- 若网页通过脚本动态加载媒体地址，可安装 `playwright` 以启用 `/dyn_extract`：
  - `pip install playwright`
  - `playwright install`
  - 然后运行 `python server.py`

## 文件结构
- `index.html`：页面结构与控件（输入、播放器、状态与开关、本地库）
- `styles.css`：样式与响应式布局（桌面/手机）
- `app.js`：解析与播放逻辑、本地库、开关行为
- `server.py`：静态服务 + 代理(`/proxy`) + 基础提取(`/extract`) + 动态提取(`/dyn_extract`)

## 关键交互与行为
- `<video>` 播放：直链/HLS/DASH。HLS 优先使用 `hls.js`；DASH 使用 `dash.js`。
- 代理与重写：`/proxy` 会设置 UA/Referer 并重写 `m3u8` 中的相对资源为可代理访问的绝对地址，提升跨域与片段加载的成功率。
- 列表播放：右侧库生成的播放列表支持点击选择；开启“自动播放下一个”时，在非循环状态下顺序播放。
- 手机适配：单列布局；播放器高度约 `42vh`；列表内部滚动，状态与开关纵向排布。

## 常见问题
- 链接可解析但无法播放：多为跨域或来源限制，使用内置 `/proxy` 可缓解但不保证全部站点。
- 列表显示了文件但播不动：容器的编解码不被浏览器支持（例如 `MKV` 中的 `AC3/DTS` 音频）。
- 仅本地文件可播放，部分网页不行：该网页需要授权或复杂反爬策略，建议使用动态提取或在原站点播放。

## 转码建议
- 通用输出：`MP4(H.264 + AAC)`、快速启动：
  - `ffmpeg -i input.ext -c:v libx264 -preset fast -crf 20 -c:a aac -b:a 160k -movflags +faststart output.mp4`

## 许可
- 仅用于学习与个人测试。请在遵守内容提供方与版权条款的前提下使用本工具。