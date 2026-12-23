# MCP 관리 API 규격 (`mcp-manage/1`)

직접 만든 MCP 서버를 AI-CLI 화면에서 업데이트·재시작하고 관리 화면으로 이동하기 위한
규격이다. MCP 표준이 아니라 우리가 정한 것이다. MCP 서버가 아래 HTTP 주소 세 개를 갖추면
AI-CLI 에 따로 등록하지 않아도 설정 > 에이전트 > MCP 서버 카드에 단추가 생기고, 새 버전은
사이드바에도 뜬다.

## 대상

- `http`·`sse` 로 등록된 서버. stdio 서버는 주소가 없어 대상이 아니다.
- 주소가 이 컴퓨터(`127.0.0.1`, `localhost`)나 사설망(`10.*`, `172.16~31.*`, `192.168.*`,
  `*.local`)인 서버. 외부 서버에는 요청을 보내지 않는다.
- 주소는 MCP 주소의 앞부분(origin)에 붙는다. MCP 가 `http://127.0.0.1:20006/mcp` 면
  `http://127.0.0.1:20006/manage/status` 다.

## 1. `GET /manage/status`

```json
{
  "protocol": "mcp-manage/1",
  "description": "등록한 리눅스 서버에 SSH 명령을 실행하고 파일을 주고받습니다",
  "version": "0.1.0",
  "latest": "0.2.0",
  "startedAt": "2026-12-16T07:29:00+09:00",
  "adminUrl": "/ui/",
  "pages": [{ "label": "AI 그림", "url": "http://127.0.0.1:20030/" }],
  "proxyable": true,
  "actions": ["update", "restart"],
  "state": "idle",
  "step": null,
  "error": null,
  "restartRequired": false
}
```

| 칸 | 필수 | 뜻 |
|---|---|---|
| `protocol` | 예 | 항상 `"mcp-manage/1"`. 다르면 지원하지 않는 서버로 본다 |
| `version` | 예 | 지금 **돌고 있는** 버전. `0.1.0+91bedf9` 처럼 커밋을 붙여도 된다. 크기는 비교하지 않고 `latest` 와 같은지만 본다 |
| `description` | 아니오 | 무엇을 하는 서버인지 한 줄(200자까지). 사용자가 AI-CLI 에 직접 적은 설명이 있으면 그것을 보인다 |
| `latest` | 아니오 | 설치할 수 있는 새 버전. 없으면 `null` |
| `startedAt` | `restart` 를 지원하면 예 | 프로세스가 뜬 시각. 재시작할 때마다 달라야 한다. 이 값이 바뀌면 재시작이 끝난 것으로 본다 |
| `adminUrl` | 아니오 | 관리 화면. `/ui/` 처럼 상대 주소도, `http(s)://` 전체 주소도 된다 |
| `proxyable` | 아니오 | `true` 면 관리 화면과 `pages` 를 ai-cli 를 거쳐(`/mcp-page`) 연다. 아래 "관리 화면 열기" 대로 접두사 아래에서 동작해야 한다. 없으면 주소를 그대로 연다 |
| `pages` | 아니오 | 카드에 단추로 더 달 페이지. `[{ "label": "이름", "url": "주소" }]`, 8개까지. `label` 이 없거나 주소가 이 컴퓨터·사설망이 아니면 뺀다 |
| `actions` | 예 | 지원하는 작업. 없는 것은 단추가 나오지 않는다. 관리 화면만 있으면 `[]` |
| `state` | 예 | `idle`, `updating`, `restarting`, `failed` |
| `step` | 아니오 | `updating` 일 때 화면에 그대로 보일 단계 이름 |
| `error` | 아니오 | `failed` 일 때 화면에 그대로 보일 이유 |
| `updateUnavailable` | 아니오 | 지금 업데이트할 수 없는 이유. `actions` 에서 `update` 를 뺄 때 함께 보내면 화면에 보인다 |
| `notice` | 아니오 | 업데이트·재시작 중에 스스로 푼 일. 예: `커밋하지 않은 변경 2개를 stash@{0} (mcp-manage 자동 보관 12-23 15:00)에 보관했습니다` |
| `restartRequired` | 아니오 | 업데이트를 마쳤고 재시작해야 적용되면 `true` |

3초 안에 답해야 한다. 새 버전 확인(git fetch, 패키지 저장소 조회)은 여기서 하지 말고,
따로 주기적으로 확인해 둔 값을 돌려준다. AI-CLI 는 평소 5분, 작업 중에는 2초마다 묻는다.

## 2. `POST /manage/update`

업데이트를 **시작만 하고** 바로 `202` 로 답한다. 진행은 `status` 의 `state`·`step` 으로 알린다.

- 성공하면 `state: "idle"`, `restartRequired: true`. 스스로 재시작까지 해도 된다.
- 컨테이너를 바꾸느라 잠깐 답하지 못해도 된다. `updating` 이던 서버는 5분 동안 응답이 없어도
  업데이트 중으로 보인다. 되돌리는 시간까지 그 안에 끝나야 한다.
- 실패하면 원래 버전으로 되돌리고 `state: "failed"`, `error: "이유"`.
- 업데이트가 끝나면 **사람이 터미널에서 할 일이 남지 않아야 한다.** 업데이트 도우미, 자동 실행
  설정처럼 함께 바뀐 것은 스스로 다시 읽거나 다시 켠다. "이 명령을 직접 실행하세요"로 끝내지 않는다.

### 업데이트가 막히지 않게 (충돌 처리)

저장소가 깨끗하지 않다는 이유로 업데이트를 거절하지 않는다. 아래 순서로 **스스로 풀고**, 무엇을
했는지 `notice` 로 알린다. 무엇도 지우지 않는다 — 치운 것은 언제든 되찾을 수 있게 남긴다.

1. **만들어지는 파일만 바뀐 경우** (`package-lock.json`, `Cargo.lock`, `uv.lock`, 빌드 산출물,
   `npx update-browserslist-db` 가 고친 것 등): 원래대로 되돌리고 진행한다.
2. **커밋하지 않은 변경이 있는 경우**: `git stash push -u -m "mcp-manage 자동 보관 <시각>"` 으로
   치우고 업데이트한 뒤 `git stash pop` 을 시도한다.
   - 충돌 없이 다시 얹히면 끝이다.
   - 충돌하면 `git reset --hard` 로 새 버전에 맞춘다. 보관한 변경은 stash 에 그대로 남는다.
     `notice` 에 stash 이름을 적는다.
3. **올리지 않은 로컬 커밋이 있는 경우**: 새 버전 위로 `git rebase` 를 시도한다.
   - 충돌하면 `git rebase --abort` 하고, 지금 상태를 `mcp-manage/backup-<시각>` 브랜치로 남긴 뒤
     원격 버전으로 맞춘다. `notice` 에 브랜치 이름을 적는다.
4. **원격 이력이 바뀐 경우** (강제 푸시 등): 3 과 같이 백업 브랜치를 남기고 원격 버전으로 맞춘다.
5. 그래도 풀 수 없는 경우만 (디스크 부족, 원격에 닿지 않음, 권한 없음 등) `failed` 와 이유를 남긴다.

`updateUnavailable` 은 이런 경우에 쓰지 않는다. 업데이트 도우미가 꺼져 있는 것처럼 화면에서
누를 수 없는 이유가 있을 때만 쓴다.

`notice` 는 다음 업데이트나 재시작이 성공할 때까지 남겨 둔다. 화면에 그대로 보인다.

## 3. `POST /manage/restart`

`202` 를 **먼저 보낸 뒤** 재시작한다. launchd 처럼 꺼지면 다시 켜 주는 것이 있으면 스스로
종료하면 되고, 없으면 자신과 떨어진 프로세스로 재시작 스크립트를 돌린다.

**소스가 바뀌었으면 빌드부터 한다.** `git pull` 등으로 코드를 직접 받은 뒤 재시작을 누르면
새 코드가 떠야 한다. 지금 도는 빌드(산출물·이미지)가 만들어진 뒤로 소스가 바뀌었는지는
서버가 스스로 판단한다 (커밋 해시 비교, 파일 시각 비교 등). 빌드할 것이 없으면 바로 재시작한다.

1. 빌드는 **지금 프로세스를 끄기 전에**, 예전 산출물과 다른 자리에 한다
   (`dist.next/`, 새 이미지 태그 등). 빌드하는 동안 지금 프로세스는 계속 답하며
   `state: "restarting"`, `step: "빌드 중"` 을 알린다.
2. 빌드가 성공하면 새 산출물로 바꿔 끼우고 재시작한다. 새 `startedAt` 으로 답하면 끝이다.
3. 빌드가 실패하거나, 새 산출물로 띄웠는데 뜨지 못하면 **예전 산출물로 띄운다**.
   그리고 `state: "failed"`, `error: "빌드 실패: 이유"` 를 남긴다. 예전 버전으로 계속 쓸 수
   있어야 한다. 다음 재시작이나 업데이트가 성공하면 `failed` 를 지운다.

AI-CLI 는 재시작을 누른 뒤 5분 동안은 응답이 없어도 "재시작 중"으로 본다. 빌드와 되돌리기가
그 안에 끝나야 한다. 그 사이 서버가 `failed` 로 답하면 바로 실패로 보인다.

## 거절할 때

인증 키가 없거나 틀리면 `401`, 보안 조건에 어긋나면 `403`, 그 밖에는 `4xx`·`5xx` 와 `{ "error": "사람이 읽을 이유" }`. 이유는 화면에 그대로 보인다. 이미 작업
중이면 `409`.

## 보안

POST 두 개는 실제로 프로그램을 바꾸고 끈다. 로컬 주소여도 **아무 웹사이트나 브라우저로
`127.0.0.1` 에 요청을 보낼 수 있으므로** 다음을 지킨다.

1. `X-MCP-Manage: 1` 헤더가 없으면 `403`. AI-CLI 는 항상 붙인다. 다른 사이트는 CORS 허락
   없이 이 헤더를 붙일 수 없다. `/manage/*` 에는 CORS 허용 헤더를 달지 않는다.
2. `Host` 헤더가 자기 주소(`127.0.0.1:포트`, `localhost:포트`)가 아니면 `403`.
3. MCP 에 인증 키가 있으면 여기서도 같은 키를 검사한다. AI-CLI 는 MCP 설정에 적힌 헤더를
   그대로 보낸다.
4. 요청 본문에서 버전·명령·주소를 받지 않는다. 무엇을 설치할지는 서버가 스스로 정한다.

## 예시 (FastAPI)

```python
import os, subprocess, sys
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, Header, HTTPException, Request

STARTED_AT = datetime.now(timezone.utc).isoformat()
ALLOWED_HOSTS = {"127.0.0.1:20006", "localhost:20006"}
job = {"state": "idle", "step": None, "error": None, "restartRequired": False}

def guard(request: Request, x_mcp_manage: str | None = Header(None)):
    if x_mcp_manage != "1" or request.headers.get("host") not in ALLOWED_HOSTS:
        raise HTTPException(403)
    # MCP 에 인증 키가 있으면 여기서 함께 검사한다.

router = APIRouter(prefix="/manage", dependencies=[Depends(guard)])

@router.get("/status")
def status():
    return {"protocol": "mcp-manage/1", "version": VERSION, "latest": cached_latest(),
            "startedAt": STARTED_AT, "adminUrl": "/ui/", "actions": ["update", "restart"], **job}

@router.post("/restart", status_code=202)
def restart():
    # 자신과 떨어진 프로세스라야 이 서버가 꺼진 뒤에도 끝까지 간다.
    subprocess.Popen(["/bin/sh", "-c", "sleep 1; exec ./run.sh restart"], start_new_session=True)
    return {"ok": True}
```

FastAPI 의 `HTTPException` 은 이유를 `detail` 에 담는다. 화면에 이유를 보이려면
`JSONResponse({"error": "..."}, status_code=409)` 로 답한다.

## 관리 화면 열기 (`/mcp-page`)

`proxyable: true` 를 밝힌 서버는 카드의 단추가 `adminUrl`·`pages` 주소를 직접 열지 않고 ai-cli 를
거쳐 연다. 터널로 밖에서 들어와도 이 맥 안의 페이지가 열린다. 밝히지 않은 서버는 주소를
그대로 열므로, 밖에서는 열리지 않는다.

- 경로: `/mcp-page/<열쇠>/<나머지 경로>`. 열쇠는 페이지 origin 의 SHA-256 앞 12자리다.
  `adminUrl`·`pages` 로 알려 준 origin 만 넘기고, 그 밖의 주소는 404 다.
- 로그인: 설정의 MCP 목록을 읽을 때 `aicli_mcp_page` 쿠키(`Path=/mcp-page`, `HttpOnly`,
  `SameSite=Strict`, 12시간)를 준다. 이 쿠키로는 API 를 부를 수 없다.
- ai-cli 의 `Authorization` 과 `aicli_mcp_page` 쿠키는 넘기지 않는다. 본문은 쌓지 않고 흘려 보낸다.
- 위로 보내는 헤더:
  - `Host`: 대상 주소(`127.0.0.1:포트`)
  - `X-Forwarded-Proto`·`X-Forwarded-Host`: 브라우저가 연 ai-cli 주소
  - `X-Forwarded-Prefix`: `/mcp-page/<열쇠>`
  - `X-Forwarded-For`
  - `Origin`: 브라우저가 붙인 값이 ai-cli 주소이면 대상 origin 으로 바꾼다.
- 응답:
  - `Set-Cookie` 의 `Path` 는 접두사 아래로 바꾸고 `Domain` 은 뺀다.
  - 자기 주소로 가는 `Location` 은 접두사를 붙인다.
- 페이지가 할 일:
  - `/api/…` 같은 절대 경로 대신 상대 경로를 쓰거나 `X-Forwarded-Prefix` 를 앞에 붙인다.
  - WebSocket 은 아직 넘기지 않는다.
- 페이지는 ai-cli 와 같은 출처에서 열린다. 그래서 직접 만든 믿을 수 있는 서버의 페이지만 단다.
