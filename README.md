# xiangqi-web

浏览器版中国象棋助手：手录棋盘着法，Pikafish 职业级引擎本地实时推荐着法（WebAssembly + NNUE，离线计算、无需账号、无需联网对局）。

## 在线访问

https://xzdxq.github.io/xiangqi-web/

## 功能

- **AI 棋力分级**：入门 / 初级 / 中级 / 高级（内置引擎限深度，低档带概率随机走子，可放水给新手）/ **大师**（Pikafish 职业级）
- **辅助模式**：点棋子→点落点记录双方着法（规则自动校验：马腿/象眼/飞将/将军），轮到己方时用箭头标出推荐着法 + 评分/深度/节点
- **人机练习**：你只走自己一侧（红/黑可选），AI 自动应对；选黑时棋盘自动翻转 180°，己方棋子永远在下方
- 思考时间 0.5~5 秒可调；悔棋、新局、AI 提示
- 手机竖屏 / 宽屏双栏自适应
- 引擎：内置标准引擎（纯 JS 单线程，微信内置浏览器也能用）+ 大师档 Pikafish（NNUE 多线程 WASM，模型约 11MB 首次下载后浏览器本地缓存）

## 引擎来源与许可

- 引擎：[Pikafish](https://github.com/official-pikafish/Pikafish)（GPL-3.0），commit `6a59ee2`
- WASM 构建产物与配套 CC0 模型（`xiangqi-c07e94a5c7cb.nnue`）：取自 [mistboard.com](https://mistboard.com/analysis/xiangqi) 的浏览器版 Pikafish 资源（`/engine/pikafish/`）
- 许可全文见 `engine/pikafish/LICENSE`；页面内嵌 GPL-3.0 引擎，整体按 GPL-3.0 兼容方式分发，源码即本仓库

## 使用条件

- 想用 Pikafish 职业引擎：页面需要**跨源隔离**（COOP/COEP）。`coi-serviceworker.js` 会自动为 GitHub Pages 等无法自定义响应头的托管注入隔离头（首次会自动刷新一次）；必须通过 **https 或 localhost** 访问，且浏览器支持 WASM SIMD / 多线程。
- 微信/QQ 内置浏览器、无痕模式等无法启用跨源隔离时：自动改用**内置标准引擎**（`src/xiangqi-engine.js`，纯 JS 单线程，无需任何特殊能力，微信内可直接玩，棋力业余级）。地址加 `?fallback=1` 可强制测试内置引擎。
- 直接双击 `index.html`（file://）时 Pikafish 不可用，也会走内置引擎。

## 本地开发

```
node serve.mjs          # http://127.0.0.1:8123/
node test/xiangqi.test.js
```

```
index.html              页面
src/xiangqi.js          象棋规则引擎（走法生成/将军/将死/困毙/FEN/UCI 坐标）
src/app.js              界面与对局逻辑
src/style.css           响应式样式
engine/worker.js        引擎 Worker（UCI 协议、模型 IndexedDB 缓存、进度）
engine/pikafish/        Pikafish WASM + 模型 + 许可
coi-serviceworker.js    跨源隔离 service worker（MIT，gzuidhof/coi-serviceworker）
serve.mjs               本地静态服务器
test/xiangqi.test.js    规则单测（8 项）
```
