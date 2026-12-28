# 올리브영 검색 가이드

## 이 기능으로 할 수 있는 일

원본 [`hmmhmmhm/daiso-mcp`](https://github.com/hmmhmmhm/daiso-mcp) 와 npm package [`daiso`](https://www.npmjs.com/package/daiso) 를 사용해 올리브영 **매장 검색, 상품 검색, 재고 확인**을 한다.

- `/api/oliveyoung/stores` 로 매장 검색
- `/api/oliveyoung/products` 로 상품 검색
- `/api/oliveyoung/inventory` 로 재고 확인
- `npx --yes daiso@2 health` 로 endpoint health 확인

## 가장 중요한 규칙

이 기능은 upstream 원본을 그대로 쓴다.
`k-skill` 안에 별도 올리브영 수집기를 추가하지 않고, **MCP 서버를 Claude Code에 직접 설치하지 않고 CLI로 먼저 검증하는 경로**를 기본으로 둔다.
즉, 원본 서버 코드를 이 저장소에 **vendoring 하지 않고** skill/docs 가이드만 유지한다.

즉 기본 경로는 아래 둘 중 하나다.

1. `npx --yes daiso@2 ...`
2. `git clone https://github.com/hmmhmmhm/daiso-mcp.git && cd daiso-mcp && npm install && npm run build`

## 원격 서버 종료와 로컬 실행

- upstream 은 2026-12 에 공개 원격 서버(`https://mcp.aka.page`)의 운영을 종료했다. `daiso` 2.x 는 사용자 PC 에서 올리브영에 직접 요청한다.
- 2026-12-28 확인 기준 로컬 매장·상품 조회는 올리브영 접근 제한으로 `HTTP 403` (`올리브영 직접 요청 실패 (HTTP 403)`) 을 반환한다. upstream 안내대로 403 이면 재시도를 멈추고 올리브영 공식 앱·웹에서 확인하라고 안내한다. 조회 실패를 품절로 말하지 않는다.
- 명령은 `npx --yes daiso@2 ...` 로 버전을 고정한다. 전역에 1.x 가 설치돼 있으면 버전 없는 `npx --yes daiso` 가 1.x 를 실행해 `서버 상태 확인 중 오류 발생: fetch failed` 로 실패한다.

## 먼저 필요한 것

- 인터넷 연결
- Node.js 22 이상 (`daiso` 2.x 의 `engines.node` 는 `>=22`)
- `npx` 또는 `npm`
- 필요하면 `git`

## 가장 빠른 시작: npx CLI

```bash
npx --yes daiso@2 health
npx --yes daiso@2 get /api/oliveyoung/stores --keyword 명동 --limit 5 --json
npx --yes daiso@2 get /api/oliveyoung/products --keyword 선크림 --size 5 --json
npx --yes daiso@2 get /api/oliveyoung/inventory --keyword 선크림 --storeKeyword 명동 --size 5 --json
```

반복 사용이면 전역 설치도 가능하다.

```bash
npm install -g daiso@2
export NODE_PATH="$(npm root -g)"
daiso health
```

## 원본 저장소 clone fallback

버전 고정이나 원본 확인이 필요하면 아래처럼 clone 후 build 결과물 `dist/bin.js` 를 `node` 로 직접 실행한다.
clone checkout 안에서는 `npx daiso ...` 가 `Permission denied` 로 실패할 수 있으므로 이 경로를 기본으로 적는다.

```bash
git clone https://github.com/hmmhmmhm/daiso-mcp.git
cd daiso-mcp
npm install
npm run build
node dist/bin.js health
node dist/bin.js get /api/oliveyoung/stores --keyword 명동 --limit 5 --json
node dist/bin.js get /api/oliveyoung/products --keyword 선크림 --size 5 --json
node dist/bin.js get /api/oliveyoung/inventory --keyword 선크림 --storeKeyword 명동 --size 5 --json
```

## 입력값 권장 순서

1. **지역/매장 키워드**
   - 예: `명동`, `강남역`, `성수`
2. **상품 키워드**
   - 예: `선크림`, `립밤`, `마스크팩`

재고 질문인데 지역/매장 키워드가 없으면 먼저 지역을 보강한다.
상품 종류를 묻는 경우에는 먼저 `/api/oliveyoung/products` 로 후보를 보여주고, 재고 확인이 필요할 때 `/api/oliveyoung/inventory` 로 내려간다.

## 기본 흐름

### 1. health 확인

```bash
npx --yes daiso@2 health
```

### 2. 매장 검색

```bash
npx --yes daiso@2 get /api/oliveyoung/stores --keyword 명동 --limit 5 --json
```

### 3. 상품 검색

```bash
npx --yes daiso@2 get /api/oliveyoung/products --keyword 선크림 --size 5 --json
```

응답에서는 `goodsNumber`, `goodsName`, `priceToPay`, `imageUrl`, `inStock` 를 먼저 본다.

### 4. 재고 확인

```bash
npx --yes daiso@2 get /api/oliveyoung/inventory --keyword 선크림 --storeKeyword 명동 --size 5 --json
```

재고 응답에서는 `inventory.products[].storeInventory.stores[]` 안의 아래 필드를 우선 해석한다.

- `stockLabel` (`재고 9개 이상`, `품절`, `미판매` 등)
- `remainQuantity`
- `stockStatus`
- `storeName`

## 응답 정리 원칙

- 매장 후보가 많으면 상위 2~3개만 먼저 제시한다.
- 상품 후보가 많으면 가격, 이미지 URL, `inStock` 여부를 붙여 상위 3~5개만 요약한다.
- 재고는 `재고 있음 / 품절 / 미판매` 를 매장별로 분리해서 쓴다.
- `imageUrl` 이 있으면 query string(`?l=ko`)을 지우지 않는다.
- 공개 endpoint 특성상 방문 직전 재확인을 권한다.

## 라이브 확인 메모

2026-12-28, `daiso` 2.3.0 로컬 실행(키 없음)에서 `get /api/oliveyoung/stores --keyword 명동` 과 `get /api/oliveyoung/products --keyword 선크림` 은 둘 다 `HTTP 403` 이었다.

아래는 원격 서버 운영 중이던 2026-04-05 기록이다.

- `npx --yes daiso@2 health` → `status: ok`, endpoint `https://mcp.aka.page/mcp`
- local clone + build 후 `node dist/bin.js get /api/oliveyoung/stores --keyword 명동 --limit 3 --json`
  - `명동타임워크점`, `명동2가점`, `올리브영 명동 타운` 등 매장 후보 확인
- local clone + build 후 `node dist/bin.js get /api/oliveyoung/products --keyword 선크림 --size 3 --json`
  - `totalCount: 435`, `imageUrl`, `priceToPay`, `inStock` 포함 상품 후보 확인
- local clone + build 후 `node dist/bin.js get /api/oliveyoung/inventory --keyword 선크림 --storeKeyword 명동 --size 3 --json`
  - `stockLabel: 재고 9개 이상 / 품절 / 미판매`, `remainQuantity`, `storeName` 확인

같은 날짜에 public `npx --yes daiso@2 get /api/oliveyoung/stores ...` 는 한 차례 `Zyte API 호출 실패: 503 Service Unavailable` 를 반환했다. 그래서 문서 기본 경로는 여전히 CLI first 이지만, **재시도 또는 clone fallback** 을 함께 안내한다.

## 제한사항

- 로컬 직접 요청은 올리브영 접근 제한으로 `HTTP 403` 이 날 수 있다. 403 은 재시도하지 않는다.
- 그 밖의 5xx/503 은 한두 번 재시도한다.
- 넓은 지역 키워드는 먼 지점까지 섞일 수 있다.
- 재고 수량은 실시간 100% 보장값이 아니다.
- 주문/결제 자동화는 다루지 않는다.

## 참고 링크

- 원본 repo: `https://github.com/hmmhmmhm/daiso-mcp`
- npm package: `https://www.npmjs.com/package/daiso`
- 로컬 전환 안내: `https://github.com/hmmhmmhm/daiso-mcp/blob/main/docs/local-cli-migration.md`
- 아래 `mcp.aka.page` 경로는 2026-12 운영 종료. 같은 경로를 로컬 CLI 의 `daiso get` 으로 호출한다.
- Olive Young stores API: `https://mcp.aka.page/api/oliveyoung/stores`
- Olive Young products API: `https://mcp.aka.page/api/oliveyoung/products`
- Olive Young inventory API: `https://mcp.aka.page/api/oliveyoung/inventory`
