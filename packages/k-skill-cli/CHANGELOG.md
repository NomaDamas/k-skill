# @nomadamas/k-skill

## 0.13.0

### Minor Changes

- 24ddfb5: 공모아뷰(gongmoaview.com) 공식 원격 MCP 서버를 인증 없이 직접 호출해 접수 중인 공모전·대외활동·교육 공고를 조건으로 검색하고 공고 한 건을 조회하는 `gongmoaview-contests` 스킬을 추가합니다.
- 0489728: 미국·한국 거래 캘린더별로 주간 완료 세션을 독립 판별해 글로벌 금리·증시·FX·원자재·한국 시장과 차주 경제 일정을 6개 고정 섹션과 참고 출처로 정리하는 `macro-weekly-briefing` 스킬과 `weekly_market_data.py` 헬퍼를 CLI 번들에 추가합니다.
- b73d7b8: `multi-asset-morning-briefing` 스킬 ID를 `macro-morning-briefing`으로 변경합니다. 조회 범위·워크플로·출력 형식은 그대로 유지합니다.

### Patch Changes

- 3ccb9af: boim-business-search: 보임이 2026-12-16에 입찰 공고와 조달 실적 업체 카드를 종료해, 스킬 설명·예시·응답 구조를 현재 기능(전국 업체, 직접 등록한 업체 카드, 전통시장·장날) 기준으로 고쳤다.
- 8c3de58: 부트페이 알림톡 발송 스킬(`bootpay-alimtalk`)을 추가한다. 공식·자체 템플릿 조회, 필수 변수·발송 제외·예약 시각 검사 미리보기, 승인 후 단건·벌크 발송과 결과 조회를 로컬 BYOK 방식으로 처리한다.
- d50495a: `daangn-realty-search`가 2026-11 당근부동산 지도 페이지의 TanStack Router SSR 스트림(`$tsr`)에서 매물을 다시 읽습니다(구 `window.RELAY_STORE`는 fallback). `tradePrice`를 거래유형별 보증금·매매가로 매핑하고, 용도·거래·직거래 필터를 경로 slug로 서버에 넘기며, `가양1동`·`등촌1동` 같은 행정동 이름을 법정동으로 바꿔 서울 우선으로 해석합니다.
- 236df88: `flight-ticket-search` 런타임 부트스트랩이 Windows에서 동작하도록 고칩니다. venv 인터프리터를 Windows에서는 `Scripts/python.exe`로 찾고, `os.execve` 대신 하위 프로세스로 재실행해 종료 코드를 전달합니다. 또 최신 `primp`가 `fast-flights==2.2`의 `impersonate="chrome_126"`을 거부해 모든 OS에서 검색이 `Invalid impersonate` 오류로 실패하던 문제를 `primp==0.14.0` 고정으로 막고, 버전이 다른 기존 캐시 venv는 자동으로 다시 맞춥니다.
- 2a9985b: `k-schoollunch-menu` 에 전남광주통합특별시교육청(나이스 F10·Q10 분리) 조회 안내를 추가하고, 프록시가 통합 명칭을 `(광주)`/`(전남)` 접미사로 F10/Q10에 매핑하며 괄호 없는 통합 명칭은 `ambiguous_education_office`로 안내합니다.
- f8b3d91: `nts-business-registration` 안내에 개업일·업력 조회 한계를 명시합니다. 상태조회 응답에는 개업일(`start_dt`)이 없고 진위확인은 이미 아는 개업일을 검증만 한다는 점, 법인 설립일·국민연금 사업장 적용일·LOCALDATA 인허가일자는 사업자등록 개업일과 다른 날짜라는 점, 민간 집계 사이트를 자동 fallback으로 쓰지 않는다는 점을 안내합니다.
- b565940: Remove the `hola-poke-yeoksam` skill and its bundled CLI assets. The upstream service ended on 2026-10-11 (remote MCP server and event entry are no longer operated), so the skill no longer asks users for a phone number to enter the event.

## 0.12.0

### Minor Changes

- b29827c: `retention-corp/kakao-sync-signup` (MIT) 기반 카카오싱크 간편가입·카카오톡 채널 설정 스킬 `kakao-sync-signup`을 CLI 번들에 추가합니다. 9개 심사·콘솔 레퍼런스와 `precheck.py`, `console-helpers.mjs`, `clean-shot.mjs`, `scan-shots.swift` 헬퍼를 동봉합니다.

### Patch Changes

- 8bfd497: Replace curl invocation in `bccard-eatpl-search` skill instructions with a bundled Node.js `fetch` helper (`scripts/eatpl-search.mjs`) using a dedicated non-curl User-Agent.

## 0.11.2

### Patch Changes

- 1e41cb0: `highway-traffic-status`의 CCTV 조회가 개인 ITS 키의 정상 JSON 응답을 인증키 오류로 처리하지 않고 XML과 동일한 카메라 메타데이터로 정규화합니다.
- 1843781: `kamis-food-price`에서 `p_regday`를 생략하면 KST 기준 최근 조사일을 하루씩 되짚어 찾고, 응답 `query.p_regday`에 실제 사용한 조사일을 담아 반환하도록 고칩니다. 그전에는 `p_regday`를 생략하면 proxy가 조사일을 넘기지 않아 KAMIS가 `001`(자료 없음)만 돌려주고 조사일을 명시해야만 실제 시세가 나왔습니다.
- d448466: `kosis-stats` 의 `data` 예시를 실제로 데이터가 반환되는 좁은 슬라이스(기간·`--itm-id`·`--obj-l`)로 고치고, 프록시가 KOSIS 앱 레벨 에러 코드(예: `31`)를 HTTP 200 대신 `400`/`502`/`503` 으로 매핑한다는 안내를 추가합니다.
- 2031557: `naver-news-search` 스킬 문서의 실패 모드를 프록시의 새 오류 규약에 맞춥니다. 네이버 API 4xx/5xx는 이제 프록시가 502 `upstream_error`로 정규화하며(네이버 상태/오류 코드는 `upstream.status_code`, `upstream.error_code`로 보존), 호출 제한은 429 `upstream_rate_limited` + `retry-after`로 안내합니다.
- 86bdd75: Remove the `naver-shopping-search` skill, its bundled CLI assets, and the `/v1/naver-shopping/search` proxy route. Naver announced that the Search shopping/book/specialist-document APIs end on 2026-07-31; the official endpoint now answers 404 `SE05` and the no-key BFF fallback answers HTTP 418. `/v1/naver-news/search` is unaffected.

## 0.11.1

### Patch Changes

- 6c64fa9: 약학정보원(KPIC) 의약품 이름 검색과 코드별 상세 조회를 제공하는 `kpic-drug-search` 스킬을 CLI 번들에 추가합니다. 별도 MCP 서버나 API 키 없이 Node.js helper로 공개 검색 API의 모든 페이지를 수집하고 상세 JSON 원문 필드를 보존합니다.

## 0.11.0

### Minor Changes

- 10078e4: korean-law-search 스킬에 신･구조문대비표 작성(`scripts/amendment_table.js`)을 추가한다. 개정 후 조문 전문만 주면 현행 조문을 k-skill-proxy(`/v1/korean-law/search`·`/detail`)로 가져와 밑줄·`----`·`(생  략)`·`<신  설>` 표기의 대비표 초안을 만들고, `--output` 이면 한글(`.hwpx`) 파일로 저장한다. 엔진은 `chrisryugj/korean-law-mcp`(MIT)에서 이식했다.

## 0.10.4

### Patch Changes

- 721ddee: 보임(BOIM) 업체·입찰 찾기 스킬 추가: 보임 공개 검색 주소(`https://boim.io/search/?q=…&format=json`, 무인증)로 전국 전 업종 업체·공공 조달 실적 업체·공공기관 진행 중 입찰 공고를 한 번에 조회한다. instruction 전용, k-skill-proxy 미사용 (#737)
- f013347: fine-dust-location 헬퍼의 프록시 요청 타임아웃을 20초에서 45초로 늘린다. 정상 report 흐름은 측정소 조회와 측정값 조회를 순차로 호출하며 각 호출이 프록시에서 최대 20초까지 걸릴 수 있어, 20초 클라이언트 타임아웃이 프록시보다 먼저 끊겨 정상 응답을 "프록시 다운"으로 오인하던 경쟁 상태를 제거한다.
- b93fc75: Send KAMIS daily-category filters with the official underscored parameter names, keep legacy aliases as a blank-safe fallback, and fail closed when the upstream condition echo shows a different category or product class.
- 3b7e0c3: `hankookilbo-news` 의 `list_latest_news` `page_num` 이 1부터 시작함을 명시하고, 도구·인자가 불확실할 때 `tools/list` 로 스키마를 확인하는 안내를 추가합니다.
- c72bbe1: 민영주택 청약가점·예치금 참고 스킬(`housing-subscription-reference`)을 번들 참고 CSV 기반으로 정리한다. 런타임 외부 GitHub/개인 저장소 CSV URL과 GitHub `/blob/` fallback을 제거하고, 「주택공급에 관한 규칙」 별표 1·별표 2 값을 2026-10-30 검토일로 스킬에 번들한다. 지역 등급(서울·부산 / 인천·대구·광주·대전·울산 / 그 외), 신청자 주민등록상 거주지역 기준, 반개구간 점수·면적 경계, 배우자 가입기간 50%·최대 3점·합산 상한 17점, 미성년자 최대 5년 규칙을 명시하고, 설명·문서·소스·감사 표·스킬 목록·플러그인 매니페스트를 갱신한다 (#710)
- e136fc8: korea-weather 스킬에 초단기예보(`/v1/korea-weather/vsrt`)·초단기실황(`/v1/korea-weather/now`) route 조회 방법을 추가한다.

## 0.10.3

### Patch Changes

- da1e901: 헤이유미 스킬이 사용 규칙을 `npx -y heyyumi guide`로 헤이유미 서버에서 받아 오게 정리하고, npx가 오래된 사본을 쓰지 않도록 `heyyumi@0` 대신 `heyyumi`로 호출한다. 스킬 설명에 지역·메뉴·조건별 검색과 외국어 질문을 넣었다

## 0.10.2

### Patch Changes

- 47ba7fa: 헤이유미(HeyYumi) 스킬 추가: 헤이유미 공식 CLI(`npx -y heyyumi@0`)로 구글 로그인 한 번(키 불필요)만에 예약 가능한 식당·카페를 검색하고, 사용자 승인(clarify) 후 예약 요청을 보내 사장님 수락/거절/만료까지 확인한다. 실시간 자리·웨이팅 문의 포함. k-skill-proxy 미사용 (#724)

## 0.10.1

### Patch Changes

- d07bc50: 공개 프록시를 호출하는 Python urllib 헬퍼(fine-dust-location, kamis-food-price, mofa-travel-safety)와 korean-transit-route 예제에 명시적 `User-Agent`를 추가해 Cloudflare 1010 차단(#697)을 피한다.

## 0.10.0

### Minor Changes

- f1a3b73: Add privacy-bounded PostHog CLI invocation analytics for unique-user, daily
  volume, DAU/WAU/MAU, and recurrent-use measurement, with a stable anonymous
  identifier, opt-out support, failure isolation, and usage-statistics-only
  documentation.
- 355edbe: `korean-bond-search` 스킬을 추가합니다. SEIBro 채권을 표준 Bond Instrument 필드로 정규화하고, 출처와 확인시각을 유지해 종목명·발행사·ISIN 검색과 조건 비교를 지원합니다.
- 5b159e7: `market-event-impact` 스킬을 추가합니다. 정례·비정형 사건의 핵심 변화와 시장 해석을 공식자료·당시 보도·검증 가격으로 조사하고, 교차자산 전달경로·보조 이벤트 스터디·유사사례·다음 촉매를 한국어로 설명합니다.

### Patch Changes

- d925f16: Bundle `company-analysis` for source-checked Korean and overseas company analysis in six chat sections. Include no-key public filing and quote workflows, three-statement and company-identity checks, deterministic evidence output, and offline edge-case tests.
- 5633c90: `express-bus-booking` KOBUS 시간표 파서가 HTML 주석의 `fnSatsChc(deprTime,...)` 템플릿을 가짜 운행편으로 파싱해 실제 편수를 2배로 반환하던 문제를 수정합니다. 주석과 인라인 템플릿을 먼저 제거하고, 따옴표 인자가 있는 실제 호출만 매칭하며, 필수 인자 수(14)를 못 채운 항목은 결과에서 제외합니다. 또한 `--select-index`가 범위를 벗어나면 `IndexError` 대신 명시적 오류로 종료합니다.
- c74a473: `foresttrip-vacancy`가 로그인 실패를 처리하지 않아 예약 페이지에서 `#srchSido.options`를 평가하다 Playwright `TypeError`로 죽던 문제를 수정합니다. 로그인 후 로그인 폼 잔존 여부로 실패를 판별해 `KSKILL_FORESTTRIP_ID`/`KSKILL_FORESTTRIP_PASSWORD` 확인, CAPTCHA 수동 처리, `--refresh-session` 재시도를 안내하는 `SystemExit`으로 종료하고, 조회 전에 `#srchSido`·`#srchInstt` 존재를 검증합니다.
- 7b5eae9: Bundle `government-bond-analysis` for verified Korean and U.S. Treasury yield comparisons, consistent chat and report output, official event schedules, and replayable evidence.
- 82a0f36: `korean-bond-search`가 실제 SEIBro 상세 화면의 `선후순위 구분` 헤더를 인식하지 못해 선후순위를 `미확인`으로 표시하던 문제를 수정하고, 상세 chat 출력의 채권 유형을 검색 표와 같이 한국어(`금융채` 등)로 표시합니다.

  또한 `options` 명령이 `convertible`/`exchangeable`/`warrant_attached`를 누락해 CB/EB/BW를 `미확인`으로 표시하던 문제를 수정합니다.

- 3bc0cd5: Make G2B sanction lookups auditable and conservative: preserve the successful upstream response and lookup timestamp, distinguish active sanctions, confirmed zero results, and lookup failures, and document that search/state results do not establish notice-specific participation eligibility.

## 0.9.2

### Patch Changes

- 27735af: Bundle `multi-asset-morning-briefing`: write a seven-section cross-asset morning briefing from verified public data. The stdlib helper independently resolves the latest completed U.S. and Korean sessions from Cboe and ECOS, adds U.S. Treasury yields and ECB FX reference rates, isolates source failures, limits response sizes, and ships offline parser, safety, session, and golden-contract tests.

## 0.9.1

### Patch Changes

- b1d9915: Add `update` so agents can refresh an outdated CLI and all coding-agent skill installs, including Vercel Agent Skills.

## 0.9.0

### Minor Changes

- 9798c2f: Add `version` / `--version` so the CLI reports its installed package version.

## 0.8.0

### Minor Changes

- c87b665: Add the religious-facility-search skill for Kakao Local church, cathedral, and temple lookup via k-skill-proxy.

### Patch Changes

- d7f45d4: korean-privacy-terms: install.sh가 pin된 업스트림의 0바이트 `.tmpl` 템플릿을 설치 시 경고로 표면화하고, 한글 이용약관 템플릿 누락(#660)을 Failure modes·기능 문서에 명시

## 0.7.0

### Minor Changes

- 98b7ee8: 철도 통합 시간표 조회 스킬로 KTX 조회 경로를 통합합니다.
- 28bac25: Add the komsa-ferry-info skill and hosted KOMSA MTIS ferry lookup route.

## 0.6.0

### Minor Changes

- 986e795: Add the official RTMS nationwide daily report helper to the real-estate-search CLI bundle.

## 0.5.0

### Minor Changes

- 505cfd0: Add the animal-pharmacy-search skill for regional animal pharmacy directories, veterinary product search, and recent distributor-purchase-based pharmacy lookup.

## 0.4.3

### Patch Changes

- 4bdd770: daiso-product-search와 market-kurly-search의 Prerequisites에 npm 패키지 설치법을 명시하고, daiso의 표면 직접 호출이 조용히 실패하는 조건을 Failure modes에 추가한다.
- f901df6: Add structured coverage metadata to the NTS delinquency, G2B sanction, and FSC corporate-info skill results.

## 0.4.2

### Patch Changes

- 10756d3: biz-health-check, court-payment-order-assistant, national-pension-workplace에 법적 안전 운영 기준을 명시한다.

## 0.4.1

### Patch Changes

- 23641ea: Remove the `yebigun-training` skill and its bundled CLI metadata.
- 632742f: corporate-registration-consulting, iros-registry-automation, korean-jangbu-for에 법적 안전 운영 기준을 명시한다.
- 1555b6c: mfds-drug-safety와 nhis-care-checkup-search에 공식 공개자료 조회 범위와 전문가 판단을 대체하지 않는다는 짧은 안내 문구를 추가한다.
- af6de30: Remove the `local-election-candidate-search` skill from bundled CLI assets.

## 0.4.0

### Minor Changes

- 4b82040: `toss-securities` 스킬과 npm 패키지 이름을 `toss-investment`로 바꾼다. 조회 범위와 공식 Open API 경로는 그대로다.

### Patch Changes

- fc01be1: Fix proxy rate-limit buckets behind Cloudflare Tunnel, retry idempotent GET upstream failures, and accept mcp SDK 2.x in myrealtrip-search.
- 1710b51: Remove the `lovebug-report` skill from bundled CLI assets.

## 0.3.0

### Minor Changes

- a46fa66: Convert KTX to credential-free official public timetable lookup and SRT to credential-free live timetable and seat-availability lookup. Remove login, internal KTX mobile APIs, anti-bot bypasses, reservation, payment, cancellation, exact seat selection, and automated monitoring behavior.

### Patch Changes

- 30d8ed4: seoul-weather-risk helper를 hosted k-skill proxy 전용으로 고정하고, 등록 전 local-direct·Marketplace API key fallback을 제거한다.
- 47e0922: seoul-weather-risk 일반 조회에 metadata 왕복을 생략하는 `query --fast` 경로를 추가해 hosted data 요청을 한 번으로 줄인다.
- afc16a9: fix(k-skill-cli): honor Python runner overrides and use a Windows-compatible default

## 0.2.5

### Patch Changes

- ed21f93: Rewrite the setup workflow around skill installation, Claude Code plugin support, the unified CLI runtime, credential resolution, verification, and strictly approved update checks.
- e145763: Remove the deprecated `used-car-price-search` skill from bundled CLI assets.
- 79e57d5: store-longevity-radar가 공공데이터포털 직접 다운로드 실패 시 SHA-256 검증된 R2 미러를 fallback으로 사용하도록 한다.

## 0.2.4

### Patch Changes

- cd546c5: Use the official Kakao Local API for nearby bar candidates and return Kakao Map detail-page handoffs for menu, opening-hour, and seating enrichment.
- 1644058: Remove the unofficial `tossctl` fallback and expose only the official Toss Securities Open API client. Calls now require official OAuth credentials and do not fall back to CLI sessions, scraping, or undocumented HTTP routes.
- efaeee8: Remove the discontinued Catchtable and Hi-Pass skills from the bundled CLI.
- ddcae69: seoul-weather-risk 스킬과 ASK 서울 기상 위험 조회 helper를 CLI 번들에 추가한다. 장소별 폭염·한파·호우·대설·강풍 후보 예보 시간대와 판정 근거를 인증된 읽기 전용 HTTPS API로 조회한다.

## 0.2.3

### Patch Changes

- 0aa0a2d: Remove a discontinued clinic-search skill from the bundled CLI assets.
- 7daf89a: store-longevity-radar 스킬과 상가업소 시계열 장수 점포 추출 helper를 CLI 번들에 추가한다.

## 0.2.2

### Patch Changes

- 38a3121: hankookilbo-news 스킬을 CLI 번들에 추가한다. 한국일보 공식 원격 MCP 서버를 인증 없이 직접 호출해 기사 메타데이터를 조회한다.
- 9a206b2: naver-blog-research: 검색 결과 제목·스니펫에서 숨김 접근성 라벨 "새 창 열림" 제거

## 0.2.1

### Patch Changes

- Bundle and migrate the remaining fine-dust, KTX, and setup root helpers found
  by the registry E2E suite.

## 0.2.0

### Minor Changes

- c556b5e: k-skill 통합 CLI를 추가하고 122개 스킬 전체를 runtime-aware adapter로 전환한다.
  generic/Dolshoi instruction 조립(`instruct`), 82개 helper script 실행(`exec`),
  8개 reference 조회(`read`), 안전한 asset 경로 확인(`path`), 전체 목록(`list`)을
  제공하며 모든 bundled asset을 npm 패키지에 포함한다.
