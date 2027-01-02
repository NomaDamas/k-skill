# Encar One-Owner Used Car Search (`encar-one-owner-search`)

## What this skill does

엔카(Encar)의 공개 차량 검색 JSON과 공개 보험이력(v1 Readside Record) JSON을 읽기 전용으로 조회하여 **국산차·수입차·전기차 구분 없이 1인 신조(렌터카·영업용·관용 제외) 중고차 매물과 시세**를 찾아준다.

외부 패키지나 `k-skill-proxy` 없이 Python 3.9+ 표준 라이브러리만으로 동작한다.

## When to use

- "엔카에서 1인 신조 중고차 찾아줘"
- "엔카에서 2022년식 QM6 LPG 주행거리 10만km 1인 신조 시세 알려줘"
- "엔카에서 수입차 BMW 5시리즈 1인 신조 매물 추천해줘"
- "엔카에서 테슬라 모델 3나 아이오닉5 전기차 1인 신조 구해줘"
- "엔카 차량 ID 43298126 보험이력이랑 1인 신조 여부 확인해줘"

## When not to use

- 엔카 계정 로그인, 판매자 문의·전화·채팅, 시승 예약, 계약, 결제 등 계정·거래 자동화
- 대량 크롤링, 데이터베이스 구축, 재배포 목적의 반복 수집
- HTTP 403/407/429 차단이나 CAPTCHA·로그인벽을 우회하는 작업

## Prerequisites

- 인터넷 연결
- Python 3.9+
- 개인의 정보 조회 목적에 한정해 사용하며, 사용 전 법적 고지를 확인한다:

```bash
npx -y @nomadamas/k-skill@0 read encar-one-owner-search references/DISCLAIMER.md
```

## Intake & preference rules (필수 사전 확인)

사용자가 조건을 충분히 주지 않았다면 바로 광범위 조회를 돌리지 말고, 아래 항목을 짧고 부담 없이 먼저 물어본다. 이미 사용자가 명시한 항목은 다시 묻지 않는다.

1. **선호 차종/모델 및 연료**: 국산·수입·전기차·하이브리드·LPG·가솔린·디젤 가리지 않고 지원한다. 특정 모델이 없으면 예산·차급·연료 기준으로 좁힌다.
2. **선호 주행거리(키로수)**: 예) 5만km 이하, 8만~12만km 등
3. **선호 연식**: 예) 2021~2023년형, 2022년식
4. **차량 색상 (핵심 정책)**:
   - 기본 우선 색상은 **흰색, 검은색, 쥐색**이다.
   - 사용자가 다른 색상을 언급하지 않았으면 **흰색·검은색·쥐색을 우선으로 조회하되, 은색·청색·빨간색 등 나머지 색상도 함께 볼지 의견을 물어본다.**
   - 사용자가 "색상 상관없음" 또는 특정 색상을 명시하면 `--colors all` 또는 지정 색상으로 조회한다.
5. **기타 요구사항**: 예산(만원), 필수 옵션(통풍시트·선루프·어라운드뷰 등), 무사고 선호 여부 등

## One-owner & rental policy (1인 신조 원칙)

- 기본 조회는 **가능한 렌터카 제외 1인 신조**로 진행한다.
- 1인 신조 판정 기준 (`v1/readside/record/vehicle/{vehicle_id}/open`):
  - `openData == true` (보험이력 공개)
  - 용도이력 없음: `loan == 0`(대여/렌터카 제외), `business == 0`(영업용/택시 제외), `government == 0`(관용 제외)
  - 자동차 번호 변경 `carNoChangeCnt == 0`
  - 소유자 변경 `ownerChangeCnt <= 1` (딜러 상사 매입 이전 1회 허용)
  - 미확정 사고금액 및 전손·침수·도난 특수사고 제외
- 조건에 맞는 1인 신조 매물이 없거나 너무 적을 경우 임의로 렌터카를 섞지 말고, 0건/소수임을 투명하게 안내한 뒤 조건 완화(나머지 색상 포함, 연식·주행거리 확대, 또는 `--include-rent`로 1인 장기렌트 포함 여부)를 물어본다.

## Data surfaces

- 공개 검색 JSON: `https://api.encar.com/search/car/list/premium` (보조: `/general`)
- 공개 보험이력 JSON: `https://api.encar.com/v1/readside/record/vehicle/{vehicle_id}/open`
  - 복사 매물(`ServiceCopyCar == "DUPLICATION"`)의 ID는 404가 반환되므로 `Photo` 경로에서 원본 `vehicle_id`를 추출하고 중복 제거한다.
- 매물 상세 웹 링크: `https://fem.encar.com/cars/detail/{Id}`

## Workflow

1. 사용자 입력에서 차종/제조사/모델(국산·수입·전기차 포함), 연식, 주행거리, 색상, 예산, 기타 요구사항을 추출한다. 누락된 핵심 조건과 **흰색·검은색·쥐색 외 나머지 색상 포함 여부**를 먼저 확인한다.
2. 먼저 `count` 명령으로 조건에 일치하는 전체 매물 수를 확인해 요청 규모를 파악한다.
3. `search`(매물 탐색) 또는 `market`(시세 분석) 명령을 실행한다.
   - 기본 색상은 `흰색,검은색,쥐색`이며, 사용자가 전체 색상을 원하면 `--colors all`을 사용한다.
   - 기본 소유자 모드는 **1인 신조(렌터카 제외)**이며, 순차 조회와 `--delay 0.2` 이상 간격을 유지한다.
   - 국산·수입·전기차를 모두 지원하며 제조사 입력 시 국산(`Y`)/수입(`N`)이 자동 판별된다(제조사 미지정 시 국산+수입 통합 조회).
4. 개별 매물의 보험이력을 정밀 확인해야 할 때는 `record <vehicle_id>`를 사용한다.
5. 최종 답변을 작성할 때는 조건 요약, 시세 요약(평균·중앙값·최소~최대), 각 매물의 연식·주행거리·가격·트림·사고이력과 함께 **실제 클릭해서 들어갈 수 있는 엔카 상세 링크(`https://fem.encar.com/cars/detail/<Id>`)**를 반드시 포함한다.

## Commands

```bash
# 1) 조건별 매물 수 먼저 확인 (국산·수입·전기차 통합 예시: 전기차 + 흰색/검은색/쥐색)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- count --fuel 전기 --mileage-max 80000

# 2) 국산차 1인 신조 검색 + 시세 분석 (기본: 흰색/검은색/쥐색, 렌터카 제외 1인 신조)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- market --manufacturer 르노 --model QM6 --fuel LPG --year 2022 --mileage-min 80000 --mileage-max 120000 --mileage-target 100000

# 3) 수입차 1인 신조 매물 검색 (BMW 5시리즈, 2021~2023년식, 7만km 이하)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- search --manufacturer BMW --model 5시리즈 --year-from 2021 --year-to 2023 --mileage-max 70000 --limit 10

# 4) 전기차 1인 신조 매물 검색 (테슬라 모델 3, 색상 전체 포함 시 --colors all)
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- search --manufacturer 테슬라 --model "모델 3" --fuel 전기 --colors all --mileage-max 80000 --limit 10

# 5) 개별 차량 보험이력 및 1인 신조 여부 단건 확인
npx -y @nomadamas/k-skill@0 exec encar-one-owner-search scripts/encar_one_owner.py -- record 43298126
```

## Output presentation (필수 출력 형식)

사용자에게 결과를 전달할 때 아래 항목을 빠짐없이 정리한다:

- **적용 조건 요약**: 차종/연료, 연식, 주행거리, 적용 색상(`흰색·검은색·쥐색` 또는 사용자 지정), 1인 신조(렌터카 제외) 적용 여부
- **시세 요약** (`market` 조회 시): 매물 수, 평균가, 중앙값, 최소~최대가, 목표 주행거리 기준 구간/선형회귀 추정가 (단위: 만원)
- **추천 매물 목록**: 각 매물마다 모델·트림, 연식, 주행거리(km), 가격(만원), 내차피해 사고이력, 그리고 **클릭 가능한 엔카 상세 링크**
  - 예: `- [더 뉴 QM6 2.0 LPe RE 시그니처 2WD](https://fem.encar.com/cars/detail/43298126) | 2022년형 | 98,712km | 1,550만원 | 1인 신조(소유자변경 0회, 내차피해 0원)`

## Safety and scope

- 개인의 중고차 정보 조회 용도의 읽기 전용 검색·보험이력 확인만 수행한다.
- 로그인, 문의·채팅, 시승 예약, 계약, 결제 등 외부 상태를 바꾸는 자동화는 수행하지 않는다.
- 공격적 병렬 호출이나 대량 크롤링을 하지 않으며, 순차 조회와 요청 간 지연(`--delay`) 및 확인 건수 상한(`--max-check`)을 유지한다.
- HTTP 403/407/429 차단, CAPTCHA, 로그인벽이 감지되면 우회하지 않고 즉시 중단하여 사용자에게 알린다.

## Failure modes

- 엔카 CloudFront WAF 요청 제한으로 HTTP 407 또는 429가 발생할 수 있다. 이 경우 재시도 폭주를 피하고 즉시 중단한 뒤, 잠시 대기하거나 연식·주행거리·예산 조건을 좁혀 다시 조회하도록 안내한다.
- 보험이력이 비공개(`openData: false` 또는 HTTP 404)인 매물은 1인 신조 여부를 확정할 수 없으므로 자동 제외된다.
- 엔카 내부 `ModelGroup` 표기가 사용자 입력과 다를 수 있다(예: `아이오닉 5` → `아이오닉5`). 0건이 나오면 `--model` 대신 `--keyword`로 필터링하거나 제조사+연료 기준으로 먼저 확인한다.
- 매물은 실시간으로 판매·가격 변동될 수 있으므로 반드시 클릭 가능한 `detail_url`에서 최신 상태를 확인하도록 안내한다.

## Done when

- 누락된 선호 조건(주행거리·연식·기타 요구사항 및 흰색/검은색/쥐색 외 색상 포함 여부)을 확인했거나 사용자 입력에 이미 포함되어 있었다.
- 가능한 렌터카 제외 1인 신조 기준으로 조회를 수행하고, 적용된 필터(색상·국산/수입/전기차 포함)를 명시했다.
- 결과의 모든 매물에 클릭 가능한 실제 엔카 상세 링크(`https://fem.encar.com/cars/detail/<Id>`)를 포함했다.
- 로그인·문의·결제·차단 우회 동작을 수행하지 않았다.
