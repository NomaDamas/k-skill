# 온누리상품권 가맹점 조회

`onnuri-merchant-search`는 전국 온누리상품권 가맹점을 지역, 시장·상점가, 상호, 업종·취급품목으로 찾는다. 디지털형이 기본이며 지류형이나 두 유형 중 하나라도 취급하는 곳을 선택할 수 있다. Python 3.9 이상이 필요하다.

## 사용 예

- 서울 종로구 광장시장에서 디지털 온누리상품권을 받는 식당을 찾아줘.
- 부산 부산진구에서 지류 온누리상품권을 받는 미용실을 알려줘.
- 이 좌표에서 1km 이내 시장에 속한 가맹 카페를 가까운 순서로 보여줘.

```bash
npx -y @nomadamas/k-skill@0 exec onnuri-merchant-search scripts/onnuri_merchant_search.py -- --region "서울 종로구" --market "광장시장" --category 식당
npx -y @nomadamas/k-skill@0 exec onnuri-merchant-search scripts/onnuri_merchant_search.py -- --region "부산 부산진구" --category 미용 --form paper
npx -y @nomadamas/k-skill@0 exec onnuri-merchant-search scripts/onnuri_merchant_search.py -- --lat 37.5701 --lon 126.9997 --radius-km 1
```

`--keyword`는 상호·업종·취급품목에서 찾는다. `--category`는 식당·카페·미용·병의원·장보기·기타 규칙 분류다. `--limit` 기본값은 20이며 최대 100건을 출력한다. 결과에는 데이터 기준일, 전체 매칭 건수와 표시 건수, 가맹점 주소·상품권 유형·카카오맵 검색 링크가 포함된다.

## 출처와 갱신

[전국 온누리상품권 가맹점 현황](https://www.data.go.kr/data/3060079/fileData.do) 페이지의 현재 다운로드 버튼에서 파일 정보를 얻고 원본 CSV를 받는다. UTF-8과 CP949를 읽는다. 가맹점의 **파일 기준일**을 표시한다. 포털은 2027년부터 분기 제공 예정이라고 안내한다.

거리 조회는 [전국전통시장표준데이터](https://www.data.go.kr/data/15012894/standard.do)의 공개 다운로드를 사용한다. 시장명과 지역으로 매칭하고 여러 좌표가 충돌하거나 일치하는 시장이 없으면 해당 가맹점을 반경 조회에서 제외한다. 결과에는 **소속 시장 좌표까지의 직선거리**와 시장 자료의 행 기준일을 별도 표시한다. 좌표를 전달한 경우에도 외부 요청과 캐시에는 공개 데이터만 들어간다.

기본 캐시는 `$XDG_CACHE_HOME/k-skill/onnuri` 또는 `~/.cache/k-skill/onnuri`에 저장된다. 조회 시 7일 이내 확인한 캐시를 재사용하며 `--refresh`로 최신 파일과 시장 자료를 다시 확인할 수 있다. 포털과의 연결이 어렵다면 다운로드한 원본을 `--merchants-csv`, 거리 조회에 필요한 시장 원본을 `--markets-csv`로 전달한다. 가맹점 원본 파일명에 기준일이 없다면 `--data-date YYYY-MM-DD`를 함께 입력한다.

[Threads 활용 예시](https://www.threads.com/@southeastjjin/post/Dg11D59mXxL)의 지역·업종·거리 조회와 지도 이동 흐름을 참고했다. 지도 링크는 상호와 주소를 검색할 수 있게 제공한다. 매장의 현재 가맹 상태는 방문 전에 확인한다.
