import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(REPO_ROOT, "plugins", "agy-code-director", "scripts", "mcp-server.mjs");
const EVENT_BRIDGE = path.join(REPO_ROOT, "plugins", "agy-code-director", "scripts", "event-bridge.mjs");

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sendRpc(child, message) {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function waitForRpcResponse(child, targetId, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`RPC timeout waiting for id=${targetId}`)), timeoutMs);
    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id === targetId) {
          clearTimeout(timer);
          child.stdout.off("data", onData);
          resolve(msg);
          return;
        }
      }
    };
    child.stdout.on("data", onData);
  });
}

test("mcp-server resolves session from params._meta and ignores zombie HOME session on cross-repo dispatch", async (t) => {
  const tmp = makeTmp("agy-mcp-session-");
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const dataDir = path.join(tmp, "data");
  const convDir = path.join(tmp, "conversations");
  const daemonDir = path.join(tmp, "daemon");
  const targetRepo = path.join(tmp, "other-repo");
  const sessionsDir = path.join(dataDir, "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.mkdirSync(targetRepo, { recursive: true });

  // Active conversation exists on disk; zombie HOME conversation does NOT.
  fs.writeFileSync(path.join(convDir, "real-session-id.db"), "");
  fs.writeFileSync(path.join(convDir, "meta-session-id.db"), "");

  // Zombie session with cwd=$HOME (must never hijack cross-repo dispatches)
  fs.writeFileSync(path.join(sessionsDir, "zombie-home.json"), JSON.stringify({
    conversationId: "zombie-home",
    cwd: os.homedir(),
    workspacePaths: [os.homedir()],
    lsAddress: "",
    csrfToken: "",
    updatedAt: "2026-12-24T14:58:22.190Z",
  }));
  // Active session updated just now (like PreToolUse hook)
  fs.writeFileSync(path.join(dataDir, "active-session.json"), JSON.stringify({
    conversationId: "real-session-id",
    cwd: path.join(tmp, "workspace-a"),
    workspacePaths: [path.join(tmp, "workspace-a")],
    lsAddress: "",
    csrfToken: "",
    updatedAt: new Date().toISOString(),
  }));
  // Live hub daemon file (suppresses BRIDGE_AUTH_REQUIRED)
  fs.writeFileSync(path.join(daemonDir, "hub_14400.json"), JSON.stringify({
    pid: process.pid,
    httpPort: 14400,
    httpsPort: 0,
    csrfToken: "hub-secret-token",
    subclientType: "hub",
  }));

  // Stub dispatch.sh that echoes CODEX_COMPANION_SESSION_ID
  const stubDispatch = path.join(tmp, "stub-dispatch.sh");
  fs.writeFileSync(stubDispatch, `#!/usr/bin/env bash
cat >/dev/null
echo "STATUS: started"
echo "JOB: job-test-1"
echo "THREAD: thread-test-1"
echo "SESSION_SEEN: \${CODEX_COMPANION_SESSION_ID:-}"
`, { mode: 0o755 });

  // Stub companion so event-bridge exits immediately if spawned
  const stubCompanion = path.join(tmp, "stub-companion.mjs");
  fs.writeFileSync(stubCompanion, "process.exit(0);\n");

  const child = spawn(process.execPath, [MCP_SERVER], {
    env: {
      PATH: process.env.PATH,
      HOME: os.homedir(),
      CODE_DIRECTOR_DATA_DIR: dataDir,
      CODE_DIRECTOR_DISPATCH: stubDispatch,
      CODEX_COMPANION: stubCompanion,
      CODE_DIRECTOR_AGY_DAEMON_DIR: daemonDir,
      CODE_DIRECTOR_AGY_CONVERSATIONS_DIR: convDir,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => { try { child.kill("SIGTERM"); } catch {} });

  sendRpc(child, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
  await waitForRpcResponse(child, 1);

  // 1) params._meta["antigravity.google/root_conversation_id"] takes priority
  sendRpc(child, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "dispatch",
      arguments: { mode: "investigate", name: "test meta routing", cwd: targetRepo, brief: "check" },
      _meta: { "antigravity.google/root_conversation_id": "meta-session-id" },
    },
  });
  const res1 = await waitForRpcResponse(child, 2);
  const text1 = res1.result.content[0].text;
  assert.match(text1, /SESSION_SEEN: meta-session-id/);
  assert.doesNotMatch(text1, /BRIDGE_AUTH_REQUIRED/);

  // 2) Without _meta, cross-repo dispatch uses recent active-session.json instead of zombie HOME session
  sendRpc(child, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "dispatch",
      arguments: { mode: "investigate", name: "test active fallback", cwd: targetRepo, brief: "check" },
    },
  });
  const res2 = await waitForRpcResponse(child, 3);
  const text2 = res2.result.content[0].text;
  assert.match(text2, /SESSION_SEEN: real-session-id/);
});

test("event-bridge falls back to live hub_<port>.json daemon credentials when session has no credentials", async (t) => {
  const tmp = makeTmp("agy-bridge-daemon-");
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const dataDir = path.join(tmp, "data");
  const daemonDir = path.join(tmp, "daemon");
  const repoDir = path.join(tmp, "repo");
  const sessionsDir = path.join(dataDir, "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });

  // Session registered by hook with empty credentials
  fs.writeFileSync(path.join(sessionsDir, "sess-hub.json"), JSON.stringify({
    conversationId: "sess-hub",
    cwd: repoDir,
    lsAddress: "",
    csrfToken: "",
    updatedAt: new Date().toISOString(),
  }));

  // Dead daemon file (must be ignored)
  fs.writeFileSync(path.join(daemonDir, "hub_19999.json"), JSON.stringify({
    pid: 99999999,
    httpPort: 19999,
    csrfToken: "dead-token",
  }));

  // Live hub daemon file (using current process.pid so isPidAlive passes)
  fs.writeFileSync(path.join(daemonDir, "hub_14400.json"), JSON.stringify({
    pid: process.pid,
    httpPort: 14400,
    httpsPort: 0,
    csrfToken: "live-hub-csrf-token",
    subclientType: "hub",
  }));

  // Stub codex-companion.mjs that emits one DONE line and exits
  const stubCompanion = path.join(tmp, "codex-companion.mjs");
  fs.writeFileSync(stubCompanion, `
console.log("DONE job=job-42 [hub push test] thread=thread-42");
setTimeout(() => process.exit(0), 200);
`);

  // Stub agentapi that records env + argv
  const captureFile = path.join(tmp, "agentapi-capture.json");
  const stubAgentApi = path.join(tmp, "agentapi");
  fs.writeFileSync(stubAgentApi, `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
  argv: process.argv.slice(2),
  lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
  csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
}));
`, { mode: 0o755 });

  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [EVENT_BRIDGE, "--cwd", repoDir, "--session", "sess-hub"], {
      env: {
        PATH: process.env.PATH,
        HOME: os.homedir(),
        CLAUDE_PLUGIN_DATA: dataDir,
        CODEX_COMPANION: stubCompanion,
        CODE_DIRECTOR_AGENTAPI: stubAgentApi,
        CODE_DIRECTOR_AGY_DAEMON_DIR: daemonDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`event-bridge exited ${code}: ${stderr}`));
      else resolve();
    });
  });

  assert.ok(fs.existsSync(captureFile), "agentapi should have been invoked via live hub daemon credentials");
  const captured = JSON.parse(fs.readFileSync(captureFile, "utf8"));
  assert.equal(captured.lsAddress, "localhost:14400");
  assert.equal(captured.csrfToken, "live-hub-csrf-token");
  assert.equal(captured.argv[2], "sess-hub");
  assert.match(captured.argv[3], /^\[code-director\] DONE job=job-42/);
});

test("event-bridge commits a receipt and another workspace does not replay the event", async (t) => {
  const companion = process.env.CODEX_COMPANION
    || path.resolve(REPO_ROOT, "../codex-plugin-cc/plugins/codex/scripts/codex-companion.mjs");
  const { DirectorPublisher, eventPaths } = await import(path.join(path.dirname(companion), "lib/director-delivery.mjs"));
  const tmp = makeTmp("agy-bridge-receipt-");
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const first = path.join(tmp, "first");
  const second = path.join(tmp, "second");
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  const sessionId = "receipt-test";
  const stateDir = path.join(tmp, "state", "first");
  const job = { id: "job-42", sessionId, workspaceRoot: first, status: "completed" };
  const eventId = new DirectorPublisher().publish(job, "job.completed", {}, stateDir);
  const { item, receipt } = eventPaths({ eventId, sessionId, stateDir });
  const agentApi = path.join(tmp, "agentapi");
  fs.writeFileSync(agentApi, '#!/bin/sh\necho "$4" >> "$HOME/messages"\n', { mode: 0o755 });

  function runBridge(cwd) {
    const result = spawnSync(process.execPath, [EVENT_BRIDGE, "--cwd", cwd, "--session", sessionId,
      "--poll-ms", "10", "--exit-idle-ms", "30"], {
      env: {
        PATH: process.env.PATH, HOME: tmp, CLAUDE_PLUGIN_DATA: tmp,
        CODEX_COMPANION: companion, CODE_DIRECTOR_AGENTAPI: agentApi,
        ANTIGRAVITY_LS_ADDRESS: "localhost:14400", ANTIGRAVITY_CSRF_TOKEN: "test",
      },
      encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
  }

  const messages = () => fs.readFileSync(path.join(tmp, "messages"), "utf8");
  runBridge(first);
  const firstPush = messages();
  assert.match(firstPush, /^\[code-director\] DONE job=job-42 .*\n$/);
  assert.ok(fs.existsSync(receipt), "a successful push must persist its receipt");
  assert.equal(JSON.parse(fs.readFileSync(receipt, "utf8")).eventId, eventId);
  assert.equal(fs.existsSync(item), false);
  runBridge(second);
  assert.equal(messages(), firstPush);
});
