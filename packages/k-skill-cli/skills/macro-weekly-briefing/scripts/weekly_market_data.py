#!/usr/bin/env python3
"""매크로 주간 브리핑용 공개 시장 데이터 helper (Python 표준 라이브러리 전용).

U.S. Treasury(XML/CSV), Cboe VIX, FRED, ECB EXR, 한국은행 ECOS의
무인증·무API키 공개 read-only 원천을 단발 호출해 주간 정량 스냅샷 JSON을 반환한다.
"""

import argparse
import csv
import http.client
import io
import json
import math
import os
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
import zlib
from datetime import date, datetime, timedelta, timezone

DEFAULT_TIMEOUT = 30
FETCH_ATTEMPTS = 2
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
CURVE_EPSILON_BP = 0.05
KST = timezone(timedelta(hours=9))
USER_AGENT = "macro-weekly-briefing/1.0 (+https://github.com/NomaDamas/k-skill)"

TREASURY_XML_URL = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month={yyyymm}"
)
TREASURY_CSV_URL = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "daily-treasury-rates.csv/{year}/all?type=daily_treasury_yield_curve"
    "&field_tdr_date_value={year}&page&_format=csv"
)
CBOE_VIX_URL = "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv"
FRED_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}&cosd={start}"
ECB_FX_URL = (
    "https://data-api.ecb.europa.eu/service/data/EXR/"
    "D.USD+JPY.EUR.SP00.A?format=csvdata&startPeriod={start}&endPeriod={end}"
)
ECOS_URL = (
    "https://ecos.bok.or.kr/api/StatisticSearch/{api_key}/json/kr/1/10/"
    "{stat_code}/D/{start}/{end}/{item_code}"
)

XML_FORBIDDEN_RE = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
XML_NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "m": "http://schemas.microsoft.com/ado/2007/08/dataservices/metadata",
    "d": "http://schemas.microsoft.com/ado/2007/08/dataservices",
}


class DataError(Exception):
    """수집·보안·파싱 실패."""

    def __init__(self, code, message, source):
        super().__init__(message)
        self.code = code
        self.message = message
        self.source = source


# --------------------------------------------------------------------------
# 네트워크 및 보안 가드
# --------------------------------------------------------------------------


def _read_response_bytes(response):
    declared = response.headers.get("Content-Length")
    if declared is not None:
        try:
            if int(declared) > MAX_RESPONSE_BYTES:
                raise DataError("LIMIT", "원격 응답이 8 MiB 상한을 초과했습니다", "http")
        except ValueError:
            pass
    chunks = []
    total = 0
    while True:
        chunk = response.read(min(64 * 1024, MAX_RESPONSE_BYTES - total + 1))
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_RESPONSE_BYTES:
            raise DataError("LIMIT", "원격 응답이 8 MiB 상한을 초과했습니다", "http")
        chunks.append(chunk)
    return b"".join(chunks)


def fetch_bytes(url, timeout=DEFAULT_TIMEOUT):
    """8 MiB 상한(Content-Length + 스트리밍)을 적용해 바이트를 가져온다."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return _read_response_bytes(response)
    except urllib.error.URLError as error:
        if not isinstance(error.reason, ssl.SSLCertVerificationError):
            raise
    except ssl.SSLCertVerificationError:
        pass

    try:
        import certifi  # type: ignore
    except ImportError:
        # 시스템 CA 번들에 없는 신규 루트(예: Sectigo E46)일 때만 certifi 폴백을 시도한다.
        raise urllib.error.URLError("SSL certificate verify failed and certifi is unavailable")

    context = ssl.create_default_context(cafile=certifi.where())
    with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
        return _read_response_bytes(response)


def fetch_with_retry(url, source, timeout=DEFAULT_TIMEOUT, attempts=FETCH_ATTEMPTS):
    last_error = None
    for _ in range(max(1, attempts)):
        try:
            return fetch_bytes(url, timeout)
        except DataError as error:
            raise DataError(error.code, error.message, source)
        except urllib.error.HTTPError as error:
            last_error = DataError("HTTP", "HTTP {} 응답: {}".format(error.code, url), source)
        except urllib.error.URLError as error:
            if "timed out" in str(error.reason).lower():
                last_error = DataError("TIMEOUT", "요청 시간 초과: {}".format(url), source)
            else:
                last_error = DataError("HTTP", "{}: {}".format(url, error.reason), source)
        except TimeoutError:
            last_error = DataError("TIMEOUT", "요청 시간 초과: {}".format(url), source)
        except (http.client.HTTPException, OSError) as error:
            last_error = DataError("HTTP", "{}: {}".format(url, error), source)
    raise last_error


def parse_safe_xml(raw_text, source):
    """DTD/ENTITY 선언·NUL 바이트를 파싱 전에 거부하고 BOM을 정리해 안전하게 XML을 파싱한다."""
    if isinstance(raw_text, bytes):
        if raw_text.startswith((b"\xff\xfe", b"\xfe\xff")):
            raw_text = raw_text.decode("utf-16", errors="replace")
        else:
            raw_text = raw_text.decode("utf-8", errors="replace")
    if "\x00" in raw_text:
        raise DataError("SECURITY", "XML에 허용되지 않는 NUL 바이트가 포함되어 있습니다", source)
    raw_text = raw_text.lstrip("\ufeff")
    if XML_FORBIDDEN_RE.search(raw_text):
        raise DataError("SECURITY", "XML에 허용되지 않는 DTD/ENTITY 선언이 포함되어 있습니다", source)
    try:
        return ET.fromstring(raw_text)
    except ET.ParseError as error:
        raise DataError("PARSE", "XML 파싱 실패: {}".format(error), source)


# --------------------------------------------------------------------------
# 주간 기간 및 캘린더 판별
# --------------------------------------------------------------------------


def default_as_of_date(now_kst=None, include_current_week=False):
    """--as-of 미지정 시 KST 시각 기준으로 미마감 금·토 새벽 주간 오판을 방지한다."""
    now = now_kst or datetime.now(KST)
    if include_current_week:
        return now.date()
    if now.weekday() == 4:
        return now.date() - timedelta(days=1)
    if now.weekday() == 5 and now.hour < 7:
        return now.date() - timedelta(days=2)
    return now.date()


def resolve_week_window(as_of, include_current_week=False):
    """기준일(as_of)로 대상 주간(월~금), cutoff, lookback, 차주 일정을 계산한다."""
    if as_of.weekday() >= 4 or include_current_week:
        week_start = as_of - timedelta(days=as_of.weekday())
    else:
        week_start = as_of - timedelta(days=as_of.weekday() + 7)
    week_end_calendar = week_start + timedelta(days=4)
    cutoff = min(as_of, week_end_calendar)
    lookback_start = week_start - timedelta(days=14)
    next_start = week_start + timedelta(days=7)
    next_end = week_start + timedelta(days=11)

    if week_start.year == cutoff.year:
        title_range = "{}.{:02d}.{:02d}~{:02d}.{:02d}".format(
            week_start.year, week_start.month, week_start.day, cutoff.month, cutoff.day
        )
    else:
        title_range = "{}.{:02d}.{:02d}~{}.{:02d}.{:02d}".format(
            week_start.year,
            week_start.month,
            week_start.day,
            cutoff.year,
            cutoff.month,
            cutoff.day,
        )

    return {
        "as_of": as_of.isoformat(),
        "cutoff": cutoff.isoformat(),
        "week_start": week_start.isoformat(),
        "week_end_calendar": week_end_calendar.isoformat(),
        "lookback_start": lookback_start.isoformat(),
        "title_range": title_range,
        "next_week_start": next_start.isoformat(),
        "next_week_end": next_end.isoformat(),
        "next_week_label": "{}/{}~{}/{}".format(
            next_start.month, next_start.day, next_end.month, next_end.day
        ),
    }


def pick_week_pair(rows, week_start_iso, cutoff_iso):
    """cutoff 이하 관측치에서 해당 주 마지막 완료일(week_end)과 직전 주 마지막 완료일(prev_week_end)을 독립 판별한다."""
    eligible = sorted(
        (row for row in rows if row["date"] <= cutoff_iso),
        key=lambda row: row["date"],
    )
    curr_candidates = [row for row in eligible if row["date"] >= week_start_iso]
    prev_candidates = [row for row in eligible if row["date"] < week_start_iso]
    curr = curr_candidates[-1] if curr_candidates else None
    prev = prev_candidates[-1] if prev_candidates else None
    return curr, prev


def _months_in_range(start_iso, end_iso):
    cur = date.fromisoformat(start_iso).replace(day=1)
    end = date.fromisoformat(end_iso).replace(day=1)
    months = []
    while cur <= end:
        months.append("{:04d}{:02d}".format(cur.year, cur.month))
        if cur.month == 12:
            cur = cur.replace(year=cur.year + 1, month=1)
        else:
            cur = cur.replace(month=cur.month + 1)
    return months


def _split_date_windows(start_iso, end_iso, max_days=10):
    cur = date.fromisoformat(start_iso)
    end = date.fromisoformat(end_iso)
    windows = []
    while cur <= end:
        chunk_end = min(end, cur + timedelta(days=max_days - 1))
        windows.append((cur.strftime("%Y%m%d"), chunk_end.strftime("%Y%m%d")))
        cur = chunk_end + timedelta(days=1)
    return windows


# --------------------------------------------------------------------------
# 원천 파서
# --------------------------------------------------------------------------


def _to_float(raw):
    cell = str(raw or "").strip()
    if not cell or cell in {".", "N/A", "NA", "null", "None"}:
        return None
    try:
        val = float(cell.replace(",", ""))
    except ValueError:
        return None
    return val if math.isfinite(val) else None


def _valid_iso_date(raw):
    text = str(raw or "").strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", text):
        return None
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError:
        return None


def _parse_us_date(raw):
    return datetime.strptime(str(raw or "").strip(), "%m/%d/%Y").date().isoformat()


def parse_treasury_xml(raw_text):
    """U.S. Treasury 월별 XML -> [{date, y2, y10}] (2Y·10Y 모두 존재하는 완전 행만)."""
    root = parse_safe_xml(raw_text, "us-treasury")
    records = []
    for entry in root.findall(".//atom:entry", XML_NS):
        props = entry.find(".//m:properties", XML_NS)
        if props is None:
            continue
        raw_date = (props.findtext("d:NEW_DATE", default="", namespaces=XML_NS) or "").strip()
        iso = _valid_iso_date(raw_date[:10])
        if not iso:
            continue
        y2 = _to_float(props.findtext("d:BC_2YEAR", default="", namespaces=XML_NS))
        y10 = _to_float(props.findtext("d:BC_10YEAR", default="", namespaces=XML_NS))
        if y2 is not None and y10 is not None:
            records.append({"date": iso, "y2": y2, "y10": y10})
    records.sort(key=lambda row: row["date"])
    return records


def _csv_rows(text, source, dict_mode=False):
    """NUL 바이트 차단·BOM 제거·csv.Error 격리를 공통 처리해 CSV 행을 읽는다."""
    if "\x00" in text:
        raise DataError("SECURITY", "CSV에 허용되지 않는 NUL 바이트가 포함되어 있습니다", source)
    cleaned = text.lstrip("\ufeff")
    try:
        if dict_mode:
            reader = csv.DictReader(io.StringIO(cleaned))
            return reader.fieldnames, list(reader)
        return list(csv.reader(io.StringIO(cleaned)))
    except csv.Error as error:
        raise DataError("PARSE", "CSV 파싱 실패: {}".format(error), source)


def parse_treasury_csv(text):
    """U.S. Treasury 연별 CSV -> [{date, y2, y10}] (2Y·10Y 모두 존재하는 완전 행만)."""
    raw_rows = _csv_rows(text, "us-treasury", dict_mode=False)
    if not raw_rows:
        raise DataError("PARSE", "재무부 CSV가 비어 있습니다", "us-treasury")
    header = [col.strip() for col in raw_rows[0]]
    idx = {name: pos for pos, name in enumerate(header)}
    for col in ("Date", "2 Yr", "10 Yr"):
        if col not in idx:
            raise DataError("PARSE", "재무부 CSV에 '{}' 컬럼이 없습니다".format(col), "us-treasury")
    records = []
    for row in raw_rows[1:]:
        if not row or idx["Date"] >= len(row):
            continue
        try:
            iso = _parse_us_date(row[idx["Date"]])
        except ValueError:
            continue
        y2 = _to_float(row[idx["2 Yr"]]) if idx["2 Yr"] < len(row) else None
        y10 = _to_float(row[idx["10 Yr"]]) if idx["10 Yr"] < len(row) else None
        if y2 is not None and y10 is not None:
            records.append({"date": iso, "y2": y2, "y10": y10})
    if not records:
        raise DataError("EMPTY", "재무부 CSV에 유효한 행이 없습니다", "us-treasury")
    records.sort(key=lambda row: row["date"])
    return records


def parse_cboe_csv(text):
    """Cboe VIX History CSV -> [{date, value}]."""
    fieldnames, raw_rows = _csv_rows(text, "cboe-vix", dict_mode=True)
    if not fieldnames or not {"DATE", "CLOSE"}.issubset(
        {str(name).strip().upper() for name in fieldnames if name is not None}
    ):
        raise DataError("PARSE", "Cboe VIX CSV 필수 컬럼이 없습니다", "cboe-vix")
    rows = []
    for raw in raw_rows:
        norm = {str(k).strip().upper(): v for k, v in raw.items() if k is not None}
        try:
            obs = _parse_us_date(norm.get("DATE") or "")
        except ValueError:
            continue
        val = _to_float(norm.get("CLOSE") or "")
        if val is not None:
            rows.append({"date": obs, "value": val})
    if not rows:
        raise DataError("EMPTY", "Cboe VIX CSV에 유효한 행이 없습니다", "cboe-vix")
    rows.sort(key=lambda row: row["date"])
    return rows


def extract_fred_csv_text(raw):
    """FRED 일반 CSV 또는 ZIP 응답에서 8 MiB 상한을 지켜 첫 번째 CSV 텍스트를 꺼낸다."""
    if not raw.startswith(b"PK\x03\x04"):
        return raw.decode("utf-8", errors="replace")
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            for info in sorted(archive.infolist(), key=lambda item: item.filename):
                if not info.filename.lower().endswith(".csv"):
                    continue
                if info.file_size > MAX_RESPONSE_BYTES:
                    raise DataError("LIMIT", "FRED ZIP 압축 해제 크기가 8 MiB를 초과했습니다", "fred")
                chunks = []
                total = 0
                with archive.open(info, "r") as stream:
                    while True:
                        chunk = stream.read(min(64 * 1024, MAX_RESPONSE_BYTES - total + 1))
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > MAX_RESPONSE_BYTES:
                            raise DataError(
                                "LIMIT", "FRED ZIP 압축 해제 크기가 8 MiB를 초과했습니다", "fred"
                            )
                        chunks.append(chunk)
                return b"".join(chunks).decode("utf-8", errors="replace")
    except DataError:
        raise
    except (zipfile.BadZipFile, zlib.error, RuntimeError, OSError):
        raise DataError("PARSE", "FRED ZIP 응답을 해석하지 못했습니다", "fred")
    raise DataError("PARSE", "FRED ZIP 응답에 CSV가 없습니다", "fred")


def parse_fred_series_csv(text, series_id):
    """FRED 단일 시리즈 CSV -> [{date, value}]."""
    raw_rows = _csv_rows(text, "fred", dict_mode=False)
    if not raw_rows:
        raise DataError("PARSE", "FRED CSV가 비어 있습니다", "fred")
    header = [col.strip() for col in raw_rows[0]]
    if len(header) < 2 or header[0] != "observation_date":
        raise DataError("PARSE", "FRED CSV 헤더가 observation_date로 시작하지 않습니다", "fred")
    if series_id not in header:
        raise DataError("PARSE", "FRED CSV에 '{}' 컬럼이 없습니다".format(series_id), "fred")
    col_idx = header.index(series_id)
    rows = []
    for row in raw_rows[1:]:
        if not row or col_idx >= len(row):
            continue
        day = _valid_iso_date(row[0])
        if not day:
            continue
        val = _to_float(row[col_idx])
        if val is not None:
            rows.append({"date": day, "value": val})
    if not rows:
        raise DataError("EMPTY", "FRED {} 관측치가 없습니다".format(series_id), "fred")
    rows.sort(key=lambda row: row["date"])
    return rows


def parse_ecb_csv(text):
    """ECB EXR CSV -> [{date, eur_usd, usd_jpy}]."""
    fieldnames, raw_rows = _csv_rows(text, "ecb-fx", dict_mode=True)
    if not fieldnames or not {"TIME_PERIOD", "OBS_VALUE", "CURRENCY"}.issubset(
        set(fieldnames)
    ):
        raise DataError("PARSE", "ECB CSV 필수 컬럼이 없습니다", "ecb-fx")
    buckets = {}
    for raw in raw_rows:
        day = _valid_iso_date(raw.get("TIME_PERIOD"))
        ccy = (raw.get("CURRENCY") or "").strip()
        val = _to_float(raw.get("OBS_VALUE"))
        if day and ccy and val is not None:
            buckets.setdefault(day, {})[ccy] = val
    rows = []
    for day in sorted(buckets):
        usd = buckets[day].get("USD")
        jpy = buckets[day].get("JPY")
        if usd is None:
            continue
        rows.append(
            {
                "date": day,
                "eur_usd": usd,
                "usd_jpy": (jpy / usd) if (jpy is not None) else None,
            }
        )
    if not rows:
        raise DataError("EMPTY", "ECB CSV에 유효한 행이 없습니다", "ecb-fx")
    return rows


def parse_ecos_json(text):
    """ECOS JSON -> [{date, value}]. INFO-200은 빈 목록, 비정상 구조·행 잘림은 DataError."""
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as error:
        raise DataError("PARSE", "ECOS JSON 파싱 실패: {}".format(error.msg), "ecos")
    if not isinstance(payload, dict):
        raise DataError("PARSE", "ECOS JSON 루트가 객체가 아닙니다", "ecos")
    if "RESULT" in payload:
        result = payload.get("RESULT")
        if not isinstance(result, dict):
            raise DataError("PARSE", "ECOS RESULT 형식이 올바르지 않습니다", "ecos")
        code = str(result.get("CODE") or "ECOS")
        if code == "INFO-200":
            return []
        raise DataError(code, str(result.get("MESSAGE") or "ECOS 오류"), "ecos")
    block = payload.get("StatisticSearch")
    if not isinstance(block, dict):
        raise DataError("PARSE", "ECOS StatisticSearch 블록이 없습니다", "ecos")
    raw_rows = block.get("row")
    if not isinstance(raw_rows, list):
        raise DataError("PARSE", "ECOS row 목록이 올바르지 않습니다", "ecos")
    total_count = block.get("list_total_count")
    if isinstance(total_count, int) and total_count > len(raw_rows):
        raise DataError(
            "TRUNCATED",
            "ECOS 응답이 잘렸습니다 ({}/{})".format(len(raw_rows), total_count),
            "ecos",
        )
    rows = []
    for raw in raw_rows:
        if not isinstance(raw, dict):
            continue
        compact = str(raw.get("TIME") or "")
        if not re.match(r"^\d{8}$", compact):
            continue
        day = _valid_iso_date("{}-{}-{}".format(compact[:4], compact[4:6], compact[6:]))
        if not day:
            continue
        val = _to_float(raw.get("DATA_VALUE"))
        if val is not None:
            rows.append({"date": day, "value": val})
    rows.sort(key=lambda row: row["date"])
    return rows


# --------------------------------------------------------------------------
# 계산 및 사전 포맷팅 (할루시네이션 차단)
# --------------------------------------------------------------------------


def _clean_zero(value):
    return 0.0 if abs(value) < 1e-12 else value


def format_bp(value, signed=True):
    if value is None:
        return None
    rounded = _clean_zero(round(value, 1))
    if signed:
        if rounded == 0.0:
            return "0.0bp"
        return "{:+.1f}bp".format(rounded)
    return "{:.1f}bp".format(rounded)


def format_pct(value):
    if value is None:
        return None
    rounded = _clean_zero(round(value, 2))
    if rounded == 0.0:
        return "0.00%"
    return "{:+.2f}%".format(rounded)


def format_won_change(value):
    if value is None:
        return None
    rounded = _clean_zero(round(value, 2))
    if rounded == 0.0:
        return "0.00원"
    return "{:+,.2f}원".format(rounded)


def format_value(value, kind):
    if value is None:
        return None
    if kind == "yield":
        return "{:.3f}%".format(value)
    if kind == "fx4":
        return "{:.4f}".format(value)
    if kind == "won":
        return "{:,.2f}원".format(value)
    if kind == "gold":
        return "${:,.2f}/oz".format(value)
    if kind == "wti":
        return "${:,.2f}/bbl".format(value)
    return "{:,.2f}".format(value)


def classify_curve(delta_short_bp, delta_long_bp):
    """단기·장기 bp 변화로 커브 레짐을 자동 판정한다."""
    if delta_short_bp is None or delta_long_bp is None:
        return None
    d_spread = delta_long_bp - delta_short_bp
    if abs(d_spread) < CURVE_EPSILON_BP:
        return "unchanged"
    slope = "steepening" if d_spread > 0 else "flattening"
    tone = "bear" if (delta_short_bp + delta_long_bp) >= 0 else "bull"
    return "{} {}".format(tone, slope)


def _error_item(label, section, source, error):
    return {
        "status": "error",
        "label": label,
        "section": section,
        "value": None,
        "value_formatted": None,
        "prev_value": None,
        "prev_value_formatted": None,
        "change": None,
        "change_formatted": None,
        "week_end": None,
        "prev_week_end": None,
        "source": source,
        "error": {"code": error.code, "message": error.message},
    }


def _stale_item(label, section, source, latest_observed, expected_week_end):
    return {
        "status": "stale",
        "label": label,
        "section": section,
        "value": None,
        "value_formatted": None,
        "prev_value": None,
        "prev_value_formatted": None,
        "change": None,
        "change_formatted": None,
        "week_end": latest_observed,
        "prev_week_end": None,
        "expected_week_end": expected_week_end,
        "source": source,
        "note": "최신 관측일({})이 목표 주간 종료일({})보다 이전입니다".format(
            latest_observed, expected_week_end
        ),
    }


def _missing_item(label, section):
    return {
        "status": "missing",
        "label": label,
        "section": section,
        "value": None,
        "value_formatted": None,
        "prev_value": None,
        "prev_value_formatted": None,
        "change": None,
        "change_formatted": None,
        "week_end": None,
        "prev_week_end": None,
        "source": None,
        "note": "공식 무인증 정적 원천 없음 — lookup/browser로 보강",
    }


def build_asset_entry(label, section, source, curr_row, prev_row, kind, value_key="value", basis=None):
    """원자료 curr/prev 행으로부터 사전 포맷된 자산 항목을 만든다."""
    if not curr_row or curr_row.get(value_key) is None:
        return _error_item(
            label, section, source, DataError("EMPTY", "해당 주간 관측치가 없습니다", source)
        )
    curr_val = curr_row[value_key]
    prev_val = prev_row.get(value_key) if prev_row else None
    entry = {
        "status": "ok",
        "label": label,
        "section": section,
        "value": round(curr_val, 4 if kind == "fx4" else (3 if kind == "yield" else 2)),
        "value_formatted": format_value(curr_val, kind),
        "prev_value": (
            round(prev_val, 4 if kind == "fx4" else (3 if kind == "yield" else 2))
            if prev_val is not None
            else None
        ),
        "prev_value_formatted": format_value(prev_val, kind),
        "week_end": curr_row["date"],
        "prev_week_end": prev_row["date"] if prev_row and prev_val is not None else None,
        "source": source,
    }
    if basis:
        entry["basis"] = basis

    if prev_val is None:
        entry["status"] = "partial"
        entry["change"] = None
        entry["change_formatted"] = None
        entry["note"] = "직전 주 비교 관측치가 없어 주간 변화를 계산할 수 없습니다 — lookup/browser로 보강"
    elif kind == "yield":
        delta_bp = (curr_val - prev_val) * 100.0
        entry["change"] = _clean_zero(round(delta_bp, 1))
        entry["change_unit"] = "bp"
        entry["change_formatted"] = format_bp(delta_bp, signed=True)
    elif kind == "won":
        delta_won = curr_val - prev_val
        pct = ((curr_val - prev_val) / prev_val * 100.0) if prev_val > 0 else None
        entry["change"] = _clean_zero(round(delta_won, 2))
        entry["change_unit"] = "KRW"
        entry["change_formatted"] = format_won_change(delta_won)
        entry["change_pct"] = _clean_zero(round(pct, 2)) if pct is not None else None
        entry["change_pct_formatted"] = format_pct(pct)
    else:
        pct = ((curr_val - prev_val) / prev_val * 100.0) if prev_val > 0 else None
        entry["change"] = _clean_zero(round(pct, 2)) if pct is not None else None
        entry["change_unit"] = "%"
        entry["change_formatted"] = format_pct(pct)
        if pct is None:
            entry["status"] = "partial"
            entry["note"] = "직전 주 값이 0 이하라 등락률을 계산할 수 없습니다 — lookup/browser로 보강"
    return entry


def build_spread_entry(
    label,
    section,
    source,
    short_curr,
    short_prev,
    long_curr,
    long_prev,
    short_curr_date=None,
    long_curr_date=None,
    short_prev_date=None,
    long_prev_date=None,
    error=None,
):
    """동일 관측일 단기·장기 원자료로 장단기 스프레드·주간 변화·커브 레짐을 계산한다."""
    if None in (short_curr, long_curr):
        payload = {
            "status": "error",
            "label": label,
            "section": section,
            "spread_bp": None,
            "spread_formatted": None,
            "prev_spread_bp": None,
            "prev_spread_formatted": None,
            "change_bp": None,
            "change_formatted": None,
            "regime": None,
            "source": source,
        }
        if error is not None:
            payload["error"] = error
        return payload

    if short_curr_date and long_curr_date and short_curr_date != long_curr_date:
        return {
            "status": "error",
            "label": label,
            "section": section,
            "spread_bp": None,
            "spread_formatted": None,
            "prev_spread_bp": None,
            "prev_spread_formatted": None,
            "change_bp": None,
            "change_formatted": None,
            "regime": None,
            "source": source,
            "error": {
                "code": "DATE_MISMATCH",
                "message": "단기({})와 장기({}) 관측일이 달라 스프레드를 계산하지 않았습니다".format(
                    short_curr_date, long_curr_date
                ),
            },
        }

    spread_bp = (long_curr - short_curr) * 100.0
    prev_dates_ok = (
        not (short_prev_date and long_prev_date) or short_prev_date == long_prev_date
    )
    prev_spread_bp = (
        (long_prev - short_prev) * 100.0
        if (None not in (short_prev, long_prev) and prev_dates_ok)
        else None
    )
    delta_spread = (spread_bp - prev_spread_bp) if prev_spread_bp is not None else None
    delta_short = (short_curr - short_prev) * 100.0 if prev_spread_bp is not None else None
    delta_long = (long_curr - long_prev) * 100.0 if prev_spread_bp is not None else None
    status = "ok" if prev_spread_bp is not None else "partial"
    result = {
        "status": status,
        "label": label,
        "section": section,
        "spread_bp": _clean_zero(round(spread_bp, 1)),
        "spread_formatted": format_bp(spread_bp, signed=False),
        "prev_spread_bp": _clean_zero(round(prev_spread_bp, 1)) if prev_spread_bp is not None else None,
        "prev_spread_formatted": format_bp(prev_spread_bp, signed=False),
        "change_bp": _clean_zero(round(delta_spread, 1)) if delta_spread is not None else None,
        "change_formatted": format_bp(delta_spread, signed=True),
        "regime": classify_curve(delta_short, delta_long),
        "source": source,
    }
    if short_curr_date:
        result["week_end"] = short_curr_date
    if status == "partial":
        result["note"] = "직전 주 동일 관측일 금리가 없어 스프레드 변화를 계산할 수 없습니다"
    return result


# --------------------------------------------------------------------------
# 원천 수집 오케스트레이션
# --------------------------------------------------------------------------


def _latest_date_at_or_before(rows_by_date, cutoff):
    eligible = [day for day in rows_by_date if day <= cutoff]
    return max(eligible) if eligible else None


def fetch_us_treasury(lookback_start, cutoff, timeout):
    """월별 XML 우선 수집 후 누락/실패 시 연별 CSV로 폴백한다."""
    months = _months_in_range(lookback_start, cutoff)
    last_month_prefix = "{}-{}".format(months[-1][:4], months[-1][4:])
    merged = {}
    xml_error = None
    try:
        for yyyymm in months:
            url = TREASURY_XML_URL.format(yyyymm=yyyymm)
            raw = fetch_with_retry(url, "us-treasury", timeout=timeout)
            for row in parse_treasury_xml(raw):
                merged[row["date"]] = row
        has_last_month = any(day.startswith(last_month_prefix) for day in merged)
        if merged and has_last_month:
            return [merged[day] for day in sorted(merged)], "U.S. Treasury XML"
        if merged and not has_last_month:
            xml_error = DataError(
                "EMPTY",
                "미국채 XML에 대상 월({}) 관측치가 없습니다".format(last_month_prefix),
                "us-treasury",
            )
    except DataError as error:
        if error.code in {"SECURITY", "LIMIT"}:
            raise
        xml_error = error

    years = sorted({int(lookback_start[:4]), int(cutoff[:4])})
    csv_merged = {}
    csv_error = None
    csv_empty_error = None
    for idx, year in enumerate(years):
        url = TREASURY_CSV_URL.format(year=year)
        try:
            raw = fetch_with_retry(url, "us-treasury", timeout=timeout)
            for row in parse_treasury_csv(raw.decode("utf-8", errors="replace")):
                csv_merged[row["date"]] = row
        except DataError as error:
            if error.code in {"SECURITY", "LIMIT"}:
                raise
            if error.code == "EMPTY":
                csv_empty_error = error
                continue
            if (
                error.code == "HTTP"
                and idx == len(years) - 1
                and len(years) > 1
                and "HTTP 404" in error.message
                and (csv_merged or merged)
            ):
                csv_empty_error = error
                continue
            csv_error = error
            break

    xml_latest = _latest_date_at_or_before(merged, cutoff)
    csv_latest = _latest_date_at_or_before(csv_merged, cutoff)
    if csv_merged and (
        not merged or (csv_latest and (not xml_latest or csv_latest > xml_latest))
    ):
        return [csv_merged[day] for day in sorted(csv_merged)], "U.S. Treasury CSV"
    if merged:
        return [merged[day] for day in sorted(merged)], "U.S. Treasury XML"
    raise xml_error or csv_error or csv_empty_error or DataError(
        "EMPTY", "미국채 관측치가 없습니다", "us-treasury"
    )


def fetch_ecos_series(stat_code, item_code, lookback_start, cutoff, timeout):
    """ECOS sample 키 10행 제한을 지키기 위해 10달력일 청크로 분할 수집한다."""
    raw_key = (os.environ.get("KSKILL_BOK_ECOS_API_KEY") or "").strip()
    api_key = urllib.parse.quote(raw_key, safe="") if raw_key else "sample"
    merged = {}
    for start_ymd, end_ymd in _split_date_windows(lookback_start, cutoff, max_days=10):
        url = ECOS_URL.format(
            api_key=api_key,
            stat_code=stat_code,
            start=start_ymd,
            end=end_ymd,
            item_code=item_code,
        )
        raw = fetch_with_retry(url, "ecos", timeout=timeout, attempts=FETCH_ATTEMPTS)
        for row in parse_ecos_json(raw.decode("utf-8", errors="replace")):
            merged[row["date"]] = row
    if not merged:
        raise DataError("EMPTY", "ECOS {}/{} 관측치가 없습니다".format(stat_code, item_code), "ecos")
    return [merged[day] for day in sorted(merged)]


def _record_failure(failures, section, error):
    failures.append(
        {"section": section, "source": error.source, "code": error.code, "message": error.message}
    )


def _pick_calendar_anchor(candidates):
    """우선순위 목록 [(anchor_name, curr_row, prev_row), ...]에서 가장 최신 관측일을 앵커로 고른다."""
    best = None
    best_date = ""
    for anchor_name, curr, prev in candidates:
        if curr and curr["date"] > best_date:
            best_date = curr["date"]
            best = (anchor_name, curr, prev)
    if best is None:
        return {"week_end": None, "prev_week_end": None, "anchor": None}
    anchor_name, curr, prev = best
    return {
        "week_end": curr["date"],
        "prev_week_end": prev["date"] if prev else None,
        "anchor": anchor_name,
    }


def _stale_us_treasury_spread(source, message):
    return build_spread_entry(
        "미국 2Y-10Y",
        "rates",
        source,
        None,
        None,
        None,
        None,
        error={"code": "STALE", "message": message},
    )


def build_weekly_snapshot(as_of, timeout=DEFAULT_TIMEOUT, include_current_week=False):
    """모든 공식 원천을 독립 수집해 주간 정량 스냅샷 JSON을 조립한다."""
    period = resolve_week_window(as_of, include_current_week=include_current_week)
    week_start = period["week_start"]
    cutoff = period["cutoff"]
    lookback_start = period["lookback_start"]

    assets = {}
    spreads = {}
    failures = []
    calendars = {
        "us": {"week_end": None, "prev_week_end": None, "anchor": None},
        "kr": {"week_end": None, "prev_week_end": None, "anchor": None},
    }

    # 1. Cboe VIX
    vix_pair = None
    vix_error = None
    try:
        raw = fetch_with_retry(CBOE_VIX_URL, "cboe-vix", timeout=timeout)
        vix_rows = parse_cboe_csv(raw.decode("utf-8", errors="replace"))
        vix_pair = pick_week_pair(vix_rows, week_start, cutoff)
    except DataError as error:
        _record_failure(failures, "equity", error)
        vix_error = error

    # 2. U.S. Treasury 2Y / 10Y
    ust_pair = None
    ust_source = "U.S. Treasury"
    ust_error = None
    try:
        ust_rows, ust_source = fetch_us_treasury(lookback_start, cutoff, timeout)
        ust_pair = pick_week_pair(ust_rows, week_start, cutoff)
    except DataError as error:
        _record_failure(failures, "rates", error)
        ust_error = error

    # 3. FRED 미국 주가지수 및 WTI
    fred_specs = (
        ("dow", "다우존스", "equity", "DJIA", "num"),
        ("sp500", "S&P500", "equity", "SP500", "num"),
        ("nasdaq", "나스닥종합", "equity", "NASDAQCOM", "num"),
        ("wti", "WTI 선물", "fx_commodity", "DCOILWTICO", "wti"),
    )
    fred_results = {}
    for key, label, section, series_id, kind in fred_specs:
        url = FRED_URL.format(series_id=series_id, start=lookback_start)
        try:
            raw = fetch_with_retry(url, "fred", timeout=timeout)
            rows = parse_fred_series_csv(extract_fred_csv_text(raw), series_id)
            fred_results[key] = (pick_week_pair(rows, week_start, cutoff), None)
        except DataError as error:
            _record_failure(failures, section, error)
            fred_results[key] = (None, error)

    # 미국 캘린더 앵커 확정 (주식·채권 중 최신 관측일 기준, 동률 시 Cboe VIX 우선)
    us_anchor_candidates = [
        ("cboe-vix", *(vix_pair or (None, None))),
        ("fred-sp500", *(fred_results["sp500"][0] or (None, None))),
        ("fred-dow", *(fred_results["dow"][0] or (None, None))),
        ("fred-nasdaq", *(fred_results["nasdaq"][0] or (None, None))),
        ("us-treasury", *(ust_pair or (None, None))),
    ]
    calendars["us"] = _pick_calendar_anchor(us_anchor_candidates)
    us_target = calendars["us"]["week_end"]

    if vix_error is not None:
        assets["vix"] = _error_item("VIX", "equity", "Cboe", vix_error)
    else:
        curr, prev = vix_pair
        if curr and us_target and curr["date"] < us_target:
            assets["vix"] = _stale_item("VIX", "equity", "Cboe", curr["date"], us_target)
        else:
            assets["vix"] = build_asset_entry("VIX", "equity", "Cboe", curr, prev, "num")

    if ust_error is not None:
        assets["us_2y"] = _error_item("미국 2년물", "rates", "U.S. Treasury", ust_error)
        assets["us_10y"] = _error_item("미국 10년물", "rates", "U.S. Treasury", ust_error)
        spreads["us_2s10s"] = build_spread_entry(
            "미국 2Y-10Y",
            "rates",
            "U.S. Treasury",
            None,
            None,
            None,
            None,
            error={"code": ust_error.code, "message": ust_error.message},
        )
    else:
        curr, prev = ust_pair
        if curr and us_target and curr["date"] < us_target:
            assets["us_2y"] = _stale_item("미국 2년물", "rates", ust_source, curr["date"], us_target)
            assets["us_10y"] = _stale_item("미국 10년물", "rates", ust_source, curr["date"], us_target)
            spreads["us_2s10s"] = _stale_us_treasury_spread(
                ust_source,
                "미국채 관측일({})이 미국 기준일({})보다 이전입니다(발표 지연 또는 채권시장 단독 휴장)".format(
                    curr["date"], us_target
                ),
            )
        else:
            assets["us_2y"] = build_asset_entry("미국 2년물", "rates", ust_source, curr, prev, "yield", "y2")
            assets["us_10y"] = build_asset_entry("미국 10년물", "rates", ust_source, curr, prev, "yield", "y10")
            spreads["us_2s10s"] = build_spread_entry(
                "미국 2Y-10Y",
                "rates",
                ust_source,
                curr["y2"] if curr else None,
                prev["y2"] if prev else None,
                curr["y10"] if curr else None,
                prev["y10"] if prev else None,
                short_curr_date=curr["date"] if curr else None,
                long_curr_date=curr["date"] if curr else None,
                short_prev_date=prev["date"] if prev else None,
                long_prev_date=prev["date"] if prev else None,
            )

    for key, label, section, _series_id, kind in fred_specs:
        pair, error = fred_results[key]
        if error is not None:
            assets[key] = _error_item(label, section, "FRED", error)
            continue
        curr, prev = pair
        if curr and us_target and curr["date"] < us_target:
            assets[key] = _stale_item(label, section, "FRED", curr["date"], us_target)
        else:
            assets[key] = build_asset_entry(label, section, "FRED", curr, prev, kind)

    # 4. ECB 주요 환율 (EUR/USD, USD/JPY — 통화별 유효 행 분리 + 유럽 단독 휴장 등 지연 시 stale 격리)
    try:
        ecb_url = ECB_FX_URL.format(start=lookback_start, end=cutoff)
        raw = fetch_with_retry(ecb_url, "ecb-fx", timeout=timeout)
        ecb_rows = parse_ecb_csv(raw.decode("utf-8", errors="replace"))
        for key, label, kind in (("usd_jpy", "달러-엔", "num"), ("eur_usd", "유로-달러", "fx4")):
            filtered = [row for row in ecb_rows if row.get(key) is not None]
            curr, prev = pick_week_pair(filtered, week_start, cutoff)
            if curr and us_target and curr["date"] < us_target:
                assets[key] = _stale_item(label, "fx_commodity", "ECB", curr["date"], us_target)
            else:
                assets[key] = build_asset_entry(
                    label, "fx_commodity", "ECB", curr, prev, kind, key, basis="ECB reference rate"
                )
    except DataError as error:
        _record_failure(failures, "fx_commodity", error)
        assets["usd_jpy"] = _error_item("달러-엔", "fx_commodity", "ECB", error)
        assets["eur_usd"] = _error_item("유로-달러", "fx_commodity", "ECB", error)

    # 5. 한국은행 ECOS (코스피·코스닥·달러-원 15:30 종가·국고채 3Y/10Y)
    ecos_specs = (
        ("kospi", "코스피", "korea", "802Y001", "0001000", "num", None),
        ("kosdaq", "코스닥", "korea", "802Y001", "0089000", "num", None),
        ("usd_krw", "달러-원", "korea", "731Y003", "0000003", "won", "서울 15:30 종가"),
        ("kr_3y", "국고채 3년물", "korea", "817Y002", "010200000", "yield", None),
        ("kr_10y", "국고채 10년물", "korea", "817Y002", "010210000", "yield", None),
    )
    ecos_results = {}
    for key, _label, section, stat_code, item_code, _kind, _basis in ecos_specs:
        try:
            rows = fetch_ecos_series(stat_code, item_code, lookback_start, cutoff, timeout)
            ecos_results[key] = (pick_week_pair(rows, week_start, cutoff), None)
        except DataError as error:
            _record_failure(failures, section, error)
            ecos_results[key] = (None, error)

    kr_anchor_candidates = [
        ("ecos-{}".format(key), *(ecos_results[key][0] or (None, None)))
        for key, *_rest in ecos_specs
    ]
    calendars["kr"] = _pick_calendar_anchor(kr_anchor_candidates)
    kr_target = calendars["kr"]["week_end"]

    kr_raw_yields = {}
    for key, label, section, _stat_code, _item_code, kind, basis in ecos_specs:
        pair, error = ecos_results[key]
        if error is not None:
            assets[key] = _error_item(label, section, "한국은행 ECOS", error)
            if key in {"kr_3y", "kr_10y"}:
                kr_raw_yields[key] = (None, None, None, None)
            continue
        curr, prev = pair
        if curr and kr_target and curr["date"] < kr_target:
            assets[key] = _stale_item(label, section, "한국은행 ECOS", curr["date"], kr_target)
            if key in {"kr_3y", "kr_10y"}:
                kr_raw_yields[key] = (None, None, curr["date"], prev["date"] if prev else None)
        else:
            assets[key] = build_asset_entry(label, section, "한국은행 ECOS", curr, prev, kind, basis=basis)
            if key in {"kr_3y", "kr_10y"}:
                kr_raw_yields[key] = (
                    curr["value"] if curr else None,
                    prev["value"] if prev else None,
                    curr["date"] if curr else None,
                    prev["date"] if prev else None,
                )

    kr3_curr, kr3_prev, kr3_curr_date, kr3_prev_date = kr_raw_yields.get("kr_3y", (None, None, None, None))
    kr10_curr, kr10_prev, kr10_curr_date, kr10_prev_date = kr_raw_yields.get(
        "kr_10y", (None, None, None, None)
    )
    spreads["kr_3s10s"] = build_spread_entry(
        "국고 3Y-10Y",
        "korea",
        "한국은행 ECOS",
        kr3_curr,
        kr3_prev,
        kr10_curr,
        kr10_prev,
        short_curr_date=kr3_curr_date,
        long_curr_date=kr10_curr_date,
        short_prev_date=kr3_prev_date,
        long_prev_date=kr10_prev_date,
    )

    # 6. 공식 무인증 정적 원천 미제공 항목 (Step 2 lookup/browser 보강 대상)
    assets["sox"] = _missing_item("필라델피아 반도체", "equity")
    assets["dxy"] = _missing_item("달러인덱스(DXY)", "fx_commodity")
    assets["gold_spot"] = _missing_item("금 현물", "fx_commodity")

    return {
        "version": 1,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "period": period,
        "calendars": calendars,
        "assets": assets,
        "spreads": spreads,
        "failures": failures,
    }


# --------------------------------------------------------------------------
# CLI 진입점
# --------------------------------------------------------------------------


def build_parser():
    parser = argparse.ArgumentParser(
        prog="weekly_market_data.py",
        description="매크로 주간 브리핑용 공개 시장 데이터 단발 스냅샷 helper",
    )
    parser.add_argument(
        "--as-of",
        "--briefing-date",
        dest="as_of",
        default=None,
        help="서울 기준일 YYYY-MM-DD (미지정 시 KST 오늘)",
    )
    parser.add_argument(
        "--include-current-week",
        action="store_true",
        help="월~목 실행 시 직전 완료 주간 대신 진행 중인 이번 주를 대상으로 조회",
    )
    parser.add_argument(
        "--timeout", type=float, default=DEFAULT_TIMEOUT, help="HTTP 타임아웃(초)"
    )
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": {
                        "code": "USAGE",
                        "message": "--timeout은 0보다 큰 유한한 숫자여야 합니다",
                        "source": "cli",
                    },
                },
                ensure_ascii=False,
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2
    try:
        as_of = (
            date.fromisoformat(args.as_of)
            if args.as_of
            else default_as_of_date(include_current_week=args.include_current_week)
        )
    except ValueError as error:
        print(
            json.dumps(
                {"ok": False, "error": {"code": "USAGE", "message": str(error), "source": "cli"}},
                ensure_ascii=False,
                indent=2,
            ),
            file=sys.stderr,
        )
        return 2

    snapshot = build_weekly_snapshot(
        as_of=as_of,
        timeout=args.timeout,
        include_current_week=args.include_current_week,
    )
    print(json.dumps(snapshot, ensure_ascii=False, indent=2, allow_nan=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
