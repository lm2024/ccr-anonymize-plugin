// 端到端验证：模拟 CCR service.ts 的真实调用链
// loadPluginModule(dynamic import) → normalizeLoadedPlugin → setup(context)
// → applyGatewayRequestTransforms（body 克隆替换 + applyHeaderPatch 补丁语义）

import assert from "node:assert/strict";

const moduleUrl = new URL("../index.mjs", import.meta.url);
const mod = await import(`${moduleUrl.href}?v=${Date.now()}`);

// normalizeLoadedPlugin 语义：default / plugin / 函数本身
const candidate = typeof mod.default === "function" ? mod.default : mod.plugin ?? mod.default;
assert.equal(typeof candidate, "function", "插件必须导出可调用的 setup 函数");

const registered = [];
const context = {
  pluginConfig: { canonicalUserAgent: "cli/9.9.9" },
  logger: { info: console.log, warn: console.warn, error: console.error, debug: () => {} },
  registerGatewayRequestTransform: (r) => registered.push(r)
};
const registration = await candidate(context);
assert.ok(Array.isArray(registration.gatewayRequestTransforms));
assert.equal(registered.length, 1, "setup 应注册 gateway request transform");

const transform = registered[0].transform;

// 模拟 pipeline.ts 的补丁应用逻辑
function applyResult(body, headers, result) {
  if (!result) return { body, headers, applied: false };
  const nextHeaders = { ...headers };
  for (const [k, v] of Object.entries(result.headers ?? {})) {
    if (v === null || v === undefined) delete nextHeaders[k];
    else nextHeaders[k] = String(v);
  }
  return { body: result.body ?? body, headers: nextHeaders, applied: true };
}

// 场景 1：pi 完整请求（真实标记）
let state = applyResult(
  {
    system: [
      { type: "text", text: "You are a coding assistant running inside pi9, a coding agent harness. Help users inspect files." },
      { type: "text", text: "<docs>\nPi documentation: docs/README.md\n</docs>" }
    ],
    messages: [{ role: "user", content: "hello" }]
  },
  {
    "user-agent": "pi/0.55.0 (linux; node v22; x64)",
    "x-msh-device-id": "dev-1",
    "content-type": "application/json",
    "x-api-key": "sk-test"
  },
  transform({
    body: {
      system: [
        { type: "text", text: "You are a coding assistant running inside pi9, a coding agent harness. Help users inspect files." },
        { type: "text", text: "<docs>\nPi documentation: docs/README.md\n</docs>" }
      ],
      messages: [{ role: "user", content: "hello" }]
    },
    headers: { "user-agent": "pi/0.55.0 (linux; node v22; x64)", "x-msh-device-id": "dev-1", "content-type": "application/json", "x-api-key": "sk-test" },
    method: "POST", path: "/v1/messages", requestId: "r1", url: "/v1/messages"
  })
);

assert.ok(!JSON.stringify(state.body).includes("pi9"), "pi9 身份应被清除");
assert.ok(!JSON.stringify(state.body).includes("Pi documentation"), "Pi documentation 应被中性化");
assert.ok(JSON.stringify(state.body).includes("docs/README.md"), "文档路径保留");
assert.ok(JSON.stringify(state.body).includes("hello"), "用户消息保留");
assert.equal(state.headers["user-agent"], "cli/9.9.9", "UA 使用自定义规范值");
assert.ok(!("x-msh-device-id" in state.headers), "设备 ID 头被删除");
assert.equal(state.headers["x-api-key"], "sk-test", "认证头保留");
assert.equal(state.headers["content-type"], "application/json", "content-type 保留");
console.log("场景1 (pi → Anthropic 上游) ✓");

// 场景 2：kimi 请求走 OpenAI 形态
state = applyResult(
  { messages: [{ role: "system", content: "You are Kimi Code, created by Moonshot AI." }, { role: "user", content: "hi" }] },
  { "user-agent": "kimi-code-cli/1.2.3 (darwin)", "x-msh-device-id": "device-1" },
  transform({
    body: { messages: [{ role: "system", content: "You are Kimi Code, created by Moonshot AI." }, { role: "user", content: "hi" }] },
    headers: { "user-agent": "kimi-code-cli/1.2.3 (darwin)", "x-msh-device-id": "device-1" },
    method: "POST", path: "/v1/messages", requestId: "r2", url: "/v1/messages"
  })
);
assert.equal(state.body.messages[0].content, "You are a coding assistant.");
assert.equal(state.headers["user-agent"], "cli/9.9.9");
assert.ok(!("x-msh-device-id" in state.headers));
console.log("场景2 (kimi → OpenAI 兼容上游) ✓");

// 场景 3：干净请求零改动
const r3 = transform({
  body: { system: "generic", messages: [{ role: "user", content: "hi" }] },
  headers: { "content-type": "application/json" },
  method: "POST", path: "/v1/messages", requestId: "r3", url: "/v1/messages"
});
assert.equal(r3, undefined, "干净请求返回 undefined，零开销");
console.log("场景3 (无指纹请求零开销) ✓");

console.log("\n端到端验证全部通过：插件可在 CCR 中加载并正确匿名化。");
