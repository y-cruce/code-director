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

function readSessionCredentials(sessionId) {
  const sessionFile = path.join(DATA_DIR, "sessions", `${safeSessionName(sessionId)}.json`);
  const session = readJson(sessionFile);
  if (session?.lsAddress && session?.csrfToken) {
    return { lsAddress: session.lsAddress, csrfToken: session.csrfToken };
  }
  const active = readJson(path.join(DATA_DIR, "active-session.json"));
  if (active?.conversationId === sessionId && active?.lsAddress && active?.csrfToken) {
    return { lsAddress: active.lsAddress, csrfToken: active.csrfToken };
  }
  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
    return {
      lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
      csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
    };
  }
  return null;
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
      await runIngressCommand("accept", { events: checked.pending, route: "agy-bridge" });
    }
  } catch {
    // Best-effort receipt commit; in-memory dedup still prevents duplicates.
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

  const deliverItem = async ({ eventId, cleanLine, refs }, creds) => {
    if (delivered.has(eventId)) {
      pendingAuth.delete(eventId);
      return;
    }
    try {
      await sendAgentMessage(sessionId, `[code-director] ${cleanLine}`, creds);
      delivered.add(eventId);
      pendingAuth.delete(eventId);
      process.stderr.write(`[code-director] ${new Date().toISOString()} pushed ${cleanLine.slice(0, 140)}\n`);
      await commitReceipt(sessionId, refs);
    } catch (error) {
      process.stderr.write(`[code-director] ${new Date().toISOString()} send-message failed: ${error.message}\n`);
    }
  };

  const flushPendingAuth = async () => {
    if (pendingAuth.size === 0) return;
    const creds = readSessionCredentials(sessionId);
    if (!creds) return;
    for (const item of [...pendingAuth.values()]) {
      await deliverItem(item, creds);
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

    const creds = readSessionCredentials(sessionId);
    if (!creds) {
      if (!pendingAuth.has(eventId)) {
        pendingAuth.set(eventId, item);
        process.stderr.write(`[code-director] ${new Date().toISOString()} missing lsAddress/csrfToken for session ${sessionId}; buffered ${eventId}\n`);
      }
      return;
    }

    await flushPendingAuth();
    await deliverItem(item, creds);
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
