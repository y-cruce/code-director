import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../skills/code-director/scripts/dispatch.sh", import.meta.url));

test("reviews default to Freehand, pin the requested target, and keep explicit Codex native reviews", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "freehand-review-dispatch-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  for (const message of ["base", "change"]) {
    if (message === "change") git("switch", "-qc", "change");
    git("-c", "user.name=Review Test", "-c", "user.email=review@example.invalid",
      "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", message);
  }
  const base = git("rev-parse", "main");
  const head = git("rev-parse", "HEAD");
  const companion = path.join(cwd, "companion.mjs");
  fs.writeFileSync(companion, `// executor-command executor-preset notify-director case "message":
console.log(JSON.stringify({ args: process.argv.slice(2), jobId: "task-review" }));
`);
  const fakeFreehand = path.join(cwd, "fake-freehand");
  fs.writeFileSync(fakeFreehand, "#!/usr/bin/env python3\n", { mode: 0o755 });
  const env = {
    ...process.env,
    CODEX_COMPANION: companion,
    CODEX_DIRECTOR_EXECUTOR: "codex",
    CODEX_DIRECTOR_FREEHAND_COMMAND: fakeFreehand,
    TMPDIR: cwd,
  };
  const focus = "Check the stock boundary.\nTrace the caller.";
  const launch = (mode, headers, brief = "Review.") => {
    const input = path.join(cwd, "dispatch.md");
    fs.writeFileSync(input, `NAME: inventory review\nMODE: ${mode}\nCWD: ${cwd}\n${headers}\n${brief}\n`);
    return spawnSync("bash", [SCRIPT, "launch", input], { cwd, env, encoding: "utf8" });
  };
  const freehand = "EXECUTOR: freehand\nEXECUTOR_COMMAND: /custom/freehand\n";
  const freehandLauncher = path.join(path.dirname(SCRIPT), "freehand-acp.sh");
  for (const [mode, headers, target, expectedCommand] of [
    ["review", "BASE: main\n", `branch against main (merge-base ${base}, head ${head})`, freehandLauncher],
    ["adversarial-review", "COMMIT: HEAD~\n", `commit ${base}`, freehandLauncher],
    ["review", freehand, "working tree", "/custom/freehand"],
    ["adversarial-review", freehand + "BASE: main\n", `branch against main (merge-base ${base}, head ${head})`, "/custom/freehand"],
  ]) {
    const result = launch(mode, headers, focus);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^JOB=task-review$/m);
    const work = result.stdout.match(/^WORK=(.+)$/m)[1];
    const { args } = JSON.parse(fs.readFileSync(path.join(work, "launch.json"), "utf8"));
    assert.equal(args[0], "task");
    assert.equal(args[args.indexOf("--executor") + 1], "acp");
    assert.equal(args[args.indexOf("--executor-preset") + 1], "freehand");
    assert.equal(args[args.indexOf("--executor-command") + 1], expectedCommand);
    const prompt = fs.readFileSync(path.join(work, "prompt.md"), "utf8");
    assert.ok(prompt.includes(`Mode: ${mode}\nTarget: ${target}\n`));
    assert.match(prompt, /# Code review/);
    assert.match(prompt, /started by an automated director agent/);
    assert.match(prompt, /Work only in the assigned CWD\. This is a read-only review\. Keep repository files, the Git index, and commits intact\. You may run verification tests in a temporary directory\./);
    assert.doesNotMatch(prompt, /codex-executor|notify-director|notify_director|ask-director|request_user_input|APFS|dependency caches|submodule|Report the branch/i);
    assert.equal(prompt.includes(focus), mode === "adversarial-review");
  }
  for (const [headers, error] of [
    [freehand + "BASE: main\nCOMMIT: HEAD\n", /choose either BASE or COMMIT/],
    [freehand + "COMMIT: missing\n", /cannot resolve COMMIT/],
    ["EXECUTOR: codex\nCOMMIT: HEAD\n", /COMMIT is only supported for Freehand/],
  ]) {
    const result = launch("review", headers);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, error);
  }
  const waitFlag = new Int32Array(new SharedArrayBuffer(4));
  for (const mode of ["review", "adversarial-review"]) {
    const result = launch(mode, "EXECUTOR: codex\nBASE: main\n", focus);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /^JOB=/m);
    const work = result.stdout.match(/^WORK=(.+)$/m)[1];
    assert.equal(fs.existsSync(path.join(work, "prompt.md")), false);
    const exitFile = path.join(work, "exit");
    for (let i = 0; i < 100 && !fs.existsSync(exitFile); i += 1) Atomics.wait(waitFlag, 0, 0, 20);
    assert.ok(fs.existsSync(exitFile), `${mode}: detached companion did not finish`);
    const { args } = JSON.parse(fs.readFileSync(path.join(work, "out.txt"), "utf8"));
    assert.equal(args[0], mode);
    assert.equal(args[args.indexOf("--scope") + 1], "branch");
    assert.equal(args[args.indexOf("--base") + 1], "main");
    assert.equal(args.includes("--executor"), false);
  }
});

test("ACP presets start and continue without inheriting generic ACP modes or models", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-dispatch-test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const companion = path.join(cwd, "companion.mjs");
  const recording = path.join(cwd, "args.json");
  fs.writeFileSync(companion, `import fs from "node:fs";
// Capability markers: executor-command executor-preset notify-director ask-director "executor-permissions" "label" "thread" danger-full-access case "message":
if (process.argv[2] === "status") {
  const recorded = JSON.parse(fs.readFileSync(process.env.RECORDING, "utf8"));
  if (recorded.includes("--thread")) process.exit(1);
  console.log(JSON.stringify({ job: { id: "task-test", status: "running", threadId: "session-test" } }));
}
else {
  if (!process.argv.includes("--thread") && (process.env.CODEX_COMPANION_ACP_MODE || process.env.CODEX_COMPANION_ACP_MODEL)) throw new Error("Preset inherited a generic ACP mode/model");
  fs.writeFileSync(process.env.RECORDING, JSON.stringify(process.argv.slice(2))); console.log(JSON.stringify({ jobId: "task-test" }));
}
`);
  const env = { ...process.env, CODEX_COMPANION: companion, CODEX_DIRECTOR_DSH_COMMAND: "/custom/dsh",
    CODEX_DIRECTOR_ANTIGRAVITY_COMMAND: "/custom/agy",
    CLAUDE_CONFIG_DIR: cwd, RECORDING: recording, TMPDIR: cwd,
    CODEX_COMPANION_ACP_MODE: "other-agent-mode", CODEX_COMPANION_ACP_MODEL: "other-agent-model" };
  // The dsh lookup reads $DSH_HOME/profiles/acp-fork; a DSH_HOME inherited from a dsh-hosted
  // shell would point the test at the real profile store instead of the fake $HOME.
  delete env.DSH_HOME;
  delete env.CODEX_COMPANION_TRANSCRIPT_PATH;
  delete env.CODEX_COMPANION_SESSION_ID;
  delete env.CODEX_DIRECTOR_DSH_ARGS;
  delete env.CODEX_DIRECTOR_ANTIGRAVITY_GEMINI_DIR;
  const localAgy = path.join(cwd, ".local/bin/agy");
  fs.mkdirSync(path.dirname(localAgy), { recursive: true });
  fs.writeFileSync(localAgy, "#!/bin/sh\n", { mode: 0o755 });
  // dsh: with the acp-fork profile installed in $HOME/.dsh (set up below), the default
  // launch is acp-fork; without it, acp.
  fs.mkdirSync(path.join(cwd, ".dsh/profiles/acp-fork"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".dsh/profiles/acp-fork/package.json"), "{}\n");
  for (const [executor, command, launchArgs] of [["dsh", "/custom/dsh", ["--profile", "acp-fork"]],
    ["antigravity", "/custom/agy", ["acp"]], ["agy", localAgy, ["acp"]]]) {
    for (const [mode, extra] of [
      ["investigate", ""],
      ["continue", "THREAD: session-test\nEXECUTOR_PERMISSIONS: ask\nEXECUTOR_ARGS: [\"--debug\"]\nEXECUTOR_EFFORT: low\n"]
    ]) {
      const resumed = mode === "continue";
      // Every run uses the fake $HOME (cwd) so the dsh profile lookup is deterministic.
      const presetEnv = executor === "agy" ? { ...env, HOME: cwd, CODEX_DIRECTOR_ANTIGRAVITY_COMMAND: "" } : { ...env, HOME: cwd };
      const result = spawnSync("bash", [SCRIPT, "dispatch"], { cwd, env: presetEnv, encoding: "utf8",
        input: `MODE: ${mode}\nNAME: ACP conversation\nCWD: ${cwd}\nEXECUTOR: ${executor}\n${extra}\nContinue the work.\n` });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /THREAD: session-test/);
      const args = JSON.parse(fs.readFileSync(recording, "utf8"));
      const value = flag => args[args.indexOf(flag) + 1];
      assert.equal(value("--executor-preset"), executor);
      if (resumed) assert.equal(args.includes("--executor"), false, "transport comes from the thread");
      else {
        assert.equal(value("--executor"), "acp");
        assert.equal(value("--executor-command"), command);
      }
      assert.deepEqual(JSON.parse(value("--executor-args")), resumed ? ["--debug"] : launchArgs);
      assert.equal(value("--executor-permissions"), resumed ? "ask" : "allow-once");
      if (resumed || executor === "dsh") assert.equal(value("--executor-effort"), resumed ? "low" : "xhigh");
      else assert.equal(args.includes("--executor-effort"), false, `${executor} new-session effort belongs to the driver`);
      assert.equal(args.includes("--executor-mode"), false);
      assert.equal(args.includes("--executor-model"), false);
      if (mode === "continue") assert.equal(value("--thread"), "session-test");
      const prompt = fs.readFileSync(value("--prompt-file"), "utf8");
      if (mode === "investigate") {
        assert.match(prompt, /started by an automated director agent/);
        assert.match(prompt, /codex-executor\/SKILL\.md/);
        assert.doesNotMatch(prompt, /notify-director|notify_director|ask-director|request_user_input|APFS|dependency caches|submodule/i);
      }
    }
  }
  const executorRoot = path.join(cwd, ".gemini/executor");
  fs.mkdirSync(executorRoot, { recursive: true });
  fs.writeFileSync(path.join(executorRoot, "GEMINI.md"), "Executor rules");
  const customRoot = '/custom/agy "quoted"\\root';
  for (const row of [
    { expected: ["acp", "--gemini-dir", ".gemini/executor"] },
    { root: customRoot, expected: ["acp", "--gemini-dir", customRoot] },
    { root: "~/.gemini/custom", expected: ["acp", "--gemini-dir", path.join(cwd, ".gemini/custom")] },
    { root: "", expected: ["acp"] },
    { root: customRoot, extra: 'EXECUTOR_ARGS: ["acp","--stdio"]\n', expected: ["acp", "--stdio"] },
    { root: customRoot, mode: "continue", extra: "THREAD: session-test\n" }
  ]) {
    const agyEnv = { ...env, HOME: cwd };
    if (row.root !== undefined) agyEnv.CODEX_DIRECTOR_ANTIGRAVITY_GEMINI_DIR = row.root;
    const result = spawnSync("bash", [SCRIPT, "dispatch"], { cwd, env: agyEnv, encoding: "utf8",
      input: `MODE: ${row.mode ?? "investigate"}\nNAME: agy root\nCWD: ${cwd}\nEXECUTOR: agy\n${row.extra ?? ""}\nInspect.\n` });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const args = JSON.parse(fs.readFileSync(recording, "utf8"));
    const index = args.indexOf("--executor-args");
    if (row.mode === "continue") assert.equal(index, -1, "restore the thread's original arguments");
    else assert.deepEqual(JSON.parse(args[index + 1]), row.expected);
  }
  const pathDsh = path.join(cwd, "bin/dsh");
  fs.mkdirSync(path.dirname(pathDsh), { recursive: true });
  fs.writeFileSync(pathDsh, "#!/bin/sh\n", { mode: 0o755 });
  for (const row of [
    // acp-fork profile installed in $DSH_HOME → PATH dsh runs it (with modes).
    { name: "acp-fork installed", installed: true, mode: "plan", expected: ["--profile", "acp-fork"] },
    // No acp-fork profile → acp, which has no session modes.
    { name: "PATH", expected: ["--profile", "acp"] },
    { name: "env default args", command: "/custom/dsh", envArgs: ["--profile", "acp-fork"], mode: "plan", expected: ["--profile", "acp-fork"] },
    { name: "PATH override", envArgs: ["--profile", "acp-fork"], args: ["--custom"], expected: ["--custom"] },
    { name: "PATH mode", mode: "plan", refused: true }
  ]) {
    const home = path.join(cwd, row.name);
    fs.mkdirSync(home, { recursive: true });
    const profilePackage = path.join(home, ".dsh/profiles/acp-fork/package.json");
    if (row.installed) {
      fs.mkdirSync(path.dirname(profilePackage), { recursive: true });
      fs.writeFileSync(profilePackage, "{}\n");
    }
    const selected = spawnSync("bash", [SCRIPT, "dispatch"], {
      cwd, env: { ...env, HOME: home, PATH: `${path.dirname(pathDsh)}${path.delimiter}${env.PATH}`,
        CODEX_DIRECTOR_DSH_COMMAND: row.command ?? "", CODEX_DIRECTOR_DSH_ARGS: row.envArgs ? JSON.stringify(row.envArgs) : "" }, encoding: "utf8",
      input: `MODE: investigate\nNAME: ${row.name} DSH\nCWD: ${cwd}\nEXECUTOR: dsh\n${row.mode ? `EXECUTOR_MODE: ${row.mode}\n` : ""}${row.args ? `EXECUTOR_ARGS: ${JSON.stringify(row.args)}\n` : ""}\nInspect.\n`
    });
    if (row.refused) {
      assert.notEqual(selected.status, 0, selected.stdout + selected.stderr);
      assert.match(selected.stdout, /acp profile has no session modes/);
      continue;
    }
    assert.equal(selected.status, 0, selected.stdout + selected.stderr);
    const args = JSON.parse(fs.readFileSync(recording, "utf8"));
    const value = flag => args[args.indexOf(flag) + 1];
    const command = row.command ?? pathDsh;
    assert.equal(value("--executor-command"), command);
    assert.deepEqual(JSON.parse(value("--executor-args")), row.expected);
    if (row.mode) assert.equal(value("--executor-mode"), row.mode);
    else assert.equal(args.includes("--executor-mode"), false);
    t.diagnostic(`DSH ${row.name}: ${command} ${JSON.stringify(row.expected)}`);
  }
  const pathCca = path.join(cwd, "cca-bin/claude-agent-acp");
  fs.mkdirSync(path.dirname(pathCca), { recursive: true });
  fs.writeFileSync(pathCca, "#!/bin/sh\n", { mode: 0o755 });
  for (const row of [
    { name: "explicit command beats local and PATH", hasLocal: true, hasPath: true, command: "/custom/cc-acp", expected: "/custom/cc-acp" },
    { name: "local cc-acp beats PATH", hasLocal: true, hasPath: true, expectedLocal: true },
    { name: "PATH claude-agent-acp fallback", hasLocal: false, hasPath: true, expected: pathCca },
    { name: "explicit overrides win and CODEX_DIRECTOR_EXECUTOR_MODE is ignored", hasLocal: false, hasPath: true,
      mode: "plan", permissions: "ask", effort: "low", args: ["--flag"], expected: pathCca },
    { name: "missing both fails", hasLocal: false, hasPath: false, missing: true }
  ]) {
    const home = path.join(cwd, `cca-${row.name.replace(/\W+/g, "-")}`);
    fs.mkdirSync(home, { recursive: true });
    const homeLocal = path.join(home, ".local/bin/cc-acp");
    if (row.hasLocal) {
      fs.mkdirSync(path.dirname(homeLocal), { recursive: true });
      fs.writeFileSync(homeLocal, "#!/bin/sh\n", { mode: 0o755 });
    }
    const headers = [
      row.command ? `EXECUTOR_COMMAND: ${row.command}` : "",
      row.mode ? `EXECUTOR_MODE: ${row.mode}` : "",
      row.permissions ? `EXECUTOR_PERMISSIONS: ${row.permissions}` : "",
      row.effort ? `EXECUTOR_EFFORT: ${row.effort}` : "",
      row.args ? `EXECUTOR_ARGS: ${JSON.stringify(row.args)}` : ""
    ].filter(Boolean).join("\n");
    const runPath = row.hasPath ? `${path.dirname(pathCca)}${path.delimiter}${env.PATH}` : "/usr/bin:/bin";
    const selected = spawnSync("bash", [SCRIPT, "dispatch"], {
      cwd, env: { ...env, HOME: home, PATH: runPath, CODEX_DIRECTOR_EXECUTOR_MODE: "other-agent-mode" }, encoding: "utf8",
      input: `MODE: investigate\nNAME: ${row.name}\nCWD: ${cwd}\nEXECUTOR: cca\n${headers ? `${headers}\n` : ""}\nInspect.\n`
    });
    if (row.missing) {
      assert.notEqual(selected.status, 0, selected.stdout + selected.stderr);
      assert.match(selected.stdout, /CODEX_FAILED: cc-acp \/ claude-agent-acp not found/);
      continue;
    }
    assert.equal(selected.status, 0, selected.stdout + selected.stderr);
    const args = JSON.parse(fs.readFileSync(recording, "utf8"));
    const value = flag => args[args.indexOf(flag) + 1];
    assert.equal(value("--executor-command"), row.expectedLocal ? homeLocal : row.expected, row.name);
    assert.deepEqual(JSON.parse(value("--executor-args")), row.args ?? [], row.name);
    assert.equal(value("--executor-mode"), row.mode ?? "bypassPermissions", row.name);
    assert.equal(value("--executor-permissions"), row.permissions ?? "allow-once", row.name);
    if (row.effort) assert.equal(value("--executor-effort"), row.effort, row.name);
    else assert.equal(args.includes("--executor-effort"), false, row.name);
  }
  const freehandLauncher = path.join(path.dirname(SCRIPT), "freehand-acp.sh");
  const pathFreehand = path.join(cwd, "freehand-bin/freehand");
  fs.mkdirSync(path.dirname(pathFreehand), { recursive: true });
  fs.writeFileSync(pathFreehand, "#!/usr/bin/env python3\n", { mode: 0o755 });
  for (const row of [
    { name: "default args without model or effort", hasLocal: true, hasPath: true, expectedCommand: freehandLauncher, expectedArgs: ["acp"] },
    { name: "fhd alias normalizes to freehand", executor: "fhd", hasLocal: true, hasPath: true, expectedCommand: freehandLauncher, expectedArgs: ["acp"] },
    { name: "MODEL and EXECUTOR_EFFORT placed before acp without companion flags", hasLocal: false, hasPath: true,
      model: "gpt-6.2-sol", effort: "medium", expectedCommand: freehandLauncher,
      expectedArgs: ["--model", "gpt-6.2-sol", "--effort", "medium", "acp"] },
    { name: "MODEL and EXECUTOR_EFFORT placed before explicit EXECUTOR_ARGS", hasLocal: false, hasPath: true,
      model: "gpt-6.2-sol", effort: "high", args: ["--provider", "openai-chat", "acp"], expectedCommand: freehandLauncher,
      expectedArgs: ["--model", "gpt-6.2-sol", "--effort", "high", "--provider", "openai-chat", "acp"] },
    { name: "explicit EXECUTOR_COMMAND overrides launcher", hasLocal: false, hasPath: false,
      command: "/custom/freehand", expectedCommand: "/custom/freehand", expectedArgs: ["acp"] },
    { name: "missing freehand fails", hasLocal: false, hasPath: false, missing: true }
  ]) {
    const home = path.join(cwd, `freehand-${row.name.replace(/\W+/g, "-")}`);
    fs.mkdirSync(home, { recursive: true });
    const homeLocal = path.join(home, ".local/bin/freehand");
    if (row.hasLocal) {
      fs.mkdirSync(path.dirname(homeLocal), { recursive: true });
      fs.writeFileSync(homeLocal, "#!/usr/bin/env python3\n", { mode: 0o755 });
    }
    const headers = [
      row.command ? `EXECUTOR_COMMAND: ${row.command}` : "",
      row.model ? `MODEL: ${row.model}` : "",
      row.effort ? `EXECUTOR_EFFORT: ${row.effort}` : "",
      row.args ? `EXECUTOR_ARGS: ${JSON.stringify(row.args)}` : ""
    ].filter(Boolean).join("\n");
    const runPath = row.hasPath ? `${path.dirname(pathFreehand)}${path.delimiter}${env.PATH}` : `${path.dirname(process.execPath)}${path.delimiter}/usr/bin:/bin`;
    const selected = spawnSync("bash", [SCRIPT, "dispatch"], {
      cwd, env: { ...env, HOME: home, PATH: runPath, CODEX_DIRECTOR_FREEHAND_COMMAND: "",
        CODEX_COMPANION_ACP_EFFORT: "low" }, encoding: "utf8",
      input: `MODE: investigate\nNAME: ${row.name}\nCWD: ${cwd}\nEXECUTOR: ${row.executor ?? "freehand"}\n${headers ? `${headers}\n` : ""}\nInspect.\n`
    });
    if (row.missing) {
      assert.notEqual(selected.status, 0, selected.stdout + selected.stderr);
      assert.match(selected.stdout, /CODEX_FAILED: freehand not found/);
      continue;
    }
    assert.equal(selected.status, 0, selected.stdout + selected.stderr);
    const args = JSON.parse(fs.readFileSync(recording, "utf8"));
    const value = flag => args[args.indexOf(flag) + 1];
    assert.equal(value("--executor-preset"), "freehand", row.name);
    assert.equal(value("--executor"), "acp", row.name);
    assert.equal(value("--executor-command"), row.expectedCommand, row.name);
    assert.deepEqual(JSON.parse(value("--executor-args")), row.expectedArgs, row.name);
    assert.equal(args.includes("--executor-model"), false, row.name);
    assert.equal(args.includes("--executor-effort"), false, row.name);
  }
  const fhdContinued = spawnSync("bash", [SCRIPT, "dispatch"], {
    cwd,
    env,
    encoding: "utf8",
    input: `MODE: continue\nNAME: fhd continue alias\nCWD: ${cwd}\nEXECUTOR: fhd\nTHREAD: freehand-thread\n\nContinue.\n`
  });
  assert.equal(fhdContinued.status, 0, fhdContinued.stdout + fhdContinued.stderr);
  const fhdContinuedArgs = JSON.parse(fs.readFileSync(recording, "utf8"));
  assert.equal(fhdContinuedArgs[fhdContinuedArgs.indexOf("--executor-preset") + 1], "freehand");
  assert.equal(fhdContinuedArgs.includes("--executor"), false);
  const continued = spawnSync("bash", [SCRIPT, "dispatch"], {
    cwd,
    env: { ...env, CODEX_DIRECTOR_EXECUTOR: "agy" },
    encoding: "utf8",
    input: `MODE: continue\nNAME: original executor\nCWD: ${cwd}\nTHREAD: codex-thread\n\nContinue.\n`
  });
  assert.equal(continued.status, 0, continued.stdout + continued.stderr);
  assert.match(continued.stdout, /THREAD: codex-thread/);
  const continuedArgs = JSON.parse(fs.readFileSync(recording, "utf8"));
  for (const flag of ["--executor", "--executor-preset", "--executor-command", "--executor-args", "--executor-effort"]) {
    assert.equal(continuedArgs.includes(flag), false, `continue must not supply a default ${flag}`);
  }
  const forkRejected = spawnSync("bash", [SCRIPT, "dispatch"], {
    cwd,
    env,
    encoding: "utf8",
    input: `MODE: fork\nNAME: removed mode\nCWD: ${cwd}\nTHREAD: codex-thread\n\nContinue.\n`
  });
  assert.notEqual(forkRejected.status, 0);
  assert.match(forkRejected.stdout, /CODEX_FAILED: unknown MODE 'fork'/);
});

test("older companions keep slim preambles and require an explicit continue executor", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-dispatch-test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const companion = path.join(cwd, "companion.mjs"), recording = path.join(cwd, "args.json");
  fs.writeFileSync(companion, `import fs from "node:fs";
// Capability markers: executor-command "executor-permissions" "label" "thread" danger-full-access case "message":
if (process.argv[2] === "status") console.log(JSON.stringify({ job: { id: "task-old", status: "running", threadId: "original-thread" } }));
else { fs.writeFileSync(process.env.RECORDING, JSON.stringify(process.argv.slice(2))); console.log(JSON.stringify({ jobId: "task-old" })); }
`);
  const env = { ...process.env, CODEX_COMPANION: companion, RECORDING: recording, TMPDIR: cwd,
    CLAUDE_CONFIG_DIR: cwd, CODEX_DIRECTOR_EXECUTOR: "agy", CODEX_DIRECTOR_DSH_COMMAND: "/custom/dsh" };
  delete env.CODEX_COMPANION_TRANSCRIPT_PATH;
  delete env.CODEX_COMPANION_SESSION_ID;
  delete env.CODEX_DIRECTOR_DSH_ARGS;
  const dispatch = headers => spawnSync("bash", [SCRIPT, "dispatch"], { cwd, env, encoding: "utf8",
    input: `NAME: legacy capability check\nCWD: ${cwd}\n${headers}\nProceed.\n` });
  for (const executor of ["dsh", "acp"]) {
    const result = dispatch(`MODE: investigate\nEXECUTOR: ${executor}\nEXECUTOR_COMMAND: /custom/${executor}\n`);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const args = JSON.parse(fs.readFileSync(recording, "utf8"));
    const prompt = fs.readFileSync(args[args.indexOf("--prompt-file") + 1], "utf8");
    assert.match(prompt, /codex-executor\/SKILL\.md/);
    assert.doesNotMatch(prompt, /ask-director|notify-director/);
  }
  const refused = dispatch("MODE: continue\nTHREAD: original-thread\n");
  assert.notEqual(refused.status, 0);
  assert.match(refused.stdout, /EXECUTOR_REQUIRED:.*Reload an updated plugin.*original executor/);
  const explicit = dispatch("MODE: continue\nTHREAD: original-thread\nEXECUTOR: dsh\n");
  assert.equal(explicit.status, 0, explicit.stdout + explicit.stderr);
  const args = JSON.parse(fs.readFileSync(recording, "utf8"));
  assert.equal(args[args.indexOf("--executor-command") + 1], "/custom/dsh");
});

test("SWARM header puts /swarm at byte 0 for agy new tasks and rejects unsupported combinations", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "agy-swarm-dispatch-test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const companion = path.join(cwd, "companion.mjs");
  const recording = path.join(cwd, "args.json");
  fs.writeFileSync(companion, `import fs from "node:fs";
// Capability markers: executor-command executor-preset notify-director "executor-permissions" "label" "thread" danger-full-access case "message":
if (process.argv[2] === "status") {
  console.log(JSON.stringify({ job: { id: "task-swarm", status: "running", threadId: "swarm-session" } }));
} else {
  fs.writeFileSync(process.env.RECORDING, JSON.stringify(process.argv.slice(2)));
  console.log(JSON.stringify({ jobId: "task-swarm" }));
}
`);
  const env = { ...process.env, HOME: cwd, TMPDIR: cwd, CLAUDE_CONFIG_DIR: cwd,
    CODEX_COMPANION: companion, RECORDING: recording, CODEX_DIRECTOR_ANTIGRAVITY_COMMAND: "/custom/agy" };
  delete env.CODEX_COMPANION_TRANSCRIPT_PATH;
  delete env.CODEX_COMPANION_SESSION_ID;

  for (const [mode, executor, body] of [
    ["implement", "agy", "Split the refactor across modules.\n"],
    ["investigate", "antigravity", "/swarm Audit three packages in parallel.\n"],
  ]) {
    const res = spawnSync("bash", [SCRIPT, "dispatch"], {
      cwd, env, encoding: "utf8",
      input: `MODE: ${mode}\nNAME: swarm check\nCWD: ${cwd}\nEXECUTOR: ${executor}\nSWARM: yes\nSIBLINGS: task-1 other work\n\n${body}`
    });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const args = JSON.parse(fs.readFileSync(recording, "utf8"));
    const prompt = fs.readFileSync(args[args.indexOf("--prompt-file") + 1], "utf8");
    assert.ok(prompt.startsWith("/swarm "), `prompt must start with /swarm : ${prompt.slice(0, 40)}`);
    assert.doesNotMatch(prompt, /^\/swarm\s+\/swarm\b/, "must not double-prefix /swarm");
    assert.match(prompt, /\n---- Director note ----\n/);
    assert.match(prompt, /Do not add a narrator/);
    assert.match(prompt, /workspace: "inherit"/);
    assert.ok(prompt.includes(`Primary working directory is \`${cwd}\``));
    assert.match(prompt, /notify-director/);
    assert.match(prompt, /explicit milestones requested in the brief/);
    assert.match(prompt, /Other tasks currently running: task-1 other work/);
    assert.doesNotMatch(prompt, /where you are, what you found|at most 400 characters|coordinate with them yourself/);
  }

  for (const [label, extra, pattern] of [
    ["codex executor", "MODE: implement\nEXECUTOR: codex\nSWARM: yes\n", /SWARM is only supported/],
    ["continue mode", "MODE: continue\nTHREAD: swarm-session\nEXECUTOR: agy\nSWARM: yes\n", /SWARM is only supported/],
    ["review mode", "MODE: review\nEXECUTOR: agy\nSWARM: yes\n", /SWARM is only supported/],
    ["invalid value", "MODE: implement\nEXECUTOR: agy\nSWARM: maybe\n", /SWARM must be 'yes' or 'no'/],
  ]) {
    const res = spawnSync("bash", [SCRIPT, "dispatch"], {
      cwd, env, encoding: "utf8",
      input: `NAME: reject ${label}\nCWD: ${cwd}\n${extra}\nTask body.\n`
    });
    assert.notEqual(res.status, 0, label);
    assert.match(res.stdout, pattern, label);
  }
});

test("WORKSPACE_ROOTS passes repeatable --workspace-root for Codex task modes and rejects unsupported cases", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-roots-dispatch-test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const companion = path.join(cwd, "companion.mjs");
  const legacyCompanion = path.join(cwd, "legacy-companion.mjs");
  const recording = path.join(cwd, "args.json");
  fs.writeFileSync(companion, `import fs from "node:fs";
// Capability markers: executor-command executor-preset "executor-permissions" "workspace-root" "label" "thread" danger-full-access case "message":
if (process.argv[2] === "status") {
  console.log(JSON.stringify({ job: { id: "task-roots", status: "running", threadId: "codex-roots-thread" } }));
} else {
  fs.writeFileSync(process.env.RECORDING, JSON.stringify(process.argv.slice(2)));
  console.log(JSON.stringify({ jobId: "task-roots" }));
}
`);
  fs.writeFileSync(legacyCompanion, `import fs from "node:fs";
// Capability markers: executor-command executor-preset "label" "thread" danger-full-access case "message":
console.log(JSON.stringify({ jobId: "task-old" }));
`);
  const env = { ...process.env, HOME: cwd, TMPDIR: cwd, CLAUDE_CONFIG_DIR: cwd,
    CODEX_COMPANION: companion, RECORDING: recording, CODEX_DIRECTOR_ANTIGRAVITY_COMMAND: "/custom/agy" };
  delete env.CODEX_COMPANION_TRANSCRIPT_PATH;
  delete env.CODEX_COMPANION_SESSION_ID;

  const roots = ["/abs/repo-a", "/abs/repo with space"];
  for (const [mode, extra] of [
    ["investigate", "EXECUTOR: codex\n"],
    ["implement", "EXECUTOR: codex\n"],
    ["continue", "THREAD: codex-roots-thread\n"],
  ]) {
    const res = spawnSync("bash", [SCRIPT, "dispatch"], {
      cwd, env, encoding: "utf8",
      input: `MODE: ${mode}\nNAME: cross-repo ${mode}\nCWD: ${cwd}\nWORKSPACE_ROOTS: ${JSON.stringify(roots)}\n${extra}\nCheck both repos.\n`
    });
    assert.equal(res.status, 0, `${mode}: ${res.stdout + res.stderr}`);
    const args = JSON.parse(fs.readFileSync(recording, "utf8"));
    const passedRoots = [];
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === "--workspace-root") passedRoots.push(args[i + 1]);
    }
    assert.deepEqual(passedRoots, roots, mode);
    if (mode === "investigate") {
      const prompt = fs.readFileSync(args[args.indexOf("--prompt-file") + 1], "utf8");
      assert.match(prompt, /\$codex-executor/);
      assert.match(prompt, /additional workspace roots/);
      assert.doesNotMatch(prompt, /request_user_input|notify_director|APFS|dependency caches|submodule/i);
    }
  }

  for (const [label, extra, pattern, overrideEnv] of [
    ["non-Codex new task", "MODE: investigate\nEXECUTOR: agy\nWORKSPACE_ROOTS: [\"/abs/a\"]\n", /only supported for Codex tasks/, {}],
    ["non-Codex continue", "MODE: continue\nTHREAD: t1\nEXECUTOR: agy\nWORKSPACE_ROOTS: [\"/abs/a\"]\n", /only supported for Codex tasks/, {}],
    ["review mode", "MODE: review\nBASE: main\nWORKSPACE_ROOTS: [\"/abs/a\"]\n", /only supported for task modes/, {}],
    ["invalid JSON", "MODE: investigate\nEXECUTOR: codex\nWORKSPACE_ROOTS: /abs/a\n", /invalid WORKSPACE_ROOTS/, {}],
    ["empty array", "MODE: investigate\nEXECUTOR: codex\nWORKSPACE_ROOTS: []\n", /invalid WORKSPACE_ROOTS/, {}],
    ["legacy companion", "MODE: investigate\nEXECUTOR: codex\nWORKSPACE_ROOTS: [\"/abs/a\"]\n", /no --workspace-root support/, { CODEX_COMPANION: legacyCompanion }],
  ]) {
    const res = spawnSync("bash", [SCRIPT, "dispatch"], {
      cwd, env: { ...env, ...overrideEnv }, encoding: "utf8",
      input: `NAME: reject ${label}\nCWD: ${cwd}\n${extra}\nBody.\n`
    });
    assert.notEqual(res.status, 0, label);
    assert.match(res.stdout, pattern, label);
  }
});

test("compact subcommand forwards job or thread target, formats output, and handles errors", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "compact-dispatch-test-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const companion = path.join(cwd, "companion.mjs");
  const legacyCompanion = path.join(cwd, "legacy-companion.mjs");
  const recording = path.join(cwd, "compact-args.json");
  fs.writeFileSync(companion, `import fs from "node:fs";
// Capability markers: case "compact":
if (process.argv[2] === "compact") {
  fs.writeFileSync(process.env.RECORDING, JSON.stringify(process.argv.slice(2)));
  if (process.argv.includes("job-active")) {
    console.error("Thread thr-1 is still running (job-active); wait for it to finish or cancel it before compacting.");
    process.exit(1);
  }
  const threadIdx = process.argv.indexOf("--thread");
  if (threadIdx !== -1) {
    console.log(JSON.stringify({ jobId: null, threadId: process.argv[threadIdx + 1], turnId: "turn-1", compacted: true }));
  } else {
    console.log(JSON.stringify({ jobId: process.argv[3], threadId: "thr-1", turnId: "turn-1", compacted: true }));
  }
}
`);
  fs.writeFileSync(legacyCompanion, `// no compact support\n`);
  const env = { ...process.env, HOME: cwd, TMPDIR: cwd, CODEX_COMPANION: companion, RECORDING: recording };

  const byJob = spawnSync("bash", [SCRIPT, "compact", "job-123", "--cwd", cwd], { cwd, env, encoding: "utf8" });
  assert.equal(byJob.status, 0, byJob.stdout + byJob.stderr);
  assert.equal(byJob.stdout.trim(), "COMPACTED job=job-123 thread=thr-1");
  assert.deepEqual(JSON.parse(fs.readFileSync(recording, "utf8")), ["compact", "job-123", "--cwd", cwd, "--json"]);

  const byThread = spawnSync("bash", [SCRIPT, "compact", "--cwd", cwd, "--thread", "thr-9"], { cwd, env, encoding: "utf8" });
  assert.equal(byThread.status, 0, byThread.stdout + byThread.stderr);
  assert.equal(byThread.stdout.trim(), "COMPACTED thread=thr-9");
  assert.deepEqual(JSON.parse(fs.readFileSync(recording, "utf8")), ["compact", "--thread", "thr-9", "--cwd", cwd, "--json"]);

  const failed = spawnSync("bash", [SCRIPT, "compact", "job-active", "--cwd", cwd], { cwd, env, encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /^COMPACT_FAILED job=job-active Thread thr-1 is still running/);

  for (const [label, cliArgs] of [
    ["missing target", []],
    ["both job and thread", ["job-1", "--thread", "thr-1"]],
    ["unknown option", ["--bogus", "job-1"]],
  ]) {
    const bad = spawnSync("bash", [SCRIPT, "compact", ...cliArgs], { cwd, env, encoding: "utf8" });
    assert.equal(bad.status, 1, label);
    assert.match(bad.stdout, /^COMPACT_FAILED /, label);
  }

  const unsupported = spawnSync("bash", [SCRIPT, "compact", "job-1", "--cwd", cwd], {
    cwd, env: { ...env, CODEX_COMPANION: legacyCompanion }, encoding: "utf8"
  });
  assert.equal(unsupported.status, 2);
  assert.match(unsupported.stdout, /^COMPACT_UNSUPPORTED:/);
});
