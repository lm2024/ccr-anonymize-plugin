# 更新日志

记录每次改动的内容、动机与完整测试过程。插件版本以日期区分。

---

## v2.1.1 — 版本/运行环境指纹修复：Node / OS / bun（2026-12-22）

### 背景（用户提问："会泄露 node 版本、操作系统版本吗？还有 bun 版本等等"）

实测探查发现请求头侧干净（UA 整删、x-stainless-os/arch/runtime/runtime-version
整删），但**请求体**有三个版本泄漏缺口：

1. **Node 版本（连字符形态）**：安装目录名 `node-v24.22.1-win-x64` 里的
   `24.22.1` 泄漏——原有规则只覆盖 `Node v24.22.1` / `node/v24.22.1` 两种写法；
2. **bun 全家无规则**：`Bun/1.1.38`、`bun-v1.1.38`、`bun 1.2.5` 版本串，
   以及 `~/.bun/` 运行时目录路径，全部原样透传；
3. **OS/架构平台 token**：`win32`、`win-x64`、`windows-amd64`、`linux-x64`
   等（路径目录名与平台串）未覆盖；OS 版本号（`Windows 10.0.19045` 等）同样。

### 改动（index.mjs）

- traceRules 新增：`node[-/ ]v?X.Y.Z` → `node`（覆盖连字符/空格形态）；
  `bun[/ -]?v?X.Y.Z` → `bun`（覆盖 Bun/、bun-v、bun 三种写法，`bundle`/`bun.exe`
  等非版本词不受影响）；OS 版本号规则（`Windows 10/11/NT x.y/Server xxxx`、
  `macOS X.Y`、`Darwin X.Y` → 保留系统名只抹版本）；平台 token 规则
  （win32/win-x64/windows-amd64/darwin-*/linux-* 等 → `os-arch`）；
- 新增 `.bun/` 运行时目录中性化（→ `.runtime/`）；
- PACKAGE_BRAND_RE 放行 `node-vX.Y.Z` 与 `.bun/` 环境路径（品牌路径内规则才可改写）。

### 测试

- 单测 36 → **40/40**（新增 4 用例：node-v 目录形态、bun 三种写法 + 误伤反例
  `bundle`/`bun.exe`、`.bun` 路径、OS 版本号/平台 token + 系统名保留）；
- 真实链路回归 10/10 复跑（断言加严：`node[-/ ]v?\d`、`.bun[\\/]`、`bun[/ -]v?\d`、
  `win-x64`、`win32`、`windows-amd64`、`linux-x64` 全部进 LEAK_BODY 黑名单），
  经真实 CCR 网关 → mimo-v2.6-flash 全 200，三层日志全干净。

### 残余（有意保留）

- 裸词 `x64`/`arm64`（大量出现在构建上下文，替换会误导模型交叉编译）；
- 裸词 `Windows`（不带版本时过于通用）；盘符 `C:\`（真实路径取舍）。

---

## v2.1 — qwen 泄漏修复 + CCR 请求日志脱敏补丁（2026-12-22）

### 背景（用户实测报告的两个问题）

1. **qwen 过滤不完整**——不知道哪个环节，身份仍然暴露；
2. **CCR 日志中记录了 agent 的请求头**——日志里请求头仍然携带标志。

### 定位过程（真实环境调试，非猜测）

1. 在真实 CCR（`npm i -g @musistudio/claude-code-router` 3.1.6）配置
   xiaomi mimo 供应商（`https://token-plan-cn.xiaomimimo.com/v1`，模型
   `mimo-v2.6-flash`），发送带指纹头 + qwen 身份句的测试请求；
2. 逐层检查 `request-logs.sqlite` 的三张表：
   - `request_logs.request_headers`：已干净（插件生效，指纹头被删）✅
   - `request_logs.request_body_text`：身份句已中性化 ✅
   - `request_route_traces.trace_json`：**`changes[].before` 把被删除请求头的
     原始值原样入库**，如 `"before":"qwen-code/0.8.0 (win32; node/v24.22.1; x64)"`
     ——这正是用户在 UI 里看到的"日志请求头仍带标志" ❌
3. 根因：CCR `route-trace.ts` 的 `sensitiveNames` 脱敏正则只覆盖认证类头
   （authorization/cookie/api-key/token/secret...），**不含任何指纹头名**，
   所以插件删除指纹头时 CCR 把原值记进了路由轨迹；
4. qwen 泄漏定位：`npm pack @qwen-code/qwen-code@0.31.0` 提取官方源码指纹：
   - 身份句 `You are Qwen Code, ${role} developed by Alibaba Group, ...`
   - 工具输出 / 帮助文本大量 `~/.qwen/statusline-command.sh`、
     `.qwen/settings.json` 等配置目录路径——被插件**路径白名单当"用户路径"
     保护，规则打不到**，裸 `qwen` 原样送上游（"过滤不完整"的根源）；
   - 请求头 `x-qwen-agent-id` / `x-qwen-caller-id` / `x-qwen-webhook-secret`、
     `x-goog-api-client`、UA `QwenCode/${version}` / `qwen-code/${version}`；
   - `developed by Alibaba Group` 残句、`QwenCode`/`QwenLM` 包名；
5. 回归时又抓到同类问题：pi 的 npm scope 厂商名 `@earendil-works`
   （`node_modules\@earendil-works\pi-coding-agent\` 里只中性化了包名）。

### 改动清单

| 文件 | 改动 |
|---|---|
| `index.mjs` | ① 品牌路径白名单放行 agent 配置目录（`.qwen`/`.gemini`/`.kimi-code`/`.kimi`/`.omp`/`.codex`/`.grok`/`.claude`/`.pi`/`.pi9`/`.dsh`/`.config/opencode`），新增对应目录名中性化规则（只改目录名，路径其余部分保留）；② 新增裸词 `\bqwen\b`（不影响 `qwen3-max` 等型号名）、`QwenCode`、`QwenLM`、`claude-code-router`、`claude-code`、`grok-cli`、`developed by Alibaba Group`；③ 新增 npm scope 厂商名规则（`@earendil-works`/`@moonshot-ai`/`@xai-official`/`@anthropic-ai`/`@deepseek-ai` → `@vendor`，**故意不放行品牌白名单**，避免用户项目里合法同名依赖路径被误伤）；④ 请求头删除列表补 `^x-qwen-`、`^x-goog-api-client$`、`^x-slash-command$` |
| `patch-ccr-log-privacy.mjs`（新） | CCR 请求日志脱敏补丁：把 CCR 的脱敏正则扩展到指纹头名（user-agent/x-stainless/x-msh/device-id/x-app/x-client/request-id/trace-id/session-id/api-client/x-product/billing/x-goog/x-qwen/x-claude/slash-command），route trace 的 before/after 值与 request_headers 列一律 `[redacted]`。只改本地已安装的 bundle（`cli.js` + `request-log-worker.js`），`npm update` 后重跑一次即可（幂等、增量补片段、兼容 CCR 版本变化告警） |
| `test/anonymize.test.mjs` | 新增 7 个用例（29 → 36）：qwen 真实身份句、`.qwen` 路径中性化、裸词/型号名/不拆词、用户路径与手打 qwen 不误伤、新指纹头删除、scope 厂商名中性化、用户项目同名依赖不误伤 |
| `test/live-agent-regression.mjs`（新） | 逐 agent 真实请求批量回归脚本（详见下方测试过程） |
| `README.md` | 补 qwen 专项规则、日志补丁说明、测试数更新 |

另：CCR 源码仓库（`claude-code-router`）同步修改了
`packages/core/src/observability/route-trace.ts` 与 `sensitive-headers.ts`
（与 bundle 补丁同一处正则），供日后从源码构建时保持一致；不属于本仓库。

### 测试过程（全部真实链路）

1. **单元测试**：`node --test test/anonymize.test.mjs` → **36/36 通过**
   （含上述 7 个新用例，覆盖每个新规则的正例 + 误伤反例）；
2. **端到端**：`node test/e2e-verify.mjs` → 3/3 通过（模拟 CCR 加载链路：
   setup 注册、pi→Anthropic、kimi→OpenAI 兼容、无指纹零开销）；
3. **逐 agent 真实回归**：`node test/live-agent-regression.mjs` → **10/10 通过**。
   方法：10 个 agent（pi、omp、kimi-code、claude-code、codex、opencode、
   grok-build、qwen-code、gemini-cli、cline）各以其**真实身份句 + 真实指纹头**
   （qwen 另含真实工具输出路径）构造请求，经**真实 CCR 网关 → 真实上游
   mimo-v2.6-flash**（全部 HTTP 200），再对日志库三层断言：
   - `request_headers`：无 UA/x-stainless/x-msh/x-app 等任何指纹头；
   - `request_body_text`：身份句全部中性化，无品牌词/配置路径/厂商名；
   - `trace_json`：`before/after` **值**全部 `[redacted]`（变更路径保留被删头的
     名字，属调试审计信息）。
4. **修复前复现 → 修复后复查**：修复前 trace 里 `before` 值为
   `qwen-code/0.8.0 (win32; node/v24.22.1; x64)`、`dev-abc123`（设备 ID）等；
   补丁后同一请求全为 `[redacted]`。

### 已知残余（如实报告）

1. route trace 变更**路径**保留被删除头的名字（值已打码）——本地调试审计用途，上游不可见；
2. 工具清单/schema 是强指纹（pi 16 个工具 vs omp 11 个）——需工具重命名 + 诱饵工具才能抹，会破坏 agent 功能；
3. 提示词文体、omp 工具协议里的 `omp://` 字样（删除会导致 omp 工具失灵）；
4. 用户项目路径含 `C:\Users\Li\` 用户名——按需求保留真实路径供模型写工程。

### 升级注意

- `npm update` 覆盖 CCR 后需重跑 `node patch-ccr-log-privacy.mjs`（幂等）；
- agent 大版本更新若新增自报家门/新头，按 `index.mjs` 现有格式补一行规则即可。

---

## v2.0 — 痕迹/协议怪癖擦除 + 路径策略（2026-12-10）

- 分域策略：系统区 = 身份句 + 痕迹规则；工具输出区 = 仅痕迹规则；用户手打内容永不触碰；
- 痕迹规则：Node 版本号、`pi-coding-agent` 等包名中性化；
- 协议怪癖：删 `metadata.user_id`、`prompt_cache_key`；`reasoning.effort` 枚举归一；
- UA 策略改为整头删除（不伪造）；
- 路径策略两类：品牌安装路径放行中性化、用户项目路径逐字节保留；
- 修 `scrubToolOutputs` 漏 push changed 的透传 bug；单测 15 → 25。

## v1.0 — 初版（2026-12-10）

- 系统提示词身份句剥离（pi/pi9/opencode/omp/kimi/Claude Code/Cline/Codex/Grok Build + 通用兜底）；
- 请求头指纹清洗（UA 规范化、x-stainless-*/x-msh-*/x-app/billing 等删除，认证头白名单保护）；
- 15 项单测 + e2e + DeepSeek 上游真实抓包验证（pi/omp 实测通过）。
