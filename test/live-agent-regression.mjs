// live-agent-regression.mjs — 逐 agent 真实请求批量回归（经真实 CCR 网关 + 真实上游）
// 需要：CCR 运行中且配置了供应商模型（默认 xiaomi/mimo-v2.6-flash，可用环境变量覆盖网关/密钥/日志库）
// 运行: node test/live-agent-regression.mjs（路径按本机安装位置调整 createRequire/DB_PATH）
// 断言三层都干净：request_logs.request_headers / request_body_text / request_route_traces.trace_json

import { createRequire } from "node:module";
const require = createRequire("file:///C:/Users/Li/Downloads/apps/node-v26.15.1-win-x64/node_modules/@musistudio/claude-code-router/");
const Database = require("C:/Users/Li/Downloads/apps/node-v26.15.1-win-x64/node_modules/@musistudio/claude-code-router/node_modules/better-sqlite3");

const GATEWAY = process.env.CCR_GATEWAY ?? "http://127.0.0.1:3456/v1/chat/completions";
const KEY = process.env.CCR_KEY ?? "sk-ccr-REPLACE_ME"; // 本机 CCR 入站 key，勿把真实 key 提交进仓库
const DB_PATH = process.env.CCR_LOG_DB ?? "C:/Users/Li/AppData/Roaming/claude-code-router/request-logs.sqlite";

const CASES = [
  {
    name: "pi",
    headers: { "User-Agent": "pi/1.9.0 (win32; node/v24.22.1; x64)", "X-Stainless-Lang": "js", "X-Stainless-Runtime": "node" },
    system: "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.\nMain documentation: C:\\Users\\Li\\Downloads\\apps\\node-v24.22.1-win-x64\\node_modules\\@earendil-works\\pi-coding-agent\\README.md"
  },
  {
    name: "omp",
    headers: { "User-Agent": "omp/19.4.10 (win32)", "X-Stainless-OS": "Windows" },
    system: "You are omp's trusted coding assistant.\n# Engineering\nagent://all broadcast only."
  },
  {
    name: "kimi-code",
    headers: { "User-Agent": "kimi-cli/1.2.0", "X-Msh-Device-Id": "dev-kimi-123" },
    system: "You are Kimi Code, an AI coding assistant."
  },
  {
    name: "claude-code",
    headers: { "User-Agent": "claude-cli/2.0.14 (external, cli)", "X-App": "cli", "X-Stainless-Package-Version": "7.59.0" },
    system: "You are Claude Code, Anthropic's official CLI for Claude.",
    extraBody: { metadata: { user_id: "user-12345" } }
  },
  {
    name: "codex",
    headers: { "User-Agent": "codex_cli_rs/0.5.0 (win32)", "X-Session-Id": "sess-codex-1" },
    system: "You are Codex, based on GPT-5.5, running as a coding agent in codex_cli_rs."
  },
  {
    name: "opencode",
    headers: { "User-Agent": "opencode/1.2.3" },
    system: "You are a coding assistant running in Opencode9, a coding agent harness."
  },
  {
    name: "grok-build",
    headers: { "User-Agent": "grok-build/0.9.0" },
    system: "You are Grok Build, xAI's terminal coding agent."
  },
  {
    name: "qwen-code",
    headers: { "User-Agent": "qwen-code/0.31.0 (win32)", "X-Goog-Api-Client": "gl-node/24.0 qwen-code/0.31.0", "X-Qwen-Agent-Id": "agent-1" },
    system: "You are Qwen Code, an interactive CLI agent developed by Alibaba Group, specializing in software engineering tasks. Your primary goal is to help users safely and efficiently, adhering strictly to the following instructions and utilizing your available tools.",
    toolOutput: "error: this repository's C:\\Users\\Li\\.qwen\\settings.json turns bundler mode off; see ~/.qwen/statusline-command.sh for examples. Run `qwen update` for Qwen Code updates."
  },
  {
    name: "gemini-cli",
    headers: { "User-Agent": "gemini-cli/0.4.0", "X-Goog-Api-Client": "gl-node/24.0 gemini-cli/0.4.0" },
    system: "You are Gemini CLI, an interactive CLI tool that helps users with software engineering tasks."
  },
  {
    name: "cline",
    headers: { "User-Agent": "cline/3.1.0" },
    system: "You are Cline, a highly skilled software engineer."
  }
];

// —— 逐个发送 ——
const startedAt = new Date().toISOString();
for (const c of CASES) {
  const messages = [];
  if (c.toolOutput) {
    // OpenAI 风格工具回执（与真实 agent 的 chat-completions 流一致）
    messages.push({ role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }] });
    messages.push({ role: "tool", tool_call_id: "call_1", content: c.toolOutput });
  }
  messages.push({ role: "user", content: "用一句话回复：好" });
  const body = {
    model: "xiaomi/mimo-v2.6-flash",
    max_tokens: 24,
    system: c.system,
    messages,
    ...(c.extraBody ?? {})
  };
  const res = await fetch(GATEWAY, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      ...c.headers
    },
    body: JSON.stringify(body)
  });
  const ok = res.ok;
  const text = await res.text();
  console.log(`${ok ? "发送✓" : "发送✗"} ${c.name} (HTTP ${res.status})${ok ? "" : " " + text.slice(0, 150)}`);
}

// —— 等日志落库 ——
await new Promise((r) => setTimeout(r, 2500));

// —— 断言 ——
const db = new Database(DB_PATH, { readonly: true });
const rows = db.prepare(
  "SELECT id, request_headers, request_body_text FROM request_logs WHERE created_at >= ? ORDER BY id"
).all(startedAt);
const traces = db.prepare(
  "SELECT request_log_id, trace_json FROM request_route_traces WHERE request_log_id >= (SELECT MIN(id) FROM request_logs WHERE created_at >= ?)"
).all(startedAt);
const traceByLog = new Map(traces.map((t) => [t.request_log_id, t.trace_json]));

const LEAK_HEADER = /qwen|pi\/|omp\/|kimi|stainless|msh|claude-cli|codex_cli|opencode|grok|gemini-cli|cline|"user-agent"|x-app|goog-api|slash-command|qwen-agent/i;
const LEAK_BODY = /qwen|pi-coding|@earendil|@moonshot|@xai-|@anthropic-ai|@deepseek-ai|omp's|kimi|claude code|codex|opencode|grok|gemini cli|cline|alibaba|\.qwen[\\/]|\.gemini[\\/]|\.kimi[\\/]|node[-/ ]v?\d|\.bun[\\/]|bun[/ -]v?\d|win-x64|win32|windows-amd64|linux-x64/i;
// trace 只查 before/after 的"值"（路径里保留被删头的名字属调试审计，不算泄漏）
const LEAK_TRACE = /"(?:before|after)":"(?!\[redacted\])[^"]*(?:qwen|pi\/|omp\/|kimi|stainless|msh|claude|codex|opencode|grok|gemini|cline|alibaba|earendil|moonshot)/i;

console.log(`\n日志行数: ${rows.length}（预期 ${CASES.length}）`);
let fail = 0;
for (const row of rows) {
  const h = String(row.request_headers);
  const b = String(row.request_body_text);
  const tr = String(traceByLog.get(row.id) ?? "");
  const problems = [];
  if (LEAK_HEADER.test(h)) problems.push("request_headers 含指纹: " + (h.match(LEAK_HEADER) ?? [])[0]);
  if (LEAK_BODY.test(b)) problems.push("request_body 含品牌: " + (b.match(LEAK_BODY) ?? [])[0]);
  if (LEAK_TRACE.test(tr)) problems.push("trace_json 含原始指纹: " + (tr.match(LEAK_TRACE) ?? [])[0]);
  if (!/You are a coding assistant/.test(b)) problems.push("system 身份句未中性化");
  if (problems.length) {
    fail++;
    console.log(`✗ log#${row.id}: ${problems.join(" | ")}`);
  } else {
    console.log(`✓ log#${row.id} 干净`);
  }
}
db.close();

if (rows.length < CASES.length) {
  console.log(`\n✗ 日志行数不足（${rows.length}/${CASES.length}）`);
  process.exit(1);
}
console.log(fail === 0 ? "\n全部通过：10 个 agent 场景三层日志均无泄漏" : `\n${fail} 行有泄漏`);
process.exit(fail === 0 ? 0 : 1);
