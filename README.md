# ccr-anonymize-plugin

CCR (claude-code-router) 匿名插件。在请求转发到上游前：

1. **系统提示词身份剥离**——只替换"自报家门"的身份句（pi9 / Opencode9 / Kimi / Claude Code / Cline 等），不碰工具协议与用户内容，不影响 agent 行为
2. **请求头指纹清洗**——UA 规范化为统一值，删除设备 ID / X-Stainless-* / x-app / billing 头等指纹，认证与协议头不受影响

各版本改动内容与完整测试过程见 [CHANGELOG.md](CHANGELOG.md)。

## 测试

```bash
node --test test/anonymize.test.mjs      # 单元测试 36 项
node test/e2e-verify.mjs                 # 端到端验证（模拟 CCR 加载链路）
node patch-ccr-log-privacy.mjs           # CCR 日志脱敏补丁（幂等，npm 更新后重跑）
CCR_KEY=sk-ccr-xxx node test/live-agent-regression.mjs   # 10 agent 真实链路回归（需 CCR 运行中）
```

## 接入 CCR

在 CCR 的插件配置（UI 插件页加载本地模块，或配置文件 `plugins` 数组）加入：

```json
{
  "id": "anonymize",
  "module": "C:/Users/Li/Downloads/GitHub/NiMing/proxy/ccr-anonymize-plugin/index.mjs",
  "enabled": true,
  "surfaces": { "gateway": true },
  "permissions": ["trusted-code", "gateway-request-transforms"],
  "config": {
    "canonicalUserAgent": "coding-cli/1.0",
    "neutralIdentity": "You are a coding assistant."
  }
}
```

## 自定义规则（config 字段）

| 字段 | 说明 |
|---|---|
| `canonicalUserAgent` | 清洗后的统一 UA；`null` 表示直接删除 UA 头 |
| `neutralIdentity` | 身份句替换后的中性文案 |
| `rules[]` | 追加身份句规则：`{ pattern, replacement }`，`replacement` 为 `"__NEUTRAL__"` 时使用 neutralIdentity |
| `headerDenyPatterns[]` | 追加要删除的请求头名正则（小写匹配） |
| `headerAllowList[]` | 追加永不触碰的请求头名 |

内置规则已覆盖（基于本地 agent 源码 + **真实抓包**提取）：pi 1.9.0（`inside pi` 身份句）、pi9（`inside pi9` + Pi documentation）、omp（`You are omp's trusted coding assistant` / 通用 `X's trusted coding assistant`）、opencode（Opencode9）、kimi-code（You are Kimi + X-Msh-Device-Id）、Claude Code（身份句 + x-app/X-Stainless-*/billing 头）、Cline，以及通用 `You are Xxx Code/CLI/Agent` 兜底。

qwen-code 专项（0.31.0 源码提取）：身份句 `You are Qwen Code ... developed by Alibaba Group`、`.qwen` 配置目录路径、裸词 `qwen`（不影响 qwen3 等型号名）、`QwenCode`/`QwenLM`/`claude-code`/`grok-cli` 包名、npm scope 厂商名（@earendil-works/@moonshot-ai/@xai-official/@anthropic-ai/@deepseek-ai → @vendor）、`x-qwen-*`/`x-goog-api-client`/`x-slash-command` 头。

## CCR 日志侧补丁（patch-ccr-log-privacy.mjs）

CCR 自带的请求日志会把**被删除请求头的原始值**记入路由轨迹（trace_json 的 before 值），
request_headers 列也只对认证头打码——agent 指纹在本地日志仍可见。
本补丁把 CCR 的脱敏正则扩展到指纹头名（UA/x-stainless/x-msh/device-id/x-app/x-qwen/...），
值一律 `[redacted]`。只改本地已安装的 bundle，npm 更新后重新运行即可（幂等）。

## 真实链路验证结果（2026-12-10，DeepSeek 上游实测）

| agent | 模式 | UA | 指纹头 | system 身份行 | 结论 |
|---|---|---|---|---|---|
| pi 1.9.0 | 直连（基线） | `pi/1.9.0 (win32; node/24; x64)` | 8 个 x-stainless-* | `inside pi, a coding agent harness` | 未匿名 |
| pi 1.9.0 | CCR+插件 | `coding-cli/1.0` | ✅ 全部清除 | `You are a coding assistant.` | ✅ 匿名 |
| omp 19.4.10 | CCR+插件 | `coding-cli/1.0` | ✅ 清除 | `You are a coding assistant.` | ✅ 匿名* |

*omp 的工具协议文档（`omp://` scheme）仍含 4 处 "omp" 字样——删除会破坏其工具调用，为功能取舍保留。

已知取舍：`anthropic-dangerous-direct-browser-access` 头透传（SDK 行为标记，非身份指纹）。

## 设计边界

- 只命中身份声明句，正则均锚定 "You are ..." 或产品名，避免误伤路径、代码与用户指令
- 返回 `undefined` 时零开销透传（CCR 契约：无补丁 = 不改）
- headers 返回值为增量补丁：`null` 删除，未提及的键由 CCR 保留
- 白名单硬保护：`authorization` / `x-api-key` / `anthropic-version` / `content-type` 等永不被删
