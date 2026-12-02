# App code: sign-up and readback

What the service code must do so that the console setup turns into CRM data.

Sources:
- REST API: https://developers.kakao.com/docs/latest/ko/kakaologin/rest-api
- Sign-up flow checks: https://developers.kakao.com/docs/latest/ko/kakaosync/faq
- Policy (unlink, destruction, 24-hour rule): https://developers.kakao.com/docs/latest/ko/kakaologin/common#policy
- Error codes (KOE010, KOE320; read 2026-12-01): https://developers.kakao.com/docs/ko/kakaologin/trouble-shooting


## 1. Authorize

```
GET https://kauth.kakao.com/oauth/authorize
  ?response_type=code&client_id=${REST_API_KEY}&redirect_uri=${REDIRECT_URI}&state=${STATE}
```

- `state`: unique per request; check it on return (CSRF).
- `scope`: do not send it on first sign-up. The doc defines it for additional consent
  ("동의항목 추가 동의 요청 시 사용"). Its effect (kakaologin/utilize, 인가 코드 요청 API의 scope
  파라미터 table):
  - 미포함: "앱에 [필수 동의] 또는 [선택 동의]로 설정된 동의항목으로 구성된 동의 화면 표시"
  - 포함: "scope 파라미터에 포함한 동의항목만으로 구성된 동의 화면 표시"
  So a `scope` list silently drops every console item it omits. One live app sent
  `scope=account_email,phone_number,name,plusfriends`; gender and birthyear were 선택 in the
  console and in its privacy policy, but no member was ever asked for them. Grep the
  authorize URL code for `scope` in phase 6, and make code, console and policy agree.
- Then probe what the live site sends, with no login. Run this for every login entry point,
  before and after each deploy that touches authorize code. After a deploy, repeat it until
  the new deploy serves the new value. It prints the status, the host and `scope` only:
  the redirect also carries `client_id` (the REST API key), so do not print it whole.
  ```bash
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' '<login-start URL>' \
    | awk '{ s = "none"; if (match($2, /[?&]scope=[^&]*/)) s = substr($2, RSTART + 7, RLENGTH - 7);
             split($2, u, "/"); print $1, u[3], "scope=" s }'
  ```
  Expect `302 kauth.kakao.com scope=none`. `precheck.py` runs the same probe on
  `login_start_urls`.
- Never "fix" that by adding the missing items to `scope`. A `scope` request is an
  additional-consent request: "사용자는 필요한 동의항목에 동의하거나 동의하지 않고 취소 버튼을
  눌러 동의 화면을 닫을 수 있습니다 … 사용자가 취소한 경우 access_denied" (kakaologin/utilize,
  동의항목 추가 동의 요청 3). Seen 2026-11-27 on a live app: after `gender,birthyear` were
  added, an existing member saw "(Required) Consent to the provision of personal information
  by Kakao — Gender, Birth Year". A member who declines cannot log in. The change was
  reverted the same day. Inferred from the additional-consent doc, not observed (only gender
  and birthyear were): the same trap applies to `plusfriends` in a `scope` list, so a member
  who declined the channel at sign-up would see it as (Required) at every login.
- Verified 2026-12-01 in a test app with a real account: with no `scope`, a new member sees
  the console's 필수/선택 items and the 간편가입 terms; an existing member logs in with no
  consent screen, and items enabled later stay `*_needs_agreement=true`. So drop `scope`,
  set every console item you do not use to 사용 안 함 (예: talk_message), and ask an
  existing member for a new optional item only from a separate, skippable button.
- `service_terms`: only to ask for specific terms later; it must include at least one
  필수 term or no screen appears. Do not send it on first sign-up.
- With OpenID Connect ON, any `scope` request must include `openid`.

## 2. Token and user

1. `POST https://kauth.kakao.com/oauth/token` with `grant_type=authorization_code`,
   `client_id`, `client_secret` (ON by default), `redirect_uri`, `code`. Put the secret in
   the form body, never in the URL.
2. `GET https://kapi.kakao.com/v2/user/me` with `Authorization: Bearer`.
   The client secret is not on the key card. It is on 앱 > 플랫폼 키 > REST API 키 >
   [REST API 키 수정] ("클라이언트 시크릿 코드 값은 [REST API 키 수정] 페이지에서 확인할 수
   있습니다"). That page has two "코드" values: the first is 카카오 로그인, the second is
   비즈니스 인증. The wrong one gives KOE010.
   KOE320: "동일한 인가 코드를 두 번 이상 사용하거나, 이미 만료된 인가 코드를 사용한 경우, 혹은
   인가 코드를 찾을 수 없는 경우" (kakaologin/trouble-shooting). The code was reused, expired or
   not found. The credentials are fine; get a new code.
   Preflight before a real-login hand-off: send the token request with a dummy `code`. Expect
   KOE320. KOE010 means the secret is wrong. Both seen 2026-12-01 in a test app.
3. Key the member on `id` (회원번호). It survives withdrawal and re-join while
   사용자 아이디 고정 is on (it is on by default; shown on 카카오 로그인 > 고급). Email and
   phone change; do not key on them.
4. Treat a field as present only when its `*_needs_agreement` is false and the value
   exists. A 필수 item can still be empty: "[필수 동의]는 ... 카카오계정에 없는 값을 카카오가
   생성해 제공한다는 의미는 아닙니다." (kakaosync/faq)
5. Phone: empty for Kakao accounts without KakaoTalk. Ask for it on the service page or
   proceed without it.
6. Email: use it only when `is_email_valid` and `is_email_verified` are true.
7. Log one line per callback outcome: success, `error=access_denied`, and each Kakao KOE
   code. Hosting runtime logs keep only requests that print output. Without these lines, a
   consent regression cannot be counted.

Call a user-info API within 24 hours of the first login, or Kakao unlinks the user as an
unfinished sign-up (rule since 2020-12-28).

## 3. Terms readback

```
GET https://kapi.kakao.com/v2/user/service_terms?tags=${TAG1},${TAG2}
Authorization: Bearer ${ACCESS_TOKEN}
```

- Response: `service_terms[]` with `tag`, `required`, `agreed`, `revocable`, `agreed_at`
  (UTC, RFC3339), `agreed_by` (`KAUTH` = sign-up screen, `KAPI` = API).
- `result=app_service_terms` lists every active term in the app, agreed or not.
- An unknown tag returns HTTP 400 with code -2. Keep tags in config, and alert on -2.
- Server-side with admin key: add `target_id_type=user_id&target_id=${USER_ID}` and
  `Authorization: KakaoAK ${ADMIN_KEY}`.
- Store per member: tag, agreed, agreed_at, agreed_by. The ad-consent row is the CRM's
  proof of opt-in (see `ad-consent-rules.md`).
- Check required terms before you create the member (kakaosync/faq sign-up flow).

## 4. Channel readback

See `channel-steps.md` Step 5 (`GET /v2/api/talk/channels`).

## 5. Withdrawal and unlink

1. On 회원 탈퇴, call `POST https://kapi.kakao.com/v1/user/unlink`, then delete the member's
   data, including the Kakao member ID, unless the member agreed to retention.
2. Register 앱 > 웹훅 > 연결 해제 웹훅 (or 계정 상태 변경 웹훅) so the service also learns
   about unlinks done outside the service. The console warns when neither is set.
   A live app checked on 2026-11-24 had neither registered.
   Spec (kakaologin/callback, read 2026-11-25):
   - Method GET or POST. Parameters `app_id`, `user_id`, `referrer_type` (`ACCOUNT_DELETE`,
     `FORCED_ACCOUNT_DELETE`, `UNLINK_FROM_ADMIN`, `UNLINK_FROM_APPS`, `INCOMPLETE_SIGN_UP`).
   - Header `Authorization: KakaoAK ${PRIMARY_ADMIN_KEY}`. Compare it with the 대표 어드민 키, and
     compare `app_id` with your app ID.
   - "HTTP 상태 코드 200 OK 로 3초 내에 응답해야 합니다. 사용자 정보가 없거나 오류 발생 시에도
     200 OK 으로 응답해야 합니다."
   - Kakao does not send it when the service itself called `POST /v1/user/unlink`.
   Before you write the handler, find the service's existing withdrawal path. The webhook
   only calls it. If the service has no withdrawal path, stop: the deletion policy (orders
   kept for 5 years under 전자상거래법, what to anonymize, audit rows) is the owner's
   decision, not the agent's. Ask for it in the intake (section D).
   The service also needs the 대표 어드민 키 in its server env. Only the app Owner can see it.
   Move it with the no-print pattern in `console-steps.md` Step 7.
   Testing: do not press [전송] in 도구 > 웹훅 테스트 > 연결 해제 on a live app. It sends the
   signed-in Kakao account's own member ID (seen 2026-11-26), so a working handler deletes the
   tester's real membership. Test instead with the real key and a member ID that does not exist:
   expect 200 and an "unknown user" log line; a wrong `app_id` must give 401.
   Register it at 앱 > 웹훅 > 연결 해제 웹훅 > [웹훅 등록]: 상태 사용함, 메서드 GET (the dialog default),
   URL. Read the card back after saving.
3. Unlinking does not remove the channel friendship. A member who withdraws keeps getting
   channel messages until they block the channel (kakaosync/faq).

## 6. Existing Kakao Login members

If the app already used Kakao Login before Kakao Sync, the member ID stays the same.
Look up by `id` first and update the existing member with the new fields and term
consents instead of creating a new member (kakaosync/faq).
