// ccr-anonymize-plugin 测试
// 运行: node --test test/anonymize.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createAnonymizeTransform, default as setup } from "../index.mjs";

const t = createAnonymizeTransform();

function mockContext() {
  const registered = [];
  const logs = [];
  return {
    registered,
    logs,
    context: {
      pluginConfig: {},
      logger: { info: (m) => logs.push(m), warn: () => {}, error: () => {}, debug: () => {} },
      registerGatewayRequestTransform: (reg) => registered.push(reg)
    }
  };
}

// ─── 系统提示词：身份句剥离（源码实测标记） ───

test("pi: preamble 身份句被替换为中性文案", () => {
  const body = {
    system: "You are a coding assistant running inside pi9, a coding agent harness. Help users inspect files, run commands, and modify code."
  };
  const out = t({ body, headers: {} });
  assert.ok(out.body.system.startsWith("You are a coding assistant."), out.body.system);
  assert.ok(!out.body.system.includes("pi9"));
});

test("pi: docs 段的 Pi documentation 被中性化，其余内容不碰", () => {
  const body = {
    system: [
      { type: "text", text: "Pi documentation (read only when the user asks about the harness):\n- Main documentation: docs/README.md" },
      { type: "text", text: "<tools>\n- read: Read a file\n</tools>" }
    ]
  };
  const out = t({ body, headers: {} });
  assert.ok(!out.body.system[0].text.includes("Pi documentation"));
  assert.ok(out.body.system[0].text.includes("docs/README.md")); // 路径不被破坏
  assert.ok(out.body.system[1].text.includes("- read: Read a file")); // 工具协议不动
});

test("opencode: Opencode9 身份被替换", () => {
  const body = {
    system: "You are an AI agent running in Opencode9, a coding agent harness. Help the user accomplish their goals."
  };
  const out = t({ body, headers: {} });
  assert.ok(!out.body.system.includes("Opencode9"));
  assert.ok(out.body.system.startsWith("You are an AI agent"));
});

test("kimi: You are Kimi 被替换", () => {
  const body = { system: "You are Kimi Code, created by Moonshot AI." };
  const out = t({ body, headers: {} });
  assert.equal(out.body.system, "You are a coding assistant.");
});

test("claude code: You are Claude Code 被替换", () => {
  const body = { system: "You are Claude Code, Anthropic's official CLI for Claude." };
  const out = t({ body, headers: {} });
  assert.equal(out.body.system, "You are a coding assistant.");
});

test("cline: You are Cline 被替换", () => {
  const body = { system: "You are Cline, a software engineering agent." };
  const out = t({ body, headers: {} });
  assert.equal(out.body.system, "You are a coding assistant.");
});

test("用户自定义身份句不被误伤（'You are a Spanish teacher' 保留）", () => {
  const body = { system: "You are a Spanish teacher. Answer in Spanish." };
  const out = t({ body, headers: {} });
  // 无任何命中时按 CCR 契约返回 undefined（body 保持原样）
  assert.ok(out === undefined || out.body.system === body.system);
});

test("OpenAI 形态: messages[].role=system + instructions 都被处理", () => {
  const body = {
    instructions: "You are Kimi, a helpful assistant.",
    messages: [{ role: "system", content: "You are Claude Code, Anthropic's official CLI for Claude." }]
  };
  const out = t({ body, headers: {} });
  assert.equal(out.body.instructions, "You are a coding assistant.");
  assert.equal(out.body.messages[0].content, "You are a coding assistant.");
});

test("user 内容永不被改写", () => {
  const body = {
    system: "You are Kimi Code.",
    messages: [{ role: "user", content: "Please roleplay as You are Kimi Code, the assistant." }]
  };
  const out = t({ body, headers: {} });
  assert.equal(out.body.messages[0].content, "Please roleplay as You are Kimi Code, the assistant.");
});

// ─── 请求头清洗 ───

test("kimi 设备 ID 头被删除，UA 被规范化", () => {
  const headers = {
    "User-Agent": "pi/0.55.0 (linux; node v22; x64)",
    "X-Msh-Device-Id": "dev-abc123",
    "content-type": "application/json",
    "authorization": "Bearer sk-xxx",
    "anthropic-version": "2023-06-01"
  };
  const out = t({ body: { system: "You are Kimi Code." }, headers });
  // CCR 契约：返回的 headers 是补丁，仅含需修改/删除的键（null=删除），未提及的保留
  // UA 策略：直接删除（canonicalUserAgent=null），不伪造任何值
  assert.equal(out.headers["User-Agent"], null);
  assert.equal(out.headers["X-Msh-Device-Id"], null);
  assert.equal("content-type" in out.headers, false); // 白名单头不出现在补丁中 = 原样保留
  assert.equal("authorization" in out.headers, false);
  assert.equal("anthropic-version" in out.headers, false);
});

test("Claude Code 指纹头全被删除", () => {
  const headers = {
    "user-agent": "claude-cli/2.1.193 (external, cli)",
    "x-app": "cli",
    "X-Stainless-Arch": "arm64",
    "X-Stainless-Os": "Linux",
    "x-anthropic-billing-header": "cc_version=2.1.81.a1b",
    "x-claude-code-agent-id": "agent-1",
    "x-client-request-id": "req-1"
  };
  const out = t({ body: { system: "You are Claude Code, Anthropic's official CLI for Claude." }, headers });
  assert.equal(out.headers["user-agent"], null);
  for (const name of ["x-app", "X-Stainless-Arch", "X-Stainless-Os", "x-anthropic-billing-header", "x-claude-code-agent-id", "x-client-request-id"]) {
    assert.equal(out.headers[name], null, `${name} 应被删除`);
  }
});

test("body 未命中时仍清指纹头", () => {
  const out = t({ body: { system: "No identity here." }, headers: { "X-Msh-Device-Id": "dev-1" } });
  assert.equal(out.headers["X-Msh-Device-Id"], null);
  assert.equal(out.body, undefined);
});

test("完全干净时返回 undefined（零开销透传）", () => {
  const out = t({
    body: { system: "plain prompt" },
    headers: { "content-type": "application/json" }
  });
  assert.equal(out, undefined);
});

// ─── 本地痕迹与协议怪癖（分域策略） ───

test("系统区: Node 版本号被擦除", () => {
  const body = { system: "Environment: win32, Node v24.22.1, shell: powershell." };
  const out = t({ body, headers: {} });
  assert.ok(!out.body.system.includes("24.22.1"));
  assert.ok(out.body.system.includes("Node.js"));
});

test("工具输出: 品牌安装路径中的包名被中性化，项目路径原样保留", () => {
  const body = {
    system: "plain prompt",
    messages: [{
      role: "user",
      content: [{
        type: "tool_result",
        // 两类路径：品牌安装路径（必须抹品牌） + 用户项目路径（必须保留）
        content: "at C:\\Users\\Li\\AppData\\npm\\node_modules\\pi-coding-agent\\dist\\cli.js, engine node/v24.22.1\nC:\\Users\\Li\\project\\main.ts"
      }]
    }]
  };
  const out = t({ body, headers: {} });
  const text = out.body.messages[0].content[0].content;
  // 品牌证据：安装路径里的包名必须中性化（用户明确要求）
  assert.ok(text.includes("node_modules\\coding-agent\\dist\\cli.js"), text);
  assert.ok(!text.includes("pi-coding-agent"), text);
  assert.ok(!text.includes("node/v24.22.1"), text);
  // 功能证据：用户项目路径必须保持原样，否则模型写不了工程
  assert.ok(text.includes("C:\\Users\\Li\\project\\main.ts"), "项目路径必须保留");
});

test("路径策略: 无品牌的项目路径不被改写（POSIX / ~ / UNC）", () => {
  const body = {
    system: "env: /home/li/work/my-app/src and ~/.config/app/conf.toml and \\\\server\\share\\proj\\main.go"
  };
  const out = t({ body, headers: {} });
  if (out) {
    assert.equal(out.body.system, body.system);
  }
});

test("Responses 形态: function_call_output 里的痕迹被擦除", () => {
  const body = {
    instructions: "plain prompt",
    input: [{ type: "function_call_output", output: "ran with pi-coding-agent on Node v24.22.1" }]
  };
  const out = t({ body, headers: {} });
  assert.ok(!out.body.input[0].output.includes("pi-coding-agent"));
  assert.ok(!out.body.input[0].output.includes("24.22.1"));
});

test("用户手打内容永不被改写（含版本号也保留）", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: "我们项目要求 pi-coding-agent 跑在 Node v24.22.1 上" }]
  };
  const out = t({ body, headers: {} });
  // 全部无命中时按 CCR 契约返回 undefined（body 保持原样）
  const content = out === undefined ? body.messages[0].content : out.body.messages[0].content;
  assert.equal(content, "我们项目要求 pi-coding-agent 跑在 Node v24.22.1 上");
});

test("metadata.user_id 与 prompt_cache_key 被删除", () => {
  const body = {
    system: "plain prompt",
    metadata: { user_id: "user_abc123_session_xyz", other: "keep" },
    prompt_cache_key: "sess-9f83ka"
  };
  const out = t({ body, headers: {} });
  assert.equal("user_id" in out.body.metadata, false);
  assert.equal(out.body.metadata.other, "keep");
  assert.equal("prompt_cache_key" in out.body, false);
});

test("reasoning.effort 枚举归一: xhigh→high", () => {
  const body = { system: "plain prompt", reasoning: { effort: "xhigh", summary: "auto" } };
  const out = t({ body, headers: {} });
  assert.equal(out.body.reasoning.effort, "high");
  assert.equal(out.body.reasoning.summary, "auto");
});

// ─── 健壮性（脏输入不应让插件抛错） ───

test("body 为字符串/空/null 时不抛错，仍然清头", () => {
  for (const body of ["raw text body", "", null, undefined, 42]) {
    const out = t({ body, headers: { "X-Msh-Device-Id": "dev-1" } });
    assert.equal(out.headers["X-Msh-Device-Id"], null, `body=${String(body)} 时应照常清头`);
  }
});

test("pluginConfig 里写错正则不影响插件注册，其余规则照常生效", () => {
  const warned = [];
  const t2 = createAnonymizeTransform(
    { rules: [{ pattern: "([", replacement: "x" }] },
    { warn: (m) => warned.push(m) }
  );
  assert.equal(warned.length, 1);
  assert.ok(warned[0].includes("规则正则无效"));
  const out = t2({ body: { system: "You are Kimi Code." }, headers: {} });
  assert.equal(out.body.system, "You are a coding assistant.");
});

test("Responses 形态: output 为内容块数组时也能擦除痕迹", () => {
  const body = {
    instructions: "plain prompt",
    input: [{ type: "function_call_output", output: [{ type: "input_text", text: "ran pi-coding-agent on Node v24.22.1" }] }]
  };
  const out = t({ body, headers: {} });
  const text = out.body.input[0].output[0].text;
  assert.ok(!text.includes("pi-coding-agent"));
  assert.ok(!text.includes("24.22.1"));
});

test("系统提示词非身份句: 零散品牌词被中性化", () => {
  const body = {
    system: "This environment is provided by Codex CLI. Use the Codex sandbox.\nCline rules apply here.\nBuilt with OpenCode."
  };
  const out = t({ body, headers: {} });
  const s = out.body.system;
  assert.ok(!/Codex/i.test(s), s);
  assert.ok(!/\bCline\b/.test(s), s);
  assert.ok(!/opencode/i.test(s), s);
  assert.ok(s.includes("coding CLI"), s);
});

test("工具描述区: tools[].description 品牌词被中性化，工具名与 schema 不动", () => {
  const body = {
    system: "plain prompt",
    tools: [
      { name: "replace_in_file", description: "Cline's file edit tool, replaces text.", input_schema: { type: "object", properties: { path: { type: "string" } } } },
      { type: "function", function: { name: "apply_patch", description: "Codex applies patches via this tool.", parameters: {} } }
    ]
  };
  const out = t({ body, headers: {} });
  const s = JSON.stringify(out.body.tools);
  assert.ok(!/\bCline\b/.test(s), s);
  assert.ok(!/\bCodex\b/.test(s), s);
  assert.equal(out.body.tools[0].name, "replace_in_file", "工具名不能改");
  assert.equal(out.body.tools[1].function.name, "apply_patch", "工具名不能改");
});

test("工具输出: 品牌词同样被中性化", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: [{ type: "tool_result", content: "Error: OpenCode failed to load, Claude Code retry later" }] }]
  };
  const out = t({ body, headers: {} });
  const s = out.body.messages[0].content[0].content;
  assert.ok(!/OpenCode|Claude Code/i.test(s), s);
});

test("用户区: 手打的品牌词永不被改写", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: "帮我写个 Cline 和 Codex 的对比文档" }]
  };
  const out = t({ body, headers: {} });
  assert.ok(out === undefined || out.body.messages[0].content === "帮我写个 Cline 和 Codex 的对比文档");
});

// ─── 插件入口契约 ───

test("setup 按 CCR 契约注册 transform", () => {
  const { context, registered, logs } = mockContext();
  const reg = setup(context);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, "anonymize");
  assert.equal(typeof registered[0].transform, "function");
  assert.equal(reg.gatewayRequestTransforms[0].id, "anonymize");
  assert.ok(logs.some((m) => m.includes("匿名插件") || m.includes("ccr-anonymize")));
});

test("pluginConfig 自定义规则与默认规则叠加生效", () => {
  const { context, registered } = mockContext();
  context.pluginConfig = {
    neutralIdentity: "You are a generic assistant.",
    rules: [{ pattern: "You are Zcode[\\s\\S]*", replacement: "__NEUTRAL__" }]
  };
  setup(context);
  const t2 = registered[0].transform;
  const out = t2({ body: { system: "You are Zcode, a coding agent." }, headers: {} });
  assert.equal(out.body.system, "You are a generic assistant.");
  // 默认规则仍生效
  const out2 = t2({ body: { system: "You are Kimi Code." }, headers: {} });
  assert.equal(out2.body.system, "You are a generic assistant.");
});

// ─── qwen 泄漏修复回归（2026-12-22：qwen-code 0.31.0 源码提取） ───

test("qwen: 真实身份句（含 Alibaba Group）整行被中性化", () => {
  const body = {
    system: "You are Qwen Code, an interactive CLI agent developed by Alibaba Group, specializing in software engineering tasks. Your primary goal is to help users safely and efficiently, adhering strictly to the following instructions and utilizing your available tools.\n# Operating Principles\n..."
  };
  const out = t({ body, headers: {} });
  assert.ok(out.body.system.startsWith("You are a coding assistant."), out.body.system);
  assert.ok(!/Qwen|Alibaba/i.test(out.body.system), out.body.system);
});

test("qwen: 工具输出里的 .qwen 配置目录路径被中性化（此前被路径白名单保护导致泄漏）", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: [{ type: "tool_result", content: "error: this repository's C:\\Users\\Li\\.qwen\\settings.json turns bundler mode off; see ~/.qwen/statusline-command.sh for examples" }] }]
  };
  const out = t({ body, headers: {} });
  const s = out.body.messages[0].content[0].content;
  assert.ok(!/\.qwen[\\/]/i.test(s), s);
  assert.ok(s.includes("settings.json"), s); // 路径其余部分保留
});

test("qwen: 裸词 qwen 被中性化，qwen3 型号名不受影响，Qwen Code 不被拆词", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: [{ type: "tool_result", content: "run `qwen update`; model qwen3-max selected; Qwen Code extension loaded" }] }]
  };
  const out = t({ body, headers: {} });
  const s = out.body.messages[0].content[0].content;
  assert.ok(!/\bqwen\b/i.test(s), s);
  assert.ok(s.includes("qwen3-max"), s); // 型号名保留
  assert.ok(!/coding-agent Code/.test(s), s); // "Qwen Code" 整体替换，不拆词
});

test("qwen: 用户项目路径与用户手打 qwen 字样不被误伤", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: "我的项目在 D:\\projects\\qwen-portal，请解释 qwen 是什么" }]
  };
  const out = t({ body, headers: {} });
  if (out?.body) {
    assert.equal(out.body.messages[0].content, "我的项目在 D:\\projects\\qwen-portal，请解释 qwen 是什么");
  }
});

test("新指纹头: x-qwen-* / x-goog-api-client / x-slash-command 被删除", () => {
  const out = t({
    body: { system: "plain prompt" },
    headers: {
      "x-qwen-agent-id": "a1",
      "x-qwen-caller-id": "c1",
      "x-goog-api-client": "gl-js/1.0 qwen-code/0.31.0",
      "x-slash-command": "test"
    }
  });
  const patch = out.headers ?? out;
  assert.equal(patch["x-qwen-agent-id"], null);
  assert.equal(patch["x-qwen-caller-id"], null);
  assert.equal(patch["x-goog-api-client"], null);
  assert.equal(patch["x-slash-command"], null);
});

test("npm scope 厂商名: @earendil-works 等在品牌安装路径内被中性化", () => {
  const body = {
    system: "Main documentation: C:\\Users\\Li\\Downloads\\apps\\node-v24.22.1-win-x64\\node_modules\\@earendil-works\\pi-coding-agent\\README.md"
  };
  const out = t({ body, headers: {} });
  const s = out.body.system;
  assert.ok(!/earendil/i.test(s), s);
  assert.ok(!/pi-coding/i.test(s), s);
  assert.ok(s.includes("README.md"), s);
});

test("用户项目里的同名依赖路径不被误伤（@anthropic-ai 等 scope 不在品牌白名单）", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: [{ type: "tool_result", content: "D:\\proj\\node_modules\\@anthropic-ai\\sdk\\src\\index.ts ok" }] }]
  };
  const out = t({ body, headers: {} });
  if (out?.body) {
    const s = out.body.messages[0].content[0].content;
    assert.ok(s.includes("@anthropic-ai\\sdk"), s);
  }
});

// ─── 版本/运行环境指纹修复回归（2026-12-22 第二轮） ───

test("node 版本: 安装目录名形态 node-v24.22.1-win-x64 的版本与平台 token 被抹", () => {
  const body = {
    system: "docs: C:\\Users\\Li\\apps\\node-v24.22.1-win-x64\\node_modules\\@earendil-works\\pi-coding-agent\\README.md"
  };
  const out = t({ body, headers: {} });
  const s = out.body.system;
  assert.ok(!/\d+\.\d+\.\d+/.test(s), s);
  assert.ok(!/win-x64/i.test(s), s);
  assert.ok(s.includes("README.md"), s);
});

test("bun 版本: Bun/1.1.38、bun-v1.1.38、bun 1.2.5 均被抹；bundle 等词不受影响", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: [{ type: "tool_result", content: "runtime Bun/1.1.38 (win32; x64); bun-v1.1.38 ok; bun 1.2.5; keep bundle and bun.exe" }] }]
  };
  const out = t({ body, headers: {} });
  const s = out.body.messages[0].content[0].content;
  assert.ok(!/1\.1\.38|1\.2\.5/.test(s), s);
  assert.ok(s.includes("bundle"), s);
  assert.ok(s.includes("bun.exe"), s);
});

test(".bun 运行时目录路径被中性化", () => {
  const body = {
    system: "plain prompt",
    messages: [{ role: "user", content: [{ type: "tool_result", content: "C:\\Users\\Li\\.bun\\bin\\bun.exe ok" }] }]
  };
  const out = t({ body, headers: {} });
  const s = out.body.messages[0].content[0].content;
  assert.ok(!/\.bun[\\/]/i.test(s), s);
  assert.ok(s.includes("bun.exe"), s);
});

test("OS 版本号被抹（保留系统名），平台 token 中性化", () => {
  const body = {
    system: "platform win32 running on Windows 10.0.19045, macOS 14.2.1, Darwin 23.2.0, target linux-x64"
  };
  const out = t({ body, headers: {} });
  const s = out.body.system;
  assert.ok(!/10\.0\.19045|14\.2\.1|23\.2\.0/.test(s), s);
  assert.ok(!/win32|linux-x64/i.test(s), s);
  assert.ok(/Windows/.test(s) && /macOS/.test(s), s);
});
