"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const helperPath = "../scripts/eatpl-search.mjs";

const SAMPLE_PAYLOAD = {
  items: [
    {
      merNm: "카페시나브로(을지트윈타워점)",
      merAddr: "서울 중구 을지로30길 20 지하1층 B112호",
      merTpbuzNm: "카페",
      allSaleRnk: 0.03,
      ccgSaleRnk: 0.23,
      merUrl: "https://web.paybooc.ai/mer/web/profile/bQSyX0QU5duyTaDXVqWW5A",
      srtTime: "0646",
      endTime: "1900"
    }
  ],
  query: {
    location: "서울 중구 을지로30길 20",
    merNm: null,
    merTpbuzNm: "카페"
  },
  attribution: "eat.pl 잇플 · BC카드 결제 데이터 기반",
  upstream: {
    status_code: 200,
    provider: "bccard-eatpl"
  }
};

function makeResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload))
  };
}

test("buildEatplSearchUrl encodes location, merTpbuzNm, and merNm without trailing-slash duplication", async () => {
  const { buildEatplSearchUrl } = await import(helperPath);
  const url = buildEatplSearchUrl({
    location: "서울 중구 을지로30길 20",
    merTpbuzNm: "카페",
    merNm: "시나브로",
    proxyBaseUrl: "https://example-proxy.test///"
  });
  assert.equal(url.origin, "https://example-proxy.test");
  assert.equal(url.pathname, "/v1/bccard-eatpl/search");
  assert.equal(url.searchParams.get("location"), "서울 중구 을지로30길 20");
  assert.equal(url.searchParams.get("merTpbuzNm"), "카페");
  assert.equal(url.searchParams.get("merNm"), "시나브로");
});

test("buildEatplSearchUrl rejects empty search filters", async () => {
  const { buildEatplSearchUrl } = await import(helperPath);
  assert.throws(
    () => buildEatplSearchUrl({ location: "  ", merTpbuzNm: "", merNm: "" }),
    /location|merTpbuzNm|merNm/i
  );
});

test("searchEatplMerchants sends non-curl user-agent and returns parsed JSON payload", async () => {
  const { searchEatplMerchants, USER_AGENT } = await import(helperPath);
  let capturedUrl = null;
  let capturedOptions = null;

  const result = await searchEatplMerchants({
    location: "서울 중구 을지로30길 20",
    merTpbuzNm: "카페",
    fetchImpl: async (url, options) => {
      capturedUrl = String(url);
      capturedOptions = options;
      return makeResponse(200, SAMPLE_PAYLOAD);
    }
  });

  assert.match(capturedUrl, /\/v1\/bccard-eatpl\/search\?/);
  assert.equal(capturedOptions.method, "GET");
  assert.equal(capturedOptions.headers.accept, "application/json");
  assert.equal(capturedOptions.headers["user-agent"], USER_AGENT);
  assert.equal(capturedOptions.headers["user-agent"].toLowerCase().includes("curl"), false);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].merNm, "카페시나브로(을지트윈타워점)");
});

test("searchEatplMerchants throws descriptive error on non-2xx HTTP status", async () => {
  const { searchEatplMerchants } = await import(helperPath);
  await assert.rejects(
    () =>
      searchEatplMerchants({
        location: "서울 종로구",
        fetchImpl: async () => makeResponse(403, { error: "forbidden" })
      }),
    (error) => {
      assert.equal(error.statusCode, 403);
      assert.match(error.message, /403/);
      return true;
    }
  );
});

test("searchEatplMerchants throws on invalid JSON response", async () => {
  const { searchEatplMerchants } = await import(helperPath);
  await assert.rejects(
    () =>
      searchEatplMerchants({
        location: "서울 종로구",
        fetchImpl: async () => makeResponse(200, "<html>not json</html>")
      }),
    /invalid JSON/i
  );
});

test("main parses CLI aliases, prints JSON to stdout, and returns 0", async () => {
  const { main } = await import(helperPath);
  let stdout = "";
  const originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk) => {
    stdout += String(chunk);
    return true;
  };
  try {
    const code = await main(
      ["--address", "서울 중구 을지로30길 20", "--genre", "카페"],
      {
        fetchImpl: async () => makeResponse(200, SAMPLE_PAYLOAD)
      }
    );
    assert.equal(code, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.items[0].merNm, "카페시나브로(을지트윈타워점)");
  } finally {
    process.stdout.write = originalWrite;
  }
});

test("main returns exit code 2 when no filter flags are provided", async () => {
  const { main } = await import(helperPath);
  const originalError = console.error;
  console.error = () => {};
  try {
    const code = await main([], {
      fetchImpl: async () => makeResponse(200, SAMPLE_PAYLOAD)
    });
    assert.equal(code, 2);
  } finally {
    console.error = originalError;
  }
});
