# 카카오싱크 간편가입 설정 (`kakao-sync-signup`)

카카오디벨로퍼스 콘솔과 카카오비즈니스에서 한 서비스의 **카카오싱크 간편가입**과 **카카오톡 채널** 설정을 AI 에이전트가 단계별로 진행하고, 심사 전 사전 점검과 민감정보 마스킹 캡처까지 지원하는 스킬입니다.

- 출처: [`retention-corp/kakao-sync-signup`](https://github.com/retention-corp/kakao-sync-signup) (MIT License, Copyright (c) 2026 Retention Inc.)
- 런타임 프로파일: `browser`, `action:submission`

## 할 수 있는 일

- **단일 인테이크 수집**: 앱 이름, 사업자 정보, 마스킹된 사업자등록증, 약관 페이지, 채널 이름·검색용 ID, 테스트 앱 생성 여부, 승인 범위를 처음 한 메시지로 일괄 수집
- **심사 전 사전 점검 (`precheck.py`)**: 개인정보처리방침의 항목·필수/선택·수집 목적(`회원가입`), KISA 기준 광고성 정보 수신 동의 제목·선택 동의 여부, Redirect URI, 로그인 시작 URL의 `scope` 파라미터 유무를 자동 검사
- **콘솔·채널 단계별 설정**: 앱 생성 → 비즈 앱 전환 → 신청 자격 확인 → 채널 생성·비즈니스 채널 심사 → 앱-채널 연결 → 카카오 로그인·Redirect URI → 대표 채널 → 약관·간편가입 ON → 개인정보 동의항목 심사
- **민감정보 보호 캡처 (`clean-shot.mjs`, `scan-shots.swift`)**: 이메일·전화번호·사업자번호·키를 가린 캡처 및 macOS Vision OCR 누출 재검사

## 실행 예시

```bash
# 인테이크 JSON 사전 점검 (오프라인 모드 포함)
npx -y @nomadamas/k-skill@0 exec kakao-sync-signup scripts/precheck.py -- intake.json --offline --privacy-text privacy.txt

# 인테이크 템플릿 및 심사 체크리스트 조회
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/intake-template.md
npx -y @nomadamas/k-skill@0 read kakao-sync-signup references/review-checklist.md

# 캡처 민감정보 OCR 스캔 (macOS)
npx -y @nomadamas/k-skill@0 exec kakao-sync-signup scripts/scan-shots.swift -- ./screenshots --deny "대표자명"
```

## 주의 사항

- **정식 오픈 서비스 전용**: 출시 전(CBT/OBT/미완성 사이트) 서비스는 카카오비즈니스 채널 심사가 `[전환 불가-정식 사업 미개시]`로 반려되므로 정식 앱은 Redirect URI 단계에서 멈추고 테스트 앱 경로로만 진행합니다.
- **사람 개입 지점**: 카카오 로그인/2FA, 계정 본인확인, 비즈니스 채널 심사 최종 동의 및 대표자 휴대폰·전자증명서 인증, 실제 로그인 시험의 `[동의하고 계속하기]`는 자동 우회하지 않고 사용자에게 인계합니다.
- **비가역 액션 보호**: 채널 `검색용 ID`·개발자 채널 이름은 인테이크에서 확정하며, 승인 없는 생성·저장·심사 신청을 금지합니다.
