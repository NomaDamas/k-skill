const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const repoRoot = path.join(__dirname, "..");
const skillDir = path.join(repoRoot, "kakao-sync-signup");
const helpersPath = path.join(skillDir, "scripts", "console-helpers.mjs");
const cliAssemble = require(path.join(repoRoot, "packages", "k-skill-cli", "src", "assemble.js"));
const cliExecute = require(path.join(repoRoot, "packages", "k-skill-cli", "src", "execute.js"));

const EXPECTED_REFERENCES = [
  "ad-consent-rules.md",
  "api-readback.md",
  "channel-steps.md",
  "console-steps.md",
  "evidence-pack.md",
  "handoffs-ko.md",
  "intake-template.md",
  "rejection-reasons.md",
  "review-checklist.md",
  "LICENSE.md",
];

const EXPECTED_SCRIPTS = [
  "precheck.py",
  "console-helpers.mjs",
  "clean-shot.mjs",
  "scan-shots.swift",
];

test("console-helpers assertApp and maskSecrets guard writes and hide keys", async () => {
  const helpers = await import(pathToFileURL(helpersPath).href);

  assert.doesNotThrow(() => {
    helpers.assertApp("https://developers.kakao.com/console/app/987654/product/login", "987654");
  });
  assert.throws(
    () => helpers.assertApp("https://developers.kakao.com/console/app/111111/product/login", "987654"),
    /refusing to write: page is not app 987654/,
  );

  const hexKey = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const clientSecret = "AbCdEfGh1234567890IjKlMnOpQrStUv";
  const masked = helpers.maskSecrets(`REST API 키: ${hexKey} / 시크릿: ${clientSecret} / 앱이름: 테스트`);
  assert.doesNotMatch(masked, new RegExp(hexKey));
  assert.doesNotMatch(masked, new RegExp(clientSecret));
  assert.match(masked, /<key:32>/);
  assert.match(masked, /<secret:32>/);
  assert.match(masked, /앱이름: 테스트/);
});

test("console-helpers safeSnapshot and safeText mask secrets from page output", async () => {
  const helpers = await import(pathToFileURL(helpersPath).href);
  const fakePage = {
    async snapshot() {
      return "button REST_KEY 0123456789abcdef0123456789abcdef";
    },
    async evaluate(fn, arg) {
      return `selector=${arg} token=ZxCvBnMlKjHgFdSaQwErTyUi1234`;
    },
  };

  const snap = await helpers.safeSnapshot(fakePage);
  assert.equal(snap, "button REST_KEY <key:32>");

  const text = await helpers.safeText(fakePage, "main");
  assert.equal(text, "selector=main token=<secret:28>");
});

test("k-skill-cli bundles kakao-sync-signup manifest, references, scripts, and runners", () => {
  const loaded = cliAssemble.loadSkill("kakao-sync-signup");
  assert.equal(loaded.manifest.name, "kakao-sync-signup");
  assert.deepEqual(loaded.manifest.profiles, ["browser", "action:submission"]);

  for (const ref of EXPECTED_REFERENCES) {
    const resolved = cliAssemble.resolveBundledAsset("kakao-sync-signup", `references/${ref}`);
    assert.ok(fs.existsSync(resolved), `missing bundled reference ${ref}`);
  }

  for (const script of EXPECTED_SCRIPTS) {
    const resolved = cliAssemble.resolveBundledAsset("kakao-sync-signup", `scripts/${script}`);
    assert.ok(fs.existsSync(resolved), `missing bundled script ${script}`);
    const runner = cliExecute.resolveRunner(resolved);
    assert.ok(runner.command, `missing runner for ${script}`);
  }
});

test("k-skill-cli executes bundled precheck.py in offline mode", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "k-skill-kakao-sync-"));
  try {
    const intakePath = path.join(tmpDir, "intake.json");
    const privacyPath = path.join(tmpDir, "privacy.txt");
    fs.writeFileSync(
      intakePath,
      JSON.stringify({
        service_name: "테스트서비스",
        app_id: "123456",
        company_name: "주식회사 테스트",
        business_number: "123-45-67890",
        site_url: "https://example.kr",
        signup_url: "https://example.kr/signup",
        privacy_url: "https://example.kr/privacy",
        channel_public_id: "_testchan",
        redirect_uris: ["https://example.kr/auth/kakao/callback"],
        scopes: [{ id: "name", level: "required", purpose: "회원가입 및 이용자 식별" }],
        terms: [
          {
            tag: "service_terms",
            title_ko: "서비스 이용약관",
            title_en: "Terms of Service",
            url: "https://example.kr/terms",
            required: true,
          },
        ],
      }),
      "utf8",
    );
    fs.writeFileSync(
      privacyPath,
      "회원가입 시 카카오로부터 필수 항목으로 이름을 제공받습니다. ".repeat(30),
      "utf8",
    );

    const result = cliExecute.runBundledScript(
      "kakao-sync-signup",
      "scripts/precheck.py",
      [intakePath, "--offline", "--privacy-text", privacyPath],
      { encoding: "utf8", stdio: "pipe" },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Summary: PASS \d+\s+WARN \d+\s+FAIL 0/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
