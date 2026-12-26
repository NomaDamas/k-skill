# boim-business-search — assembled instructions

Runtime mode: dolshoi (CloakBrowser available)

## Runtime rules

- Detect capabilities, not product names. Dolshoi credential mode is active only when `DOLSHOI_ACTION_BROKER_URL` is set and `vault-run` is available; CloakBrowser mode is active when the built-in browser tool identifies CloakBrowser or `CLOAKBROWSER_PEEK_TOKEN` is set.
- When the user asks for an action and the official surface supports it lawfully, continue beyond lookup through reversible preparation and execution. Do not declare completion at a result list, deep link, or handoff when the action can still be carried out.
- Immediately before an irreversible external side effect such as payment, message/email delivery, final submission, cancellation, account mutation, or public posting, call `clarify` with the exact target, amount/payload, and effect. Execute only after approval; do not ask again for already-approved reversible steps.
- Preserve hard boundaries for law, required physical presence, CAPTCHA, identity proofing, electronic signatures, and unsupported official surfaces. In those cases, complete the furthest lawful supported step and open or prepare the exact next official step for the user.
- Before using k-skill CLI tools, run `npx -y @nomadamas/k-skill@0 update` so the CLI and all coding-agent skill installs (including `~/.agents/skills`) are current.
- This skill is lookup-oriented. Completion means the requested data is retrieved, summarized with its source (table/endpoint, period, unit), and any requested follow-up action is connected to the official surface that supports it.

# 보임(BOIM) 업체 찾기

## What this skill does

보임(boim.io)이 공개한 검색 주소 하나로 아래를 한 번에 찾는다. 인증·API 키·로그인이 없는 공개 read-only 주소라 `k-skill-proxy`를 거치지 않고 사용자 머신에서 직접 호출한다. (보임은 2026-12-16에 입찰 공고와 조달 실적 업체 카드를 종료했다.)

- **전국 전 업종 업체**: 지역×업종(예: `세종 보람동 미용실`) 또는 상호로 찾는다. 상호·업종·행정동만 있다(소상공인시장진흥공단 상가(상권)정보).
- **가게·기업이 직접 등록한 업체 카드**: 하는 일·서비스 지역·연락처 같은 등록 정보가 있다. 질의와 맞는 카드가 있을 때만 구역으로 나온다.
- **전통시장·장날**: 낱말로 찾는다(예: `세종 전통시장`). 장날·점포 수·주차 여부를 준다(소상공인시장진흥공단 전국전통시장표준데이터).

응답은 구역(`sections`)마다 결과 5건, 전체 건수(`total`), 나머지를 볼 공개 목록 주소(`more`)를 주고, 답에 붙일 출처 한 줄(`cite`)을 함께 준다.

## When to use

- "세종 보람동 미용실 찾아줘", "대전 유성구 인쇄 업체 어디 있어?"
- "세종 전통시장 장날 언제야?", "대전 유성구 안내판 만드는 업체 있어?"
- "Find hair salons in Boram-dong, Sejong"처럼 영어로 물으면 질의어를 한국어 지역·업종명으로 바꿔 보낸다.

## When not to use

- 특정 사업장이 지금 영업 중인지·폐업했는지 → `localdata-business-status`, 사업자등록번호 상태 → `nts-business-registration`
- 사업자등록번호로 부정당제재·실사 확인 → `g2b-sanctioned-supplier`, `biz-health-check`
- 입찰·계약 공고(나라장터·국방전자조달·LH·학교장터 등) → 보임에는 입찰 공고가 없다. `d2b-notice-search`, `s2b-notice-search`, `g2b-order-plan-search`, `lh-notice-search`
- 길찾기·좌표·지도 → `kakao-map`

## Inputs

- `q` (필수): 한국어 질의 한 줄. **최대 60자**(넘는 부분은 잘린다).
  - 업체: 지역(시·도, 시·군·구, 동) + 업종(미용실·인쇄·카페 …), 또는 상호
  - 전통시장: 지역 + `전통시장`/`장날`/`오일장` (예: `세종 전통시장`)
- `format`: `json`을 쓴다(`md`는 마크다운 표).

## Workflow

```bash
curl -fsS --max-time 15 --get "https://boim.io/search/" \
  -A "k-skill-boim" \
  --data-urlencode "q=세종 보람동 미용실" \
  --data-urlencode "format=json"
```

- 질문당 1~3회만 부른다. 결과를 넘겨 가며 전부 긁어 오지 않는다. 보임 이용약관(https://boim.io/terms/)은 자동화 도구로 데이터를 대량·반복 수집하거나 재배포하는 일을 허락 없이 할 수 없게 한다. 더 많은 결과가 필요하면 `more` 주소를 사용자에게 준다.
- User-Agent는 `k-skill-boim`으로 보낸다(위 `-A`). 보임 운영사가 이 스킬에서 온 호출을 구분할 때 쓴다.
- 0건이면 응답의 `suggest`와 `suggest_for`를 보고 후보 종류를 구분한다.
  - `suggest_for=region`: 질의에 지역이 빠졌다는 뜻이다. 후보 지역(`kind=region`의 `label`)을 사용자에게 보여 주고 **어느 지역으로 좁힐지 되묻는다**. 지역을 임의로 골라 대신 부르지 않는다.
  - `suggest_for=categories`: 업종 후보(`kind=category`)를 제시하고, 사용자가 고른 것만 쓴다.
  - `suggest_for=name`: 맞는 상호·낱말이 없다는 뜻이고 쓸 만한 후보 질의가 없다. 억지로 다시 부르지 않는다.
  - `suggest_for=example`: 사용자 질의와 무관한 안내용 예시다. 그대로 다시 부르지 않는다.
- `suggest[].url`에는 `format=json`이 없고, `all_regions`·`category` 후보의 `url`은 검색 JSON이 아니라 HTML 디렉터리(`/vendors/k/…`)다. `suggest`에서 파생해 다시 부를 때도 그 `url`을 그대로 쓰지 말고 사용자 질의를 바탕으로 `/search/?q=…&format=json`을 직접 만들어 부른다.
- 재검색은 사용자 본인 질의에서 파생한 더 넓거나 동의어인 질의로 **딱 한 번**만 한다. 예시 질의를 그대로 쓰거나 여러 지역·후보를 훑지 않는다.
- Windows 셸(Git Bash·PowerShell)에서는 한글 인자가 깨져 `parsed.words`가 깨진 글자로 오고 0건이 될 수 있다. 그때는 질의를 UTF-8 퍼센트 인코딩해 주소에 직접 넣는다.

```bash
curl -fsS --max-time 15 -A "k-skill-boim" \
  "https://boim.io/search/?q=%EC%84%B8%EC%A2%85%20%EB%B3%B4%EB%9E%8C%EB%8F%99%20%EB%AF%B8%EC%9A%A9%EC%8B%A4&format=json"
```
- 업체 카드나 시장 한 곳을 자세히 보려면(하는 일·확인 근거·인용 한 줄) 결과의 `ai_md` 주소를 그대로 읽는다.

```bash
curl -fsS --max-time 15 -A "k-skill-boim" "<결과의 ai_md 주소>"
```

## Response shape

2026-12-19 실제 응답을 줄인 것이다.

```json
{
  "query": "세종 전통시장",
  "parsed": { "region": "세종", "words": "전통시장", "intent": "markets", "market": { "kind": "all" } },
  "sections": [
    {
      "type": "markets",
      "title": "세종 전통시장",
      "total": 4,
      "unit": "곳",
      "results": [
        {
          "name": "부강전통시장",
          "sub": "세종 · 매일 · 점포 74곳 · 주차장 있음",
          "url": "https://boim.io/markets/m/m-7ce9192947/",
          "ai_md": "https://boim.io/markets/m/m-7ce9192947.md",
          "market_day": "매일"
        }
      ],
      "more": "https://boim.io/markets/sejong/",
      "note": "시·군·구 → 이름순(평가·순위 아님)"
    }
  ],
  "cite": "출처: 보임(boim.io) 검색 '세종 전통시장' https://boim.io/search/?q=...",
  "number_of_results": 4
}
```

- `sections[].type`: `businesses`(전 업종 업체) · `vendors`(업체가 직접 등록한 카드) · `markets`(전통시장·장날)
- 업체 결과: `name`, `sub`(업종·지역), `url`. 전 업종 업체(`businesses`)의 `url`은 업체별 카드가 아니라 여러 결과가 공유하는 디렉터리·목록 주소(`/vendors/k/…`)이고, `ready`는 준비도 확인 주소다. 등록 카드(`vendors`)만 `url`이 업체 카드이고 `ai_md`가 붙는다.
- 시장 결과: `name`, `sub`(지역·장날·점포 수·주차), `url`, `ai_md`, `market_day`. 장날은 날짜 끝자리 기준이니 가기 전에 시장에 확인하라고 알린다.
- `number_of_results`: 모든 구역의 전체 건수 합. 0이면 `sections`가 비고 `suggest`와 `suggest_for`가 온다. `suggest_for`는 `region`·`categories`·`name`·`example` 중 하나다.
- `unavailable`: 일부 구역을 가져오지 못했을 때만 온다. 나머지 구역은 정상이다.

## Response policy

- 순서는 관련도 순이다. 전 업종 업체는 이름순, 등록 카드는 관련도 → AI 준비 구간 → 날마다 섞기, 시장은 시·군·구 → 이름순이다. "추천 순위"·"좋은 업체 순"이라고 말하지 않는다.
- 답에 응답의 `cite` 한 줄과 업체 카드·목록 주소를 함께 준다.
- 전 업종 업체(`businesses`)에는 상호·업종·행정동만 있다. `url`은 여러 결과가 공유하는 디렉터리 주소라 전화번호·상세 주소가 없으니, 연락처를 얻으려고 이 주소를 열지도, 값을 지어내지도 않는다. 업체가 직접 올린 전화·주소 같은 등록 정보가 있을 수 있는 곳은 등록 카드(`vendors`, `ai_md`)뿐이다.
- `total`이 결과 수보다 크면 "전체 N곳(건) 중 5곳(건)"이라고 밝히고 `more` 주소를 준다.

## Done when

- 사용자의 지역·업종·상호·낱말 의도로 `/search/?q=…&format=json`을 한 번 이상 불렀다.
- 구역별 건수, 대표 결과(이름·지역·장날), 카드·목록 주소, `cite`를 정리했다.
- 0건이면 `suggest_for`를 구분해 사용자에게 후보를 알렸고(지역은 되물어 받았고), 재검색은 사용자 질의에서 파생한 질의로 최대 한 번만 `format=json`을 붙여 했다.

## Failure modes

- HTTP 429·403: 짧은 시간에 너무 많이 불렀다. 잠시 뒤 한 번만 다시 부르고, 반복해서 부르지 않는다.
- `sections`가 비고 `number_of_results`가 0: 맞는 결과가 없다. `suggest_for`가 `region`·`categories`면 후보를 사용자에게 보여 주고 고른 것만 쓰며, 지역을 임의로 고르지 않는다. `name`·`example` 후보나 예시 질의로는 다시 부르지 않는다. 파생 재검색은 사용자 질의 기반으로 한 번만 하고 `suggest[].url` 대신 `/search/?q=…&format=json`을 직접 부른다. `parsed.words`가 깨진 글자면 셸 인코딩 문제이므로 퍼센트 인코딩한 주소로 다시 부른다.
- `unavailable`에 구역 이름이 있으면 그 구역만 일시 장애다. 받은 구역만 답하고 그 사실을 적는다.
- 5xx이거나 응답이 JSON이 아니면 보임 쪽 일시 장애다. 운영 상태 https://boim.io/status/ 를 안내한다.

## Privacy boundary

- 질의어는 보임 서버(boim.io)로 간다. 보임은 개인정보처리방침(https://boim.io/privacy/)에 따라 검색어 기록을 남길 수 있다. 사람 이름·전화번호 같은 개인정보는 질의에 넣지 않는다.

## Official surfaces

- 검색 주소: `https://boim.io/search/?q=<질의>&format=json` (설명서 https://boim.io/openapi.json)
- 업체 카드·시장 요약(마크다운): 결과의 `ai_md` 주소
- 같은 데이터의 MCP 서버: `https://boim.io/api/mcp` (Streamable HTTP, 읽기 전용, 도구 5개)
- 데이터 출처(공공데이터포털): 소상공인시장진흥공단 상가(상권)정보·전국전통시장표준데이터, 업체가 직접 등록한 정보, 국세청 사업자 상태
- 운영: ㈜퍼블릭아이디(Public identity Co., Ltd.)
