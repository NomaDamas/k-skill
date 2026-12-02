import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = SKILL_DIR / "scripts"
PRECHECK_SCRIPT = SCRIPTS_DIR / "precheck.py"


def load_precheck_module():
    if str(SCRIPTS_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPTS_DIR))
    import precheck  # type: ignore

    return precheck


def sample_valid_intake():
    return {
        "service_name": "테스트서비스",
        "app_id": "123456",
        "company_name": "주식회사 테스트",
        "business_number": "123-45-67890",
        "site_url": "https://example.kr",
        "signup_url": "https://example.kr/signup",
        "privacy_url": "https://example.kr/privacy",
        "channel_public_id": "_testchan",
        "redirect_uris": ["https://example.kr/auth/kakao/callback"],
        "scopes": [
            {"id": "name", "level": "required", "purpose": "회원가입 및 이용자 식별"},
            {"id": "account_email", "level": "required", "purpose": "회원가입 및 안내 발송"},
            {"id": "phone_number", "level": "optional", "purpose": "고객 문의 응대"},
        ],
        "terms": [
            {
                "tag": "service_terms",
                "title_ko": "서비스 이용약관",
                "title_en": "Terms of Service",
                "url": "https://example.kr/terms",
                "required": True,
            },
            {
                "tag": "ad_consent",
                "title_ko": "광고성 정보 수신 동의 (카카오톡·문자·이메일)",
                "title_en": "Marketing Information Consent",
                "url": "https://example.kr/ad-consent",
                "required": False,
            },
        ],
    }


SAMPLE_PRIVACY_TEXT = (
    "주식회사 테스트는 회원가입 시 카카오로부터 다음 개인정보를 제공받습니다. "
    "필수 항목: 이름, 이메일. 선택 항목: 휴대전화번호. "
    "수집 목적은 회원가입 및 서비스 제공입니다. "
) * 5

SAMPLE_AD_TERM_TEXT = (
    "주식회사 테스트는 이용자가 동의한 경우에 한해 카카오톡, 문자, 이메일을 통해 "
    "영리목적의 광고성 정보를 발송할 수 있습니다. 수신 동의는 언제든지 철회할 수 있으며 "
    "동의하지 않아도 기본 서비스 이용에는 제한이 없습니다. "
) * 4


class TestPrecheckHelpers(unittest.TestCase):
    def test_html_to_text_strips_scripts_and_tags(self):
        precheck = load_precheck_module()
        raw = "<html><head><script>alert(1)</script><style>p{}</style></head><body><p>카카오 &amp; 약관</p></body></html>"
        self.assertEqual(precheck.html_to_text(raw), "카카오 & 약관")

    def test_check_login_start_flags_scope_parameter(self):
        precheck = load_precheck_module()

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/login-clean":
                    self.send_response(302)
                    self.send_header(
                        "Location",
                        "https://kauth.kakao.com/oauth/authorize?client_id=abc&redirect_uri=https://example.kr/cb&response_type=code",
                    )
                    self.end_headers()
                elif self.path == "/login-scoped":
                    self.send_response(302)
                    self.send_header(
                        "Location",
                        "https://kauth.kakao.com/oauth/authorize?client_id=abc&scope=name,phone_number",
                    )
                    self.end_headers()
                else:
                    self.send_response(200)
                    self.end_headers()

            def log_message(self, format, *args):
                return

        server = HTTPServer(("127.0.0.1", 0), Handler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            precheck.results.clear()
            buf = io.StringIO()
            with redirect_stdout(buf):
                precheck.check_login_start(f"http://127.0.0.1:{port}/login-clean", offline=False)
            self.assertEqual(precheck.results, ["PASS"])
            self.assertIn("no scope", buf.getvalue())

            precheck.results.clear()
            buf = io.StringIO()
            with redirect_stdout(buf):
                precheck.check_login_start(f"http://127.0.0.1:{port}/login-scoped", offline=False)
            self.assertEqual(precheck.results, ["FAIL"])
            self.assertIn("scope=name,phone_number", buf.getvalue())
        finally:
            server.shutdown()
            server.server_close()


class TestPrecheckCli(unittest.TestCase):
    def run_cli(self, intake, privacy_text=SAMPLE_PRIVACY_TEXT, ad_term_text=SAMPLE_AD_TERM_TEXT):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            intake_path = tmp / "intake.json"
            privacy_path = tmp / "privacy.txt"
            ad_path = tmp / "ad.txt"
            intake_path.write_text(json.dumps(intake, ensure_ascii=False), encoding="utf-8")
            privacy_path.write_text(privacy_text, encoding="utf-8")
            ad_path.write_text(ad_term_text, encoding="utf-8")

            cmd = [
                sys.executable,
                "-I",
                str(PRECHECK_SCRIPT),
                str(intake_path),
                "--offline",
                "--privacy-text",
                str(privacy_path),
                "--term-text",
                f"ad_consent={ad_path}",
            ]
            return subprocess.run(cmd, capture_output=True, text=True, check=False)

    def test_valid_offline_intake_passes(self):
        proc = self.run_cli(sample_valid_intake())
        self.assertEqual(proc.returncode, 0, msg=proc.stdout + proc.stderr)
        self.assertIn("FAIL 0", proc.stdout)
        self.assertIn("privacy.item.name", proc.stdout)
        self.assertIn("terms.ad_consent.ad_page", proc.stdout)

    def test_banned_ad_title_and_required_plusfriends_fail(self):
        intake = sample_valid_intake()
        intake["scopes"].append({"id": "plusfriends", "level": "required", "purpose": "채널 추가"})
        intake["terms"][1]["title_ko"] = "마케팅 동의"
        proc = self.run_cli(intake)
        self.assertEqual(proc.returncode, 1, msg=proc.stdout + proc.stderr)
        self.assertIn("scope.plusfriends_level", proc.stdout)
        self.assertIn("terms.ad_consent.ad_title", proc.stdout)
        self.assertIn("terms.ad_consent.ad_banned", proc.stdout)

    def test_missing_channel_and_redirect_uri_fail(self):
        intake = sample_valid_intake()
        intake["channel_public_id"] = ""
        intake["redirect_uris"] = []
        proc = self.run_cli(intake)
        self.assertEqual(proc.returncode, 1, msg=proc.stdout + proc.stderr)
        self.assertIn("channel.linked", proc.stdout)
        self.assertIn("redirect.present", proc.stdout)


if __name__ == "__main__":
    unittest.main()
