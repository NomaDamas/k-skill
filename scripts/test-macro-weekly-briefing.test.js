const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.join(__dirname, "..");
const cliAssemble = require(path.join(repoRoot, "packages", "k-skill-cli", "src", "assemble.js"));
const cliExecute = require(path.join(repoRoot, "packages", "k-skill-cli", "src", "execute.js"));

test("k-skill-cli bundles macro-weekly-briefing manifest, instruction rules, and python runner", () => {
  const loaded = cliAssemble.loadSkill("macro-weekly-briefing");
  assert.equal(loaded.manifest.name, "macro-weekly-briefing");
  assert.deepEqual(loaded.manifest.profiles, ["lookup", "browser"]);
  assert.match(loaded.instruction, /## Output contract/);
  assert.match(loaded.instruction, /## 참고 출처/);
  assert.match(loaded.instruction, /--include-current-week/);

  const scriptPath = cliAssemble.resolveBundledAsset(
    "macro-weekly-briefing",
    "scripts/weekly_market_data.py",
  );
  assert.ok(fs.existsSync(scriptPath), "expected bundled weekly_market_data.py");

  const runner = cliExecute.resolveRunner(scriptPath);
  assert.ok(runner.command, "expected python runner for weekly_market_data.py");
});

test("k-skill-cli executes bundled weekly_market_data.py CLI flags in offline mode", () => {
  const helpResult = cliExecute.runBundledScript(
    "macro-weekly-briefing",
    "scripts/weekly_market_data.py",
    ["--help"],
    { encoding: "utf8", stdio: "pipe" },
  );
  assert.equal(helpResult.status, 0);
  assert.match(helpResult.stdout, /--include-current-week/);

  const badTimeoutResult = cliExecute.runBundledScript(
    "macro-weekly-briefing",
    "scripts/weekly_market_data.py",
    ["--as-of", "2026-12-08", "--timeout", "0"],
    { encoding: "utf8", stdio: "pipe" },
  );
  assert.equal(badTimeoutResult.status, 2);
  const envelope = JSON.parse(badTimeoutResult.stderr);
  assert.equal(envelope.error.code, "USAGE");
});

test("k-skill-cli assemble emits macro-weekly-briefing instructions for dolshoi and generic modes", () => {
  for (const mode of ["dolshoi", "generic"]) {
    const assembled = cliAssemble.assemble("macro-weekly-briefing", {
      mode,
      cloakBrowser: mode === "dolshoi",
    });
    assert.match(assembled, /## Bundled asset access/);
    assert.match(assembled, /npx -y @nomadamas\/k-skill@0 exec macro-weekly-briefing scripts\/weekly_market_data\.py --/);
    assert.match(assembled, /## 참고 출처/);
  }
});
