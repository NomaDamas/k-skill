#!/usr/bin/env python3
"""weekly_market_data.py 오프라인 단위 테스트. 외부 네트워크를 호출하지 않는다."""

import contextlib
import http.client
import io
import json
import os
import sys
import unittest
import urllib.error
import zipfile
from datetime import date, datetime
from unittest.mock import patch

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts")
)

import weekly_market_data as wmd  # noqa: E402


UST_XML_NOV = """<?xml version="1.0" encoding="utf-8"?>
<feed xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"
      xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
      xmlns="http://www.w3.org/2005/Atom">
  <entry><content type="application/xml"><m:properties>
    <d:NEW_DATE>2026-11-27T00:00:00</d:NEW_DATE>
    <d:BC_2YEAR>4.718</d:BC_2YEAR>
    <d:BC_10YEAR>4.939</d:BC_10YEAR>
  </m:properties></content></entry>
</feed>
"""

UST_XML_DEC = """<?xml version="1.0" encoding="utf-8"?>
<feed xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"
      xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
      xmlns="http://www.w3.org/2005/Atom">
  <entry><content type="application/xml"><m:properties>
    <d:NEW_DATE>2026-12-04T00:00:00</d:NEW_DATE>
    <d:BC_2YEAR>4.800</d:BC_2YEAR>
    <d:BC_10YEAR>5.013</d:BC_10YEAR>
  </m:properties></content></entry>
  <entry><content type="application/xml"><m:properties>
    <d:NEW_DATE>2026-12-07T00:00:00</d:NEW_DATE>
    <d:BC_2YEAR>4.999</d:BC_2YEAR>
    <d:BC_10YEAR>5.200</d:BC_10YEAR>
  </m:properties></content></entry>
</feed>
"""

CBOE_NORMAL = (
    "DATE,OPEN,HIGH,LOW,CLOSE\n"
    "11/27/2026,18,19,17,18.50\n"
    "12/04/2026,19,22,18,21.00\n"
    "12/07/2026,21,23,20,22.50\n"
)

FRED_DJIA = (
    "observation_date,DJIA\n"
    "2026-11-27,50774.94\n"
    "2026-12-04,50760.79\n"
    "2026-12-07,50420.61\n"
)
FRED_SP500 = (
    "observation_date,SP500\n"
    "2026-11-27,7297.49\n"
    "2026-12-04,7297.07\n"
    "2026-12-07,7222.54\n"
)
FRED_NASDAQ = (
    "observation_date,NASDAQCOM\n"
    "2026-11-27,24129.500\n"
    "2026-12-04,24186.780\n"
)
FRED_WTI_STALE = (
    "observation_date,DCOILWTICO\n"
    "2026-11-27,83.08\n"
    "2026-12-01,86.72\n"
)

ECB_NORMAL = (
    "TIME_PERIOD,OBS_VALUE,CURRENCY\n"
    "2026-11-27,1.0935,USD\n"
    "2026-11-27,174.49,JPY\n"
    "2026-12-04,1.0828,USD\n"
    "2026-12-04,174.006,JPY\n"
)


def _ecos_payload(rows):
    return json.dumps(
        {
            "StatisticSearch": {
                "list_total_count": len(rows),
                "row": [{"TIME": d, "DATA_VALUE": str(v)} for d, v in rows],
            }
        }
    ).encode("utf-8")


def _make_normal_fetcher():
    def fake_fetch(url, timeout=wmd.DEFAULT_TIMEOUT):
        if "VIX_History" in url:
            return CBOE_NORMAL.encode("utf-8")
        if "field_tdr_date_value_month=202611" in url:
            return UST_XML_NOV.encode("utf-8")
        if "field_tdr_date_value_month=202612" in url:
            return UST_XML_DEC.encode("utf-8")
        if "id=DJIA" in url:
            return FRED_DJIA.encode("utf-8")
        if "id=SP500" in url:
            return FRED_SP500.encode("utf-8")
        if "id=NASDAQCOM" in url:
            return FRED_NASDAQ.encode("utf-8")
        if "id=DCOILWTICO" in url:
            return FRED_WTI_STALE.encode("utf-8")
        if "data-api.ecb.europa.eu" in url:
            return ECB_NORMAL.encode("utf-8")
        if "802Y001/D/" in url and "/0001000" in url:
            if "20261126" in url:
                return _ecos_payload([("20261127", 4915.65), ("20261204", 5241.55)])
            return json.dumps({"RESULT": {"CODE": "INFO-200", "MESSAGE": "없음"}}).encode("utf-8")
        if "802Y001/D/" in url and "/0089000" in url:
            if "20261126" in url:
                return _ecos_payload([("20261127", 708.99), ("20261204", 711.39)])
            return json.dumps({"RESULT": {"CODE": "INFO-200", "MESSAGE": "없음"}}).encode("utf-8")
        if "731Y003/D/" in url and "/0000003" in url:
            if "20261126" in url:
                return _ecos_payload([("20261127", 1337.90), ("20261204", 1322.70)])
            return json.dumps({"RESULT": {"CODE": "INFO-200", "MESSAGE": "없음"}}).encode("utf-8")
        if "817Y002/D/" in url and "/010200000" in url:
            if "20261126" in url:
                return _ecos_payload([("20261127", 3.685), ("20261204", 3.741)])
            return json.dumps({"RESULT": {"CODE": "INFO-200", "MESSAGE": "없음"}}).encode("utf-8")
        if "817Y002/D/" in url and "/010210000" in url:
            if "20261126" in url:
                return _ecos_payload([("20261127", 3.832), ("20261204", 3.929)])
            return json.dumps({"RESULT": {"CODE": "INFO-200", "MESSAGE": "없음"}}).encode("utf-8")
        raise AssertionError("unexpected URL: " + url)

    return fake_fetch


class WeekWindowTests(unittest.TestCase):
    def test_tuesday_resolves_previous_completed_week_and_cutoff(self):
        window = wmd.resolve_week_window(date(2026, 12, 8))
        self.assertEqual(window["week_start"], "2026-11-30")
        self.assertEqual(window["cutoff"], "2026-12-04")
        self.assertEqual(window["title_range"], "2026.11.30~12.04")
        self.assertEqual(window["next_week_start"], "2026-12-07")
        self.assertEqual(window["next_week_end"], "2026-12-11")
        self.assertEqual(window["next_week_label"], "12/7~12/11")

    def test_friday_and_sunday_resolve_same_week(self):
        fri = wmd.resolve_week_window(date(2026, 12, 4))
        sun = wmd.resolve_week_window(date(2026, 12, 6))
        self.assertEqual(fri["title_range"], "2026.11.30~12.04")
        self.assertEqual(sun["title_range"], "2026.11.30~12.04")
        self.assertEqual(fri["cutoff"], "2026-12-04")
        self.assertEqual(sun["cutoff"], "2026-12-04")

    def test_year_boundary_title_range(self):
        window = wmd.resolve_week_window(date(2026, 1, 3))
        self.assertEqual(window["week_start"], "2025-12-29")
        self.assertEqual(window["cutoff"], "2026-01-02")
        self.assertEqual(window["title_range"], "2025.12.29~2026.01.02")

    def test_independent_us_and_kr_holiday_calendars(self):
        # 2026-04-03(성금요일): 미국 휴장(4/2 마감), 한국 개장(4/3 마감)
        # 전주 한국 목·금 연휴 가정(3/25 수 마감), 미국 정상(3/27 금 마감)
        us_rows = [
            {"date": "2026-03-27", "value": 100.0},
            {"date": "2026-04-02", "value": 105.0},
            {"date": "2026-04-06", "value": 999.0},
        ]
        kr_rows = [
            {"date": "2026-03-25", "value": 2500.0},
            {"date": "2026-04-03", "value": 2600.0},
            {"date": "2026-04-06", "value": 9999.0},
        ]
        us_curr, us_prev = wmd.pick_week_pair(us_rows, "2026-03-30", "2026-04-03")
        kr_curr, kr_prev = wmd.pick_week_pair(kr_rows, "2026-03-30", "2026-04-03")
        self.assertEqual((us_prev["date"], us_curr["date"]), ("2026-03-27", "2026-04-02"))
        self.assertEqual((kr_prev["date"], kr_curr["date"]), ("2026-03-25", "2026-04-03"))


class FormattingAndCurveTests(unittest.TestCase):
    def test_curve_regimes(self):
        cases = [
            (8.2, 7.4, "bear flattening"),
            (5.6, 9.7, "bear steepening"),
            (-8.0, -3.0, "bull steepening"),
            (-3.0, -8.0, "bull flattening"),
            (0.0, 0.0, "unchanged"),
            (4.0, 4.0, "unchanged"),
            (5.0, -2.0, "bear flattening"),
            (-5.0, 2.0, "bull steepening"),
            (None, 3.0, None),
        ]
        for d_short, d_long, expected in cases:
            with self.subTest(d_short=d_short, d_long=d_long):
                self.assertEqual(wmd.classify_curve(d_short, d_long), expected)

    def test_negative_zero_and_precision_formatting(self):
        self.assertEqual(wmd.format_bp(-0.001, signed=True), "0.0bp")
        self.assertEqual(wmd.format_pct(-0.0001), "0.00%")
        self.assertEqual(wmd.format_won_change(-0.0001), "0.00원")
        self.assertEqual(wmd.format_value(4.8, "yield"), "4.800%")
        self.assertEqual(wmd.format_value(1.0828, "fx4"), "1.0828")
        self.assertEqual(wmd.format_value(50760.79, "num"), "50,760.79")
        self.assertEqual(wmd.format_value(3790.45, "gold"), "$3,790.45/oz")
        self.assertEqual(wmd.format_value(83.15, "wti"), "$83.15/bbl")
        self.assertEqual(wmd.format_value(1322.7, "won"), "1,322.70원")

    def test_full_snapshot_preformatted_values_and_cutoff(self):
        with patch.object(wmd, "fetch_bytes", side_effect=_make_normal_fetcher()):
            snap = wmd.build_weekly_snapshot(date(2026, 12, 8), timeout=1)

        self.assertEqual(snap["failures"], [])
        self.assertEqual(snap["calendars"]["us"]["week_end"], "2026-12-04")
        self.assertEqual(snap["calendars"]["us"]["prev_week_end"], "2026-11-27")
        self.assertEqual(snap["calendars"]["kr"]["week_end"], "2026-12-04")
        self.assertEqual(snap["calendars"]["kr"]["prev_week_end"], "2026-11-27")

        # 미국채 2Y/10Y 및 스프레드(cutoff 12/04 이후 12/07 제외 확인)
        self.assertEqual(snap["assets"]["us_2y"]["value_formatted"], "4.800%")
        self.assertEqual(snap["assets"]["us_2y"]["change_formatted"], "+8.2bp")
        self.assertEqual(snap["assets"]["us_10y"]["value_formatted"], "5.013%")
        self.assertEqual(snap["assets"]["us_10y"]["change_formatted"], "+7.4bp")
        self.assertEqual(snap["spreads"]["us_2s10s"]["spread_formatted"], "21.3bp")
        self.assertEqual(snap["spreads"]["us_2s10s"]["prev_spread_formatted"], "22.1bp")
        self.assertEqual(snap["spreads"]["us_2s10s"]["change_formatted"], "-0.8bp")
        self.assertEqual(snap["spreads"]["us_2s10s"]["regime"], "bear flattening")

        # 미국 주가지수
        self.assertEqual(snap["assets"]["dow"]["value_formatted"], "50,760.79")
        self.assertEqual(snap["assets"]["dow"]["change_formatted"], "-0.03%")
        self.assertEqual(snap["assets"]["sp500"]["value_formatted"], "7,297.07")
        self.assertEqual(snap["assets"]["sp500"]["change_formatted"], "-0.01%")
        self.assertEqual(snap["assets"]["nasdaq"]["value_formatted"], "24,186.78")
        self.assertEqual(snap["assets"]["nasdaq"]["change_formatted"], "+0.24%")

        # ECB FX 및 지연 WTI 격리
        self.assertEqual(snap["assets"]["eur_usd"]["value_formatted"], "1.0828")
        self.assertEqual(snap["assets"]["eur_usd"]["change_formatted"], "-0.98%")
        self.assertEqual(snap["assets"]["usd_jpy"]["value_formatted"], "160.70")
        self.assertEqual(snap["assets"]["wti"]["status"], "stale")
        self.assertIsNone(snap["assets"]["wti"]["value"])

        # 한국 시장(코스피·코스닥·달러-원 15:30·국고채 3Y/10Y·스프레드)
        self.assertEqual(snap["assets"]["kospi"]["value_formatted"], "5,241.55")
        self.assertEqual(snap["assets"]["kospi"]["change_formatted"], "+6.63%")
        self.assertEqual(snap["assets"]["kosdaq"]["value_formatted"], "711.39")
        self.assertEqual(snap["assets"]["kosdaq"]["change_formatted"], "+0.34%")
        self.assertEqual(snap["assets"]["usd_krw"]["value_formatted"], "1,322.70원")
        self.assertEqual(snap["assets"]["usd_krw"]["change_formatted"], "-15.20원")
        self.assertEqual(snap["assets"]["kr_3y"]["value_formatted"], "3.741%")
        self.assertEqual(snap["assets"]["kr_3y"]["change_formatted"], "+5.6bp")
        self.assertEqual(snap["assets"]["kr_10y"]["value_formatted"], "3.929%")
        self.assertEqual(snap["assets"]["kr_10y"]["change_formatted"], "+9.7bp")
        self.assertEqual(snap["spreads"]["kr_3s10s"]["spread_formatted"], "18.8bp")
        self.assertEqual(snap["spreads"]["kr_3s10s"]["change_formatted"], "+4.1bp")
        self.assertEqual(snap["spreads"]["kr_3s10s"]["regime"], "bear steepening")

        # 공식 무인증 정적 원천 미제공 항목
        for key in ("sox", "dxy", "gold_spot"):
            self.assertEqual(snap["assets"][key]["status"], "missing")
            self.assertIsNone(snap["assets"][key]["value"])


class FakeResponse:
    def __init__(self, body, declared=None):
        self.body = body
        self.headers = {} if declared is None else {"Content-Length": str(declared)}
        self.read_sizes = []

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None

    def read(self, size=-1):
        self.read_sizes.append(size)
        chunk, self.body = self.body[:size], self.body[size:]
        return chunk


class SecurityAndIsolationTests(unittest.TestCase):
    def test_declared_oversized_response_rejected_before_read(self):
        response = FakeResponse(b"x", wmd.MAX_RESPONSE_BYTES + 1)
        with patch("weekly_market_data.urllib.request.urlopen", return_value=response):
            with self.assertRaises(wmd.DataError) as ctx:
                wmd.fetch_bytes("https://example.com")
        self.assertEqual(ctx.exception.code, "LIMIT")
        self.assertEqual(response.read_sizes, [])

    def test_streamed_oversized_response_rejected_with_bounded_reads(self):
        response = FakeResponse(b"x" * (wmd.MAX_RESPONSE_BYTES + 1))
        with patch("weekly_market_data.urllib.request.urlopen", return_value=response):
            with self.assertRaises(wmd.DataError) as ctx:
                wmd.fetch_bytes("https://example.com")
        self.assertEqual(ctx.exception.code, "LIMIT")
        self.assertTrue(all(0 < size <= 64 * 1024 for size in response.read_sizes))

    def test_xml_doctype_and_entity_rejected_before_parse(self):
        payloads = [
            '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><root/>',
            '<!doctype html><feed/>',
            '<?xml version="1.0"?><!  ENTITY bomb "aaaaaaaa"><feed/>',
        ]
        for payload in payloads:
            with patch.object(wmd.ET, "fromstring", side_effect=AssertionError("must not parse")):
                with self.assertRaises(wmd.DataError) as ctx:
                    wmd.parse_safe_xml(payload, "us-treasury")
            self.assertEqual(ctx.exception.code, "SECURITY")

    def test_partial_source_failure_isolated_and_cli_exits_zero(self):
        base_fetcher = _make_normal_fetcher()

        def flaky_fetch(url, timeout=wmd.DEFAULT_TIMEOUT):
            if "treasury.gov" in url:
                raise urllib.error.URLError("simulated outage")
            if "731Y003" in url:
                return b"{bad-json"
            return base_fetcher(url, timeout)

        stdout = io.StringIO()
        with patch.object(wmd, "fetch_bytes", side_effect=flaky_fetch):
            with contextlib.redirect_stdout(stdout):
                exit_code = wmd.main(["--as-of", "2026-12-08", "--timeout", "1"])

        self.assertEqual(exit_code, 0)
        envelope = json.loads(stdout.getvalue())
        self.assertEqual(envelope["assets"]["us_2y"]["status"], "error")
        self.assertIsNone(envelope["assets"]["us_2y"]["value"])
        self.assertEqual(envelope["assets"]["usd_krw"]["status"], "error")
        self.assertIsNone(envelope["assets"]["usd_krw"]["value"])
        self.assertEqual(envelope["assets"]["kospi"]["status"], "ok")
        self.assertEqual(envelope["assets"]["sp500"]["status"], "ok")
        self.assertGreaterEqual(len(envelope["failures"]), 2)

    def test_pure_functions_never_open_network(self):
        with patch("weekly_market_data.urllib.request.urlopen", side_effect=AssertionError("offline")):
            wmd.resolve_week_window(date(2026, 12, 8))
            wmd.parse_treasury_xml(UST_XML_DEC)
            wmd.parse_cboe_csv(CBOE_NORMAL)
            wmd.parse_ecb_csv(ECB_NORMAL)
            wmd.classify_curve(8.2, 7.4)


class EdgeCaseRegressionTests(unittest.TestCase):
    def test_http_exception_incomplete_read_is_isolated(self):
        base_fetcher = _make_normal_fetcher()

        def dropping_fetch(url, timeout=wmd.DEFAULT_TIMEOUT):
            if "id=DJIA" in url:
                raise http.client.IncompleteRead(b"partial")
            if "id=NASDAQCOM" in url:
                raise http.client.RemoteDisconnected("closed")
            return base_fetcher(url, timeout)

        stdout = io.StringIO()
        with patch.object(wmd, "fetch_bytes", side_effect=dropping_fetch):
            with contextlib.redirect_stdout(stdout):
                code = wmd.main(["--as-of", "2026-12-08", "--timeout", "1"])
        self.assertEqual(code, 0)
        snap = json.loads(stdout.getvalue())
        self.assertEqual(snap["assets"]["dow"]["status"], "error")
        self.assertEqual(snap["assets"]["nasdaq"]["status"], "error")
        self.assertEqual(snap["assets"]["sp500"]["status"], "ok")

    def test_ecos_malformed_shapes_truncation_and_api_key_encoding(self):
        for bad in ("[]", "null", '{"RESULT": null}', '{"StatisticSearch": null}', '{"StatisticSearch": {"row": "x"}}'):
            with self.assertRaises(wmd.DataError) as ctx:
                wmd.parse_ecos_json(bad)
            self.assertEqual(ctx.exception.code, "PARSE")

        truncated = json.dumps(
            {"StatisticSearch": {"list_total_count": 12, "row": [{"TIME": "20261204", "DATA_VALUE": "3.74"}]}}
        )
        with self.assertRaises(wmd.DataError) as ctx:
            wmd.parse_ecos_json(truncated)
        self.assertEqual(ctx.exception.code, "TRUNCATED")

        seen_urls = []

        def capture_fetch(url, timeout=wmd.DEFAULT_TIMEOUT):
            seen_urls.append(url)
            return _ecos_payload([("20261204", 3.741)])

        with patch.dict(os.environ, {"KSKILL_BOK_ECOS_API_KEY": " my/key?1 "}):
            with patch.object(wmd, "fetch_bytes", side_effect=capture_fetch):
                wmd.fetch_ecos_series("817Y002", "010200000", "2026-12-01", "2026-12-04", 1)
        self.assertTrue(all("/my%2Fkey%3F1/" in u for u in seen_urls))

    def test_cboe_truncated_row_and_extra_columns_do_not_crash(self):
        csv_text = "DATE,OPEN,HIGH,LOW,CLOSE\n12/04/2026,19,22,18,21.00,EXTRA\n12/05/2026\n"
        rows = wmd.parse_cboe_csv(csv_text)
        self.assertEqual(rows, [{"date": "2026-12-04", "value": 21.0}])

    def test_invalid_timeout_cli_exits_two(self):
        for bad_timeout in ("0", "-5", "nan", "inf"):
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = wmd.main(["--as-of", "2026-12-08", "--timeout", bad_timeout])
            self.assertEqual(code, 2)
            self.assertEqual(json.loads(stderr.getvalue())["error"]["code"], "USAGE")

    def test_fred_zip_bomb_corrupt_zip_and_missing_series_column(self):
        bomb_buf = io.BytesIO()
        with zipfile.ZipFile(bomb_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("sp500.csv", b"a" * (wmd.MAX_RESPONSE_BYTES + 1024))
        with self.assertRaises(wmd.DataError) as ctx:
            wmd.extract_fred_csv_text(bomb_buf.getvalue())
        self.assertEqual(ctx.exception.code, "LIMIT")

        with self.assertRaises(wmd.DataError) as ctx:
            wmd.extract_fred_csv_text(b"PK\x03\x04not-a-valid-zip")
        self.assertEqual(ctx.exception.code, "PARSE")

        with self.assertRaises(wmd.DataError) as ctx:
            wmd.parse_fred_series_csv("observation_date,WRONG_ID\n2026-12-04,100.0\n", "SP500")
        self.assertEqual(ctx.exception.code, "PARSE")

    def test_nan_inf_negative_prev_and_invalid_calendar_dates(self):
        for bad in ("NaN", "nan", "inf", "-Infinity"):
            self.assertIsNone(wmd._to_float(bad))
        self.assertIsNone(wmd._valid_iso_date("2026-02-31"))
        self.assertEqual(wmd._valid_iso_date("2026-12-04"), "2026-12-04")

        entry = wmd.build_asset_entry(
            "WTI 선물",
            "fx_commodity",
            "FRED",
            {"date": "2026-12-04", "value": 10.0},
            {"date": "2026-11-27", "value": -37.63},
            "wti",
        )
        self.assertEqual(entry["status"], "partial")
        self.assertIsNone(entry["change"])
        self.assertIsNone(entry["change_formatted"])

    def test_xml_utf8_bom_ok_and_utf16_dtd_or_nul_rejected(self):
        bom_xml = b"\xef\xbb\xbf" + UST_XML_DEC.encode("utf-8")
        rows = wmd.parse_treasury_xml(bom_xml)
        self.assertEqual(len(rows), 2)

        utf16_xxe = '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY a "b">]><feed/>'.encode("utf-16")
        with self.assertRaises(wmd.DataError) as ctx:
            wmd.parse_safe_xml(utf16_xxe, "us-treasury")
        self.assertEqual(ctx.exception.code, "SECURITY")

        with self.assertRaises(wmd.DataError) as ctx:
            wmd.parse_safe_xml(b"<feed>\x00</feed>", "us-treasury")
        self.assertEqual(ctx.exception.code, "SECURITY")

    def test_default_as_of_friday_and_saturday_early_kst_and_include_current_week_title(self):
        fri_kst = datetime(2026, 12, 4, 15, 0, tzinfo=wmd.KST)
        sat_early = datetime(2026, 12, 5, 6, 30, tzinfo=wmd.KST)
        sat_after = datetime(2026, 12, 5, 7, 30, tzinfo=wmd.KST)
        self.assertEqual(wmd.resolve_week_window(wmd.default_as_of_date(fri_kst))["title_range"], "2026.11.23~11.27")
        self.assertEqual(wmd.resolve_week_window(wmd.default_as_of_date(sat_early))["title_range"], "2026.11.23~11.27")
        self.assertEqual(wmd.resolve_week_window(wmd.default_as_of_date(sat_after))["title_range"], "2026.11.30~12.04")

        wed_partial = wmd.resolve_week_window(date(2026, 12, 2), include_current_week=True)
        self.assertEqual(wed_partial["title_range"], "2026.11.30~12.02")

    def test_treasury_empty_second_month_falls_back_to_csv_and_skips_partial_tenor(self):
        empty_dec_xml = (
            '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>'
        )
        csv_fallback = (
            'Date,"2 Yr","10 Yr"\n'
            "11/27/2026,4.718,4.939\n"
            "12/04/2026,4.800,5.013\n"
            "12/05/2026,4.810,\n"
        )

        def fake_fetch(url, timeout=wmd.DEFAULT_TIMEOUT):
            if "field_tdr_date_value_month=202611" in url:
                return UST_XML_NOV.encode("utf-8")
            if "field_tdr_date_value_month=202612" in url:
                return empty_dec_xml.encode("utf-8")
            if "daily-treasury-rates.csv/2026" in url:
                return csv_fallback.encode("utf-8")
            raise AssertionError(url)

        with patch.object(wmd, "fetch_bytes", side_effect=fake_fetch):
            rows, source = wmd.fetch_us_treasury("2026-11-16", "2026-12-04", 1)
        self.assertEqual(source, "U.S. Treasury CSV")
        self.assertEqual([r["date"] for r in rows], ["2026-11-27", "2026-12-04"])

    def test_stale_detection_across_assets_and_spread_date_mismatch_and_partial(self):
        base_fetcher = _make_normal_fetcher()

        def stale_fetcher(url, timeout=wmd.DEFAULT_TIMEOUT):
            if "id=NASDAQCOM" in url:
                return b"observation_date,NASDAQCOM\n2026-11-27,24129.5\n2026-12-03,24773.0\n"
            if "data-api.ecb.europa.eu" in url:
                return b"TIME_PERIOD,OBS_VALUE,CURRENCY\n2026-11-27,1.0935,USD\n2026-11-27,174.49,JPY\n2026-12-03,1.0827,USD\n2026-12-03,173.61,JPY\n"
            if "817Y002/D/" in url and "/010210000" in url and "20261126" in url:
                return _ecos_payload([("20261127", 3.832), ("20261203", 3.956)])
            return base_fetcher(url, timeout)

        with patch.object(wmd, "fetch_bytes", side_effect=stale_fetcher):
            snap = wmd.build_weekly_snapshot(date(2026, 12, 8), timeout=1)
        self.assertEqual(snap["assets"]["nasdaq"]["status"], "stale")
        self.assertIsNone(snap["assets"]["nasdaq"]["value"])
        self.assertEqual(snap["assets"]["eur_usd"]["status"], "stale")
        self.assertEqual(snap["assets"]["kr_10y"]["status"], "stale")
        self.assertEqual(snap["spreads"]["kr_3s10s"]["status"], "error")

        mismatch = wmd.build_spread_entry(
            "국고 3Y-10Y", "korea", "한국은행 ECOS", 3.741, 3.685, 3.956, 3.832,
            short_curr_date="2026-12-04", long_curr_date="2026-12-03",
            short_prev_date="2026-11-27", long_prev_date="2026-11-27",
        )
        self.assertEqual(mismatch["status"], "error")
        self.assertEqual(mismatch["error"]["code"], "DATE_MISMATCH")

        partial_asset = wmd.build_asset_entry(
            "코스피", "korea", "한국은행 ECOS", {"date": "2026-12-04", "value": 5241.55}, None, "num"
        )
        self.assertEqual(partial_asset["status"], "partial")
        self.assertEqual(partial_asset["value_formatted"], "5,241.55")
        self.assertIsNone(partial_asset["change_formatted"])

    def test_new_year_holiday_week_treasury_empty_trailing_month_and_year(self):
        xml_dec = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<feed xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"'
            ' xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"'
            ' xmlns="http://www.w3.org/2005/Atom">'
            "<entry><content type=\"application/xml\"><m:properties>"
            "<d:NEW_DATE>2026-12-24T00:00:00</d:NEW_DATE>"
            "<d:BC_2YEAR>4.650</d:BC_2YEAR><d:BC_10YEAR>4.900</d:BC_10YEAR>"
            "</m:properties></content></entry>"
            "<entry><content type=\"application/xml\"><m:properties>"
            "<d:NEW_DATE>2026-12-31T00:00:00</d:NEW_DATE>"
            "<d:BC_2YEAR>4.700</d:BC_2YEAR><d:BC_10YEAR>4.950</d:BC_10YEAR>"
            "</m:properties></content></entry></feed>"
        )
        empty_xml = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>'
        csv_2026 = 'Date,"2 Yr","10 Yr"\n12/24/2026,4.650,4.900\n12/31/2026,4.700,4.950\n'
        csv_2027_empty = 'Date,"2 Yr","10 Yr"\n'

        def ny_fetch(url, timeout=wmd.DEFAULT_TIMEOUT):
            if "field_tdr_date_value_month=202612" in url:
                return xml_dec.encode("utf-8")
            if "field_tdr_date_value_month=202701" in url:
                return empty_xml.encode("utf-8")
            if "daily-treasury-rates.csv/2026" in url:
                return csv_2026.encode("utf-8")
            if "daily-treasury-rates.csv/2027" in url:
                return csv_2027_empty.encode("utf-8")
            raise AssertionError("unexpected URL: " + url)

        window = wmd.resolve_week_window(date(2027, 1, 2))
        with patch.object(wmd, "fetch_bytes", side_effect=ny_fetch):
            rows, source = wmd.fetch_us_treasury(window["lookback_start"], window["cutoff"], 1)
        self.assertEqual(source, "U.S. Treasury XML")
        self.assertEqual([r["date"] for r in rows], ["2026-12-24", "2026-12-31"])

    def test_saturday_ust_one_day_lag_is_marked_stale(self):
        base_fetcher = _make_normal_fetcher()
        xml_lag = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<feed xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"'
            ' xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"'
            ' xmlns="http://www.w3.org/2005/Atom">'
            "<entry><content type=\"application/xml\"><m:properties>"
            "<d:NEW_DATE>2026-12-03T00:00:00</d:NEW_DATE>"
            "<d:BC_2YEAR>4.790</d:BC_2YEAR><d:BC_10YEAR>5.000</d:BC_10YEAR>"
            "</m:properties></content></entry></feed>"
        )

        def lag_fetcher(url, timeout=wmd.DEFAULT_TIMEOUT):
            if "field_tdr_date_value_month=202612" in url:
                return xml_lag.encode("utf-8")
            return base_fetcher(url, timeout)

        as_of = wmd.default_as_of_date(datetime(2026, 12, 5, 7, 30, tzinfo=wmd.KST))
        with patch.object(wmd, "fetch_bytes", side_effect=lag_fetcher):
            snap = wmd.build_weekly_snapshot(as_of, timeout=1)
        self.assertEqual(snap["calendars"]["us"]["week_end"], "2026-12-04")
        self.assertEqual(snap["assets"]["us_2y"]["status"], "stale")
        self.assertEqual(snap["assets"]["us_10y"]["status"], "stale")
        self.assertEqual(snap["spreads"]["us_2s10s"]["status"], "error")
        self.assertEqual(snap["spreads"]["us_2s10s"]["error"]["code"], "STALE")

    def test_anchor_advances_to_freshest_series_when_primary_lags(self):
        base_fetcher = _make_normal_fetcher()

        def anchor_lag_fetcher(url, timeout=wmd.DEFAULT_TIMEOUT):
            if "VIX_History" in url:
                return b"DATE,OPEN,HIGH,LOW,CLOSE\n11/27/2026,18,19,17,18.50\n12/03/2026,19,21,18,20.00\n"
            if "802Y001/D/" in url and "/0001000" in url and "20261126" in url:
                return _ecos_payload([("20261127", 4915.65), ("20261203", 5500.00)])
            return base_fetcher(url, timeout)

        with patch.object(wmd, "fetch_bytes", side_effect=anchor_lag_fetcher):
            snap = wmd.build_weekly_snapshot(date(2026, 12, 8), timeout=1)
        self.assertEqual(snap["calendars"]["us"]["week_end"], "2026-12-04")
        self.assertEqual(snap["calendars"]["us"]["anchor"], "fred-sp500")
        self.assertEqual(snap["assets"]["vix"]["status"], "stale")
        self.assertEqual(snap["calendars"]["kr"]["week_end"], "2026-12-04")
        self.assertEqual(snap["calendars"]["kr"]["anchor"], "ecos-kosdaq")
        self.assertEqual(snap["assets"]["kospi"]["status"], "stale")
        self.assertEqual(snap["assets"]["usd_krw"]["status"], "ok")

    def test_csv_nul_byte_isolated_and_ecb_partial_row_and_ecos_retry(self):
        with self.assertRaises(wmd.DataError) as ctx:
            wmd.parse_cboe_csv("DATE,CLOSE\n12/04/2026,21.0\x00\n")
        self.assertEqual(ctx.exception.code, "SECURITY")

        ecb_partial = (
            "TIME_PERIOD,OBS_VALUE,CURRENCY\n"
            "2026-11-27,1.0935,USD\n"
            "2026-11-27,174.49,JPY\n"
            "2026-12-04,174.00,JPY\n"
        )
        ecb_rows = wmd.parse_ecb_csv(ecb_partial)
        self.assertEqual([r["date"] for r in ecb_rows], ["2026-11-27"])

        attempts = {"count": 0}

        def flaky_ecos(url, timeout=wmd.DEFAULT_TIMEOUT):
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise urllib.error.URLError("transient reset")
            if "20261126" in url:
                return _ecos_payload([("20261127", 4915.65), ("20261204", 5241.55)])
            return json.dumps({"RESULT": {"CODE": "INFO-200", "MESSAGE": "없음"}}).encode("utf-8")

        with patch.object(wmd, "fetch_bytes", side_effect=flaky_ecos):
            rows = wmd.fetch_ecos_series("802Y001", "0001000", "2026-11-16", "2026-12-04", 1)
        self.assertEqual([r["date"] for r in rows], ["2026-11-27", "2026-12-04"])


if __name__ == "__main__":
    unittest.main()
