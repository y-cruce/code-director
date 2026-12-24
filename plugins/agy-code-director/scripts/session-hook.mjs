#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const DATA_DIR = process.env.CODE_DIRECTOR_DATA_DIR || path.join(os.homedir(), ".local", "share", "code-director");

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

try {
  // Never let a dispatched agy child executor overwrite the director's session registry.
  if (process.env.CODEX_ACP_COMPANION_PATH) {
    process.stdout.write("{}\n");
    process.exit(0);
  }
  const raw = fs.readFileSync(0, "utf8").trim();
  const input = raw ? JSON.parse(raw) : {};
  const conversationId = String(input.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || "").trim();
  const safeId = safeSessionName(conversationId);

  if (safeId) {
    const sessionFile = path.join(DATA_DIR, "sessions", `${safeId}.json`);
    const existing = readJson(sessionFile) || {};
    const workspacePaths = Array.isArray(input.workspacePaths)
      ? input.workspacePaths.filter((p) => typeof p === "string" && p.trim())
      : (Array.isArray(existing.workspacePaths) ? existing.workspacePaths : []);
    const cwd = (typeof input.cwd === "string" && input.cwd.trim())
      ? input.cwd.trim()
      : (workspacePaths[0] || existing.cwd || "");
    const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS || existing.lsAddress || "";
    const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN || existing.csrfToken || "";

    const payload = {
      conversationId,
      cwd,
      workspacePaths,
      lsAddress,
      csrfToken,
      updatedAt: new Date().toISOString(),
    };

    atomicWriteJson(sessionFile, payload);
    atomicWriteJson(path.join(DATA_DIR, "active-session.json"), payload);
  }
} catch {
  // Never fail-block the agent lifecycle.
}

process.stdout.write("{}\n");
