// Optional GitHub (Git) sync for the local library.
// The data directory itself is the repository: set HUB_DATA to a clone root
// (a folder containing .git, db.json, resource folders and covers/).
// All git operations are serialized. Read-only access (viewer) only pulls.
const { execFile, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { dir } = require("./db");

const GIT_TIMEOUT = 30_000;
const PULL_INTERVAL = 60_000;
const STATE_FILE = path.join(dir, ".git", "ict-hub-state.json");
const enabled = fs.existsSync(path.join(dir, ".git"));

let role = normalizeRole(process.env.HUB_ROLE) || "editor";
let lastSync = null;
let lastError = null;
let lastErrorAt = null;
let syncing = false;
let offlineUntil = 0;
let gitName = "";
let gitEmail = "";
let identityLoaded = false;
let chain = Promise.resolve();
let timer = null;
let pendingMessages = [];
let pendingTimer = null;
let initialized = false;

function normalizeRole(value) {
  return ["admin", "editor", "viewer"].includes(value) ? value : null;
}

function loadState() {
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (!process.env.HUB_ROLE && normalizeRole(state.role)) role = state.role;
    if (typeof state.lastSync === "number") lastSync = state.lastSync;
  } catch {}
}

function saveState() {
  if (!enabled) return;
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(
      STATE_FILE,
      JSON.stringify({ role, lastSync, lastError, lastErrorAt }),
    );
  } catch {}
}

function git(args, timeout = GIT_TIMEOUT) {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-C", dir, ...args],
      {
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        timeout,
        maxBuffer: 20 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr });
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      },
    );
  });
}

function errorText(error) {
  const text = String(error?.stderr || error?.stdout || error?.message || error);
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(-3).join(" ") || "git 操作失败";
}

function isNetworkError(text) {
  return /could not resolve|failed to connect|unable to access|network|timed out|operation timed out|connection refused|proxy/i.test(
    text,
  );
}

function isPermissionError(text) {
  return /permission|403|denied|not authorized|authentication failed|could not read username/i.test(
    text,
  );
}

function isConflictError(text) {
  return /CONFLICT|could not apply|needs merge|unmerged|would be overwritten|unstaged changes|uncommitted changes|you have local changes/i.test(
    text,
  );
}

function enqueue(task) {
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

async function hasUpstream() {
  try {
    await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    return true;
  } catch {
    return false;
  }
}

async function hasRemote() {
  try {
    await git(["remote", "get-url", "origin"]);
    return true;
  } catch {
    return false;
  }
}

function readGitConfig(key) {
  try {
    return execFileSync("git", ["-C", dir, "config", key], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function ensureIdentity() {
  if (identityLoaded) return;
  identityLoaded = true;
  gitName = readGitConfig("user.name");
  gitEmail = readGitConfig("user.email");
}

function actor() {
  if (process.env.HUB_ACTOR) return process.env.HUB_ACTOR;
  ensureIdentity();
  if (gitName) return gitName;
  try {
    return os.userInfo().username;
  } catch {
    return "未知成员";
  }
}

async function revParseHead() {
  try {
    return (await git(["rev-parse", "--verify", "HEAD"])).stdout.trim();
  } catch {
    return "";
  }
}

async function aheadCount() {
  try {
    return Number(
      (
        await git(["rev-list", "--count", "@{u}..HEAD"])
      ).stdout.trim(),
    );
  } catch {
    return 0;
  }
}

function ensureGitignore() {
  if (!enabled) return;
  const file = path.join(dir, ".gitignore");
  const required = ["*.lock", "*.new", ".DS_Store"];
  try {
    const content = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const present = new Set(
      content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    const missing = required.filter((line) => !present.has(line));
    if (!missing.length) return;
    fs.writeFileSync(
      file,
      (content ? content.replace(/\s*$/, "\n") : "") + missing.join("\n") + "\n",
    );
  } catch {}
}

async function abortRebase() {
  await git(["rebase", "--abort"]).catch(() => {});
  await git(["merge", "--abort"]).catch(() => {});
}

async function runPull() {
  if (!enabled) return false;
  ensureIdentity();
  if (!(await hasRemote()) || !(await hasUpstream())) return false;
  const before = await revParseHead();
  try {
    await git(["pull", "--rebase", "--quiet"], 20_000);
    offlineUntil = 0;
    lastSync = Date.now();
    lastError = null;
    lastErrorAt = null;
    saveState();
    return (await revParseHead()) !== before;
  } catch (error) {
    const text = errorText(error);
    if (isConflictError(text)) {
      // Keep the local working tree intact: the user may have data that has
      // not been committed yet. They resolve the conflict manually with git.
      await abortRebase();
      lastError = "同步冲突：请在本机数据仓库手动执行 git status 并解决";
    } else if (isNetworkError(text)) {
      offlineUntil = Date.now() + 30_000;
      lastError = text;
    } else {
      if (isPermissionError(text) && role !== "viewer") {
        role = "viewer";
        saveState();
      }
      lastError = text;
    }
    lastErrorAt = Date.now();
    throw Error(lastError);
  }
}

async function hasStagedChanges() {
  try {
    await git(["diff", "--cached", "--quiet"]);
    return false;
  } catch (error) {
    if (error.code === 1) return true;
    throw error;
  }
}

async function runCommitPush(message) {
  if (!enabled) return;
  if (currentRole() === "viewer") return;
  ensureIdentity();
  await git(["add", "-A"]);
  if (await hasStagedChanges()) {
    const args = [];
    if (!gitName) {
      args.push("-c", "user.name=" + (process.env.HUB_ACTOR || "ICT Design Hub"));
    }
    if (!gitEmail) {
      args.push("-c", "user.email=ict-design-hub@local");
    }
    args.push("commit", "-m", message || "同步本地更改");
    await git(args);
  }
  if (!(await hasRemote())) {
    lastSync = Date.now();
    lastError = null;
    lastErrorAt = null;
    saveState();
    return;
  }
  const upstream = await hasUpstream();
  if (upstream) {
    try {
      await git(["pull", "--rebase", "--quiet"], 20_000);
    } catch (error) {
      const text = errorText(error);
      if (isConflictError(text)) {
        await abortRebase();
        lastError = "同步冲突：请在本机数据仓库手动执行 git status 并解决";
      } else if (isNetworkError(text)) {
        offlineUntil = Date.now() + 30_000;
        lastError = text;
      } else {
        lastError = text;
      }
      lastErrorAt = Date.now();
      saveState();
      throw Error(lastError);
    }
  }
  if (!upstream || (await aheadCount()) > 0) {
    try {
      await git(
        upstream ? ["push", "--quiet"] : ["push", "-u", "origin", "HEAD"],
        25_000,
      );
    } catch (error) {
      const text = errorText(error);
      if (isNetworkError(text)) {
        offlineUntil = Date.now() + 30_000;
        lastError = text;
      } else if (isPermissionError(text)) {
        if (role !== "viewer") {
          role = "viewer";
        }
        lastError = "当前仓库为只读权限（viewer），修改仅保存在本机";
      } else {
        lastError = text;
      }
      lastErrorAt = Date.now();
      saveState();
      throw Error(lastError);
    }
  }
  offlineUntil = 0;
  lastSync = Date.now();
  lastError = null;
  lastErrorAt = null;
  saveState();
}

function parseRemote(url) {
  const value = url.trim().replace(/\.git\/?$/, "");
  const scp = value.match(/^[^@\s]+@([^:\s]+):(.+)$/);
  if (scp) return { host: scp[1], repoPath: scp[2] };
  try {
    const parsed = new URL(value);
    return {
      host: parsed.hostname,
      repoPath: parsed.pathname.replace(/^\/+/, ""),
    };
  } catch {
    return null;
  }
}

// GitHub 原生权限映射：Admin → admin，Write → editor，Read → viewer。
// 有 GITHUB_TOKEN / GH_TOKEN 时直接查询仓库 permissions（可区分 Admin）；
// 没有 token 或查询失败时退回 git push --dry-run（区分 editor / viewer）。
async function probeGithubPermission() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) return null;
  const remote = (await git(["remote", "get-url", "origin"])).stdout.trim();
  const parsed = parseRemote(remote);
  if (!parsed || parsed.repoPath.split("/").length !== 2) return null;
  const apiBase =
    parsed.host === "github.com"
      ? "https://api.github.com"
      : "https://" + parsed.host + "/api/v3";
  const response = await fetch(
    apiBase + "/repos/" + parsed.repoPath,
    {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "User-Agent": "ict-design-hub",
      },
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!response.ok) return null;
  const data = await response.json();
  const permission = data && data.permissions;
  if (!permission) return null;
  if (permission.admin) return "admin";
  if (permission.push) return "editor";
  if (permission.pull) return "viewer";
  return null;
}

async function probeRole() {
  if (process.env.HUB_ROLE) {
    role = normalizeRole(process.env.HUB_ROLE) || role;
    return role;
  }
  if (!enabled || !(await hasRemote())) return role;
  if (!(await revParseHead())) return role;
  const githubRole = await probeGithubPermission().catch(() => null);
  if (githubRole) {
    role = githubRole;
    saveState();
    return role;
  }
  try {
    await git(["push", "--dry-run", "--porcelain", "origin", "HEAD"], 20_000);
    role = "editor";
  } catch (error) {
    const text = errorText(error);
    if (isPermissionError(text)) role = "viewer";
  }
  saveState();
  return role;
}

function start() {
  if (!enabled || initialized) return;
  initialized = true;
  loadState();
  ensureIdentity();
  ensureGitignore();
  enqueue(async () => {
    try {
      await runPull();
    } catch {}
    await probeRole();
  });
  timer = setInterval(() => {
    if (syncing) return;
    void pullNow().catch(() => {});
  }, PULL_INTERVAL);
  timer.unref?.();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
  initialized = false;
}

function currentRole() {
  return normalizeRole(process.env.HUB_ROLE) || role;
}

function audit(d, action, target) {
  if (!enabled || !action) return;
  const security = (d.security ??= { devices: [], invites: [], log: [] });
  if (!Array.isArray(security.log)) security.log = [];
  security.log.unshift({
    time: Date.now(),
    who: actor(),
    action,
    target: String(target || ""),
  });
  if (security.log.length > 1000) security.log.length = 1000;
}

async function pullBeforeWrite() {
  if (!enabled || Date.now() < offlineUntil) return;
  await enqueue(runPull);
}

function afterWrite(action, target) {
  if (!enabled || !action) return;
  if (currentRole() === "viewer") return;
  pendingMessages.push(target ? action + "：" + target : action);
  if (pendingTimer) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const messages = pendingMessages.splice(0);
    if (!messages.length) return;
    void enqueue(() => runCommitPush(messages.join("\n"))).catch(() => {});
  }, 200);
  pendingTimer.unref?.();
}

async function pullNow() {
  if (!enabled) return status();
  if (syncing) return status();
  syncing = true;
  try {
    await enqueue(async () => {
      try {
        await runPull();
      } catch {}
      await probeRole();
    });
  } finally {
    syncing = false;
  }
  return status();
}

async function syncNow() {
  if (!enabled) return status();
  if (syncing) return status();
  syncing = true;
  try {
    await enqueue(async () => {
      try {
        await runPull();
      } catch {}
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      const messages = pendingMessages.splice(0);
      if (currentRole() !== "viewer") {
        await runCommitPush(messages.join("\n"));
      }
      await probeRole();
    });
  } catch (error) {
    if (!lastError) {
      lastError = error.message;
      lastErrorAt = Date.now();
    }
  } finally {
    syncing = false;
  }
  return status();
}

async function status() {
  const info = {
    enabled,
    role: currentRole(),
    actor: actor(),
    syncing,
    lastSync,
    lastError,
    lastErrorAt,
    online: Date.now() >= offlineUntil,
  };
  if (!enabled) return info;
  try {
    info.branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  } catch {}
  try {
    info.remote = (await git(["remote", "get-url", "origin"])).stdout
      .trim()
      .replace(/\/\/[^/@\s]+@/, "//");
  } catch {}
  try {
    info.dirty = Boolean((await git(["status", "--porcelain"])).stdout.trim());
  } catch {}
  try {
    const [behind, ahead] = (await git(["rev-list", "--left-right", "--count", "@{u}...HEAD"]))
      .stdout.trim()
      .split(/\s+/)
      .map(Number);
    info.behind = behind;
    info.ahead = ahead;
  } catch {}
  return info;
}

module.exports = {
  start,
  stop,
  enabled,
  audit,
  afterWrite,
  syncNow,
  pullNow,
  status,
  currentRole,
  pullBeforeWrite,
  actor,
};
