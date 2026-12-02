# Kakao Sync Sign-Up (`kakao-sync-signup`)

## What this skill does

카카오디벨로퍼스 콘솔과 카카오비즈니스에서 한 서비스의 **카카오싱크 간편가입**과 **카카오톡 채널** 설정을 처음부터 끝까지 진행한다. 한 번의 카카오 가입으로 이름·전화번호·이메일·약관 동의·광고성 정보 수신 동의·(선택) 카카오톡 채널 친구 추가를 받을 수 있도록 구성하고, 심사 전 사전 점검(`precheck.py`)과 민감정보 마스킹 캡처(`clean-shot.mjs`, `scan-shots.swift`)까지 수행한다.

출처: [`retention-corp/kakao-sync-signup`](https://github.com/retention-corp/kakao-sync-signup) (MIT License, Copyright (c) 2026 Retention Inc.).

## When to use

- "우리 서비스에 카카오싱크 붙여줘" / "카카오 간편가입 설정해 줘"
- "카카오 로그인으로 이름·전화번호 받기" / "개인정보 동의항목 심사 준비"
- "카카오톡 채널 만들고 비즈니스 채널 심사·앱 연결해 줘" / "플친 추가 동의"
- "광고성 정보 수신 동의 약관(KISA 기준) 점검하고 간편가입 켜 줘"

## Site-specific rules

- **한 번의 인테이크로 시작한다.** 브라우저에 쓰기 작업을 하기 전에 Phase 1에서 필요한 모든 값·증빙 파일·승인 항목을 한 메시지로 수집한다.
- **승인 없는 쓰기·심사 신청 금지.** 인테이크 회신 또는 `clarify`로 해당 앱·테스트 앱·채널에 대한 승인을 받기 전에는 생성·저장·토글·삭제·심사 신청을 하지 않는다. 읽기 전용 조회와 "확인" 다이얼로그 열기는 허용된다.
- **테스트 앱은 동의 시에만 생성한다.** 테스트 앱의 목적(심사 없이 동의 화면·약관 사전 검증)을 설명하고 사용자가 "예"라고 답한 경우에만 만든다.
- **되돌릴 수 없는 값 사전 확정.** 채널 `검색용 ID`와 개발자 채널 이름은 한 번 정하면 바꿀 수 없으므로 인테이크에서 확정한다.
- **시크릿 보호.** REST API 키, Client Secret, Admin 키는 캡처·보고서·저장소·컨텍스트에 남기지 않는다. 키 화면(`앱 > 플랫폼 키`, `앱 > 어드민 키`)은 `console-helpers.mjs`의 `safeSnapshot` / `safeText`로 마스킹해서만 읽는다.
- **개인정보 마스킹.** 증빙 자료나 캡처에 마스킹되지 않은 개인정보가 있으면 카카오가 반려한다. `evidence-pack` 레퍼런스 방식으로 가리고 `scan-shots.swift`로 OCR 재검사한 뒤 이미지를 직접 육안 확인한다.
- **정식 오픈 서비스 전용.** 출시 전(CBT/OBT/미완성 사이트) 서비스는 카카오비즈니스 채널 심사가 `[전환 불가-정식 사업 미개시]`로 반려된다. 출시 전이면 정식 앱은 Step 7(Redirect URI)에서 멈추고 테스트 앱 경로만 진행한다.
- **서비스당 앱 1개.** 이미 카카오 로그인을 쓰는 서비스라면 기존 앱을 그대로 사용한다(새 앱은 기존 회원 ID가 달라진다).
- **사실 기반 심사만 신청.** 실제 가입·로그인·탈퇴가 동작하지 않는 서비스로는 개인정보 동의항목 심사를 신청하지 않는다.
- **언어.** 사용자와의 모든 소통과 인계 문구는 한국어로 작성한다.

## Bundled references and scripts

레퍼런스는 CLI `read`로 읽고, 스크립트는 CLI `exec`로 실행한다.

```bash
# 레퍼런스 조회
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/intake-template.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/console-steps.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/channel-steps.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/review-checklist.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/rejection-reasons.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/ad-consent-rules.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/evidence-pack.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/handoffs-ko.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/api-readback.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/LICENSE.md

# 사전 점검 스크립트 실행 (표준 라이브러리 Python 3)
npx -y @nomadamas/k-skill@0 exec kakao-sync-signup scripts/precheck.py -- <intake.json> [--privacy-text <file>] [--term-text TAG=<file>] [--offline]

# 캡처 민감정보 OCR 스캔 (macOS Vision)
npx -y @nomadamas/k-skill@0 exec kakao-sync-signup scripts/scan-shots.swift -- <png-or-folder> [--deny "이름1,이름2"] [--redact]
```

브라우저 콘솔 보조 모듈(`scripts/console-helpers.mjs`, `scripts/clean-shot.mjs`)은 ES 모듈로 번들되어 있다. `ego-browser` 기준으로 작성되어 있으므로 CloakBrowser 또는 `k-skill-browser-runtime` 브라우저 세션에서 동일한 DOM/평가 규칙을 적용해 사용한다.

## Workflow

카카오 심사는 영업일 3~5일이 걸리므로 각 Phase가 끝날 때마다 핸드오프 노트를 갱신한다.

### Phase 1. 단일 인테이크 (쓰기 없음)

1. `npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/intake-template.md`로 수집 항목·승인 목록·JSON 스키마를 확인한다.
2. 서비스 저장소, 라이브 사이트 푸터·약관 페이지, 콘솔 읽기 전용 조회(`console-steps` 레퍼런스의 "Read-only survey")로 미리 채울 수 있는 값을 채운다. 이미 간편가입이 ON이면 감사 모드로 전환해 Phase 3 점검만 수행하고 승인 없이 변경하지 않는다.
3. 미리 채운 값으로 `npx -y @nomadamas/k-skill@0 exec kakao-sync-signup scripts/precheck.py -- <intake.json>`을 실행하고 모든 FAIL을 수정안 또는 질문으로 정리한다.
4. 확인용 사전 입력값, 권장안 포함 질문, 필요 파일(마스킹된 사업자등록증 등), 테스트 앱 여부, 승인 목록, 사람 개입 예상 시점(분 단위)을 **한 메시지**로 사용자에게 보낸다.
5. 받은 파일은 실행 전에 `npx -y @nomadamas/k-skill@0 exec kakao-sync-signup scripts/scan-shots.swift -- <file> --deny "<대표자명 등>"`으로 주민등록번호·전화번호·이메일 누출 여부를 검사한다(PDF는 `sips -s format png`로 변환 후 검사).

### Phase 2. 웹사이트 준비

카카오는 콘솔이 아니라 실제 운영 사이트를 심사한다. 심사 신청 전에 아래가 공개되어 있어야 한다.

1. 서비스 이름과 카카오 로그인 버튼이 보이는 회원가입 경로
2. 카카오 제공 항목별 필수/선택, 수집 목적(`회원가입`), 카카오로부터 제공받음(위탁 아님)을 명시한 개인정보처리방침
3. 카카오 연결 끊기(unlink) API를 호출하는 회원탈퇴 경로
4. 광고성 정보 수신 동의 페이지를 포함한 약관별 공개 URL
5. 앱에 등록한 상호·사업자등록번호와 일치하는 사이트 푸터

### Phase 3. 심사 전 사전 점검

인테이크 JSON을 작성해 사전 점검을 실행한다.

```bash
npx -y @nomadamas/k-skill@0 exec kakao-sync-signup scripts/precheck.py -- <intake.json>
```

모든 FAIL을 해결하고 WARN을 결정한 뒤, `npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/review-checklist.md`와 `npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/rejection-reasons.md`로 스크립트가 보지 못하는 항목을 확인한다.

### Phase 4. 콘솔 및 채널 설정

`console-steps`와 `channel-steps` 레퍼런스 순서대로 진행한다.

0. 앱이 없으면 생성
1. 앱 기본 정보(아이콘, 앱 이름, 회사명 = 사업자등록증 상호)
2. 비즈 앱 전환(Owner 권한·아이콘 필수, 심사 없음)
3. 신청 자격 확인
4. 카카오톡 채널 생성 → 비즈니스 채널 심사 신청(최종 동의·대표자 휴대폰/전자증명서 인증은 사용자 인계, 영업일 3~5일)
5. 앱-채널 연결 심사 신청(영업일 3~5일)
6. 비즈니스 정보 신청(연결 승인 후 자동 승인)
7. 카카오 로그인 ON, REST API 키 Redirect URI 등록
8. 채널 공개 전환 후 대표 채널 설정(비공개 채널은 대표 채널 불가)
9. 서비스 약관 등록·활성화 후 간편가입 ON
10. 실제 운영 서비스에 한해 증빙 자료(`evidence-pack` 레퍼런스) 첨부 후 개인정보 동의항목 심사 신청(영업일 3~5일)
11. 승인 후 동의 단계·동의 목적 설정 및 동의 화면 미리보기 확인

심사 신청(4, 5, 10단계) 직후에는 3영업일·5영업일 재확인 일정을 핸드오프 노트에 기록한다.

### Phase 5. 사용자 인계 시점

카카오 로그인/2FA, 계정 본인확인, 비즈니스 채널 심사 최종 확인란·`[동의]`·전자증명서/대표자 휴대폰 인증, 실제 로그인 시험의 `[동의하고 계속하기]`, 사전 승인 범위 밖의 쓰기 작업만 사용자에게 인계한다. 인계 문구는 `npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/handoffs-ko.md`를 사용한다.

### Phase 6. 앱 코드 연동 및 리드백 검증

`npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/api-readback.md`에 따라 서비스 코드를 점검한다.

- 카카오 `id` 기준 회원 식별, 빈 전화번호(`phone_number`) 대응
- `GET /v2/user/service_terms`로 광고 동의 `agreed_at` 저장, `GET /v2/api/talk/channels`로 채널 친구 상태 조회, 탈퇴 시 unlink 호출
- 운영 앱의 `scope`·`service_terms`·동의항목 변경 전 테스트 앱에서 기존 회원 계정으로 재현
- 배포 전후 로그인 시작 URL이 `kauth.kakao.com/oauth/authorize`로 `scope` 파라미터를 실어 보내지 않는지 `precheck.py`의 `login_start_urls`로 검증

### Phase 7. 결과 보고 및 핸드오프 노트

한국어로 단계별 상태·다음 액션·담당자, 심사 신청일 및 3/5영업일 재확인 날짜, 마스킹된 캡처, `precheck.py` 결과, 사용자 개입 소요 시간을 정리해 보고한다. 세션이 이어지는 경우 완료 항목·다음 작업·재개 명령·심사 페이지 URL을 핸드오프 노트에 남긴다.

## Done when

- `precheck.py`에서 FAIL이 0건이고 `review-checklist` 확인이 완료되었다.
- 요청된 범위(정식 앱 심사 신청 완료 또는 출시 전 서비스의 테스트 앱 검증 완료)가 콘솔 화면에서 확인되었다.
- 모든 캡처·증빙이 마스킹되고 `scan-shots.swift` 누출 검사(macOS)를 통과했으며, 심사 재확인 날짜와 다음 단계가 보고되었다.

## Failure modes

- **출시 전 서비스 반려 (`[전환 불가-정식 사업 미개시]`)**: 비즈니스 채널 심사 신청을 중단하고 테스트 앱 경로로 전환한다.
- **세션 만료·로그인/2FA·휴대폰 인증 필요**: 자동 우회하지 않고 `handoffs-ko` 문구로 사용자에게 인계한다.
- **개인정보처리방침/약관 미비 (`precheck.py` FAIL)**: 심사 신청을 중단하고 누락 항목·금지된 광고 동의 제목(예: `마케팅 동의`)·URL 오류를 수정한다.
- **앱 ID 불일치 또는 시크릿 노출 위험**: `assertApp` 불일치 시 즉시 쓰기를 중단하고, 키 화면은 반드시 `safeSnapshot`/`safeText`로 마스킹한다.
- **비-macOS 환경에서 `scan-shots.swift` 실행 불가**: macOS Vision 의존성을 명시하고 캡처 이미지 직접 육안 확인 및 수동 마스킹 검증으로 대체한다.
