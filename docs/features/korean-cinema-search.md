# 영화관 검색 가이드

원본 [`hmmhmmhm/daiso-mcp`](https://github.com/hmmhmmhm/daiso-mcp) 와 npm package [`daiso`](https://www.npmjs.com/package/daiso) 를 사용해 CGV, 메가박스, 롯데시네마의 영화관 검색, 상영작, 시간표, 잔여석 조회를 한다.

## 원격 서버 종료와 로컬 실행

- upstream 은 2026-12 에 공개 원격 서버(`https://mcp.aka.page`)의 운영을 종료했다. `daiso` 2.x 는 사용자 PC 에서 각 영화관에 직접 요청한다.
- Node.js 22 이상이 필요하다(`engines.node` 가 `>=22`).
- 명령은 `npx --yes daiso@2 ...` 로 버전을 고정한다. 전역에 1.x 가 설치돼 있으면 버전 없는 `npx --yes daiso` 가 1.x 를 실행해 `서버 상태 확인 중 오류 발생: fetch failed` 로 실패한다.
- 키 없이도 시간표·잔여석은 조회된다. 다만 지명 키워드를 좌표로 바꾸려면 카카오·네이버 키가 필요해서, 키가 없으면 메가박스·롯데시네마 키워드 조회가 `위치를 좌표로 변환하지 못했습니다` 로 실패한다.
- 그래서 기본 흐름은 `kakao-map` 스킬로 좌표를 구하거나 CGV 지점 코드를 골라 극장을 먼저 정하는 것이다. 카카오 키가 있는 사용자는 `npx --yes daiso@2 setup kakao` 로 설정하면 키워드 검색을 그대로 쓸 수 있다.

## 가장 중요한 규칙

`k-skill` 안에 별도 영화관 수집기를 추가하지 않는다.

기본 경로는 **MCP 서버를 직접 설치하지 않고 CLI로 먼저 확인하는 방식**이다.

1. `npx --yes daiso@2 ...`
2. 필요하면 `git clone https://github.com/hmmhmmhm/daiso-mcp.git && cd daiso-mcp && npm install && npm run build`
3. clone fallback에서는 `node dist/bin.js ...`

## 빠른 확인

날짜가 있는 요청은 Asia/Seoul 기준 `YYYYMMDD` 로 정규화하고 `--playDate <YYYYMMDD>` 를 항상 붙인다. 예를 들어 오늘을 물으면 KST 오늘 날짜를 계산해서 넣는다.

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

`1351` 은 메가박스 코엑스, `1016` 은 롯데시네마 월드타워, `0013` 은 CGV 용산아이파크몰 예시다. `<위도>`·`<경도>` 는 `kakao-map` 스킬의 키워드 검색 결과 `documents[0].y`·`documents[0].x` 를 쓴다.

## 원본 저장소 clone fallback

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

## 입력값

- 체인: CGV, 메가박스, 롯데시네마
- 지역 또는 지점: 강남, 코엑스, 월드타워 등
- 영화명: 잔여석이나 시간표를 특정 영화로 좁힐 때 사용
- 날짜: 사용자가 날짜를 말하면 그 날짜를 우선하고, 없으면 Asia/Seoul 기준 오늘을 `YYYYMMDD` 로 계산한다.

| 체인 | 후보 조회 | 상영작 | 시간표 또는 잔여석 | 날짜 |
| --- | --- | --- | --- | --- |
| CGV | 공식 지점명 `keyword` 또는 `regionCode`, 선택 `limit` | `keyword` 또는 `theaterCode`, `playDate` | `keyword` 또는 `theaterCode`, `movieCode`, `playDate` | 필수로 명시 |
| 메가박스 | `lat`·`lng` (키가 있으면 `keyword`), 선택 `limit` | `theaterId`, `playDate` | `theaterId`, `movieId`, `playDate` | 필수로 명시 |
| 롯데시네마 | `lat`·`lng` (키가 있으면 `keyword`), 선택 `limit` | `theaterId`, `playDate` | `theaterId`, `movieId`, `playDate` | 필수로 명시 |

## 사용 흐름

1. `npx --yes daiso@2 health` 로 `mode: local` 인지 확인한다.
2. `/api/cgv/theaters`, `/api/megabox/theaters`, `/api/lottecinema/theaters` 로 영화관 후보를 찾는다. 메가박스·롯데시네마는 `kakao-map` 스킬로 구한 좌표를 `--lat <위도> --lng <경도>` 로 넘긴다. CGV 는 공식 지점명(`강남`, `홍대`, `용산아이파크몰`)이나 지역 목록(`--regionCode 01` 서울, `02` 경기)에서 `theaterCode` 를 고른다.
3. 날짜 표현은 Asia/Seoul 기준 `YYYYMMDD` 로 바꾼다.
4. `/api/cgv/movies`, `/api/megabox/movies`, `/api/lottecinema/movies` 로 상영작을 확인한다.
5. CGV는 `/api/cgv/timetable` 로 시간표를 본다.
6. 메가박스와 롯데시네마는 `/api/megabox/seats`, `/api/lottecinema/seats` 로 잔여석을 본다.
7. 여러 지점을 비교할 때는 지점별로 순서대로 조회한다. 같은 체인에 동시에 많은 요청을 보내면 접속이 제한될 수 있다.
8. 예매와 결제는 자동화하지 않는다.

CGV endpoint가 `503 CGV_UPSTREAM_UNAVAILABLE`을 반환하면 CGV 공식 웹사이트
(`https://www.cgv.co.kr`)를 브라우저 사용 스킬로 대체 조회한다. 공식 웹사이트에서도
비정상 접속 차단, CAPTCHA, 브라우저 검증 또는 유사한 접근 제한이 표시되면 우회하지
않고 CGV 조회를 중단한다. 이 fallback은 공개 상영정보 조회에만 사용하며 로그인·예매·결제는
진행하지 않는다.

## 응답 원칙

- 기준 체인과 지점을 먼저 쓴다.
- 상영작과 시간표는 필요한 만큼만 보여준다.
- 잔여석은 조회 시점의 참고값으로 말한다.
- 영화관 공식 앱이나 웹에서 예매 직전 다시 확인하라고 안내한다.

## 실패 모드

- CGV 공개 endpoint가 CGV 원본 서비스의 봇 차단·접속 제한을 받으면 `503 CGV_UPSTREAM_UNAVAILABLE`을 반환할 수 있다. 이 응답은 skill 또는 CLI 입력 오류가 아니라 upstream 접근 실패이므로 CGV 공식 웹사이트를 브라우저 사용 스킬로 대체 조회한다. 공식 웹사이트에서도 차단, CAPTCHA, 브라우저 검증 또는 유사한 접근 제한이 표시되면 우회하지 말고 중단한다.
- `위치를 좌표로 변환하지 못했습니다: <키워드>` 는 카카오·네이버 키가 없어서 생긴다. `kakao-map` 스킬로 좌표를 구해 `--lat --lng` 로 다시 조회하거나, 사용자가 원하면 `daiso setup kakao` 로 키를 설정한다.
- `CGV 주변 검색에 KAKAO_REST_API_KEY가 필요합니다` 가 나오면 공식 지점명이나 `--regionCode` 목록의 `theaterCode` 로 조회한다. `강남역`, `용산` 처럼 공식 지점명과 다르면 찾지 못한다.
- `서버 상태 확인 중 오류 발생: fetch failed` 는 전역 `daiso` 1.x 가 종료된 원격 서버로 요청한 것이다. `npx --yes daiso@2 ...` 로 실행한다.
- 넓은 지역 키워드는 여러 지점을 섞을 수 있다.
- 시간표와 잔여석은 빠르게 바뀔 수 있다.
- CGV 는 `theaterCode`·`movieCode`, 메가박스·롯데시네마는 `theaterId`·`movieId` 를 쓴다. 이 값이 있으면 keyword보다 우선한다.

## 출처

- 원본 repo: `https://github.com/hmmhmmhm/daiso-mcp`
- npm package: `https://www.npmjs.com/package/daiso`
- 로컬 전환 안내: `https://github.com/hmmhmmhm/daiso-mcp/blob/main/docs/local-cli-migration.md`
- 아래 `mcp.aka.page` 경로는 2026-12 운영 종료. 같은 경로를 로컬 CLI 의 `daiso get` 으로 호출한다.
- CGV theaters API: `https://mcp.aka.page/api/cgv/theaters`
- CGV movies API: `https://mcp.aka.page/api/cgv/movies`
- CGV timetable API: `https://mcp.aka.page/api/cgv/timetable`
- Megabox theaters API: `https://mcp.aka.page/api/megabox/theaters`
- Megabox movies API: `https://mcp.aka.page/api/megabox/movies`
- Megabox seats API: `https://mcp.aka.page/api/megabox/seats`
- Lotte Cinema theaters API: `https://mcp.aka.page/api/lottecinema/theaters`
- Lotte Cinema movies API: `https://mcp.aka.page/api/lottecinema/movies`
- Lotte Cinema seats API: `https://mcp.aka.page/api/lottecinema/seats`
