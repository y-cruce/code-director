#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DATA_DIR = process.env.CODE_DIRECTOR_DATA_DIR
  || path.join(os.homedir(), ".local", "share", "code-director");
const WORKSPACE_ROOT = path.join(os.homedir(), "IdeaProjects", "ai-workspace", "codex-director-workspace");
const COMPANION_PATH = process.env.CODEX_COMPANION
  || path.join(WORKSPACE_ROOT, "codex-plugin-cc", "plugins", "codex", "scripts", "codex-companion.mjs");
const DISPATCH_PATH = process.env.CODE_DIRECTOR_DISPATCH
  || path.join(WORKSPACE_ROOT, "code-director", "skills", "code-director", "scripts", "dispatch.sh");
const BRIDGE_PATH = path.join(__dirname, "event-bridge.mjs");
const REGISTER_PATH = path.join(__dirname, "register-session.mjs");

const SERVER_INFO = { name: "code-director", version: "1.0.0" };
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const DETAIL_TEXT_LIMIT = 300;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

const HEADERS = [
  ["mode", "MODE"], ["name", "NAME"], ["cwd", "CWD"], ["thread", "THREAD"], ["base", "BASE"],
  ["commit", "COMMIT"],
  ["write", "WRITE"], ["effort", "EFFORT"], ["model", "MODEL"], ["siblings", "SIBLINGS"], ["sandbox", "SANDBOX"],
  ["executor", "EXECUTOR"], ["executor_mode", "EXECUTOR_MODE"], ["executor_effort", "EXECUTOR_EFFORT"],
  ["executor_command", "EXECUTOR_COMMAND"], ["executor_args", "EXECUTOR_ARGS"], ["executor_permissions", "EXECUTOR_PERMISSIONS"],
  ["swarm", "SWARM"],
];

const DELIVERY_FLAGS = { queue: ["--queue"], steer: [], interrupt: ["--interrupt"] };

const CWD_PROP = { type: "string", description: "Absolute path of the repository (or worktree) the job runs in." };
const DISPATCH_CWD_PROP = {
  type: "string",
  description: "Absolute path of the repository (or worktree) the job runs in. Required for new tasks; for continue, a thread recorded in a single repository in this session uses that repository (ignoring `cwd`), otherwise `cwd` is used and required.",
};
const JOB_CWD_PROP = {
  type: "string",
  description: "Absolute path of the repository (or worktree) the job runs in. Optional when `job` is recorded in a single repository in this session (that repository is used, ignoring `cwd`); otherwise `cwd` is required.",
};
const STATUS_CWD_PROP = {
  type: "string",
  description: "Absolute path of the repository (or worktree) the job runs in. Required without `job`; with `job`, a job recorded in a single repository in this session uses that repository (ignoring `cwd`), otherwise `cwd` is required.",
};
const JOB_PROP = { type: "string", description: "The job id, as dispatch or an event line returned it." };
const CONVERSATION_ID_PROP = {
  type: "string",
  description: "Optional Antigravity conversation ID override; resolved automatically from active session hooks when omitted.",
};

const TOOLS = [
  {
    name: "dispatch",
    description: "Start one external coding agent task from a brief and return at once with STATUS, JOB, NAME and THREAD lines "
      + "(or STATUS: failed with an ERROR line). Async completion, failure, question and notification events are pushed back into this conversation.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["investigate", "implement", "continue", "review", "adversarial-review"] },
        name: { type: "string", description: "Three to eight words saying what the task does; never a job id or a mode name." },
        cwd: DISPATCH_CWD_PROP,
        brief: { type: "string", description: "The task brief. For adversarial-review, provide the focus text. For standard review, use a brief placeholder." },
        thread: { type: "string", description: "THREAD: the thread to continue (required for mode continue)." },
        base: { type: "string", description: "BASE: the base ref for review modes." },
        commit: { type: "string", description: "COMMIT: a commit ref for Freehand review modes. Mutually exclusive with base." },
        write: { type: "boolean", description: "WRITE: continue write intent. Default full sandbox already permits writes; state read-only intent in the brief." },
        effort: { type: "string", description: "EFFORT: reasoning effort for Codex tasks." },
        model: { type: "string", description: "MODEL: explicit model override." },
        siblings: { type: "string", description: "SIBLINGS: one line naming the other running tasks." },
        sandbox: { type: "string", enum: ["full", "network", "default"], description: "SANDBOX: only when requested." },
        executor: {
          type: "string",
          enum: ["codex", "qoder", "dsh", "antigravity", "agy", "cca", "freehand", "fhd", "pi", "acp"],
          description: "EXECUTOR: omitted uses $CODEX_DIRECTOR_EXECUTOR, else codex. Reviews default to Freehand and accept explicit codex. Continue restores its source thread executor.",
        },
        executor_command: { type: "string", description: "EXECUTOR_COMMAND: override the ACP executable." },
        executor_args: { type: "array", items: { type: "string" }, description: "EXECUTOR_ARGS: arguments for the ACP executable." },
        executor_permissions: { type: "string", enum: ["ask", "allow-once"], description: "ACP tool permission policy." },
        executor_mode: { type: "string", description: "EXECUTOR_MODE for a non-Codex executor." },
        executor_effort: { type: "string", description: "EXECUTOR_EFFORT for ACP executors." },
        swarm: { type: "boolean", description: "SWARM: run as an agy /swarm coordinator for large multi-part tasks (new investigate or implement on agy/antigravity only)." },
        conversation_id: CONVERSATION_ID_PROP,
      },
      required: ["mode", "name", "brief"],
    },
  },
  {
    name: "message",
    description: "Send a correction or follow-up to a job (steer, queue, or interrupt). Returns MESSAGED or MESSAGE_FAILED.",
    inputSchema: {
      type: "object",
      properties: {
        job: JOB_PROP,
        cwd: JOB_CWD_PROP,
        text: { type: "string", description: "The correction for the running agent (alias: message)." },
        message: { type: "string", description: "Alias for text." },
        delivery: { type: "string", enum: ["steer", "queue", "interrupt"], default: "steer" },
        conversation_id: CONVERSATION_ID_PROP,
      },
      required: ["job"],
    },
  },
  {
    name: "answer",
    description: "Answer a structured question from a job. `answers` is keyed by question id, each { \"answers\": [\"...\"] } (string or string[] shorthand is also accepted). Returns ANSWERED or ANSWER_FAILED.",
    inputSchema: {
      type: "object",
      properties: {
        job: JOB_PROP,
        cwd: JOB_CWD_PROP,
        request: { type: "string", description: "The requestId of the pending request." },
        answers: { type: "object", additionalProperties: true },
        conversation_id: CONVERSATION_ID_PROP,
      },
      required: ["job", "request", "answers"],
    },
  },
  {
    name: "result",
    description: "Read a job's output: for a finished job, its final output unchanged; for a running job, the latest completed assistant reply with an in-progress marker and status summary.",
    inputSchema: {
      type: "object",
      properties: {
        job: JOB_PROP,
        cwd: JOB_CWD_PROP,
        conversation_id: CONVERSATION_ID_PROP,
      },
      required: ["job"],
    },
  },
  {
    name: "status",
    description: "Short text state of jobs, or with `job` that job's status, pending questions, undelivered notes and recent progress. `detail: true` returns full JSON with long text truncated.",
    inputSchema: {
      type: "object",
      properties: {
        job: JOB_PROP,
        cwd: STATUS_CWD_PROP,
        detail: { type: "boolean" },
        conversation_id: CONVERSATION_ID_PROP,
      },
    },
  },
  {
    name: "tasks",
    description: "List threads dispatched by this session across repositories, newest first (20 by default).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive substring of the task name." },
        cwd: CWD_PROP,
        all: { type: "boolean", description: "Include other sessions' tasks created in the last 3 days." },
        days: { type: "integer", minimum: 1, description: "Lookback days for other sessions with all: true; default 3." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum threads to show; default 20." },
        conversation_id: CONVERSATION_ID_PROP,
      },
    },
  },
  {
    name: "cancel",
    description: "End a running or queued job now, or clear queued messages on its thread with `queued: true`.",
    inputSchema: {
      type: "object",
      properties: {
        job: JOB_PROP,
        cwd: JOB_CWD_PROP,
        queued: { type: "boolean", description: "Clear all queued messages on this job's thread without stopping the running round." },
        conversation_id: CONVERSATION_ID_PROP,
      },
      required: ["job"],
    },
  },
];

// In-memory index: sessionId -> { jobs: { [jobId]: cwd }, threads: { [threadId]: cwd } }
const sessionIndexes = new Map();

function text(value) {
  return typeof value === "string" ? value : "";
}

function safeSessionName(id) {
  const cleaned = String(id ?? "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "agy-default";
  return /^[a-zA-Z0-9._-]+$/.test(cleaned) ? cleaned : cleaned.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function cutLongText(value) {
  if (typeof value === "string") {
    return value.length > DETAIL_TEXT_LIMIT ? `${value.slice(0, DETAIL_TEXT_LIMIT)}…[${value.length} chars]` : value;
  }
  if (Array.isArray(value)) return value.map(cutLongText);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cutLongText(v)]));
  }
  return value;
}

function dispatchInput(input) {
  const lines = [];
  for (const [field, header] of HEADERS) {
    const value = input[field];
    if (value === undefined || value === null || value === "" || value === false) continue;
    if (field === "executor_args" && (!Array.isArray(value) || value.some((arg) => typeof arg !== "string"))) {
      throw new Error("executor_args must be an array of strings");
    }
    const line = field === "executor_args" ? JSON.stringify(value) : value === true ? "yes" : String(value);
    if (/[\r\n]/.test(line)) throw new Error(`${field} must be one line`);
    lines.push(`${header}: ${line}`);
  }
  const brief = text(input.brief);
  if (!brief.trim()) throw new Error("brief is empty");
  return `${lines.join("\n")}\n\n${brief.endsWith("\n") ? brief : `${brief}\n`}`;
}

const AGY_DAEMON_DIR = process.env.CODE_DIRECTOR_AGY_DAEMON_DIR
  || path.join(os.homedir(), ".gemini", "antigravity-cli", "daemon");
const AGY_CONVERSATIONS_DIR = process.env.CODE_DIRECTOR_AGY_CONVERSATIONS_DIR
  || path.join(os.homedir(), ".gemini", "antigravity-cli", "conversations");
const ACTIVE_SESSION_RECENT_MS = 30_000;

function conversationExistsOnDisk(conversationId) {
  if (!conversationId || !fs.existsSync(AGY_CONVERSATIONS_DIR)) return true;
  try {
    const entries = fs.readdirSync(AGY_CONVERSATIONS_DIR);
    if (!entries.some((name) => name.endsWith(".db"))) return true;
    return fs.existsSync(path.join(AGY_CONVERSATIONS_DIR, `${conversationId}.db`));
  } catch {
    return true;
  }
}

function isOverlyBroadRoot(rootPath) {
  const resolved = path.resolve(rootPath);
  const home = path.resolve(os.homedir());
  return resolved === home || resolved === path.parse(resolved).root;
}

function extractMetaConversationId(rpcMeta) {
  if (!rpcMeta || typeof rpcMeta !== "object") return "";
  return text(
    rpcMeta["antigravity.google/conversation_id"]
    || rpcMeta["antigravity.google/root_conversation_id"]
  ).trim();
}

function extractMetaWorkspaceCwd(rpcMeta) {
  if (!rpcMeta || typeof rpcMeta !== "object") return "";
  const paths = rpcMeta["antigravity.google/workspace_paths"];
  if (Array.isArray(paths)) {
    const first = paths.find((p) => typeof p === "string" && p.trim());
    if (first) return first.trim();
  }
  return "";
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
    candidates.push({ priority, mtimeMs, lsAddress, csrfToken: data.csrfToken.trim() });
  }
  candidates.sort((a, b) => b.priority - a.priority || b.mtimeMs - a.mtimeMs);
  const seen = new Set();
  for (const item of candidates) {
    const key = `${item.lsAddress}\0${item.csrfToken}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ lsAddress: item.lsAddress, csrfToken: item.csrfToken });
  }
  return results;
}

function resolveSessionInfo(explicitId, cwd, rpcMeta = null) {
  const explicit = text(explicitId).trim();
  if (explicit) {
    const saved = readJson(path.join(DATA_DIR, "sessions", `${safeSessionName(explicit)}.json`));
    return { sessionId: explicit, sessionCwd: saved?.cwd || extractMetaWorkspaceCwd(rpcMeta) || "" };
  }

  const metaId = extractMetaConversationId(rpcMeta);
  if (metaId) {
    const saved = readJson(path.join(DATA_DIR, "sessions", `${safeSessionName(metaId)}.json`));
    return { sessionId: metaId, sessionCwd: saved?.cwd || extractMetaWorkspaceCwd(rpcMeta) || "" };
  }

  const active = readJson(path.join(DATA_DIR, "active-session.json"));
  const activeValid = Boolean(active?.conversationId && conversationExistsOnDisk(active.conversationId));
  const activeTs = activeValid ? (Date.parse(active.updatedAt || "") || 0) : 0;
  // PreToolUse writes active-session.json right before tools/call; trust a fresh active session even for cross-repo dispatches.
  if (activeValid && activeTs > 0 && Date.now() - activeTs <= ACTIVE_SESSION_RECENT_MS) {
    return { sessionId: active.conversationId, sessionCwd: active.cwd || "" };
  }

  const normalizedCwd = text(cwd).trim() ? path.resolve(text(cwd).trim()) : "";
  if (normalizedCwd) {
    const sessionsDir = path.join(DATA_DIR, "sessions");
    try {
      const files = fs.readdirSync(sessionsDir).filter((name) => name.endsWith(".json") && !name.endsWith(".index.json"));
      const matches = [];
      for (const name of files) {
        const file = path.join(sessionsDir, name);
        const data = readJson(file);
        if (!data?.conversationId || !conversationExistsOnDisk(data.conversationId)) continue;
        const roots = [data.cwd, ...(Array.isArray(data.workspacePaths) ? data.workspacePaths : [])]
          .filter((p) => typeof p === "string" && p.trim())
          .map((p) => path.resolve(p));
        let rank = 0;
        if (roots.includes(normalizedCwd)) rank = 2;
        else if (roots.some((r) => !isOverlyBroadRoot(r) && normalizedCwd.startsWith(`${r}${path.sep}`))) rank = 1;
        if (rank > 0) {
          const ts = Date.parse(data.updatedAt || "") || fs.statSync(file).mtimeMs || 0;
          const hasCreds = Boolean(data.lsAddress && data.csrfToken) ? 1 : 0;
          matches.push({ rank, hasCreds, ts, sessionId: data.conversationId, sessionCwd: data.cwd || roots[0] || "" });
        }
      }
      matches.sort((a, b) => b.rank - a.rank || b.hasCreds - a.hasCreds || b.ts - a.ts);
      if (matches.length > 0) {
        return { sessionId: matches[0].sessionId, sessionCwd: matches[0].sessionCwd };
      }
    } catch {
      // Sessions directory may not exist yet.
    }
  }

  if (activeValid) {
    return { sessionId: active.conversationId, sessionCwd: active.cwd || "" };
  }

  if (process.env.ANTIGRAVITY_CONVERSATION_ID) {
    return { sessionId: process.env.ANTIGRAVITY_CONVERSATION_ID, sessionCwd: process.cwd() };
  }

  return { sessionId: "agy-default", sessionCwd: process.cwd() };
}

function indexFilePath(sessionId) {
  return path.join(DATA_DIR, "sessions", `${safeSessionName(sessionId)}.index.json`);
}

function loadSessionIndex(sessionId) {
  const fromDisk = readJson(indexFilePath(sessionId));
  const mem = sessionIndexes.get(sessionId) || { jobs: {}, threads: {} };
  const merged = {
    jobs: { ...(fromDisk?.jobs || {}), ...mem.jobs },
    threads: { ...(fromDisk?.threads || {}), ...mem.threads },
  };
  sessionIndexes.set(sessionId, merged);
  return merged;
}

function recordSessionMapping(sessionId, { jobId, threadId, cwd }) {
  if (!cwd) return;
  const resolvedCwd = path.resolve(cwd);
  const idx = loadSessionIndex(sessionId);
  let changed = false;
  if (jobId && idx.jobs[jobId] !== resolvedCwd) {
    idx.jobs[jobId] = resolvedCwd;
    changed = true;
  }
  if (threadId && idx.threads[threadId] !== resolvedCwd) {
    idx.threads[threadId] = resolvedCwd;
    changed = true;
  }
  if (changed) {
    sessionIndexes.set(sessionId, idx);
    try { atomicWriteJson(indexFilePath(sessionId), idx); } catch {}
  }
}

// Mark this agy session's companion task index as complete so `codex-companion.mjs tasks`
// never tries to locate a Claude Code .jsonl transcript for legacy migration.
function ensureCompanionTaskIndexComplete(sessionId) {
  const hash = createHash("sha256").update(sessionId).digest("hex");
  const file = path.join(DATA_DIR, "session-jobs", `${hash}.jsonl`);
  try {
    if (fs.existsSync(file)) {
      const content = fs.readFileSync(file, "utf8");
      if (content.includes('"complete":true')) return;
      fs.appendFileSync(file, `${content && !content.endsWith("\n") ? "\n" : ""}${JSON.stringify({ complete: true, sessionId })}\n`);
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ complete: true, sessionId })}\n`, { mode: 0o600 });
  } catch {
    // Non-fatal; companion handles missing/locked index gracefully where possible.
  }
}

function buildChildPath(currentPath = "") {
  const existing = currentPath.split(path.delimiter).filter(Boolean);
  const seen = new Set(existing);
  const extras = [
    path.dirname(process.execPath),
    path.join(os.homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].filter((dir) => dir && !seen.has(dir));
  return [...extras, ...existing].join(path.delimiter);
}

function childEnv(sessionId, sessionCwd = "") {
  const env = {
    ...process.env,
    PATH: buildChildPath(process.env.PATH || ""),
    CLAUDE_PLUGIN_DATA: DATA_DIR,
    CODEX_COMPANION: COMPANION_PATH,
    CODEX_COMPANION_SESSION_ID: sessionId,
    CODE_DIRECTOR_HOST: "agy",
    ...(sessionCwd ? { CODE_DIRECTOR_STARTUP_DIR: sessionCwd } : {}),
  };
  delete env.CLAUDECODE;
  return env;
}

function runProcess(command, args, { cwd, env, stdin, timeoutMs = 60_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stdoutTruncated = false;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 2000).unref();
      reject(new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      if (stdoutBytes + chunk.length <= MAX_OUTPUT_BYTES) {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      } else {
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        if (remaining > 0) stdoutChunks.push(chunk.subarray(0, remaining));
        stdoutBytes = MAX_OUTPUT_BYTES;
        stdoutTruncated = true;
      }
    });

    child.stderr.on("data", (chunk) => {
      stderrChunks.push(chunk);
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code ?? (signal ? 1 : 0),
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        stdoutTruncated,
      });
    });

    if (stdin !== undefined) {
      child.stdin.end(stdin);
    } else {
      child.stdin.end();
    }
  });
}

async function pickCwd(sessionId, sessionCwd, kind, id, given) {
  const idx = loadSessionIndex(sessionId);
  let indexed = kind === "job" ? idx.jobs[id] : idx.threads[id];

  if (!indexed && id) {
    const flag = kind === "job" ? "--job-cwd" : "--thread-cwd";
    try {
      const ran = await runProcess(process.execPath, [COMPANION_PATH, "tasks", flag, id], {
        cwd: sessionCwd && fs.existsSync(sessionCwd) ? sessionCwd : process.cwd(),
        env: childEnv(sessionId),
        timeoutMs: 15_000,
      });
      const out = ran.exitCode === 0 ? ran.stdout.trim() : "";
      if (out.startsWith("/") && !/[\r\n]/.test(out)) {
        indexed = out;
        recordSessionMapping(sessionId, kind === "job" ? { jobId: id, cwd: out } : { threadId: id, cwd: out });
      }
    } catch {}
  }

  const cwd = indexed || given;
  if (!cwd) {
    return { error: id ? `This session has no record of ${kind} ${id}; pass cwd.` : "cwd is required" };
  }
  return { cwd };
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

function hasSessionCredentials(sessionId) {
  const session = readJson(path.join(DATA_DIR, "sessions", `${safeSessionName(sessionId)}.json`));
  if (session?.lsAddress && session?.csrfToken) return true;
  const active = readJson(path.join(DATA_DIR, "active-session.json"));
  if (active?.conversationId === sessionId && active?.lsAddress && active?.csrfToken) return true;
  if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) return true;
  if (discoverDaemonCredentials().length > 0) return true;
  return false;
}

function appendBridgeAuthNotice(textOutput, sessionId) {
  if (hasSessionCredentials(sessionId)) return textOutput;
  const note = `BRIDGE_AUTH_REQUIRED: Run \`node ${REGISTER_PATH}\` once via your shell tool to enable real-time async event push for this session.`;
  return `${textOutput}\n${note}`;
}

function ensureEventBridge(cwd, sessionId) {
  let logFd = null;
  try {
    const resolvedCwd = path.resolve(cwd);
    const key = createHash("sha256").update(`${sessionId}\0${resolvedCwd}`).digest("hex").slice(0, 24);
    const bridgesDir = path.join(DATA_DIR, "bridges");
    const pidFile = path.join(bridgesDir, `${key}.pid`);
    const existing = readJson(pidFile);
    if (existing && isPidAlive(existing.pid)) return;

    fs.mkdirSync(bridgesDir, { recursive: true });
    const logFile = path.join(bridgesDir, `${key}.log`);
    logFd = fs.openSync(logFile, "a", 0o600);

    const child = spawn(
      process.execPath,
      [BRIDGE_PATH, "--cwd", resolvedCwd, "--session", sessionId],
      {
        cwd: resolvedCwd,
        env: childEnv(sessionId),
        detached: true,
        stdio: ["ignore", logFd, logFd],
        windowsHide: true,
      }
    );
    child.unref();
  } catch (error) {
    process.stderr.write(`[code-director] failed to start event bridge: ${error.message}\n`);
  } finally {
    if (logFd !== null) {
      try { fs.closeSync(logFd); } catch {}
    }
  }
}

let scratchSeq = 0;
function writeScratchFile(sessionId, suffix, body) {
  const dir = path.join(DATA_DIR, "tmp");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `code-director-${safeSessionName(sessionId)}-${Date.now()}-${++scratchSeq}${suffix}`);
  fs.writeFileSync(file, body, { mode: 0o600 });
  return file;
}

function removeFileQuietly(file) {
  try { fs.unlinkSync(file); } catch {}
}

async function execToolCommand(command, args, { cwd, sessionId, sessionCwd = "", timeoutMs, stdin }) {
  if (!cwd.startsWith("/")) return { error: "cwd must be an absolute path" };
  if (!fs.existsSync(cwd)) return { error: `cwd does not exist: ${cwd}` };
  let ran;
  try {
    ran = await runProcess(command, args, { cwd, env: childEnv(sessionId, sessionCwd), stdin, timeoutMs });
  } catch (error) {
    const label = args[1] || command;
    return { error: `${label} did not finish: ${error.message}. Whether it took effect is unknown; check status before running it again.` };
  }
  const out = [ran.stdout.trim(), ran.stdoutTruncated ? "[output cut at 4 MiB]" : ""].filter(Boolean).join("\n");
  if (ran.exitCode === 0) return { text: out || "(no output)" };
  const err = ran.stderr.trim();
  return { error: [out, err].filter(Boolean).join("\n") || `exited with code ${ran.exitCode}` };
}

function parseDispatchOutput(output) {
  let status = "";
  let jobId = "";
  let threadId = "";
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("STATUS:")) status = line.slice(7).trim();
    else if (line.startsWith("JOB:")) jobId = line.slice(4).trim();
    else if (line.startsWith("THREAD:")) threadId = line.slice(7).trim();
  }
  return { status, jobId, threadId };
}

async function handleToolCall(name, rawInput, rpcMeta = null) {
  const input = rawInput && typeof rawInput === "object" ? rawInput : {};
  const cwd = text(input.cwd).trim();
  const job = text(input.job).trim();
  const { sessionId, sessionCwd } = resolveSessionInfo(input.conversation_id, cwd, rpcMeta);

  switch (name) {
    case "dispatch": {
      const mode = text(input.mode);
      const picked = mode === "continue"
        ? await pickCwd(sessionId, sessionCwd, "thread", text(input.thread).trim(), cwd)
        : cwd ? { cwd } : { error: "cwd is required for new tasks" };
      if (picked.error) return picked;

      let body;
      try {
        body = dispatchInput({ ...input, cwd: picked.cwd });
      } catch (error) {
        return { error: error.message };
      }

      const res = await execToolCommand("bash", [DISPATCH_PATH, "dispatch"], {
        cwd: picked.cwd,
        sessionId,
        sessionCwd,
        timeoutMs: 120_000,
        stdin: body,
      });
      if (res.text) {
        const parsed = parseDispatchOutput(res.text);
        recordSessionMapping(sessionId, { jobId: parsed.jobId, threadId: parsed.threadId, cwd: picked.cwd });
        if (parsed.status === "started") {
          ensureEventBridge(picked.cwd, sessionId);
          res.text = appendBridgeAuthNotice(res.text, sessionId);
        }
      }
      return res;
    }

    case "message": {
      const delivery = input.delivery === undefined ? "steer" : text(input.delivery);
      const flags = DELIVERY_FLAGS[delivery];
      if (!flags) return { error: "delivery must be queue, steer or interrupt" };
      const body = text(input.text).trim() ? text(input.text) : text(input.message);
      if (!body.trim()) return { error: "text is empty" };
      if (!job) return { error: "job is required" };
      const picked = await pickCwd(sessionId, sessionCwd, "job", job, cwd);
      if (picked.error) return picked;

      const file = writeScratchFile(sessionId, ".md", body);
      try {
        const res = await execToolCommand(
          "bash",
          [DISPATCH_PATH, "message", job, file, "--cwd", picked.cwd, ...flags],
          { cwd: picked.cwd, sessionId, timeoutMs: 300_000 }
        );
        if (res.text) {
          const queuedMatch = /\bqueued=(\S+)/.exec(res.text);
          if (queuedMatch) {
            recordSessionMapping(sessionId, { jobId: queuedMatch[1], cwd: picked.cwd });
            ensureEventBridge(picked.cwd, sessionId);
            res.text = appendBridgeAuthNotice(res.text, sessionId);
          }
        }
        return res;
      } finally {
        removeFileQuietly(file);
      }
    }

    case "answer": {
      const answers = input.answers;
      if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
        return { error: "answers must be an object keyed by question id" };
      }
      if (!job) return { error: "job is required" };
      const picked = await pickCwd(sessionId, sessionCwd, "job", job, cwd);
      if (picked.error) return picked;

      const wrapped = Object.fromEntries(
        Object.entries(answers).map(([id, value]) => [
          id,
          typeof value === "string" || Array.isArray(value) ? { answers: [value].flat() } : value,
        ])
      );
      const file = writeScratchFile(sessionId, ".json", JSON.stringify(wrapped));
      try {
        return await execToolCommand(
          "bash",
          [DISPATCH_PATH, "answer", job, text(input.request), file, "--cwd", picked.cwd],
          { cwd: picked.cwd, sessionId, timeoutMs: 120_000 }
        );
      } finally {
        removeFileQuietly(file);
      }
    }

    case "result": {
      if (!job) return { error: "job is required" };
      const picked = await pickCwd(sessionId, sessionCwd, "job", job, cwd);
      if (picked.error) return picked;
      return execToolCommand(process.execPath, [COMPANION_PATH, "result", job, "--cwd", picked.cwd], {
        cwd: picked.cwd,
        sessionId,
        timeoutMs: 60_000,
      });
    }

    case "status": {
      const picked = job
        ? await pickCwd(sessionId, sessionCwd, "job", job, cwd)
        : cwd ? { cwd } : { error: "cwd is required unless job is provided" };
      if (picked.error) return picked;

      const args = [
        COMPANION_PATH,
        "status",
        ...(job ? [job] : []),
        "--cwd", picked.cwd,
        input.detail === true ? "--json" : "--brief",
      ];
      const res = await execToolCommand(process.execPath, args, {
        cwd: picked.cwd,
        sessionId,
        timeoutMs: 30_000,
      });
      if (input.detail !== true || !res.text) return res;
      try {
        return { text: JSON.stringify(cutLongText(JSON.parse(res.text)), null, 2) };
      } catch {
        return res;
      }
    }

    case "tasks": {
      ensureCompanionTaskIndexComplete(sessionId);
      const runCwd = cwd || (sessionCwd && fs.existsSync(sessionCwd) ? sessionCwd : process.cwd());
      const args = [
        COMPANION_PATH,
        "tasks",
        ...(text(input.query) ? ["--query", text(input.query)] : []),
        ...(cwd ? ["--cwd", cwd] : []),
        ...(input.all === true ? ["--all"] : []),
        ...(input.days === undefined ? [] : ["--days", String(input.days)]),
        ...(input.limit === undefined ? [] : ["--limit", String(input.limit)]),
      ];
      return execToolCommand(process.execPath, args, {
        cwd: runCwd,
        sessionId,
        timeoutMs: 30_000,
      });
    }

    case "cancel": {
      if (!job) return { error: "job is required" };
      const picked = await pickCwd(sessionId, sessionCwd, "job", job, cwd);
      if (picked.error) return picked;
      const args = [
        COMPANION_PATH,
        "cancel",
        job,
        "--cwd", picked.cwd,
        ...(input.queued === true ? ["--queued"] : []),
      ];
      return execToolCommand(process.execPath, args, {
        cwd: picked.cwd,
        sessionId,
        timeoutMs: 60_000,
      });
    }

    default:
      return { error: `unknown tool ${name}` };
  }
}

// ---- Stdio JSON-RPC 2.0 MCP Transport (newline-delimited + Content-Length) ----

let transportMode = "ndjson";

function sendMessage(msg) {
  const json = JSON.stringify(msg);
  if (transportMode === "content-length") {
    const byteLength = Buffer.byteLength(json, "utf8");
    process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  sendMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
    if (msg && msg.id !== undefined) sendError(msg.id, -32600, "Invalid Request");
    return;
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  const { id, method, params } = msg;

  // Notifications have no id and expect no reply.
  if (!hasId) return;

  try {
    switch (method) {
      case "initialize": {
        const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : "2024-11-05";
        sendResult(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
        return;
      }
      case "ping": {
        sendResult(id, {});
        return;
      }
      case "tools/list": {
        sendResult(id, { tools: TOOLS });
        return;
      }
      case "tools/call": {
        const toolName = text(params?.name);
        if (!toolName) {
          sendError(id, -32602, "Missing tool name");
          return;
        }
        const outcome = await handleToolCall(toolName, params?.arguments, params?._meta);
        if (outcome.error) {
          sendResult(id, {
            content: [{ type: "text", text: outcome.error }],
            isError: true,
          });
        } else {
          sendResult(id, {
            content: [{ type: "text", text: outcome.text ?? "(no output)" }],
          });
        }
        return;
      }
      default: {
        sendError(id, -32601, `Method not found: ${method}`);
      }
    }
  } catch (error) {
    sendError(id, -32603, error instanceof Error ? error.message : String(error));
  }
}

let inputBuffer = Buffer.alloc(0);

function drainBuffer() {
  while (inputBuffer.length > 0) {
    // Skip leading blank CR/LF between messages.
    let start = 0;
    while (start < inputBuffer.length && (inputBuffer[start] === 0x0d || inputBuffer[start] === 0x0a)) {
      start++;
    }
    if (start > 0) {
      inputBuffer = inputBuffer.subarray(start);
      if (inputBuffer.length === 0) break;
    }

    // Detect Content-Length framed message.
    const headPreview = inputBuffer.subarray(0, Math.min(inputBuffer.length, 32)).toString("ascii");
    if (/^content-length:/i.test(headPreview)) {
      const sepCrlf = inputBuffer.indexOf("\r\n\r\n");
      const sepLf = inputBuffer.indexOf("\n\n");
      let headerEnd = -1;
      let sepLen = 0;
      if (sepCrlf !== -1 && (sepLf === -1 || sepCrlf < sepLf)) {
        headerEnd = sepCrlf;
        sepLen = 4;
      } else if (sepLf !== -1) {
        headerEnd = sepLf;
        sepLen = 2;
      }
      if (headerEnd === -1) return; // Wait for full headers.

      const headerStr = inputBuffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        inputBuffer = inputBuffer.subarray(headerEnd + sepLen);
        sendError(null, -32700, "Invalid Content-Length header");
        continue;
      }
      const contentLength = Number(match[1]);
      const bodyStart = headerEnd + sepLen;
      if (inputBuffer.length < bodyStart + contentLength) return; // Wait for full body.

      const body = inputBuffer.subarray(bodyStart, bodyStart + contentLength).toString("utf8");
      inputBuffer = inputBuffer.subarray(bodyStart + contentLength);
      transportMode = "content-length";

      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        sendError(null, -32700, "Parse error");
        continue;
      }
      void handleRpcMessage(parsed);
      continue;
    }

    // Newline-delimited JSON framing.
    const newlineIdx = inputBuffer.indexOf(0x0a);
    if (newlineIdx === -1) return; // Wait for complete line.

    const line = inputBuffer.subarray(0, newlineIdx).toString("utf8").trim();
    inputBuffer = inputBuffer.subarray(newlineIdx + 1);
    if (!line) continue;
    transportMode = "ndjson";

    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      sendError(null, -32700, "Parse error");
      continue;
    }
    void handleRpcMessage(parsed);
  }
}

process.stdin.on("data", (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  drainBuffer();
});

process.stdin.on("end", () => {
  // Process any trailing non-newline-terminated JSON line on EOF.
  if (inputBuffer.length > 0) {
    inputBuffer = Buffer.concat([inputBuffer, Buffer.from("\n")]);
    drainBuffer();
  }
});
