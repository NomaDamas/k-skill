"""Offline unit tests for encar-one-owner-search helper script."""

from __future__ import annotations

import io
import json
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

SCRIPT_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import encar_one_owner as mod  # noqa: E402


def _clean_record(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "openData": True,
        "regDate": "2026-12-01T10:00:00",
        "loan": 0,
        "business": 0,
        "government": 0,
        "carNoChangeCnt": 0,
        "ownerChangeCnt": 1,
        "myAccidentCnt": 0,
        "myAccidentCost": 0,
        "otherAccidentCnt": 0,
        "otherAccidentCost": 0,
        "totalLossCnt": 0,
        "floodTotalLossCnt": 0,
        "floodPartLossCnt": 0,
        "robberCnt": 0,
        "accidents": [],
    }
    base.update(overrides)
    return base


class TestQueryAndAliases(unittest.TestCase):
    def test_default_colors_and_all_override(self) -> None:
        self.assertEqual(mod.resolve_colors(None), ["흰색", "검은색", "쥐색"])
        self.assertIsNone(mod.resolve_colors("all"))
        self.assertIsNone(mod.resolve_colors("전체"))
        self.assertEqual(mod.resolve_colors("화이트,실버,블루"), ["흰색", "은색", "청색"])

    def test_domestic_imported_and_ev_filter_building(self) -> None:
        # Domestic QM6 LPG with default colors
        q_dom = mod.build_search_filter(
            manufacturer="르노",
            model="QM6",
            fuels=["LPG"],
            colors=mod.resolve_colors(None),
            car_type=mod.infer_car_type("auto", "르노"),
        )
        self.assertIn("(C.CarType.Y._.(C.Manufacturer.르노코리아(삼성_)._.ModelGroup.QM6.))", q_dom)
        self.assertIn("FuelType.LPG(일반인 구입_).", q_dom)
        self.assertIn("(Or.Color.흰색._.Color.검은색._.Color.쥐색.)", q_dom)

        # Imported Tesla EV auto-infers CarType.N
        q_imp = mod.build_search_filter(
            manufacturer="테슬라",
            model="모델3",
            fuels=["전기"],
            colors=None,
            car_type=mod.infer_car_type("auto", "테슬라"),
        )
        self.assertIn("(C.CarType.N._.(C.Manufacturer.테슬라._.ModelGroup.모델 3.))", q_imp)
        self.assertIn("FuelType.전기.", q_imp)
        self.assertNotIn("Color.", q_imp)

        # Manufacturer omitted -> searches domestic + imported EVs together
        q_ev_all = mod.build_search_filter(
            fuels=["전기차"],
            colors=mod.resolve_colors(None),
            price_min=2000,
            price_max=4000,
            car_type=mod.infer_car_type("auto", None),
        )
        self.assertNotIn("CarType.", q_ev_all)
        self.assertIn("FuelType.전기.", q_ev_all)
        self.assertIn("Price.range(2000..4000).", q_ev_all)

        # Hyundai EV alias normalization
        self.assertEqual(mod.resolve_model("아이오닉 5"), "아이오닉5")
        self.assertEqual(mod.resolve_manufacturer("쌍용"), "KG모빌리티(쌍용)")
        self.assertEqual(mod.resolve_manufacturer("메르세데스벤츠"), "벤츠")


class TestInsuranceAndDeduplication(unittest.TestCase):
    def test_one_owner_excludes_rental_taxi_gov_and_special_accidents(self) -> None:
        clean = mod.parse_insurance_record("100", _clean_record(ownerChangeCnt=1))
        self.assertTrue(clean["is_one_owner"])
        self.assertFalse(clean["is_single_rent"])

        rental = mod.parse_insurance_record("101", _clean_record(loan=1, carNoChangeCnt=1))
        self.assertFalse(rental["is_one_owner"])
        self.assertTrue(rental["is_single_rent"])

        taxi = mod.parse_insurance_record("102", _clean_record(business=1))
        self.assertFalse(taxi["is_one_owner"])
        self.assertFalse(taxi["is_single_rent"])

        gov = mod.parse_insurance_record("103", _clean_record(government=1))
        self.assertFalse(gov["is_one_owner"])
        self.assertFalse(gov["is_single_rent"])

        two_owners = mod.parse_insurance_record("104", _clean_record(ownerChangeCnt=2))
        self.assertFalse(two_owners["is_one_owner"])

        unconfirmed = mod.parse_insurance_record(
            "105",
            _clean_record(
                accidents=[
                    {"type": "3", "date": "2026-11-01", "insuranceBenefit": 0, "partCost": 0, "laborCost": 0, "paintingCost": 0}
                ]
            ),
        )
        self.assertTrue(unconfirmed["has_unconfirmed_damage"])
        self.assertFalse(unconfirmed["is_one_owner"])

        flooded = mod.parse_insurance_record("106", _clean_record(floodPartLossCnt=1))
        self.assertTrue(flooded["has_special_accident"])
        self.assertFalse(flooded["is_one_owner"])

    def test_deduplicate_prefers_original_and_builds_clickable_url(self) -> None:
        cars = [
            {"Id": "99990001", "Photo": "/carpicture08/pic4329/43298126_", "ServiceCopyCar": "DUPLICATION", "Price": 1550},
            {"Id": "43298126", "Photo": "/carpicture08/pic4329/43298126_", "ServiceCopyCar": "ORIGINAL", "Price": 1550},
        ]
        deduped = mod.deduplicate_cars(cars)
        self.assertEqual(len(deduped), 1)
        self.assertEqual(deduped[0]["Id"], "43298126")

        formatted = mod.format_car_item(deduped[0])
        self.assertEqual(formatted["detail_url"], "https://fem.encar.com/cars/detail/43298126")


class TestCliAndMarket(unittest.TestCase):
    def _mock_cars(self) -> list[dict[str, Any]]:
        return [
            {
                "Id": "41000001",
                "Photo": "/p/41000001_",
                "ServiceCopyCar": "ORIGINAL",
                "Manufacturer": "르노코리아(삼성)",
                "Model": "더 뉴 QM6",
                "Badge": "2.0 LPe RE 시그니처 2WD",
                "FormYear": "2022",
                "Year": 202203.0,
                "Mileage": 98_000,
                "Price": 1550,
                "FuelType": "LPG(일반인 구입)",
                "SellType": "일반",
            },
            {
                "Id": "41000002",
                "Photo": "/p/41000002_",
                "ServiceCopyCar": "ORIGINAL",
                "Manufacturer": "르노코리아(삼성)",
                "Model": "더 뉴 QM6",
                "Badge": "2.0 LPe LE 시그니처 2WD",
                "FormYear": "2022",
                "Year": 202111.0,
                "Mileage": 106_000,
                "Price": 1350,
                "FuelType": "LPG(일반인 구입)",
                "SellType": "일반",
            },
        ]

    def test_search_defaults_to_one_owner_and_preferred_colors_with_links(self) -> None:
        client = MagicMock(spec=mod.EncarStdlibClient)
        client.get_car_list.return_value = (2, self._mock_cars())
        client.get_car_record.side_effect = [
            _clean_record(ownerChangeCnt=0),  # 1-owner
            _clean_record(loan=1, ownerChangeCnt=1),  # rental -> excluded by default
        ]

        out = io.StringIO()
        with redirect_stdout(out):
            rc = mod.main(
                ["search", "--manufacturer", "르노", "--model", "QM6", "--fuel", "LPG", "--year", "2022"],
                client=client,
            )
        self.assertEqual(rc, 0)
        data = json.loads(out.getvalue())
        self.assertEqual(data["applied_colors"], ["흰색", "검은색", "쥐색"])
        self.assertEqual(data["owner_mode"], "one_owner_only")
        self.assertEqual(data["matched_count"], 1)
        self.assertEqual(data["items"][0]["detail_url"], "https://fem.encar.com/cars/detail/41000001")
        self.assertTrue(data["items"][0]["insurance"]["is_one_owner"])

    def test_market_computes_stats_and_sample_links(self) -> None:
        client = MagicMock(spec=mod.EncarStdlibClient)
        client.get_car_list.return_value = (2, self._mock_cars())
        client.get_car_record.return_value = _clean_record(ownerChangeCnt=1)

        out = io.StringIO()
        with redirect_stdout(out):
            rc = mod.main(
                [
                    "market",
                    "--manufacturer",
                    "르노",
                    "--model",
                    "QM6",
                    "--fuel",
                    "LPG",
                    "--year",
                    "2022",
                    "--mileage-target",
                    "100000",
                ],
                client=client,
            )
        self.assertEqual(rc, 0)
        data = json.loads(out.getvalue())
        self.assertEqual(data["market_summary"]["overall"]["count"], 2)
        self.assertEqual(data["market_summary"]["overall"]["mean"], 1450.0)
        self.assertEqual(data["market_summary"]["target_mileage"]["plus_minus_10k"]["count"], 2)
        self.assertEqual(data["sample_cars"][0]["detail_url"], "https://fem.encar.com/cars/detail/41000001")

    def test_access_blocked_returns_exit_code_2(self) -> None:
        client = MagicMock(spec=mod.EncarStdlibClient)
        client.get_car_count.side_effect = mod.EncarAccessBlockedError("HTTP 407")

        err = io.StringIO()
        with redirect_stderr(err):
            rc = mod.main(["count", "--fuel", "전기"], client=client)
        self.assertEqual(rc, 2)
        payload = json.loads(err.getvalue())
        self.assertEqual(payload["error"], "access_blocked")


if __name__ == "__main__":
    unittest.main()
