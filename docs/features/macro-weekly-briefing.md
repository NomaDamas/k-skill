# 매크로 주간 브리핑

`macro-weekly-briefing`은 미국·한국 거래 캘린더별로 해당 주 마지막 완료 거래일(`week_end`)과 직전 주 마지막 완료 거래일(`prev_week_end`)을 독립 판별하고, 글로벌 금리·증시·FX·원자재와 한국 시장 및 차주 경제 일정을 고정 6개 섹션으로 작성하는 조회·리서치 스킬이다.

## 데이터 경로

helper는 Python 표준 라이브러리만 사용하며 로그인·API 키·프록시가 필요 없다.

| 원천 | 용도 | 기준 |
| --- | --- | --- |
| U.S. Treasury 월별 XML (연별 CSV 폴백) | 미국채 2Y·10Y, 2Y-10Y 스프레드·주간 bp 변화·커브 레짐 | 소수점 3자리 `%`, 1자리 `bp` |
| Cboe VIX History CSV | 미국 거래 캘린더 1차 앵커, VIX 주간 종가 | `pt`, close |
| FRED 공개 CSV | 다우(`DJIA`), S&P500(`SP500`), 나스닥(`NASDAQCOM`), WTI(`DCOILWTICO`) | 소수점 2자리, 지연 시 `stale` 격리 |
| ECB Data API EXR CSV | EUR/USD(소수점 4자리)·USD/JPY(소수점 2자리) | reference rate |
| 한국은행 ECOS `802Y001`·`731Y003`·`817Y002` | 코스피·코스닥, 달러-원(서울 15:30 종가), 국고채 3Y·10Y 및 3Y-10Y 스프레드 | 10일 청크 분할 조회(`sample` 키 호환) |

공식 무인증 정적 원천이 없는 항목(필라델피아 반도체·DXY·금 현물)과 지연·실패 항목은 `value: null`로 반환되며, Step 2에서 `lookup`/`browser`로 보강한다. 한국은행 ECOS 호출은 별도 API 키 없이 `sample` 키로 동작하며, 필요 시 선택 환경변수 `KSKILL_BOK_ECOS_API_KEY`를 지정해 개인 키를 사용할 수 있다.

## 사용 예시

```bash
npx -y @nomadamas/k-skill@0 exec macro-weekly-briefing scripts/weekly_market_data.py -- --as-of 2026-12-08
```

단발 실행 1회로 `period`, `calendars`, `assets`, `spreads`, `failures`가 담긴 JSON을 stdout에 출력한다. `status: "ok"` 항목은 최종 전사용 포맷 문자열(`value_formatted`, `change_formatted`, `spread_formatted`, `regime`)을 미리 담아 LLM 산술 오류를 차단한다. 일요일에 `"전주/지난주"` 질의가 들어오면 방금 마감한 주간인지 그 앞 주간인지 확인한 뒤, 앞 주간 선택 시 `--as-of`를 기준일 7일 전으로 지정해 조회한다. 화~토 `07:00 KST` 전에 `"이번 주"`를 요청하면 진행 중인 누적 주간인지 직전 완료 주인지 확인한 뒤 `--include-current-week`를 사용하며, 월요일에는 양국 또는 미국 마감 데이터가 아직 없음을 알리고 직전 완료 주 기준 진행 여부를 확인한다. 또한 `fetch_us_treasury`는 연초·월초 휴장일 경계에서 후행 빈 월/연도에 막혀 선행 유효 관측치를 버리지 않으며, 미국·한국 캘린더 앵커는 각각 최신 관측일 기준으로 정렬된다.

## 브리핑 계약

파일을 만들지 않고 대화에만 출력하며, 제목과 6개 고정 섹션 구조는 다음과 같다.

1. `## 0. Summary` (번호 매긴 핵심 요약 5개)
2. `## 1. Rates` (`① 미국채` 표·스프레드/커브 해석, `② 금리 관련 주요 해석`)
3. `## 2. Equity` (`① 미국 주식시장` 4대 지수 표·흐름, `② 주요 기업 및 산업 이슈`)
4. `## 3. FX·원자재` (`① 주요 환율` 표·해석, `② 원자재` 표·해석)
5. `## 4. Korea` (`① 주식시장`, `② 외환시장`, `③ 채권시장`)
6. `## 5. 주요 경제 일정` (차주 월~금 일자별 한/미 일정 + `### 주요 관전 포인트` 4개)
7. `## 참고 출처` (실제 조회한 공식 정량 원천·보강 시세·기관 발표·언론 출처 정리)

본문 소제목·표·문장 안에 인라인 출처 꼬리표·참고 각주를 넣지 않고 마지막 `## 참고 출처` 섹션에만 출처를 모아 기재하며, 미확보 항목은 `미확인`으로 표기하고 미확정 의혹에는 사실·위법 확정 아님 단서를 병기한다.

## 안전·실패 처리

- 원격 응답 및 FRED ZIP 압축 해제는 8 MiB로 제한하고 `Content-Length`와 스트리밍 양쪽을 검사한다.
- XML 파싱 전 `DOCTYPE`/`ENTITY` 선언과 NUL 바이트를 차단하고 UTF-8/UTF-16 BOM을 안전 처리한다(`SECURITY`).
- `cutoff` 이후 관측치를 제외하고, 모든 자산의 `week_end` freshness(`stale`)와 장단기 스프레드 동일 관측일(`DATE_MISMATCH`)을 검증한다.
- 개별 원천 실패(`HTTPException`·비정상 JSON 포함) 시 전체 실행을 중단(`exit 1`)하지 않고 해당 항목만 `{"status": "error", "value": null, ...}`로 격리해 JSON을 정상 반환한다.

## 테스트

```bash
python -m unittest discover -s macro-weekly-briefing/tests -p "test_*.py"
```

오프라인 테스트가 평상시·공휴일·연도 경계 주간 캘린더 독립 판별, `%`·`bp`·스프레드·커브 레짐(`bull/bear flattening·steepening`, `unchanged`) 포맷팅, 8 MiB 상한, XML `DTD/ENTITY` 거부, 원천별 실패 격리를 검증한다.
