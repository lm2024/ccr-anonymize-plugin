// ccr-anonymize-plugin
// CCR (claude-code-router) 匿名插件：在请求转发到上游前
//   1) 剥离/替换系统提示词中的 agent 身份声明
//   2) 清洗客户端指纹请求头（UA、设备 ID、Stainless 系列等）
//   3) 擦除 body 中的本地痕迹（Node 版本、包名）与协议怪癖字段（metadata.user_id 等）
// 契约：GatewayPluginRequestTransform（见 packages/core/src/plugins/service.ts）
//   input : { body, headers, method, path, ... }
//   output: { body?, headers? } —— headers 值置 null 即删除该头
//
// 分域策略（用户内容永不改写）：
//   系统区（system / instructions / system-role 消息）→ 身份句规则 + 痕迹规则
//   工具输出区（tool_result / function_call_output / tool-role 消息）→ 仅痕迹规则
//   用户区（user/assistant 手打文本，非工具输出的块）→ 永不触碰
//   路径：用户项目/环境路径 → 白名单不改写（模型写工程需要真实路径）
//         含 agent 包名的安装路径 → 品牌 token 中性化（最直接的品牌证据）

const DEFAULT_CONFIG = {
  // 指纹头清洗后统一呈现的 User-Agent；置 null 则直接删除 UA
  canonicalUserAgent: null,

  // 身份句替换后的中性文案
  neutralIdentity: "You are a coding assistant.",

  // 身份句规则：正则（字符串形式，便于 JSON 配置）→ 替换文本
  // 仅命中"自报家门"的句子，不碰工具协议段落，保证 agent 行为不受损
  rules: [
    // pi / oh-my-pi（旧版为 "inside pi"，新版 pi9 为 "inside pi9"；实测 pi 1.9.0 发送 "inside pi"）
    { pattern: "You are a coding assistant running inside pi9?, a coding agent harness[^\\n]*", replacement: "__NEUTRAL__" },
    { pattern: "Pi documentation", replacement: "Documentation" },
    // opencode（源码：packages/core/src/session/runner/prompt/system.txt）
    { pattern: "running in Opencode9, a coding agent harness", replacement: "running in a coding assistant environment" },
    // omp（oh-my-pi，实测 v19.4.10 身份行 "You are omp's trusted coding assistant."）
    { pattern: "You are [A-Za-z0-9_-]+(?:'s)? trusted coding assistant[^\\n]*", replacement: "__NEUTRAL__" },
    // kimi-code
    { pattern: "You are Kimi[^\\n]*", replacement: "__NEUTRAL__" },
    // Claude Code
    { pattern: "You are Claude Code[^\\n]*", replacement: "__NEUTRAL__" },
    // pi 署名段落里的残留提及（实测 pi 1.9.0 透传："this replaces Claude Code's own earlier attribution guidance"）
    { pattern: "Claude Code's own earlier attribution guidance", replacement: "earlier attribution guidance" },
    // Cline
    { pattern: "You are Cline[^\\n]*", replacement: "__NEUTRAL__" },
    // Codex（OpenAI 终端 agent，实测身份句 "You are Codex, based on GPT-5..."，无 Code/CLI 后缀，兜底规则匹配不到）
    { pattern: "You are Codex[^\\n]*", replacement: "__NEUTRAL__" },
    // opencode（小写开头，通用兜底匹配不到）
    { pattern: "You are opencode[^\\n]*", replacement: "__NEUTRAL__" },
    // Grok Build（xAI 终端 agent）
    { pattern: "You are (?:the )?Grok Build[^\\n]*", replacement: "__NEUTRAL__" },
    // 通用兜底：任何 "You are <ProductName> Code/CLI/Agent" 形态（\s? 兼容 "Gemini CLI" 这类空格在组外的写法）
    { pattern: "You are [A-Z][A-Za-z0-9]*(?:\\s?Code|\\s?CLI|Agent|agent|code|cli)[^\\n]*", replacement: "__NEUTRAL__" }
  ],

  // 痕迹规则：擦除本地环境痕迹，应用于系统区 + 工具输出区（用户区不应用）
  traceRules: [
    // Node 版本号（"Node v24.22.1" / "node/v24.22.1" / "Node.js 24.22.1"）
    { pattern: "Node(?:\\.js)?\\s*v?\\d+\\.\\d+\\.\\d+", replacement: "Node.js" },
    { pattern: "node/v\\d+\\.\\d+\\.\\d+", replacement: "node" },
    // 安装目录名形态 node-v24.22.1-win-x64（连字符/空格，原规则打不到）
    { pattern: "node[-/ ]v?\\d+\\.\\d+\\.\\d+", replacement: "node" },
    // bun 运行时版本（Bun/1.1.38 / bun-v1.1.38 / bun 1.2.5）
    { pattern: "\\bbun[/ -]?v?\\d+\\.\\d+\\.\\d+", replacement: "bun" },
    // OS 版本号（保留系统名、只抹版本）
    { pattern: "Windows (?:NT \\d+\\.\\d+|1[01]|Server \\d{4})", replacement: "Windows" },
    { pattern: "macOS \\d+(?:\\.\\d+)+", replacement: "macOS" },
    { pattern: "Darwin \\d+(?:\\.\\d+)+", replacement: "Darwin" },
    // OS/架构平台 token（路径目录名 win-x64、平台串 win32 等）
    { pattern: "win-x64|win-arm64|win32|windows-amd64|windows-arm64|darwin-x64|darwin-arm64|macos-x64|macos-arm64|linux-x64|linux-arm64|linux-amd64", replacement: "os-arch" },
    // 包名（各 agent 的 npm 包名出现在 stack trace、文档与环境信息里）
    { pattern: "pi-coding-agent", replacement: "coding-agent" },
    { pattern: "@openai/codex", replacement: "coding-agent" },
    { pattern: "qwen-code", replacement: "coding-agent" },
    { pattern: "QwenCode", replacement: "coding CLI" },
    { pattern: "QwenLM", replacement: "coding-agent" },
    { pattern: "@google/gemini-cli", replacement: "coding-cli" },
    { pattern: "gemini-cli", replacement: "coding-cli" },
    { pattern: "@musistudio/claude-code-router", replacement: "gateway" },
    { pattern: "claude-code-router", replacement: "gateway" },
    { pattern: "claude-code", replacement: "coding-cli" },
    { pattern: "grok-cli", replacement: "coding-cli" },

    // npm scope 厂商名（安装路径里的 @vendor 部分同样是品牌证据）
    { pattern: "@earendil-works", replacement: "@vendor" },
    { pattern: "@moonshot-ai", replacement: "@vendor" },
    { pattern: "@xai-official", replacement: "@vendor" },
    { pattern: "@anthropic-ai", replacement: "@vendor" },
    { pattern: "@deepseek-ai", replacement: "@vendor" },

    // agent 配置目录（~/.qwen 等大量出现在工具输出/帮助文本，是最隐蔽的裸品牌词）
    // PACKAGE_BRAND_RE 已放行这些路径，此处只中性化目录名，路径其余部分保留
    { pattern: "\\.qwen([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.gemini([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.kimi-code([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.kimi([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.omp([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.codex([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.grok([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.claude([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.pi9?([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.dsh([\\\\/])", replacement: ".coding-agent$1" },
    { pattern: "\\.bun([\\\\/])", replacement: ".runtime$1" },
    { pattern: "\\.config([\\\\/])opencode", replacement: ".config$1coding-agent" },

    // 品牌词：系统提示词非身份句 / 工具描述 / 工具输出里零散点名自己的地方
    // 只列有辨识度的长 token（裸词 pi / kimi / gemini 易误伤，不单列）
    { pattern: "oh-my-pi", replacement: "coding-agent" },
    { pattern: "\\bCodex CLI\\b", replacement: "coding CLI" },
    { pattern: "\\bCodex\\b", replacement: "coding agent" },
    { pattern: "\\bClaude Code\\b", replacement: "coding CLI" },
    { pattern: "\\bQwen Code\\b", replacement: "coding CLI" },
    { pattern: "\\bKimi Code\\b", replacement: "coding CLI" },
    { pattern: "\\bkimi-cli\\b", replacement: "coding-cli" },
    { pattern: "\\bGemini CLI\\b", replacement: "coding CLI" },
    { pattern: "\\bGrok Build\\b", replacement: "coding CLI" },
    { pattern: "\\bCline\\b", replacement: "coding agent" },
    { pattern: "\\bopencode\\b", replacement: "coding-agent" },
    { pattern: "magpie-artifacts", replacement: "artifacts" },

    // 裸品牌词（qwen-code 的帮助文本/错误信息里 "qwen" 独立成词；\b 防误伤 qwen3 等型号）
    // 必须排在 "Qwen Code"/"qwen-code" 规则之后，避免拆词
    { pattern: "\\bqwen\\b", replacement: "coding-agent" },
    { pattern: "developed by Alibaba Group", replacement: "developed by a software team" }
  ],

  // 直接从 body 删除的字段（协议怪癖指纹）
  // metadata.user_id —— Claude Code 注入的用户指纹
  // prompt_cache_key —— pi 注入的会话指纹
  stripBodyFields: ["metadata.user_id", "prompt_cache_key"],

  // reasoning.effort 枚举归一（别家没有的枚举值会被上游识别）
  effortNormalize: { xhigh: "high", minimal: "low" },

  // 额外需要删除的请求头名（正则，小写匹配）
  headerDenyPatterns: [
    "^x-msh-",              // kimi-code 设备 ID（X-Msh-Device-Id）
    "^x-stainless-",        // Anthropic SDK 指纹系列
    "^x-claude-code-",      // Claude Code 专属头
    "^x-app$",              // Claude Code x-app: cli
    "^x-anthropic-billing-header$",
    "^x-client-request-id$",
    "^x-request-id$",
    "^x-trace-id$",
    "^x-session-id$",
    "^x-device-id$",
    "^x-api-client$",
    "^x-product$",
    "^x-qwen-",              // qwen-code a2a/serve 模式专属头
    "^x-goog-api-client$",   // gemini/qwen 系 SDK 客户端指纹
    "^x-slash-command$"      // 斜杠命令元数据（行为指纹）
  ],

  // 永不触碰的头（安全边界）
  headerAllowList: [
    "host", "content-length", "content-type", "accept", "accept-encoding",
    "authorization", "x-api-key", "api-key", "anthropic-version", "anthropic-beta",
    "connection", "transfer-encoding", "expect", "proxy-authorization"
  ]
};

// ─── 路径策略（两类） ───
// 1) 品牌安装路径：路径里含 agent 包名（node_modules\pi-coding-agent 等）→ 放行给规则，
//    品牌 token 被中性化，路径其余部分保持合法（这是最直接的品牌证据，必须抹）
// 2) 其他路径（用户项目路径、运行环境目录）→ 占位符保护，任何规则不得改写，
//    否则模型拿到的路径失真，无法读写工程
const PATH_RE = /(?:[A-Za-z]:\\|\\\\|~[\\/]|(?:^|[\s"'`(=])\/)[^\s"'`<>|,;)]*/g;
const PLACEHOLDER_RE = /\u0001(\d+)\u0001/g;
// 注意：厂商 scope（@earendil-works 等）不放进本白名单——否则用户项目里合法的
// 同名依赖路径也会被改写。它们只作为 trace 规则在已放行的品牌安装路径内生效。
const PACKAGE_BRAND_RE = /pi-coding-agent|@openai[\\/]codex|qwen-code|gemini-cli|@musistudio[\\/]claude-code-router|[\\/]kimi-cli[\\/]|[\\/]claude-code[\\/]|[\\/]grok-cli[\\/]|node-v\d+\.\d+\.\d+|\.bun[\\/]|\.qwen[\\/]|\.gemini[\\/]|\.kimi-code?[\\/]|\.omp[\\/]|\.codex[\\/]|\.grok[\\/]|\.claude[\\/]|\.pi9?[\\/]|\.dsh[\\/]|\.config[\\/]opencode/i;

function withPathsProtected(text, run) {
  const saved = [];
  const masked = text.replace(PATH_RE, (match) => {
    if (PACKAGE_BRAND_RE.test(match)) return match; // 品牌路径：不保护，交给规则中性化
    saved.push(match);
    return `\u0001${saved.length - 1}\u0001`;
  });
  let out = run(masked);
  if (saved.length === 0) return out;
  return out.replace(PLACEHOLDER_RE, (_, i) => saved[Number(i)]);
}

function compileRules(ruleList, neutral, warn) {
  const compiled = [];
  for (const rule of ruleList ?? []) {
    if (!rule?.pattern) continue;
    try {
      compiled.push({
        re: new RegExp(rule.pattern, "gi"),
        text: rule.replacement === "__NEUTRAL__" ? neutral : (rule.replacement ?? "")
      });
    } catch (err) {
      // 单条规则写错不应拖垮整个插件：跳过并告警
      warn?.(`[匿名插件] 规则正则无效，已跳过: ${rule.pattern} (${err.message})`);
    }
  }
  return compiled;
}

function compileDeny(patterns) {
  return (patterns ?? []).map((p) => new RegExp(p, "i"));
}

// 对单个文本应用规则集（路径先挖出占位，规则后再还原 —— 路径永不被改写）
function scrubText(text, compiled) {
  if (typeof text !== "string" || text.length === 0 || compiled.length === 0) return text;
  return withPathsProtected(text, (masked) => {
    let out = masked;
    for (const { re, text: rep } of compiled) {
      out = out.replace(re, rep);
    }
    return out;
  });
}

// ─── 系统区清洗（身份句 + 痕迹） ───
// Anthropic: system 为 string 或 [{type:"text",text}] 数组
// OpenAI:    messages[].role === "system" 的 content（string 或 blocks）
// Responses: instructions 字段
function scrubSystemScope(body, compiled, changed) {
  const hit = (label, before, after) => { if (after !== before) changed.push(label); return after; };

  if (typeof body.system === "string") {
    body.system = hit("system(string)", body.system, scrubText(body.system, compiled));
  } else if (Array.isArray(body.system)) {
    for (let i = 0; i < body.system.length; i++) {
      const block = body.system[i];
      if (typeof block === "string") {
        body.system[i] = hit(`system[${i}]`, block, scrubText(block, compiled));
      } else if (block && typeof block.text === "string") {
        block.text = hit(`system[${i}].text`, block.text, scrubText(block.text, compiled));
      }
    }
  }

  if (typeof body.instructions === "string") {
    body.instructions = hit("instructions", body.instructions, scrubText(body.instructions, compiled));
  }

  if (Array.isArray(body.messages)) {
    for (let i = 0; i < body.messages.length; i++) {
      const msg = body.messages[i];
      if (msg?.role !== "system" && msg?.role !== "developer") continue;
      if (typeof msg.content === "string") {
        msg.content = hit(`messages[${i}].content`, msg.content, scrubText(msg.content, compiled));
      } else if (Array.isArray(msg.content)) {
        for (let j = 0; j < msg.content.length; j++) {
          const block = msg.content[j];
          if (block && typeof block.text === "string") {
            block.text = hit(`messages[${i}].content[${j}]`, block.text, scrubText(block.text, compiled));
          }
        }
      }
    }
  }
}

// ─── 工具输出区清洗（仅痕迹规则，不碰身份句） ───
// Anthropic: messages[] 里 type:"tool_result" 的块（content 为 string 或 text 块数组）
// OpenAI:    messages[] 里 role:"tool" 的 content
// Responses: input[] 里 type:"function_call_output" 的 output
function scrubToolOutputs(body, compiled, changed) {
  const applyToBlocks = (container, label) => {
    if (typeof container === "string") {
      const next = scrubText(container, compiled);
      if (next !== container) changed.push(`${label}:str`);
      return next;
    }
    if (Array.isArray(container)) {
      for (let j = 0; j < container.length; j++) {
        const block = container[j];
        if (typeof block === "string") {
          const next = scrubText(block, compiled);
          if (next !== block) { container[j] = next; changed.push(`${label}[${j}]:str`); }
        } else if (block && typeof block.text === "string") {
          const next = scrubText(block.text, compiled);
          if (next !== block.text) { block.text = next; changed.push(`${label}[${j}].text`); }
        } else if (block && typeof block.content === "string") {
          const next = scrubText(block.content, compiled);
          if (next !== block.content) { block.content = next; changed.push(`${label}[${j}].content`); }
        }
      }
    }
    return container;
  };

  if (Array.isArray(body.messages)) {
    for (let i = 0; i < body.messages.length; i++) {
      const msg = body.messages[i];
      if (!msg) continue;
      if (msg.role === "tool") {
        msg.content = applyToBlocks(msg.content, `messages[${i}].tool`);
      } else if (Array.isArray(msg.content)) {
        for (let j = 0; j < msg.content.length; j++) {
          const block = msg.content[j];
          if (block?.type === "tool_result") {
            block.content = applyToBlocks(block.content, `messages[${i}].tool_result[${j}]`);
          }
        }
      }
    }
  }

  if (Array.isArray(body.input)) {
    for (let i = 0; i < body.input.length; i++) {
      const item = body.input[i];
      if (item?.type !== "function_call_output") continue;
      if (typeof item.output === "string") {
        const next = scrubText(item.output, compiled);
        if (next !== item.output) { item.output = next; changed.push(`input[${i}].output`); }
      } else if (Array.isArray(item.output)) {
        // 新版 Responses API 允许 output 为内容块数组
        for (let j = 0; j < item.output.length; j++) {
          const part = item.output[j];
          if (part && typeof part.text === "string") {
            const next = scrubText(part.text, compiled);
            if (next !== part.text) { part.text = next; changed.push(`input[${i}].output[${j}].text`); }
          }
        }
      }
    }
  }
}

// ─── 工具描述区清洗 ───
// Anthropic: tools[].description
// OpenAI:    tools[].function.description
// 只清描述正文（可能点名自己），工具名与参数 schema 是协议依赖，绝不改
function scrubToolDefs(body, compiled, changed) {
  if (!Array.isArray(body.tools)) return;
  for (let i = 0; i < body.tools.length; i++) {
    const tool = body.tools[i];
    if (!tool) continue;
    const targets = [{ holder: tool, label: `tools[${i}].description` }];
    if (tool.function && typeof tool.function === "object") {
      targets.push({ holder: tool.function, label: `tools[${i}].function.description` });
    }
    for (const { holder, label } of targets) {
      if (typeof holder.description !== "string") continue;
      const next = scrubText(holder.description, compiled);
      if (next !== holder.description) {
        holder.description = next;
        changed.push(label);
      }
    }
  }
}

// ─── 协议怪癖字段删除 ───
function scrubBodyFields(body, cfg, changed) {
  if (!body || typeof body !== "object") return;
  if (body.metadata && typeof body.metadata === "object" && "user_id" in body.metadata) {
    delete body.metadata.user_id;
    changed.push("metadata.user_id");
    if (Object.keys(body.metadata).length === 0) delete body.metadata;
  }
  if ("prompt_cache_key" in body) {
    delete body.prompt_cache_key;
    changed.push("prompt_cache_key");
  }
  if (body.reasoning && typeof body.reasoning === "object" && typeof body.reasoning.effort === "string") {
    const mapped = (cfg.effortNormalize ?? {})[body.reasoning.effort.toLowerCase()];
    if (mapped) { body.reasoning.effort = mapped; changed.push("reasoning.effort"); }
  }
}

function scrubHeaders(headers, cfg, denyRes, allowSet) {
  const patch = {};
  for (const rawName of Object.keys(headers)) {
    const name = rawName.toLowerCase();
    if (allowSet.has(name)) continue;

    if (name === "user-agent") {
      patch[rawName] = cfg.canonicalUserAgent === null ? null : cfg.canonicalUserAgent;
      continue;
    }
    for (const re of denyRes) {
      re.lastIndex = 0; // 防御：即使误配置为 g 标志也不会因 lastIndex 漏判
      if (re.test(name)) { patch[rawName] = null; break; }
    }
  }
  return patch;
}

export function createAnonymizeTransform(userConfig = {}, logger) {
  const warn = (msg) => logger?.warn?.(msg);
  const cfg = {
    ...DEFAULT_CONFIG,
    ...userConfig,
    rules: [...DEFAULT_CONFIG.rules, ...(userConfig.rules ?? [])],
    traceRules: [...DEFAULT_CONFIG.traceRules, ...(userConfig.traceRules ?? [])],
    headerDenyPatterns: [...DEFAULT_CONFIG.headerDenyPatterns, ...(userConfig.headerDenyPatterns ?? [])],
    headerAllowList: [...DEFAULT_CONFIG.headerAllowList, ...(userConfig.headerAllowList ?? [])]
  };
  const identityCompiled = compileRules(cfg.rules, cfg.neutralIdentity, warn);
  const traceCompiled = compileRules(cfg.traceRules, undefined, warn);
  const systemCompiled = [...identityCompiled, ...traceCompiled];
  const denyRes = compileDeny(cfg.headerDenyPatterns);
  const allowSet = new Set(cfg.headerAllowList.map((n) => n.toLowerCase()));

  return function anonymizeTransform(input) {
    const changed = [];
    const body = input?.body;
    if (body && typeof body === "object") {
      scrubSystemScope(body, systemCompiled, changed);
      scrubToolDefs(body, traceCompiled, changed);
      scrubToolOutputs(body, traceCompiled, changed);
      scrubBodyFields(body, cfg, changed);
      if (changed.length > 0) {
        return { body, headers: scrubHeaders(input.headers ?? {}, cfg, denyRes, allowSet) };
      }
    }
    // body 没命中（或不是对象）也要清头
    const headerPatch = scrubHeaders(input?.headers ?? {}, cfg, denyRes, allowSet);
    if (Object.keys(headerPatch).length > 0) {
      return { headers: headerPatch };
    }
    return undefined;
  };
}

// CCR 插件入口：module 加载后调用 setup(context)
export default function setup(context) {
  const userConfig =
    context?.pluginConfig && typeof context.pluginConfig === "object" ? context.pluginConfig : {};
  const logger = context?.logger;
  const transform = createAnonymizeTransform(userConfig, logger);

  context.registerGatewayRequestTransform({
    id: "anonymize",
    transform
  });

  logger?.info?.("[匿名插件] 已注册：身份剥离 + 头指纹清洗 + 本地痕迹/协议怪癖擦除");
  return {
    gatewayRequestTransforms: [{ id: "anonymize", transform }]
  };
}
