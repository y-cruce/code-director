#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const DATA_DIR = process.env.CODE_DIRECTOR_DATA_DIR
  || process.env.CLAUDE_PLUGIN_DATA
  || path.join(os.homedir(), ".local", "share", "code-director");

function safeSessionName(id) {
  const cleaned = String(id ?? "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return null;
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

const conversationId = String(process.env.ANTIGRAVITY_CONVERSATION_ID || "").trim();
const lsAddress = String(process.env.ANTIGRAVITY_LS_ADDRESS || "").trim();
const csrfToken = String(process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();

if (!conversationId || !lsAddress || !csrfToken) {
  const missing = [
    !conversationId && "ANTIGRAVITY_CONVERSATION_ID",
    !lsAddress && "ANTIGRAVITY_LS_ADDRESS",
    !csrfToken && "ANTIGRAVITY_CSRF_TOKEN",
  ].filter(Boolean);
  process.stderr.write(`REGISTER_FAILED: missing ${missing.join(", ")} (run this inside the agy shell tool)\n`);
  process.exit(1);
}

const safeId = safeSessionName(conversationId);
const sessionFile = path.join(DATA_DIR, "sessions", `${safeId}.json`);
const existing = readJson(sessionFile) || {};
const now = new Date().toISOString();
const cwd = existing.cwd || process.cwd();
const workspacePaths = Array.isArray(existing.workspacePaths) && existing.workspacePaths.length > 0
  ? existing.workspacePaths
  : [cwd];

const payload = {
  conversationId,
  cwd,
  workspacePaths,
  lsAddress,
  csrfToken,
  registeredAt: now,
  updatedAt: now,
};

atomicWriteJson(sessionFile, payload);
const activeFile = path.join(DATA_DIR, "active-session.json");
const active = readJson(activeFile);
if (!active?.conversationId || active.conversationId === conversationId) {
  atomicWriteJson(activeFile, payload);
}

// Wake any already-running event-bridge processes for this session so buffered events flush immediately.
let signaled = 0;
const bridgesDir = path.join(DATA_DIR, "bridges");
try {
  for (const name of fs.readdirSync(bridgesDir)) {
    if (!name.endsWith(".pid")) continue;
    const meta = readJson(path.join(bridgesDir, name));
    if (meta?.sessionId === conversationId && Number.isSafeInteger(meta.pid) && meta.pid > 0) {
      try {
        process.kill(meta.pid, "SIGUSR1");
        signaled += 1;
      } catch {}
    }
  }
} catch {}

process.stdout.write(`REGISTERED session=${conversationId} ls=${lsAddress} bridges_signaled=${signaled}\n`);
