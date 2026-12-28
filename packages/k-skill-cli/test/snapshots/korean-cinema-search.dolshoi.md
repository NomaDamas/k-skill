# korean-cinema-search — assembled instructions

Runtime mode: dolshoi (CloakBrowser available)

## Runtime rules

- Detect capabilities, not product names. Dolshoi credential mode is active only when `DOLSHOI_ACTION_BROKER_URL` is set and `vault-run` is available; CloakBrowser mode is active when the built-in browser tool identifies CloakBrowser or `CLOAKBROWSER_PEEK_TOKEN` is set.
- When the user asks for an action and the official surface supports it lawfully, continue beyond lookup through reversible preparation and execution. Do not declare completion at a result list, deep link, or handoff when the action can still be carried out.
- Immediately before an irreversible external side effect such as payment, message/email delivery, final submission, cancellation, account mutation, or public posting, call `clarify` with the exact target, amount/payload, and effect. Execute only after approval; do not ask again for already-approved reversible steps.
- Preserve hard boundaries for law, required physical presence, CAPTCHA, identity proofing, electronic signatures, and unsupported official surfaces. In those cases, complete the furthest lawful supported step and open or prepare the exact next official step for the user.
- Before using k-skill CLI tools, run `npx -y @nomadamas/k-skill@0 update` so the CLI and all coding-agent skill installs (including `~/.agents/skills`) are current.
- When booking is requested, continue past search results: use vault-backed login on the official surface, select the requested date/slot/seat, and complete reversible reservation or hold steps instead of stopping at a link.
- A successful reversible reservation or seat hold is a completed booking step: report the confirmation and any purchase deadline. If payment is required, call `clarify` with the exact itinerary/slot, party, seat/option, and total, then pay after approval and verify the receipt.

## Bundled asset access

- Execute bundled helpers only through `npx -y @nomadamas/k-skill@0 exec korean-cinema-search scripts/<file> -- <args>`; do not assume a repository-relative or installed-skill-relative path.
- Resolve an asset path with `npx -y @nomadamas/k-skill@0 path korean-cinema-search <relative-path>` only when another tool explicitly requires a filesystem path.
- Read bundled references through `npx -y @nomadamas/k-skill@0 read korean-cinema-search references/<file>`.

# Korean Cinema Search

## What this skill does

upstream 원본 [`hmmhmmhm/daiso-mcp`](https://github.com/hmmhmmhm/daiso-mcp) 와 npm package [`daiso`](https://www.npmjs.com/package/daiso) 를 사용해 **CGV, 메가박스, 롯데시네마 영화관 검색, 상영작, 시간표, 잔여석 조회**를 안내한다.

이 저장소는 upstream 코드를 vendoring 하지 않는다. 기본 경로는 **MCP 서버를 직접 설치하지 않고 CLI로 먼저 확인하는 방식**이다.

upstream 은 2026-12 에 공개 원격 서버(`https://mcp.aka.page`)의 운영을 종료했다. `daiso` 2.x CLI 는 사용자 PC 에서 각 영화관에 직접 요청하는 로컬 실행 방식이다.

- 키 없이도 CGV·메가박스·롯데시네마 시간표와 잔여석을 조회할 수 있다.
- 다만 `코엑스`, `월드타워` 같은 지명 키워드를 좌표로 바꾸려면 카카오·네이버 API 키가 필요하다. 키가 없으면 메가박스·롯데시네마 키워드 조회는 `위치를 좌표로 변환하지 못했습니다` 로 실패한다.
- 그래서 기본 흐름은 **좌표나 지점 코드로 극장을 먼저 정한 뒤 시간표·잔여석을 조회**하는 것이다.

핵심 조회 경로:

- CGV: `/api/cgv/theaters`, `/api/cgv/movies`, `/api/cgv/timetable`
- 메가박스: `/api/megabox/theaters`, `/api/megabox/movies`, `/api/megabox/seats`
- 롯데시네마: `/api/lottecinema/theaters`, `/api/lottecinema/movies`, `/api/lottecinema/seats`
- health check: `npx --yes daiso@2 health`

## When to use

- "강남 근처 CGV 찾아줘"
- "오늘 메가박스 코엑스 상영작 알려줘"
- "롯데시네마 월드타워 잔여석 확인해줘"
- "주변 영화관 시간표 비교해줘"

## When not to use

- 예매, 결제, 좌석 선점, 로그인 자동화
- 영화관 계정이나 멤버십 권한이 필요한 기능
- upstream 서버 코드를 이 저장소에 복사해서 유지하려는 경우

## Prerequisites

- 인터넷 연결
- Node.js 22 이상 (`daiso` 2.x 의 `engines.node` 는 `>=22`)
- `npx` 또는 `npm`
- 필요하면 `git`
- 선택: 카카오 REST API 키. 있으면 `npx --yes daiso@2 setup kakao` 로 한 번 설정해 두고 지명 키워드 검색과 CGV 주변 검색을 그대로 쓸 수 있다. 키는 채팅이나 명령 인자에 넣지 않는다.

## Preferred setup: CLI first

먼저 MCP 연결이 아니라 upstream CLI로 확인한다.

날짜가 있는 요청은 Asia/Seoul 기준 `YYYYMMDD` 로 정규화하고 `--playDate <YYYYMMDD>` 를 항상 붙인다. 사용자가 오늘이라고 말하거나 날짜를 생략하면 KST 오늘 날짜를 계산한다.

```bash
npx --yes daiso@2 health
npx --yes daiso@2 get /api/cgv/theaters --keyword 강남 --limit 5 --json
npx --yes daiso@2 get /api/cgv/theaters --regionCode 01 --json
npx --yes daiso@2 get /api/cgv/movies --keyword 강남 --playDate <YYYYMMDD> --json
npx --yes daiso@2 get /api/cgv/timetable --keyword 강남 --playDate <YYYYMMDD> --json
npx --yes daiso@2 get /api/cgv/timetable --theaterCode 0013 --playDate <YYYYMMDD> --json
npx --yes daiso@2 get /api/megabox/theaters --lat <위도> --lng <경도> --limit 5 --json
npx --yes daiso@2 get /api/megabox/movies --theaterId 1351 --playDate <YYYYMMDD> --json
npx --yes daiso@2 get /api/megabox/seats --theaterId 1351 --playDate <YYYYMMDD> --limit 10 --json
npx --yes daiso@2 get /api/lottecinema/theaters --lat <위도> --lng <경도> --limit 5 --json
npx --yes daiso@2 get /api/lottecinema/movies --theaterId 1016 --playDate <YYYYMMDD> --json
npx --yes daiso@2 get /api/lottecinema/seats --theaterId 1016 --playDate <YYYYMMDD> --limit 10 --json
```

`1351` 은 메가박스 코엑스, `1016` 은 롯데시네마 월드타워, `0013` 은 CGV 용산아이파크몰 예시다. 실제 값은 극장 후보 조회 결과에서 고른다.

반복 사용이면 전역 설치도 가능하다.

```bash
npm install -g daiso@2
export NODE_PATH="$(npm root -g)"
daiso health
```

## Fallback: clone the original repository

버전 고정이나 원본 확인이 필요하면 원본 저장소를 clone 해서 build 결과물 `dist/bin.js` 를 직접 실행한다.

```bash
git clone https://github.com/hmmhmmhm/daiso-mcp.git
cd daiso-mcp
npm install
npm run build
node dist/bin.js health
node dist/bin.js get /api/cgv/theaters --keyword 강남 --limit 5 --json
node dist/bin.js get /api/cgv/timetable --keyword 강남 --playDate <YYYYMMDD> --json
node dist/bin.js get /api/megabox/seats --theaterId 1351 --playDate <YYYYMMDD> --limit 10 --json
node dist/bin.js get /api/lottecinema/seats --theaterId 1016 --playDate <YYYYMMDD> --limit 10 --json
```

## Required inputs

### 1. Cinema chain

체인이 없으면 먼저 묻는다.

- 권장 질문: `어느 영화관을 볼까요? CGV, 메가박스, 롯데시네마 중 하나를 알려주세요.`

### 2. Theater or area keyword

지역이나 지점명이 없으면 바로 조회하지 말고 기준 위치를 받는다.

- 권장 질문: `어느 지역이나 지점을 기준으로 볼까요? 예: 강남, 코엑스, 월드타워`

### 3. Movie title when seats are requested

잔여석 질문인데 영화명이 없으면 먼저 영화 후보를 조회하거나 영화명을 물어본다.

### 4. Date

사용자가 날짜를 말하면 그 날짜를 우선한다. 날짜가 없으면 Asia/Seoul 기준 오늘을 `YYYYMMDD` 로 계산해 `--playDate <YYYYMMDD>` 로 넘긴다.

| 체인 | 후보 조회 | 상영작 | 시간표 또는 잔여석 | 날짜 |
| --- | --- | --- | --- | --- |
| CGV | 공식 지점명 `keyword` 또는 `regionCode`, 선택 `limit` | `keyword` 또는 `theaterCode`, `playDate` | `keyword` 또는 `theaterCode`, `movieCode`, `playDate` | 필수로 명시 |
| 메가박스 | `lat`·`lng` (키가 있으면 `keyword`), 선택 `limit` | `theaterId`, `playDate` | `theaterId`, `movieId`, `playDate` | 필수로 명시 |
| 롯데시네마 | `lat`·`lng` (키가 있으면 `keyword`), 선택 `limit` | `theaterId`, `playDate` | `theaterId`, `movieId`, `playDate` | 필수로 명시 |

## Workflow

### 1. Check health

```bash
npx --yes daiso@2 health
```

`mode: local` 이면 로컬 실행이다. 명령은 `daiso@2` 로 고정한다. 전역에 1.x 가 설치된 PC 에서는 버전 없는 `npx --yes daiso` 가 그 1.x 를 실행해 이미 종료된 원격 서버로 요청한다.

### 2. Resolve theater candidates

메가박스·롯데시네마는 좌표로 찾는다. 사용자가 말한 장소를 `kakao-map` 스킬의 키워드 검색(k-skill-proxy 경유, 사용자 키 불필요)으로 좌표로 바꾼 뒤 `documents[0].y` 를 `--lat`, `documents[0].x` 를 `--lng` 로 넘긴다.

```bash
curl -fsS --get "${KSKILL_PROXY_BASE_URL:-https://k-skill-proxy.nomadamas.org}/v1/kakao-map/search/keyword" \
  --data-urlencode 'q=메가박스 코엑스' --data-urlencode 'size=1'
npx --yes daiso@2 get /api/megabox/theaters --lat <위도> --lng <경도> --limit 5 --json
npx --yes daiso@2 get /api/lottecinema/theaters --lat <위도> --lng <경도> --limit 5 --json
```

CGV 는 좌표 검색에 `KAKAO_REST_API_KEY` 가 필요하다. 키가 없으면 공식 지점명(`강남`, `홍대`, `용산아이파크몰`)으로 찾거나, 지역 목록(`01` 서울, `02` 경기)에서 지점명을 골라 `theaterCode` 를 쓴다. `강남역`, `용산` 처럼 공식 지점명과 다르면 찾지 못한다.

```bash
npx --yes daiso@2 get /api/cgv/theaters --keyword 강남 --limit 5 --json
npx --yes daiso@2 get /api/cgv/theaters --regionCode 01 --json
```

후보가 여러 개면 상위 2개에서 3개만 요약하고 다시 확인받는다.

### 3. Resolve movie candidates

```bash
npx --yes daiso@2 get /api/cgv/movies --keyword 강남 --playDate <YYYYMMDD> --json
npx --yes daiso@2 get /api/lottecinema/movies --theaterId 1016 --playDate <YYYYMMDD> --json
```

영화 후보가 많으면 제목과 등급만 짧게 정리한다.

### 4. Check timetable or seats

CGV는 시간표 중심으로 본다.

```bash
npx --yes daiso@2 get /api/cgv/timetable --keyword 강남 --playDate <YYYYMMDD> --json
npx --yes daiso@2 get /api/cgv/timetable --theaterCode 0013 --playDate <YYYYMMDD> --json
```

CGV 공개 endpoint가 `503 CGV_UPSTREAM_UNAVAILABLE`을 반환하면 CGV 공식 웹사이트
(`https://www.cgv.co.kr`)를 브라우저 사용 스킬로 대체 조회한다. 이때도 공개 상영정보
조회만 수행하고, 로그인·예매·결제는 진행하지 않는다. 공식 웹사이트에서 비정상 접속
차단, CAPTCHA, 브라우저 검증 또는 유사한 접근 제한이 표시되면 이를 우회하지 말고
CGV 조회를 중단한다.

메가박스와 롯데시네마는 잔여석 endpoint를 사용할 수 있다.

```bash
npx --yes daiso@2 get /api/megabox/seats --theaterId 1351 --playDate <YYYYMMDD> --limit 10 --json
npx --yes daiso@2 get /api/lottecinema/seats --theaterId 1016 --playDate <YYYYMMDD> --limit 10 --json
```

여러 지점을 비교할 때는 지점별로 한 번씩 순서대로 조회한다. 같은 체인에 짧은 시간에 많은 요청을 동시에 보내면 영화관 쪽에서 접속이 제한될 수 있다.

### 5. Respond conservatively

최종 응답은 짧게 정리한다.

- 영화관 체인
- 기준 지역이나 지점
- 상영작 또는 선택 영화
- 시간표와 잔여석
- 조회 시각과 공개 endpoint 특성상 변동 가능하다는 점

예매와 결제는 자동화하지 않는다.

## Done when

- `hmmhmmhm/daiso-mcp` 원본 repo와 `daiso` CLI 사용 경로를 명시했다.
- MCP 서버를 직접 설치하는 대신 CLI first 흐름을 제시했다.
- CGV, 메가박스, 롯데시네마 조회 범위를 구분했다.
- 영화관 검색, 상영작, 시간표, 잔여석 중 필요한 호출을 실제로 안내했다.
- 예매와 결제 자동화가 범위 밖임을 명시했다.

## Failure modes

- CGV 공개 endpoint가 CGV 원본 서비스의 봇 차단·접속 제한을 받으면 `503 CGV_UPSTREAM_UNAVAILABLE`을 반환할 수 있다. 이 응답은 skill 또는 CLI 입력 오류가 아니라 upstream 접근 실패이므로 CGV 공식 웹사이트를 브라우저 사용 스킬로 대체 조회한다. 공식 웹사이트에서도 차단, CAPTCHA, 브라우저 검증 또는 유사한 접근 제한이 표시되면 우회하지 말고 중단한다.
- `위치를 좌표로 변환하지 못했습니다: <키워드>`: 카카오·네이버 키가 없어서 지명 키워드를 좌표로 바꾸지 못한 것이다. `kakao-map` 스킬로 좌표를 구해 `--lat --lng` 로 다시 조회하거나, 사용자가 원하면 `daiso setup kakao` 로 키를 설정한다.
- `CGV 주변 검색에 KAKAO_REST_API_KEY가 필요합니다`: CGV 는 좌표 검색에 카카오 키가 필요하다. 공식 지점명이나 `--regionCode` 목록의 `theaterCode` 로 조회한다.
- `서버 상태 확인 중 오류 발생: fetch failed`: 전역에 설치된 `daiso` 1.x 가 종료된 원격 서버로 요청한 것이다. `npx --yes daiso@2 ...` 로 실행하거나 `npm install -g daiso@2` 로 전역 설치를 올린다.
- 지역 키워드가 넓으면 다른 지점이 섞일 수 있다.
- 시간표와 잔여석은 시점에 따라 달라진다.
- CGV 는 `theaterCode`·`movieCode`, 메가박스·롯데시네마는 `theaterId`·`movieId` 를 쓴다. 이 값이 있으면 keyword보다 우선한다.

## Notes

- 원본 프로젝트: `https://github.com/hmmhmmhm/daiso-mcp`
- npm package: `https://www.npmjs.com/package/daiso`
- 로컬 전환 안내: `https://github.com/hmmhmmhm/daiso-mcp/blob/main/docs/local-cli-migration.md`
- 이 저장소는 upstream 코드를 vendoring 하지 않고 skill/docs만 유지한다.
