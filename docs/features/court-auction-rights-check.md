---
title: 법원 경매 권리·낙찰가율 확인 가이드
description: 살림 원격 MCP 서버를 인증 없이 curl 로 호출해 경매 사건의 매각물건명세서 핵심 칸, 말소기준·임차인 대항력 대조, 지역 낙찰가율을 확인하는 방법
---

# 법원 경매 권리·낙찰가율 확인 가이드

## 이 기능으로 할 수 있는 일

- 사건번호와 법원명으로 매각물건명세서의 최선순위 설정, 매수인이 인수하는 권리 문구, 배당요구종기 확인
- 말소기준권리와 권리별 인수/소멸을 규칙으로 대조
- 가지고 있는 등기부·임차인 정보를 넣어 임차인 대항력과 떠안을 수 있는 보증금 범위 확인
- 지역·물건 종류·유찰 횟수별 낙찰가율 중앙값과 표본 수 조회

## 할 수 없는 일

- 매각물건명세서·현황조사서·감정평가서 **원문 PDF** 조회. 명세서의 일부 칸만 텍스트로 보여 준다
- 현황조사서와 감정평가서 내용 조회
- 입찰, 법률 자문, 유치권·법정지상권 판정

물건을 찾거나 매각공고를 보려면 [법원 경매 부동산 매각공고 조회](court-auction-notice-search.md)를 쓴다. 그 스킬로 사건번호를 찾고 이 스킬로 권리를 확인하면 이어진다.

## 누가 운영하는 서버인가

`https://realty.sallim.app/mcp` 는 살림(Sallim)이 만들고 운영하는 읽기 전용 MCP 서버다. 이 스킬도 살림이 작성했다. 법원이 운영하거나 보증하는 서비스가 아니다. 키가 필수가 아니므로 `k-skill-proxy` 를 거치지 않고 사용자 머신에서 바로 호출한다.

| 구분 | 하루 한도 |
| --- | --- |
| 키 없음(이 스킬의 기본) | 접속 IP당 30회 |
| 무료 개발자 키 | 키당 300회 |

한도는 한국시간 오전 9시에 초기화된다. 더 필요하면 [무료 키](https://realty.sallim.app/dev-key?utm_source=github&utm_medium=pr&utm_campaign=k-skill)를 받아 `Authorization: Bearer <키>` 헤더를 더한다. 발급에는 이메일이 필요하다. 키는 채팅이나 저장소에 남기지 않는다.

## 먼저 필요한 것

- 인터넷 연결
- `curl`, `sed`, `python3`

## 사용 예시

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
raw = d.get("court_rights_raw") or {}
print("최선순위 설정:", raw.get("senior_lien"))
print("인수 권리 원문:", raw.get("assumed_rights"))
print("판정:", d["rights_analysis"]["assumption"]["verdict"])
print("명세서 작성일:", raw.get("spec_written_ymd"), "/ 수집:", raw.get("collected_at"))'
```

2027-01-01 실행 결과:

```text
최선순위 설정: 2023.2.27. 압류
인수 권리 원문: 을구 7번 주택임차권등기는  배당에서 전액 변제되지 않으면 잔액을 매수인이 인수함
판정: conditional
명세서 작성일: 20260406 / 수집: 2026-08-02T01:09:39.308096
```

등기부·임차인 입력 형식, 낙찰가율 조회, 판정값 설명은 `npx -y @nomadamas/k-skill@0 instruct court-auction-rights-check` 로 본다.

## 결과를 읽을 때 주의할 점

- **못 봄은 없음이 아니다.** 2027-01-01 기준 매각기일이 1월 2~8일인 사건 5,090건 중 최선순위 설정이 있는 것은 2,841건(56%)이었다. 나머지는 이 스킬로 권리를 알 수 없다.
- 판정이 `not_seen` 이면 "인수 권리 없음"이 아니라 칸을 보지 못한 것이다.
- 명세서는 수집 뒤에 바뀔 수 있다. 수집 시각을 함께 본다.
- 물건이 여러 개인 사건은 대표 물건 1건만 분석한다.
- 낙찰가율은 2026-06-22 이후 매각 결과만 쓰고, 분모는 시세가 아니라 감정가다.
- 입찰 전에는 [법원경매정보](https://www.courtauction.go.kr)에서 원문을 확인한다.

## 전송되는 정보

사건번호, 지역, 사용자가 넣은 등기부 날짜·금액과 임차인 전입일·보증금이 살림 서버로 전송되고 호출 기록에 원문 그대로 남는다. 호출 기록에는 아직 자동 삭제 주기가 없다. 이름, 주민등록번호, 연락처는 보내지 않는다. 자세한 내용은 [개인정보처리방침](https://realty.sallim.app/privacy)에 있다.

## 출처 표시

결과를 옮겨 쓰거나 재배포할 때는 `대한민국 법원 법원경매정보(https://www.courtauction.go.kr)` 를 출처로 적는다. 살림 [이용약관](https://realty.sallim.app/terms) 5조의 조건이다. 스킬의 MIT 라이선스는 조회한 데이터에 적용되지 않는다.
