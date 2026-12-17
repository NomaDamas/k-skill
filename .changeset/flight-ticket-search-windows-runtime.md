---
"@nomadamas/k-skill": patch
---

`flight-ticket-search` 런타임 부트스트랩이 Windows에서 동작하도록 고칩니다. venv 인터프리터를 Windows에서는 `Scripts/python.exe`로 찾고, `os.execve` 대신 하위 프로세스로 재실행해 종료 코드를 전달합니다. 또 최신 `primp`가 `fast-flights==2.2`의 `impersonate="chrome_126"`을 거부해 모든 OS에서 검색이 `Invalid impersonate` 오류로 실패하던 문제를 `primp==0.14.0` 고정으로 막고, 버전이 다른 기존 캐시 venv는 자동으로 다시 맞춥니다.
