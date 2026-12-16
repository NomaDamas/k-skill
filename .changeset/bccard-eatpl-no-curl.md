---
"@nomadamas/k-skill": patch
---

Replace curl invocation in `bccard-eatpl-search` skill instructions with a bundled Node.js `fetch` helper (`scripts/eatpl-search.mjs`) using a dedicated non-curl User-Agent.
