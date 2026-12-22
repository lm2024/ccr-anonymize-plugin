// patch-ccr-log-privacy.mjs — CCR 请求日志隐私补丁（可重复执行，已打过则幂等跳过）
//
// 背景：CCR 的路由轨迹(route trace)会把"被删除的请求头"的原始值记进 request-logs.sqlite
// （trace_json 的 changes[].before），UI 路由轨迹页直接可见 agent 指纹
// （UA、X-Msh-Device-Id、x-stainless-* 等）。同理 request_logs.request_headers
// 列只对认证类头打码，指纹头若插件漏掉会原样入库。
//
// 本补丁把 CCR 自带的脱敏正则扩展到指纹头名：
//   1) route-trace.ts 的 sensitiveNames（trace 变更值脱敏）
//   2) sensitive-headers.ts 的 sensitiveRequestLogHeaderPattern（日志列脱敏）
// 仅改本地已安装的 bundle，不碰 CCR 源码仓库；npm 更新后重新运行本脚本即可。
//
// 用法：node patch-ccr-log-privacy.mjs [--dist <dir>]

import fs from "node:fs";
import path from "node:path";

const argIdx = process.argv.indexOf("--dist");
const DIST = argIdx >= 0
  ? process.argv[argIdx + 1]
  : "C:/Users/Li/Downloads/apps/node-v26.15.1-win-x64/node_modules/@musistudio/claude-code-router/dist/main";

// 追加的指纹名（正则片段，按 CCR 原文风格写在 (?:^|[-_.]) 与 (?:$|[-_.]) 边界内）
const FINGERPRINTS = [
  "user[-_]agent", "x[-_]stainless", "x[-_]msh", "device[-_]id", "x[-_]app",
  "x[-_]client", "client[-_]request", "request[-_]id", "trace[-_]id",
  "session[-_]id", "api[-_]client", "x[-_]product", "billing", "x[-_]goog",
  "x[-_]qwen", "x[-_]claude", "slash[-_]command"
];

// 在形如 (?:^|[-_.])(...A|B|C...)(?:$|[-_.]) 的正则字面量里补片段（幂等、兼容已打过一半的旧版）
function extendAlternation(text, anchorStart) {
  const at = text.indexOf(anchorStart);
  if (at < 0) return { text, changed: 0, found: false };
  const close = ")(?:$|[-_.])";
  const end = text.indexOf(close, at);
  if (end < 0) return { text, changed: 0, found: true };
  const region = text.slice(at, end);
  const missing = FINGERPRINTS.filter((frag) => !region.includes(frag));
  if (missing.length === 0) return { text, changed: 0, found: true };
  const next = text.slice(0, end) + "|" + missing.join("|") + text.slice(end);
  return { text: next, changed: missing.length, found: true };
}

// 两个脱敏正则的唯一定位锚（route-trace 的 sensitiveNames / sensitive-headers 的 pattern）
const ANCHORS = [
  "authorization|cookie|api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|proxy[-_]?authorization",
  "auth(?:orization)?|bearer|cookie|credential|csrf|jwt|key|pass(?:word|wd)?|secret|signature|token"
];

const TARGETS = ["cli.js", "request-log-worker.js"];

let patched = 0;
for (const file of TARGETS) {
  const p = path.join(DIST, file);
  if (!fs.existsSync(p)) {
    console.log(`[skip] 不存在: ${p}`);
    continue;
  }
  let text = fs.readFileSync(p, "utf8");
  let fileChanged = false;
  for (const anchor of ANCHORS) {
    const res = extendAlternation(text, anchor);
    text = res.text;
    if (!res.found) {
      console.log(`[warn] ${file} 未找到锚: ${anchor.slice(0, 50)}...（CCR 版本变化?）`);
    } else if (res.changed > 0) {
      console.log(`[ok] ${file} 补 ${res.changed} 个指纹片段`);
      patched += res.changed;
      fileChanged = true;
    } else {
      console.log(`[skip] ${file} 已含全部指纹片段，幂等跳过`);
    }
  }
  if (fileChanged) fs.writeFileSync(p, text);
}
console.log(patched > 0 ? `完成，共补 ${patched} 个片段` : "无需修改");
