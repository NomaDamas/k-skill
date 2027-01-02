#!/usr/bin/env python3
"""Search the public Onnuri merchant snapshot with Python's standard library."""

import argparse
import csv
from datetime import date
from html.parser import HTMLParser
import io
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

PORTAL = "https://www.data.go.kr"
MERCHANT_PAGE = PORTAL + "/data/3060079/fileData.do"
MARKET_PAGE = PORTAL + "/data/15012894/standard.do"
DOWNLOAD_METADATA = "/tcs/dss/selectFileDataDownload.do"
CSV_COLUMNS = (
    "가맹점명", "소속 시장명(또는 상점가)", "시도", "시군구", "주소", "업종",
    "취급품목", "지류형 가맹 여부", "디지털형 가맹 여부",
)
CATEGORIES = ("식당", "카페", "미용", "병의원", "장보기", "기타")
CACHE_MAX_AGE = 7 * 86400
MARKET_COLUMNS = ("MRKT_NM", "RDNMADR", "LNMADR", "LATITUDE", "LONGITUDE", "REFERENCE_DATE")
REGION_SUFFIX = re.compile(r"특별자치[시도]$|특별시$|광역시$|도$")
REGION_ALIASES = {
    "충청북": "충북", "충청남": "충남", "전라북": "전북", "전라남": "전남",
    "경상북": "경북", "경상남": "경남",
}
CATEGORY_RULES = (
    ("병의원", r"병원|의원|치과|한의원|의료기관"),
    ("미용", r"미용실|이발|이용업|미용업|헤어|네일|피부관리"),
    ("카페", r"카페|커피|찻집|디저트|음료점|제과|베이커리"),
    ("식당", r"음식점|식당|한식|양식|중식|일식|분식|국밥|치킨|반찬전문|횟집"),
    ("장보기", r"마트|슈퍼|식료품|농산물|수산물|축산물|청과|정육|반찬|채소|과일|곡물|식품"),
)


class DatasetPage(HTMLParser):
    """Read the date and current download button from the portal's dataset page."""

    def __init__(self):
        super().__init__()
        self.title = ""
        self.detail_ids = set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta" and attrs.get("property") == "og:title":
            self.title = attrs.get("content") or ""
        match = re.search(
            r"fn_fileDataDown\(\s*'3060079'\s*,\s*'(uddi:[0-9a-fA-F-]{36})'",
            attrs.get("onclick") or "",
        )
        if match:
            self.detail_ids.add(match[1])


def snapshot_date(value):
    """Return an ISO date from the provider's filename or an explicit date."""
    match = re.search(r"(\d{4})-?(\d{2})-?(\d{2})(?:\.csv)?$", value.strip())
    if not match:
        raise ValueError("원본 파일 기준일을 확인할 수 없습니다. --data-date YYYY-MM-DD를 지정하세요.")
    return date(*(int(part) for part in match.groups())).isoformat()


def request(url, *, referer, form=None, limit=64 * 1024 * 1024):
    headers = {"User-Agent": "k-skill/onnuri-merchant-search", "Referer": referer}
    body = None
    if form is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
        headers["X-Requested-With"] = "XMLHttpRequest"
        body = urlencode(form).encode()
    with urlopen(Request(url, data=body, headers=headers), timeout=30) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("공공데이터 응답이 허용 크기를 초과했습니다.")
    return data


def parse_csv(data, required):
    for encoding in ("utf-8-sig", "cp949"):
        try:
            content = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ValueError("CSV 인코딩을 해석할 수 없습니다. UTF-8 또는 CP949 파일을 사용하세요.")
    rows = csv.DictReader(io.StringIO(content, newline=""))
    if not set(required).issubset(rows.fieldnames or ()) or not content.strip():
        raise ValueError("공공데이터 CSV 열이 예상 형식과 다릅니다.")
    return rows


def cache_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        tmp = Path(handle.name)
        try:
            handle.write(data)
            handle.close()
            tmp.replace(path)
        finally:
            tmp.unlink(missing_ok=True)


def fresh(path):
    return time.time() - path.stat().st_mtime < CACHE_MAX_AGE


def merchant_data(args):
    if args.merchants_csv:
        path = args.merchants_csv
        return path.read_bytes(), snapshot_date(args.data_date or path.name)

    cached = sorted(args.cache_dir.glob("merchants-????-??-??-FILE_*.csv"))
    if cached and not args.refresh and fresh(cached[-1]):
        path = cached[-1]
        return path.read_bytes(), snapshot_date(path.name[10:20])

    page = DatasetPage()
    page.feed(request(MERCHANT_PAGE, referer=MERCHANT_PAGE, limit=2**21).decode("utf-8"))
    if len(page.detail_ids) != 1:
        raise ValueError("공공데이터포털에서 최신 가맹점 다운로드 버튼을 확인할 수 없습니다.")
    data_date = snapshot_date(page.title)
    payload = json.loads(request(PORTAL + DOWNLOAD_METADATA, referer=MERCHANT_PAGE, form={
        "publicDataPk": "3060079",
        "publicDataDetailPk": next(iter(page.detail_ids)),
        "atchFileId": "",
        "fileDetailSn": "1",
        "publicDataTyCode": "PR0051",
        "url": DOWNLOAD_METADATA,
    }, limit=2**20))
    file_id = str(payload.get("atchFileId", "")) if isinstance(payload, dict) else ""
    sequence = str(payload.get("fileDetailSn", "")) if isinstance(payload, dict) else ""
    if not re.fullmatch(r"FILE_[0-9]+", file_id) or not sequence.isdecimal() or payload.get("status") is not True:
        raise ValueError("공공데이터포털에서 가맹점 CSV 파일을 확인할 수 없습니다.")
    path = args.cache_dir / f"merchants-{data_date}-{file_id}.csv"
    if path.exists():
        data = path.read_bytes()
        if next(parse_csv(data, CSV_COLUMNS), None) is not None:
            path.touch()
            return data, data_date
    query = urlencode({"atchFileId": file_id, "fileDetailSn": sequence, "dataNm": page.title})
    data = request(PORTAL + "/cmm/cmm/fileDownload.do?" + query, referer=MERCHANT_PAGE)
    if next(parse_csv(data, CSV_COLUMNS), None) is None:
        raise ValueError("온누리 가맹점 CSV에 데이터 행이 없습니다.")
    cache_write(path, data)
    return data, data_date


def market_data(args):
    if args.markets_csv:
        columns = ("시장명", "소재지도로명주소", "소재지지번주소", "위도", "경도", "데이터기준일자")
        return [dict(zip(MARKET_COLUMNS, (row[key] for key in columns)))
                for row in parse_csv(args.markets_csv.read_bytes(), columns)]
    path = args.cache_dir / "markets.json"
    if path.exists() and not args.refresh and fresh(path):
        return json.loads(path.read_bytes())
    query = urlencode({
        "publicDataPk": "15012894", "colNmList": MARKET_COLUMNS, "totalCount": 10000,
        "svcTableNm": "tn_pubr_public_trdit_mrkt_svc", "perPage": 10000, "page": 1,
    }, doseq=True)
    data = request(PORTAL + "/download/standard.json?" + query, referer=MARKET_PAGE)
    rows = json.loads(data)
    if not isinstance(rows, list) or not 0 < len(rows) < 10000 or not market_index(rows):
        raise ValueError("전국전통시장표준데이터의 좌표 응답을 확인할 수 없습니다.")
    cache_write(path, data)
    return rows


def compact(value):
    return "".join(value.casefold().split())


def province(value):
    name = REGION_SUFFIX.sub("", value)
    return REGION_ALIASES.get(name, name)


def coordinate(lat, lon):
    return math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180


def market_index(rows):
    index = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        try:
            lat, lon = float(row["LATITUDE"]), float(row["LONGITUDE"])
        except (KeyError, TypeError, ValueError):
            continue
        name = compact(row.get("MRKT_NM") or "")
        if not name or not coordinate(lat, lon) or (lat, lon) == (0, 0):
            continue
        for address in (row.get("RDNMADR"), row.get("LNMADR")):
            parts = (address or "").split()
            if not parts:
                continue
            region = province(parts[0])
            district = parts[1] if len(parts) > 1 and region != "세종" else ""
            locations = index.setdefault((region, district, name), {})
            key = (lat, lon)
            locations[key] = max(locations.get(key, ""), row.get("REFERENCE_DATE") or "")
    return index


def distance_km(lat, lon, market_lat, market_lon):
    lat1, lat2 = map(math.radians, (lat, market_lat))
    a = math.sin((lat2 - lat1) / 2) ** 2
    a += math.cos(lat1) * math.cos(lat2) * math.sin(math.radians(market_lon - lon) / 2) ** 2
    return 6371.0088 * 2 * math.asin(math.sqrt(min(1, a)))


def category(name, industry, items):
    text = compact(name + " " + industry + " " + items)
    if "스터디카페" in text or "독서실" in text:
        return "기타"
    for label, pattern in CATEGORY_RULES:
        if re.search(pattern, text):
            return label
    return "기타"


def search(rows, args, markets):
    matches = []
    seen = set()
    missing_coordinates = 0
    for row in rows:
        if any(row.get(key) is None for key in CSV_COLUMNS):
            continue
        name, market, city, district, address, industry, items, paper, digital = (
            row[key].strip() for key in CSV_COLUMNS
        )
        if not name or not address:
            continue
        digital, paper = digital.upper() == "Y", paper.upper() == "Y"
        if not {"digital": digital, "paper": paper, "any": digital or paper}[args.form]:
            continue
        region_parts = [province(city), *district.split(), *address.split()]
        if args.region:
            region = args.region.split()
            region[0] = province(region[0])
            if not all(compact(part) in compact(" ".join(region_parts)) for part in region):
                continue
        if args.market and compact(args.market) not in compact(market):
            continue
        if args.keyword and not any(compact(args.keyword) in compact(value)
                                    for value in (name, industry, items)):
            continue
        group = category(name, industry, items)
        if args.category and group != args.category:
            continue
        identity = tuple(compact(value) for value in (city, district, market, name, address))
        if identity in seen:
            continue
        seen.add(identity)
        item = {
            "name": name, "market": market, "address": address, "province": city,
            "district": district, "industry": industry, "items": items, "category": group,
            "digital": digital, "paper": paper,
            "kakao_map_search_url": "https://map.kakao.com/link/search/" + quote(f"{name} {address}", safe=""),
        }
        if args.lat is not None:
            local_district = district.split()[0] if district and province(city) != "세종" else ""
            candidates = markets.get((province(city), local_district, compact(market)), {})
            if len(candidates) != 1:
                missing_coordinates += 1
                continue
            (lat, lon), reference_date = next(iter(candidates.items()))
            distance = distance_km(args.lat, args.lon, lat, lon)
            if distance > args.radius_km:
                continue
            item["market_distance_km"] = distance
            item["market_reference_date"] = reference_date
        matches.append(item)

    matches.sort(key=lambda item: (
        item.get("market_distance_km", 0), item["market"], item["name"], item["address"],
    ))
    returned = matches[:args.limit]
    for item in returned:
        if "market_distance_km" in item:
            item["market_distance_km"] = round(item["market_distance_km"], 3)
    return matches, returned, missing_coordinates


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--region", help="예: 서울 종로구")
    parser.add_argument("--market", help="시장 또는 상점가 이름")
    parser.add_argument("--keyword", help="상호, 업종 또는 취급품목")
    parser.add_argument("--category", choices=CATEGORIES)
    parser.add_argument("--form", choices=("digital", "paper", "any"), default="digital")
    parser.add_argument("--lat", type=float)
    parser.add_argument("--lon", type=float)
    parser.add_argument("--radius-km", type=float, default=1)
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--refresh", action="store_true")
    parser.add_argument("--merchants-csv", type=Path)
    parser.add_argument("--markets-csv", type=Path)
    parser.add_argument("--data-date", help="로컬 가맹점 CSV 기준일 (YYYY-MM-DD)")
    config_home = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    parser.add_argument("--cache-dir", type=Path, default=config_home / "k-skill" / "onnuri")
    args = parser.parse_args()
    for key in ("region", "market", "keyword"):
        setattr(args, key, (getattr(args, key) or "").strip())
    if (args.lat is None) != (args.lon is None) or (args.lat is not None and not coordinate(args.lat, args.lon)):
        parser.error("--lat과 --lon에 유효한 좌표를 함께 입력하세요.")
    if not any((args.region, args.market, args.keyword, args.lat is not None)):
        parser.error("--region, --market, --keyword 또는 좌표 중 하나를 입력하세요.")
    if not (0 < args.radius_km <= 50 and 1 <= args.limit <= 100):
        parser.error("--radius-km은 0 초과 50 이하, --limit은 1~100이어야 합니다.")
    if args.data_date and not args.merchants_csv:
        parser.error("--data-date는 --merchants-csv와 함께 사용하세요.")

    try:
        data, data_date = merchant_data(args)
        markets = market_index(market_data(args)) if args.lat is not None else {}
        if args.lat is not None and not markets:
            raise ValueError("시장 좌표를 읽을 수 없습니다.")
        matches, returned, missing = search(parse_csv(data, CSV_COLUMNS), args, markets)
    except (OSError, URLError, ValueError, csv.Error) as exc:
        print(f"온누리 데이터 조회 실패: {exc}", file=sys.stderr)
        return 1

    print(json.dumps({
        "source_url": MERCHANT_PAGE,
        "data_date": data_date,
        "form": args.form,
        "distance_basis": "소속 시장 좌표까지의 직선거리" if args.lat is not None else None,
        "market_source_url": MARKET_PAGE if args.lat is not None else None,
        "radius_km": args.radius_km if args.lat is not None else None,
        "unmatched_market_coordinates": missing,
        "match_count": len(matches),
        "returned_count": len(returned),
        "merchants": returned,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
