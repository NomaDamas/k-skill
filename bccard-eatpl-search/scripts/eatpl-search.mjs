#!/usr/bin/env node

import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

export const DEFAULT_PROXY_BASE_URL = "https://k-skill-proxy.nomadamas.org";
export const DEFAULT_TIMEOUT_MS = 20000;
export const USER_AGENT = "k-skill-bccard-eatpl/1.0";

function trimOrEmpty(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

export function buildEatplSearchUrl({
  location = "",
  merTpbuzNm = "",
  merNm = "",
  proxyBaseUrl = DEFAULT_PROXY_BASE_URL
} = {}) {
  const cleanLocation = trimOrEmpty(location);
  const cleanBusinessType = trimOrEmpty(merTpbuzNm);
  const cleanMerchantName = trimOrEmpty(merNm);
  if (!cleanLocation && !cleanBusinessType && !cleanMerchantName) {
    throw new Error("Provide at least one of location, merTpbuzNm, or merNm.");
  }
  const normalizedBase = trimOrEmpty(proxyBaseUrl || DEFAULT_PROXY_BASE_URL).replace(/\/+$/, "");
  const url = new URL(`${normalizedBase}/v1/bccard-eatpl/search`);
  if (cleanLocation) {
    url.searchParams.set("location", cleanLocation);
  }
  if (cleanBusinessType) {
    url.searchParams.set("merTpbuzNm", cleanBusinessType);
  }
  if (cleanMerchantName) {
    url.searchParams.set("merNm", cleanMerchantName);
  }
  return url;
}

export async function searchEatplMerchants({
  location = "",
  merTpbuzNm = "",
  merNm = "",
  proxyBaseUrl = DEFAULT_PROXY_BASE_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch
} = {}) {
  const url = buildEatplSearchUrl({ location, merTpbuzNm, merNm, proxyBaseUrl });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": USER_AGENT
      },
      signal: controller.signal,
      redirect: "follow"
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`eat.pl proxy search failed with HTTP ${response.status}`);
    error.statusCode = response.status;
    error.bodySnippet = text.slice(0, 200);
    throw error;
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error("eat.pl proxy returned invalid JSON.");
  }
}

function printUsage() {
  console.error(
    "usage: eatpl-search.mjs [--location <주소>] [--mer-tpbuz-nm <업종>] [--mer-nm <가맹점명>] " +
      "[--proxy-base-url <url>] [--timeout-ms <ms>]"
  );
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        location: { type: "string", default: "" },
        address: { type: "string", default: "" },
        "mer-tpbuz-nm": { type: "string", default: "" },
        genre: { type: "string", default: "" },
        "business-type": { type: "string", default: "" },
        "mer-nm": { type: "string", default: "" },
        "merchant-name": { type: "string", default: "" },
        "proxy-base-url": {
          type: "string",
          default: process.env.KSKILL_PROXY_BASE_URL || DEFAULT_PROXY_BASE_URL
        },
        "timeout-ms": { type: "string", default: String(DEFAULT_TIMEOUT_MS) },
        help: { type: "boolean", default: false }
      }
    });
  } catch {
    printUsage();
    return 2;
  }

  if (args.values.help) {
    printUsage();
    return 0;
  }

  const location = args.values.location || args.values.address;
  const merTpbuzNm = args.values["mer-tpbuz-nm"] || args.values.genre || args.values["business-type"];
  const merNm = args.values["mer-nm"] || args.values["merchant-name"];

  if (!trimOrEmpty(location) && !trimOrEmpty(merTpbuzNm) && !trimOrEmpty(merNm)) {
    printUsage();
    return 2;
  }

  const parsedTimeout = Number.parseInt(args.values["timeout-ms"], 10);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_MS;

  try {
    const result = await searchEatplMerchants({
      location,
      merTpbuzNm,
      merNm,
      proxyBaseUrl: args.values["proxy-base-url"],
      timeoutMs,
      fetchImpl: deps.fetchImpl || fetch
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => {
    process.exitCode = code;
  });
}
