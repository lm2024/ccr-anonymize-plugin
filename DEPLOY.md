# CCR 匿名插件 · 手动部署手册

> 目标：让 pi / omp / qwen-code 等 agent 发往上游的请求**不暴露客户端身份**（请求头 + 系统提示词）。
> 插件位置：`C:\Users\Li\Downloads\GitHub\NiMing\proxy\ccr-anonymize-plugin\index.mjs`（单文件，零依赖，无需构建）

---

## 0. 先回答两个问题

### 系统信息 / Node 信息有没有上传？

| 位置 | 插件前（pi 直连） | 插件后 |
|---|---|---|
| 请求头里的系统信息 | `x-stainless-os: Windows`、`x-stainless-arch: x64`、`x-stainless-runtime: node`、`x-stainless-runtime-version: v24.22.1` | ✅ **全部清除（0 处）** |
| UA 里的平台信息 | `pi/1.9.0 (win32; node/v24.22.1; x64)` | ✅ **整头删除**（v2.0 起不再伪造） |
| body 里的 Node 版本 | 3 处 `v24.22.1` | ✅ 痕迹规则中性化（v2.0 起） |
| body 里的品牌安装路径 | `…\@earendil-works\pi-coding-agent\README.md` | ✅ 品牌 token 中性化（v2.1 起含 scope 厂商名、`.qwen` 等配置目录） |
| body 里的用户项目路径 | 24 处 `C:\Users\Li\...` | ⚠️ **按需求保留**（模型写工程必须用真实路径，含用户名是明确取舍） |
| CCR 请求日志 | 路由轨迹 `before` 值记录被删头原值（UA/设备 ID 在 UI 可见） | ✅ `patch-ccr-log-privacy.mjs` 打码为 `[redacted]`（v2.1 起） |

**结论：显式身份标记（UA / 指纹头 / 身份句 / 品牌路径）已 100% 清除且真实链路回归通过；用户项目路径（含用户名）按需求保留，工具清单与文体指纹不可根除。**

> 各版本改动与完整测试过程见 [CHANGELOG.md](CHANGELOG.md)。

### `ccr-live-test` 目录是做什么的？

**纯测试沙盒，验证完可以整个删掉**，与正式使用无关。内容：

| 内容 | 作用 |
|---|---|
| `node_modules/@musistudio/claude-code-router` | 预编译的 CCR 3.1.6（避免构建 monorepo） |
| `fake-appdata/`、`fake-localappdata/`、`ccr-config/` | 隔离的配置目录（重定向 APPDATA），**保证不污染你原有的 CCR 配置** |
| `capture-proxy.mjs` | 抓包代理（:9911），全量记录出站请求的 headers + body |
| `captures/*.jsonl` | 真实抓包数据（验证证据） |
| `ANONYMIZE-REPORT.md` | 前后对比验证报告 |

---

## 1. 手动安装全流程

### 第 1 步：装 CCR

```bash
npm install -g @musistudio/claude-code-router
```

### 第 2 步：放插件

插件是**单个 .mjs 文件**，放哪都行（建议固定一个不随项目删除的目录）：

```
C:\Users\Li\Downloads\GitHub\NiMing\proxy\ccr-anonymize-plugin\index.mjs
```

### 第 2.5 步：打 CCR 日志脱敏补丁（v2.1 起必做）

CCR 自己的请求日志（路由轨迹 before 值、request_headers 列）会记录指纹头原值，
插件管不到 CCR 内部日志，需运行一次补丁（幂等；`npm update` 覆盖 CCR 后重跑一次）：

```bash
node C:\Users\Li\Downloads\GitHub\NiMing\proxy\ccr-anonymize-plugin\patch-ccr-log-privacy.mjs
```

### 第 3 步：启动 CCR 并打开管理界面

**推荐直接用 `ccr ui`**（自动起服务 + 自动带令牌打开浏览器，最省事）：

```bash
ccr ui
```

如果用 `ccr start`：正常情况下它也会**自动打开浏览器**，无需关心令牌。只有加了 `--no-open`（不自动开浏览器）时，才需要手动用**带令牌的地址**打开，否则 UI 会报"连接已断开"并卡在首次向导（配置其实完好）：

```
CCR service started at http://127.0.0.1:3458/?ccr_web_token=XXXXXXXX (pid N)
```

**关于令牌**（只管 UI，与 pi/omp 发请求无关）：

| 问题 | 答案 |
|---|---|
| 令牌是什么 | 管理界面 `:3458` 的访问口令，防止本机其他网页 / 局域网他人乱改配置 |
| 怎么获得 | ① `ccr ui` 自动处理 ② 启动日志那一行 ③ 随时查 `%APPDATA%\claude-code-router\service.json` 的 `url` 字段 |
| 能否不用 | **不能**。源码里是写死的 `timingSafeEqual` 校验，无 `--no-auth` 之类开关。令牌存浏览器 sessionStorage，刷新不丢，只有重开裸地址才需重带 |
| 与网关 key 的区别 | agent 走 `:3456` 用的是 CCR 生成的 API Key（`sk-ccr-...`），在 UI「API 密钥」页；与 UI 令牌是两回事 |

（本次测试实例的令牌地址：`http://127.0.0.1:3458/?ccr_web_token=qULuiRjHGw-WM9TBjpqexmXvwKL8IwWd41Bu4B5PmWg`）

### 第 4 步：在 UI 里注册插件

`扩展` → `安装` → 选「本地模块」，填：

| 字段 | 值 |
|---|---|
| 名称 | `anonymize`（可改成中文名，仅显示用） |
| 模块路径 | `C:/Users/Li/Downloads/GitHub/NiMing/proxy/ccr-anonymize-plugin/index.mjs` |
| 启用 | 开 |
| 权限 | 勾选 `trusted-code` + `gateway-request-transforms`（**必须**，否则插件不能改请求） |

### 第 5 步：配置上游供应商

`供应商` → 添加你的真实上游（如 DeepSeek），填 base URL + API Key + 模型名。
CCR 入站地址固定为 `http://127.0.0.1:3456`，入站 API Key 在 `API 密钥` 页面生成。

### 第 6 步：启动顺序

```
1) ccr start          ← 必须先起，插件才会加载
2) pi / omp / qwen    ← 再起 agent
```

插件在 CCR 启动时加载一次，**改了插件代码必须重启 CCR**（`ccr stop` → `ccr start`）。
⚠️ 停服务一定用 `ccr stop`，**不要直接杀进程**——会留下过期的 `runtime_state`，UI 就会报"连接已断开"。

---

## 2. 各 agent 需要改的配置

### pi

文件：`~/.pi/agent/models.json`（Windows: `C:\Users\Li\.pi\agent\models.json`）

```json
{
  "providers": {
    "ccr-gateway": {
      "baseUrl": "http://127.0.0.1:3456",
      "api": "anthropic-messages",
      "apiKey": "<CCR 入站 key>",
      "models": [
        {
          "type": "chat",
          "id": "deepseek/deepseek-v4-flash",
          "name": "DeepSeek V4 Flash (via CCR)",
          "reasoning": false,
          "input": ["text"],
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
          "contextWindow": 131072,
          "maxTokens": 8192
        }
      ]
    }
  }
}
```

用法：`pi -p "你好" --model "ccr-gateway/deepseek/deepseek-v4-flash"`

### omp

文件：`~/.omp/agent/models.yml`（omp v19 用 yml，不是 json）

```yaml
providers:
  ccr-gateway:
    baseUrl: http://127.0.0.1:3456
    api: anthropic-messages
    auth: apiKey
    apiKey: <CCR 入站 key>
    models:
      - id: deepseek/deepseek-v4-flash
        name: DeepSeek V4 Flash (via CCR)
        api: anthropic-messages
        reasoning: false
        input: [text]
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        contextWindow: 131072
        maxTokens: 8192
```

用法：`omp -p "你好" --model "ccr-gateway/deepseek/deepseek-v4-flash"`

### qwen-code（**v2.1 起真实链路回归通过**；接入配置支持两种方式）

源码依据：`packages/core/src/models/constants.ts` 把 `baseUrl` 映射到环境变量 `OPENAI_BASE_URL`、`apiKey` 映射到 `OPENAI_API_KEY`；`settings.json` 支持 `modelProviders` 自定义供应商。

方式 A（最简单，环境变量）：

```bash
set OPENAI_BASE_URL=http://127.0.0.1:3456/v1
set OPENAI_API_KEY=<CCR 入站 key>
qwen
```

方式 B（正式）：在 `~/.qwen/settings.json` 里用 `modelProviders` 定义一个 openai 协议供应商，`baseUrl` 指 CCR、`wireApi: "chat-completions"`。

> qwen-code 的匿名覆盖（身份句 / `.qwen` 配置目录 / 裸词 / `x-qwen-*`、`x-goog-api-client` 头）
> 已按 0.31.0 官方源码提取指纹并真实回归通过（见 CHANGELOG v2.1）。
> 首次接入建议先跑一次抓包验证（见第 4 节），确认你的版本没有新增指纹。

### kimi-code / opencode / Cline 等

同理：把各自的 base URL 指向 `http://127.0.0.1:3456`，协议选 Anthropic Messages（OpenAI 协议则用 `/v1`）。插件内置规则已覆盖 kimi（`You are Kimi…` + `X-Msh-Device-Id`）、opencode（`Opencode9`）、Cline、Claude Code。

---

## 3. 后续怎么让 agent 修改插件

### 改哪里

只改 `index.mjs` 顶部的 `DEFAULT_CONFIG`：

| 想加什么 | 改哪个字段 |
|---|---|
| 新的身份句规则 | `rules` 数组加一条 `{ pattern: "正则", replacement: "__NEUTRAL__" 或文本 }` |
| 多删某个指纹头 | `headerDenyPatterns` 加正则（小写匹配，如 `"^x-foo-"`） |
| 换统一 UA | `canonicalUserAgent`（设 `null` 则直接删掉 UA） |
| 换中性文案 | `neutralIdentity` |
| 保护某个头不被删 | `headerAllowList` 加头名 |

也可以不改代码：在 UI 插件的「高级设置」里写 `config` JSON，会**覆盖**同名默认值。

### 改完怎么生效

```bash
ccr stop && ccr start     # 插件只在启动时加载
node --test test/anonymize.test.mjs   # 跑单元测试（15 项）
```

### 怎么验证真的生效（务必做）

```bash
cd ccr-live-test
node capture-proxy.mjs        # 起抓包代理 :9911
# 把 CCR 供应商的 base URL 临时指向 http://127.0.0.1:9911/chat/completions
# 发一条真实请求，然后看：
cat captures/upstream-*.jsonl | tail -1
```

检查三件事：① UA 是否为 `coding-cli/1.0` ② 有无 `x-stainless-*` ③ system 里身份句是否已中性化。

### 给 AI 的提示词模板

> 插件文件：`C:\Users\Li\Downloads\GitHub\NiMing\proxy\ccr-anonymize-plugin\index.mjs`，CCR 插件契约 `GatewayPluginRequestTransform`（transform 在转发上游前执行，返回 `{body, headers}`，header 值置 `null` 即删除）。
> 请在 `DEFAULT_CONFIG.rules` 里新增规则，剥离 XXX 客户端的身份句「<粘贴原文>」，**只替换身份句，不要动工具协议段和用户内容**。
> 改完运行 `node --test test/anonymize.test.mjs` 并补一条测试用例，然后告诉我需要重启 CCR。

---

## 4. 已知残留（v2.1 后更新）

| 问题 | 说明 | 状态 |
|---|---|---|
| body 里的品牌安装路径 | `…\@earendil-works\pi-coding-agent\…`、`~/.qwen\…` 等 | ✅ 已处理（v2.0 路径策略 + v2.1 配置目录/scope 厂商名） |
| body 里的 Node 版本 | `v24.22.1` 出现在路径中 | ✅ 已处理（痕迹规则） |
| body 里的用户项目路径 / cwd | `C:\Users\Li\…`，含用户名 | ⚠️ 按需求保留（模型写工程必须用真实路径，明确取舍） |
| CCR 请求日志里的被删头原值 | 路由轨迹 before 值、request_headers 列 | ✅ 已处理（`patch-ccr-log-privacy.mjs`，npm 更新后重跑） |
| omp 的 `omp://` 协议字样 | 4 处，删了工具调用会失灵 | 保留（功能取舍） |
| 工具清单指纹 | pi 16 个 / omp 11 个，比对即可反推客户端 | 需工具重命名 + 诱饵工具（成本高，参考 9router 的 claudeCloaking） |

**一句话：显式身份标记（UA / 指纹头 / 身份句 / 品牌路径）已 100% 清除；工具集合、消息结构仍是可推断指纹，"完全匿名"不存在。**
