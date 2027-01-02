import csv
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from onnuri_merchant_search import CSV_COLUMNS, DatasetPage, parse_csv, snapshot_date

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "onnuri_merchant_search.py"


class OnnuriMerchantSearchTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.merchants = root / "가맹점_20261031.csv"
        self.markets = root / "시장.csv"
        self.cache = root / "cache"
        merchant = (
            "가게,본점", "광장 시장", "서울", "종로구", "서울특별시 종로구 종로 1",
            "음식점업", "커피, 디저트", "N", "Y",
        )
        self.write_csv(self.merchants, CSV_COLUMNS, [
            merchant,
            merchant,
            ("가게,본점", "광장 시장", "서울", "종로구", "서울특별시 종로구 종로 2",
             "미용업", "헤어", "Y", "N"),
            ("동명가게", "광장시장", "경기", "수원시 팔달구", "경기도 수원시 팔달구 시장로 1",
             "음식점업", "커피", "Y", "Y"),
            ("미매칭카페", "좌표가 없는 상점가", "서울", "종로구", "서울특별시 종로구 종로 3",
             "음식점업", "커피", "Y", "Y"),
        ], "cp949")
        self.market_columns = (
            "시장명", "소재지도로명주소", "소재지지번주소", "위도", "경도", "데이터기준일자",
        )
        self.market_rows = [
            ("광장시장", "서울특별시 종로구 종로 1", "", "37.5701", "126.9997", "2026-11-09"),
            ("광장시장", "경기도 수원시 팔달구 시장로 1", "", "37.277", "127.017", "2026-11-10"),
        ]
        self.write_csv(self.markets, self.market_columns, self.market_rows, "utf-8-sig")

    @staticmethod
    def write_csv(path, headers, rows, encoding):
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(headers)
        writer.writerows(rows)
        path.write_bytes(buffer.getvalue().encode(encoding))

    def run_search(self, *args):
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--merchants-csv", str(self.merchants), "--markets-csv",
             str(self.markets), "--cache-dir", str(self.cache), *args],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_cp949_digital_defaults_and_deduplicates(self):
        result = self.run_search("--region", "서울특별시 종로구", "--market", "광장시장",
                                 "--category", "카페")
        self.assertEqual(result["data_date"], "2026-10-31")
        self.assertEqual(result["form"], "digital")
        self.assertEqual(result["match_count"], 1)
        item = result["merchants"][0]
        self.assertEqual(item["name"], "가게,본점")
        self.assertEqual(item["items"], "커피, 디저트")
        self.assertTrue(item["digital"])
        self.assertFalse(item["paper"])
        self.assertIn("%2C", item["kakao_map_search_url"])
        self.assertFalse(self.cache.exists())

    def test_paper_only_search(self):
        result = self.run_search("--region", "서울 종로구", "--keyword", "헤어", "--form", "paper")
        self.assertEqual(result["match_count"], 1)
        self.assertTrue(result["merchants"][0]["paper"])
        self.assertFalse(result["merchants"][0]["digital"])

    def test_distance_uses_the_correct_market_and_skips_unmatched_markets(self):
        result = self.run_search("--lat", "37.5701", "--lon", "126.9997",
                                 "--radius-km", "1", "--category", "카페")
        self.assertEqual(result["match_count"], 1)
        self.assertEqual(result["unmatched_market_coordinates"], 1)
        item = result["merchants"][0]
        self.assertEqual(item["market_distance_km"], 0)
        self.assertEqual(item["market_reference_date"], "2026-11-09")

    def test_ambiguous_market_coordinates_are_not_used(self):
        other = ("광장시장", "서울특별시 종로구 종로 2", "", "37.57", "126.9997", "2026-11-09")
        self.write_csv(self.markets, self.market_columns, self.market_rows + [other], "utf-8-sig")
        result = self.run_search("--lat", "37.5701", "--lon", "126.9997")
        self.assertEqual(result["match_count"], 0)
        self.assertEqual(result["unmatched_market_coordinates"], 2)

    def test_download_button_metadata_and_changed_csv_schema(self):
        page = DatasetPage()
        page.feed("""<meta property="og:title" content="온누리상품권 가맹점 현황_20261031">
        <button onclick="fileDetailObj.fn_fileDataDown('3060079',
        'uddi:2fec9daf-aa5a-4139-9109-e5541b4a6bae', '', '1', '4')">다운로드</button>""")
        self.assertEqual(snapshot_date(page.title), "2026-10-31")
        self.assertEqual(page.detail_ids, {"uddi:2fec9daf-aa5a-4139-9109-e5541b4a6bae"})
        with self.assertRaises(ValueError):
            parse_csv(b"<html>503</html>", CSV_COLUMNS)

    def test_empty_search_differs_from_a_malformed_csv(self):
        result = self.run_search("--keyword", "등록되지않은업체")
        self.assertEqual(result["merchants"], [])
        self.merchants.write_bytes(b"<html>503</html>")
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--merchants-csv", str(self.merchants), "--keyword", "가게"],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("조회 실패", result.stderr)
        self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
