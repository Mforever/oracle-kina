"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const DEFAULT_TIMEOUT_MS = 120000;

class UpdateError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "UpdateError";
    this.status = status;
  }
}

function runCommand(command, args, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env || process.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ code: -1, stdout: "", stderr: err && err.message ? err.message : String(err), timedOut: false });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const maxOutput = 64 * 1024;

    function append(current, chunk) {
      if (current.length >= maxOutput) return current;
      return (current + chunk.toString("utf8")).slice(0, maxOutput);
    }

    child.stdout.on("data", (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = append(stderr, chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch (_) {
        /* процесс уже завершился */
      }
    }, timeoutMs);

    function finish(code, extraError) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (extraError && !stderr) stderr = extraError;
      resolve({ code, stdout, stderr, timedOut });
    }

    child.on("error", (err) => finish(-1, err && err.message ? err.message : String(err)));
    child.on("close", (code) => finish(code === null ? -1 : code));
  });
}

function firstLine(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)[0] || "";
}

function shortError(text) {
  const line = firstLine(text);
  return line.length > 300 ? `${line.slice(0, 297)}...` : line;
}

function resolveNpmArgs() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { command: process.execPath, baseArgs: [path.resolve(candidate)] };
    }
  }
  return { command: process.platform === "win32" ? "npm.cmd" : "npm", baseArgs: [] };
}

function createUpdater({ config, rootDir = config.rootDir, run = runCommand, logger = () => {} }) {
  const settings = config.update || {};
  const enabled = Boolean(settings.enabled);
  const branch = settings.branch || "main";
  const autoRestart = Boolean(settings.autoRestart);
  let inFlight = null;

  function baseEnv() {
    const nodeDir = path.dirname(process.execPath);
    const currentPath = process.env.PATH || "";
    const pathParts = currentPath.split(path.delimiter).filter(Boolean);
    if (!pathParts.includes(nodeDir)) pathParts.unshift(nodeDir);
    return {
      ...process.env,
      PATH: pathParts.join(path.delimiter),
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      LC_ALL: "C",
      LANG: "C",
    };
  }

  async function git(args, options = {}) {
    const result = await run("git", args, {
      cwd: rootDir,
      env: baseEnv(),
      timeoutMs: options.timeoutMs || 60000,
    });
    if (result.timedOut) {
      throw new UpdateError(500, `git ${args[0]}: превышено время ожидания`);
    }
    if (result.code !== 0) {
      throw new UpdateError(
        500,
        `git ${args[0]}: ${shortError(result.stderr) || shortError(result.stdout) || "неизвестная ошибка"}`,
      );
    }
    return result.stdout.trim();
  }

  async function isGitRepo() {
    if (!fs.existsSync(rootDir)) return false;
    const result = await run("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: rootDir,
      env: baseEnv(),
      timeoutMs: 15000,
    });
    return result.code === 0 && result.stdout.trim() === "true";
  }

  async function getStatus() {
    const status = {
      enabled,
      autoRestart,
      configuredBranch: branch,
      isGitRepo: false,
      branch: null,
      revision: null,
      subject: null,
      committedAt: null,
      dirty: false,
      updating: Boolean(inFlight),
    };
    if (!enabled) return status;
    try {
      if (!(await isGitRepo())) return status;
      status.isGitRepo = true;
      const inside = await run("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
        cwd: rootDir,
        env: baseEnv(),
        timeoutMs: 15000,
      });
      if (inside.code === 0) status.branch = inside.stdout.trim();
      const revision = await run("git", ["rev-parse", "--short=12", "HEAD"], {
        cwd: rootDir,
        env: baseEnv(),
        timeoutMs: 15000,
      });
      if (revision.code === 0) status.revision = revision.stdout.trim();
      const commit = await run("git", ["log", "-1", "--format=%cI%n%s"], {
        cwd: rootDir,
        env: baseEnv(),
        timeoutMs: 15000,
      });
      if (commit.code === 0) {
        const parts = commit.stdout.trim().split(/\r?\n/);
        status.committedAt = parts[0] || null;
        status.subject = parts.slice(1).join(" ") || null;
      }
      const dirty = await run("git", ["status", "--porcelain", "--untracked-files=no"], {
        cwd: rootDir,
        env: baseEnv(),
        timeoutMs: 15000,
      });
      if (dirty.code === 0) status.dirty = dirty.stdout.trim().length > 0;
    } catch (err) {
      status.error = err && err.message ? err.message : "Не удалось прочитать состояние git";
    }
    return status;
  }

  async function runNpmCi() {
    const npm = resolveNpmArgs();
    const result = await run(
      npm.command,
      [...npm.baseArgs, "ci", "--omit=dev", "--no-audit", "--no-fund"],
      {
        cwd: rootDir,
        env: baseEnv(),
        timeoutMs: 300000,
      },
    );
    if (result.timedOut) {
      throw new UpdateError(500, "npm ci: превышено время ожидания");
    }
    if (result.code !== 0) {
      throw new UpdateError(
        500,
        `npm ci: ${shortError(result.stderr) || shortError(result.stdout) || "неизвестная ошибка"}`,
      );
    }
  }

  async function doUpdate() {
    if (!enabled) {
      throw new UpdateError(403, "Автообновление с Git отключено (UPDATE_ENABLED=false)");
    }
    if (!(await isGitRepo())) {
      throw new UpdateError(
        409,
        `Каталог ${rootDir} не является git-репозиторием. Автообновление недоступно.`,
      );
    }
    const currentBranch = await git(["symbolic-ref", "--quiet", "--short", "HEAD"], {
      timeoutMs: 15000,
    }).catch(() => "");
    if (currentBranch !== branch) {
      throw new UpdateError(
        409,
        `Ожидалась ветка ${branch}, сейчас ${currentBranch || "detached HEAD"}. Обновление остановлено.`,
      );
    }
    const dirty = await git(["status", "--porcelain", "--untracked-files=no"], {
      timeoutMs: 15000,
    });
    if (dirty) {
      throw new UpdateError(
        409,
        "В рабочем каталоге есть локальные изменения отслеживаемых файлов. Автообновление остановлено, чтобы не потерять их.",
      );
    }

    const oldHead = await git(["rev-parse", "HEAD"], { timeoutMs: 15000 });
    logger("update: git fetch origin " + branch);
    await git(["fetch", "--prune", "origin", `refs/heads/${branch}`], { timeoutMs: 120000 });
    const newHead = await git(["rev-parse", "FETCH_HEAD"], { timeoutMs: 15000 });
    const shortOld = oldHead.slice(0, 12);
    const shortNew = newHead.slice(0, 12);
    if (oldHead === newHead) {
      return {
        updated: false,
        restartRequired: false,
        branch,
        oldRevision: shortOld,
        newRevision: shortNew,
        summary: null,
        packageChanged: false,
      };
    }

    const summary = firstLine(
      await git(["log", "-1", "--format=%s", newHead], { timeoutMs: 15000 }),
    );
    await git(["merge", "--ff-only", newHead], { timeoutMs: 60000 });

    let packageChanged = false;
    try {
      const changed = await git(
        ["diff", "--name-only", oldHead, newHead, "--", "package.json", "package-lock.json"],
        { timeoutMs: 15000 },
      );
      packageChanged = changed.length > 0;
    } catch (_) {
      packageChanged = true;
    }

    if (packageChanged) {
      logger("update: package files changed, running npm ci");
      try {
        await runNpmCi();
      } catch (err) {
        logger("update: npm ci failed, rolling back code to " + shortOld);
        try {
          await git(["reset", "--hard", oldHead], { timeoutMs: 30000 });
        } catch (_) {
          /* оставляем исходную ошибку npm ci */
        }
        try {
          await runNpmCi();
        } catch (_) {
          /* зависимости нужно восстановить вручную */
        }
        throw new UpdateError(
          500,
          `Не удалось установить зависимости (${err.message}). Код возвращён на ${shortOld}, проверьте node_modules вручную.`,
        );
      }
    }

    return {
      updated: true,
      restartRequired: autoRestart,
      branch,
      oldRevision: shortOld,
      newRevision: shortNew,
      summary,
      packageChanged,
    };
  }

  async function update() {
    if (inFlight) {
      throw new UpdateError(409, "Обновление уже выполняется, дождитесь его завершения");
    }
    inFlight = doUpdate();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  return { enabled, branch, autoRestart, getStatus, update };
}

module.exports = { createUpdater, runCommand, UpdateError };
