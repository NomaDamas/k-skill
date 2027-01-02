#!/usr/bin/env python3
"""Read-only Encar 1-owner used car search & market price analyzer (stdlib only).

Supports domestic, imported, and electric vehicles without external packages or proxy.
Prioritizes preferred colors (흰색, 검은색, 쥐색) and 1-owner (non-rental) listings by default,
and always emits clickable Encar detail URLs (https://fem.encar.com/cars/detail/<Id>).
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from typing import Any, Sequence

API_ENCAR_URL = "https://api.encar.com"
SEARCH_ENDPOINTS = {
    "premium": "/search/car/list/premium",
    "general": "/search/car/list/general",
}
RECORD_OPEN_API_URL = "https://api.encar.com/v1/readside/record/vehicle/{vehicle_id}/open"
CAR_DETAIL_URL = "https://fem.encar.com/cars/detail/"
ENCAR_MAX_LIMIT = 400

DEFAULT_PREFERRED_COLORS: tuple[str, ...] = ("흰색", "검은색", "쥐색")

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
    "Referer": "https://www.encar.com/",
    "Origin": "https://www.encar.com",
}

RECORD_HEADERS = {
    **DEFAULT_HEADERS,
    "Referer": "https://fem.encar.com/",
    "Origin": "https://fem.encar.com",
}

DOMESTIC_MANUFACTURERS = frozenset(
    {
        "현대",
        "제네시스",
        "기아",
        "르노코리아(삼성)",
        "KG모빌리티(쌍용)",
        "쉐보레(GM대우)",
        "기타 제조사",
    }
)

MANUFACTURER_ALIASES: dict[str, str] = {
    # Domestic
    "현대": "현대",
    "현대자동차": "현대",
    "hyundai": "현대",
    "제네시스": "제네시스",
    "genesis": "제네시스",
    "기아": "기아",
    "기아자동차": "기아",
    "kia": "기아",
    "르노": "르노코리아(삼성)",
    "르노삼성": "르노코리아(삼성)",
    "르노코리아": "르노코리아(삼성)",
    "renault": "르노코리아(삼성)",
    "쌍용": "KG모빌리티(쌍용)",
    "kgm": "KG모빌리티(쌍용)",
    "kg모빌리티": "KG모빌리티(쌍용)",
    "쉐보레": "쉐보레(GM대우)",
    "gm대우": "쉐보레(GM대우)",
    "대우": "쉐보레(GM대우)",
    "chevrolet": "쉐보레(GM대우)",
    # Imported & EV
    "테슬라": "테슬라",
    "tesla": "테슬라",
    "bmw": "BMW",
    "벤츠": "벤츠",
    "메르세데스벤츠": "벤츠",
    "메르세데스-벤츠": "벤츠",
    "benz": "벤츠",
    "mercedes": "벤츠",
    "아우디": "아우디",
    "audi": "아우디",
    "볼보": "볼보",
    "volvo": "볼보",
    "포르쉐": "포르쉐",
    "porsche": "포르쉐",
    "폭스바겐": "폭스바겐",
    "vw": "폭스바겐",
    "volkswagen": "폭스바겐",
    "렉서스": "렉서스",
    "lexus": "렉서스",
    "토요타": "토요타",
    "도요타": "토요타",
    "toyota": "토요타",
    "혼다": "혼다",
    "honda": "혼다",
    "미니": "미니",
    "mini": "미니",
    "지프": "지프",
    "jeep": "지프",
    "랜드로버": "랜드로버",
    "landrover": "랜드로버",
    "포드": "포드",
    "ford": "포드",
    "폴스타": "폴스타",
    "polestar": "폴스타",
    "byd": "BYD",
    "비와이디": "BYD",
    "푸조": "푸조",
    "peugeot": "푸조",
}

MODEL_ALIASES: dict[str, str] = {
    "아이오닉 5": "아이오닉5",
    "아이오닉 6": "아이오닉6",
    "모델3": "모델 3",
    "모델y": "모델 Y",
    "모델s": "모델 S",
    "모델x": "모델 X",
    "model 3": "모델 3",
    "model y": "모델 Y",
    "model s": "모델 S",
    "model x": "모델 X",
    "ev6": "EV6",
    "ev9": "EV9",
    "ev3": "EV3",
    "qm6": "QM6",
    "sm6": "SM6",
    "k3": "K3",
    "k5": "K5",
    "k7": "K7",
    "k8": "K8",
    "k9": "K9",
    "g70": "G70",
    "g80": "G80",
    "g90": "G90",
    "gv60": "GV60",
    "gv70": "GV70",
    "gv80": "GV80",
}

FUEL_ALIASES: dict[str, str] = {
    "lpg": "LPG(일반인 구입)",
    "가스": "LPG(일반인 구입)",
    "하이브리드": "가솔린+전기",
    "hev": "가솔린+전기",
    "전기": "전기",
    "전기차": "전기",
    "ev": "전기",
    "가솔린": "가솔린",
    "휘발유": "가솔린",
    "디젤": "디젤",
    "경유": "디젤",
    "수소": "수소",
}

COLOR_ALIASES: dict[str, str] = {
    "흰색": "흰색",
    "화이트": "흰색",
    "white": "흰색",
    "검은색": "검은색",
    "검정": "검은색",
    "검정색": "검은색",
    "블랙": "검은색",
    "black": "검은색",
    "쥐색": "쥐색",
    "그레이": "쥐색",
    "회색": "쥐색",
    "gray": "쥐색",
    "grey": "쥐색",
    "은색": "은색",
    "실버": "은색",
    "silver": "은색",
    "청색": "청색",
    "파란색": "청색",
    "블루": "청색",
    "blue": "청색",
    "진주색": "진주색",
    "빨간색": "빨간색",
    "레드": "빨간색",
    "red": "빨간색",
}

_ACCIDENT_COST_FIELDS = ("insuranceBenefit", "partCost", "laborCost", "paintingCost")
_BLOCK_STATUS_CODES = frozenset({403, 407, 429})

DEFAULT_MILEAGE_BUCKETS: tuple[tuple[str, int, int | None], ...] = (
    ("0~5만km", 0, 50_000),
    ("5~8만km", 50_000, 80_000),
    ("8~12만km", 80_000, 120_000),
    ("12만km+", 120_000, None),
)


class EncarAccessBlockedError(RuntimeError):
    """Raised when Encar signals access blocking or rate limiting (HTTP 403/407/429)."""


class EncarRequestError(RuntimeError):
    """Raised on Encar API HTTP/network/parsing failure."""


def _to_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _to_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(result) or math.isinf(result):
        return None
    return result


def escape_filter_value(value: str) -> str:
    """Escape closing parentheses for Encar query DSL: `)` -> `_)` (idempotent)."""
    return re.sub(r"(?<!_)\)", "_)", value)


def resolve_manufacturer(manufacturer: str) -> str:
    cleaned = manufacturer.strip()
    return MANUFACTURER_ALIASES.get(cleaned.lower(), cleaned)


def resolve_model(model: str) -> str:
    cleaned = model.strip()
    return MODEL_ALIASES.get(cleaned.lower(), cleaned)


def resolve_fuel(fuel: str) -> str:
    cleaned = fuel.strip()
    return FUEL_ALIASES.get(cleaned.lower(), cleaned)


def resolve_colors(colors_arg: str | None) -> list[str] | None:
    """Resolve color input.

    - None -> DEFAULT_PREFERRED_COLORS (흰색, 검은색, 쥐색)
    - 'all' / '전체' / '상관없음' -> None (no color filter)
    - comma-separated string -> normalized color list
    """
    if colors_arg is None:
        return list(DEFAULT_PREFERRED_COLORS)
    cleaned = colors_arg.strip()
    if not cleaned or cleaned.lower() in ("all", "any", "none", "전체", "상관없음"):
        return None
    resolved: list[str] = []
    for raw in cleaned.split(","):
        token = raw.strip()
        if not token:
            continue
        mapped = COLOR_ALIASES.get(token.lower(), token)
        if mapped not in resolved:
            resolved.append(mapped)
    return resolved or None


def infer_car_type(car_type_mode: str, manufacturer: str | None) -> str | None:
    """Return Encar CarType code ('Y' domestic, 'N' imported, or None for all).

    Encar's search DSL requires `CarType` whenever `Manufacturer` is set.
    """
    mode = (car_type_mode or "auto").strip().lower()
    if mode in ("y", "domestic", "국산"):
        return "Y"
    if mode in ("n", "imported", "import", "foreign", "수입", "해외"):
        return "N"
    if mode in ("all", "both", "전체"):
        if manufacturer:
            resolved = resolve_manufacturer(manufacturer)
            return "Y" if resolved in DOMESTIC_MANUFACTURERS else "N"
        return None
    if mode == "auto":
        if not manufacturer:
            return None
        resolved = resolve_manufacturer(manufacturer)
        return "Y" if resolved in DOMESTIC_MANUFACTURERS else "N"
    raise ValueError(f"Unsupported car_type {car_type_mode!r}; expected auto, all, domestic, or imported")


def _normalize_year_bound(year: int | str | None, *, is_end: bool) -> str:
    if year is None:
        return ""
    text = str(year).strip()
    if not text:
        return ""
    if len(text) == 4 and text.isdigit():
        return f"{text}{'12' if is_end else '01'}"
    if len(text) == 6 and text.isdigit():
        return text
    raise ValueError(f"Invalid year bound {year!r}; expected YYYY or YYYYMM")


def build_search_filter(
    *,
    manufacturer: str | None = None,
    model: str | None = None,
    fuels: Sequence[str] | None = None,
    colors: Sequence[str] | None = None,
    year_from: int | str | None = None,
    year_to: int | str | None = None,
    mileage_min: int | None = None,
    mileage_max: int | None = None,
    price_min: int | None = None,
    price_max: int | None = None,
    options: Sequence[str] | None = None,
    car_type: str | None = None,
    require_record: bool = False,
) -> str:
    """Build an Encar search API `q` filter string supporting domestic, imported, and EV cars."""
    clauses: list[str] = ["Hidden.N."]

    resolved_mfr = (
        escape_filter_value(resolve_manufacturer(manufacturer))
        if manufacturer and manufacturer.strip()
        else None
    )
    resolved_model = (
        escape_filter_value(resolve_model(model))
        if model and model.strip()
        else None
    )

    if resolved_mfr and resolved_model:
        effective_ct = car_type or infer_car_type("auto", manufacturer)
        inner = f"(C.Manufacturer.{resolved_mfr}._.ModelGroup.{resolved_model}.)"
        clauses.append(f"(C.CarType.{effective_ct}._.{inner})")
    elif resolved_mfr:
        effective_ct = car_type or infer_car_type("auto", manufacturer)
        clauses.append(f"(C.CarType.{effective_ct}._.Manufacturer.{resolved_mfr}.)")
    else:
        if car_type:
            clauses.append(f"CarType.{car_type}.")
        if resolved_model:
            clauses.append(f"ModelGroup.{resolved_model}.")

    if require_record:
        clauses.append("Condition.Record.")

    if fuels:
        norm_fuels = [escape_filter_value(resolve_fuel(f)) for f in fuels if str(f).strip()]
        if len(norm_fuels) == 1:
            clauses.append(f"FuelType.{norm_fuels[0]}.")
        elif len(norm_fuels) > 1:
            clauses.append("(Or." + "_.".join(f"FuelType.{f}." for f in norm_fuels) + ")")

    if colors:
        norm_colors = [escape_filter_value(c.strip()) for c in colors if str(c).strip()]
        if len(norm_colors) == 1:
            clauses.append(f"Color.{norm_colors[0]}.")
        elif len(norm_colors) > 1:
            clauses.append("(Or." + "_.".join(f"Color.{c}." for c in norm_colors) + ")")

    if options:
        for opt in options:
            cleaned_opt = str(opt).strip()
            if cleaned_opt:
                clauses.append(f"Options.{escape_filter_value(cleaned_opt)}.")

    start_ym = _normalize_year_bound(year_from, is_end=False)
    end_ym = _normalize_year_bound(year_to, is_end=True)
    if start_ym or end_ym:
        clauses.append(f"Year.range({start_ym}..{end_ym}).")

    if mileage_min is not None or mileage_max is not None:
        low = "" if mileage_min is None else str(int(mileage_min))
        high = "" if mileage_max is None else str(int(mileage_max))
        clauses.append(f"Mileage.range({low}..{high}).")

    if price_min is not None or price_max is not None:
        low = "" if price_min is None else str(int(price_min))
        high = "" if price_max is None else str(int(price_max))
        clauses.append(f"Price.range({low}..{high}).")

    return "(And." + "_.".join(clauses) + ")"


def extract_vehicle_id(car: dict[str, Any]) -> str:
    """Extract the original Encar vehicle ID from `Photo` (falling back to `Id`)."""
    photo = car.get("Photo")
    if isinstance(photo, str) and photo.strip():
        filename = photo.strip().rstrip("/").split("/")[-1]
        candidate = filename.split("_")[0]
        if candidate.isdigit():
            return candidate

    car_id = car.get("Id")
    if car_id is not None and str(car_id).strip():
        return str(car_id).strip()

    raise ValueError("Cannot extract vehicle ID from listing")


def deduplicate_cars(cars: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate listings by original vehicle_id, preferring `ServiceCopyCar == 'ORIGINAL'`."""
    by_vid: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for car in cars:
        try:
            vid = extract_vehicle_id(car)
        except ValueError:
            vid = f"__anon_{id(car)}"
        if vid not in by_vid:
            by_vid[vid] = car
            order.append(vid)
        elif (
            by_vid[vid].get("ServiceCopyCar") != "ORIGINAL"
            and car.get("ServiceCopyCar") == "ORIGINAL"
        ):
            by_vid[vid] = car
    return [by_vid[vid] for vid in order]


def parse_insurance_record(vehicle_id: str, record: dict[str, Any]) -> dict[str, Any]:
    """Parse Encar v1 Readside Record JSON and evaluate 1-owner & 1-user-rent status."""
    open_data = bool(record.get("openData", False))
    loan = _to_int(record.get("loan"))
    business = _to_int(record.get("business"))
    government = _to_int(record.get("government"))
    car_used = (loan > 0) or (business > 0) or (government > 0)

    car_no_change = _to_int(record.get("carNoChangeCnt"))
    owner_change = _to_int(record.get("ownerChangeCnt"))
    my_acc_cnt = _to_int(record.get("myAccidentCnt"))
    my_acc_cost = _to_int(record.get("myAccidentCost"))
    other_acc_cnt = _to_int(record.get("otherAccidentCnt"))
    other_acc_cost = _to_int(record.get("otherAccidentCost"))

    total_loss = _to_int(record.get("totalLossCnt"))
    flood_total = _to_int(record.get("floodTotalLossCnt"))
    flood_part = _to_int(record.get("floodPartLossCnt"))
    robber = _to_int(record.get("robberCnt"))
    has_special = (total_loss > 0) or (flood_total > 0) or (flood_part > 0) or (robber > 0)

    raw_accidents = record.get("accidents")
    accidents = [a for a in raw_accidents if isinstance(a, dict)] if isinstance(raw_accidents, list) else []
    entry_unconfirmed = any(
        all(_to_int(acc.get(field)) == 0 for field in _ACCIDENT_COST_FIELDS)
        for acc in accidents
    )
    has_unconfirmed = (
        entry_unconfirmed
        or (my_acc_cnt > 0 and my_acc_cost == 0)
        or (other_acc_cnt > 0 and other_acc_cost == 0)
    )

    is_one_owner = (
        open_data
        and not car_used
        and car_no_change <= 0
        and owner_change <= 1
        and not has_unconfirmed
        and not has_special
    )
    is_single_rent = (
        open_data
        and loan > 0
        and business == 0
        and government == 0
        and car_no_change <= 1
        and owner_change <= 1
        and not has_unconfirmed
        and not has_special
    )

    return {
        "vehicle_id": str(vehicle_id),
        "open_data": open_data,
        "checked_at": record.get("regDate"),
        "car_used": car_used,
        "loan_cnt": loan,
        "business_cnt": business,
        "government_cnt": government,
        "car_no_change_cnt": car_no_change,
        "owner_change_cnt": owner_change,
        "my_accident_cnt": my_acc_cnt,
        "my_accident_cost": my_acc_cost,
        "other_accident_cnt": other_acc_cnt,
        "other_accident_cost": other_acc_cost,
        "has_unconfirmed_damage": has_unconfirmed,
        "has_special_accident": has_special,
        "is_one_owner": is_one_owner,
        "is_single_rent": is_single_rent,
    }


def _normalize_form_year(value: Any) -> int | None:
    val = _to_float(value)
    if val is None or val <= 0:
        return None
    year_int = int(val)
    return year_int if 1900 <= year_int <= 2100 else None


def _extract_reg_year(car: dict[str, Any]) -> int | None:
    val = _to_float(car.get("Year"))
    if val is None or val <= 0:
        return None
    ym = int(val)
    if ym >= 100000:
        return ym // 100
    if 1900 <= ym <= 2100:
        return ym
    return None


def filter_listings(
    cars: Sequence[dict[str, Any]],
    *,
    form_year_min: int | None = None,
    form_year_max: int | None = None,
    reg_year_min: int | None = None,
    reg_year_max: int | None = None,
    mileage_min: int | None = None,
    mileage_max: int | None = None,
    price_min: int | None = None,
    price_max: int | None = None,
    sell_type: str | None = "일반",
    keyword: str | None = None,
) -> list[dict[str, Any]]:
    """Client-side filtering for clean market comparison and accurate form-year bounds."""
    kw = keyword.strip().lower() if keyword and keyword.strip() else None
    results: list[dict[str, Any]] = []
    for car in cars:
        price = _to_float(car.get("Price"))
        if price is None or price <= 0:
            continue
        if price_min is not None and price < price_min:
            continue
        if price_max is not None and price > price_max:
            continue

        if sell_type is not None and str(car.get("SellType") or "").strip() != sell_type:
            continue

        if form_year_min is not None or form_year_max is not None:
            fy = _normalize_form_year(car.get("FormYear"))
            if fy is None:
                continue
            if form_year_min is not None and fy < form_year_min:
                continue
            if form_year_max is not None and fy > form_year_max:
                continue

        if reg_year_min is not None or reg_year_max is not None:
            ry = _extract_reg_year(car)
            if ry is None:
                continue
            if reg_year_min is not None and ry < reg_year_min:
                continue
            if reg_year_max is not None and ry > reg_year_max:
                continue

        if mileage_min is not None or mileage_max is not None:
            mil = _to_float(car.get("Mileage"))
            if mil is None or mil < 0:
                continue
            if mileage_min is not None and mil < mileage_min:
                continue
            if mileage_max is not None and mil > mileage_max:
                continue

        if kw:
            haystack = " ".join(
                str(car.get(k) or "") for k in ("Manufacturer", "Model", "Badge", "BadgeDetail")
            ).lower()
            if kw not in haystack:
                continue

        results.append(car)
    return results


def format_car_item(car: dict[str, Any], insurance: dict[str, Any] | None = None) -> dict[str, Any]:
    """Normalize a listing dict with an always-present clickable Encar detail URL."""
    car_id = str(car.get("Id") or "").strip()
    try:
        vehicle_id = extract_vehicle_id(car)
    except ValueError:
        vehicle_id = car_id

    detail_id = car_id or vehicle_id
    detail_url = f"{CAR_DETAIL_URL}{detail_id}" if detail_id else ""

    item: dict[str, Any] = {
        "id": car_id,
        "vehicle_id": vehicle_id,
        "manufacturer": car.get("Manufacturer"),
        "model": car.get("Model"),
        "badge": car.get("Badge"),
        "form_year": str(car.get("FormYear") or "").strip() or None,
        "reg_year_month": int(car["Year"]) if _to_float(car.get("Year")) else None,
        "mileage_km": int(car["Mileage"]) if _to_float(car.get("Mileage")) is not None else None,
        "price_manwon": _to_float(car.get("Price")),
        "fuel_type": car.get("FuelType"),
        "transmission": car.get("Transmission"),
        "sell_type": car.get("SellType"),
        "region": car.get("OfficeCityState"),
        "dealer_office": car.get("OfficeName"),
        "modified_date": car.get("ModifiedDate"),
        "detail_url": detail_url,
    }
    if insurance is not None:
        item["insurance"] = {
            "is_one_owner": insurance["is_one_owner"],
            "is_single_rent": insurance["is_single_rent"],
            "car_used": insurance["car_used"],
            "loan_cnt": insurance["loan_cnt"],
            "owner_change_cnt": insurance["owner_change_cnt"],
            "car_no_change_cnt": insurance["car_no_change_cnt"],
            "my_accident_cnt": insurance["my_accident_cnt"],
            "my_accident_cost_won": insurance["my_accident_cost"],
            "other_accident_cnt": insurance["other_accident_cnt"],
            "other_accident_cost_won": insurance["other_accident_cost"],
            "checked_at": insurance["checked_at"],
        }
    return item


def _percentile(sorted_vals: list[float], p: float) -> float:
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    k = (len(sorted_vals) - 1) * p
    lo = math.floor(k)
    hi = math.ceil(k)
    if lo == hi:
        return sorted_vals[int(k)]
    return sorted_vals[lo] * (hi - k) + sorted_vals[hi] * (k - lo)


def summarize_prices(cars: Sequence[dict[str, Any]]) -> dict[str, Any]:
    prices = sorted(
        p for c in cars if (p := _to_float(c.get("Price") or c.get("price_manwon"))) is not None and p > 0
    )
    if not prices:
        return {
            "count": 0,
            "mean": None,
            "median": None,
            "min": None,
            "max": None,
            "p25": None,
            "p75": None,
        }
    return {
        "count": len(prices),
        "mean": round(statistics.fmean(prices), 1),
        "median": round(statistics.median(prices), 1),
        "min": round(prices[0], 1),
        "max": round(prices[-1], 1),
        "p25": round(_percentile(prices, 0.25), 1),
        "p75": round(_percentile(prices, 0.75), 1),
    }


def estimate_price_at_mileage(cars: Sequence[dict[str, Any]], target_km: int) -> float | None:
    pairs: list[tuple[float, float]] = []
    for c in cars:
        m = _to_float(c.get("Mileage") if "Mileage" in c else c.get("mileage_km"))
        p = _to_float(c.get("Price") if "Price" in c else c.get("price_manwon"))
        if m is not None and p is not None and m >= 0 and p > 0:
            pairs.append((m, p))
    if len(pairs) < 2:
        return None
    xs = [x for x, _ in pairs]
    ys = [y for _, y in pairs]
    mx = statistics.fmean(xs)
    my = statistics.fmean(ys)
    denom = sum((x - mx) ** 2 for x in xs)
    if denom == 0:
        return None
    slope = sum((x - mx) * (y - my) for x, y in pairs) / denom
    intercept = my - slope * mx
    return max(0.0, round(intercept + slope * float(target_km), 1))


def summarize_market(
    cars: Sequence[dict[str, Any]],
    *,
    target_mileage_km: int | None = None,
    mileage_window_km: int = 20_000,
) -> dict[str, Any]:
    overall = summarize_prices(cars)
    by_bucket: dict[str, dict[str, Any]] = {}
    for label, lo, hi in DEFAULT_MILEAGE_BUCKETS:
        bucket_cars = [
            c
            for c in cars
            if (m := _to_float(c.get("Mileage") if "Mileage" in c else c.get("mileage_km"))) is not None
            and m >= lo
            and (hi is None or m < hi)
        ]
        by_bucket[label] = summarize_prices(bucket_cars)

    trim_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for c in cars:
        badge = str(c.get("Badge") or c.get("badge") or "").strip() or "미분류"
        trim_groups[badge].append(c)
    by_trim = {
        trim: summarize_prices(items)
        for trim, items in sorted(trim_groups.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    }

    target_section: dict[str, Any] | None = None
    if target_mileage_km is not None:
        w10 = [
            c
            for c in cars
            if (m := _to_float(c.get("Mileage") if "Mileage" in c else c.get("mileage_km"))) is not None
            and m >= 0
            and (target_mileage_km - 10_000) <= m <= (target_mileage_km + 10_000)
        ]
        w_custom = [
            c
            for c in cars
            if (m := _to_float(c.get("Mileage") if "Mileage" in c else c.get("mileage_km"))) is not None
            and m >= 0
            and (target_mileage_km - mileage_window_km) <= m <= (target_mileage_km + mileage_window_km)
        ]
        at_or_above = [
            c
            for c in cars
            if (m := _to_float(c.get("Mileage") if "Mileage" in c else c.get("mileage_km"))) is not None
            and m >= target_mileage_km
        ]
        target_section = {
            "target_mileage_km": target_mileage_km,
            "window_km": mileage_window_km,
            "plus_minus_10k": summarize_prices(w10),
            "plus_minus_window": summarize_prices(w_custom),
            "at_or_above_target": summarize_prices(at_or_above),
            "linear_regression_manwon": estimate_price_at_mileage(cars, target_mileage_km),
        }

    return {
        "overall": overall,
        "by_mileage_bucket": by_bucket,
        "by_trim": by_trim,
        "target_mileage": target_section,
    }


class EncarStdlibClient:
    """Polite, sequential HTTP client using Python standard library only."""

    def __init__(self, *, timeout: float = 15.0, delay: float = 0.2) -> None:
        self.timeout = max(1.0, float(timeout))
        self.delay = max(0.0, float(delay))
        self._last_record_ts = 0.0

    def _get_json(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        allow_not_found: bool = False,
    ) -> dict[str, Any] | None:
        full_url = url
        if params:
            full_url = f"{url}?{urllib.parse.urlencode(params)}"
        req = urllib.request.Request(full_url, headers=headers or DEFAULT_HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            if exc.code == 404 and allow_not_found:
                return None
            if exc.code in _BLOCK_STATUS_CODES:
                raise EncarAccessBlockedError(
                    f"Encar returned HTTP {exc.code} (rate-limit/access control) for {url}. "
                    "Stopping immediately without circumvention."
                ) from exc
            raise EncarRequestError(f"HTTP {exc.code} requesting {url}") from exc
        except urllib.error.URLError as exc:
            raise EncarRequestError(f"Network error requesting {url}: {exc.reason}") from exc

        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise EncarRequestError(f"Invalid JSON from {url}: {exc}") from exc
        if not isinstance(data, dict):
            raise EncarRequestError(f"Unexpected JSON root type from {url}")
        return data

    def get_car_count(self, search_filter: str, *, endpoint: str = "premium") -> int:
        url = API_ENCAR_URL + SEARCH_ENDPOINTS[endpoint]
        data = self._get_json(url, params={"count": "true", "q": search_filter})
        if not data or "Count" not in data:
            raise EncarRequestError("Missing Count field in Encar search response")
        return int(data["Count"])

    def get_car_list(
        self,
        search_filter: str,
        *,
        endpoint: str = "premium",
        sort_key: str = "ModifiedDate",
        max_pages: int = 1,
        page_size: int = ENCAR_MAX_LIMIT,
    ) -> tuple[int, list[dict[str, Any]]]:
        url = API_ENCAR_URL + SEARCH_ENDPOINTS[endpoint]
        limit = max(1, min(int(page_size), ENCAR_MAX_LIMIT))
        pages = max(1, min(int(max_pages), 5))
        total_count = 0
        collected: list[dict[str, Any]] = []

        for page in range(pages):
            if page > 0 and self.delay > 0:
                time.sleep(self.delay)
            params = {
                "count": "true",
                "q": search_filter,
                "sr": f"|{sort_key}|{page * limit}|{limit}",
            }
            data = self._get_json(url, params=params)
            if not data:
                break
            total_count = int(data.get("Count", total_count))
            results = data.get("SearchResults") or []
            if not results:
                break
            collected.extend(results)
            if len(results) < limit or len(collected) >= total_count:
                break

        return total_count, deduplicate_cars(collected)

    def get_car_record(self, vehicle_id: str) -> dict[str, Any] | None:
        cleaned = str(vehicle_id).strip()
        if not cleaned:
            raise ValueError("vehicle_id must be non-empty")
        if self.delay > 0 and self._last_record_ts > 0:
            elapsed = time.monotonic() - self._last_record_ts
            if elapsed < self.delay:
                time.sleep(self.delay - elapsed)
        self._last_record_ts = time.monotonic()
        url = RECORD_OPEN_API_URL.format(vehicle_id=cleaned)
        return self._get_json(url, headers=RECORD_HEADERS, allow_not_found=True)


def _parse_csv(raw: str | None) -> list[str] | None:
    if not raw or not raw.strip():
        return None
    items = [part.strip() for part in raw.split(",") if part.strip()]
    return items or None


def _mileage_distance(item: dict[str, Any], target_km: int) -> float:
    m = _to_float(item.get("mileage_km"))
    if m is None or m < 0:
        return math.inf
    return abs(m - float(target_km))


def _resolve_year_bounds(args: argparse.Namespace) -> tuple[int | None, int | None, int | None, int | None, int | None, int | None]:
    """Compute (api_year_from, api_year_to, form_min, form_max, reg_min, reg_max)."""
    year = getattr(args, "year", None)
    year_from = getattr(args, "year_from", None)
    year_to = getattr(args, "year_to", None)
    year_mode = getattr(args, "year_mode", "form")

    if year is not None:
        year_from = year
        year_to = year

    for label, val in (("--year", year), ("--year-from", year_from), ("--year-to", year_to)):
        if val is not None and not (1900 <= val <= 2100):
            raise ValueError(f"{label} must be a 4-digit year (e.g., 2022)")

    if year_from is None and year_to is None:
        return None, None, None, None, None, None

    if year_mode == "reg":
        return year_from, year_to, None, None, year_from, year_to
    if year_mode == "both":
        return year_from, year_to, year_from, year_to, year_from, year_to
    # form year: cars of FormYear Y can be registered from Y-1 to Y+1
    api_from = (year_from - 1) if year_from is not None else None
    api_to = (year_to + 1) if year_to is not None else None
    return api_from, api_to, year_from, year_to, None, None


def run_count(args: argparse.Namespace, client: EncarStdlibClient) -> dict[str, Any]:
    colors = resolve_colors(args.colors)
    fuels = _parse_csv(args.fuel)
    options = _parse_csv(args.options)
    car_type = infer_car_type(args.car_type, args.manufacturer)
    api_from, api_to, _, _, _, _ = _resolve_year_bounds(args)

    search_filter = (
        args.raw_filter.strip()
        if args.raw_filter and args.raw_filter.strip()
        else build_search_filter(
            manufacturer=args.manufacturer,
            model=args.model,
            fuels=fuels,
            colors=colors,
            year_from=api_from,
            year_to=api_to,
            mileage_min=args.mileage_min,
            mileage_max=args.mileage_max,
            price_min=args.price_min,
            price_max=args.price_max,
            options=options,
            car_type=car_type,
        )
    )
    count = client.get_car_count(search_filter, endpoint=args.endpoint)
    return {
        "count": count,
        "endpoint": args.endpoint,
        "applied_colors": colors if colors is not None else "all",
        "car_type": car_type or "all",
        "search_filter": search_filter,
    }


def _collect_filtered_cars(
    args: argparse.Namespace,
    client: EncarStdlibClient,
    *,
    require_one_owner: bool,
    include_rent: bool,
    all_owners: bool,
    max_check: int,
    target_limit: int | None,
) -> dict[str, Any]:
    colors = resolve_colors(args.colors)
    fuels = _parse_csv(args.fuel)
    options = _parse_csv(args.options)
    car_type = infer_car_type(args.car_type, args.manufacturer)
    api_from, api_to, form_min, form_max, reg_min, reg_max = _resolve_year_bounds(args)

    search_filter = (
        args.raw_filter.strip()
        if args.raw_filter and args.raw_filter.strip()
        else build_search_filter(
            manufacturer=args.manufacturer,
            model=args.model,
            fuels=fuels,
            colors=colors,
            year_from=api_from,
            year_to=api_to,
            mileage_min=args.mileage_min,
            mileage_max=args.mileage_max,
            price_min=args.price_min,
            price_max=args.price_max,
            options=options,
            car_type=car_type,
            require_record=not all_owners,
        )
    )

    total_api_count, deduped = client.get_car_list(
        search_filter,
        endpoint=args.endpoint,
        sort_key=args.sort,
        max_pages=args.max_pages,
    )
    sell_type = None if str(args.sell_type).strip().lower() in ("", "all", "none") else args.sell_type
    candidates = filter_listings(
        deduped,
        form_year_min=form_min,
        form_year_max=form_max,
        reg_year_min=reg_min,
        reg_year_max=reg_max,
        mileage_min=args.mileage_min,
        mileage_max=args.mileage_max,
        price_min=args.price_min,
        price_max=args.price_max,
        sell_type=sell_type,
        keyword=args.keyword,
    )

    if all_owners:
        items = [format_car_item(c) for c in candidates]
        return {
            "search_filter": search_filter,
            "applied_colors": colors if colors is not None else "all",
            "color_policy_note": (
                "우선 색상(흰색·검은색·쥐색) 적용됨. 다른 색상 포함 여부는 사용자 확인 후 --colors all 로 확장 가능."
                if colors == list(DEFAULT_PREFERRED_COLORS)
                else "사용자 지정 색상 필터 적용됨."
            ),
            "owner_mode": "all_owners",
            "total_api_count": total_api_count,
            "deduped_candidates": len(candidates),
            "records_checked": 0,
            "matched_count": len(items),
            "items": items[:target_limit] if target_limit is not None else items,
            "all_matched_items": items,
        }

    checked = 0
    matched_items: list[dict[str, Any]] = []
    check_cap = max(1, min(int(max_check), 100))

    for car in candidates:
        if checked >= check_cap:
            break
        if target_limit is not None and len(matched_items) >= target_limit:
            break
        try:
            vid = extract_vehicle_id(car)
        except ValueError:
            continue
        checked += 1
        rec = client.get_car_record(vid)
        if rec is None:
            continue
        parsed = parse_insurance_record(vid, rec)
        ok = parsed["is_one_owner"] or (include_rent and parsed["is_single_rent"])
        if ok:
            matched_items.append(format_car_item(car, insurance=parsed))

    owner_mode = "one_owner_plus_single_rent" if include_rent else "one_owner_only"
    return {
        "search_filter": search_filter,
        "applied_colors": colors if colors is not None else "all",
        "color_policy_note": (
            "우선 색상(흰색·검은색·쥐색) 적용됨. 다른 색상 포함 여부는 사용자 확인 후 --colors all 로 확장 가능."
            if colors == list(DEFAULT_PREFERRED_COLORS)
            else "사용자 지정 색상 필터 적용됨."
        ),
        "owner_mode": owner_mode,
        "total_api_count": total_api_count,
        "deduped_candidates": len(candidates),
        "records_checked": checked,
        "matched_count": len(matched_items),
        "items": matched_items,
        "all_matched_items": matched_items,
    }


def run_search(args: argparse.Namespace, client: EncarStdlibClient) -> dict[str, Any]:
    result = _collect_filtered_cars(
        args,
        client,
        require_one_owner=not args.all_owners,
        include_rent=args.include_rent,
        all_owners=args.all_owners,
        max_check=args.max_check,
        target_limit=args.limit,
    )
    return {k: v for k, v in result.items() if k != "all_matched_items"}


def run_market(args: argparse.Namespace, client: EncarStdlibClient) -> dict[str, Any]:
    result = _collect_filtered_cars(
        args,
        client,
        require_one_owner=not args.all_owners,
        include_rent=args.include_rent,
        all_owners=args.all_owners,
        max_check=args.max_check,
        target_limit=None,
    )
    matched = result["all_matched_items"]
    summary = summarize_market(
        matched,
        target_mileage_km=args.mileage_target,
        mileage_window_km=args.mileage_window,
    )
    samples = matched
    if args.mileage_target is not None:
        samples = sorted(matched, key=lambda c: _mileage_distance(c, args.mileage_target))

    return {
        "search_filter": result["search_filter"],
        "applied_colors": result["applied_colors"],
        "color_policy_note": result["color_policy_note"],
        "owner_mode": result["owner_mode"],
        "total_api_count": result["total_api_count"],
        "deduped_candidates": result["deduped_candidates"],
        "records_checked": result["records_checked"],
        "matched_count": result["matched_count"],
        "market_summary": summary,
        "sample_cars": samples[: args.sample_limit],
    }


def run_record(args: argparse.Namespace, client: EncarStdlibClient) -> dict[str, Any]:
    vid = str(args.vehicle_id).strip()
    rec = client.get_car_record(vid)
    detail_url = f"{CAR_DETAIL_URL}{vid}"
    if rec is None:
        return {
            "found": False,
            "vehicle_id": vid,
            "detail_url": detail_url,
            "message": "보험이력이 비공개이거나 존재하지 않는 vehicle_id입니다.",
        }
    parsed = parse_insurance_record(vid, rec)
    return {
        "found": True,
        "vehicle_id": vid,
        "detail_url": detail_url,
        **parsed,
    }


def _add_common_filter_args(sub: argparse.ArgumentParser) -> None:
    sub.add_argument("--manufacturer", help="제조사 (국산/수입 모두 지원: 현대, 기아, 르노, BMW, 벤츠, 테슬라 등)")
    sub.add_argument("--model", help="모델 그룹 (예: QM6, 그랜저, 5시리즈, '모델 3', 아이오닉5)")
    sub.add_argument("--fuel", help="연료 (쉼표 구분 가능: 가솔린, 디젤, LPG, 하이브리드, 전기, 수소)")
    sub.add_argument(
        "--colors",
        default=None,
        help="색상 필터 (기본: 흰색,검은색,쥐색 우선 | 전체 색상은 'all' | 쉼표 구분 지정 가능)",
    )
    sub.add_argument(
        "--car-type",
        default="auto",
        choices=("auto", "all", "domestic", "imported"),
        help="차량 구분 (기본: auto — 제조사로 자동 판별, 제조사 미지정 시 국산+수입 통합)",
    )
    sub.add_argument("--year", type=int, help="단일 연도 (YYYY)")
    sub.add_argument("--year-from", type=int, help="시작 연도 (YYYY)")
    sub.add_argument("--year-to", type=int, help="종료 연도 (YYYY)")
    sub.add_argument("--year-mode", choices=("form", "reg", "both"), default="form", help="연도 기준 (기본: form)")
    sub.add_argument("--mileage-min", type=int, help="최소 주행거리 (km)")
    sub.add_argument("--mileage-max", type=int, help="최대 주행거리 (km)")
    sub.add_argument("--price-min", type=int, help="최소 가격 (만원)")
    sub.add_argument("--price-max", type=int, help="최대 가격 (만원)")
    sub.add_argument("--options", help="필수 옵션 (쉼표 구분, 예: '통풍시트(운전석),선루프')")
    sub.add_argument("--keyword", help="모델명/트림 부분일치 키워드")
    sub.add_argument("--sell-type", default="일반", help="판매유형 (기본: 일반, 전체: all)")
    sub.add_argument("--endpoint", choices=("premium", "general"), default="premium")
    sub.add_argument("--raw-filter", help="엔카 원본 q 필터 문자열")
    sub.add_argument("--delay", type=float, default=0.2, help="요청 간 대기 시간 초 (기본: 0.2)")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="encar_one_owner.py",
        description="엔카 국산·수입·전기차 1인 신조(렌터카 제외) 매물 조회 및 시세 분석기 (stdlib only)",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    p_count = subparsers.add_parser("count", help="조건별 매물 수 빠르게 확인")
    _add_common_filter_args(p_count)

    p_search = subparsers.add_parser("search", help="1인 신조 매물 검색 (클릭 가능한 엔카 링크 포함)")
    _add_common_filter_args(p_search)
    p_search.add_argument("--sort", default="ModifiedDate", help="정렬 키 (기본: ModifiedDate)")
    p_search.add_argument("--limit", type=int, default=10, help="반환할 매물 수 (기본: 10)")
    p_search.add_argument("--max-pages", type=int, default=1, help="검색 페이지 수 상한 (기본: 1)")
    p_search.add_argument("--max-check", type=int, default=30, help="보험이력 확인 최대 건수 (기본: 30, 최대: 100)")
    owner_grp = p_search.add_mutually_exclusive_group()
    owner_grp.add_argument("--include-rent", action="store_true", help="1인 장기렌트 이력 차량도 포함")
    owner_grp.add_argument("--all-owners", action="store_true", help="보험이력 조회 없이 전체 매물 반환")

    p_market = subparsers.add_parser("market", help="1인 신조 기준 시세 통계 및 대표 매물 분석")
    _add_common_filter_args(p_market)
    p_market.add_argument("--sort", default="ModifiedDate", help="정렬 키 (기본: ModifiedDate)")
    p_market.add_argument("--mileage-target", type=int, help="목표 주행거리 (km, 예: 100000)")
    p_market.add_argument("--mileage-window", type=int, default=20_000, help="목표 주행거리 비교 구간 ±km")
    p_market.add_argument("--max-pages", type=int, default=1, help="검색 페이지 수 상한 (기본: 1)")
    p_market.add_argument("--max-check", type=int, default=40, help="보험이력 확인 최대 건수 (기본: 40, 최대: 100)")
    p_market.add_argument("--sample-limit", type=int, default=5, help="대표 매물 샘플 수 (기본: 5)")
    m_owner_grp = p_market.add_mutually_exclusive_group()
    m_owner_grp.add_argument("--include-rent", action="store_true", help="1인 장기렌트 이력 차량도 포함")
    m_owner_grp.add_argument("--all-owners", action="store_true", help="보험이력 조회 없이 전체 매물 시세 산출")

    p_rec = subparsers.add_parser("record", help="단일 vehicle_id 보험이력 및 1인 신조 여부 조회")
    p_rec.add_argument("vehicle_id", help="엔카 원본 vehicle_id")
    p_rec.add_argument("--delay", type=float, default=0.0)

    return parser


def main(argv: Sequence[str] | None = None, *, client: EncarStdlibClient | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    active_client = client if client is not None else EncarStdlibClient(delay=getattr(args, "delay", 0.2))

    try:
        if args.command == "count":
            payload = run_count(args, active_client)
        elif args.command == "search":
            payload = run_search(args, active_client)
        elif args.command == "market":
            payload = run_market(args, active_client)
        elif args.command == "record":
            payload = run_record(args, active_client)
        else:
            parser.error(f"Unknown command: {args.command}")
            return 2
    except EncarAccessBlockedError as exc:
        print(json.dumps({"error": "access_blocked", "message": str(exc)}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 2
    except (EncarRequestError, ValueError) as exc:
        print(json.dumps({"error": "request_failed", "message": str(exc)}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1

    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
