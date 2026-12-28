#!/usr/bin/env node

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";

const DATA_DIR = process.env.CLAUDE_PLUGIN_DATA
  || process.env.CODE_DIRECTOR_DATA_DIR
  || path.join(os.homedir(), ".local", "share", "code-director");
const WORKSPACE_ROOT = path.join(os.homedir(), "IdeaProjects", "ai-workspace", "codex-director-workspace");
const COMPANION_PATH = process.env.CODEX_COMPANION
  || path.join(WORKSPACE_ROOT, "codex-plugin-cc", "plugins", "codex", "scripts", "codex-companion.mjs");
const INGRESS_PATH = path.join(path.dirname(COMPANION_PATH), "director-ingress.mjs");
const AGENTAPI_PATH = process.env.CODE_DIRECTOR_AGENTAPI
  || path.join(os.homedir(), ".gemini", "antigravity-cli", "bin", "agentapi");
const AGY_DAEMON_DIR = process.env.CODE_DIRECTOR_AGY_DAEMON_DIR
  || path.join(os.homedir(), ".gemini", "antigravity-cli", "daemon");

const EVENT_LINE_RE = /^(DONE|FAILED|CANCELLED|QUESTION|QUESTION_PENDING|NOTIFIED)(?:\s|$)/;
const DELIVERY_TAG_RE = /\[codex-delivery=([A-Za-z0-9_-]+)\]/g;
const STRIP_DELIVERY_TAG_RE = / ?\[codex-delivery=[A-Za-z0-9_-]+\]/g;

function parseCliArgs(argv) {
  const args = { cwd: "", session: "", pollMs: 1000, exitIdleMs: 1800000 };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--cwd") args.cwd = argv[++i] ?? "";
    else if (flag === "--session") args.session = argv[++i] ?? "";
    else if (flag === "--poll-ms") args.pollMs = Number(argv[++i] ?? 1000);
    else if (flag === "--exit-idle-ms") args.exitIdleMs = Number(argv[++i] ?? 1800000);
  }
  return args;
}

function safeSessionName(id) {
  const cleaned = String(id ?? "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "agy-default";
  return /^[a-zA-Z0-9._-]+$/.test(cleaned) ? cleaned : cleaned.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function bridgeKey(sessionId, cwd) {
  return createHash("sha256").update(`${sessionId}\0${path.resolve(cwd)}`).digest("hex").slice(0, 24);
}

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function acquirePidFile(pidFile, metadata) {
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(pidFile, `${JSON.stringify(metadata)}\n`, { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const existing = readJson(pidFile);
      if (existing && existing.pid !== process.pid && isPidAlive(existing.pid)) {
        return false;
      }
      try { fs.unlinkSync(pidFile); } catch {}
    }
  }
  return false;
}

function releasePidFile(pidFile) {
  const existing = readJson(pidFile);
  if (existing && existing.pid === process.pid) {
    try { fs.unlinkSync(pidFile); } catch {}
  }
}

function discoverDaemonCredentials() {
  const results = [];
  let entries;
  try {
    entries = fs.readdirSync(AGY_DAEMON_DIR);
  } catch {
    return results;
  }
  const candidates = [];
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    let priority = 0;
    if (name.startsWith("hub_")) priority = 3;
    else if (name === "cli-server.json") priority = 2;
    else if (name.startsWith("cli_")) priority = 1;
    else continue;
    const file = path.join(AGY_DAEMON_DIR, name);
    const data = readJson(file);
    if (!data || typeof data.csrfToken !== "string" || !data.csrfToken.trim()) continue;
    if (!isPidAlive(Number(data.pid))) continue;
    const port = Number(data.httpPort || data.port || 0);
    const httpsPort = Number(data.httpsPort || 0);
    let lsAddress = "";
    if (Number.isSafeInteger(port) && port > 0) lsAddress = `localhost:${port}`;
    else if (Number.isSafeInteger(httpsPort) && httpsPort > 0) lsAddress = `https://localhost:${httpsPort}`;
    if (!lsAddress) continue;
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch {}
    candidates.push({ priority, mtimeMs, lsAddress, csrfToken: data.csrfToken.trim(), source: name });
  }
  candidates.sort((a, b) => b.priority - a.priority || b.mtimeMs - a.mtimeMs);
  for (const item of candidates) {
    results.push({ lsAddress: item.lsAddress, csrfToken: item.csrfToken, source: item.source });
  }
  return results;
}

function resolveCredentialCandidates(sessionId) {
  const raw = [];
  const sessionFile = path.join(DATA_DIR, "sessions", `${safeSessionName(sessionId)}.json`);
  const session = readJson(sessionFile);
  if (session?.lsAddress && session?.csrfToken) {
    raw.push({ lsAddress: session.lsAddress, csrfToken: session.csrfToken, source: "session-file" });
  }
  const active = readJson(path.join(DATA_DIR, "active-session.json"));
  if (active?.conversationId === sessionId && active?.lsAddress && active?.csrfToken) {
    raw.push({ lsAddress: active.lsAddress, csrfToken: active.csrfToken, source: "active-session" });
  }
  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    raw.push({
      lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
      source: "env",
    });
  }
  for (const daemonCred of discoverDaemonCredentials()) {
    raw.push(daemonCred);
  }
  const deduped = [];
  const seen = new Set();
  for (const cred of raw) {
    const key = `${cred.lsAddress}\0${cred.csrfToken}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cred);
  }
  return deduped;
}

function extractDeliveryRefs(line) {
  const refs = [];
  for (const match of line.matchAll(DELIVERY_TAG_RE)) {
    refs.push(match[1]);
  }
  return refs;
}

function decodeEventId(ref) {
  try {
    const parsed = JSON.parse(Buffer.from(ref, "base64url").toString("utf8"));
    return typeof parsed?.eventId === "string" && parsed.eventId ? parsed.eventId : null;
  } catch {
    return null;
  }
}

function sendAgentMessage(sessionId, content, creds) {
  return new Promise((resolve, reject) => {
    execFile(
      AGENTAPI_PATH,
      ["send-message", "--title=Code Director Event", sessionId, content],
      {
        env: {
          ...process.env,
          ANTIGRAVITY_LS_ADDRESS: creds.lsAddress,
          ANTIGRAVITY_CSRF_TOKEN: creds.csrfToken,
        },
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      },
      (error, _stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message || "agentapi send-message failed").trim()));
          return;
        }
        resolve();
      }
    );
  });
}

function runIngressCommand(command, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [INGRESS_PATH, command], {
      env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA_DIR },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch {}
      reject(new Error("director-ingress timed out"));
    }, 5000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `director-ingress exited ${code}`));
        return;
      }
      try { resolve(JSON.parse(stdout || "{}")); } catch { resolve({}); }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function commitReceipt(sessionId, refs) {
  if (!refs.length || !fs.existsSync(INGRESS_PATH)) return;
  try {
    const checked = await runIngressCommand("check", { refs, sessionId });
    if (Array.isArray(checked?.pending) && checked.pending.length > 0) {
      await runIngressCommand("accept", { events: checked.pending.map(({ event }) => event), route: "agy-bridge" });
    }
  } catch (error) {
    const eventIds = refs.map((ref) => decodeEventId(ref) || ref).join(",");
    process.stderr.write(`[code-director] ${new Date().toISOString()} receipt commit failed eventId=${eventIds}: ${error.message}\n`);
  }
}

async function main() {
  const { cwd, session: sessionId, pollMs, exitIdleMs } = parseCliArgs(process.argv.slice(2));
  if (!cwd || !sessionId) {
    process.stderr.write("Usage: event-bridge.mjs --cwd <path> --session <id> [--poll-ms <ms>] [--exit-idle-ms <ms>]\n");
    process.exit(1);
  }

  const resolvedCwd = path.resolve(cwd);
  const pidFile = path.join(DATA_DIR, "bridges", `${bridgeKey(sessionId, resolvedCwd)}.pid`);
  const acquired = acquirePidFile(pidFile, {
    pid: process.pid,
    cwd: resolvedCwd,
    sessionId,
    startedAt: new Date().toISOString(),
  });
  if (!acquired) {
    process.exit(0);
  }

  let eventsChild = null;
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    releasePidFile(pidFile);
  };

  const shutdown = () => {
    if (eventsChild && !eventsChild.killed) {
      try { eventsChild.kill("SIGTERM"); } catch {}
    }
    cleanup();
    process.exit(0);
  };

  process.on("exit", cleanup);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  eventsChild = spawn(
    process.execPath,
    [
      COMPANION_PATH,
      "events",
      "--cwd", resolvedCwd,
      "--session", sessionId,
      "--poll-ms", String(pollMs),
      "--exit-idle-ms", String(exitIdleMs),
    ],
    {
      cwd: resolvedCwd,
      env: {
        ...process.env,
        CLAUDE_PLUGIN_DATA: DATA_DIR,
        CODEX_COMPANION_SESSION_ID: sessionId,
        CODE_DIRECTOR_HOST: "agy",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  const delivered = new Set();
  const pendingAuth = new Map();
  let queue = Promise.resolve();

  const deliverItem = async ({ eventId, cleanLine, refs }, candidates) => {
    if (delivered.has(eventId)) {
      pendingAuth.delete(eventId);
      return;
    }
    let lastError = null;
    for (const creds of candidates) {
      try {
        await sendAgentMessage(sessionId, `[code-director] ${cleanLine}`, creds);
        delivered.add(eventId);
        pendingAuth.delete(eventId);
        process.stderr.write(`[code-director] ${new Date().toISOString()} pushed (${creds.source} ${creds.lsAddress}) ${cleanLine.slice(0, 140)}\n`);
        await commitReceipt(sessionId, refs);
        return;
      } catch (error) {
        lastError = error;
        process.stderr.write(`[code-director] ${new Date().toISOString()} send-message failed (${creds.source} ${creds.lsAddress}): ${error.message}\n`);
      }
    }
    if (lastError) {
      pendingAuth.set(eventId, { eventId, cleanLine, refs });
    }
  };

  const flushPendingAuth = async () => {
    if (pendingAuth.size === 0) return;
    const candidates = resolveCredentialCandidates(sessionId);
    if (candidates.length === 0) return;
    for (const item of [...pendingAuth.values()]) {
      await deliverItem(item, candidates);
    }
  };

  process.on("SIGUSR1", () => {
    queue = queue.then(() => flushPendingAuth());
  });

  const handleLine = async (rawLine) => {
    const line = rawLine.trim();
    if (!line || !EVENT_LINE_RE.test(line)) return;

    const refs = extractDeliveryRefs(line);
    const eventId = refs.map(decodeEventId).find(Boolean) || line;
    if (delivered.has(eventId)) return;

    const cleanLine = line.replace(STRIP_DELIVERY_TAG_RE, "").trim();
    const item = { eventId, cleanLine, refs };

    const candidates = resolveCredentialCandidates(sessionId);
    if (candidates.length === 0) {
      if (!pendingAuth.has(eventId)) {
        pendingAuth.set(eventId, item);
        process.stderr.write(`[code-director] ${new Date().toISOString()} missing lsAddress/csrfToken for session ${sessionId}; buffered ${eventId}\n`);
      }
      return;
    }

    await flushPendingAuth();
    await deliverItem(item, candidates);
  };

  const rl = readline.createInterface({ input: eventsChild.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    queue = queue.then(() => handleLine(line));
  });

  eventsChild.on("error", (error) => {
    process.stderr.write(`[code-director] events child error: ${error.message}\n`);
    cleanup();
    process.exit(1);
  });

  eventsChild.on("close", async (code) => {
    rl.close();
    await queue;
    cleanup();
    process.exit(code ?? 0);
  });
}

main().catch((error) => {
  process.stderr.write(`[code-director] bridge error: ${error?.message || error}\n`);
  process.exit(1);
});
