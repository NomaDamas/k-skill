# 법원 경매 권리·낙찰가율 확인

## What this skill does

법원경매 사건 하나를 두고 "낙찰받으면 떠안는 권리가 있나", "이 지역은 보통 감정가의 몇 %에 팔리나"를 확인하는 조회 전용 스킬이다. 살림(Sallim)이 운영하는 원격 MCP 서버를 `curl` 로 직접 호출한다.

| 도구 | 돌려주는 것 |
| --- | --- |
| `realty_auction_rights_analysis` | 매각물건명세서의 최선순위 설정, 매수인이 인수하는 권리 문구, 배당요구종기(수집본)와 말소기준권리·인수/소멸·임차인 대항력 규칙 대조 |
| `realty_auction_sale_rate` | 지역·물건 종류별 낙찰가율(낙찰가 ÷ 감정가)의 유찰 횟수별·면적대별 중앙값과 표본 수 |

- 엔드포인트: `https://realty.sallim.app/mcp` (Streamable HTTP MCP)
- 무료이고 키가 필요 없다. 한도는 접속 IP당 하루 30회이며 한국시간 오전 9시에 초기화된다.
- 원 출처는 대한민국 법원 법원경매정보다. 법원이 운영하거나 보증하는 서버가 아니다.

## When to use

- "인천지방법원 2025타경1457 낙찰받으면 인수하는 권리 있어?"
- "이 경매 물건 말소기준권리가 뭐야?"
- "전입일이 2021-05-01인 임차인이 있는데 대항력이 있어?"
- "서울 아파트 2회 유찰되면 보통 감정가의 몇 %에 낙찰돼?"

## When not to use

- 매각공고 목록, 조건에 맞는 물건 찾기, 사건 진행 상태 확인: `court-auction-notice-search` 를 쓴다. 사건번호를 모를 때도 그 스킬로 먼저 찾는다.
- 매각물건명세서·현황조사서·감정평가서 **원문 PDF**: 이 스킬은 주지 않는다. 법원경매정보에서 직접 연다.
- 등기부등본 발급: `iros-registry-automation` 을 쓴다.
- 입찰 여부 결정, 법률 자문, 입찰 대행

## Endpoint contract

- POST 로 JSON-RPC 2.0 객체 하나를 보낸다. `initialize` 와 세션 ID 는 필요 없다.
- `Accept` 헤더에 `application/json` 과 `text/event-stream` 을 둘 다 넣는다. 하나라도 빠지면 406 이다.
- 응답은 SSE 한 건이다. `data: ` 로 시작하는 줄이 JSON-RPC 응답이고, 그 안의 `result.content[0].text` 가 다시 JSON 문자열이다.
- 한도 초과나 잘못된 인자도 HTTP 200 으로 온다. 안쪽 JSON 의 `error` 를 반드시 확인한다.

## Workflow

### 1. 사건 확인

사건번호(`2025타경1457` 형식)와 법원명을 받는다. 사건번호는 법원마다 겹치므로 법원명을 함께 보낸다.

```bash
curl -fsS --max-time 60 https://realty.sallim.app/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'User-Agent: k-skill-court-auction-rights-check/1.0' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"realty_auction_rights_analysis","arguments":{"case_no":"2025타경1457","court_name":"인천지방법원"}}}' \
  | sed -n 's/^data: //p' \
  | python3 -c 'import json, sys
d = json.loads(json.load(sys.stdin)["result"]["content"][0]["text"])
if d.get("error"):
    sys.exit(json.dumps(d, ensure_ascii=False, indent=2))
r, raw = d["rights_analysis"], d.get("court_rights_raw") or {}
print(json.dumps({
    "사건": [d["case"]["court_name"], d["case"]["case_no"], d["case"]["full_addr"]],
    "다른_법원_사건": d.get("court_substituted"),
    "물건_안내": d["meta"].get("note"),
    "최선순위_설정": raw.get("senior_lien"),
    "인수_권리_원문": raw.get("assumed_rights"),
    "비고": raw.get("spec_remark"),
    "비고_수집됨": raw.get("remarks_collected"),
    "배당요구종기": raw.get("distribution_deadline"),
    "명세서_작성일": raw.get("spec_written_ymd"),
    "수집_시각": raw.get("collected_at"),
    "말소기준": {k: r["extinguishment_basis"].get(k) for k in ("status", "date", "kind_label")},
    "인수_판정": r["assumption"]["verdict"],
    "임차인": r["tenants"],
    "대조_경고": r["cross_check"],
    "충돌": r["conflicts"],
    "인수액_추정": r["buyer_burden_estimate"],
    "못_본_것": r["on_hold"],
}, ensure_ascii=False, indent=2))'
```

`인수_판정`(`assumption.verdict`) 읽는 법:

| 값 | 뜻 |
| --- | --- |
| `none_per_court` | 법원이 인수 권리 칸에 "해당사항 없음"이라고 적었다. 유치권이나 현황조사 밖의 점유자는 별개다 |
| `none_per_court_disputed` | 법원은 없다고 적었지만 사용자가 넣은 등기부·임차인 기준으로는 인수 대상이 보인다. 원문 대조가 먼저다 |
| `assumed` | 법원 문구에 매수인이 인수한다는 내용이 있다 |
| `conditional` | 조건부다. 예: 배당에서 전액 변제되지 않으면 잔액을 매수인이 인수 |
| `listed_with_release_consent` | 인수 문구와 함께 말소 동의나 포기 문구가 있다 |
| `court_text_unparsed` | 문구는 있으나 규칙으로 읽지 못했다. 원문 문구를 그대로 보여 준다 |
| `not_seen` | **칸을 보지 못했다. "인수 없음"이 아니다** |

### 2. 등기부·임차인 정보로 대조 (선택)

사용자가 등기부등본이나 임차인 정보를 가지고 있을 때만 한다. 보내기 전에 "이 날짜와 금액이 살림 서버로 전송되고 기록에 남는다"고 알리고 동의를 받는다. 이름, 주민등록번호, 연락처는 보내지 않는다.

위 명령의 `arguments` 를 다음처럼 바꾼다. 아래 등기부와 임차인 값은 형식을 보여 주는 가상의 값이다.

```json
{
  "case_no": "2025타경1457",
  "court_name": "인천지방법원",
  "registry_entries": [
    {"section": "을", "order": 1, "receipt_date": "2022-01-10", "kind": "근저당권설정", "amount_won": 60000000}
  ],
  "tenants": [
    {"move_in_date": "2021-05-01", "fixed_date": "2021-05-01", "deposit_won": 120000000, "dividend_requested": true}
  ],
  "expected_bid_won": 50000000
}
```

- 금액은 **원** 단위다. 모르는 칸은 추측하지 말고 뺀다.
- `cross_check.status` 가 `mismatch` 면 입력한 등기부와 명세서의 기준이 다르다. 입력 누락이나 오기를 먼저 확인하고, 그 전에는 결과를 결론으로 쓰지 않는다.
- `expected_bid_won` 을 넣으면 `buyer_burden_estimate` 에 임차인 보증금 중 떠안을 수 있는 금액이 범위로 나온다. 하한이 `null` 이면 계산하지 못한 것이지 0원이 아니다.

### 3. 지역 낙찰가율 (선택)

```bash
curl -fsS --max-time 60 https://realty.sallim.app/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'User-Agent: k-skill-court-auction-rights-check/1.0' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"realty_auction_sale_rate","arguments":{"sido":"서울특별시","usage_name":"아파트"}}}' \
  | sed -n 's/^data: //p' \
  | python3 -c 'import json, sys
d = json.loads(json.load(sys.stdin)["result"]["content"][0]["text"])
if d.get("error"):
    sys.exit(json.dumps(d, ensure_ascii=False, indent=2))
p = d["meta"]["sample_period"]
print("매각기일", p["sale_date_min"], "~", p["sale_date_max"])
for x in d["by_fail_count"]:
    print("유찰 {}회: 중앙값 {}% ({}건)".format(x["fail_count"], x["median_sale_rate"], x["n"]))'
```

- `sido`, `sigungu`, `usage_name`(아파트·다세대·오피스텔 등), `area_band`(`59㎡이하`·`60~84㎡`·`85㎡초과`)로 좁힌다. 시군구만 보내지 말고 시도를 함께 보낸다.
- 매각기일 2026-06-22 이후 결과로 계산한다. 그 전 통계는 없다.
- 표본 수를 항상 함께 말한다. 몇 건뿐인 중앙값으로 입찰가를 권하지 않는다.
- 분모가 감정가다. 시세 대비 비율이 아니다.

## 못 보는 것

**응답에 없다는 것은 그런 권리가 없다는 뜻이 아니다.**

- 명세서 수집은 일부 사건만 되어 있다. 2027-01-01 기준 매각기일이 1월 2~8일인 사건 5,090건 중 최선순위 설정이 있는 것은 2,841건(56%), 인수 권리 칸에 문구가 있는 것은 1,117건(22%)이었다.
- 수집한 뒤 법원이 고친 내용은 들어 있지 않을 수 있다. `collected_at` 과 `spec_written_ymd` 를 함께 전한다.
- 비고 칸은 따로 수집한다. `remarks_collected` 가 `false` 면 비고를 보지 못한 것이다.
- 한 사건에 물건이 여러 개면 대표 물건 1건만 분석한다. `meta.note` 에 그 사실이 나온다. 다른 물건에 결과를 옮겨 쓰지 않는다.
- 임차인 점유관계 표, 등기부 전체, 현황조사서, 감정평가서는 없다. 법원 문구에 적힌 임차인만 읽는다.
- 유치권, 법정지상권, 분묘기지권은 판정하지 않고 `on_hold` 에 남긴다.

## Response style

1. 사건(법원·사건번호·주소)을 먼저 확인시킨다. 물건이 여러 개면 어느 물건인지 밝힌다.
2. 인수 권리 칸의 **법원 문구를 원문 그대로** 보여 주고, 그다음에 규칙 대조 결과를 말한다. 둘이 다르면 법원 문구가 앞선다.
3. 못 본 것과 수집 시각을 결론 바로 옆에 적는다.
4. 출처를 적는다: `출처: 대한민국 법원 법원경매정보(https://www.courtauction.go.kr), 살림(https://realty.sallim.app) 수집본`. 결과를 옮겨 쓰거나 재배포할 때도 법원경매정보 출처 표시가 필요하다.
5. 법률 자문이 아니며 입찰 전에 매각물건명세서·현황조사서·등기부 원문을 확인해야 한다고 알린다.

## Failure modes

- `case_ambiguous`: 같은 사건번호가 여러 법원에 있다. `candidates` 를 보여 주고 법원을 고르게 한다.
- `case_not_found`: 수집 범위에서 찾지 못했다. "그런 사건이 없다"고 말하지 않는다. 번호와 법원을 다시 확인하고 법원경매정보로 안내한다.
- `court_substituted` 가 있음: 요청한 법원에 없어 다른 법원의 같은 번호를 분석했다. 사용자가 맞다고 확인하기 전에는 결과를 쓰지 않는다.
- `quota_exceeded`: 오늘 한도를 다 썼다. 재시도하지 않는다. 회사나 학교처럼 IP 를 함께 쓰면 먼저 소진될 수 있다.
- HTTP 406: `Accept` 헤더를 확인한다.
- 연결 실패·5xx: 서버 문제다. 반복 호출하지 않고 지금 조회할 수 없다고 알린다.

## Privacy

- 보낸 인자(사건번호, 지역, 사용자가 넣은 등기부 날짜·금액, 임차인 전입일·보증금)는 살림 서버로 전송되고 **호출 기록에 원문 그대로 남는다.** 호출 기록에는 아직 자동 삭제 주기가 없다.
- 이름, 주민등록번호, 연락처, 등기부 파일 원본은 보내지 않는다.
- 개인정보처리방침: https://realty.sallim.app/privacy

## Done when

- 사건을 특정하고 법원 문구 원문, 규칙 대조 결과, 못 본 것을 나눠 전했다.
- `not_seen` 이나 `null` 을 "없음"으로 바꿔 말하지 않았다.
- 수집 시각, 출처, 원문 확인 안내를 적었다.
- 낙찰가율을 말했다면 표본 수와 집계 기간을 함께 적었다.
