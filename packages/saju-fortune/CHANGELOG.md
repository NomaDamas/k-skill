# saju-fortune

## 0.2.1

### Patch Changes

- c5455fc: `get_dae_un`이 양남음녀는 순행, 음남양녀는 역행하도록 고칩니다. 이전에는 성별과 연간 음양에 관계없이 항상 순행해서, 예를 들어 1984년(甲子) 여성의 대운이 戊辰·丁卯·丙寅 대신 庚午·辛未·壬申으로 나왔습니다.
- 7bad0ae: 1월 1~5일(소한 이전) 출생의 월주를 丑월이 아닌 직전 子월로 계산합니다. 이전에는 1월 날짜가 모두 丑월로 떨어져 예를 들어 2000-01-01이 丙子월 대신 丁丑월로 나왔습니다.
- 768dbf9: Advance the day pillar (and derived hour stem) by one day for births during the late midnight hour (23:00–23:59) so 23:00–23:59 matches the following day's 자시 (00:00–00:59).

## 0.2.0

### Minor Changes

- 8209b32: Add the saju-fortune package and skill for interview-style Korean four-pillars fortune readings without serving an MCP server.
