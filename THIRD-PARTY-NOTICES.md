# 第三方组件声明（Third-Party Notices)

本仓库的 `tools/pet-page/engine/` 目录包含来自第三方开源项目的代码，以及基于它们修改的版本。
除此之外的全部代码（`index.js`、`lib/`、`client.js`、`tools/` 其余部分、页面脚本）均为本仓库原创，适用仓库根目录的 MIT License。

## Anime2.5DRig（MIT License）

- 上游：https://github.com/852wa/Anime2.5DRig
- 上游许可证：MIT（https://github.com/852wa/Anime2.5DRig/blob/main/LICENSE）
- 引入文件（上游原装，未修改）：
  - `tools/pet-page/engine/ag-psd.min.js`（= 上游 `lib/ag-psd.min.js`）
  - `tools/pet-page/engine/app-reference.js`（= 上游 `lib/app.js`）
  - `tools/pet-page/engine/genericparts.js`（= 上游 `lib/genericparts.js`）
  - `tools/pet-page/engine/renderer.js`（= 上游 `lib/renderer.js`）
- 引入文件（基于上游修改，适配桌宠运行时）：
  - `tools/pet-page/engine/psd-worker.js`（上游 `lib/psd-worker.js` 的修改版）
  - `tools/pet-page/engine/rigger.js`（上游 `lib/rigger.js` 的修改版）
  - `tools/pet-page/engine/runtime.js`（上游 `lib/runtime.js` 的修改版）
- 本仓库原创（与上游无关）：
  - `tools/pet-page/engine/motion-core.js`

## ag-psd（MIT License）

- 上游：https://github.com/Agamnentzar/ag-psd
- 以浏览器打包版内嵌于 `tools/pet-page/engine/ag-psd.min.js`。
- 该打包版内含的传递依赖（均随包携带，许可相同或兼容）：
  - jpeg-js（Apache-2.0）：https://github.com/jpeg-js/jpeg-js
  - pako（MIT）：https://github.com/nodeca/pako
  - base64-js（MIT）：https://github.com/github/base64-js
  - buffer（MIT）：https://github.com/feross/buffer

## 许可证说明

上述第三方组件均以 MIT / Apache-2.0 发布，允许再分发与修改。Apache-2.0 组件的完整许可证文本见
`tools/agent-desktop/LICENSE`（本仓库随附的 Apache-2.0 副本）；MIT 文本见仓库根目录 `LICENSE`。
各原作者的版权声明保留在对应源文件头注释中。
