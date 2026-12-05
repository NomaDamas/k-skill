// allow: SIZE_OK - Integration suite intentionally validates the assembled proxy across route groups.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildServer,
  buildRateLimiter,
  buildRouteUsageFields,
  createMemoryCache,
  getErrorLogLevel,
  isFailureResponse,
  makeCacheKey,
  normalizeAssemblyBillSearchQuery,
  normalizeAssemblyVoteQuery,
  normalizeCoupangProductSearchQuery,
  normalizeData4LibraryBookDetailQuery,
  normalizeData4LibraryBookExistsQuery,
  normalizeData4LibraryBookSearchQuery,
  normalizeData4LibraryLibrariesByBookQuery,
  normalizeData4LibraryLibrarySearchQuery,
  normalizeKakaoLocalGeocodeQuery,
  normalizeKosisDataQuery,
  normalizeKosisExplainQuery,
  normalizeKosisIndicatorQuery,
  normalizeKosisListQuery,
  normalizeKosisMetaQuery,
  normalizeKosisSearchQuery,
  normalizeKoreanHolidayQuery,
  normalizeKopisListQuery,
  normalizeKstartupQuery,
  normalizeKrWhoisAsQuery,
  normalizeKrWhoisDomainQuery,
  normalizeKrWhoisIpQuery,
  normalizeNhisCheckupQuery,
  normalizeNhisLongTermCareQuery,
  normalizeNtsBusinessStatusQuery,
  normalizeNtsBusinessValidateQuery,
  normalizeUnmatchedPath,
  parseQueryStringWithEucKrFallback,
  proxyAirKoreaRequest,
  proxyData4LibraryRequest,
  proxyHrfcoWaterLevelRequest,
  proxyKakaoLocalRequest,
  proxyKosisRequest,
  proxyKmaWeatherRequest,
  proxySeoulBikeRealtimeRequest,
  proxySeoulBikeStationsRequest,
  proxySeoulCityDataRequest,
  proxySeoulSubwayRequest
} = require("../src/server");
const {
  buildCoupangAuthorization,
  buildCoupangSignedDate,
  normalizeCoupangProducts
} = require("../src/coupang");
const { parseXmlItems } = require("../src/molit");
const { getCurrentKstDate, KRX_DEFAULT_BAS_DD_MAX_LOOKBACK_DAYS } = require("../src/krx-stock");
const { resolveEducationOfficeFromNaturalLanguage } = require("../src/neis-office-codes");
const { classifyUpstreamFailure } = require("../src/upstream-errors");
const { inspect } = require("node:util");

// Minimal Fastify-compatible logger that records every call so tests can assert
// on what actually reaches Pino. `child` returns the same recorder so all
// request-scoped logs land in one place.
function createCapturingLogger() {
  const entries = [];
  const record = (level) => (...args) => {
    entries.push({ level, args });
  };
  const logger = {
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    debug: record("debug"),
    trace: record("trace"),
    fatal: record("fatal"),
    level: "info",
    child() {
      return logger;
    }
  };
  return {
    logger,
    entries,
    text: () => entries.map((entry) => inspect(entry.args, { depth: 6 })).join("\n")
  };
}

test("makeCacheKey requires a non-empty route to prevent cross-route collisions", () => {
  assert.throws(() => makeCacheKey({ q: "강남" }), /route/);
  assert.throws(() => makeCacheKey({ route: "", q: "강남" }), /route/);
  assert.throws(() => makeCacheKey(null), /route/);
  assert.throws(() => makeCacheKey(undefined), /route/);

  const sameShapeA = makeCacheKey({ route: "alpha", q: "x" });
  const sameShapeB = makeCacheKey({ route: "beta", q: "x" });
  assert.notEqual(sameShapeA, sameShapeB, "different routes must yield different cache keys");

  const duplicate = makeCacheKey({ route: "alpha", q: "x" });
  assert.equal(sameShapeA, duplicate, "same input must produce same key");
});

test("Coupang normalizer and HMAC signer produce stable API inputs", () => {
  assert.deepEqual(normalizeCoupangProductSearchQuery({
    q: "  무선청소기 ",
    limit: "99",
    sub_id: "skill-test"
  }), {
    keyword: "무선청소기",
    limit: 10,
    subId: "skill-test"
  });
  assert.throws(() => normalizeCoupangProductSearchQuery({ q: "a" }), /at least 2/);

  const signedDate = buildCoupangSignedDate(new Date("2026-08-21T00:00:00.000Z"));
  assert.equal(signedDate, "260821T000000Z");
  assert.match(buildCoupangAuthorization({
    accessKey: "access",
    secretKey: "secret",
    method: "GET",
    pathWithQuery: "/v2/test?keyword=%EB%AC%B4%EC%84%A0",
    signedDate
  }), /^CEA algorithm=HmacSHA256, access-key=access, signed-date=260821T000000Z, signature=[0-9a-f]{64}$/);
});

test("normalizeCoupangProducts maps the documented productData shape", () => {
  assert.deepEqual(normalizeCoupangProducts({
    data: {
      productData: [{
        productId: 123,
        productName: "무선청소기",
        productPrice: 109000,
        productUrl: "https://www.coupang.com/vp/products/123",
        productImage: "https://image.example/123.jpg",
        reviewCount: 42,
        ratingAverage: 4.7,
        isRocket: true
      }]
    }
  }), [{
    rank: 1,
    product_id: "123",
    title: "무선청소기",
    price: 109000,
    price_text: "109,000원",
    url: "https://www.coupang.com/vp/products/123",
    image_url: "https://image.example/123.jpg",
    mall_name: null,
    review_count: 42,
    score: 4.7,
    is_rocket: true,
    is_free_shipping: false
  }]);
});

test("Coupang product search route rejects missing credentials and invalid queries", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const invalid = await app.inject({
    method: "GET",
    url: "/v1/coupang/products/search?q=a"
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error, "bad_request");

  const missing = await app.inject({
    method: "GET",
    url: "/v1/coupang/products/search?q=%EB%AC%B4%EC%84%A0%EC%B2%AD%EC%86%8C%EA%B8%B0"
  });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.json().error, "upstream_not_configured");
});

test("Coupang product search signs upstream requests and caches normalized results", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(JSON.stringify({
      rCode: "0",
      data: {
        productData: [{
          productId: 123,
          productName: "저소음 무선청소기",
          productPrice: 109000,
          productUrl: "https://www.coupang.com/vp/products/123",
          isRocket: true
        }]
      }
    }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({
    env: {
      COUPANG_ACCESS_KEY: "test-access",
      COUPANG_SECRET_KEY: "test-secret",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    },
    now: () => new Date("2026-08-21T00:00:00.000Z")
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/coupang/products/search?q=%EB%AC%B4%EC%84%A0%EC%B2%AD%EC%86%8C%EA%B8%B0&limit=5&subId=k-skill"
  });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().items[0].title, "저소음 무선청소기");
  assert.equal(first.json().items[0].is_rocket, true);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /products\/search\?keyword=/);
  assert.match(calls[0].url, /limit=5/);
  assert.match(calls[0].url, /subId=k-skill/);
  assert.match(calls[0].options.headers.Authorization, /access-key=test-access/);
  assert.doesNotMatch(first.body, /test-access|test-secret/);

  const second = await app.inject({
    method: "GET",
    url: "/v1/coupang/products/search?q=%EB%AC%B4%EC%84%A0%EC%B2%AD%EC%86%8C%EA%B8%B0&limit=5&subId=k-skill"
  });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(calls.length, 1);
});

test("Coupang product search maps an HTTP 200 error envelope to a 502 instead of an empty success", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    // The Coupang gateway answers HTTP 200 and carries the real status in the envelope.
    return new Response(JSON.stringify({ rCode: "403", rMessage: "Not authorized." }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({
    env: {
      COUPANG_ACCESS_KEY: "test-access",
      COUPANG_SECRET_KEY: "test-secret",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    },
    now: () => new Date("2026-08-21T00:00:00.000Z")
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/coupang/products/search?q=%EB%AC%B4%EC%84%A0%EC%B2%AD%EC%86%8C%EA%B8%B0&limit=3";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 502);
  assert.equal(first.json().error, "upstream_forbidden");
  assert.equal(first.json().upstream.body_snippet, "rCode=403 rMessage=Not authorized.");
  assert.doesNotMatch(first.body, /test-access|test-secret/);
  assert.equal(calls.length, 1);

  // Failure responses must never be cached, so the retry reaches upstream again.
  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 502);
  assert.equal(second.json().error, "upstream_forbidden");
  assert.equal(second.json().proxy.cache.hit, false);
  assert.equal(calls.length, 2);
});

test("Coupang product search classifies numeric and code-style error envelopes", async (t) => {
  const originalFetch = global.fetch;
  const cases = [
    {
      body: { rCode: 401, rMessage: "Expired access key." },
      error: "upstream_forbidden",
      snippet: "rCode=401 rMessage=Expired access key."
    },
    {
      body: { code: "ERROR", message: "Invalid request." },
      error: "upstream_error",
      snippet: "code=ERROR message=Invalid request."
    }
  ];
  t.after(() => {
    global.fetch = originalFetch;
  });

  for (const testCase of cases) {
    global.fetch = async () =>
      new Response(JSON.stringify(testCase.body), {
        status: 200,
        headers: { "content-type": "application/json" }
      });

    const app = buildServer({
      env: {
        COUPANG_ACCESS_KEY: "test-access",
        COUPANG_SECRET_KEY: "test-secret"
      },
      now: () => new Date("2026-08-21T00:00:00.000Z")
    });

    const response = await app.inject({
      method: "GET",
      url: "/v1/coupang/products/search?q=%EB%AC%B4%EC%84%A0%EC%B2%AD%EC%86%8C%EA%B8%B0"
    });
    await app.close();

    assert.equal(response.statusCode, 502);
    assert.equal(response.json().error, testCase.error);
    assert.equal(response.json().upstream.body_snippet, testCase.snippet);
  }
});

test("Coupang product search keeps successful rCode 0 responses with empty data", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(JSON.stringify({ rCode: 0, rMessage: "", data: [] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({
    env: {
      COUPANG_ACCESS_KEY: "test-access",
      COUPANG_SECRET_KEY: "test-secret",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    },
    now: () => new Date("2026-08-21T00:00:00.000Z")
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/coupang/products/search?q=%EB%AC%B4%EC%84%A0%EC%B2%AD%EC%86%8C%EA%B8%B0&limit=3";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json().items, []);
  assert.equal(first.json().upstream.response_code, "0");

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(calls.length, 1);
});

test("health reports Coupang configuration only when both keys are present", async (t) => {
  const missing = buildServer({ env: { COUPANG_ACCESS_KEY: "access-only" } });
  const configured = buildServer({
    env: {
      COUPANG_ACCESS_KEY: "access",
      COUPANG_SECRET_KEY: "secret"
    }
  });
  t.after(async () => {
    await missing.close();
    await configured.close();
  });

  assert.equal((await missing.inject({ method: "GET", url: "/health" })).json().upstreams.coupangConfigured, false);
  assert.equal((await configured.inject({ method: "GET", url: "/health" })).json().upstreams.coupangConfigured, true);
});

test("isFailureResponse flags explicit errors, upstream degradation, and empty-items-with-warnings", () => {
  assert.equal(isFailureResponse({ error: "bad_request", message: "..." }), true);
  assert.equal(isFailureResponse({ upstream: { degraded: true } }), true);
  assert.equal(
    isFailureResponse({ items: [], warnings: ["upstream invalid"] }),
    true,
    "empty items plus warnings must be treated as failure"
  );

  assert.equal(isFailureResponse({ items: [{ id: 1 }], warnings: ["sample feed"] }), false,
    "non-empty items with warnings is a graceful fallback, not a failure");
  assert.equal(isFailureResponse({ items: [] }), false, "empty items alone is valid (zero hits)");
  assert.equal(isFailureResponse({ warnings: [] }), false);
  assert.equal(isFailureResponse({ forecast: [], baseDate: "20260420" }), false,
    "routes without items/warnings convention pass through");
  assert.equal(isFailureResponse(null), false);
  assert.equal(isFailureResponse("string"), false);
});

test("createMemoryCache refuses to store failure responses", () => {
  const cache = createMemoryCache();

  assert.equal(cache.set("k1", { items: [], warnings: ["upstream invalid"] }, 60000), false);
  assert.equal(cache.get("k1"), null, "failure payload must not be persisted");

  assert.equal(cache.set("k2", { error: "bad_request" }, 60000), false);
  assert.equal(cache.get("k2"), null);

  assert.equal(cache.set("k3", { upstream: { degraded: true } }, 60000), false);
  assert.equal(cache.get("k3"), null);

  assert.equal(cache.set("k4", { items: [{ id: 1 }] }, 60000), true);
  assert.deepEqual(cache.get("k4"), { items: [{ id: 1 }] }, "successful payload must be stored");
});

test("createMemoryCache stays bounded and evicts expired or oldest entries", () => {
  let currentTime = 1000;
  const cache = createMemoryCache({ maxEntries: 2, now: () => currentTime });

  cache.set("expired", { value: 1 }, 10);
  cache.set("fresh", { value: 2 }, 1000);
  currentTime = 1020;
  cache.set("next", { value: 3 }, 1000);

  assert.equal(cache.get("expired"), null);
  assert.deepEqual(cache.get("fresh"), { value: 2 });
  assert.deepEqual(cache.get("next"), { value: 3 });

  cache.set("last", { value: 4 }, 1000);
  assert.equal(cache.get("fresh"), null, "oldest live entry should be evicted at capacity");
  assert.deepEqual(cache.get("next"), { value: 3 });
  assert.deepEqual(cache.get("last"), { value: 4 });
});

test("createMemoryCache enforces its byte budget", () => {
  const cache = createMemoryCache({
    maxEntries: 10,
    maxBytes: 5,
    sizeOf: (value) => value.length
  });

  assert.equal(cache.set("too-large", "123456", 60000), false);
  assert.equal(cache.get("too-large"), null);
  assert.equal(cache.set("first", "123", 60000), true);
  assert.equal(cache.set("second", "456", 60000), true);
  assert.equal(cache.get("first"), null);
  assert.equal(cache.get("second"), "456");
});

test("rate limiter bounds tracked client IPs", () => {
  let currentTime = 1000;
  const limiter = buildRateLimiter({
    rateLimitWindowMs: 1000,
    rateLimitMax: 1,
    rateLimitMaxClients: 2
  }, { now: () => currentTime });
  const reply = { code() { return this; }, send() {} };

  assert.equal(limiter({ ip: "198.51.100.1" }, reply), true);
  assert.equal(limiter({ ip: "198.51.100.2" }, reply), true);
  assert.equal(limiter({ ip: "198.51.100.3" }, reply), true);
  assert.equal(limiter({ ip: "198.51.100.1" }, reply), true, "evicted IP should start a fresh window");

  currentTime = 2500;
  assert.equal(limiter({ ip: "198.51.100.4" }, reply), true, "expired entries should be removed before eviction");
});

test("route usage stats count endpoint calls by route pattern and skip /health", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const health = await app.inject({ method: "GET", url: "/health?source=monitor" });
  assert.equal(health.statusCode, 200);
  assert.equal(app.routeUsageStats.size, 0, "health checks must not be counted as usage");

  await app.inject({ method: "GET", url: "/v1/kr-whois/domain?domain=example.kr" });
  await app.inject({ method: "GET", url: "/v1/kr-whois/domain?domain=example.kr" });
  await app.inject({ method: "GET", url: "/v1/kr-whois/ip?ip=8.8.8.8" });
  assert.equal(app.routeUsageStats.get("/v1/kr-whois/domain"), 2);
  assert.equal(app.routeUsageStats.get("/v1/kr-whois/ip"), 1);

  const notFound = await app.inject({ method: "GET", url: "/v1/no-such-route?x=1" });
  assert.equal(notFound.statusCode, 404);
  await app.inject({ method: "GET", url: "/another/arbitrary/missing/path" });
  assert.equal(app.routeUsageStats.get("__unmatched__"), 2, "unmatched paths must use one bounded aggregation key");
});

test("route usage attribution normalizes unmatched paths and excludes query values", () => {
  assert.equal(
    normalizeUnmatchedPath("/users/123/550e8400-e29b-41d4-a716-446655440000/aabbccddeeff"),
    "/users/:n/:n/:n"
  );

  const fields = buildRouteUsageFields({
    route: "/v1/example",
    statusCode: 400,
    query: { secret: "must-not-leak-example", page: "1" },
    clientIp: "203.0.113.10",
    attributionSalt: "test-salt",
    errorCode: "bad_request"
  });

  assert.deepEqual(fields.queryKeys, ["page", "secret"]);
  assert.match(fields.queryHash, /^[a-f0-9]{8}$/);
  assert.match(fields.clientHash, /^[a-f0-9]{8}$/);
  assert.equal(fields.errorCode, "bad_request");
  assert.doesNotMatch(JSON.stringify(fields), /must-not-leak-example|203\.0\.113\.10/);
});

test("error handler uses warn for 4xx and error for 5xx", () => {
  assert.equal(getErrorLogLevel(400), "warn");
  assert.equal(getErrorLogLevel(499), "warn");
  assert.equal(getErrorLogLevel(500), "error");
  assert.equal(getErrorLogLevel(503), "error");
});

test("unmatched path attribution stays bounded", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  for (let index = 0; index < 105; index += 1) {
    await app.inject({ method: "GET", url: `/missing/path-${index}` });
  }

  assert.equal(app.unmatchedPathStats.size, 100);
});

test("privacy policy is publicly readable and linked from every response", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const privacy = await app.inject({ method: "GET", url: "/privacy" });
  assert.equal(privacy.statusCode, 200);
  assert.match(privacy.headers["content-type"], /^text\/html/);
  assert.equal(privacy.headers.link, "</privacy>; rel=\"privacy-policy\"");
  assert.match(privacy.body, /<html lang="ko">/);
  assert.match(privacy.body, /name="k-skill-privacy-policy-version" content="2026-08-18"/);
  assert.equal(privacy.headers["x-content-type-options"], "nosniff");

  const health = await app.inject({ method: "GET", url: "/health" });
  assert.equal(health.headers.link, "</privacy>; rel=\"privacy-policy\"");
  assert.equal(health.json().privacy_policy, "/privacy");
});

test("Korean holiday normalizer validates operation and solar year/month", () => {
  assert.deepEqual(normalizeKoreanHolidayQuery({ type: "rest", year: "2026", month: "7", limit: "20" }), {
    operation: "rest",
    solYear: "2026",
    solMonth: "07",
    pageNo: 1,
    numOfRows: 20
  });
  assert.deepEqual(normalizeKoreanHolidayQuery({ operation: "solarTerm", solYear: "2026" }), {
    operation: "solarTerm",
    solYear: "2026",
    solMonth: null,
    pageNo: 1,
    numOfRows: 100
  });
  assert.throws(() => normalizeKoreanHolidayQuery({ year: "26" }), /solYear/);
  assert.throws(() => normalizeKoreanHolidayQuery({ year: "2026", month: "13" }), /solMonth/);
  assert.throws(() => normalizeKoreanHolidayQuery({ year: "2026", operation: "unknown" }), /operation/);
});

test("Korean holiday route injects ServiceKey and caches XML success", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      "<response><header><resultCode>00</resultCode><resultMsg>OK</resultMsg></header><body><items><item><dateName>광복절</dateName><isHoliday>Y</isHoliday><locdate>20260815</locdate></item></items></body></response>",
      { status: 200, headers: { "content-type": "application/xml;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/v1/korean-holiday/calendar?operation=rest&year=2026&month=08" });
  assert.equal(first.statusCode, 200);
  assert.match(first.body, /광복절/);
  assert.match(calls[0], /\/SpcdeInfoService\/getRestDeInfo\?/);
  assert.match(calls[0], /ServiceKey=data-go-key-example/);
  assert.match(calls[0], /solYear=2026/);
  assert.match(calls[0], /solMonth=08/);

  const second = await app.inject({ method: "GET", url: "/v1/korean-holiday/calendar?operation=rest&year=2026&month=08" });
  assert.equal(second.statusCode, 200);
  assert.equal(calls.length, 1);
});

test("Korean holiday route maps solar-term operation and missing key", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response("<response><body><items /></body></response>", {
      status: 200,
      headers: { "content-type": "application/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  const missingApp = buildServer({ env: {} });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
    await missingApp.close();
  });

  assert.equal((await app.inject({ method: "GET", url: "/v1/korean-holiday/calendar?operation=solarTerm&year=2026" })).statusCode, 200);
  assert.match(calls[0], /get24DivisionsInfo/);
  const missing = await missingApp.inject({ method: "GET", url: "/v1/korean-holiday/calendar?year=2026" });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.json().error, "upstream_not_configured");
});

test("Korean holiday route reports rejected upstream key", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    "<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE KEY IS NOT REGISTERED ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>",
    { status: 200, headers: { "content-type": "application/xml" } }
  );
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "bad-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const rejected = await app.inject({ method: "GET", url: "/v1/korean-holiday/calendar?year=2026" });
  assert.equal(rejected.statusCode, 502);
  assert.equal(rejected.json().error, "upstream_forbidden");
});

test("KR WHOIS domain normalizer accepts only .kr and .한국 domains", () => {
  assert.deepEqual(normalizeKrWhoisDomainQuery({ domain: "https://KISA.or.kr/path" }), {
    query: "kisa.or.kr",
    answer: "json"
  });
  assert.deepEqual(normalizeKrWhoisDomainQuery({ q: "예시.한국" }), {
    query: "예시.한국",
    answer: "json"
  });

  assert.throws(() => normalizeKrWhoisDomainQuery({}), /domain/);
  assert.throws(() => normalizeKrWhoisDomainQuery({ domain: "example.com" }), /\.kr/);
  assert.throws(() => normalizeKrWhoisDomainQuery({ domain: "bad..or.kr" }), /valid domain/);
  assert.throws(() => normalizeKrWhoisDomainQuery({ domain: "-bad.or.kr" }), /valid domain/);
  assert.throws(() => normalizeKrWhoisDomainQuery({ domain: "bad-.or.kr" }), /valid domain/);
});

test("KR WHOIS domain route injects serviceKey server-side and caches success", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({ result_code: "10000", result_msg: "정상 응답 입니다.", name: "kisa.or.kr" }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/v1/kr-whois/domain?domain=kisa.or.kr" });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().name, "kisa.or.kr");
  assert.match(calls[0], /\/B551505\/whois\/domain_name\?/);
  assert.match(calls[0], /serviceKey=data-go-key-example/);
  assert.match(calls[0], /query=kisa\.or\.kr/);
  assert.match(calls[0], /answer=json/);

  const second = await app.inject({ method: "GET", url: "/v1/kr-whois/domain?domain=kisa.or.kr" });
  assert.equal(second.statusCode, 200);
  assert.equal(calls.length, 1, "second request must be served from cache");
});

test("KR WHOIS domain route reports missing and rejected upstream key", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const missing = await app.inject({ method: "GET", url: "/v1/kr-whois/domain?domain=kisa.or.kr" });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.json().error, "upstream_not_configured");

  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    "<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE KEY IS NOT REGISTERED ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>",
    { status: 200, headers: { "content-type": "application/xml" } }
  );
  const rejectedApp = buildServer({ env: { DATA_GO_KR_API_KEY: "bad-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await rejectedApp.close();
  });

  const rejected = await rejectedApp.inject({ method: "GET", url: "/v1/kr-whois/domain?domain=kisa.or.kr" });
  assert.equal(rejected.statusCode, 502);
  assert.equal(rejected.json().error, "upstream_forbidden");
});

test("KR WHOIS IP and AS normalizers accept canonical public lookup inputs", () => {
  assert.deepEqual(normalizeKrWhoisIpQuery({ ip: "202.30.50.51" }), {
    query: "202.30.50.51",
    answer: "json"
  });
  assert.deepEqual(normalizeKrWhoisIpQuery({ q: "2001:dc0::1" }), {
    query: "2001:dc0::1",
    answer: "json"
  });
  assert.deepEqual(normalizeKrWhoisAsQuery({ asn: "as9700" }), {
    query: "AS9700",
    answer: "json"
  });

  assert.throws(() => normalizeKrWhoisIpQuery({}), /IP address/);
  assert.throws(() => normalizeKrWhoisIpQuery({ ip: "999.1.1.1" }), /valid IP/);
  assert.throws(() => normalizeKrWhoisAsQuery({ asn: "9700" }), /AS number/);
  assert.throws(() => normalizeKrWhoisAsQuery({ asn: "AS0" }), /valid AS/);
});

test("KR WHOIS IP and AS routes inject the server key and cache per operation", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    const parsed = new URL(String(url));
    calls.push(parsed);
    return new Response(
      JSON.stringify({
        response: {
          result: { result_code: "10000", result_msg: "정상 응답 입니다." },
          whois: { query: parsed.searchParams.get("query") }
        }
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const ipFirst = await app.inject({ method: "GET", url: "/v1/kr-whois/ip?ip=202.30.50.51" });
  const ipSecond = await app.inject({ method: "GET", url: "/v1/kr-whois/ip?q=202.30.50.51" });
  const asFirst = await app.inject({ method: "GET", url: "/v1/kr-whois/as?asn=AS9700" });
  const asSecond = await app.inject({ method: "GET", url: "/v1/kr-whois/as?q=as9700" });

  assert.equal(ipFirst.statusCode, 200);
  assert.equal(ipSecond.statusCode, 200);
  assert.equal(asFirst.statusCode, 200);
  assert.equal(asSecond.statusCode, 200);
  assert.equal(calls.length, 2, "each operation should cache its successful response");
  assert.equal(calls[0].pathname, "/B551505/whois/ip_address");
  assert.equal(calls[0].searchParams.get("serviceKey"), "data-go-key-example");
  assert.equal(calls[0].searchParams.get("query"), "202.30.50.51");
  assert.equal(calls[1].pathname, "/B551505/whois/as_number");
  assert.equal(calls[1].searchParams.get("query"), "AS9700");
});

test("KR WHOIS IP and AS routes redact echoed keys and do not cache semantic failures", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    const body = calls === 1
      ? JSON.stringify({ response: { result: { result_code: "11000", result_msg: "serviceKey=data-go-key-example" } } })
      : JSON.stringify({ response: { result: { result_code: "10000", result_msg: "정상 응답 입니다." } } });
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/kr-whois/ip?ip=202.30.50.51";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.doesNotMatch(first.body, /data-go-key-example/);
  assert.match(first.body, /\[REDACTED\]/);

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.match(second.body, /10000/);
  assert.equal(calls, 2, "WHOIS semantic failures must not be cached");
});

test("KR WHOIS routes do not expose the server key when fetch throws", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    throw new Error(`request failed for ${url}`);
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "super-secret-data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const url of [
    "/v1/kr-whois/domain?domain=kisa.or.kr",
    "/v1/kr-whois/ip?ip=202.30.50.51",
    "/v1/kr-whois/as?asn=AS9700"
  ]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().error, "upstream_fetch_failed");
    assert.doesNotMatch(response.body, /super-secret-data-go-key-example/);
    assert.doesNotMatch(response.body, /serviceKey=/i);
  }
});

test("NHIS long-term care normalizer validates bounded search params", () => {
  assert.deepEqual(
    normalizeNhisLongTermCareQuery({
      q: "강남",
      sido: "11",
      sigungu: "11680",
      service_kind: "1",
      page: "2",
      limit: "20"
    }),
    {
      adminNm: "강남",
      siDoCd: "11",
      siGunGuCd: "11680",
      serviceKind: "1",
      pageNo: 2,
      numOfRows: 20
    }
  );

  assert.throws(() => normalizeNhisLongTermCareQuery({}), /adminNm/);
  assert.throws(() => normalizeNhisLongTermCareQuery({ sido: "서울" }), /siDoCd/);
  assert.throws(() => normalizeNhisLongTermCareQuery({ q: "강남", limit: "101" }), /numOfRows/);
});

test("NHIS checkup normalizer validates search params and operation aliases", () => {
  assert.deepEqual(
    normalizeNhisCheckupQuery("by-region", {
      q: "검진",
      sido: "11",
      sigungu: "11680",
      page: "2",
      limit: "20"
    }),
    {
      operation: "by-region",
      upstreamOperation: "getRegnHmcList",
      hmcNm: "검진",
      siDoCd: "11",
      siGunGuCd: "11680",
      hchkTypeCd: null,
      pageNo: 2,
      numOfRows: 20
    }
  );

  assert.equal(
    normalizeNhisCheckupQuery("holiday", { hmc_nm: "주말", limit: "5" }).upstreamOperation,
    "getHolidaysHmcList"
  );
  assert.equal(
    normalizeNhisCheckupQuery("by-checkup-type", { sido: "11", hchk_type: "1" }).upstreamOperation,
    "getHchkTypesHmcList"
  );
  assert.equal(
    normalizeNhisCheckupQuery("list", { hmc_nm: "검진" }).upstreamOperation,
    "getHmcList"
  );

  assert.throws(() => normalizeNhisCheckupQuery("unknown", { q: "검진" }), /operation/);
  assert.throws(() => normalizeNhisCheckupQuery("by-region", {}), /hmcNm/);
  assert.throws(() => normalizeNhisCheckupQuery("by-region", { sido: "서울" }), /siDoCd/);
  assert.throws(() => normalizeNhisCheckupQuery("by-checkup-type", { sido: "11", hchk_type: "암" }), /hchkTypeCd/);
});

test("NHIS checkup route injects serviceKey and caches XML success", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      "<response><header><resultCode>00</resultCode><resultMsg>OK</resultMsg></header><body><items><item><hmcNm>강남검진센터</hmcNm></item></items></body></response>",
      { status: 200, headers: { "content-type": "application/xml;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/nhis/checkup/by-region?q=%EA%B2%80%EC%A7%84&sido=11&sigungu=11680&limit=5";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.match(first.body, /강남검진센터/);
  assert.match(calls[0], /HmcSearchService\/getRegnHmcList/);
  assert.match(calls[0], /serviceKey=data-go-key-example/);
  assert.match(calls[0], /hmcNm=%EA%B2%80%EC%A7%84/);
  assert.match(calls[0], /siDoCd=11/);
  assert.match(calls[0], /siGunGuCd=11680/);
  assert.match(calls[0], /numOfRows=5/);

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.equal(calls.length, 1, "second request must be served from cache");
});

test("NHIS checkup route reports missing and rejected upstream key", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const missing = await app.inject({ method: "GET", url: "/v1/nhis/checkup/holiday?q=%EC%A3%BC%EB%A7%90" });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.json().error, "upstream_not_configured");

  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    "<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE KEY IS NOT REGISTERED ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>",
    { status: 200, headers: { "content-type": "application/xml" } }
  );
  const rejectedApp = buildServer({ env: { DATA_GO_KR_API_KEY: "bad-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await rejectedApp.close();
  });

  const rejected = await rejectedApp.inject({ method: "GET", url: "/v1/nhis/checkup/by-checkup-type?sido=11&hchk_type=1" });
  assert.equal(rejected.statusCode, 502);
  assert.equal(rejected.json().error, "upstream_forbidden");
});

test("NHIS checkup route maps HTTP auth rejection to upstream_forbidden", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    "Unauthorized",
    { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } }
  );
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "bad-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const rejected = await app.inject({ method: "GET", url: "/v1/nhis/checkup/list?q=%EA%B2%80%EC%A7%84" });
  assert.equal(rejected.statusCode, 502);
  assert.equal(rejected.json().error, "upstream_forbidden");
});

test("NHIS long-term care route injects serviceKey and caches XML success", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      "<response><header><resultCode>00</resultCode><resultMsg>OK</resultMsg></header><body><items><item><adminNm>강남요양원</adminNm></item></items></body></response>",
      { status: 200, headers: { "content-type": "application/xml;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/v1/nhis/long-term-care?q=%EA%B0%95%EB%82%A8&sido=11&limit=5" });
  assert.equal(first.statusCode, 200);
  assert.match(first.body, /강남요양원/);
  assert.match(calls[0], /getBillGreentInsttSearchList02/);
  assert.match(calls[0], /serviceKey=data-go-key-example/);
  assert.match(calls[0], /adminNm=%EA%B0%95%EB%82%A8/);
  assert.match(calls[0], /siDoCd=11/);
  assert.match(calls[0], /numOfRows=5/);

  const second = await app.inject({ method: "GET", url: "/v1/nhis/long-term-care?q=%EA%B0%95%EB%82%A8&sido=11&limit=5" });
  assert.equal(second.statusCode, 200);
  assert.equal(calls.length, 1, "second request must be served from cache");
});

test("NHIS long-term care route reports missing and rejected upstream key", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const missing = await app.inject({ method: "GET", url: "/v1/nhis/long-term-care?q=%EA%B0%95%EB%82%A8" });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.json().error, "upstream_not_configured");

  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    "<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE KEY IS NOT REGISTERED ERROR</returnAuthMsg></cmmMsgHeader></OpenAPI_ServiceResponse>",
    { status: 200, headers: { "content-type": "application/xml" } }
  );
  const rejectedApp = buildServer({ env: { DATA_GO_KR_API_KEY: "bad-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await rejectedApp.close();
  });

  const rejected = await rejectedApp.inject({ method: "GET", url: "/v1/nhis/long-term-care?q=%EA%B0%95%EB%82%A8" });
  assert.equal(rejected.statusCode, 502);
  assert.equal(rejected.json().error, "upstream_forbidden");
});

test("Assembly bill and vote normalizers validate required public params", () => {
  assert.deepEqual(
    normalizeAssemblyBillSearchQuery({ query: "간호법", page: "2", limit: "20" }),
    {
      Type: "json",
      pIndex: 2,
      pSize: 20,
      ERACO: "제21대",
      BILL_NM: "간호법"
    }
  );
  assert.deepEqual(
    normalizeAssemblyVoteQuery({ age: "21", billId: "PRC_TEST", memberName: "홍길동", voteResult: "찬성" }),
    {
      Type: "json",
      pIndex: 1,
      pSize: 10,
      AGE: "21",
      BILL_ID: "PRC_TEST",
      HG_NM: "홍길동",
      RESULT_VOTE_MOD: "찬성"
    }
  );
  assert.throws(() => normalizeAssemblyVoteQuery({ billId: "PRC_TEST" }), /age/);
  assert.throws(() => normalizeAssemblyVoteQuery({ age: "제21대", billId: "PRC_TEST" }), /valid age/);
  assert.throws(() => normalizeAssemblyBillSearchQuery({ limit: "1001" }), /pSize/);
});

test("Assembly routes inject KEY server-side and cache successful responses", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({ ALLBILLV2: [{ head: [{ list_total_count: 1 }] }, { row: [{ BILL_NM: "간호법" }] }] }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { ASSEMBLY_API_KEY: "assembly-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/v1/assembly/bills?query=%EA%B0%84%ED%98%B8%EB%B2%95&limit=5" });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().ALLBILLV2[1].row[0].BILL_NM, "간호법");
  assert.match(calls[0], /\/portal\/openapi\/ALLBILLV2\?/);
  assert.match(calls[0], /KEY=assembly-key-example/);
  assert.match(calls[0], /Type=json/);
  assert.match(calls[0], /BILL_NM=%EA%B0%84%ED%98%B8%EB%B2%95/);
  assert.match(calls[0], /pSize=5/);

  const second = await app.inject({ method: "GET", url: "/v1/assembly/bills?query=%EA%B0%84%ED%98%B8%EB%B2%95&limit=5" });
  assert.equal(second.statusCode, 200);
  assert.equal(calls.length, 1);
});

test("Assembly bill detail and votes route to documented operations", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ RESULT: { CODE: "INFO-000", MESSAGE: "정상 처리되었습니다." } }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { KSKILL_ASSEMBLY_API_KEY: "assembly-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  assert.equal((await app.inject({ method: "GET", url: "/v1/assembly/bill-detail?billId=000016" })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/v1/assembly/votes?age=21&billId=PRC_TEST&memberName=%ED%99%8D%EA%B8%B8%EB%8F%99" })).statusCode, 200);
  assert.match(calls[0], /\/portal\/openapi\/BILLINFODETAIL\?/);
  assert.match(calls[0], /BILL_ID=000016/);
  assert.match(calls[1], /\/portal\/openapi\/nojepdqqaweusdfbi\?/);
  assert.match(calls[1], /AGE=21/);
  assert.match(calls[1], /HG_NM=%ED%99%8D%EA%B8%B8%EB%8F%99/);
});

test("Assembly routes report missing API key", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: "/v1/assembly/bills?query=%EA%B0%84%ED%98%B8%EB%B2%95" });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("KOPIS performance list normalizer validates dates and aliases", () => {
  assert.deepEqual(
    normalizeKopisListQuery({
      start: "2026-01-01",
      end: "2026-01-31",
      page: "2",
      limit: "20",
      genre: "AAAA",
      areaCode: "11"
    }, "performances"),
    {
      cpage: 2,
      rows: 20,
      stdate: "20260101",
      eddate: "20260131",
      shcate: "AAAA",
      signgucode: "11"
    }
  );
  assert.throws(() => normalizeKopisListQuery({ end: "20260131" }, "performances"), /stdate/);
  assert.throws(() => normalizeKopisListQuery({ start: "20260201", end: "20260131" }, "performances"), /<=/);
  assert.throws(() => normalizeKopisListQuery({ start: "20260101", end: "20260131", rows: "101" }, "performances"), /rows/);
});

test("KOPIS routes inject service key and cache list responses", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response("<dbs><db><mt20id>PF1</mt20id><prfnm>햄릿</prfnm></db></dbs>", {
      status: 200,
      headers: { "content-type": "application/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { KOPIS_API_KEY: "kopis-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/v1/kopis/performances?start=20260101&end=20260131&limit=5" });
  assert.equal(first.statusCode, 200);
  assert.match(first.body, /햄릿/);
  assert.match(calls[0], /^https:\/\/kopis\.or\.kr\/openApi\/restful\/pblprfr\?/);
  assert.match(calls[0], /\/openApi\/restful\/pblprfr\?/);
  assert.match(calls[0], /service=kopis-key-example/);
  assert.match(calls[0], /stdate=20260101/);
  assert.match(calls[0], /eddate=20260131/);
  assert.match(calls[0], /rows=5/);

  const second = await app.inject({ method: "GET", url: "/v1/kopis/performances?start=20260101&end=20260131&limit=5" });
  assert.equal(second.statusCode, 200);
  assert.equal(calls.length, 1);
});

test("Assembly and KOPIS semantic errors are not cached so retries self-heal", async (t) => {
  const originalFetch = global.fetch;
  let assemblyCalls = 0;
  let kopisCalls = 0;
  global.fetch = async (url) => {
    if (String(url).includes("open.assembly.go.kr")) {
      assemblyCalls += 1;
      const body = assemblyCalls === 1
        ? JSON.stringify({ RESULT: { CODE: "ERROR-300", MESSAGE: "KEY ERROR" } })
        : JSON.stringify({ ALLBILLV2: [{ head: [{ list_total_count: 1 }, { RESULT: { CODE: "INFO-000", MESSAGE: "OK" } }] }, { row: [{ BILL_ID: "B1" }] }] });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    kopisCalls += 1;
    const body = kopisCalls === 1
      ? "<error><code>01</code><msg>SERVICE ERROR</msg></error>"
      : "<dbs><db><mt20id>PF1</mt20id><prfnm>햄릿</prfnm></db></dbs>";
    return new Response(body, { status: 200, headers: { "content-type": "application/xml" } });
  };

  const app = buildServer({ env: { ASSEMBLY_API_KEY: "assembly-key-example", KOPIS_API_KEY: "kopis-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const assemblyUrl = "/v1/assembly/bills?query=%EA%B0%84%ED%98%B8%EB%B2%95";
  assert.equal((await app.inject({ method: "GET", url: assemblyUrl })).statusCode, 200);
  assert.match((await app.inject({ method: "GET", url: assemblyUrl })).body, /B1/);
  assert.equal(assemblyCalls, 2, "Assembly semantic errors must not be cached");

  const kopisUrl = "/v1/kopis/performances?start=20260101&end=20260131&limit=5";
  assert.equal((await app.inject({ method: "GET", url: kopisUrl })).statusCode, 200);
  assert.match((await app.inject({ method: "GET", url: kopisUrl })).body, /PF1/);
  assert.equal(kopisCalls, 2, "KOPIS semantic errors must not be cached");
});

test("KOPIS detail and facility routes preserve narrow upstream paths", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response("<dbs><db><id>ok</id></db></dbs>", {
      status: 200,
      headers: { "content-type": "application/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { KSKILL_KOPIS_API_KEY: "kopis-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  assert.equal((await app.inject({ method: "GET", url: "/v1/kopis/facilities?q=%EC%84%B8%EC%A2%85&limit=3" })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/v1/kopis/performances/PF132236" })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/v1/kopis/facilities/FC001247" })).statusCode, 200);
  assert.match(calls[0], /\/openApi\/restful\/prfplc\?/);
  assert.match(calls[0], /shprfnmfct=%EC%84%B8%EC%A2%85/);
  assert.match(calls[1], /\/openApi\/restful\/pblprfr\/PF132236\?service=kopis-key-example/);
  assert.match(calls[2], /\/openApi\/restful\/prfplc\/FC001247\?service=kopis-key-example/);
});

test("KOPIS routes report missing API key", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: "/v1/kopis/performances?start=20260101&end=20260131" });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("food-safety search does not cache upstream failures so transient errors self-heal", async (t) => {
  const originalFetch = global.fetch;
  const recallCalls = [];
  let recallMode = "fail";
  global.fetch = async (url) => {
    const text = String(url);
    if (text.includes("PrsecImproptFoodInfoService03/getPrsecImproptFoodList01")) {
      return new Response(
        JSON.stringify({ body: { items: [] } }),
        { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
      );
    }
    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key-example/I0490/json/1/50")) {
      recallCalls.push(recallMode);
      if (recallMode === "fail") {
        return new Response(
          "<script>alert('인증키가 유효하지 않습니다.'); history.back();</script>",
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      return new Response(
        JSON.stringify({
          I0490: {
            row: [
              {
                PRDLST_NM: "재시도 성공 식품",
                BSSH_NM: "회복푸드",
                RTRVLPRVNS: "회수 조치"
              }
            ]
          }
        }),
        { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
      );
    }
    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "data-go-key-example",
      FOODSAFETYKOREA_API_KEY: "live-food-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = `/v1/mfds/food-safety/search?query=${encodeURIComponent("재시도 성공 식품")}&limit=3`;

  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().items.length, 0);
  assert.match(first.json().warnings.join(" "), /not valid JSON/);
  assert.equal(first.json().proxy.cache.hit, false);

  recallMode = "ok";

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.equal(
    second.json().proxy.cache.hit,
    false,
    "failure response must not have been cached - retry must hit upstream"
  );
  assert.equal(second.json().items.length, 1);
  assert.equal(second.json().items[0].product_name, "재시도 성공 식품");

  const third = await app.inject({ method: "GET", url });
  assert.equal(third.json().proxy.cache.hit, true, "successful payload must now be cached");
  assert.equal(third.json().items[0].product_name, "재시도 성공 식품");

  assert.equal(recallCalls.length, 2, "upstream hit on first (fail) and second (recovered) - third served from cache");
});

test("NTS business normalizers validate status and authenticity payloads", () => {
  const tooManyBusinessNumbers = Array.from({ length: 101 }, (_, index) => String(index).padStart(10, "0"));

  assert.deepEqual(normalizeNtsBusinessStatusQuery({ b_no: "123-45-67890, 9876543210" }), {
    b_no: ["1234567890", "9876543210"]
  });

  assert.deepEqual(
    normalizeNtsBusinessValidateQuery({
      businesses: [
        {
          b_no: "123-45-67890",
          start_dt: "2020-01-31",
          p_nm: "홍길동",
          b_nm: "테스트상사",
          corp_no: "110111-1234567"
        }
      ]
    }),
    {
      businesses: [
        {
          b_no: "1234567890",
          start_dt: "20200131",
          p_nm: "홍길동",
          b_nm: "테스트상사",
          corp_no: "1101111234567"
        }
      ]
    }
  );

  assert.throws(() => normalizeNtsBusinessStatusQuery({ b_no: "123" }), /business registration number/);
  assert.throws(
    () => normalizeNtsBusinessValidateQuery({ businesses: [{ b_no: "1234567890", p_nm: "홍길동" }] }),
    /start_dt/
  );
  assert.throws(
    () => normalizeNtsBusinessStatusQuery({ b_no: tooManyBusinessNumbers }),
    /up to 100/
  );
  assert.throws(
    () => normalizeNtsBusinessValidateQuery({
      businesses: [{ b_no: "1234567890", start_dt: "20200101", p_nm: "홍길동", corp_no: "123" }]
    }),
    /corp_no/
  );
  assert.throws(
    () => normalizeNtsBusinessValidateQuery({
      businesses: [{ b_no: "1234567890", start_dt: "20200101", p_nm: "홍".repeat(31) }]
    }),
    /p_nm/
  );
  assert.throws(
    () => normalizeNtsBusinessValidateQuery({
      businesses: [{ b_no: "1234567890", start_dt: "20200101", p_nm: "홍길동", b_adr: "가".repeat(501) }]
    }),
    /b_adr/
  );
});

test("NTS business status route proxies POST body with service key server-side", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(
      JSON.stringify({ status_code: "OK", request_cnt: 1, data: [{ b_no: "1234567890", b_stt: "계속사업자" }] }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "POST",
    url: "/v1/nts-business/status",
    payload: { b_no: ["123-45-67890"] }
  });

  const body = response.json();

  assert.equal(response.statusCode, 200);
  assert.equal(body.data[0].b_stt, "계속사업자");
  assert.equal(body.proxy.cache.hit, false);
  assert.match(calls[0].url, /\/nts-businessman\/v1\/status\?serviceKey=data-go-key-example$/);
  assert.deepEqual(JSON.parse(calls[0].options.body), { b_no: ["1234567890"] });
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["content-type"], "application/json");

  const cached = await app.inject({
    method: "POST",
    url: "/v1/nts-business/status",
    payload: { b_no: ["1234567890"] }
  });
  const cachedBody = cached.json();

  assert.equal(cached.statusCode, 200);
  assert.equal(cachedBody.proxy.cache.hit, true);
  assert.equal(calls.length, 1);
});

test("NTS business validate route normalizes businesses and reports missing key", async (t) => {
  const missingKeyApp = buildServer();
  t.after(async () => {
    await missingKeyApp.close();
  });

  const unavailable = await missingKeyApp.inject({
    method: "POST",
    url: "/v1/nts-business/validate",
    payload: { businesses: [{ b_no: "1234567890", start_dt: "20200101", p_nm: "홍길동" }] }
  });
  const unavailableBody = unavailable.json();

  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailableBody.error, "upstream_not_configured");

  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(
      JSON.stringify({ status_code: "OK", valid_cnt: 1, data: [{ b_no: "1234567890", valid: "01", valid_msg: "확인할 수 있습니다." }] }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "POST",
    url: "/v1/nts-business/validate",
    payload: { businesses: [{ b_no: "123-45-67890", start_dt: "2020.01.01", p_nm: "홍길동", p_nm2: "", b_adr: "서울" }] }
  });

  const body = response.json();

  assert.equal(response.statusCode, 200);
  assert.equal(body.data[0].valid, "01");
  assert.match(calls[0].url, /\/nts-businessman\/v1\/validate\?serviceKey=data-go-key-example$/);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    businesses: [{ b_no: "1234567890", start_dt: "20200101", p_nm: "홍길동", b_adr: "서울" }]
  });
});

test("NTS business validate route does not cache or echo sensitive query fields", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(
      JSON.stringify({
        status_code: "OK",
        valid_cnt: 1,
        data: [{
          b_no: "1234567890",
          valid: "01",
          request_param: {
            b_no: "1234567890",
            start_dt: "20200101",
            p_nm: "홍길동",
            b_adr: "서울시 중구"
          }
        }]
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const payload = {
    businesses: [{
      b_no: "123-45-67890",
      start_dt: "2020.01.01",
      p_nm: "홍길동",
      b_adr: "서울시 중구"
    }]
  };

  const first = await app.inject({
    method: "POST",
    url: "/v1/nts-business/validate",
    payload
  });
  const firstBody = first.json();
  const firstBodyText = JSON.stringify(firstBody);

  assert.equal(first.statusCode, 200);
  assert.equal(firstBody.proxy.cache.hit, false);
  assert.equal(firstBody.query, undefined, "validate responses must not echo representative/date/address inputs");
  assert.equal(firstBodyText.includes("홍길동"), false);
  assert.equal(firstBodyText.includes("20200101"), false);
  assert.equal(firstBodyText.includes("서울시 중구"), false);
  assert.deepEqual(firstBody.data[0].request_param, { b_no: "1234567890" });

  const second = await app.inject({
    method: "POST",
    url: "/v1/nts-business/validate",
    payload
  });
  const secondBody = second.json();

  assert.equal(second.statusCode, 200);
  assert.equal(secondBody.proxy.cache.hit, false);
  assert.equal(calls.length, 2, "validate successes must not be cached because they contain sensitive inputs");
});

test("NTS business semantic upstream failures are non-cacheable errors", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({ status_code: "SERVICE_ERROR", message: "upstream service failure" }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "POST",
    url: "/v1/nts-business/status",
    payload: { b_no: ["1234567890"] }
  });
  const firstBody = first.json();

  assert.equal(first.statusCode, 502);
  assert.equal(firstBody.error, "upstream_error");
  assert.equal(firstBody.upstream_status_code, "SERVICE_ERROR");
  assert.equal(firstBody.proxy.cache.hit, false);

  const second = await app.inject({
    method: "POST",
    url: "/v1/nts-business/status",
    payload: { b_no: ["1234567890"] }
  });

  assert.equal(second.statusCode, 502);
  assert.equal(calls, 2, "semantic upstream failures must not be cached");
});

test("NTS business route maps upstream fetch failures to 502 without caching", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    throw new Error("network down");
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "POST",
    url: "/v1/nts-business/status",
    payload: { b_no: ["1234567890"] }
  });
  const firstBody = first.json();

  assert.equal(first.statusCode, 502);
  assert.equal(firstBody.error, "proxy_error");
  assert.equal(firstBody.message, "NTS business upstream request failed.");

  const second = await app.inject({
    method: "POST",
    url: "/v1/nts-business/status",
    payload: { b_no: ["1234567890"] }
  });
  assert.equal(second.statusCode, 502);
  assert.equal(calls, 2, "fetch failures must not be cached");
});

test("NTS business route does not leak service keys from upstream fetch exception messages", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    throw new Error(`proxy tunnel failed for ${url}`);
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "super-secret-data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "POST",
    url: "/v1/nts-business/status",
    payload: { b_no: ["1234567890"] }
  });
  const body = response.json();
  const bodyText = JSON.stringify(body);

  assert.equal(response.statusCode, 502);
  assert.equal(body.error, "proxy_error");
  assert.equal(body.message, "NTS business upstream request failed.");
  assert.equal(bodyText.includes("super-secret-data-go-key-example"), false);
  assert.equal(bodyText.includes("serviceKey"), false);
});

test("health endpoint stays public and reports auth/upstream status", async (t) => {
  const app = buildServer({
    provider: async () => {
      throw new Error("provider should not be called");
    }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health"
  });

  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.ok, true);
  assert.equal(body.auth.tokenRequired, false);
  assert.equal(body.upstreams.airKoreaConfigured, false);
  assert.equal(body.upstreams.kmaOpenApiConfigured, false);
  assert.equal(body.upstreams.krxConfigured, false);
  assert.equal(body.upstreams.seoulOpenApiConfigured, false);
  assert.equal(body.upstreams.hrfcoConfigured, false);
  assert.equal(body.upstreams.data4libraryConfigured, false);
  assert.equal(body.upstreams.komsaConfigured, false);
});

test("health endpoint is rate-limited", async (t) => {
  const app = buildServer({
    env: {
      KSKILL_PROXY_RATE_LIMIT_MAX: "1"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/health" });
  const second = await app.inject({ method: "GET", url: "/health" });
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error, "rate_limited");
});

test("health endpoint reports KRX upstream status when configured", async (t) => {
  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().upstreams.krxConfigured, true);
});

test("health endpoint reports KOMSA upstream status when configured", async (t) => {
  const app = buildServer({
    env: {
      KOMSA_MTIS_API_KEY: "komsa-key-example"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().upstreams.komsaConfigured, true);
  assert.doesNotMatch(response.body, /komsa-key-example/);
});

test("KOSIS normalizers map public query aliases to upstream params", () => {
  assert.deepEqual(normalizeKosisSearchQuery({ q: "인구", limit: "3" }), {
    method: "getList",
    format: "json",
    jsonVD: "Y",
    searchNm: "인구",
    resultCount: 3,
    startCount: 1
  });

  assert.deepEqual(normalizeKosisMetaQuery({ table_id: "DT_1IN0001", meta_type: "itm" }), {
    method: "getMeta",
    type: "ITM",
    format: "json",
    jsonVD: "Y",
    orgId: "101",
    tblId: "DT_1IN0001"
  });

  assert.deepEqual(normalizeKosisDataQuery({
    tableId: "DT_1JC1501",
    prd_se: "y",
    start: "2023",
    end: "2024",
    objL2: "00"
  }), {
    method: "getList",
    format: "json",
    jsonVD: "Y",
    orgId: "101",
    tblId: "DT_1JC1501",
    itmId: "ALL",
    prdSe: "Y",
    startPrdDe: "2023",
    endPrdDe: "2024",
    objL2: "00"
  });

  assert.deepEqual(normalizeKosisListQuery({ vw_cd: "MT_ZTITLE", parent_id: "A" }), {
    method: "getList",
    format: "json",
    jsonVD: "Y",
    vwCd: "MT_ZTITLE",
    parentListId: "A"
  });

  assert.deepEqual(normalizeKosisExplainQuery({ org_id: "101", table_id: "DT_1IN0001" }), {
    method: "getList",
    format: "json",
    jsonVD: "Y",
    metaItm: "All",
    orgId: "101",
    tblId: "DT_1IN0001"
  });

  assert.deepEqual(normalizeKosisIndicatorQuery({ service: "2", jipyo_id: "160" }), {
    method: "getList",
    format: "json",
    jsonVD: "Y",
    service: "2",
    serviceDetail: "pkCalcSource",
    jipyoId: "160",
    pageNo: "1",
    numOfRows: "10"
  });

  assert.throws(() => normalizeKosisListQuery({ vwCd: "INVALID" }), /supported vwCd/);
  assert.throws(() => normalizeKosisExplainQuery({ statId: "A", metaItm: "statsNm,statsKind" }), /one supported field/);
});

test("KOSIS proxy injects the server-side key without accepting client apiKey", async () => {
  const calls = [];
  const upstream = await proxyKosisRequest({
    operation: "search",
    apiKey: "server-kosis-key-example",
    params: {
      method: "getList",
      format: "json",
      jsonVD: "Y",
      searchNm: "인구",
      resultCount: 1,
      startCount: 1,
      apiKey: "client-supplied-key-example"
    },
    fetchImpl: async (url) => {
      calls.push(String(url));
      return new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
  });

  assert.equal(upstream.statusCode, 200);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0]);
  assert.equal(url.origin + url.pathname, "https://kosis.kr/openapi/statisticsSearch.do");
  assert.equal(url.searchParams.get("apiKey"), "server-kosis-key-example");
  assert.equal(url.searchParams.get("searchNm"), "인구");
});

test("KOSIS proxy routes the additional official operations", async () => {
  const expectedPaths = new Map([
    ["list", "/openapi/statisticsList.do"],
    ["explain", "/openapi/statisticsExplData.do"],
    ["indicator", "/openapi/pkNumberService.do"]
  ]);

  for (const [operation, expectedPath] of expectedPaths) {
    const calls = [];
    const upstream = await proxyKosisRequest({
      operation,
      apiKey: "server-kosis-key-example",
      params: { method: "getList", format: "json", jsonVD: "Y" },
      fetchImpl: async (url) => {
        calls.push(new URL(String(url)));
        return new Response("[]", { status: 200 });
      }
    });

    assert.equal(upstream.statusCode, 200);
    assert.equal(calls[0].pathname, expectedPath);
    assert.equal(calls[0].searchParams.get("apiKey"), "server-kosis-key-example");
  }
});

test("KOSIS search endpoint stays public and caches successful upstream responses", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify([{ TBL_ID: "DT_1JC1501", TBL_NM: "1인 가구 비율" }]), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      KOSIS_API_KEY: "server-kosis-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = `/v1/kosis/search?q=${encodeURIComponent("1인 가구")}&limit=1&apiKey=client-key`;
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json()[0].TBL_ID, "DT_1JC1501");

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json()[0].TBL_NM, "1인 가구 비율");

  assert.equal(calls.length, 1, "second request should be served from proxy cache");
  assert.equal(new URL(calls[0]).searchParams.get("apiKey"), "server-kosis-key-example");
});

test("KOSIS data route turns an err 31 body delivered with HTTP 200 into a 400", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ err: "31", errMsg: " 40,000셀을 초과한 결과값은 요청하실 수 없습니다." }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      KOSIS_API_KEY: "server-kosis-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/kosis/data?tableId=DT_1JC1501&prdSe=Y&start=2020&end=2023&objL1=ALL";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 400);
  const payload = first.json();
  assert.equal(payload.error, "bad_request");
  assert.equal(payload.upstream.err, "31");
  assert.equal(payload.upstream.errMsg, " 40,000셀을 초과한 결과값은 요청하실 수 없습니다.");

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 400);
  assert.equal(calls.length, 2, "error responses must never be cached");
});

test("KOSIS data route maps an err 40 quota body to 503 and err 41 to 502", async (t) => {
  const originalFetch = global.fetch;
  let body = { err: "40", errMsg: "호출가능건수 제한을 초과하였습니다." };
  global.fetch = async () => new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json;charset=UTF-8" }
  });

  const app = buildServer({
    env: {
      KOSIS_API_KEY: "server-kosis-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/kosis/data?tableId=DT_1JC1501&prdSe=Y&start=2020&end=2023&objL1=ALL";
  const quota = await app.inject({ method: "GET", url });
  assert.equal(quota.statusCode, 503);
  assert.equal(quota.json().upstream.err, "40");

  body = { err: "41", errMsg: "호출가능ROW수 제한을 초과하였습니다." };
  const rowLimit = await app.inject({ method: "GET", url });
  assert.equal(rowLimit.statusCode, 502);
  assert.equal(rowLimit.json().error, "upstream_forbidden");
  assert.equal(rowLimit.json().upstream.err, "41");
});

test("KOSIS route turns an XML error body into a non-2xx response", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("<error><err>31</err><errMsg>40,000셀 초과</errMsg></error>", {
    status: 200,
    headers: { "content-type": "text/xml;charset=UTF-8" }
  });

  const app = buildServer({
    env: {
      KOSIS_API_KEY: "server-kosis-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = `/v1/kosis/search?q=${encodeURIComponent("1인 가구")}&limit=1`;
  const response = await app.inject({ method: "GET", url });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
  assert.equal(response.json().upstream.err, "31");
  assert.equal(response.json().upstream.errMsg, "40,000셀 초과");
});

test("KOSIS data route keeps a successful array body at 200 and caches it", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify([{ TBL_ID: "DT_1JC1501", PRD_DE: "2022", DT: "22383187" }]), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      KOSIS_API_KEY: "server-kosis-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/kosis/data?tableId=DT_1JC1501&prdSe=Y&start=2022&end=2023&objL1=00&itmId=T1100";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json()[0].DT, "22383187");

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json()[0].DT, "22383187");
  assert.equal(calls.length, 1, "successful array responses should be cached");
});

test("Kakao Local geocode normalizer maps public aliases to upstream params", () => {
  assert.deepEqual(normalizeKakaoLocalGeocodeQuery({ q: "서울역", limit: "3" }), {
    query: "서울역",
    size: 3,
    page: 1
  });
});

test("Kakao Local proxy injects the server-side REST API key", async () => {
  const calls = [];
  const upstream = await proxyKakaoLocalRequest({
    endpoint: "address",
    apiKey: "server-kakao-key-example",
    params: {
      query: "서울역",
      size: 1,
      apiKey: "client-supplied-key-example"
    },
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), headers: options.headers });
      return new Response(JSON.stringify({ documents: [] }), {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
  });

  assert.equal(upstream.statusCode, 200);
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, "https://dapi.kakao.com/v2/local/search/address.json");
  assert.equal(url.searchParams.get("query"), "서울역");
  assert.equal(url.searchParams.get("apiKey"), null);
  assert.equal(calls[0].headers.authorization, "KakaoAK server-kakao-key-example");
});

test("Kakao Local geocode endpoint falls back from address to keyword and caches", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    const path = new URL(url).pathname;
    if (path.endsWith("/search/address.json")) {
      return new Response(JSON.stringify({ documents: [] }), {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
    return new Response(JSON.stringify({ documents: [{ place_name: "서울역", x: "126.9706", y: "37.5559" }] }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      KAKAO_REST_API_KEY: "server-kakao-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = `/v1/kakao-local/geocode?q=${encodeURIComponent("서울역")}&limit=1&apiKey=client-key`;
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().documents[0].place_name, "서울역");

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().documents[0].x, "126.9706");

  assert.equal(calls.length, 2, "second request should be served from proxy cache");
  assert.equal(new URL(calls[0]).searchParams.get("apiKey"), null);
});

test("Kakao Map keyword search injects KakaoAK header, forwards x/y/radius/sort, and caches", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers });
    return new Response(
      JSON.stringify({
        meta: { total_count: 1, pageable_count: 1, is_end: true },
        documents: [
          { place_name: "스타벅스 강남R점", x: "127.027619", y: "37.497946", distance: "120" }
        ]
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: {
      KAKAO_REST_API_KEY: "server-kakao-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/kakao-map/search/keyword?q=" + encodeURIComponent("스타벅스") + "&x=127.0276&y=37.4979&radius=500&sort=distance&apiKey=client-key";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().documents[0].place_name, "스타벅스 강남R점");
  assert.equal(first.json().proxy.cache.hit, false);

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.json().proxy.cache.hit, true);

  assert.equal(calls.length, 1, "second request should be served from proxy cache");
  const parsed = new URL(calls[0].url);
  assert.equal(parsed.origin + parsed.pathname, "https://dapi.kakao.com/v2/local/search/keyword.json");
  assert.equal(parsed.searchParams.get("query"), "스타벅스");
  assert.equal(parsed.searchParams.get("x"), "127.0276");
  assert.equal(parsed.searchParams.get("y"), "37.4979");
  assert.equal(parsed.searchParams.get("radius"), "500");
  assert.equal(parsed.searchParams.get("sort"), "distance");
  assert.equal(parsed.searchParams.get("apiKey"), null);
  assert.equal(calls[0].headers.authorization, "KakaoAK server-kakao-key-example");
});

test("Kakao Map keyword search validates coordinate pairing and radius bounds", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers ?? {} });
    return jsonResponse({ documents: [], meta: { total_count: 0 } });
  };

  const app = buildServer({
    env: { KAKAO_REST_API_KEY: "server-kakao-key-example" }
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const missingY = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/keyword?q=hi&x=127.0"
  });
  assert.equal(missingY.statusCode, 400);

  const badSort = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/keyword?q=hi&sort=newest"
  });
  assert.equal(badSort.statusCode, 400);

  const badRadius = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/keyword?q=hi&x=127.0&y=37.5&radius=99999"
  });
  assert.equal(badRadius.statusCode, 400);

  const radiusWithoutCoords = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/keyword?q=hi&radius=500"
  });
  assert.equal(radiusWithoutCoords.statusCode, 400);
  assert.match(radiusWithoutCoords.json().message, /radius/i);

  const distanceSortWithoutCoords = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/keyword?q=hi&sort=distance"
  });
  assert.equal(distanceSortWithoutCoords.statusCode, 400);
  assert.match(distanceSortWithoutCoords.json().message, /sort=distance/i);
  assert.equal(calls.length, 0, "validation failures should not call Kakao upstream");
});

test("Kakao Map category search rejects unsupported category group codes", async (t) => {
  const app = buildServer({
    env: { KAKAO_REST_API_KEY: "server-kakao-key-example" }
  });
  t.after(async () => {
    await app.close();
  });

  const bad = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/category?category_group_code=XX9&x=127.0&y=37.5"
  });
  assert.equal(bad.statusCode, 400);

  const missing = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/category?category_group_code=FD6"
  });
  assert.equal(missing.statusCode, 400);
});

test("Kakao Map category search routes to /search/category.json with FD6 and coords", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers });
    return new Response(
      JSON.stringify({
        meta: { total_count: 0, pageable_count: 0, is_end: true },
        documents: []
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: { KAKAO_REST_API_KEY: "k" }
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/search/category?category_group_code=FD6&x=127.0276&y=37.4979&radius=300"
  });
  assert.equal(response.statusCode, 200);
  const parsed = new URL(calls[0].url);
  assert.equal(parsed.origin + parsed.pathname, "https://dapi.kakao.com/v2/local/search/category.json");
  assert.equal(parsed.searchParams.get("category_group_code"), "FD6");
});

test("Kakao Map coord2region routes to /geo/coord2regioncode.json with input_coord", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({
        meta: { total_count: 1 },
        documents: [{ region_type: "B", address_name: "서울특별시 강남구 역삼동" }]
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: { KAKAO_REST_API_KEY: "k" }
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/coord2region?x=127.0276&y=37.4979&input_coord=WGS84"
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.json().documents[0].address_name, /강남구/);
  const parsed = new URL(calls[0]);
  assert.equal(parsed.origin + parsed.pathname, "https://dapi.kakao.com/v2/local/geo/coord2regioncode.json");
  assert.equal(parsed.searchParams.get("input_coord"), "WGS84");
});

test("Kakao Map coord2address routes to /geo/coord2address.json with x/y", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({
        meta: { total_count: 1 },
        documents: [
          {
            road_address: { address_name: "서울 강남구 테헤란로 521" },
            address: { address_name: "서울 강남구 역삼동" }
          }
        ]
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: { KAKAO_REST_API_KEY: "k" }
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kakao-map/coord2address?x=127.0276&y=37.4979"
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.json().documents[0].road_address.address_name, /테헤란로/);
  const parsed = new URL(calls[0]);
  assert.equal(parsed.origin + parsed.pathname, "https://dapi.kakao.com/v2/local/geo/coord2address.json");
});

test("Kakao Map endpoints return 503 when KAKAO_REST_API_KEY is missing", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error("upstream should not be called without API key");
  };

  const app = buildServer({ env: {} });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const urls = [
    "/v1/kakao-map/search/keyword?q=hi",
    "/v1/kakao-map/search/category?category_group_code=FD6&x=127&y=37.5",
    "/v1/kakao-map/coord2address?x=127&y=37.5",
    "/v1/kakao-map/coord2region?x=127&y=37.5",
    "/v1/kakao-mobility/directions?origin=127.0,37.5&destination=127.1,37.6"
  ];
  for (const url of urls) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 503, `${url} should report 503 when key is missing`);
    assert.equal(response.json().error, "upstream_not_configured");
  }
});

test("Kakao Mobility directions endpoint injects KakaoAK, forwards priority/options, and caches", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers });
    return new Response(
      JSON.stringify({
        trans_id: "abc",
        routes: [
          {
            result_code: 0,
            result_msg: "성공",
            summary: { distance: 12345, duration: 1200, fare: { taxi: 12000, toll: 1000 } }
          }
        ]
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { KAKAO_REST_API_KEY: "mob-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/kakao-mobility/directions?origin=126.9706,37.5559&destination=127.0276,37.4979&priority=TIME&car_fuel=GASOLINE&alternatives=true";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().routes[0].result_code, 0);

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(calls.length, 1);

  const parsed = new URL(calls[0].url);
  assert.equal(parsed.origin + parsed.pathname, "https://apis-navi.kakaomobility.com/v1/directions");
  assert.equal(parsed.searchParams.get("origin"), "126.9706,37.5559");
  assert.equal(parsed.searchParams.get("destination"), "127.0276,37.4979");
  assert.equal(parsed.searchParams.get("priority"), "TIME");
  assert.equal(parsed.searchParams.get("car_fuel"), "GASOLINE");
  assert.equal(parsed.searchParams.get("alternatives"), "true");
  assert.equal(calls[0].headers.authorization, "KakaoAK mob-key");
});

test("Kakao Mobility directions forwards whitelisted avoid options", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers });
    return new Response(
      JSON.stringify({
        trans_id: "avoid",
        routes: [{ result_code: 0, result_msg: "성공", summary: { distance: 1000, duration: 300 } }]
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({ env: { KAKAO_REST_API_KEY: "mob-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kakao-mobility/directions?origin=126.9706,37.5559&destination=127.0276,37.4979&avoid=toll%7Cmotorway"
  });
  assert.equal(response.statusCode, 200);
  const parsed = new URL(calls[0].url);
  assert.equal(parsed.searchParams.get("avoid"), "toll|motorway");
});

test("Kakao Mobility directions endpoint validates coordinate, priority, and waypoint count", async (t) => {
  const app = buildServer({ env: { KAKAO_REST_API_KEY: "k" } });
  t.after(async () => {
    await app.close();
  });

  const missing = await app.inject({
    method: "GET",
    url: "/v1/kakao-mobility/directions"
  });
  assert.equal(missing.statusCode, 400);

  const badPriority = await app.inject({
    method: "GET",
    url: "/v1/kakao-mobility/directions?origin=127.0,37.5&destination=127.1,37.6&priority=CHEAP"
  });
  assert.equal(badPriority.statusCode, 400);

  const badAvoid = await app.inject({
    method: "GET",
    url: "/v1/kakao-mobility/directions?origin=127.0,37.5&destination=127.1,37.6&avoid=unpaved"
  });
  assert.equal(badAvoid.statusCode, 400);

  const tooManyWaypoints = await app.inject({
    method: "GET",
    url: "/v1/kakao-mobility/directions?origin=127.0,37.5&destination=127.1,37.6&waypoints="
      + encodeURIComponent("127.0,37.5|127.0,37.5|127.0,37.5|127.0,37.5|127.0,37.5|127.0,37.5")
  });
  assert.equal(tooManyWaypoints.statusCode, 400);
});

test("Kakao Mobility directions rejects out-of-range waypoints before upstream", async (t) => {
  const originalFetch = global.fetch;
  let upstreamCalls = 0;
  global.fetch = async () => {
    upstreamCalls += 1;
    throw new Error("Unexpected upstream call for invalid waypoint.");
  };

  const app = buildServer({ env: { KAKAO_REST_API_KEY: "k" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kakao-mobility/directions?origin=127.0,37.5&destination=127.1,37.6&waypoints=181,37.55"
  });
  assert.equal(response.statusCode, 400);
  assert.match(response.json().message, /waypoint\[0\]/);
  assert.equal(upstreamCalls, 0);
});

test("Kakao Mobility directions surfaces routes[0].result_code != 0 as 502 and does not cache", async (t) => {
  const originalFetch = global.fetch;
  let upstreamCalls = 0;
  global.fetch = async () => {
    upstreamCalls += 1;
    return new Response(
      JSON.stringify({
        routes: [{ result_code: 104, result_msg: "출발지와 도착지가 너무 가깝습니다." }]
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };
  const app = buildServer({ env: { KAKAO_REST_API_KEY: "k" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/kakao-mobility/directions?origin=127.0,37.5&destination=127.0001,37.5001";
  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 502);
  assert.equal(first.json().error, "upstream_semantic_error");

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 502);
  assert.equal(upstreamCalls, 2, "semantic failures must not be cached");
});

test("Kakao Map health endpoint reflects kakaoMapConfigured and kakaoMobilityConfigured", async (t) => {
  const appOff = buildServer({ env: {} });
  t.after(async () => {
    await appOff.close();
  });
  const off = await appOff.inject({ method: "GET", url: "/health" });
  assert.equal(off.json().upstreams.kakaoMapConfigured, false);
  assert.equal(off.json().upstreams.kakaoMobilityConfigured, false);

  const appOn = buildServer({ env: { KAKAO_REST_API_KEY: "k" } });
  t.after(async () => {
    await appOn.close();
  });
  const on = await appOn.inject({ method: "GET", url: "/health" });
  assert.equal(on.json().upstreams.kakaoMapConfigured, true);
  assert.equal(on.json().upstreams.kakaoMobilityConfigured, true);
});

test("unsupported Naver Map and Blue Ribbon proxy routes are not registered", async (t) => {
  const app = buildServer({
    env: {
      NAVER_MAP_CLIENT_ID: "id",
      NAVER_MAP_CLIENT_SECRET: "secret",
      BLUE_RIBBON_SESSION_ID: "session"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const urls = [
    "/v1/naver-map/directions?start=126.9,37.5&goal=127.0,37.5",
    "/v1/naver-map/geocode?q=%EC%84%9C%EC%9A%B8%EC%97%AD",
    "/v1/naver-map/reverse-geocode?coords=126.9,37.5",
    "/v1/blue-ribbon/nearby?lat=37.5&lng=127.0"
  ];

  for (const url of urls) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 404, `${url} should be archived, not served by the proxy`);
  }

  const health = await app.inject({ method: "GET", url: "/health" });
  assert.equal(Object.hasOwn(health.json().upstreams, "naverMapConfigured"), false);
});

test("korean stock search endpoint stays public and caches normalized search queries", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    const text = String(url);
    fetchCalls.push({ url: text, headers: options.headers });

    if (text.includes("stk_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: [
            {
              ISU_CD: "KR7005930003",
              ISU_SRT_CD: "005930",
              ISU_NM: "삼성전자",
              ISU_ABBRV: "삼성전자",
              ISU_ENG_NM: "Samsung Electronics",
              LIST_DD: "19750611",
              MKT_TP_NM: "KOSPI",
              SECUGRP_NM: "주권",
              SECT_TP_NM: "대형주",
              KIND_STKCERT_TP_NM: "보통주",
              PARVAL: "100",
              LIST_SHRS: "5969782550"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("ksq_isu_base_info") || text.includes("knx_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: []
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%20%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90%20&bas_dd=20260404"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?query=%20%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90%20&date=20260404&limit=10"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls.length, 3);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(first.json().items[0].market, "KOSPI");
  assert.equal(first.json().items[0].code, "005930");
  assert.equal(first.json().items[0].name, "삼성전자");
  assert.ok(fetchCalls.every((entry) => entry.url.startsWith("https://data-dbg.krx.co.kr/")));
  assert.match(fetchCalls[0].url, /basDd=20260404/);
  assert.equal(fetchCalls[0].headers.AUTH_KEY, "krx-key");
});

test("korean stock search rate limit does not trust spoofed cf-connecting-ip on direct requests", async (t) => {
  const app = buildServer({
    env: {
      KSKILL_PROXY_RATE_LIMIT_MAX: "1"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404",
    headers: {
      "cf-connecting-ip": "1.1.1.1"
    }
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404",
    headers: {
      "cf-connecting-ip": "2.2.2.2"
    }
  });

  assert.equal(first.statusCode, 503);
  assert.equal(first.json().error, "upstream_not_configured");
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error, "rate_limited");
});

test("rate limit separates clients behind two trusted proxy hops", async (t) => {
  const app = buildServer({
    env: {
      KSKILL_PROXY_RATE_LIMIT_MAX: "1",
      KSKILL_PROXY_TRUST_PROXY_HOPS: "2"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const request = (clientIp) => app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404",
    headers: {
      "x-forwarded-for": `203.0.113.200, ${clientIp}, 35.191.0.1`
    }
  });

  const firstClient = await request("198.51.100.10");
  const secondClient = await request("198.51.100.11");
  const firstClientAgain = await request("198.51.100.10");

  assert.equal(firstClient.statusCode, 503);
  assert.equal(secondClient.statusCode, 503);
  assert.equal(firstClientAgain.statusCode, 429);
  assert.equal(firstClientAgain.json().error, "rate_limited");
});

test("rate limit separates Cloudflare Tunnel clients with one trusted hop", async (t) => {
  const app = buildServer({
    env: {
      KSKILL_PROXY_RATE_LIMIT_MAX: "1",
      KSKILL_PROXY_TRUST_PROXY_HOPS: "1"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const request = (clientIp) => app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404",
    headers: {
      "x-forwarded-for": clientIp
    }
  });

  const firstClient = await request("198.51.100.10");
  const secondClient = await request("198.51.100.11");
  const firstClientAgain = await request("198.51.100.10");

  assert.equal(firstClient.statusCode, 503);
  assert.equal(secondClient.statusCode, 503);
  assert.equal(firstClientAgain.statusCode, 429);
  assert.equal(firstClientAgain.json().error, "rate_limited");
});

test("rate limit ignores spoofed CF-Connecting-IP even when proxy hops are trusted", async (t) => {
  const app = buildServer({
    env: {
      KSKILL_PROXY_RATE_LIMIT_MAX: "1",
      KSKILL_PROXY_TRUST_PROXY_HOPS: "1"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const request = (spoofedIp) => app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404",
    headers: {
      "x-forwarded-for": "203.0.113.9",
      "cf-connecting-ip": spoofedIp
    }
  });

  const first = await request("198.51.100.21");
  const second = await request("198.51.100.22");

  assert.equal(first.statusCode, 503);
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error, "rate_limited");
});

test("korean stock search surfaces degraded upstream metadata when another market fails", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    const text = String(url);
    fetchCalls.push({ url: text, headers: options.headers });

    if (text.includes("stk_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: [
            {
              ISU_CD: "KR7005930003",
              ISU_SRT_CD: "005930",
              ISU_NM: "삼성전자",
              ISU_ABBRV: "삼성전자",
              ISU_ENG_NM: "Samsung Electronics",
              LIST_DD: "19750611",
              MKT_TP_NM: "KOSPI",
              SECUGRP_NM: "주권",
              SECT_TP_NM: "대형주",
              KIND_STKCERT_TP_NM: "보통주",
              PARVAL: "100",
              LIST_SHRS: "5969782550"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("ksq_isu_base_info")) {
      return new Response("boom", {
        status: 500,
        statusText: "Internal Server Error"
      });
    }

    if (text.includes("knx_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: []
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items.length, 1);
  assert.equal(response.json().items[0].market, "KOSPI");
  assert.equal(response.json().items[0].code, "005930");
  assert.equal(response.json().items[0].name, "삼성전자");
  assert.equal(response.json().upstream.degraded, true);
  assert.deepEqual(response.json().upstream.requested_markets, ["KOSPI", "KOSDAQ", "KONEX"]);
  assert.deepEqual(response.json().upstream.successful_markets, ["KOSPI", "KONEX"]);
  assert.deepEqual(response.json().upstream.failed_markets, [
    {
      market: "KOSDAQ",
      code: "upstream_error",
      status_code: 502,
      message: "KRX API HTTP 오류 (status: 500): Internal Server Error"
    }
  ]);
  assert.equal(fetchCalls.length, 4);
  assert.ok(fetchCalls.every((entry) => entry.url.startsWith("https://data-dbg.krx.co.kr/")));
});

test("korean stock search does not cache degraded responses and retries a recovered market", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  let kosdaqAttempts = 0;

  global.fetch = async (url, options = {}) => {
    const text = String(url);
    fetchCalls.push({ url: text, headers: options.headers });

    if (text.includes("stk_isu_base_info") || text.includes("knx_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: []
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("ksq_isu_base_info")) {
      kosdaqAttempts += 1;

      if (kosdaqAttempts <= 2) {
        return new Response("boom", {
          status: 500,
          statusText: "Internal Server Error"
        });
      }

      return new Response(
        JSON.stringify({
          OutBlock_1: [
            {
              ISU_CD: "KR7196170005",
              ISU_SRT_CD: "196170",
              ISU_NM: "알테오젠",
              ISU_ABBRV: "알테오젠",
              ISU_ENG_NM: "Alteogen",
              LIST_DD: "20140509",
              MKT_TP_NM: "KOSDAQ",
              SECUGRP_NM: "주권",
              SECT_TP_NM: "제약",
              KIND_STKCERT_TP_NM: "보통주",
              PARVAL: "500",
              LIST_SHRS: "53470829"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%95%8C%ED%85%8C%EC%98%A4%EC%A0%A0&bas_dd=20260408"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%95%8C%ED%85%8C%EC%98%A4%EC%A0%A0&bas_dd=20260408"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().items.length, 0);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(first.json().upstream.degraded, true);
  assert.deepEqual(first.json().upstream.failed_markets, [
    {
      market: "KOSDAQ",
      code: "upstream_error",
      status_code: 502,
      message: "KRX API HTTP 오류 (status: 500): Internal Server Error"
    }
  ]);

  assert.equal(second.statusCode, 200);
  assert.equal(second.json().proxy.cache.hit, false);
  assert.equal(second.json().items.length, 1);
  assert.equal(second.json().items[0].market, "KOSDAQ");
  assert.equal(second.json().items[0].code, "196170");
  assert.equal(kosdaqAttempts, 3);
  assert.equal(fetchCalls.length, 5);
});

test("korean stock search reuses per-market base snapshots across different queries for the same date", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    const text = String(url);
    fetchCalls.push({ url: text, headers: options.headers });

    if (text.includes("stk_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: [
            {
              ISU_CD: "KR7005930003",
              ISU_SRT_CD: "005930",
              ISU_NM: "삼성전자",
              ISU_ABBRV: "삼성전자",
              ISU_ENG_NM: "Samsung Electronics",
              LIST_DD: "19750611",
              MKT_TP_NM: "KOSPI",
              SECUGRP_NM: "주권",
              SECT_TP_NM: "대형주",
              KIND_STKCERT_TP_NM: "보통주",
              PARVAL: "100",
              LIST_SHRS: "5969782550"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("ksq_isu_base_info") || text.includes("knx_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: []
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const byKoreanName = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404"
  });
  const byEnglishName = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=Samsung&bas_dd=20260404"
  });

  assert.equal(byKoreanName.statusCode, 200);
  assert.equal(byEnglishName.statusCode, 200);
  assert.equal(byKoreanName.json().items[0].code, "005930");
  assert.equal(byEnglishName.json().items[0].code, "005930");
  assert.equal(fetchCalls.length, 3);
});

test("korean stock base-info endpoint returns 503 when proxy server lacks KRX API key", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/base-info?market=KOSPI&code=005930&bas_dd=20260404"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("korean stock base-info endpoint normalizes upstream KRX fields", async (t) => {
  const originalFetch = global.fetch;
  let calledUrl;
  let calledHeaders;
  global.fetch = async (url, options = {}) => {
    calledUrl = String(url);
    calledHeaders = options.headers;
    return new Response(
      JSON.stringify({
        OutBlock_1: [
          {
            ISU_CD: "KR7005930003",
            ISU_SRT_CD: "005930",
            ISU_NM: "삼성전자",
            ISU_ABBRV: "삼성전자",
            ISU_ENG_NM: "Samsung Electronics",
            LIST_DD: "19750611",
            MKT_TP_NM: "KOSPI",
            SECUGRP_NM: "주권",
            SECT_TP_NM: "대형주",
            KIND_STKCERT_TP_NM: "보통주",
            PARVAL: "100",
            LIST_SHRS: "5969782550"
          }
        ]
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/base-info?market=KOSPI&code=005930&bas_dd=20260404"
  });

  assert.equal(response.statusCode, 200);
  assert.ok(calledUrl.startsWith("https://data-dbg.krx.co.kr/"));
  assert.match(calledUrl, /stk_isu_base_info/);
  assert.match(calledUrl, /basDd=20260404/);
  assert.equal(calledHeaders.AUTH_KEY, "krx-key");
  assert.equal(response.json().item.code, "005930");
  assert.equal(response.json().item.name, "삼성전자");
  assert.equal(response.json().item.listed_shares, 5969782550);
});

test("korean stock trade-info endpoint caches successful responses", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  let calledUrl;
  global.fetch = async (url) => {
    fetchCalls += 1;
    calledUrl = String(url);
    return new Response(
      JSON.stringify({
        OutBlock_1: [
          {
            BAS_DD: "20260404",
            ISU_CD: "KR7005930003",
            ISU_SRT_CD: "005930",
            ISU_NM: "삼성전자",
            MKT_NM: "KOSPI",
            SECT_TP_NM: "대형주",
            TDD_CLSPRC: "84000",
            CMPPREVDD_PRC: "1000",
            FLUC_RT: "1.20",
            TDD_OPNPRC: "83000",
            TDD_HGPRC: "84500",
            TDD_LWPRC: "82800",
            ACC_TRDVOL: "12345678",
            ACC_TRDVAL: "1030000000000",
            MKTCAP: "500000000000000",
            LIST_SHRS: "5969782550"
          }
        ]
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/trade-info?market=KOSPI&code=005930&bas_dd=20260404"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/trade-info?market=KOSPI&stockCode=005930&date=20260404"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 1);
  assert.ok(calledUrl.startsWith("https://data-dbg.krx.co.kr/"));
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(first.json().item.close_price, 84000);
  assert.equal(first.json().item.trading_value, 1030000000000);
});

test("korean stock trade-info endpoint does not relabel an unmatched single-row upstream response", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("stk_bydd_trd")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: [
            {
              BAS_DD: "20260404",
              ISU_CD: "KR7000660001",
              ISU_NM: "하이트진로",
              MKT_NM: "KOSPI",
              SECT_TP_NM: "중형주",
              TDD_CLSPRC: "21000"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("stk_isu_base_info")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: []
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/trade-info?market=KOSPI&code=005930&bas_dd=20260404"
  });

  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error, "not_found");
  assert.equal(fetchCalls.length, 2);
  assert.ok(fetchCalls.every((entry) => entry.startsWith("https://data-dbg.krx.co.kr/")));
});

test("korean stock trade-info endpoint treats empty trade snapshots as not_found without base-info fallback", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("stk_bydd_trd")) {
      return new Response(
        JSON.stringify({
          OutBlock_1: []
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("stk_isu_base_info")) {
      throw new Error("base-info fallback should not run for empty trade snapshots");
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/trade-info?market=KOSPI&code=005930&bas_dd=20260404"
  });

  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error, "not_found");
  assert.match(response.json().message, /휴장일이거나 데이터가 아직 없을 수 있습니다/);
  assert.deepEqual(fetchCalls, [
    "https://data-dbg.krx.co.kr/svc/apis/sto/stk_bydd_trd?basDd=20260404"
  ]);
});

// korean-stock: instruction.md promises that an omitted bas_dd resolves to the
// most recent trading day. These tests pin the calendar-day fallback behavior.
function shiftKrxYmd(ymd, deltaDays) {
  const shifted = new Date(Date.UTC(
    Number(ymd.slice(0, 4)),
    Number(ymd.slice(4, 6)) - 1,
    Number(ymd.slice(6, 8)) + deltaDays
  ));
  const pad = (value) => String(value).padStart(2, "0");
  return `${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}`;
}

function krxRequestedDate(url) {
  return new URL(String(url)).searchParams.get("basDd");
}

function krxSamsungBaseRow() {
  return {
    ISU_CD: "KR7005930003",
    ISU_SRT_CD: "005930",
    ISU_NM: "삼성전자",
    ISU_ABBRV: "삼성전자",
    ISU_ENG_NM: "Samsung Electronics",
    LIST_DD: "19750611",
    MKT_TP_NM: "KOSPI",
    SECUGRP_NM: "주권",
    SECT_TP_NM: "대형주",
    KIND_STKCERT_TP_NM: "보통주",
    PARVAL: "100",
    LIST_SHRS: "5969782550"
  };
}

function krxJsonResponse(rows) {
  return new Response(
    JSON.stringify({ OutBlock_1: rows }),
    {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    }
  );
}

test("korean stock search without bas_dd falls back to the most recent trading day", async (t) => {
  const originalFetch = global.fetch;
  const today = getCurrentKstDate();
  const yesterday = shiftKrxYmd(today, -1);
  const lastTradingDay = shiftKrxYmd(today, -2);
  const fetchCalls = [];

  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);
    assert.match(text, /isu_base_info/);
    // Today and yesterday are holidays / data is not published yet.
    const hasRows = krxRequestedDate(text) === lastTradingDay && text.includes("stk_isu_base_info");
    return krxJsonResponse(hasRows ? [krxSamsungBaseRow()] : []);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items[0].code, "005930");
  assert.equal(response.json().query.bas_dd, lastTradingDay);
  // Stops at the first day that has rows: 3 markets x (today, yesterday, D-2).
  assert.deepEqual([...new Set(fetchCalls.map(krxRequestedDate))], [today, yesterday, lastTradingDay]);
  assert.equal(fetchCalls.length, 9);

  const repeat = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90"
  });
  assert.equal(repeat.json().proxy.cache.hit, true);
  assert.equal(repeat.json().query.bas_dd, lastTradingDay);
  assert.equal(fetchCalls.length, 9);
});

test("korean stock base-info without bas_dd falls back to the most recent trading day", async (t) => {
  const originalFetch = global.fetch;
  const today = getCurrentKstDate();
  const lastTradingDay = shiftKrxYmd(today, -2);
  const fetchCalls = [];

  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);
    assert.match(text, /stk_isu_base_info/);
    return krxJsonResponse(krxRequestedDate(text) === lastTradingDay ? [krxSamsungBaseRow()] : []);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/base-info?market=KOSPI&code=005930"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().item.code, "005930");
  assert.equal(response.json().item.name, "삼성전자");
  assert.equal(response.json().query.bas_dd, lastTradingDay);
  assert.deepEqual([...new Set(fetchCalls.map(krxRequestedDate))], [today, shiftKrxYmd(today, -1), lastTradingDay]);
  assert.equal(fetchCalls.length, 3);
});

test("korean stock trade-info without bas_dd falls back to the most recent trading day", async (t) => {
  const originalFetch = global.fetch;
  const today = getCurrentKstDate();
  const lastTradingDay = shiftKrxYmd(today, -2);
  const fetchCalls = [];

  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);
    assert.match(text, /stk_bydd_trd/);
    if (krxRequestedDate(text) !== lastTradingDay) {
      return krxJsonResponse([]);
    }
    return krxJsonResponse([
      {
        BAS_DD: lastTradingDay,
        ISU_CD: "KR7005930003",
        ISU_SRT_CD: "005930",
        ISU_NM: "삼성전자",
        MKT_NM: "KOSPI",
        TDD_CLSPRC: "84000",
        ACC_TRDVOL: "12345678"
      }
    ]);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/trade-info?market=KOSPI&code=005930"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().item.close_price, 84000);
  assert.equal(response.json().query.bas_dd, lastTradingDay);
  assert.deepEqual([...new Set(fetchCalls.map(krxRequestedDate))], [today, shiftKrxYmd(today, -1), lastTradingDay]);
  assert.equal(fetchCalls.length, 3);
});

test("korean stock endpoints honor an explicit bas_dd without fallback probing", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });

  // A fresh app per endpoint keeps the snapshot cache from hiding upstream
  // calls, so the per-request call counts are the real fallback behavior.
  async function injectWithFreshApp(url) {
    const fetchCalls = [];
    global.fetch = async (rawUrl) => {
      fetchCalls.push(String(rawUrl));
      return krxJsonResponse([]);
    };

    const app = buildServer({
      env: {
        KRX_API_KEY: "krx-key"
      }
    });

    try {
      const response = await app.inject({ method: "GET", url });
      return { response, fetchCalls };
    } finally {
      await app.close();
    }
  }

  const search = await injectWithFreshApp("/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90&bas_dd=20260404");
  assert.equal(search.response.statusCode, 200);
  assert.deepEqual(search.response.json().items, []);
  assert.equal(search.response.json().query.bas_dd, "20260404");
  assert.deepEqual(search.fetchCalls.map(krxRequestedDate), ["20260404", "20260404", "20260404"]);

  const baseInfo = await injectWithFreshApp("/v1/korean-stock/base-info?market=KOSPI&code=005930&bas_dd=20260404");
  assert.equal(baseInfo.response.statusCode, 404);
  assert.equal(baseInfo.response.json().error, "not_found");
  assert.match(baseInfo.response.json().message, /20260404/);
  assert.deepEqual(baseInfo.fetchCalls.map(krxRequestedDate), ["20260404"]);

  const tradeInfo = await injectWithFreshApp("/v1/korean-stock/trade-info?market=KOSPI&code=005930&bas_dd=20260404");
  assert.equal(tradeInfo.response.statusCode, 404);
  assert.equal(tradeInfo.response.json().error, "not_found");
  assert.match(tradeInfo.response.json().message, /20260404/);
  assert.deepEqual(tradeInfo.fetchCalls.map(krxRequestedDate), ["20260404"]);
});

test("korean stock default bas_dd fallback stops after a bounded lookback", async (t) => {
  const originalFetch = global.fetch;
  const today = getCurrentKstDate();
  const fetchCalls = [];

  // Nothing was ever published: the proxy must give up, not walk back forever.
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return krxJsonResponse([]);
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90"
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().items, []);
  assert.equal(response.json().query.bas_dd, today);
  const maxProbeCount = KRX_DEFAULT_BAS_DD_MAX_LOOKBACK_DAYS + 1;
  const probedDates = [...new Set(fetchCalls.map(krxRequestedDate))];
  assert.equal(probedDates.length, maxProbeCount);
  assert.deepEqual(
    probedDates,
    Array.from({ length: maxProbeCount }, (_value, index) => shiftKrxYmd(today, -index))
  );
  assert.equal(fetchCalls.length, maxProbeCount * 3);
});

test("korean stock default bas_dd does not probe older days while the upstream is failing", async (t) => {
  const originalFetch = global.fetch;
  const today = getCurrentKstDate();
  const fetchCalls = [];

  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    throw new Error("krx upstream down");
  };

  const app = buildServer({
    env: {
      KRX_API_KEY: "krx-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/search?q=%EC%82%BC%EC%84%B1%EC%A0%84%EC%9E%90"
  });

  assert.equal(response.statusCode, 502);
  assert.deepEqual([...new Set(fetchCalls.map(krxRequestedDate))], [today]);
  assert.equal(fetchCalls.length, 3);
});

test("fine dust endpoint stays publicly callable without proxy auth", async (t) => {
  let providerCalls = 0;
  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-key-example"
    },
    provider: async () => {
      providerCalls += 1;
      return { station_name: "강남구" };
    }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/fine-dust/report?regionHint=%EC%84%9C%EC%9A%B8%20%EA%B0%95%EB%82%A8%EA%B5%AC"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().station_name, "강남구");
  assert.equal(providerCalls, 1);
});

test("fine dust endpoint returns candidate stations when region resolution is ambiguous", async (t) => {
  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-key-example"
    },
    provider: async () => {
      const error = new Error("단일 측정소를 확정하지 못했습니다.");
      error.statusCode = 400;
      error.code = "ambiguous_location";
      error.sidoName = "광주";
      error.candidateStations = ["평동", "오선동"];
      throw error;
    }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/fine-dust/report?regionHint=%EA%B4%91%EC%A3%BC%20%EA%B4%91%EC%82%B0%EA%B5%AC"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "ambiguous_location");
  assert.equal(response.json().sido_name, "광주");
  assert.deepEqual(response.json().candidate_stations, ["평동", "오선동"]);
});

test("fine dust endpoint caches successful provider responses", async (t) => {
  let providerCalls = 0;
  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    },
    provider: async () => {
      providerCalls += 1;
      return {
        station_name: "강남구",
        station_address: "서울 강남구 학동로 426",
        lookup_mode: "fallback",
        measured_at: "2026-03-27 21:00",
        pm10: { value: "42", grade: "보통" },
        pm25: { value: "19", grade: "보통" },
        khai_grade: "보통"
      };
    }
  });

  t.after(async () => {
    await app.close();
  });

  const request = {
    method: "GET",
    url: "/v1/fine-dust/report?regionHint=%EC%84%9C%EC%9A%B8%20%EA%B0%95%EB%82%A8%EA%B5%AC"
  };

  const first = await app.inject(request);
  const second = await app.inject(request);

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(providerCalls, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
});

test("proxyAirKoreaRequest injects serviceKey and preserves caller query params", async () => {
  let calledUrl;
  const result = await proxyAirKoreaRequest({
    service: "ArpltnInforInqireSvc",
    operation: "getMsrstnAcctoRltmMesureDnsty",
    query: {
      returnType: "json",
      stationName: "강남구",
      dataTerm: "DAILY",
      ver: "1.4"
    },
    serviceKey: "test-service-key",
    fetchImpl: async (url) => {
      calledUrl = String(url);
      return new Response('{"ok":true}', {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
  });

  assert.equal(result.statusCode, 200);
  assert.match(calledUrl, /\/B552584\/ArpltnInforInqireSvc\/getMsrstnAcctoRltmMesureDnsty\?/);
  assert.match(calledUrl, /stationName=%EA%B0%95%EB%82%A8%EA%B5%AC/);
  assert.match(calledUrl, /serviceKey=test-service-key/);
});

test("proxyAirKoreaRequest redacts service keys echoed with URLSearchParams encoding", async () => {
  for (const serviceKey of ["fake~secret", "fake secret", "fake!secret", "airkorea-secret-example+/=-example"]) {
    const serialized = new URLSearchParams({ serviceKey }).toString();
    const result = await proxyAirKoreaRequest({
      service: "ArpltnInforInqireSvc",
      operation: "getMsrstnAcctoRltmMesureDnsty",
      query: { returnType: "json", stationName: "강남구" },
      serviceKey,
      fetchImpl: async () => new Response(
        `failed ${serialized}`,
        { status: 500, headers: { "content-type": "text/plain" } }
      )
    });

    assert.equal(result.statusCode, 500);
    assert.doesNotMatch(result.body, /fake|airkorea-secret-example|serviceKey=(?!\[REDACTED\])/);
    assert.match(result.body, /serviceKey=\[REDACTED\]/);
  }
});

test("proxyAirKoreaRequest preserves AirKorea 403 operation context", async () => {
  await assert.rejects(
    () => proxyAirKoreaRequest({
      service: "ArpltnInforInqireSvc",
      operation: "getMsrstnAcctoRltmMesureDnsty",
      query: { returnType: "json", stationName: "강남구" },
      serviceKey: "airkorea-key-example",
      fetchImpl: async () => new Response("forbidden", { status: 403 })
    }),
    (error) => {
      assert.equal(error.statusCode, 403);
      assert.equal(error.code, "upstream_forbidden");
      assert.equal(error.service, "ArpltnInforInqireSvc");
      assert.equal(error.operation, "getMsrstnAcctoRltmMesureDnsty");
      assert.match(error.message, /getMsrstnAcctoRltmMesureDnsty/);
      return true;
    }
  );
});

test("AirKorea fetch rejections do not expose credential-bearing URLs", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    throw new Error(`boom ${url}`);
  };

  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example+/=-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const url of [
    "/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty?returnType=json&stationName=%EA%B0%95%EB%82%A8%EA%B5%AC",
    "/v1/fine-dust/report?stationName=%EA%B0%95%EB%82%A8%EA%B5%AC"
  ]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().error, "upstream_fetch_failed");
    assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=/);
  }
});

test("public AirKorea passthrough route forwards allowed upstream responses", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response('{"response":{"header":{"resultCode":"00"}}}', {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });

  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty?returnType=json&stationName=%EA%B0%95%EB%82%A8%EA%B5%AC&dataTerm=DAILY&ver=1.4"
  });

  assert.equal(response.statusCode, 200);
  assert.match(response.body, /resultCode/);
});

test("public AirKorea passthrough does not expose service-key usage statistics", async (t) => {
  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-key-example"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/B552584/UserSportSvc/getSvckeyDalyStats?returnType=json"
  });

  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error, "not_found");
});

test("fine dust upstream HTTP errors answer 502 upstream_error without exposing the AirKorea service key", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("failed serviceKey=airkorea-secret-example", { status: 500 });

  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/fine-dust/report?stationName=%EA%B0%95%EB%82%A8%EA%B5%AC"
  });

  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error, "upstream_error");
  assert.doesNotMatch(response.body, /airkorea-secret-example/);
  assert.doesNotMatch(response.body, /serviceKey=(?!\[REDACTED\])/);
  assert.match(response.json().message, /HTTP 500/);
  assert.equal(response.json().upstream.status_code, 500);
  assert.doesNotMatch(response.json().upstream.body_snippet, /airkorea-secret-example|serviceKey=(?!\[REDACTED\])/);
});

test("fine dust upstream 403 answers 403 upstream_forbidden with redacted metadata", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("forbidden serviceKey=airkorea-secret-example", {
    status: 403,
    headers: { "content-type": "text/plain" }
  });

  const app = buildServer({
    env: { AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/fine-dust/report?stationName=%EA%B0%95%EB%82%A8%EA%B5%AC"
  });

  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error, "upstream_forbidden");
  assert.equal(response.json().upstream.status_code, 403);
  assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=(?!\[REDACTED\])/);
});

test("AirKorea HTTP error bodies redact the service key from responses and Pino logs", async (t) => {
  const originalFetch = global.fetch;
  const { logger, text } = createCapturingLogger();
  global.fetch = async (url) => new Response(
    `upstream failure for ${url} serviceKey=airkorea-secret-example`,
    { status: 500, headers: { "content-type": "text/plain" } }
  );

  const app = buildServer({
    env: { AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example" },
    loggerInstance: logger
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const url of [
    "/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty?returnType=json&stationName=%EA%B0%95%EB%82%A8%EA%B5%AC",
    "/v1/fine-dust/report?stationName=%EA%B0%95%EB%82%A8%EA%B5%AC"
  ]) {
    const response = await app.inject({ method: "GET", url });
    assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=(?!\[REDACTED\])/);
  }

  const logs = text();
  assert.doesNotMatch(logs, /airkorea-secret-example/);
  assert.doesNotMatch(logs, /serviceKey=(?!\[REDACTED\])/);
});

test("AirKorea fetch rejections redact the credential-bearing URL from responses and Pino logs", async (t) => {
  const originalFetch = global.fetch;
  const { logger, text } = createCapturingLogger();
  global.fetch = async (url) => {
    throw new Error(`boom ${url}`);
  };

  const app = buildServer({
    env: { AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example+/=-example" },
    loggerInstance: logger
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const url of [
    "/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty?returnType=json&stationName=%EA%B0%95%EB%82%A8%EA%B5%AC",
    "/v1/fine-dust/report?stationName=%EA%B0%95%EB%82%A8%EA%B5%AC"
  ]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().error, "upstream_fetch_failed");
    assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=(?!\[REDACTED\])/);
  }

  const logs = text();
  assert.doesNotMatch(logs, /airkorea-secret-example/);
  assert.doesNotMatch(logs, /serviceKey=(?!\[REDACTED\])/);
});

test("seoul subway endpoint caches successful upstream responses for normalized queries", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        errorMessage: {
          status: 200,
          code: "INFO-000",
          message: "정상 처리되었습니다."
        },
        realtimeArrivalList: [
          {
            statnNm: "강남",
            trainLineNm: "2호선",
            updnLine: "내선",
            arvlMsg2: "전역 출발",
            arvlMsg3: "역삼",
            barvlDt: "60"
          }
        ]
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: "seoul-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/seoul-subway/arrival?station=%EA%B0%95%EB%82%A8&start_index=0&end_index=8"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/seoul-subway/arrival?stationName=%EA%B0%95%EB%82%A8"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
});

test("seoul subway endpoint stays publicly callable without proxy auth", async (t) => {
  const originalFetch = global.fetch;
  let calledUrl;
  global.fetch = async (url) => {
    calledUrl = String(url);
    return new Response(
      JSON.stringify({
        errorMessage: {
          status: 200,
          code: "INFO-000",
          message: "정상 처리되었습니다."
        },
        realtimeArrivalList: [
          {
            statnNm: "강남",
            trainLineNm: "2호선",
            updnLine: "내선",
            arvlMsg2: "전역 출발",
            arvlMsg3: "역삼",
            barvlDt: "60"
          }
        ]
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: "seoul-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/seoul-subway/arrival?stationName=%EA%B0%95%EB%82%A8"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().realtimeArrivalList[0].statnNm, "강남");
  assert.match(calledUrl, /realtimeStationArrival\/0\/8\/%EA%B0%95%EB%82%A8$/);
});

test("seoul subway endpoint returns 503 when proxy server lacks Seoul API key", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/seoul-subway/arrival?stationName=%EA%B0%95%EB%82%A8"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("proxySeoulSubwayRequest injects API key and preserves index/station params", async () => {
  let calledUrl;
  const result = await proxySeoulSubwayRequest({
    stationName: "강남",
    startIndex: "2",
    endIndex: "5",
    apiKey: "test-seoul-key-example",
    fetchImpl: async (url) => {
      calledUrl = String(url);
      return new Response('{"ok":true}', {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
  });

  assert.equal(result.statusCode, 200);
  assert.match(calledUrl, /\/api\/subway\/test-seoul-key-example\/json\/realtimeStationArrival\/2\/5\/%EA%B0%95%EB%82%A8$/);
});

test("seoul density endpoint caches successful upstream responses for normalized area queries", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        "SeoulRtd.citydata_ppltn": [
          {
            AREA_NM: "강남역",
            AREA_CONGEST_LVL: "약간 붐빔",
            AREA_PPLTN_MIN: "24000",
            AREA_PPLTN_MAX: "26000",
            PPLTN_TIME: "2026-05-14 09:30",
            AREA_CONGEST_MSG: "사람이 몰려있을 수 있어요"
          }
        ],
        RESULT: { "RESULT.CODE": "INFO-000", "RESULT.MESSAGE": "정상 처리되었습니다." }
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: "seoul-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/seoul-density/citydata?area=%EA%B0%95%EB%82%A8%EC%97%AD"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/seoul-density/citydata?area=%EA%B0%95%EB%82%A8%EC%97%AD"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
});

test("seoul density endpoint stays publicly callable without proxy auth", async (t) => {
  const originalFetch = global.fetch;
  let calledUrl;
  global.fetch = async (url) => {
    calledUrl = String(url);
    return new Response(
      JSON.stringify({
        "SeoulRtd.citydata_ppltn": [{ AREA_NM: "강남역" }],
        RESULT: { "RESULT.CODE": "INFO-000" }
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: { SEOUL_OPEN_API_KEY: "seoul-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/seoul-density/citydata?area=%EA%B0%95%EB%82%A8%EC%97%AD"
  });

  assert.equal(response.statusCode, 200);
  assert.match(calledUrl, /\/seoul-key-example\/json\/citydata_ppltn\/1\/1\/%EA%B0%95%EB%82%A8%EC%97%AD$/);
});

test("seoul density endpoint returns 503 when proxy server lacks Seoul API key", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/seoul-density/citydata?area=%EA%B0%95%EB%82%A8%EC%97%AD"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("seoul density endpoint returns 400 when area is missing", async (t) => {
  const app = buildServer({ env: { SEOUL_OPEN_API_KEY: "seoul-key-example" } });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/seoul-density/citydata"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("proxySeoulCityDataRequest injects API key and encodes area name", async () => {
  let calledUrl;
  const result = await proxySeoulCityDataRequest({
    area: "강남역",
    apiKey: "test-seoul-key-example",
    fetchImpl: async (url) => {
      calledUrl = String(url);
      return new Response('{"ok":true}', {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
  });

  assert.equal(result.statusCode, 200);
  assert.match(calledUrl, /\/test-seoul-key-example\/json\/citydata_ppltn\/1\/1\/%EA%B0%95%EB%82%A8%EC%97%AD$/);
});



test("seoul bike realtime endpoint caches successful upstream responses for normalized page queries", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        rentBikeStatus: {
          list_total_count: 1,
          RESULT: { CODE: "INFO-000", MESSAGE: "정상 처리되었습니다." },
          row: [
            {
              stationId: "ST-10",
              stationName: "101. 광화문역 1번출구 앞",
              rackTotCnt: "15",
              parkingBikeTotCnt: "4",
              shared: "27",
              stationLatitude: "37.5717",
              stationLongitude: "126.9763"
            }
          ]
        }
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: "seoul-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/v1/seoul-bike/realtime?start_index=1&end_index=10" });
  const second = await app.inject({ method: "GET", url: "/v1/seoul-bike/realtime?startIndex=1&endIndex=10" });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(first.json().rentBikeStatus.row[0].parkingBikeTotCnt, "4");
});

test("seoul bike routes stay publicly callable without proxy auth", async (t) => {
  const originalFetch = global.fetch;
  const calledUrls = [];
  global.fetch = async (url) => {
    calledUrls.push(String(url));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { SEOUL_OPEN_API_KEY: "seoul-key-example" } });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const realtime = await app.inject({ method: "GET", url: "/v1/seoul-bike/realtime" });
  const stations = await app.inject({ method: "GET", url: "/v1/seoul-bike/stations?startIndex=2&endIndex=5" });

  assert.equal(realtime.statusCode, 200);
  assert.equal(stations.statusCode, 200);
  assert.match(calledUrls[0], /\/seoul-key-example\/json\/bikeList\/1\/1000\/?$/);
  assert.match(calledUrls[1], /\/seoul-key-example\/json\/tbCycleStationInfo\/2\/5\/?$/);
});

test("seoul bike routes return 503 when proxy server lacks Seoul API key", async (t) => {
  const app = buildServer();
  t.after(async () => {
    await app.close();
  });

  for (const url of [
    "/v1/seoul-bike/realtime",
    "/v1/seoul-bike/stations",
    "/v1/seoul-bike/nearby?lat=37.5717&lon=126.9763"
  ]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 503, url);
    assert.equal(response.json().error, "upstream_not_configured");
  }
});

test("proxySeoulBikeRealtimeRequest and stations request inject API key and preserve paging", async () => {
  const calledUrls = [];
  const fetchImpl = async (url) => {
    calledUrls.push(String(url));
    return new Response('{"ok":true}', {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const realtime = await proxySeoulBikeRealtimeRequest({
    startIndex: 2,
    endIndex: 5,
    apiKey: "test-seoul-key-example",
    fetchImpl
  });
  const stations = await proxySeoulBikeStationsRequest({
    startIndex: 3,
    endIndex: 7,
    apiKey: "test-seoul-key-example",
    fetchImpl
  });

  assert.equal(realtime.statusCode, 200);
  assert.equal(stations.statusCode, 200);
  assert.match(calledUrls[0], /\/test-seoul-key-example\/json\/bikeList\/2\/5\/?$/);
  assert.match(calledUrls[1], /\/test-seoul-key-example\/json\/tbCycleStationInfo\/3\/7\/?$/);
});

test("seoul bike nearby endpoint filters and sorts realtime stations by distance", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        rentBikeStatus: {
          list_total_count: 3,
          RESULT: { CODE: "INFO-000", MESSAGE: "정상 처리되었습니다." },
          row: [
            {
              stationId: "ST-FAR",
              stationName: "999. 먼 대여소",
              rackTotCnt: "20",
              parkingBikeTotCnt: "10",
              shared: "50",
              stationLatitude: "37.5900",
              stationLongitude: "126.9900"
            },
            {
              stationId: "ST-NEAR",
              stationName: "101. 광화문역 1번출구 앞",
              rackTotCnt: "15",
              parkingBikeTotCnt: "4",
              shared: "27",
              stationLatitude: "37.5717",
              stationLongitude: "126.9763"
            },
            {
              stationId: "ST-EMPTY",
              stationName: "102. 세종대로 앞",
              rackTotCnt: "12",
              parkingBikeTotCnt: "0",
              shared: "0",
              stationLatitude: "37.5720",
              stationLongitude: "126.9770"
            }
          ]
        }
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: "seoul-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/seoul-bike/nearby?lat=37.5717&lon=126.9763&radius_m=120&limit=5"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/seoul-bike/nearby?latitude=37.5717&longitude=126.9763&radiusMeters=120&limit=5"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 1);
  const body = first.json();
  assert.equal(body.count, 2);
  assert.deepEqual(body.items.map((item) => item.station_id), ["ST-NEAR", "ST-EMPTY"]);
  assert.equal(body.items[0].available_bikes, 4);
  assert.equal(body.items[0].empty_docks, 11);
  assert.equal(body.items[1].available_bikes, 0);
  assert.equal(second.json().proxy.cache.hit, true);
});

test("seoul bike nearby endpoint returns non-cacheable error for upstream semantic failures", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        RESULT: { CODE: "ERROR-336", MESSAGE: "limit exceeded" }
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: "seoul-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/seoul-bike/nearby?lat=37.5717&lon=126.9763&radius_m=120&limit=5"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/seoul-bike/nearby?lat=37.5717&lon=126.9763&radius_m=120&limit=5"
  });

  assert.equal(first.statusCode, 502);
  assert.equal(second.statusCode, 502);
  assert.equal(fetchCalls, 2, "semantic upstream errors must not be cached");
  assert.equal(first.json().error, "upstream_semantic_error");
  assert.equal(first.json().upstream.code, "ERROR-336");
  assert.equal(first.json().proxy.cache.hit, false);
});

test("seoul bike realtime and stations endpoints do not cache upstream semantic failures", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        rentBikeStatus: {
          RESULT: { CODE: "ERROR-336", MESSAGE: "limit exceeded" }
        }
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: "seoul-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const realtimeFirst = await app.inject({ method: "GET", url: "/v1/seoul-bike/realtime?startIndex=1&endIndex=10" });
  const realtimeSecond = await app.inject({ method: "GET", url: "/v1/seoul-bike/realtime?startIndex=1&endIndex=10" });
  const stations = await app.inject({ method: "GET", url: "/v1/seoul-bike/stations?startIndex=1&endIndex=10" });

  assert.equal(realtimeFirst.statusCode, 502);
  assert.equal(realtimeSecond.statusCode, 502);
  assert.equal(stations.statusCode, 502);
  assert.equal(fetchCalls, 3, "semantic upstream errors must not be cached across Seoul Bike passthrough routes");
  assert.equal(realtimeFirst.json().error, "upstream_semantic_error");
  assert.equal(stations.json().upstream.code, "ERROR-336");
});

test("seoul bike routes sanitize upstream fetch failures without leaking API keys", async (t) => {
  const originalFetch = global.fetch;
  const secret = "SECRETSEOULKEY-example";
  let fetchCalls = 0;
  global.fetch = async (url) => {
    fetchCalls += 1;
    throw new Error(`network failure ${url}`);
  };

  const app = buildServer({
    env: {
      SEOUL_OPEN_API_KEY: secret,
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const url of [
    "/v1/seoul-bike/realtime?startIndex=1&endIndex=1",
    "/v1/seoul-bike/stations?startIndex=1&endIndex=1",
    "/v1/seoul-bike/nearby?lat=37.5717&lon=126.9763&radius_m=120&limit=5"
  ]) {
    const first = await app.inject({ method: "GET", url });
    const second = await app.inject({ method: "GET", url });

    assert.equal(first.statusCode, 502, url);
    assert.equal(second.statusCode, 502, `${url} repeat`);
    assert.equal(first.json().error, "upstream_error", url);
    assert.equal(first.json().message, "Seoul Bike upstream request failed.", url);
    assert.equal(first.json().proxy.cache.hit, false, url);
    assert.doesNotMatch(first.body, new RegExp(secret), url);
    assert.doesNotMatch(second.body, new RegExp(secret), `${url} repeat`);
    assert.doesNotMatch(first.body, /openapi\.seoul\.go\.kr/i, url);
  }

  assert.equal(fetchCalls, 6, "sanitized upstream failures must not be cached");
});

test("seoul bike nearby endpoint validates coordinates", async (t) => {
  const app = buildServer({ env: { SEOUL_OPEN_API_KEY: "seoul-key-example" } });
  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: "/v1/seoul-bike/nearby?lat=not-a-number&lon=126.9763" });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");

  for (const url of [
    "/v1/seoul-bike/nearby?lat=&lon=126.9763",
    "/v1/seoul-bike/nearby?lat=37.5717&lon="
  ]) {
    const blankResponse = await app.inject({ method: "GET", url });
    assert.equal(blankResponse.statusCode, 400, url);
    assert.equal(blankResponse.json().error, "bad_request", url);
  }
});

test("seoul bike endpoints reject partially numeric integer query params", async (t) => {
  const app = buildServer({ env: { SEOUL_OPEN_API_KEY: "seoul-key-example" } });
  t.after(async () => {
    await app.close();
  });

  for (const url of [
    "/v1/seoul-bike/realtime?startIndex=10abc&endIndex=20",
    "/v1/seoul-bike/stations?startIndex=1&endIndex=1.5",
    "/v1/seoul-bike/nearby?lat=37.5717&lon=126.9763&radius_m=120m",
    "/v1/seoul-bike/nearby?lat=37.5717&lon=126.9763&limit=5.5"
  ]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 400, url);
    assert.equal(response.json().error, "bad_request", url);
  }
});

test("korea weather endpoint caches successful upstream responses for normalized coordinate queries", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async (url) => {
    fetchCalls += 1;
    assert.match(String(url), /getVilageFcst/);
    assert.match(String(url), /base_date=20260405/);
    assert.match(String(url), /base_time=0500/);
    assert.match(String(url), /nx=60/);
    assert.match(String(url), /ny=127/);

    return new Response(
      JSON.stringify({
        response: {
          header: {
            resultCode: "00",
            resultMsg: "NORMAL_SERVICE"
          },
          body: {
            dataType: "JSON",
            items: {
              item: [
                {
                  baseDate: "20260405",
                  baseTime: "0500",
                  category: "TMP",
                  fcstDate: "20260405",
                  fcstTime: "0600",
                  fcstValue: "14",
                  nx: 60,
                  ny: 127
                }
              ]
            }
          }
        }
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      KMA_OPEN_API_KEY: "kma-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    },
    now: () => new Date("2026-04-05T06:30:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/forecast?lat=37.5665&lon=126.978"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/forecast?nx=60&ny=127&baseDate=20260405&baseTime=0500"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.deepEqual(first.json().query, {
    baseDate: "20260405",
    baseTime: "0500",
    nx: 60,
    ny: 127,
    pageNo: 1,
    numOfRows: 1000,
    dataType: "JSON"
  });
});

test("korea weather endpoint stays publicly callable without proxy auth", async (t) => {
  const originalFetch = global.fetch;
  let calledUrl;
  global.fetch = async (url) => {
    calledUrl = String(url);
    return new Response(
      JSON.stringify({
        response: {
          header: {
            resultCode: "00",
            resultMsg: "NORMAL_SERVICE"
          },
          body: {
            dataType: "JSON",
            items: {
              item: []
            }
          }
        }
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      KMA_OPEN_API_KEY: "kma-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/forecast?nx=60&ny=127&baseDate=20260405&baseTime=0500"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().response.header.resultCode, "00");
  assert.ok(calledUrl.startsWith("https://apis.data.go.kr/"));
  assert.match(calledUrl, /serviceKey=kma-key/);
  assert.match(calledUrl, /base_date=20260405/);
  assert.match(calledUrl, /base_time=0500/);
  assert.match(calledUrl, /nx=60/);
  assert.match(calledUrl, /ny=127/);
});

test("korea weather endpoint rejects out-of-range coordinates before reaching upstream", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    throw new Error("fetch should not be called for invalid coordinates");
  };

  const app = buildServer({
    env: {
      KMA_OPEN_API_KEY: "kma-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/forecast?lat=91&lon=126.978"
  });

  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), {
    error: "bad_request",
    message: "Provide valid lat and lon."
  });
  assert.equal(fetchCalls, 0);
});

test("korea weather endpoint returns 503 when proxy server lacks KMA API key", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/forecast?nx=60&ny=127"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("proxyKmaWeatherRequest injects API key and preserves caller query params", async () => {
  let calledUrl;
  const result = await proxyKmaWeatherRequest({
    baseDate: "20260405",
    baseTime: "0500",
    nx: 60,
    ny: 127,
    pageNo: 2,
    numOfRows: 50,
    dataType: "JSON",
    apiKey: "test-kma-key-example",
    fetchImpl: async (url) => {
      calledUrl = String(url);
      return new Response('{"ok":true}', {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
  });

  assert.equal(result.statusCode, 200);
  assert.ok(calledUrl.startsWith("https://apis.data.go.kr/"));
  assert.match(calledUrl, /\/1360000\/VilageFcstInfoService_2\.0\/getVilageFcst\?/);
  assert.match(calledUrl, /serviceKey=test-kma-key-example/);
  assert.match(calledUrl, /base_date=20260405/);
  assert.match(calledUrl, /base_time=0500/);
  assert.match(calledUrl, /nx=60/);
  assert.match(calledUrl, /ny=127/);
  assert.match(calledUrl, /pageNo=2/);
  assert.match(calledUrl, /numOfRows=50/);
  assert.match(calledUrl, /dataType=JSON/);
});

test("korea weather vsrt endpoint picks the latest half-hourly base time and caches", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async (url) => {
    fetchCalls += 1;
    assert.match(String(url), /getUltraSrtFcst/);
    assert.match(String(url), /base_date=20260405/);
    assert.match(String(url), /base_time=0630/);
    assert.match(String(url), /nx=60/);
    assert.match(String(url), /ny=127/);

    return new Response(
      JSON.stringify({
        response: {
          header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" },
          body: {
            dataType: "JSON",
            items: {
              item: [
                {
                  baseDate: "20260405",
                  baseTime: "0630",
                  category: "RN1",
                  fcstDate: "20260405",
                  fcstTime: "0700",
                  fcstValue: "1.0",
                  nx: 60,
                  ny: 127
                }
              ]
            }
          }
        }
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      KMA_OPEN_API_KEY: "kma-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    },
    now: () => new Date("2026-04-05T06:45:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/vsrt?lat=37.5665&lon=126.978"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/vsrt?nx=60&ny=127&baseDate=20260405&baseTime=0630"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.deepEqual(first.json().query, {
    baseDate: "20260405",
    baseTime: "0630",
    nx: 60,
    ny: 127,
    pageNo: 1,
    numOfRows: 1000,
    dataType: "JSON"
  });
});

test("korea weather vsrt endpoint falls back to the previous base time before it is ready", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    JSON.stringify({
      response: {
        header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" },
        body: { dataType: "JSON", items: { item: [] } }
      }
    }),
    { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
  );

  // 06:44 KST: the 06:30 issue is published at HH30+15 (06:45) and is not queryable yet, so 05:30
  // must be selected.
  const app = buildServer({
    env: { KMA_OPEN_API_KEY: "kma-key" },
    now: () => new Date("2026-04-05T06:44:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/vsrt?nx=60&ny=127"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().query.baseTime, "0530");
  assert.equal(response.json().query.baseDate, "20260405");
});

test("korea weather now endpoint resolves the latest hourly nowcast base time", async (t) => {
  const originalFetch = global.fetch;
  let calledUrl;
  global.fetch = async (url) => {
    calledUrl = String(url);
    return new Response(
      JSON.stringify({
        response: {
          header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" },
          body: { dataType: "JSON", items: { item: [] } }
        }
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  // 06:05 KST: the 06:00 nowcast is not queryable yet, so 05:00 must be selected.
  const app = buildServer({
    env: { KMA_OPEN_API_KEY: "kma-key" },
    now: () => new Date("2026-04-05T06:05:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korea-weather/now?nx=60&ny=127"
  });

  assert.equal(response.statusCode, 200);
  assert.match(calledUrl, /getUltraSrtNcst/);
  assert.match(calledUrl, /base_time=0500/);
  assert.match(calledUrl, /base_date=20260405/);
  assert.equal(response.json().query.baseTime, "0500");
});

test("korea weather ultra-short routes reject bad input and missing KMA key", async (t) => {
  const missing = buildServer();
  const configured = buildServer({ env: { KMA_OPEN_API_KEY: "kma-key" } });

  t.after(async () => {
    await missing.close();
    await configured.close();
  });

  const badCoords = await configured.inject({
    method: "GET",
    url: "/v1/korea-weather/vsrt?lat=91&lon=126.978"
  });
  assert.equal(badCoords.statusCode, 400);
  assert.deepEqual(badCoords.json(), {
    error: "bad_request",
    message: "Provide valid lat and lon."
  });

  const missingNow = await missing.inject({
    method: "GET",
    url: "/v1/korea-weather/now?nx=60&ny=127"
  });
  const missingVsrt = await missing.inject({
    method: "GET",
    url: "/v1/korea-weather/vsrt?nx=60&ny=127"
  });
  assert.equal(missingNow.statusCode, 503);
  assert.equal(missingNow.json().error, "upstream_not_configured");
  assert.equal(missingVsrt.statusCode, 503);
  assert.equal(missingVsrt.json().error, "upstream_not_configured");
});

test("proxyKmaWeatherRequest targets ultra-short operations when requested", async () => {
  let calledUrl;
  const fetchImpl = async (url) => {
    calledUrl = String(url);
    return new Response('{"ok":true}', {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const ultraSrtFcst = await proxyKmaWeatherRequest({
    operation: "getUltraSrtFcst",
    baseDate: "20260405",
    baseTime: "0630",
    nx: 60,
    ny: 127,
    apiKey: "test-kma-key-example",
    fetchImpl
  });
  assert.equal(ultraSrtFcst.statusCode, 200);
  assert.match(calledUrl, /\/1360000\/VilageFcstInfoService_2\.0\/getUltraSrtFcst\?/);
  assert.match(calledUrl, /base_time=0630/);

  const ultraSrtNcst = await proxyKmaWeatherRequest({
    operation: "getUltraSrtNcst",
    baseDate: "20260405",
    baseTime: "0600",
    nx: 60,
    ny: 127,
    apiKey: "test-kma-key-example",
    fetchImpl
  });
  assert.equal(ultraSrtNcst.statusCode, 200);
  assert.match(calledUrl, /\/1360000\/VilageFcstInfoService_2\.0\/getUltraSrtNcst\?/);
  assert.match(calledUrl, /base_time=0600/);

  await assert.rejects(
    () => proxyKmaWeatherRequest({
      operation: "getNotARealOperation",
      baseDate: "20260405",
      baseTime: "0600",
      nx: 60,
      ny: 127,
      apiKey: "test-kma-key-example",
      fetchImpl
    }),
    /Unsupported KMA forecast operation/
  );
});

function kmaSuccessResponse() {
  return new Response(
    JSON.stringify({
      response: {
        header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" },
        body: { dataType: "JSON", items: { item: [] } }
      }
    }),
    { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
  );
}

test("korea weather ultra-short readiness splits at HH:45 for /vsrt and HH:10 for /now", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => kmaSuccessResponse();

  const before = buildServer({
    env: { KMA_OPEN_API_KEY: "kma-key" },
    now: () => new Date("2026-04-05T06:44:00+09:00")
  });
  const at = buildServer({
    env: { KMA_OPEN_API_KEY: "kma-key" },
    now: () => new Date("2026-04-05T06:45:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await before.close();
    await at.close();
  });

  // 06:44 KST: the 06:30 ultra-short forecast (HH30+15 = 06:45) is not ready yet -> 05:30.
  const vsrtBefore = await before.inject({ method: "GET", url: "/v1/korea-weather/vsrt?nx=60&ny=127" });
  assert.equal(vsrtBefore.statusCode, 200);
  assert.equal(vsrtBefore.json().query.baseTime, "0530");

  // 06:45 KST: the 06:30 ultra-short forecast becomes queryable -> 06:30.
  const vsrtAt = await at.inject({ method: "GET", url: "/v1/korea-weather/vsrt?nx=60&ny=127" });
  assert.equal(vsrtAt.statusCode, 200);
  assert.equal(vsrtAt.json().query.baseTime, "0630");

  // /now uses the shorter HH00+10 window, so the 06:00 nowcast is already ready at 06:44.
  const nowBefore = await before.inject({ method: "GET", url: "/v1/korea-weather/now?nx=60&ny=127" });
  assert.equal(nowBefore.statusCode, 200);
  assert.equal(nowBefore.json().query.baseTime, "0600");
});

test("korea weather ultra-short routes roll the base date back across KST midnight", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => kmaSuccessResponse();

  const vsrtBefore = buildServer({ env: { KMA_OPEN_API_KEY: "kma-key" }, now: () => new Date("2026-04-05T00:44:00+09:00") });
  const vsrtAfter = buildServer({ env: { KMA_OPEN_API_KEY: "kma-key" }, now: () => new Date("2026-04-05T00:45:00+09:00") });
  const nowBefore = buildServer({ env: { KMA_OPEN_API_KEY: "kma-key" }, now: () => new Date("2026-04-05T00:09:00+09:00") });
  const nowAfter = buildServer({ env: { KMA_OPEN_API_KEY: "kma-key" }, now: () => new Date("2026-04-05T00:10:00+09:00") });

  t.after(async () => {
    global.fetch = originalFetch;
    await Promise.all([vsrtBefore.close(), vsrtAfter.close(), nowBefore.close(), nowAfter.close()]);
  });

  // /vsrt at 00:44 KST: the 00:30 slot (00:45 ready) is not ready -> previous day 23:30.
  const vsrtRolled = await vsrtBefore.inject({ method: "GET", url: "/v1/korea-weather/vsrt?nx=60&ny=127" });
  assert.deepEqual(
    { baseDate: vsrtRolled.json().query.baseDate, baseTime: vsrtRolled.json().query.baseTime },
    { baseDate: "20260404", baseTime: "2330" }
  );

  // /vsrt at 00:45 KST: 00:30 is ready on the same KST day.
  const vsrtSameDay = await vsrtAfter.inject({ method: "GET", url: "/v1/korea-weather/vsrt?nx=60&ny=127" });
  assert.deepEqual(
    { baseDate: vsrtSameDay.json().query.baseDate, baseTime: vsrtSameDay.json().query.baseTime },
    { baseDate: "20260405", baseTime: "0030" }
  );

  // /now at 00:09 KST: the 00:00 slot (00:10 ready) is not ready -> previous day 23:00.
  const nowRolled = await nowBefore.inject({ method: "GET", url: "/v1/korea-weather/now?nx=60&ny=127" });
  assert.deepEqual(
    { baseDate: nowRolled.json().query.baseDate, baseTime: nowRolled.json().query.baseTime },
    { baseDate: "20260404", baseTime: "2300" }
  );

  // /now at 00:10 KST: 00:00 is ready on the same KST day.
  const nowSameDay = await nowAfter.inject({ method: "GET", url: "/v1/korea-weather/now?nx=60&ny=127" });
  assert.deepEqual(
    { baseDate: nowSameDay.json().query.baseDate, baseTime: nowSameDay.json().query.baseTime },
    { baseDate: "20260405", baseTime: "0000" }
  );
});

test("korea weather ultra-short routes do not cache HTTP-200 KMA semantic errors", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        response: {
          header: { resultCode: "03", resultMsg: "NODATA_ERROR" },
          body: { dataType: "JSON", items: { item: [] } }
        }
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: { KMA_OPEN_API_KEY: "kma-key", KSKILL_PROXY_CACHE_TTL_MS: "60000" },
    now: () => new Date("2026-04-05T06:45:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const route of ["vsrt", "now"]) {
    const first = await app.inject({ method: "GET", url: `/v1/korea-weather/${route}?nx=60&ny=127` });
    const second = await app.inject({ method: "GET", url: `/v1/korea-weather/${route}?nx=60&ny=127` });

    assert.equal(first.statusCode, 502);
    assert.equal(second.statusCode, 502);
    assert.equal(first.json().error, "upstream_error");
    assert.deepEqual(first.json().upstream, { result_code: "03", result_msg: "NODATA_ERROR" });
  }

  // Two routes x two calls = four upstream calls: NODATA must never be cached.
  assert.equal(fetchCalls, 4);
});

test("korea weather ultra-short routes still cache HTTP-200 semantic successes", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return kmaSuccessResponse();
  };

  const app = buildServer({
    env: { KMA_OPEN_API_KEY: "kma-key", KSKILL_PROXY_CACHE_TTL_MS: "60000" },
    now: () => new Date("2026-04-05T06:45:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({ method: "GET", url: "/v1/korea-weather/now?nx=60&ny=127" });
  const second = await app.inject({ method: "GET", url: "/v1/korea-weather/now?nx=60&ny=127" });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls, 1);
});

test("korea weather ultra-short routes guard malformed upstream JSON without leaking the key", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("<html>gateway error</html>", {
    status: 200,
    headers: { "content-type": "application/json;charset=UTF-8" }
  });

  const app = buildServer({
    env: { KMA_OPEN_API_KEY: "secret-kma-key-example" },
    now: () => new Date("2026-04-05T06:45:00+09:00")
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const route of ["vsrt", "now"]) {
    const response = await app.inject({ method: "GET", url: `/v1/korea-weather/${route}?nx=60&ny=127` });
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().error, "upstream_invalid_response");
    assert.doesNotMatch(response.body, /secret-kma-key-example/);
    assert.doesNotMatch(response.body, /serviceKey/);
  }
});

test("korea weather ultra-short routes classify unreachable as 503 and timeout as 504", async (t) => {
  const originalFetch = global.fetch;
  const app = buildServer({ env: { KMA_OPEN_API_KEY: "kma-key" } });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  global.fetch = async () => {
    throw upstreamFetchFailure("ECONNREFUSED");
  };
  for (const route of ["vsrt", "now"]) {
    const response = await app.inject({ method: "GET", url: `/v1/korea-weather/${route}?nx=60&ny=127` });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().error, "upstream_unreachable");
    assert.equal(response.json().upstream.cause, "ECONNREFUSED");
  }

  global.fetch = async () => {
    throw upstreamTimeoutFailure();
  };
  for (const route of ["vsrt", "now"]) {
    const response = await app.inject({ method: "GET", url: `/v1/korea-weather/${route}?nx=60&ny=127` });
    assert.equal(response.statusCode, 504);
    assert.equal(response.json().error, "upstream_timeout");
    assert.equal(response.json().upstream.cause, "ABORT_ERR");
  }
});

test("han river water-level endpoint stays publicly callable without proxy auth", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.endsWith("/waterlevel/info.json")) {
      return new Response(
        JSON.stringify({
          content: [
            {
              wlobscd: "1018683",
              obsnm: "한강대교",
              agcnm: "한강홍수통제소",
              addr: "서울특별시 용산구",
              etcaddr: "한강대교",
              attwl: "5.5",
              wrnwl: "8.0",
              almwl: "10.0",
              srswl: "11.0",
              pfh: "13.0",
              fstnyn: "Y"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("/waterlevel/list/10M/1018683.json")) {
      return new Response(
        JSON.stringify({
          content: [
            {
              wlobscd: "1018683",
              ymdhm: "202604051900",
              wl: "0.66",
              fw: "208.58"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      HRFCO_OPEN_API_KEY: "hrfco-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/han-river/water-level?stationName=%ED%95%9C%EA%B0%95%EB%8C%80%EA%B5%90"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().station_name, "한강대교");
  assert.equal(response.json().water_level.value_m, 0.66);
  assert.equal(response.json().flow_rate.value_cms, 208.58);
  assert.equal(response.json().proxy.cache.hit, false);
  assert.match(fetchCalls[0], /\/waterlevel\/info\.json$/);
  assert.match(fetchCalls[1], /\/waterlevel\/list\/10M\/1018683\.json$/);
});

test("han river water-level endpoint caches normalized station queries", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async (url) => {
    fetchCalls += 1;
    const text = String(url);

    if (text.endsWith("/waterlevel/info.json")) {
      return new Response(
        JSON.stringify({
          content: [
            {
              wlobscd: "1018683",
              obsnm: "한강대교",
              agcnm: "한강홍수통제소",
              addr: "서울특별시 용산구",
              etcaddr: "한강대교"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("/waterlevel/list/10M/1018683.json")) {
      return new Response(
        JSON.stringify({
          content: [
            {
              wlobscd: "1018683",
              ymdhm: "202604051900",
              wl: "0.66",
              fw: "208.58"
            }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      HRFCO_OPEN_API_KEY: "hrfco-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/han-river/water-level?station=%20%ED%95%9C%EA%B0%95%EB%8C%80%EA%B5%90%20"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/han-river/water-level?stationName=%ED%95%9C%EA%B0%95%EB%8C%80%EA%B5%90"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls, 2);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
});

test("han river water-level endpoint returns ambiguous candidates for broad station names", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const text = String(url);

    if (text.endsWith("/waterlevel/info.json")) {
      return new Response(
        JSON.stringify({
          content: [
            { wlobscd: "1018683", obsnm: "한강대교", agcnm: "한강홍수통제소" },
            { wlobscd: "1018680", obsnm: "한강철교", agcnm: "한강홍수통제소" }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      HRFCO_OPEN_API_KEY: "hrfco-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/han-river/water-level?stationName=%ED%95%9C%EA%B0%95"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "ambiguous_station");
  assert.deepEqual(response.json().candidate_stations, ["한강대교", "한강철교"]);
});

test("han river water-level endpoint returns 503 when proxy server lacks HRFCO API key", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/han-river/water-level?stationName=%ED%95%9C%EA%B0%95%EB%8C%80%EA%B5%90"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("proxyHrfcoWaterLevelRequest injects API key and resolves station code path", async () => {
  let calledUrls = [];
  const result = await proxyHrfcoWaterLevelRequest({
    stationName: "한강대교",
    apiKey: "test-hrfco-key-example",
    fetchImpl: async (url) => {
      calledUrls.push(String(url));

      if (String(url).endsWith("/waterlevel/info.json")) {
        return new Response(
          JSON.stringify({
            content: [
              { wlobscd: "1018683", obsnm: "한강대교", agcnm: "한강홍수통제소" }
            ]
          }),
          {
            status: 200,
            headers: { "content-type": "application/json;charset=UTF-8" }
          }
        );
      }

      return new Response(
        JSON.stringify({
          content: [
            { wlobscd: "1018683", ymdhm: "202604051900", wl: "0.66", fw: "208.58" }
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }
  });

  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).station_code, "1018683");
  assert.match(calledUrls[0], /\/test-hrfco-key-example\/waterlevel\/info\.json$/);
  assert.match(calledUrls[1], /\/test-hrfco-key-example\/waterlevel\/list\/10M\/1018683\.json$/);
});

const SAMPLE_APT_TRADE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<response>
  <header><resultCode>000</resultCode><resultMsg>NORMAL SERVICE.</resultMsg></header>
  <body>
    <items>
      <item>
        <aptNm>래미안</aptNm><umdNm>반포동</umdNm><excluUseAr>84.99</excluUseAr>
        <floor>12</floor><dealAmount>  245,000</dealAmount>
        <dealYear>2024</dealYear><dealMonth>3</dealMonth><dealDay>15</dealDay>
        <buildYear>2009</buildYear><dealingGbn>중개거래</dealingGbn><cdealType></cdealType>
      </item>
    </items>
    <totalCount>1</totalCount>
  </body>
</response>`;

const SAMPLE_KRX_BASE_INFO = {
  OutBlock_1: [
    {
      ISU_CD: "KR7005930003",
      ISU_SRT_CD: "005930",
      ISU_NM: "삼성전자",
      ISU_ABBRV: "삼성전자",
      ISU_ENG_NM: "Samsung Electronics",
      LIST_DD: "19750611",
      MKT_TP_NM: "KOSPI",
      SECUGRP_NM: "주권",
      SECT_TP_NM: "전기전자",
      KIND_STKCERT_TP_NM: "보통주",
      PARVAL: "100",
      LIST_SHRS: "5,919,638,922"
    }
  ]
};

const SAMPLE_KRX_TRADE_INFO = {
  OutBlock_1: [
    {
      BAS_DD: "20260404",
      ISU_CD: "KR7005930003",
      ISU_SRT_CD: "005930",
      ISU_NM: "삼성전자",
      MKT_NM: "KOSPI",
      SECT_TP_NM: "전기전자",
      TDD_CLSPRC: "85,000",
      CMPPREVDD_PRC: "1,200",
      FLUC_RT: "1.43",
      TDD_OPNPRC: "84,100",
      TDD_HGPRC: "85,400",
      TDD_LWPRC: "83,900",
      ACC_TRDVOL: "12,345,678",
      ACC_TRDVAL: "1,045,678,900,000",
      MKTCAP: "503,169,308,370,000",
      LIST_SHRS: "5,919,638,922"
    }
  ]
};

test("real estate region-code endpoint returns matching codes", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/region-code?q=%EA%B0%95%EB%82%A8%EA%B5%AC"
  });

  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.ok(body.results.length > 0);
  assert.ok(body.results.some((r) => r.lawd_cd === "11680"));
  assert.equal(body.proxy.cache.hit, false);
});

test("real estate region-code endpoint returns 400 for missing query", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/region-code"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("real estate transaction endpoint returns 503 without API key", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("real estate transaction endpoint returns 404 for invalid asset type", async (t) => {
  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/mansion/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 404);
});

test("real estate transaction endpoint returns 404 for commercial/rent", async (t) => {
  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/commercial/rent?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 404);
});

test("real estate transaction endpoint returns 400 for invalid lawd_cd", async (t) => {
  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=abc&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 400);
});

test("real estate transaction endpoint fetches and returns parsed data", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    return new Response(SAMPLE_APT_TRADE_XML, {
      status: 200,
      headers: { "content-type": "text/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].name, "래미안");
  assert.equal(body.items[0].price_10k, 245000);
  assert.equal(body.query.asset_type, "apartment");
  assert.equal(body.query.deal_type, "trade");
  assert.equal(body.proxy.cache.hit, false);
});

test("real estate transaction endpoint retries a single upstream 502 then succeeds", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return new Response("bad gateway", { status: 502, statusText: "Bad Gateway" });
    }
    return new Response(SAMPLE_APT_TRADE_XML, {
      status: 200,
      headers: { "content-type": "text/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(fetchCalls, 2);
  assert.equal(response.json().items[0].name, "래미안");
});

test("MOLIT resultCode 22 is a non-retryable quota error", () => {
  const result = parseXmlItems(`
    <response>
      <header>
        <resultCode>22</resultCode>
        <resultMsg>LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS</resultMsg>
      </header>
    </response>
  `);

  assert.deepEqual(result, {
    error: "upstream_quota_exceeded",
    message: "LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS",
    status_code: 503,
    retry_after: 3600,
    upstream_code: "22"
  });
});

test("real estate quota response returns 503 with Retry-After", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(`
      <response>
        <header>
          <resultCode>22</resultCode>
          <resultMsg>LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS</resultMsg>
        </header>
      </response>
    `, {
      status: 200,
      headers: { "content-type": "text/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.headers["retry-after"], "3600");
  assert.equal(response.json().error, "upstream_quota_exceeded");
  assert.equal(fetchCalls, 1);
});

test("real estate transaction endpoint caches successful responses", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(SAMPLE_APT_TRADE_XML, {
      status: 200,
      headers: { "content-type": "text/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "test-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls, 1);
});

test("real estate transaction endpoint calls apis.data.go.kr over https", async (t) => {
  const originalFetch = global.fetch;
  let requestedUrl = "";
  global.fetch = async (url) => {
    requestedUrl = String(url);
    return new Response(SAMPLE_APT_TRADE_XML, {
      status: 200,
      headers: { "content-type": "text/xml;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 200);
  assert.ok(
    requestedUrl.startsWith("https://apis.data.go.kr/1613000/"),
    `expected https MOLIT URL, got ${requestedUrl}`
  );
});

test("real estate transaction endpoint maps an upstream timeout to HTTP 504", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    const error = new Error("The operation was aborted due to timeout");
    error.name = "TimeoutError";
    throw error;
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 504);
  const body = response.json();
  assert.equal(body.error, "upstream_timeout");
  assert.equal(body.proxy.cache.hit, false);
});

test("real estate transaction endpoint maps a refused connection to HTTP 503", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    const error = new Error("fetch failed");
    error.cause = Object.assign(new Error("connect ECONNREFUSED 27.101.236.63:443"), {
      code: "ECONNREFUSED"
    });
    throw error;
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403"
  });

  assert.equal(response.statusCode, 503);
  const body = response.json();
  assert.equal(body.error, "upstream_unreachable");
  assert.equal(body.cause, "ECONNREFUSED");
  assert.equal(body.proxy.cache.hit, false);
});

test("real estate transaction endpoint reports upstream failures as JSON and never caches them", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    const error = new Error("fetch failed");
    error.cause = Object.assign(new Error("connect ECONNREFUSED 27.101.236.63:443"), {
      code: "ECONNREFUSED"
    });
    throw error;
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/real-estate/apartment/trade?lawd_cd=11680&deal_ymd=202403";
  const first = await app.inject({ method: "GET", url });

  assert.equal(first.statusCode, 503);
  assert.match(first.headers["content-type"], /application\/json/);
  const firstBody = first.json();
  assert.equal(firstBody.error, "upstream_unreachable");
  assert.equal(firstBody.cause, "ECONNREFUSED");
  assert.equal(
    firstBody.message,
    "Upstream request failed: fetch failed (ECONNREFUSED; connect ECONNREFUSED 27.101.236.63:443)"
  );
  assert.equal(firstBody.proxy.cache.hit, false);
  assert.equal(firstBody.serviceKey, undefined);

  const callsAfterFailure = fetchCalls;
  const second = await app.inject({ method: "GET", url });

  assert.equal(second.json().proxy.cache.hit, false);
  assert.ok(fetchCalls > callsAfterFailure, "a failed response must not be served from cache");
});

test("health endpoint reports molitConfigured status", async (t) => {
  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health"
  });

  assert.equal(response.json().upstreams.molitConfigured, true);
});

test("health endpoint reports foodsafetyKoreaConfigured when FOODSAFETYKOREA_API_KEY is set", async (t) => {
  const app = buildServer({
    env: { FOODSAFETYKOREA_API_KEY: "food-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health"
  });

  assert.equal(response.json().upstreams.foodsafetyKoreaConfigured, true);
});

const SAMPLE_NEIS_MEAL_JSON = JSON.stringify({
  mealServiceDietInfo: [
    {
      head: [{ LIST_TOTAL_COUNT: 1 }]
    },
    {
      row: [
        {
          ATPT_OFCDC_SC_CODE: "J10",
          SD_SCHUL_CODE: "1234567",
          MLSV_YMD: "20260410",
          MMEAL_SC_CODE: "2",
          DDISH_NM: "밥<br/>국"
        }
      ]
    }
  ]
});

test("neis school-meal endpoint returns 503 without KEDU_INFO_KEY", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/neis/school-meal?educationOfficeCode=J10&schoolCode=1234567&mealDate=20260410"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("neis school-meal endpoint returns 400 when mealDate is invalid", async (t) => {
  const app = buildServer({
    env: { KEDU_INFO_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/neis/school-meal?educationOfficeCode=J10&schoolCode=1234567&mealDate=2026041"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("neis school-meal endpoint proxies NEIS JSON and caches", async (t) => {
  const originalFetch = global.fetch;
  let fetchedUrl = "";
  let fetchCalls = 0;
  global.fetch = async (url) => {
    fetchCalls += 1;
    fetchedUrl = String(url);
    return new Response(SAMPLE_NEIS_MEAL_JSON, {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      KEDU_INFO_KEY: "neis-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/neis/school-meal?educationOfficeCode=J10&schoolCode=1234567&mealDate=2026-04-10&mealKindCode=2"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/neis/school-meal?educationOfficeCode=J10&schoolCode=1234567&mealDate=2026-04-10&mealKindCode=2"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().mealServiceDietInfo[1].row[0].DDISH_NM, "밥<br/>국");
  assert.equal(first.json().query.meal_date, "20260410");
  assert.equal(first.json().query.meal_kind_code, "2");
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls, 1);
  assert.ok(fetchedUrl.includes("open.neis.go.kr/hub/mealServiceDietInfo"));
  assert.ok(fetchedUrl.includes("KEY=neis-key"));
  assert.ok(fetchedUrl.includes("ATPT_OFCDC_SC_CODE=J10"));
  assert.ok(fetchedUrl.includes("SD_SCHUL_CODE=1234567"));
  assert.ok(fetchedUrl.includes("MLSV_YMD=20260410"));
  assert.ok(fetchedUrl.includes("MMEAL_SC_CODE=2"));
});

test("health endpoint reports neisSchoolMealConfigured when KEDU_INFO_KEY is set", async (t) => {
  const app = buildServer({
    env: { KEDU_INFO_KEY: "x" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health"
  });

  assert.equal(response.json().upstreams.neisSchoolMealConfigured, true);
});

test("resolveEducationOfficeFromNaturalLanguage maps Seoul office phrases to B10", () => {
  const a = resolveEducationOfficeFromNaturalLanguage("서울특별시교육청");
  assert.equal(a.ok, true);
  assert.equal(a.code, "B10");

  const b = resolveEducationOfficeFromNaturalLanguage("B10");
  assert.equal(b.ok, true);
  assert.equal(b.code, "B10");
});

test("resolveEducationOfficeFromNaturalLanguage resolves 전남광주통합특별시교육청 suffixes to F10/Q10", () => {
  const gwangju = resolveEducationOfficeFromNaturalLanguage("전남광주통합특별시교육청(광주)");
  assert.equal(gwangju.ok, true);
  assert.equal(gwangju.code, "F10");

  const jeonnam = resolveEducationOfficeFromNaturalLanguage("전남광주통합특별시교육청 (전남)");
  assert.equal(jeonnam.ok, true);
  assert.equal(jeonnam.code, "Q10");
});

test("resolveEducationOfficeFromNaturalLanguage returns ambiguous F10/Q10 for bare 전남광주통합특별시교육청", () => {
  for (const hint of ["전남광주통합특별시교육청", "전남광주통합교육청"]) {
    const r = resolveEducationOfficeFromNaturalLanguage(hint);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "ambiguous");
    assert.deepEqual([...r.codes].sort(), ["F10", "Q10"]);
  }
});

test("resolveEducationOfficeFromNaturalLanguage keeps legacy 광주/전남 names unchanged", () => {
  assert.equal(resolveEducationOfficeFromNaturalLanguage("광주광역시교육청").code, "F10");
  assert.equal(resolveEducationOfficeFromNaturalLanguage("광주").code, "F10");
  assert.equal(resolveEducationOfficeFromNaturalLanguage("전라남도교육청").code, "Q10");
  assert.equal(resolveEducationOfficeFromNaturalLanguage("전남").code, "Q10");
});

test("resolveEducationOfficeFromNaturalLanguage returns ambiguous for 경상", () => {
  const r = resolveEducationOfficeFromNaturalLanguage("경상");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "ambiguous");
});

const SAMPLE_NEIS_SCHOOL_JSON = JSON.stringify({
  schoolInfo: [
    { head: [{ LIST_TOTAL_COUNT: 1 }] },
    {
      row: [
        {
          ATPT_OFCDC_SC_CODE: "B10",
          SD_SCHUL_CODE: "7010123",
          SCHUL_NM: "서울미래초등학교",
          ORG_RDNMA: "서울특별시 …"
        }
      ]
    }
  ]
});

test("neis school-search returns 400 without schoolName", async (t) => {
  const app = buildServer({ env: { KEDU_INFO_KEY: "k" } });
  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: `/v1/neis/school-search?educationOffice=${encodeURIComponent("서울특별시교육청")}`
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("neis school-search returns ambiguous_education_office for 경상", async (t) => {
  const app = buildServer({ env: { KEDU_INFO_KEY: "k" } });
  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: `/v1/neis/school-search?educationOffice=${encodeURIComponent("경상")}&schoolName=${encodeURIComponent("중학교")}`
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "ambiguous_education_office");
  assert.ok(Array.isArray(response.json().candidate_codes));
});

test("neis school-search proxies schoolInfo and resolves 교육청 이름", async (t) => {
  const originalFetch = global.fetch;
  let fetchedUrl = "";
  let fetchCalls = 0;
  global.fetch = async (url) => {
    fetchCalls += 1;
    fetchedUrl = String(url);
    return new Response(SAMPLE_NEIS_SCHOOL_JSON, {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      KEDU_INFO_KEY: "neis-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const edu = encodeURIComponent("서울특별시교육청");
  const school = encodeURIComponent("미래초등학교");
  const first = await app.inject({
    method: "GET",
    url: `/v1/neis/school-search?educationOffice=${edu}&schoolName=${school}`
  });
  const second = await app.inject({
    method: "GET",
    url: `/v1/neis/school-search?educationOffice=${edu}&schoolName=${school}`
  });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().schoolInfo[1].row[0].SCHUL_NM, "서울미래초등학교");
  assert.equal(first.json().resolved_education_office.atpt_ofcdc_sc_code, "B10");
  assert.equal(first.json().resolved_education_office.input, "서울특별시교육청");
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls, 1);
  assert.ok(fetchedUrl.includes("open.neis.go.kr/hub/schoolInfo"));
  assert.ok(fetchedUrl.includes("ATPT_OFCDC_SC_CODE=B10"));
  assert.ok(fetchedUrl.includes("SCHUL_NM"));
  assert.ok(decodeURIComponent(fetchedUrl).includes("미래초등학교"));
});

test("neis school-search maps rejected upstream fetches to a 502 proxy error", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error("boom");
  };

  const app = buildServer({ env: { KEDU_INFO_KEY: "k" } });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: `/v1/neis/school-search?educationOffice=${encodeURIComponent("서울특별시교육청")}&schoolName=${encodeURIComponent("미래초등학교")}`
  });

  assert.equal(response.statusCode, 502);
  assert.deepEqual(response.json(), {
    error: "proxy_error",
    message: "boom"
  });
});

test("neis school-meal maps rejected upstream fetches to a 502 proxy error", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error("boom");
  };

  const app = buildServer({ env: { KEDU_INFO_KEY: "k" } });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/neis/school-meal?educationOfficeCode=B10&schoolCode=7010123&mealDate=20260410"
  });

  assert.equal(response.statusCode, 502);
  assert.deepEqual(response.json(), {
    error: "proxy_error",
    message: "boom"
  });
});

test("household waste info endpoint requires SGG_NM filter", async (t) => {
  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("household waste info endpoint reports 503 when DATA_GO_KR_API_KEY is missing", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC&pageNo=1&numOfRows=100"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("household waste info endpoint requires pageNo and numOfRows with cond", async (t) => {
  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("household waste info endpoint injects serviceKey, forces returnType=json, and caches", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(
      JSON.stringify({
        response: {
          body: {
            items: [
              {
                SGG_NM: "강남구",
                MNG_ZONE_NM: "역삼1동",
                EMSN_PLC: "지정장소",
                LF_WST_EMSN_DOW: "월,수,금",
                LF_WST_EMSN_BGNG_TM: "18:00",
                LF_WST_EMSN_END_TM: "23:00"
              }
            ]
          }
        }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "test-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url =
    "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC&pageNo=1&numOfRows=100";

  const first = await app.inject({ method: "GET", url });
  assert.equal(first.statusCode, 200);
  const firstBody = first.json();
  assert.equal(firstBody.proxy.cache.hit, false);
  assert.equal(firstBody.query.sgg_nm, "강남구");
  assert.equal(firstBody.query.page_no, "1");
  assert.equal(firstBody.query.num_of_rows, "100");
  assert.equal(firstBody.response.body.items[0].SGG_NM, "강남구");

  assert.equal(fetchCalls.length, 1);
  const upstream = new URL(fetchCalls[0]);
  assert.equal(upstream.origin + upstream.pathname, "https://apis.data.go.kr/1741000/household_waste_info/info");
  assert.equal(upstream.searchParams.get("serviceKey"), "test-key-example");
  assert.equal(upstream.searchParams.get("returnType"), "json");
  assert.equal(upstream.searchParams.get("pageNo"), "1");
  assert.equal(upstream.searchParams.get("numOfRows"), "100");
  assert.equal(upstream.searchParams.get("cond[SGG_NM::LIKE]"), "강남구");

  const second = await app.inject({ method: "GET", url });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls.length, 1);
});

test("household waste info endpoint rejects user-supplied pageNo and numOfRows when not 1 and 100", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ response: { body: { items: [] } } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC&pageNo=99&numOfRows=5"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
  assert.equal(fetchCalls, 0);
});

test("household waste info endpoint accepts explicit pageNo=1 and numOfRows=100", async (t) => {
  const originalFetch = global.fetch;
  let capturedUrl = "";
  global.fetch = async (url) => {
    capturedUrl = String(url);
    return new Response(JSON.stringify({ response: { body: { items: [] } } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC&pageNo=1&numOfRows=100"
  });

  assert.equal(response.statusCode, 200);
  const u = new URL(capturedUrl);
  assert.equal(u.searchParams.get("pageNo"), "1");
  assert.equal(u.searchParams.get("numOfRows"), "100");
});

test("household waste info endpoint rejects non-integer pageNo", async (t) => {
  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC&pageNo=abc&numOfRows=100"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("household waste info endpoint ignores user-supplied returnType override", async (t) => {
  const originalFetch = global.fetch;
  let capturedUrl = "";
  global.fetch = async (url) => {
    capturedUrl = String(url);
    return new Response(JSON.stringify({ response: { body: { items: [] } } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EC%88%98%EC%9B%90%EC%8B%9C&pageNo=1&numOfRows=100&returnType=xml"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(new URL(capturedUrl).searchParams.get("returnType"), "json");
});

test("household waste info endpoint surfaces upstream non-200 as 502", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("oops", { status: 500 });

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "test-key-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC&pageNo=1&numOfRows=100"
  });

  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error, "upstream_error");
});

test("mfds drug-safety lookup endpoint returns 503 when DATA_GO_KR_API_KEY is missing", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/drug-safety/lookup?itemName=%ED%83%80%EC%9D%B4%EB%A0%88%EB%86%80"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("mfds drug-safety lookup endpoint proxies official drug surfaces and caches", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("DrbEasyDrugInfoService/getDrbEasyDrugList")) {
      return new Response(
        JSON.stringify({
          body: {
            items: [
              {
                itemName: "타이레놀정160밀리그램",
                entpName: "한국얀센",
                efcyQesitm: "감기로 인한 발열 및 동통에 사용합니다.",
                intrcQesitm: "다른 해열진통제와 함께 복용하지 마십시오."
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("SafeStadDrugService/getSafeStadDrugInq")) {
      return new Response(
        JSON.stringify({
          body: {
            items: [
              {
                PRDLST_NM: "판콜에스내복액",
                BSSH_NM: "동화약품",
                EFCY_QESITM: "감기 증상 완화",
                INTRC_QESITM: "다른 감기약과 병용 주의"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "test-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url =
    "/v1/mfds/drug-safety/lookup?itemName=%ED%83%80%EC%9D%B4%EB%A0%88%EB%86%80&itemName=%ED%8C%90%EC%BD%9C&limit=5";
  const first = await app.inject({ method: "GET", url });
  const second = await app.inject({ method: "GET", url });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls.length, 4);
  assert.equal(first.json().query.item_names[0], "타이레놀");
  assert.equal(first.json().items[0].source, "drug_easy_info");
  assert.equal(first.json().items[1].source, "safe_standby_medicine");
  assert.ok(fetchCalls.every((entry) => entry.includes("test-key-example")));
});

test("mfds drug-safety lookup endpoint still parses legacy body.items.item shape", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const text = String(url);
    if (text.includes("DrbEasyDrugInfoService/getDrbEasyDrugList")) {
      return new Response(
        JSON.stringify({
          body: {
            items: {
              item: [
                {
                  itemName: "레거시타이레놀",
                  entpName: "레거시얀센"
                }
              ]
            }
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("SafeStadDrugService/getSafeStadDrugInq")) {
      return new Response(
        JSON.stringify({
          body: {
            items: {
              item: {
                PRDLST_NM: "레거시판콜",
                BSSH_NM: "레거시동화"
              }
            }
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "legacy-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/drug-safety/lookup?itemName=%ED%83%80%EC%9D%B4%EB%A0%88%EB%86%80&limit=5"
  });

  assert.equal(response.statusCode, 200);
  const items = response.json().items;
  assert.equal(items.length, 2);
  assert.equal(items[0].source, "drug_easy_info");
  assert.equal(items[0].item_name, "레거시타이레놀");
  assert.equal(items[1].source, "safe_standby_medicine");
  assert.equal(items[1].item_name, "레거시판콜");
});

test("mfds drug-safety lookup classifies upstream connect timeouts", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT");
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "mfds-secret-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/mfds/drug-safety/lookup?itemName=%ED%83%80%EC%9D%B4%EB%A0%88%EB%86%80";
  const response = await app.inject({ method: "GET", url });
  const body = response.json();

  assert.equal(response.statusCode, 504);
  assert.equal(body.error, "upstream_timeout");
  assert.equal(body.upstream.failure, "upstream_timeout");
  assert.equal(body.upstream.cause, "UND_ERR_CONNECT_TIMEOUT");
  assert.equal(body.upstream.route, url);
  assert.doesNotMatch(response.body, /mfds-secret-example|serviceKey=/i);
});

test("mfds food-safety search endpoint requires query", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/search"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("mfds food-safety search endpoint uses sample recall fallback without proxy secrets and caches", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/sample/I0490/json/1/50")) {
      return new Response(
        JSON.stringify({
          I0490: {
            row: [
              {
                PRDLST_NM: "맛있는김밥",
                BSSH_NM: "예시식품",
                RTRVLPRVNS: "대장균 기준 규격 부적합"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/mfds/food-safety/search?query=%EA%B9%80%EB%B0%A5&limit=5";
  const first = await app.inject({ method: "GET", url });
  const second = await app.inject({ method: "GET", url });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(first.json().items[0].source, "foodsafetykorea_recall");
  assert.match(first.json().warnings.join(" "), /sample feed/);
});

test("mfds food-safety search endpoint uses live recall key when configured", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("PrsecImproptFoodInfoService03/getPrsecImproptFoodList01")) {
      return new Response(
        JSON.stringify({
          body: {
            items: [
              {
                item: {
                  PRDUCT: "예시 유부초밥",
                  ENTRPS: "예시푸드",
                  IMPROPT_ITM: "황색포도상구균",
                  INSPCT_RESULT: "기준 부적합"
                }
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key-example/I0490/json/1/50")) {
      return new Response(
        JSON.stringify({
          I0490: {
            row: [
              {
                PRDLST_NM: "예시 유부초밥",
                BSSH_NM: "예시푸드",
                RTRVLPRVNS: "회수 조치"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "data-go-key-example",
      FOODSAFETYKOREA_API_KEY: "live-food-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/search?query=%EC%9C%A0%EB%B6%80%EC%B4%88%EB%B0%A5&limit=5"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items[0].product_name, "예시 유부초밥");
  assert.ok(fetchCalls.some((entry) => entry.includes("data-go-key-example")));
  assert.ok(fetchCalls.some((entry) => entry.includes("live-food-key-example")));
  assert.doesNotMatch(response.json().warnings.join(" "), /sample feed/);
});

test("mfds health-food-ingredient endpoint requires query", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/health-food-ingredient"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("mfds health-food-ingredient endpoint uses sample fallback without key and caches", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/sample/I-0040/json/1/")) {
      return new Response(
        JSON.stringify({
          "I-0040": {
            row: [
              {
                APLC_RAWMTRL_NM: "차전자피식이섬유",
                HF_FNCLTY_MTRAL_RCOGN_NO: "2010-42",
                FNCLTY_CN: "배변활동 원활에 도움",
                DAY_INTK_CN: "5.4g/일",
                IFTKN_ATNT_MATR_CN: "충분한 물과 함께 섭취",
                BSSH_NM: "예시바이오",
                PRMS_DT: "20100315"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("openapi.foodsafetykorea.go.kr/api/sample/I-0050/json/1/")) {
      return new Response(
        JSON.stringify({ "I-0050": { total_count: "0", row: [] } }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/mfds/food-safety/health-food-ingredient?query=%EC%B0%A8%EC%A0%84%EC%9E%90%ED%94%BC&limit=5";
  const first = await app.inject({ method: "GET", url });
  const second = await app.inject({ method: "GET", url });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(first.json().items[0].source, "foodsafetykorea_health_food_ingredient");
  assert.equal(first.json().items[0].ingredient_name, "차전자피식이섬유");
  assert.match((first.json().warnings || []).join(" "), /sample feed/);
});

test("mfds health-food-ingredient endpoint uses live key when configured", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key-example/I-0040/json/1/")) {
      return new Response(
        JSON.stringify({
          "I-0040": {
            row: [
              {
                APLC_RAWMTRL_NM: "차전자피",
                HF_FNCLTY_MTRAL_RCOGN_NO: "2010-42",
                FNCLTY_CN: "배변활동 원활",
                DAY_INTK_CN: "5g/일",
                IFTKN_ATNT_MATR_CN: "의사 상담 권장",
                BSSH_NM: "예시바이오",
                PRMS_DT: "20100315"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key-example/I-0050/json/1/")) {
      return new Response(
        JSON.stringify({ "I-0050": { total_count: "0", row: [] } }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      FOODSAFETYKOREA_API_KEY: "live-food-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/health-food-ingredient?query=%EC%B0%A8%EC%A0%84%EC%9E%90%ED%94%BC&limit=5"
  });

  assert.equal(response.statusCode, 200);
  assert.ok(fetchCalls.some((entry) => entry.includes("live-food-key-example")));
  assert.ok(!response.json().warnings || !response.json().warnings.some((w) => /sample feed/.test(w)));
});

test("mfds inspection-fail endpoint requires query", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/inspection-fail"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("mfds inspection-fail endpoint uses sample fallback without key and caches", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/sample/I2620/json/1/")) {
      return new Response(
        JSON.stringify({
          I2620: {
            row: [
              {
                PRDTNM: "쪽갓",
                PRDLST_CD_NM: "쪽갓",
                BSSHNM: "박*영",
                ADDR: "경기도 고양시",
                TEST_ITMNM: "다이아지논",
                STDR_STND: "0.01 mg/kg이하(PLS)",
                TESTANALS_RSLT: "1.62 mg/kg",
                CRET_DTM: "2025.08.27",
                INSTT_NM: "강남농수산물검사소"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/mfds/food-safety/inspection-fail?query=%EC%AA%BD%EA%B0%93&limit=5";
  const first = await app.inject({ method: "GET", url });
  const second = await app.inject({ method: "GET", url });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(first.json().items[0].source, "foodsafetykorea_inspection_fail");
  assert.equal(first.json().items[0].product_name, "쪽갓");
  assert.match((first.json().warnings || []).join(" "), /sample feed/);
});

test("mfds product-report endpoint requires query", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/product-report"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
});

test("mfds product-report endpoint uses sample fallback without key and caches", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/sample/I0030/json/1/")) {
      return new Response(
        JSON.stringify({
          I0030: {
            row: [
              {
                PRDLST_REPORT_NO: "20140017002183",
                PRDLST_NM: "차전자피 다이어트",
                BSSH_NM: "예시건강(주)",
                RAWMTRL_NM: "차전자피식이섬유",
                PRIMARY_FNCLTY: "배변활동 원활에 도움",
                IFTKN_ATNT_MATR_CN: "충분한 물과 함께 섭취",
                STDR_STND: "식이섬유: 표시량의 80% 이상",
                PRDT_SHAP_CD_NM: "분말",
                POG_DAYCNT: "제조일로부터 24개월",
                PRMS_DT: "20200101"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/mfds/food-safety/product-report?query=%EC%B0%A8%EC%A0%84%EC%9E%90%ED%94%BC&limit=5";
  const first = await app.inject({ method: "GET", url });
  const second = await app.inject({ method: "GET", url });

  assert.equal(first.statusCode, 200);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(first.json().items[0].source, "foodsafetykorea_product_report");
  assert.equal(first.json().items[0].product_name, "차전자피 다이어트");
  assert.equal(first.json().items[0].raw_materials, "차전자피식이섬유");
  assert.match((first.json().warnings || []).join(" "), /sample feed/);
});

test("mfds product-report endpoint uses live key with server-side filter", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key-example/I0030/json/1/")) {
      return new Response(
        JSON.stringify({
          I0030: {
            total_count: "2",
            row: [
              {
                PRDLST_REPORT_NO: "20200001",
                PRDLST_NM: "차전자피 솔루션",
                BSSH_NM: "예시바이오",
                RAWMTRL_NM: "차전자피식이섬유",
                PRIMARY_FNCLTY: "배변활동 원활",
                IFTKN_ATNT_MATR_CN: "의사 상담 권장",
                STDR_STND: "식이섬유 80% 이상",
                PRDT_SHAP_CD_NM: "분말",
                POG_DAYCNT: "24개월",
                PRMS_DT: "20200527"
              },
              {
                PRDLST_REPORT_NO: "20200002",
                PRDLST_NM: "맥주효모 정",
                BSSH_NM: "다른회사",
                RAWMTRL_NM: "맥주효모",
                PRIMARY_FNCLTY: "단백질 보충",
                IFTKN_ATNT_MATR_CN: "물과 함께 섭취",
                STDR_STND: "단백질 80% 이상",
                PRDT_SHAP_CD_NM: "정제",
                POG_DAYCNT: "24개월",
                PRMS_DT: "20200601"
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      FOODSAFETYKOREA_API_KEY: "live-food-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/product-report?query=%EC%B0%A8%EC%A0%84%EC%9E%90%ED%94%BC&limit=5"
  });

  assert.equal(response.statusCode, 200);
  assert.ok(fetchCalls.some((entry) => entry.includes("live-food-key-example")));
  assert.ok(fetchCalls.some((entry) => entry.includes("PRDLST_NM=")));
  // I0030 reports RAWMTRL_NM as unsupported and answers with unfiltered rows, so sending it used
  // to leak unrelated products into the response.
  assert.ok(!fetchCalls.some((entry) => entry.includes("RAWMTRL_NM=")));
  assert.equal(response.json().items.length, 1);
  assert.equal(response.json().items[0].product_name, "차전자피 솔루션");
  assert.ok(!response.json().warnings || !response.json().warnings.some((w) => /sample feed/.test(w)));
});

test("mfds food-safety search pages the recall feed past the first page to reach a match", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  const recallRows = Array.from({ length: 392 }, (_, index) => ({
    PRDLST_NM: index === 119 ? "김밥천국 참치김밥" : `예시 회수품목 ${index + 1}`,
    BSSH_NM: "예시식품",
    RTRVLPRVNS: "기준 규격 부적합",
    CRET_DTM: "2026-01-01 00:00:00"
  }));

  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    // I0490 exposes no name filter, so the proxy must page the feed itself.
    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key/I0490/json/")) {
      const [, start, end] = text.match(/\/json\/(\d+)\/(\d+)/);
      return new Response(
        JSON.stringify({
          I0490: {
            total_count: String(recallRows.length),
            row: recallRows.slice(Number(start) - 1, Number(end))
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      FOODSAFETYKOREA_API_KEY: "live-food-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: `/v1/mfds/food-safety/search?query=${encodeURIComponent("김밥")}&limit=5`
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items.length, 1);
  assert.equal(response.json().items[0].product_name, "김밥천국 참치김밥");
  assert.ok(fetchCalls.length <= 4);
});

test("mfds health-food-ingredient asks I-0040 for the name filter so matches past the first page are found", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  const feedRows = Array.from({ length: 779 }, (_, index) => ({
    APLC_RAWMTRL_NM: index === 299 ? "비타민D" : `예시 원료 ${index + 1}`,
    HF_FNCLTY_MTRAL_RCOGN_NO: `2010-${index + 1}`,
    FNCLTY_CN: "예시 기능성",
    DAY_INTK_CN: "5g/일",
    IFTKN_ATNT_MATR_CN: "예시 주의사항",
    BSSH_NM: "예시바이오",
    PRMS_DT: "20100315"
  }));

  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key/I-0040/json/")) {
      const [, start, end] = text.match(/\/json\/(\d+)\/(\d+)/);
      const rows = text.includes("APLC_RAWMTRL_NM=")
        ? feedRows.filter((row) => row.APLC_RAWMTRL_NM.includes("비타민D"))
        : feedRows;
      return new Response(
        JSON.stringify({
          "I-0040": {
            total_count: String(rows.length),
            row: rows.slice(Number(start) - 1, Number(end))
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key/I-0050/json/")) {
      return new Response(JSON.stringify({ "I-0050": { total_count: "0", row: [] } }), {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      FOODSAFETYKOREA_API_KEY: "live-food-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: `/v1/mfds/food-safety/health-food-ingredient?query=${encodeURIComponent("비타민D")}&limit=5`
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items.length, 1);
  assert.equal(response.json().items[0].ingredient_name, "비타민D");
  assert.ok(
    fetchCalls.some((entry) => entry.includes(`APLC_RAWMTRL_NM=${encodeURIComponent("비타민D")}`))
  );
});

test("mfds product-report finds rows matched only by raw material past the first page", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  const feedRows = Array.from({ length: 3000 }, (_, index) => ({
    PRDLST_REPORT_NO: `2020${String(index).padStart(7, "0")}`,
    PRDLST_NM: `예시 건강기능식품 ${index + 1}`,
    BSSH_NM: "예시바이오",
    RAWMTRL_NM: index === 119 ? "차전자피식이섬유" : `예시 원료 ${index + 1}`,
    PRIMARY_FNCLTY: "예시 기능성",
    IFTKN_ATNT_MATR_CN: "예시 주의사항",
    STDR_STND: "예시 기준",
    PRDT_SHAP_CD_NM: "분말",
    POG_DAYCNT: "24개월",
    PRMS_DT: "20200101"
  }));

  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.includes("openapi.foodsafetykorea.go.kr/api/live-food-key/I0030/json/")) {
      const [, start, end] = text.match(/\/json\/(\d+)\/(\d+)/);
      // I0030 supports PRDLST_NM and BSSH_NM only; a raw-material query matches neither of them.
      const filtered = text.includes("PRDLST_NM=") || text.includes("BSSH_NM=");
      return new Response(
        JSON.stringify({
          I0030: {
            total_count: String(filtered ? 0 : feedRows.length),
            row: filtered ? [] : feedRows.slice(Number(start) - 1, Number(end))
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      FOODSAFETYKOREA_API_KEY: "live-food-key"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: `/v1/mfds/food-safety/product-report?query=${encodeURIComponent("차전자피")}&limit=5`
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items.length, 1);
  assert.equal(response.json().items[0].product_name, "예시 건강기능식품 120");
  assert.equal(response.json().items[0].raw_materials, "차전자피식이섬유");
  assert.ok(fetchCalls.some((entry) => entry.includes(`PRDLST_NM=${encodeURIComponent("차전자피")}`)));
  assert.ok(fetchCalls.some((entry) => entry.includes(`BSSH_NM=${encodeURIComponent("차전자피")}`)));
  assert.ok(fetchCalls.length <= 12);
});

test("data4library book-search normalizes query aliases and bounds pagination", () => {
  const normalized = normalizeData4LibraryBookSearchQuery({
    q: "  역사  ",
    page: "2",
    limit: "250"
  });

  assert.deepEqual(normalized, {
    keyword: "역사",
    pageNo: 2,
    pageSize: 100
  });

  assert.throws(
    () => normalizeData4LibraryBookSearchQuery({ pageNo: "1" }),
    /Provide keyword/
  );
});

test("data4library remaining query normalizers preserve narrow aliases", () => {
  assert.deepEqual(
    normalizeData4LibraryBookDetailQuery({
      isbn: "978-8971998557",
      loanInfo: "y"
    }),
    {
      isbn13: "9788971998557",
      loaninfoYN: "Y"
    }
  );

  assert.deepEqual(
    normalizeData4LibraryBookDetailQuery({
      isbn: "0-306-40615-2"
    }),
    {
      isbn13: "0306406152",
      loaninfoYN: "N"
    }
  );

  assert.deepEqual(
    normalizeData4LibraryBookExistsQuery({
      libraryCode: "111001",
      isbn13: "0-306-40615-2"
    }),
    {
      libCode: "111001",
      isbn13: "9780306406157"
    }
  );

  assert.deepEqual(
    normalizeData4LibraryBookExistsQuery({
      libraryCode: "111001",
      isbn13: "0-8044-2957-X"
    }),
    {
      libCode: "111001",
      isbn13: "9780804429573"
    }
  );

  assert.deepEqual(
    normalizeData4LibraryLibrariesByBookQuery({
      isbn13: "9788971998557",
      region: "11",
      detailRegion: "11010",
      page: "2",
      limit: "250"
    }),
    {
      isbn: "9788971998557",
      region: "11",
      pageNo: 2,
      pageSize: 100,
      dtl_region: "11010"
    }
  );

  assert.deepEqual(
    normalizeData4LibraryLibrarySearchQuery({
      libraryCode: "111001",
      region: "11",
      detailRegion: "11010",
      page: "3",
      limit: "20"
    }),
    {
      pageNo: 3,
      pageSize: 20,
      libCode: "111001",
      region: "11",
      dtl_region: "11010"
    }
  );

  assert.throws(
    () => normalizeData4LibraryBookDetailQuery({ isbn13: "9788971998557", loanInfo: "maybe" }),
    /loaninfoYN must be Y or N/
  );
  assert.throws(
    () => normalizeData4LibraryBookExistsQuery({ libraryCode: "lib-1", isbn13: "9788971998557" }),
    /Provide valid libraryCode/
  );
  assert.throws(
    () => normalizeData4LibraryBookExistsQuery({ libraryCode: "111001", isbn13: "0-306-40615-3" }),
    /Provide valid isbn13/
  );
  assert.throws(
    () => normalizeData4LibraryLibrariesByBookQuery({ isbn13: "9788971998557" }),
    /Provide region/
  );
  assert.throws(
    () => normalizeData4LibraryLibrarySearchQuery({ detailRegion: "seoul" }),
    /Provide valid dtl_region/
  );
});

test("data4library proxy helper injects authKey and strips caller auth overrides", async () => {
  const fetchCalls = [];
  const upstream = await proxyData4LibraryRequest({
    operation: "srchBooks",
    params: {
      keyword: "역사",
      pageNo: 1,
      pageSize: 10,
      authKey: "caller-key",
      format: "xml"
    },
    authKey: "server-key-example",
    fetchImpl: async (url) => {
      fetchCalls.push(String(url));
      return new Response(JSON.stringify({ response: { resultNum: 0, docs: [] } }), {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      });
    }
  });

  assert.equal(upstream.statusCode, 200);
  assert.equal(fetchCalls.length, 1);
  const url = new URL(fetchCalls[0]);
  assert.equal(url.origin + url.pathname, "https://data4library.kr/api/srchBooks");
  assert.equal(url.searchParams.get("authKey"), "server-key-example");
  assert.equal(url.searchParams.get("keyword"), "역사");
  assert.equal(url.searchParams.get("format"), "json");
});

test("data4library book-search endpoint reports 503 without DATA4LIBRARY_AUTH_KEY", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("data4library book-search endpoint proxies JSON and caches normalized query aliases", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);

    if (text.startsWith("https://data4library.kr/api/srchBooks")) {
      return new Response(
        JSON.stringify({
          response: {
            resultNum: 1,
            docs: [
              {
                doc: {
                  bookname: "역사의 역사",
                  authors: "유시민",
                  publisher: "돌베개",
                  publication_year: "2018",
                  isbn13: "9788971998557"
                }
              }
            ]
          }
        }),
        {
          status: 200,
          headers: { "content-type": "application/json;charset=UTF-8" }
        }
      );
    }

    throw new Error(`unexpected URL: ${url}`);
  };

  const app = buildServer({
    env: {
      DATA4LIBRARY_AUTH_KEY: "server-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?q=%20%EC%97%AD%EC%82%AC%20&page=1&limit=10&authKey=caller-key"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC&pageNo=1&pageSize=10"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(fetchCalls.length, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(first.json().query.keyword, "역사");

  const upstream = new URL(fetchCalls[0]);
  assert.equal(upstream.searchParams.get("authKey"), "server-key-example");
  assert.equal(upstream.searchParams.get("format"), "json");
  assert.equal(upstream.searchParams.get("authKey") === "caller-key", false);
});

test("data4library detail, libraries-by-book, and library-search endpoints proxy expected operations", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);
    return new Response(
      JSON.stringify({
        response: {
          echoedPath: new URL(text).pathname
        }
      }),
      {
        status: 200,
        headers: { "content-type": "application/json;charset=UTF-8" }
      }
    );
  };

  const app = buildServer({
    env: {
      DATA4LIBRARY_AUTH_KEY: "server-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const detail = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-detail?isbn=978-8971998557&loanInfo=y&authKey=caller-key&format=xml"
  });
  const librariesByBook = await app.inject({
    method: "GET",
    url: "/v1/data4library/libraries-by-book?isbn13=9788971998557&region=11&detailRegion=11010&page=2&limit=20"
  });
  const librarySearch = await app.inject({
    method: "GET",
    url: "/v1/data4library/library-search?libraryCode=111001&region=11&detailRegion=11010&page=3&pageSize=30"
  });

  assert.equal(detail.statusCode, 200);
  assert.equal(librariesByBook.statusCode, 200);
  assert.equal(librarySearch.statusCode, 200);
  assert.equal(fetchCalls.length, 3);

  const [detailUrl, librariesByBookUrl, librarySearchUrl] = fetchCalls.map((entry) => new URL(entry));
  assert.equal(detailUrl.origin + detailUrl.pathname, "https://data4library.kr/api/srchDtlList");
  assert.equal(detailUrl.searchParams.get("isbn13"), "9788971998557");
  assert.equal(detailUrl.searchParams.get("loaninfoYN"), "Y");

  assert.equal(librariesByBookUrl.origin + librariesByBookUrl.pathname, "https://data4library.kr/api/libSrchByBook");
  assert.equal(librariesByBookUrl.searchParams.get("isbn"), "9788971998557");
  assert.equal(librariesByBookUrl.searchParams.get("region"), "11");
  assert.equal(librariesByBookUrl.searchParams.get("dtl_region"), "11010");
  assert.equal(librariesByBookUrl.searchParams.get("pageNo"), "2");
  assert.equal(librariesByBookUrl.searchParams.get("pageSize"), "20");

  assert.equal(librarySearchUrl.origin + librarySearchUrl.pathname, "https://data4library.kr/api/libSrch");
  assert.equal(librarySearchUrl.searchParams.get("libCode"), "111001");
  assert.equal(librarySearchUrl.searchParams.get("region"), "11");
  assert.equal(librarySearchUrl.searchParams.get("dtl_region"), "11010");
  assert.equal(librarySearchUrl.searchParams.get("pageNo"), "3");
  assert.equal(librarySearchUrl.searchParams.get("pageSize"), "30");

  for (const upstream of [detailUrl, librariesByBookUrl, librarySearchUrl]) {
    assert.equal(upstream.searchParams.get("authKey"), "server-key-example");
    assert.equal(upstream.searchParams.get("format"), "json");
  }

  assert.deepEqual(detail.json().query, {
    isbn13: "9788971998557",
    loaninfoYN: "Y"
  });
  assert.deepEqual(librariesByBook.json().query, {
    isbn: "9788971998557",
    region: "11",
    pageNo: 2,
    pageSize: 20,
    dtl_region: "11010"
  });
  assert.deepEqual(librarySearch.json().query, {
    pageNo: 3,
    pageSize: 30,
    libCode: "111001",
    region: "11",
    dtl_region: "11010"
  });
});

test("data4library book-exists endpoint requires library code and isbn13 then proxies", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(JSON.stringify({ response: { result: { hasBook: "Y", loanAvailable: "N" } } }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      DATA4LIBRARY_AUTH_KEY: "server-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const bad = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-exists?libraryCode=111001&isbn13=abc"
  });
  const invalidIsbn10 = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-exists?libraryCode=111001&isbn13=0-306-40615-3"
  });
  const ok = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-exists?libraryCode=111001&isbn13=9788971998557"
  });
  const isbn10 = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-exists?libraryCode=111001&isbn13=0-306-40615-2"
  });
  const isbn10X = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-exists?libraryCode=111001&isbn13=0-8044-2957-X"
  });

  assert.equal(bad.statusCode, 400);
  assert.equal(invalidIsbn10.statusCode, 400);
  assert.equal(invalidIsbn10.json().error, "bad_request");
  assert.equal(ok.statusCode, 200);
  assert.equal(isbn10.statusCode, 200);
  assert.equal(isbn10X.statusCode, 200);
  assert.equal(fetchCalls.length, 3);
  const upstream = new URL(fetchCalls[0]);
  assert.equal(upstream.origin + upstream.pathname, "https://data4library.kr/api/bookExist");
  assert.equal(upstream.searchParams.get("libCode"), "111001");
  assert.equal(upstream.searchParams.get("isbn13"), "9788971998557");

  const isbn10Upstream = new URL(fetchCalls[1]);
  assert.equal(isbn10Upstream.origin + isbn10Upstream.pathname, "https://data4library.kr/api/bookExist");
  assert.equal(isbn10Upstream.searchParams.get("libCode"), "111001");
  assert.equal(isbn10Upstream.searchParams.get("isbn13"), "9780306406157");
  assert.deepEqual(isbn10.json().query, {
    library_code: "111001",
    isbn13: "9780306406157"
  });

  const isbn10XUpstream = new URL(fetchCalls[2]);
  assert.equal(isbn10XUpstream.origin + isbn10XUpstream.pathname, "https://data4library.kr/api/bookExist");
  assert.equal(isbn10XUpstream.searchParams.get("libCode"), "111001");
  assert.equal(isbn10XUpstream.searchParams.get("isbn13"), "9780804429573");
  assert.deepEqual(isbn10X.json().query, {
    library_code: "111001",
    isbn13: "9780804429573"
  });
});

const DATA4LIBRARY_QUOTA_ENVELOPE = {
  response: {
    errCode: "outOflimit",
    error: "1일 500건 이상 요청 시 IP 등록이 필요합니다. 등록 된 IP를 확인하시기 바랍니다."
  }
};

test("data4library quota error envelope in a 200 answers 503 and is never cached", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(JSON.stringify(DATA4LIBRARY_QUOTA_ENVELOPE), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      DATA4LIBRARY_AUTH_KEY: "server-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const routes = [
    "/v1/data4library/library-search?libraryCode=111001",
    "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC",
    "/v1/data4library/book-detail?isbn13=9788971998557",
    "/v1/data4library/book-exists?libraryCode=111001&isbn13=9788971998557",
    "/v1/data4library/libraries-by-book?isbn=9788971998557&region=11"
  ];

  for (const url of routes) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 503, url);
    assert.equal(response.headers["retry-after"], "3600", url);
    const body = response.json();
    assert.equal(body.error, "upstream_quota_exceeded", url);
    assert.equal(body.status_code, 503, url);
    assert.equal(body.retry_after, 3600, url);
    assert.equal(body.upstream_code, "outOflimit", url);
    assert.match(body.message, /outOflimit/);
    assert.equal(body.upstream_message, DATA4LIBRARY_QUOTA_ENVELOPE.response.error);
    assert.equal(body.proxy.cache.hit, false);
  }

  const callsBeforeRepeat = fetchCalls.length;
  const repeat = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC"
  });

  assert.equal(repeat.statusCode, 503);
  assert.equal(repeat.json().proxy.cache.hit, false);
  assert.equal(fetchCalls.length, callsBeforeRepeat + 1);
});

test("data4library auth and unknown error envelopes map to 502 without caching", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    const text = String(url);
    fetchCalls.push(text);
    const envelope = text.includes("/srchBooks")
      ? { response: { errCode: "authErr", error: "인증정보가 일치하지 않습니다." } }
      : { response: { errCode: "unknownFailure", error: "처리 중 오류가 발생했습니다." } };
    return new Response(JSON.stringify(envelope), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      DATA4LIBRARY_AUTH_KEY: "server-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC"
  });
  const other = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-detail?isbn13=9788971998557"
  });

  assert.equal(first.statusCode, 502);
  assert.equal(first.json().error, "upstream_forbidden");
  assert.equal(first.json().upstream_code, "authErr");
  assert.equal(first.json().upstream_message, "인증정보가 일치하지 않습니다.");
  assert.equal(first.headers["retry-after"], undefined);
  assert.equal(second.statusCode, 502);
  assert.equal(second.json().proxy.cache.hit, false);

  assert.equal(other.statusCode, 502);
  assert.equal(other.json().error, "upstream_error");
  assert.equal(other.json().upstream_code, "unknownFailure");
  assert.equal(fetchCalls.length, 3);
});

test("data4library XML error body is not relayed as a 200 success", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    "<response><errCode>outOflimit</errCode><error>IP 등록이 필요합니다.</error></response>",
    {
      status: 200,
      headers: { "content-type": "text/xml;charset=UTF-8" }
    }
  );

  const app = buildServer({
    env: { DATA4LIBRARY_AUTH_KEY: "server-key" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_quota_exceeded");
  assert.equal(response.json().upstream_code, "outOflimit");
  assert.equal(response.json().upstream_message, "IP 등록이 필요합니다.");
});

test("data4library successful payload still answers 200 with the upstream body and stays cached", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  const successEnvelope = {
    response: {
      resultNum: 1,
      docs: [
        {
          doc: {
            bookname: "역사의 역사",
            authors: "유시민",
            isbn13: "9788971998557"
          }
        }
      ]
    }
  };
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(JSON.stringify(successEnvelope), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({
    env: {
      DATA4LIBRARY_AUTH_KEY: "server-key",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/data4library/book-search?keyword=%EC%97%AD%EC%82%AC"
  });

  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json().response, successEnvelope.response);
  assert.deepEqual(first.json().query, { keyword: "역사", pageNo: 1, pageSize: 10 });
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls.length, 1);
});

function buildParkingDatasetFetchMock({ fetchCalls, totalCount, seoulRow, otherRows = [] }) {
  return async (url) => {
    const resolved = String(url);
    fetchCalls.push(resolved);
    const urlObject = new URL(resolved);
    assert.match(resolved, /^https:\/\/api\.data\.go\.kr\/openapi\/tn_pubr_prkplce_info_api\?/);
    assert.equal(urlObject.searchParams.get("serviceKey"), "data-key-example");
    assert.equal(urlObject.searchParams.get("type"), "json");
    assert.ok(!urlObject.searchParams.has("rdnmadr"));
    assert.ok(!urlObject.searchParams.has("lnmadr"));
    assert.ok(!urlObject.searchParams.has("prkplceSe"));

    const pageNo = Number(urlObject.searchParams.get("pageNo") || 1);
    const items = pageNo === 1 ? [seoulRow, ...otherRows] : [];
    return new Response(JSON.stringify({
      response: {
        header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" },
        body: {
          pageNo,
          numOfRows: items.length,
          totalCount,
          items
        }
      }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("parking lot search endpoint caches the full dataset and serves nearby queries from memory", async (t) => {
  const { resetParkingDatasetCacheForTests } = require("../src/parking-lots");
  resetParkingDatasetCacheForTests();

  const originalFetch = global.fetch;
  const fetchCalls = [];
  const seoulRow = {
    prkplceNo: "111-2-000003",
    prkplceNm: "광화문광장 공영주차장",
    prkplceSe: "공영",
    prkplceType: "노상",
    rdnmadr: "서울특별시 종로구 세종대로 172",
    prkcmprt: "20",
    parkingchrgeInfo: "무료",
    institutionNm: "서울특별시 종로구청",
    latitude: "37.57375",
    longitude: "126.97836",
    pwdbsPpkZoneYn: "N",
    referenceDate: "2026-03-01",
    insttCode: "3000000",
    insttNm: "서울특별시 종로구"
  };
  const jejuRow = {
    prkplceNo: "500-2-000001",
    prkplceNm: "제주공영주차장",
    prkplceSe: "공영",
    prkplceType: "노외",
    rdnmadr: "제주특별자치도 제주시 연동 1",
    prkcmprt: "100",
    parkingchrgeInfo: "무료",
    latitude: "33.4761",
    longitude: "126.5472",
    pwdbsPpkZoneYn: "N",
    referenceDate: "2026-03-01"
  };
  global.fetch = buildParkingDatasetFetchMock({
    fetchCalls,
    totalCount: 2,
    seoulRow,
    otherRows: [jejuRow]
  });

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "data-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    resetParkingDatasetCacheForTests();
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?latitude=37.57371315593711&longitude=126.97833785777944&limit=2&radius=1000"
  });
  const second = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?lat=37.57371315593711&lon=126.97833785777944&limit=2&radius=1000"
  });
  const third = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?latitude=37.58&longitude=126.98&limit=2&radius=2000"
  });

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(third.statusCode, 200);
  assert.equal(first.json().items.length, 1);
  assert.equal(first.json().items[0].name, "광화문광장 공영주차장");
  assert.equal(first.json().items[0].providerName, "서울특별시 종로구");
  assert.equal(first.json().meta.datasetCacheHit, false);
  assert.equal(third.json().meta.datasetCacheHit, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
});

test("parking lot search endpoint filters cached dataset by radius and excludes private lots by default", async (t) => {
  const { resetParkingDatasetCacheForTests } = require("../src/parking-lots");
  resetParkingDatasetCacheForTests();

  const originalFetch = global.fetch;
  const fetchCalls = [];
  const privateSeoulRow = {
    prkplceNo: "111-2-000002",
    prkplceNm: "세종로 민영주차장",
    prkplceSe: "민영",
    prkplceType: "노외",
    rdnmadr: "서울특별시 종로구 세종대로 170",
    prkcmprt: "100",
    parkingchrgeInfo: "유료",
    latitude: "37.573714",
    longitude: "126.978339",
    referenceDate: "2026-03-01"
  };
  const publicSeoulRow = {
    prkplceNo: "111-2-000003",
    prkplceNm: "광화문광장 공영주차장",
    prkplceSe: "공영",
    prkplceType: "노상",
    rdnmadr: "서울특별시 종로구 세종대로 172",
    prkcmprt: "20",
    parkingchrgeInfo: "무료",
    latitude: "37.57375",
    longitude: "126.97836",
    pwdbsPpkZoneYn: "N",
    referenceDate: "2026-03-01"
  };
  global.fetch = buildParkingDatasetFetchMock({
    fetchCalls,
    totalCount: 2,
    seoulRow: publicSeoulRow,
    otherRows: [privateSeoulRow]
  });

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-key-example" } });

  t.after(async () => {
    global.fetch = originalFetch;
    resetParkingDatasetCacheForTests();
    await app.close();
  });

  const publicOnly = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?latitude=37.57375&longitude=126.97836&limit=5&radius=500"
  });
  const includePrivate = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?latitude=37.57375&longitude=126.97836&limit=5&radius=500&public_only=false"
  });

  assert.equal(publicOnly.statusCode, 200);
  assert.equal(includePrivate.statusCode, 200);
  assert.equal(publicOnly.json().items.length, 1);
  assert.equal(publicOnly.json().items[0].name, "광화문광장 공영주차장");
  const includedCategories = includePrivate.json().items.map((item) => item.category);
  assert.equal(includePrivate.json().items.length, 2);
  assert.ok(includedCategories.includes("공영"));
  assert.ok(includedCategories.includes("민영"));
});

test("parking lot search endpoint validates coordinates before upstream calls", async (t) => {
  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "data-key-example"
    }
  });

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?latitude=oops&longitude=126.9"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
  assert.match(response.json().message, /latitude and longitude/);
});

test("parking lot search endpoint reports missing Data.go.kr key", async (t) => {
  const app = buildServer();

  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?latitude=37.57371315593711&longitude=126.97833785777944"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
  assert.match(response.json().message, /DATA_GO_KR_API_KEY/);
});
test("lh-notice search endpoint stays public and caches normalized queries", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url, options = {}) => {
    fetchCalls.push(String(url));
    return new Response(
      JSON.stringify([
        { CMN: { CODE: "SUCCESS", ERR_MSG: "", TOTAL_CNT: 2 } },
        {
          dsList: [
            {
              PAN_ID: "2015122300019828",
              PAN_NM: "2026년 상반기 부산광역시 영구임대주택 예비입주자 모집 공고",
              UPP_AIS_TP_CD: "06",
              AIS_TP_CD: "09",
              AIS_TP_CD_NM: "영구임대",
              CNP_CD_NM: "부산광역시",
              PAN_SS: "공고중",
              PAN_DT: "2026-04-21",
              CLSG_DT: "2026-05-06",
              SPL_INF_TP_CD: "051",
              CCR_CNNT_SYS_DS_CD: "03",
              DTL_URL: "https://apply.lh.or.kr/detail?panId=2015122300019828"
            },
            {
              PAN_ID: "2015122300019816",
              PAN_NM: "2026 전세임대형 든든주택 모집 공고",
              UPP_AIS_TP_CD: "13",
              AIS_TP_CD: "17",
              AIS_TP_CD_NM: "전세임대",
              CNP_CD_NM: "전국",
              PAN_SS: "공고중"
            }
          ]
        }
      ]),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };

  const app = buildServer({
    env: {
      DATA_GO_KR_API_KEY: "data-go-key-example",
      KSKILL_PROXY_CACHE_TTL_MS: "60000"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const first = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/search?panSs=%EA%B3%B5%EA%B3%A0%EC%A4%91&limit=10"
  });
  const firstBody = first.json();
  assert.equal(first.statusCode, 200);
  assert.equal(firstBody.proxy.cache.hit, false);
  assert.equal(firstBody.items.length, 2);
  assert.equal(firstBody.items[0].pan_id, "2015122300019828");
  assert.equal(firstBody.items[0].ais_tp_cd_nm, "영구임대");
  assert.equal(firstBody.summary.returned_count, 2);
  assert.equal(firstBody.summary.total_count, 2);
  assert.equal(firstBody.query.pan_ss, "공고중");
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0], /PG_SZ=10/);
  assert.match(fetchCalls[0], /PAGE=1/);
  assert.match(fetchCalls[0], /serviceKey=data-go-key-example/);

  const second = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/search?status=%EA%B3%B5%EA%B3%A0%EC%A4%91&pageSize=10"
  });
  const secondBody = second.json();
  assert.equal(second.statusCode, 200);
  assert.equal(secondBody.proxy.cache.hit, true, "alias-normalized second call must reuse cache");
  assert.equal(fetchCalls.length, 1, "cache hit must not hit upstream again");
});

test("lh-notice search returns 400 for unsupported panSs", async (t) => {
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { await app.close(); });

  const response = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/search?panSs=%EB%8C%80%EA%B8%B0%EC%A4%91"
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
  assert.match(response.json().message, /panSs must be one of/);
});

test("lh-notice search returns 503 when DATA_GO_KR_API_KEY is missing", async (t) => {
  const app = buildServer();
  t.after(async () => { await app.close(); });

  const response = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/search"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
  assert.match(response.json().message, /DATA_GO_KR_API_KEY/);
});

test("lh-notice search does not cache upstream XML auth errors so retries self-heal", async (t) => {
  const originalFetch = global.fetch;
  const xmlError = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<OpenAPI_ServiceResponse>
  <cmmMsgHeader>
    <errMsg>SERVICE ERROR</errMsg>
    <returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg>
    <returnReasonCode>30</returnReasonCode>
  </cmmMsgHeader>
</OpenAPI_ServiceResponse>`;

  let mode = "fail";
  const successPayload = [
    { CMN: { CODE: "SUCCESS", ERR_MSG: "", TOTAL_CNT: 1 } },
    { dsList: [{ PAN_ID: "111", PAN_NM: "recovered notice" }] }
  ];

  global.fetch = async () => {
    if (mode === "fail") {
      return new Response(xmlError, { status: 200, headers: { "content-type": "text/xml" } });
    }
    return new Response(JSON.stringify(successPayload), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  const first = await app.inject({ method: "GET", url: "/v1/lh-notice/search" });
  assert.equal(first.statusCode, 502);
  assert.equal(first.json().error, "upstream_error");
  assert.equal(first.json().upstream_code, "30");

  mode = "ok";

  const second = await app.inject({ method: "GET", url: "/v1/lh-notice/search" });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().proxy.cache.hit, false, "failure must not have been cached");
  assert.equal(second.json().items[0].pan_id, "111");
});

test("lh-notice detail endpoint requires all three codes and caches successful lookups", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(
      JSON.stringify([
        { CMN: { CODE: "SUCCESS", ERR_MSG: "", TOTAL_CNT: 1 } },
        {
          dsList: [
            {
              PAN_ID: "2015122300019828",
              PAN_NM: "영구임대 예비입주자 모집",
              UPP_AIS_TP_CD: "06",
              AIS_TP_CD_NM: "영구임대",
              HOUSE_TY: "29㎡",
              SPL_CNT: "120"
            }
          ]
        }
      ]),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  const missing = await app.inject({ method: "GET", url: "/v1/lh-notice/detail" });
  assert.equal(missing.statusCode, 400);
  assert.match(missing.json().message, /Provide panId/);

  const first = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/detail?panId=2015122300019828&ccrCnntSysDsCd=03&splInfTpCd=051"
  });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(first.json().notice.pan_id, "2015122300019828");
  assert.equal(first.json().notice.ais_tp_cd_nm, "영구임대");
  assert.equal(first.json().supply_infos.length, 1);
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0], /lhLeaseNoticeDtlInfo1\/getLeaseNoticeDtlInfo1/);
  assert.match(fetchCalls[0], /PAN_ID=2015122300019828/);
  assert.match(fetchCalls[0], /CCR_CNNT_SYS_DS_CD=03/);
  assert.match(fetchCalls[0], /SPL_INF_TP_CD=051/);

  const second = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/detail?panId=2015122300019828&ccrCnntSysDsCd=03&splInfTpCd=051"
  });
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls.length, 1, "cached detail must not retrigger upstream");
});

// Pins the /v1/lh-notice/detail failure-not-cached contract against BOTH
// cache-protection layers:
//   (a) the early-return catch block in the route handler (no `cache.set`
//       is reached on upstream failure; see src/server.js lh-notice/detail
//       route), and
//   (b) the `isFailureResponse()` guard inside `cache.set` (refuses any
//       payload with `.error` set; see src/server.js createMemoryCache).
// Bypassing either layer alone makes the State 2 self-heal assertion
// ("detail failure must not have been cached — retry must hit upstream")
// fail — proven by independent sabotage audit in PR #158 Round 3 review.
// See the sibling /search failure-not-cached test above for symmetric
// coverage across the two lh-notice routes.
test("lh-notice detail does not cache upstream XML auth errors so retries self-heal", async (t) => {
  const originalFetch = global.fetch;
  const xmlError = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<OpenAPI_ServiceResponse>
  <cmmMsgHeader>
    <errMsg>SERVICE ERROR</errMsg>
    <returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg>
    <returnReasonCode>30</returnReasonCode>
  </cmmMsgHeader>
</OpenAPI_ServiceResponse>`;

  let mode = "fail";
  const fetchCalls = [];
  const successPayload = [
    { CMN: { CODE: "SUCCESS", ERR_MSG: "", TOTAL_CNT: 1 } },
    {
      dsList: [
        {
          PAN_ID: "2015122300019828",
          PAN_NM: "영구임대 예비입주자 모집 (recovered)",
          UPP_AIS_TP_CD: "06",
          AIS_TP_CD_NM: "영구임대",
          HOUSE_TY: "29㎡",
          SPL_CNT: "120"
        }
      ]
    }
  ];

  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    if (mode === "fail") {
      return new Response(xmlError, { status: 200, headers: { "content-type": "text/xml" } });
    }
    return new Response(JSON.stringify(successPayload), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  const detailUrl =
    "/v1/lh-notice/detail?panId=2015122300019828&ccrCnntSysDsCd=03&splInfTpCd=051";

  const first = await app.inject({ method: "GET", url: detailUrl });
  assert.equal(first.statusCode, 502);
  assert.equal(first.json().error, "upstream_error");
  assert.equal(first.json().upstream_code, "30");
  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(fetchCalls.length, 1, "first call must hit upstream exactly once");

  mode = "ok";

  const second = await app.inject({ method: "GET", url: detailUrl });
  assert.equal(second.statusCode, 200);
  assert.equal(
    second.json().proxy.cache.hit,
    false,
    "detail failure must not have been cached — retry must hit upstream"
  );
  assert.equal(second.json().notice.pan_id, "2015122300019828");
  assert.match(second.json().notice.pan_nm, /recovered/);
  assert.equal(
    fetchCalls.length,
    2,
    "second call must hit upstream again (no cache for failure)"
  );

  mode = "fail";

  const third = await app.inject({ method: "GET", url: detailUrl });
  assert.equal(
    third.statusCode,
    200,
    "third call must hit cache (success was cached)"
  );
  assert.equal(third.json().proxy.cache.hit, true);
  assert.equal(
    fetchCalls.length,
    2,
    "third call must serve from cache (no new upstream fetch)"
  );
});

const LH_XML_AUTH_ERROR = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<OpenAPI_ServiceResponse>
  <cmmMsgHeader>
    <errMsg>SERVICE ERROR</errMsg>
    <returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg>
    <returnReasonCode>30</returnReasonCode>
  </cmmMsgHeader>
</OpenAPI_ServiceResponse>`;

// Upstream-failure warn logs carry the failing route + message as (fields, message).
function upstreamAttributionLogs(entries) {
  return entries
    .filter(
      (entry) =>
        entry.level === "warn" &&
        typeof entry.args[1] === "string" &&
        /upstream error$/.test(entry.args[1])
    )
    .map((entry) => ({ route: entry.args[0].route, message: entry.args[1] }));
}

test("lh-notice detail upstream failure is attributed to /v1/lh-notice/detail, never to KRX", async (t) => {
  const originalFetch = global.fetch;
  const { logger, entries } = createCapturingLogger();
  global.fetch = async () =>
    new Response(LH_XML_AUTH_ERROR, { status: 200, headers: { "content-type": "text/xml" } });

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    loggerInstance: logger
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/detail?panId=2015122300019828&ccrCnntSysDsCd=03&splInfTpCd=051"
  });

  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error, "upstream_error");

  const attribution = upstreamAttributionLogs(entries).find(
    (entry) => entry.route === "/v1/lh-notice/detail"
  );
  assert.ok(
    attribution,
    `expected a warn log attributed to /v1/lh-notice/detail, got ${JSON.stringify(
      upstreamAttributionLogs(entries)
    )}`
  );
  assert.equal(attribution.message, "LH upstream error");
  assert.equal(
    upstreamAttributionLogs(entries).some((entry) =>
      entry.route.startsWith("/v1/korean-stock/")
    ),
    false,
    "an LH detail failure must never be attributed to a KRX route"
  );
});

test("lh-notice search upstream failure is attributed to /v1/lh-notice/search", async (t) => {
  const originalFetch = global.fetch;
  const { logger, entries } = createCapturingLogger();
  global.fetch = async () =>
    new Response(LH_XML_AUTH_ERROR, { status: 200, headers: { "content-type": "text/xml" } });

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    loggerInstance: logger
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: "/v1/lh-notice/search" });

  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error, "upstream_error");

  const attribution = upstreamAttributionLogs(entries).find(
    (entry) => entry.route === "/v1/lh-notice/search"
  );
  assert.ok(
    attribution,
    `expected a warn log attributed to /v1/lh-notice/search, got ${JSON.stringify(
      upstreamAttributionLogs(entries)
    )}`
  );
  assert.equal(attribution.message, "LH upstream error");
});

test("parking-lots search upstream failure is attributed to /v1/parking-lots/search", async (t) => {
  const originalFetch = global.fetch;
  const { logger, entries } = createCapturingLogger();
  global.fetch = async () => {
    throw new Error("parking upstream boom");
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    loggerInstance: logger
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/parking-lots/search?latitude=37.57371315593711&longitude=126.97833785777944&limit=2&radius=1000"
  });

  assert.equal(response.statusCode, 502);

  const attribution = upstreamAttributionLogs(entries).find(
    (entry) => entry.route === "/v1/parking-lots/search"
  );
  assert.ok(
    attribution,
    `expected a warn log attributed to /v1/parking-lots/search, got ${JSON.stringify(
      upstreamAttributionLogs(entries)
    )}`
  );
});

test("korean stock trade-info upstream failure is attributed to /v1/korean-stock/trade-info", async (t) => {
  const originalFetch = global.fetch;
  const { logger, entries } = createCapturingLogger();
  global.fetch = async () =>
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });

  const app = buildServer({
    env: { KRX_API_KEY: "krx-key" },
    loggerInstance: logger
  });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-stock/trade-info?market=KOSPI&code=005930&bas_dd=20260404"
  });

  assert.equal(response.statusCode, 502);

  const attribution = upstreamAttributionLogs(entries).find(
    (entry) => entry.route === "/v1/korean-stock/trade-info"
  );
  assert.ok(
    attribution,
    `expected a warn log attributed to /v1/korean-stock/trade-info, got ${JSON.stringify(
      upstreamAttributionLogs(entries)
    )}`
  );
  assert.equal(attribution.message, "KRX upstream error");
});

test("health endpoint reports lhNoticeConfigured when DATA_GO_KR_API_KEY is set", async (t) => {
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { await app.close(); });

  const response = await app.inject({ method: "GET", url: "/health" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().upstreams.lhNoticeConfigured, true);
});

test("K-Startup normalizer enforces enums, ranges, and date order", () => {
  const normalized = normalizeKstartupQuery("announcements", {
    page: "2",
    perPage: "20",
    supt_regin: "서울특별시",
    pbanc_rcpt_bgng_dt: "2024-01-01",
    pbanc_rcpt_end_dt: "2024-12-31",
    rcrt_prgs_yn: "y",
    biz_yr: "2024"
  });
  assert.equal(normalized.page, 2);
  assert.equal(normalized.perPage, 20);
  assert.equal(normalized.supt_regin, "서울특별시");
  assert.equal(normalized.pbanc_rcpt_bgng_dt, "20240101");
  assert.equal(normalized.pbanc_rcpt_end_dt, "20241231");
  assert.equal(normalized.rcrt_prgs_yn, "Y");
  assert.equal(normalized.returnType, "json");
  assert.equal(normalized.biz_yr, undefined, "biz_yr is not in announcements allowlist");

  const businessInfo = normalizeKstartupQuery("business-info", { biz_yr: "2024", biz_category_cd: "cmrczn_Tab3" });
  assert.equal(businessInfo.biz_yr, "2024");
  assert.equal(businessInfo.biz_category_cd, "cmrczn_Tab3");

  assert.throws(() => normalizeKstartupQuery("announcements", { rcrt_prgs_yn: "maybe" }), /rcrt_prgs_yn/);
  assert.throws(() => normalizeKstartupQuery("announcements", { pbanc_rcpt_bgng_dt: "20241301" }), /pbanc_rcpt_bgng_dt/);
  assert.throws(() => normalizeKstartupQuery("announcements", {
    pbanc_rcpt_bgng_dt: "20240601", pbanc_rcpt_end_dt: "20240101"
  }), /earlier than or equal/);
  assert.throws(() => normalizeKstartupQuery("announcements", { perPage: "0" }), /perPage/);
  assert.throws(() => normalizeKstartupQuery("announcements", { perPage: "101" }), /perPage/);
  assert.throws(() => normalizeKstartupQuery("unknown-op", {}), /Unknown K-Startup operation/);
  assert.throws(() => normalizeKstartupQuery("business-info", { biz_yr: "24" }), /biz_yr/);
});

test("K-Startup announcements route proxies GET with server-side ServiceKey", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(
      JSON.stringify({
        currentCount: 1,
        matchCount: 1,
        data: [{ biz_pbanc_nm: "테스트 공고", supt_regin: "서울특별시" }],
        page: 1, perPage: 10, totalCount: 1
      }),
      { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
    );
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kstartup/announcements?supt_regin=" + encodeURIComponent("서울특별시") + "&rcrt_prgs_yn=Y"
  });
  const body = response.json();
  assert.equal(response.statusCode, 200);
  assert.equal(body.data[0].biz_pbanc_nm, "테스트 공고");
  assert.equal(body.proxy.cache.hit, false);
  assert.equal(body.query.rcrt_prgs_yn, "Y");
  const upstreamUrl = new URL(calls[0].url);
  assert.equal(upstreamUrl.origin + upstreamUrl.pathname,
    "https://apis.data.go.kr/B552735/kisedKstartupService01/getAnnouncementInformation01");
  assert.equal(upstreamUrl.searchParams.get("ServiceKey"), "data-go-key-example");
  assert.equal(upstreamUrl.searchParams.get("rcrt_prgs_yn"), "Y");
  assert.equal(upstreamUrl.searchParams.get("returnType"), "json");

  const cached = await app.inject({
    method: "GET",
    url: "/v1/kstartup/announcements?supt_regin=" + encodeURIComponent("서울특별시") + "&rcrt_prgs_yn=Y"
  });
  assert.equal(cached.statusCode, 200);
  assert.equal(cached.json().proxy.cache.hit, true);
  assert.equal(calls.length, 1, "second call must come from cache, not upstream");
});

test("K-Startup route reports 503 when DATA_GO_KR_API_KEY is missing", async (t) => {
  const app = buildServer({ env: {} });
  t.after(async () => { await app.close(); });

  const response = await app.inject({ method: "GET", url: "/v1/kstartup/business-info?page=1" });
  assert.equal(response.statusCode, 503);
  const body = response.json();
  assert.equal(body.error, "upstream_not_configured");
  assert.match(body.message, /DATA_GO_KR_API_KEY/);
});

test("K-Startup route returns 400 for invalid params before hitting upstream", async (t) => {
  const originalFetch = global.fetch;
  let called = false;
  global.fetch = async () => { called = true; return new Response("{}", { status: 200 }); };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kstartup/announcements?pbanc_rcpt_bgng_dt=2024-13-01"
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "bad_request");
  assert.equal(called, false, "must not call upstream on bad request");
});

test("K-Startup route surfaces data.go.kr error envelopes without caching", async (t) => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        response: { header: { resultCode: "30", resultMsg: "SERVICE_KEY_IS_NOT_REGISTERED_ERROR" } }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  const first = await app.inject({ method: "GET", url: "/v1/kstartup/contents?page=1" });
  assert.equal(first.statusCode, 502);
  assert.equal(first.json().error, "upstream_error");

  const second = await app.inject({ method: "GET", url: "/v1/kstartup/contents?page=1" });
  assert.equal(second.statusCode, 502);
  assert.equal(calls, 2, "upstream error responses must not be cached");
});

test("K-Startup unknown operation returns 404 via proxyKstartupRequest", async () => {
  const { proxyKstartupRequest } = require("../src/kstartup");
  const result = await proxyKstartupRequest({ operation: "bogus", query: {}, serviceKey: "k" });
  assert.equal(result.statusCode, 404);
  assert.match(result.body, /not_found/);
});

test("health endpoint reports kstartupConfigured when DATA_GO_KR_API_KEY is set", async (t) => {
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { await app.close(); });

  const response = await app.inject({ method: "GET", url: "/health" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().upstreams.kstartupConfigured, true);
});

test("K-Startup cache keys partition by query so distinct filters trigger distinct upstream calls", async (t) => {
  const originalFetch = global.fetch;
  const upstreamCalls = [];
  global.fetch = async (url) => {
    upstreamCalls.push(String(url));
    return new Response(JSON.stringify({ data: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  await app.inject({ method: "GET", url: "/v1/kstartup/announcements?supt_regin=" + encodeURIComponent("서울특별시") });
  await app.inject({ method: "GET", url: "/v1/kstartup/announcements?supt_regin=" + encodeURIComponent("부산광역시") });
  await app.inject({ method: "GET", url: "/v1/kstartup/announcements?supt_regin=" + encodeURIComponent("서울특별시") + "&rcrt_prgs_yn=Y" });
  await app.inject({ method: "GET", url: "/v1/kstartup/announcements?supt_regin=" + encodeURIComponent("서울특별시") });

  assert.equal(upstreamCalls.length, 3,
    "3 distinct queries must call upstream 3 times; the 4th repeats query #1 and must hit the cache");
});

test("K-Startup proxy forces returnType=json even when caller asks for xml", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ data: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  const response = await app.inject({
    method: "GET",
    url: "/v1/kstartup/contents?returnType=xml&clss_cd=notice_matr"
  });
  assert.equal(response.statusCode, 200);
  const upstreamUrl = new URL(calls[0]);
  assert.equal(upstreamUrl.searchParams.get("returnType"), "json",
    "proxy must rewrite returnType to json regardless of client input");
});

test("K-Startup integer fields reject non-numeric input before upstream call", async (t) => {
  const originalFetch = global.fetch;
  let called = false;
  global.fetch = async () => { called = true; return new Response("{}", { status: 200 }); };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => { global.fetch = originalFetch; await app.close(); });

  for (const bad of ["abc", "0", "-1"]) {
    const response = await app.inject({ method: "GET", url: "/v1/kstartup/announcements?page=" + bad });
    assert.equal(response.statusCode, 400, `page=${bad} must 400`);
  }
  assert.equal(called, false, "upstream must not be called for any invalid integer input");
});

// ---------------------------------------------------------------------------
// Business due-diligence keyed routes: national pension, FSC corp, G2B sanction
// ---------------------------------------------------------------------------

const {
  normalizeNationalPensionQuery,
  parseNationalPensionXml
} = require("../src/national-pension");
const { normalizeFscCorpQuery } = require("../src/fsc-corp");
const { normalizeG2bSanctionQuery, extractSanctionItems } = require("../src/g2b-sanction");

function npsItemsXml(items) {
  const body = items
    .map(
      (it) =>
        "<item>" +
        Object.entries(it)
          .map(([k, v]) => `<${k}>${v}</${k}>`)
          .join("") +
        "</item>"
    )
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8"?><response><header><resultCode>00</resultCode>' +
    `<resultMsg>NORMAL SERVICE.</resultMsg></header><body><items>${body}</items>` +
    `<totalCount>${items.length}</totalCount></body></response>`
  );
}

test("national-pension normalizer requires a workplace name and derives the 6-digit prefix", () => {
  assert.throws(() => normalizeNationalPensionQuery({}), /wkplNm/);
  assert.deepEqual(normalizeNationalPensionQuery({ name: "테스트상사", b_no: "123-45-67890" }), {
    wkplNm: "테스트상사",
    bnoPrefix: "123456"
  });
  assert.throws(() => normalizeNationalPensionQuery({ name: "테스트상사", b_no: "123" }), /10-digit/);
});

test("parseNationalPensionXml classifies gateway auth errors and item lists", () => {
  const auth = parseNationalPensionXml(
    "<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>"
  );
  assert.equal(auth.kind, "auth-error");
  const ok = parseNationalPensionXml(npsItemsXml([{ wkplNm: "갑", seq: "1" }]));
  assert.equal(ok.kind, "items");
  assert.equal(ok.items[0].wkplNm, "갑");
});

test("national-pension route orchestrates basic+detail+monthly and keeps the key server-side", async (t) => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("getBassInfoSearchV2")) {
      return new Response(
        npsItemsXml([
          {
            wkplNm: "테스트상사",
            bzowrRgstNo: "123456****",
            seq: "777",
            dataCrtYm: "202605",
            wkplRoadNmDtlAddr: "서울"
          },
          {
            wkplNm: "테스트상사",
            bzowrRgstNo: "123456****",
            seq: "777",
            dataCrtYm: "202604",
            wkplRoadNmDtlAddr: "서울"
          }
        ]),
        { status: 200, headers: { "content-type": "application/xml" } }
      );
    }
    if (u.includes("getDetailInfoSearchV2")) {
      return new Response(npsItemsXml([{ jnngpCnt: "120", crrmmNtcAmt: "5000000" }]), {
        status: 200,
        headers: { "content-type": "application/xml" }
      });
    }
    if (u.includes("getPdAcctoSttusInfoSearchV2")) {
      return new Response(npsItemsXml([{ dataCrtYm: "202604" }, { dataCrtYm: "202605" }]), {
        status: 200,
        headers: { "content-type": "application/xml" }
      });
    }
    throw new Error(`unexpected NPS URL: ${u}`);
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const res = await app.inject({
    method: "GET",
    url: "/v1/national-pension/workplace?name=" + encodeURIComponent("테스트상사") + "&b_no=1234567890"
  });
  const body = res.json();

  assert.equal(res.statusCode, 200);
  assert.equal(body.candidate_count, 1, "month-duplicated rows collapse to one workplace");
  assert.equal(body.raw_row_count, 2);
  assert.equal(body.selected_candidate.seq, "777");
  assert.equal(body.detail[0].jnngpCnt, "120");
  assert.equal(body.monthly_status[0].dataCrtYm, "202604");
  assert.equal(body.proxy.cache.hit, false);
  assert.deepEqual(calls.map((u) => new URL(u).pathname.split("/").pop()), [
    "getBassInfoSearchV2",
    "getDetailInfoSearchV2",
    "getPdAcctoSttusInfoSearchV2"
  ]);
  assert.ok(calls.every((u) => new URL(u).searchParams.get("serviceKey") === "data-go-key-example"));
  assert.equal(JSON.stringify(body).includes("data-go-key-example"), false, "service key must not leak into the response");

  const cached = await app.inject({
    method: "GET",
    url: "/v1/national-pension/workplace?name=" + encodeURIComponent("테스트상사") + "&b_no=1234567890"
  });
  assert.equal(cached.json().proxy.cache.hit, true);
});

test("national-pension route reports missing key and rejects nameless queries", async (t) => {
  const app = buildServer();
  t.after(async () => {
    await app.close();
  });

  const noKey = await app.inject({ method: "GET", url: "/v1/national-pension/workplace?name=갑" });
  assert.equal(noKey.statusCode, 503);
  assert.equal(noKey.json().error, "upstream_not_configured");

  const keyedApp = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    await keyedApp.close();
  });
  const bad = await keyedApp.inject({ method: "GET", url: "/v1/national-pension/workplace" });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, "bad_request");
});

test("fsc corp normalizer requires a corporate name", () => {
  assert.throws(() => normalizeFscCorpQuery({}), /corpNm/);
  assert.deepEqual(normalizeFscCorpQuery({ name: "테스트", b_no: "123-45-67890" }), {
    corpNm: "테스트",
    bno: "1234567890"
  });
  assert.throws(() => normalizeFscCorpQuery({ name: "테스트", b_no: "123" }), /10-digit/);
});

test("fsc corp-outline route returns name-matched candidates and cross-checks bzno when present", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async (url) => {
    fetchCalls += 1;
    assert.match(String(url), /corpNm=/);
    assert.match(String(url), /serviceKey=data-go-key-example/);
    return new Response(
      JSON.stringify({
        response: {
          header: { resultCode: "00", resultMsg: "NORMAL SERVICE." },
          body: { items: { item: [{ corpNm: "테스트", crno: "1101111111111", bzno: "1234567890" }] } }
        }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const res = await app.inject({
    method: "GET",
    url: "/v1/fsc/corp-outline?name=" + encodeURIComponent("테스트") + "&b_no=1234567890"
  });
  const body = res.json();
  assert.equal(res.statusCode, 200);
  assert.equal(body.candidate_count, 1);
  assert.equal(body.b_no_cross_check.checked, true);
  assert.equal(body.b_no_cross_check.matched_candidates.length, 1);
  assert.equal(body.coverage.scope, "fsc-corporate-outline-dataset");
  assert.equal(body.coverage.match_basis, "corporate-name-candidates-with-optional-business-number-cross-check");
  assert.ok(body.coverage.checked_at);
  const cached = await app.inject({
    method: "GET",
    url: "/v1/fsc/corp-outline?name=" + encodeURIComponent("테스트") + "&b_no=1234567890"
  });
  assert.equal(cached.json().proxy.cache.hit, true);
  assert.equal(fetchCalls, 1);
});

test("fsc corp-outline zero result explains dataset and naming limits", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    JSON.stringify({
      response: {
        header: { resultCode: "00", resultMsg: "NORMAL SERVICE." },
        body: { items: "" }
      }
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const res = await app.inject({
    method: "GET",
    url: "/v1/fsc/corp-outline?name=" + encodeURIComponent("없는법인")
  });
  const body = res.json();
  assert.equal(res.statusCode, 200);
  assert.equal(body.candidate_count, 0);
  assert.ok(body.coverage.zero_result_meaning);
  assert.ok(body.coverage.exclusions.includes("candidates-missed-by-corporate-name-variation-or-mismatch"));
});

test("fsc corp-outline route maps upstream 403 to a 502 forbidden error", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("Forbidden", { status: 403 });
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });
  const res = await app.inject({
    method: "GET",
    url: "/v1/fsc/corp-outline?name=" + encodeURIComponent("테스트")
  });
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error, "upstream_forbidden");
});

test("g2b sanction normalizer enforces a 10-digit business number", () => {
  assert.throws(() => normalizeG2bSanctionQuery({ bizno: "123" }), /10-digit/);
  assert.deepEqual(normalizeG2bSanctionQuery({ b_no: "123-45-67890" }), { bizno: "1234567890" });
});

test("g2b extractSanctionItems tolerates dict and single-item variants", () => {
  assert.deepEqual(
    extractSanctionItems({ response: { header: { resultCode: "00" }, body: { items: "", totalCount: 0 } } }).items,
    []
  );
  const single = extractSanctionItems({
    response: { header: { resultCode: "00" }, body: { items: { item: { bizNm: "갑" } }, totalCount: 1 } }
  });
  assert.equal(single.items.length, 1);
});

test("g2b sanctioned-supplier route returns active sanctions and uses capital-S ServiceKey", async (t) => {
  const originalFetch = global.fetch;
  const seenUrls = [];
  global.fetch = async (url) => {
    seenUrls.push(String(url));
    return new Response(
      JSON.stringify({
        response: {
          header: { resultCode: "00" },
          body: { items: { item: [{ bizno: "1234567890", bizNm: "갑", rstrtSttDt: "20250101" }] }, totalCount: 1 }
        }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });
  const res = await app.inject({ method: "GET", url: "/v1/g2b/sanctioned-supplier?bizno=1234567890" });
  const body = res.json();
  assert.equal(res.statusCode, 200);
  assert.equal(body.total_count, 1);
  assert.equal(body.active_sanctions[0].bizNm, "갑");
  assert.equal(body.lookup_status, "active_sanctions_found");
  assert.equal(body.coverage.scope, "currently-effective-g2b-sanctions");
  assert.equal(body.coverage.match_basis, "exact-business-number");
  assert.ok(body.coverage.checked_at);
  assert.equal(body.source.data_go_kr_dataset, "15129466");
  assert.equal(body.source.query.inqryDiv, "1");
  assert.equal(body.upstream_response.response.body.totalCount, 1);
  assert.match(seenUrls[0], /ServiceKey=data-go-key-example/);
  assert.match(seenUrls[0], /inqryDiv=1/);
  const cached = await app.inject({ method: "GET", url: "/v1/g2b/sanctioned-supplier?bizno=1234567890" });
  assert.equal(cached.json().proxy.cache.hit, true);
  assert.equal(seenUrls.length, 1);

  const noKey = buildServer();
  t.after(async () => {
    await noKey.close();
  });
  const missing = await noKey.inject({ method: "GET", url: "/v1/g2b/sanctioned-supplier?bizno=1234567890" });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.json().lookup_status, "lookup_failed");

});

test("g2b sanctioned-supplier zero result explains excluded historical sanctions", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    JSON.stringify({
      response: {
        header: { resultCode: "00" },
        body: { items: "", totalCount: 0 }
      }
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const res = await app.inject({ method: "GET", url: "/v1/g2b/sanctioned-supplier?bizno=1234567890" });
  const body = res.json();
  assert.equal(res.statusCode, 200);
  assert.equal(body.total_count, 0);
  assert.equal(body.lookup_status, "no_active_sanctions");
  assert.ok(body.coverage.zero_result_meaning);
  assert.ok(body.coverage.exclusions.includes("expired-or-lifted-sanctions"));
  assert.equal(body.upstream_response.response.body.totalCount, 0);
});

test("g2b sanctioned-supplier distinguishes failed lookups from no sanctions", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response("upstream unavailable", { status: 503 });
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const res = await app.inject({ method: "GET", url: "/v1/g2b/sanctioned-supplier?bizno=1234567890" });
  const body = res.json();
  assert.equal(res.statusCode, 502);
  assert.equal(body.lookup_status, "lookup_failed");
  assert.equal(body.error, "upstream_error");
  assert.equal(body.upstream_response, undefined);
});

test("keyed data.go.kr routes classify upstream connect timeouts as 504 with cause detail", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    const error = new Error("fetch failed");
    error.cause = Object.assign(new Error("Connect Timeout Error (attempted addresses: 27.101.236.63:443, timeout: 10000ms)"), {
      name: "ConnectTimeoutError",
      code: "UND_ERR_CONNECT_TIMEOUT"
    });
    throw error;
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const url of [
    "/v1/national-pension/workplace?name=" + encodeURIComponent("테스트상사"),
    "/v1/fsc/corp-outline?name=" + encodeURIComponent("테스트"),
    "/v1/g2b/sanctioned-supplier?bizno=1234567890",
    "/v1/g2b/order-plans?kind=goods"
  ]) {
    const res = await app.inject({ method: "GET", url });
    const body = res.json();
    assert.equal(res.statusCode, 504, `${url} must map connect timeout to 504`);
    assert.equal(body.error, "upstream_timeout");
    assert.equal(body.cause, "UND_ERR_CONNECT_TIMEOUT");
    assert.match(body.message, /fetch failed \(UND_ERR_CONNECT_TIMEOUT; Connect Timeout Error/);
  }

  const sanction = await app.inject({ method: "GET", url: "/v1/g2b/sanctioned-supplier?bizno=1234567890" });
  assert.equal(sanction.json().lookup_status, "lookup_failed");
});

test("keyed data.go.kr routes classify refused connections as 503 upstream_unreachable", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    const error = new Error("fetch failed");
    error.cause = Object.assign(new Error("connect ECONNREFUSED 27.101.236.63:443"), { code: "ECONNREFUSED" });
    throw error;
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  for (const url of [
    "/v1/national-pension/workplace?name=" + encodeURIComponent("테스트상사"),
    "/v1/fsc/corp-outline?name=" + encodeURIComponent("테스트"),
    "/v1/g2b/sanctioned-supplier?bizno=1234567890"
  ]) {
    const res = await app.inject({ method: "GET", url });
    const body = res.json();
    assert.equal(res.statusCode, 503, `${url} must map refused connection to 503`);
    assert.equal(body.error, "upstream_unreachable");
    assert.equal(body.cause, "ECONNREFUSED");
  }
});

test("keyed data.go.kr routes map unclassifiable fetch errors to 502 upstream_error", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error("socket hang up");
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const res = await app.inject({ method: "GET", url: "/v1/fsc/corp-outline?name=" + encodeURIComponent("테스트") });
  const body = res.json();
  assert.equal(res.statusCode, 502);
  assert.equal(body.error, "upstream_error");
  assert.equal(body.cause, undefined);
  assert.match(body.message, /Upstream request failed: socket hang up/);
});

test("national-pension propagates classification when the detail call fails", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes("getBassInfoSearchV2")) {
      return new Response(
        npsItemsXml([
          { wkplNm: "테스트상사", bzowrRgstNo: "123456****", seq: "777", dataCrtYm: "202605", wkplRoadNmDtlAddr: "서울" }
        ]),
        { status: 200, headers: { "content-type": "application/xml" } }
      );
    }
    const error = new Error("fetch failed");
    error.cause = Object.assign(new Error("Connect Timeout Error (timeout: 10000ms)"), {
      name: "ConnectTimeoutError",
      code: "UND_ERR_CONNECT_TIMEOUT"
    });
    throw error;
  };
  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key-example" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const res = await app.inject({
    method: "GET",
    url: "/v1/national-pension/workplace?name=" + encodeURIComponent("테스트상사")
  });
  const body = res.json();
  assert.equal(res.statusCode, 504);
  assert.equal(body.error, "upstream_timeout");
  assert.equal(body.cause, "UND_ERR_CONNECT_TIMEOUT");
  assert.match(body.message, /NPS detail lookup failed \(Upstream request failed: fetch failed/);
});

test("korean-law search endpoint proxies law.go.kr with the server OC and browser headers", async (t) => {
  const originalFetch = global.fetch;
  let calledUrl = null;
  let calledHeaders = null;
  global.fetch = async (url, options) => {
    calledUrl = String(url);
    calledHeaders = options.headers;
    return new Response(JSON.stringify({ PrecSearch: { prec: [{ 사건번호: "2023두54914" }] } }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { LAW_OC: "server-oc" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-law/search?target=prec&query=%EB%B6%80%EB%8B%B9%ED%95%B4%EA%B3%A0"
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().PrecSearch.prec[0].사건번호, "2023두54914");
  assert.equal(response.json().proxy.cache.hit, false);
  assert.match(calledUrl, /\/DRF\/lawSearch\.do\?/);
  assert.match(calledUrl, /OC=server-oc/);
  assert.match(calledUrl, /target=prec/);
  assert.ok(calledHeaders["User-Agent"].includes("Mozilla/5.0"));
  assert.equal(calledHeaders.Referer, "https://www.law.go.kr/");
});

test("korean-law search endpoint caches successful upstream responses", async (t) => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ LawSearch: { law: [] } }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { LAW_OC: "server-oc" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/korean-law/search?target=law&query=%EA%B4%80%EC%84%B8%EB%B2%95";
  const first = await app.inject({ method: "GET", url });
  const second = await app.inject({ method: "GET", url });

  assert.equal(first.json().proxy.cache.hit, false);
  assert.equal(second.json().proxy.cache.hit, true);
  assert.equal(fetchCalls, 1);
});

test("korean-law detail endpoint routes to lawService.do", async (t) => {
  const originalFetch = global.fetch;
  let calledUrl = null;
  global.fetch = async (url) => {
    calledUrl = String(url);
    return new Response(JSON.stringify({ PrecService: { 판례정보일련번호: "228541" } }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { LAW_OC: "server-oc" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-law/detail?target=prec&ID=228541"
  });

  assert.equal(response.statusCode, 200);
  assert.match(calledUrl, /\/DRF\/lawService\.do\?/);
  assert.match(calledUrl, /ID=228541/);
});

test("korean-law search endpoint returns 400 for a missing query", async (t) => {
  const originalFetch = global.fetch;
  let called = false;
  global.fetch = async () => {
    called = true;
    return new Response("{}", { status: 200 });
  };

  const app = buildServer({ env: { LAW_OC: "server-oc" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: "/v1/korean-law/search?target=law" });
  assert.equal(response.statusCode, 400);
  assert.equal(called, false);
});

test("korean-law search endpoint returns 503 when the proxy server lacks LAW_OC", async (t) => {
  const app = buildServer();
  t.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-law/search?target=law&query=%EA%B4%80%EC%84%B8%EB%B2%95"
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_not_configured");
});

test("health endpoint reports koreanLawConfigured from LAW_OC", async (t) => {
  const off = buildServer();
  const on = buildServer({ env: { LAW_OC: "server-oc" } });
  t.after(async () => {
    await off.close();
    await on.close();
  });

  const offBody = (await off.inject({ method: "GET", url: "/health" })).json();
  const onBody = (await on.inject({ method: "GET", url: "/health" })).json();

  assert.equal(offBody.upstreams.koreanLawConfigured, false);
  assert.equal(onBody.upstreams.koreanLawConfigured, true);
});

test("health endpoint reports evChargerConfigured from DATA_GO_KR_API_KEY", async (t) => {
  const off = buildServer({ env: {} });
  const on = buildServer({ env: { DATA_GO_KR_API_KEY: "server-key-example" } });
  t.after(async () => {
    await off.close();
    await on.close();
  });

  const offBody = (await off.inject({ method: "GET", url: "/health" })).json();
  const onBody = (await on.inject({ method: "GET", url: "/health" })).json();

  assert.equal(offBody.upstreams.evChargerConfigured, false);
  assert.equal(onBody.upstreams.evChargerConfigured, true);
});

test("health endpoint reports buildingRegisterConfigured from DATA_GO_KR_API_KEY", async (t) => {
  const off = buildServer({ env: {} });
  const on = buildServer({ env: { DATA_GO_KR_API_KEY: "server-key-example" } });
  t.after(async () => {
    await off.close();
    await on.close();
  });

  const offBody = (await off.inject({ method: "GET", url: "/health" })).json();
  const onBody = (await on.inject({ method: "GET", url: "/health" })).json();

  assert.equal(offBody.upstreams.buildingRegisterConfigured, false);
  assert.equal(onBody.upstreams.buildingRegisterConfigured, true);
});

function upstreamFetchFailure(code) {
  const error = new TypeError("fetch failed");
  error.cause = Object.assign(new Error(code), { code });
  return error;
}

function upstreamTimeoutFailure() {
  const error = new Error("The operation was aborted due to timeout");
  error.name = "TimeoutError";
  error.code = "ABORT_ERR";
  return error;
}

test("classifyUpstreamFailure separates unreachable, timeout, and opaque failures", () => {
  assert.deepEqual(classifyUpstreamFailure(upstreamFetchFailure("ECONNREFUSED")), {
    error: "upstream_unreachable",
    cause: "ECONNREFUSED",
    statusCode: 503
  });
  assert.deepEqual(classifyUpstreamFailure(upstreamFetchFailure("ENOTFOUND")), {
    error: "upstream_unreachable",
    cause: "ENOTFOUND",
    statusCode: 503
  });
  assert.deepEqual(classifyUpstreamFailure(upstreamFetchFailure("ETIMEDOUT")), {
    error: "upstream_timeout",
    cause: "ETIMEDOUT",
    statusCode: 504
  });
  assert.deepEqual(classifyUpstreamFailure(upstreamTimeoutFailure()), {
    error: "upstream_timeout",
    cause: "ABORT_ERR",
    statusCode: 504
  });
  assert.deepEqual(classifyUpstreamFailure(new DOMException("The operation was aborted due to timeout", "TimeoutError")), {
    error: "upstream_timeout",
    cause: "TimeoutError",
    statusCode: 504
  });

  const bare = new TypeError("fetch failed");
  assert.deepEqual(classifyUpstreamFailure(bare), {
    error: "upstream_unreachable",
    cause: null,
    statusCode: 503
  });

  assert.equal(classifyUpstreamFailure(new Error("bad request")), null);
  assert.equal(classifyUpstreamFailure(undefined), null);
});
  // An adapter wrapper's own `code` must never mask the socket cause.
  const wrappedReset = new Error("fetch failed", { cause: upstreamFetchFailure("ECONNRESET") });
  wrappedReset.code = "proxy_error";
  assert.deepEqual(classifyUpstreamFailure(wrappedReset), {
    error: "upstream_unreachable",
    cause: "ECONNRESET",
    statusCode: 503
  });

  const wrappedTimeout = new Error("fetch failed", { cause: upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT") });
  wrappedTimeout.code = "proxy_error";
  assert.deepEqual(classifyUpstreamFailure(wrappedTimeout), {
    error: "upstream_timeout",
    cause: "UND_ERR_CONNECT_TIMEOUT",
    statusCode: 504
  });

  // AbortSignal.timeout rejects with a DOMException whose numeric legacy code is
  // indistinguishable from other aborts, so the root cause is only identifiable
  // by name — and the wrapper's own code must not shadow it.
  const wrappedAbortSignal = new Error("fetch failed", {
    cause: new DOMException("The operation was aborted due to timeout", "TimeoutError")
  });
  wrappedAbortSignal.code = "proxy_error";
  assert.deepEqual(classifyUpstreamFailure(wrappedAbortSignal), {
    error: "upstream_timeout",
    cause: "TimeoutError",
    statusCode: 504
  });


test("data.go.kr and KOSIS connect failures answer 503 upstream_unreachable with a cause", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw upstreamFetchFailure("ECONNREFUSED");
  };

  const app = buildServer({
    env: {
      KMA_OPEN_API_KEY: "kma-key",
      KOSIS_API_KEY: "kosis-key-example",
      DATA_GO_KR_API_KEY: "data-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const weather = await app.inject({ method: "GET", url: "/v1/korea-weather/forecast?nx=60&ny=127" });
  assert.equal(weather.statusCode, 503);
  assert.equal(weather.json().error, "upstream_unreachable");
  assert.equal(weather.json().upstream.cause, "ECONNREFUSED");
  assert.match(weather.json().upstream.route, /korea-weather/);

  const kosis = await app.inject({ method: "GET", url: "/v1/kosis/search?q=%EC%9D%B8%EA%B5%AC" });
  assert.equal(kosis.statusCode, 503);
  assert.equal(kosis.json().error, "upstream_unreachable");
  assert.equal(kosis.json().upstream.cause, "ECONNREFUSED");

  const holiday = await app.inject({ method: "GET", url: "/v1/korean-holiday/calendar?year=2026&month=10" });
  assert.equal(holiday.statusCode, 503);
  assert.equal(holiday.json().error, "upstream_unreachable");
});

test("upstream connect timeouts answer 504 upstream_timeout", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw upstreamTimeoutFailure();
  };

  const app = buildServer({
    env: {
      KMA_OPEN_API_KEY: "kma-key",
      KOSIS_API_KEY: "kosis-key-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const weather = await app.inject({ method: "GET", url: "/v1/korea-weather/forecast?nx=60&ny=127" });
  assert.equal(weather.statusCode, 504);
  assert.equal(weather.json().error, "upstream_timeout");
  assert.equal(weather.json().upstream.cause, "ABORT_ERR");

  const kosis = await app.inject({ method: "GET", url: "/v1/kosis/search?q=%EC%9D%B8%EA%B5%AC" });
  assert.equal(kosis.statusCode, 504);
  assert.equal(kosis.json().error, "upstream_timeout");
});

test("fine-dust route surfaces upstream connect timeout as 504 upstream_timeout with cause and route", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT");
  };

  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const url = "/v1/fine-dust/report?stationName=%EC%A2%85%EB%A1%9C%EA%B5%AC";
  const response = await app.inject({ method: "GET", url });
  assert.equal(response.statusCode, 504);
  assert.equal(response.json().error, "upstream_timeout");
  assert.equal(response.json().upstream.failure, "upstream_timeout");
  assert.equal(response.json().upstream.cause, "UND_ERR_CONNECT_TIMEOUT");
  assert.equal(response.json().upstream.route, url);
  assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=/);
});

test("fine-dust route surfaces connection resets as 503 upstream_unreachable", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw upstreamFetchFailure("ECONNRESET");
  };

  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example"
    }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/fine-dust/report?stationName=%EC%A2%85%EB%A1%9C%EA%B5%AC"
  });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_unreachable");
  assert.equal(response.json().upstream.cause, "ECONNRESET");
  assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=/);
});

const AIRKOREA_PASSTHROUGH_URL = "/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty?returnType=json&stationName=%EA%B0%95%EB%82%A8%EA%B5%AC";

function routeUsageFields(entries) {
  return entries
    .filter((entry) => entry.args[1] === "route usage")
    .map((entry) => entry.args[0]);
}

test("AirKorea passthrough route classifies network timeouts as 504 upstream_timeout", async (t) => {
  const originalFetch = global.fetch;
  const { logger, entries, text } = createCapturingLogger();
  global.fetch = async () => {
    throw upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT");
  };

  const app = buildServer({
    env: { AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example" },
    loggerInstance: logger
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: AIRKOREA_PASSTHROUGH_URL });
  assert.equal(response.statusCode, 504);
  assert.equal(response.json().error, "upstream_timeout");
  assert.equal(response.json().upstream.cause, "UND_ERR_CONNECT_TIMEOUT");
  assert.equal(response.json().upstream.route, AIRKOREA_PASSTHROUGH_URL);
  assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=(?!\[REDACTED\])/);

  assert.ok(routeUsageFields(entries).some((fields) =>
    fields.errorCode === "upstream_timeout" && fields.statusCode === 504
  ));
  assert.doesNotMatch(text(), /airkorea-secret-example|serviceKey=(?!\[REDACTED\])/);
});

test("AirKorea passthrough route classifies unreachable upstreams as 503 upstream_unreachable", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw upstreamFetchFailure("ENOTFOUND");
  };

  const app = buildServer({
    env: { AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: AIRKOREA_PASSTHROUGH_URL });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error, "upstream_unreachable");
  assert.equal(response.json().upstream.cause, "ENOTFOUND");
  assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=/);
});

test("AirKorea passthrough route keeps opaque fetch failures as 502 upstream_fetch_failed", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => {
    throw new Error("kaboom");
  };

  const app = buildServer({
    env: { AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example" }
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: AIRKOREA_PASSTHROUGH_URL });
  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error, "upstream_fetch_failed");
  assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=/);
});

test("AirKorea passthrough route maps upstream HTTP 403 to 403 upstream_forbidden", async (t) => {
  const originalFetch = global.fetch;
  const { logger, entries } = createCapturingLogger();
  global.fetch = async () =>
    new Response("forbidden", { status: 403, headers: { "content-type": "text/plain" } });

  const app = buildServer({
    env: { AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example" },
    loggerInstance: logger
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({ method: "GET", url: AIRKOREA_PASSTHROUGH_URL });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error, "upstream_forbidden");
  assert.doesNotMatch(response.body, /airkorea-secret-example|serviceKey=/);

  assert.ok(routeUsageFields(entries).some((fields) =>
    fields.errorCode === "upstream_forbidden" && fields.statusCode === 403
  ));
});

test("AirKorea and MOFA routes record the upstream failure errorCode in route usage logs", async (t) => {
  const originalFetch = global.fetch;
  const { logger, entries } = createCapturingLogger();
  global.fetch = async () => {
    throw upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT");
  };

  const app = buildServer({
    env: {
      AIR_KOREA_OPEN_API_KEY: "airkorea-secret-example",
      DATA_GO_KR_API_KEY: "mofa-secret-example"
    },
    loggerInstance: logger
  });

  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  await app.inject({ method: "GET", url: "/v1/fine-dust/report?stationName=%EC%A2%85%EB%A1%9C%EA%B5%AC" });
  await app.inject({ method: "GET", url: "/v1/mofa-travel-safety/travel-alerts?country_iso_alp2=RU&perPage=1" });

  const fields = routeUsageFields(entries);
  assert.ok(fields.some((entry) =>
    entry.route === "/v1/fine-dust/report" && entry.statusCode === 504 && entry.errorCode === "upstream_timeout"
  ));
  assert.ok(fields.some((entry) =>
    entry.route === "/v1/mofa-travel-safety/travel-alerts" && entry.statusCode === 504 && entry.errorCode === "upstream_timeout"
  ));
});

// ---------------------------------------------------------------------------
// Issue #712: every route that talks to a keyed upstream must answer the
// documented 503 upstream_unreachable / 504 upstream_timeout contract with the
// socket cause (see docs/deploy-k-skill-proxy.md) instead of an opaque 502 or an
// unbounded hang, while real upstream HTTP errors keep their own status/body.
//
// `upstreamHttpError` pins what a 403 from upstream must keep returning; the
// mfds food-safety routes deliberately degrade to 200 + `warnings` while at
// least one of their sources answered, so only a total outage of every source
// may surface as 503/504.
// ---------------------------------------------------------------------------
const NETWORK_CLASSIFICATION_ROUTES = [
  {
    label: "household-waste/info",
    url: "/v1/household-waste/info?cond%5BSGG_NM%3A%3ALIKE%5D=%EA%B0%95%EB%82%A8%EA%B5%AC&pageNo=1&numOfRows=100",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "upstream_error" }
  },
  {
    label: "parking-lots/search",
    url: "/v1/parking-lots/search?latitude=37.57371315593711&longitude=126.97833785777944&limit=2&radius=1000",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "proxy_error" }
  },
  {
    label: "ev-charger/info",
    url: "/v1/ev-charger/info?zcode=11",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "upstream_forbidden" }
  },
  {
    label: "ev-charger/status",
    url: "/v1/ev-charger/status?statId=ME000001",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "upstream_forbidden" }
  },
  {
    label: "building-register/title",
    url: "/v1/building-register/title?pnu=1168010100101230004",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "upstream_forbidden" }
  },
  {
    label: "lh-notice/search",
    url: "/v1/lh-notice/search?limit=10",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "upstream_error" }
  },
  {
    label: "lh-notice/detail",
    url: "/v1/lh-notice/detail?panId=2015122300019828&ccrCnntSysDsCd=03&splInfTpCd=051",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "upstream_error" }
  },
  {
    label: "kstartup/announcements",
    url: "/v1/kstartup/announcements?page=1",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 403, error: "upstream_invalid_response" }
  },
  {
    label: "mfds/drug-safety/lookup",
    url: "/v1/mfds/drug-safety/lookup?itemName=%ED%83%80%EC%9D%B4%EB%A0%88%EB%86%80",
    env: { DATA_GO_KR_API_KEY: "data-go-key" },
    secrets: ["data-go-key"],
    upstreamHttpError: { statusCode: 502, error: "upstream_error" }
  },
  {
    label: "mfds/food-safety/search",
    url: "/v1/mfds/food-safety/search?query=%EA%B9%80%EB%B0%A5&limit=3",
    env: { DATA_GO_KR_API_KEY: "data-go-key", FOODSAFETYKOREA_API_KEY: "foodsafety-key" },
    secrets: ["data-go-key", "foodsafety-key"],
    upstreamHttpError: { statusCode: 200, error: null }
  },
  {
    label: "mfds/food-safety/health-food-ingredient",
    url: "/v1/mfds/food-safety/health-food-ingredient?query=%EC%B0%A8%EC%A0%84%EC%9E%90%ED%94%BC&limit=3",
    env: { FOODSAFETYKOREA_API_KEY: "foodsafety-key" },
    secrets: ["foodsafety-key"],
    upstreamHttpError: { statusCode: 200, error: null }
  },
  {
    label: "mfds/food-safety/inspection-fail",
    url: "/v1/mfds/food-safety/inspection-fail?query=%EC%AA%BD%EA%B0%93&limit=3",
    env: { FOODSAFETYKOREA_API_KEY: "foodsafety-key" },
    secrets: ["foodsafety-key"],
    upstreamHttpError: { statusCode: 200, error: null }
  },
  {
    label: "mfds/food-safety/product-report",
    url: "/v1/mfds/food-safety/product-report?query=%EC%B0%A8%EC%A0%84%EC%9E%90%ED%94%BC&limit=3",
    env: { FOODSAFETYKOREA_API_KEY: "foodsafety-key" },
    secrets: ["foodsafety-key"],
    upstreamHttpError: { statusCode: 200, error: null }
  }
];

async function withMockedFetch(fetchImpl, run) {
  const originalFetch = global.fetch;
  global.fetch = fetchImpl;
  try {
    return await run();
  } finally {
    global.fetch = originalFetch;
  }
}

function trackServer(t, env, loggerInstance) {
  const app = loggerInstance ? buildServer({ env, loggerInstance }) : buildServer({ env });
  t.after(async () => {
    await app.close();
  });
  return app;
}

test("keyed upstream routes answer 504 upstream_timeout with the socket cause (#712)", async (t) => {
  await withMockedFetch(async () => {
    throw upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT");
  }, async () => {
    for (const entry of NETWORK_CLASSIFICATION_ROUTES) {
      const app = trackServer(t, entry.env);
      const response = await app.inject({ method: "GET", url: entry.url });
      const body = response.json();

      assert.equal(response.statusCode, 504, `${entry.label} must map a connect timeout to 504`);
      assert.equal(body.error, "upstream_timeout", `${entry.label} error code`);
      assert.equal(body.upstream?.failure, "upstream_timeout", `${entry.label} upstream failure`);
      assert.equal(body.upstream?.cause, "UND_ERR_CONNECT_TIMEOUT", `${entry.label} upstream cause`);
      assert.equal(body.upstream?.route, entry.url, `${entry.label} upstream route`);
    }
  });
});

test("keyed upstream routes answer 503 upstream_unreachable for DNS and reset failures (#712)", async (t) => {
  for (const code of ["ENOTFOUND", "ECONNRESET"]) {
    await withMockedFetch(async () => {
      throw upstreamFetchFailure(code);
    }, async () => {
      for (const entry of NETWORK_CLASSIFICATION_ROUTES) {
        const app = trackServer(t, entry.env);
        const response = await app.inject({ method: "GET", url: entry.url });
        const body = response.json();

        assert.equal(response.statusCode, 503, `${entry.label} must map ${code} to 503`);
        assert.equal(body.error, "upstream_unreachable", `${entry.label} error code`);
        assert.equal(body.upstream?.cause, code, `${entry.label} upstream cause`);
      }
    });
  }
});

test("keyed upstream routes keep real upstream HTTP errors distinct from network failures (#712)", async (t) => {
  await withMockedFetch(async () =>
    new Response("forbidden", { status: 403, headers: { "content-type": "text/plain" } }), async () => {
    for (const entry of NETWORK_CLASSIFICATION_ROUTES) {
      const app = trackServer(t, entry.env);
      const response = await app.inject({ method: "GET", url: entry.url });
      const body = response.json();

      assert.equal(
        response.statusCode,
        entry.upstreamHttpError.statusCode,
        `${entry.label} must keep its upstream HTTP status`
      );
      assert.equal(
        body.error ?? null,
        entry.upstreamHttpError.error,
        `${entry.label} must keep its upstream error code`
      );
      assert.equal(body.upstream, undefined, `${entry.label} must not be classified as a network failure`);
    }
  });
});

test("keyed upstream network failures never echo the service key in the response or logs (#712)", async (t) => {
  for (const entry of NETWORK_CLASSIFICATION_ROUTES) {
    const [primarySecret, secondarySecret] = entry.secrets;
    const leakyUrl =
      `https://apis.data.go.kr/example?serviceKey=${primarySecret}` +
      (secondarySecret ? `&altKey=${secondarySecret}` : "");
    const fail = async () => {
      const error = new TypeError(`fetch failed: request to ${leakyUrl} failed`);
      error.cause = Object.assign(new Error(`Connect Timeout Error (${leakyUrl})`), {
        code: "UND_ERR_CONNECT_TIMEOUT"
      });
      throw error;
    };

    const { logger, text } = createCapturingLogger();
    await withMockedFetch(fail, async () => {
      const app = trackServer(t, entry.env, logger);
      const response = await app.inject({ method: "GET", url: entry.url });

      for (const secret of entry.secrets) {
        assert.equal(
          response.body.includes(secret),
          false,
          `${entry.label} response body must not echo the service key`
        );
        assert.equal(
          text().includes(secret),
          false,
          `${entry.label} logs must not echo the service key`
        );
      }
      assert.doesNotMatch(response.body, /serviceKey=(?!\[REDACTED\])/, entry.label);
    });
  }
});

test("mfds food-safety search queries its sources concurrently so deadlines are not added up (#712)", async (t) => {
  const originalFetch = global.fetch;
  const started = [];
  let releaseGate;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  // Safety valve: without it a sequential handler would deadlock the test. When
  // it fires the assertion below still fails with a readable message.
  const safety = setTimeout(() => releaseGate(), 2000);
  let startedAtFirstFailure = null;
  global.fetch = async (url) => {
    started.push(String(url));
    if (started.length === 2) {
      releaseGate();
    }
    await gate;
    if (startedAtFirstFailure === null) {
      startedAtFirstFailure = started.length;
    }
    throw upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT");
  };

  const app = buildServer({
    env: { DATA_GO_KR_API_KEY: "data-go-key", FOODSAFETYKOREA_API_KEY: "foodsafety-key" }
  });
  t.after(async () => {
    clearTimeout(safety);
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/food-safety/search?query=%EA%B9%80%EB%B0%A5&limit=3"
  });

  assert.equal(response.statusCode, 504);
  assert.equal(
    startedAtFirstFailure,
    2,
    "both sources must be in flight before either answers; waiting for them in series doubles the timeout budget"
  );
});

test("mfds routes bound every upstream request with a proxy timeout signal (#712)", async (t) => {
  const originalFetch = global.fetch;
  const seenSignals = [];
  global.fetch = async (_url, options) => {
    seenSignals.push(options?.signal ?? null);
    throw upstreamFetchFailure("UND_ERR_CONNECT_TIMEOUT");
  };

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/mfds/drug-safety/lookup?itemName=%ED%83%80%EC%9D%B4%EB%A0%88%EB%86%80"
  });

  assert.equal(response.statusCode, 504);
  assert.equal(seenSignals.length, 2, "both drug-safety upstream calls must be issued");
  for (const signal of seenSignals) {
    assert.ok(signal instanceof AbortSignal, "mfds requestJson must pass an AbortSignal to fetch");
  }
});

// --- EUC-KR/CP949 query parameter fallback (issue #727) ---
// Windows 한국어 로케일 클라이언트는 쿼리 값을 CP949 바이트로 퍼센트 인코딩한다.
// 프록시는 키/값을 엄격한 UTF-8로 먼저 디코딩하고, 유효한 UTF-8이 아닐 때만 euc-kr로 폴백한다.

test("query parsing decodes EUC-KR components and leaves UTF-8 and ASCII untouched", () => {
  assert.deepEqual(
    { ...parseQueryStringWithEucKrFallback("target=law&query=%B0%FC%BC%BC%B9%FD") },
    { target: "law", query: "관세법" }
  );
  assert.deepEqual(
    { ...parseQueryStringWithEucKrFallback("query=%EA%B4%80%EC%84%B8%EB%B2%95&limit=1&r=a+b&s=%2B&empty=&flag") },
    { query: "관세법", limit: "1", r: "a b", s: "+", empty: "", flag: "" }
  );
  assert.deepEqual(
    {
      ...parseQueryStringWithEucKrFallback(
        "cond[SGG_NM::LIKE]=%B0%AD%B3%B2%B1%B8&cond[SGG_NM::LIKE]=%EA%B0%95%EB%82%A8%EA%B5%AC&plain=ascii"
      )
    },
    { "cond[SGG_NM::LIKE]": ["강남구", "강남구"], plain: "ascii" }
  );
  // Malformed escapes stay byte-for-byte like the default parser; bytes that are
  // valid in neither UTF-8 nor CP949 become replacement characters, never a throw.
  assert.deepEqual(
    { ...parseQueryStringWithEucKrFallback("a=%zz&b=100%&c=%FF%FE") },
    { a: "%zz", b: "100%", c: "\uFFFD\uFFFD" }
  );
});

test("korean-law search sends UTF-8 upstream for EUC-KR encoded query bytes", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(JSON.stringify({ LawSearch: { law: [{ 법령명한글: "관세법" }] } }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { LAW_OC: "server-oc", KSKILL_PROXY_CACHE_TTL_MS: "60000" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const cp949 = await app.inject({
    method: "GET",
    url: "/v1/korean-law/search?target=law&query=%B0%FC%BC%BC%B9%FD"
  });
  assert.equal(cp949.statusCode, 200);
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0], /\/DRF\/lawSearch\.do\?/);
  assert.equal(new URL(fetchCalls[0]).searchParams.get("target"), "law");
  assert.equal(new URL(fetchCalls[0]).searchParams.get("query"), "관세법");

  // The UTF-8 percent-encoded form of the same value normalizes to the same
  // request, so it reuses the cache entry the CP949 request created.
  const utf8 = await app.inject({
    method: "GET",
    url: "/v1/korean-law/search?target=law&query=%EA%B4%80%EC%84%B8%EB%B2%95"
  });
  assert.equal(utf8.statusCode, 200);
  assert.equal(utf8.json().proxy.cache.hit, true);
  assert.equal(fetchCalls.length, 1);
});

test("korean-law search forwards UTF-8 percent-encoded queries unchanged", async (t) => {
  const originalFetch = global.fetch;
  const fetchCalls = [];
  global.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(JSON.stringify({ LawSearch: { law: [{ 법령명한글: "관세법" }] } }), {
      status: 200,
      headers: { "content-type": "application/json;charset=UTF-8" }
    });
  };

  const app = buildServer({ env: { LAW_OC: "server-oc" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/korean-law/search?target=law&query=%EA%B4%80%EC%84%B8%EB%B2%95"
  });
  assert.equal(response.statusCode, 200);
  assert.equal(fetchCalls.length, 1);
  assert.equal(new URL(fetchCalls[0]).searchParams.get("query"), "관세법");
});

test("lh-notice search accepts EUC-KR encoded panSs", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(
    JSON.stringify([
      { CMN: { CODE: "SUCCESS", ERR_MSG: "", TOTAL_CNT: 1 } },
      {
        dsList: [
          {
            PAN_ID: "2015122300019828",
            PAN_NM: "2026년 상반기 영구임대주택 예비입주자 모집 공고",
            PAN_SS: "공고중"
          }
        ]
      }
    ]),
    { status: 200, headers: { "content-type": "application/json;charset=UTF-8" } }
  );

  const app = buildServer({ env: { DATA_GO_KR_API_KEY: "data-go-key" } });
  t.after(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/v1/lh-notice/search?panSs=%B0%F8%B0%ED%C1%DF&limit=10"
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().query.pan_ss, "공고중");
  assert.equal(response.json().items.length, 1);
});

test("real-estate region-code resolves EUC-KR encoded region names", async (t) => {
  const app = buildServer();
  t.after(async () => {
    await app.close();
  });

  const cp949 = await app.inject({ method: "GET", url: "/v1/real-estate/region-code?q=%B0%AD%B3%B2%B1%B8" });
  assert.equal(cp949.statusCode, 200);
  assert.equal(cp949.json().query, "강남구");
  assert.ok(cp949.json().results.some((entry) => entry.name.includes("강남구")));

  // Mixed CP949 + ASCII and the UTF-8 spelling of the same value agree.
  const mixed = await app.inject({ method: "GET", url: "/v1/real-estate/region-code?q=%B0%AD%B3%B2%B1%B8&limit=5" });
  assert.equal(mixed.statusCode, 200);
  assert.equal(mixed.json().query, "강남구");
  const utf8 = await app.inject({ method: "GET", url: "/v1/real-estate/region-code?q=%EA%B0%95%EB%82%A8%EA%B5%AC" });
  assert.equal(utf8.statusCode, 200);
  assert.equal(utf8.json().query, "강남구");

  // Repeated keys and bytes invalid in both encodings must never surface a 500.
  const repeated = await app.inject({
    method: "GET",
    url: "/v1/real-estate/region-code?q=%B0%AD%B3%B2%B1%B8&q=%EA%B0%95%EB%82%A8%EA%B5%AC"
  });
  assert.equal(repeated.statusCode, 200);
  const loneBytes = await app.inject({ method: "GET", url: "/v1/real-estate/region-code?q=%FF%FE" });
  assert.equal(loneBytes.statusCode, 200);
  assert.deepEqual(loneBytes.json().results, []);
  const malformedEscapes = await app.inject({ method: "GET", url: "/v1/real-estate/region-code?q=%zz" });
  assert.equal(malformedEscapes.statusCode, 200);
});
