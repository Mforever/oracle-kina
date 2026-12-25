"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { loadConfig, assertRunnableConfig } = require("../server/config");
const { createUpdater, UpdateError } = require("../server/services/updater");
const { startTestApp, loginAdmin } = require("./support/app");

function updateConfig(rootDir, overrides = {}) {
  return {
    rootDir,
    update: {
      enabled: true,
      branch: "main",
      autoRestart: true,
      ...overrides,
    },
  };
}

function git(cwd, args, options = {}) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    ...(options.env || {}),
  };
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

test("обновление: конфигурация по умолчанию и валидация ветки", () => {
  const dev = loadConfig({});
  assert.equal(dev.update.enabled, false);
  assert.equal(dev.update.autoRestart, false);
  assert.equal(dev.update.branch, "main");

  const prod = loadConfig({
    NODE_ENV: "production",
    ADMIN_PASSWORD: "long-enough-password-123",
    PAYMENTS_PROVIDER: "yookassa",
    YOOKASSA_SHOP_ID: "shop",
    YOOKASSA_SECRET_KEY: "secret",
    SMTP_USER: "user",
    SMTP_PASS: "pass",
  });
  assert.equal(prod.update.enabled, true);
  assert.equal(prod.update.autoRestart, true);
  assert.doesNotThrow(() => assertRunnableConfig(prod));

  const bad = loadConfig({
    NODE_ENV: "production",
    ADMIN_PASSWORD: "long-enough-password-123",
    PAYMENTS_PROVIDER: "yookassa",
    YOOKASSA_SHOP_ID: "shop",
    YOOKASSA_SECRET_KEY: "secret",
    SMTP_USER: "user",
    SMTP_PASS: "pass",
    UPDATE_BRANCH: "--upload-pack=evil",
  });
  assert.throws(() => assertRunnableConfig(bad), /UPDATE_BRANCH/);
});

test("обновление: API админки требует вход и CSRF, возвращает статус и вызывает перезапуск", async () => {
  let updateCalls = 0;
  let finishRestart;
  const restartDone = new Promise((resolve) => {
    finishRestart = resolve;
  });
  const fakeUpdater = {
    async getStatus() {
      return {
        enabled: true,
        autoRestart: true,
        configuredBranch: "main",
        isGitRepo: true,
        branch: "main",
        revision: "abc123def456",
        subject: "test commit",
        committedAt: "2026-12-25T10:00:00Z",
        dirty: false,
        updating: false,
      };
    },
    async update() {
      updateCalls += 1;
      return {
        updated: true,
        restartRequired: true,
        branch: "main",
        oldRevision: "abc123def456",
        newRevision: "123456abcdef",
        summary: "feat: test",
        packageChanged: false,
      };
    },
  };
  const t = await startTestApp({
    updater: fakeUpdater,
    requestRestart: () => finishRestart(),
  });
  try {
    assert.equal((await t.request("/api/admin/update")).status, 401);
    assert.equal((await t.request("/api/admin/update", { method: "POST", body: {} })).status, 401);

    const login = await loginAdmin(t.request);
    assert.equal(login.response.status, 200);
    const status = await t.request("/api/admin/update", {
      headers: { Cookie: login.cookie },
    });
    assert.equal(status.status, 200);
    assert.equal(status.json.update.revision, "abc123def456");
    assert.ok(status.json.update.bootId);
    assert.equal(status.json.update.enabled, true);

    const noCsrf = await t.request("/api/admin/update", {
      method: "POST",
      headers: { Cookie: login.cookie },
      body: {},
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(updateCalls, 0);

    const apply = await t.request("/api/admin/update", {
      method: "POST",
      headers: { Cookie: login.cookie, "X-CSRF-Token": login.csrf },
      body: {},
    });
    assert.equal(apply.status, 200);
    assert.equal(apply.json.ok, true);
    assert.equal(apply.json.updated, true);
    assert.equal(apply.json.restarting, true);
    assert.equal(apply.json.newRevision, "123456abcdef");
    assert.equal(updateCalls, 1);
    await Promise.race([
      restartDone,
      new Promise((_, reject) => setTimeout(() => reject(new Error("restart не вызван")), 1000)),
    ]);
    const audit = t.app.db
      .prepare("SELECT action, details FROM audit_log WHERE action = 'update.completed'")
      .get();
    assert.ok(audit);
    assert.match(audit.details, /123456abcdef/);
  } finally {
    await t.close();
  }
});

test("обновление: отключено и ошибки обновления отдают понятный ответ", async () => {
  const disabled = createUpdater({ config: updateConfig(process.cwd(), { enabled: false }) });
  assert.equal((await disabled.getStatus()).enabled, false);
  await assert.rejects(
    () => disabled.update(),
    (err) => err instanceof UpdateError && err.status === 403,
  );

  const fake = createUpdater({
    config: updateConfig(process.cwd()),
    run: async () => ({ code: 0, stdout: "true\n", stderr: "", timedOut: false }),
  });
  const status = await fake.getStatus();
  assert.equal(status.isGitRepo, true);
});

test("обновление: реальный git fetch/merge, повторное обновление и защита от локальных правок", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-kina-update-"));
  try {
    const remote = path.join(tmp, "remote.git");
    const seed = path.join(tmp, "seed");
    const deploy = path.join(tmp, "deploy");
    git(tmp, ["init", "--bare", remote]);
    git(tmp, ["--git-dir", remote, "symbolic-ref", "HEAD", "refs/heads/main"]);

    git(tmp, ["clone", remote, seed]);
    fs.writeFileSync(path.join(seed, "package.json"), '{"name":"x","version":"1.0.0"}\n');
    fs.writeFileSync(path.join(seed, "README.md"), "v1\n");
    git(seed, ["add", "."]);
    git(seed, ["commit", "-m", "v1"]);
    git(seed, ["push", "-u", "origin", "main"]);

    git(tmp, ["clone", remote, deploy]);
    const updater = createUpdater({ config: updateConfig(deploy), rootDir: deploy });

    const initial = await updater.getStatus();
    assert.equal(initial.enabled, true);
    assert.equal(initial.isGitRepo, true);
    assert.equal(initial.branch, "main");
    assert.equal(initial.dirty, false);
    assert.match(initial.revision, /^[a-f0-9]{12}$/);
    assert.equal(initial.subject, "v1");

    const noop = await updater.update();
    assert.equal(noop.updated, false);
    assert.equal(noop.oldRevision, noop.newRevision);

    fs.writeFileSync(path.join(seed, "README.md"), "v2\n");
    fs.writeFileSync(path.join(seed, "new-file.txt"), "new\n");
    git(seed, ["add", "."]);
    git(seed, ["commit", "-m", "v2: update content"]);
    git(seed, ["push", "origin", "main"]);

    const applied = await updater.update();
    assert.equal(applied.updated, true);
    assert.notEqual(applied.oldRevision, applied.newRevision);
    assert.equal(applied.summary, "v2: update content");
    assert.equal(applied.packageChanged, false);
    assert.equal(applied.restartRequired, true);
    assert.equal(fs.readFileSync(path.join(deploy, "README.md"), "utf8").trim(), "v2");
    assert.equal(fs.readFileSync(path.join(deploy, "new-file.txt"), "utf8").trim(), "new");

    const second = await updater.update();
    assert.equal(second.updated, false);

    fs.writeFileSync(path.join(deploy, "README.md"), "local dirty change\n");
    await assert.rejects(
      () => updater.update(),
      (err) => err instanceof UpdateError && err.status === 409 && /локальные изменения/.test(err.message),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("обновление: при смене package-lock запускается npm ci, при ошибке — откат и понятная причина", async () => {
  const oldHead = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const newHead = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const calls = [];
  let npmRuns = 0;
  const fakeRun = async (command, args) => {
    calls.push([command, ...args]);
    if (command === "git") {
      const key = args.join(" ");
      if (key === "rev-parse --is-inside-work-tree") return { code: 0, stdout: "true\n", stderr: "" };
      if (key === "symbolic-ref --quiet --short HEAD") return { code: 0, stdout: "main\n", stderr: "" };
      if (key === "status --porcelain --untracked-files=no") return { code: 0, stdout: "", stderr: "" };
      if (key === "rev-parse HEAD") return { code: 0, stdout: `${oldHead}\n`, stderr: "" };
      if (key.startsWith("fetch ")) return { code: 0, stdout: "", stderr: "" };
      if (key === "rev-parse FETCH_HEAD") return { code: 0, stdout: `${newHead}\n`, stderr: "" };
      if (key.startsWith("log -1 ")) return { code: 0, stdout: "feat: deps\n", stderr: "" };
      if (key.startsWith("merge --ff-only ")) return { code: 0, stdout: "", stderr: "" };
      if (key.startsWith("diff --name-only ")) {
        return { code: 0, stdout: "package-lock.json\n", stderr: "" };
      }
      if (key === `reset --hard ${oldHead}`) return { code: 0, stdout: "", stderr: "" };
    }
    if (args.includes("ci")) {
      npmRuns += 1;
      if (npmRuns === 1) {
        return { code: 1, stdout: "", stderr: "npm ERR! network down\n" };
      }
      return { code: 0, stdout: "ok\n", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected command" };
  };
  const updater = createUpdater({
    config: updateConfig(process.cwd()),
    run: fakeRun,
  });
  await assert.rejects(
    () => updater.update(),
    (err) =>
      err instanceof UpdateError &&
      err.status === 500 &&
      /Не удалось установить зависимости/.test(err.message) &&
      /network down/.test(err.message),
  );
  assert.equal(npmRuns, 2, "после отката npm ci вызван повторно");
  assert.ok(
    calls.some(
      (call) => call[0] === "git" && call[1] === "reset" && call[2] === "--hard" && call[3] === oldHead,
    ),
    "код возвращён на старый коммит",
  );
  assert.equal((await updater.getStatus()).isGitRepo, true);
});
