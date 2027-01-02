# 엔카 1인 신조 중고차 검색·시세 분석 가이드 (`encar-one-owner-search`)

엔카(Encar) 공개 검색 JSON과 공개 보험이력(v1 Readside Record) JSON을 읽기 전용으로 조회하여 **국산차·수입차·전기차 구분 없이 1인 신조(렌터카·영업용·관용 제외) 중고차 매물과 시세**를 조회하는 스킬입니다.

## 사용 시나리오

- "엔카에서 1인 신조 중고차 구해줘"
- "2022년식 QM6 LPG 주행거리 10만km 기준 1인 신조 시세랑 추천 매물 링크 알려줘"
- "엔카에서 BMW 5시리즈 2021~2023년식 7만km 이하 1인 신조 찾아줘"
- "테슬라 모델 3나 아이오닉5 전기차 1인 신조 매물 추천해줘"
- "엔카 차량 ID 43298126 보험이력 및 1인 신조 여부 확인해줘"

## 사전 조건 확인 및 기본 정책

조회 전 누락된 선호 조건을 먼저 확인하고 아래 기본 정책을 적용합니다.

1. **선호 조건 확인**: 차종/모델(국산·수입·전기차 제한 없음), 선호 주행거리(키로수), 선호 연식, 기타 요구사항(예산·연료·필수 옵션)
2. **색상 우선 정책**: 기본 우선 색상은 **흰색, 검은색, 쥐색**이며, 나머지 색상(은색·청색 등)을 포함할지 사용자 의견을 먼저 물어봅니다.
3. **1인 신조 기본(렌터카 제외)**: 대여/렌터카(`loan > 0`)·영업용(`business > 0`)·관용(`government > 0`) 이력이 없고 번호변경 0회, 소유자변경 1회 이하(딜러 상사 매입 이전 허용), 미확정·전손/침수/도난 사고가 없는 차량을 우선 선별합니다.
4. **클릭 가능한 엔카 링크**: 모든 매물 결과에 `https://fem.encar.com/cars/detail/<Id>` 상세 링크를 포함합니다.

## 구현 표면

브라우저 자동화, 로그인, 문의·채팅, 시승 예약, 계약, 결제 자동화를 사용하지 않으며, Python 3.9+ 표준 라이브러리만으로 동작합니다.

1. 공개 검색 JSON: `https://api.encar.com/search/car/list/premium` (보조 `/general`)
2. 공개 보험이력 JSON: `https://api.encar.com/v1/readside/record/vehicle/{vehicle_id}/open`
3. 매물 상세 링크: `https://fem.encar.com/cars/detail/{Id}`

## 로컬 실행

```bash
# 매물 수 확인 (국산+수입 전기차, 기본 우선 색상 흰색/검은색/쥐색)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- count --fuel 전기 --mileage-max 80000

# 1인 신조 매물 검색 (수입차 예시)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- search --manufacturer BMW --model 5시리즈 --year-from 2021 --year-to 2023 --mileage-max 70000 --limit 10

# 1인 신조 시세 분석 (국산 LPG 예시)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- market --manufacturer 르노 --model QM6 --fuel LPG --year 2022 --mileage-min 80000 --mileage-max 120000 --mileage-target 100000

# 나머지 색상까지 전체 포함 (--colors all)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- search --manufacturer 테슬라 --model "모델 3" --fuel 전기 --colors all --limit 10

# 단일 차량 보험이력 조회
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- record 43298126
```

## 제한사항

- 개인의 중고차 정보 조회 용도의 읽기 전용 검색·보험이력 확인만 지원하며, 로그인·문의·채팅·구매·결제 자동화는 실행하지 않습니다.
- 과도한 요청이나 병렬 대량 크롤링을 피하기 위해 순차 조회(`--delay 0.2`)와 확인 건수 상한(`--max-check`)을 적용합니다.
- HTTP 403/407/429 차단 신호가 확인되면 우회하지 않고 즉시 중단합니다.
- 매물 가격과 판매 상태는 실시간으로 변동될 수 있으므로 반드시 함께 제공되는 클릭 가능한 엔카 상세 링크(`detail_url`)에서 최신 상태를 확인하세요.
