# S&R Lab 영상 제작 현황 대시보드

진료실 미니PC의 영상 제작 큐(`Pickle_Shorts_Queue`)를 읽어 **지금 어떤 영상이 어느 단계에 있고, 얼마나 남았는지** 한눈에 보여 주는 화면입니다.

- 라이브: https://beanalogue-kwon.github.io/snr-video-status/
- 백엔드: Google Apps Script 웹앱 `SNR_Video_Status_API` (`beanalogue@gmail.com`)
- 프론트엔드: 이 저장소의 `index.html` (GitHub Pages, 인증 후 30초 자동 새로고침)

## 구성

```
index.html   화면 (단일 파일, 빌드 없음). 상단 API_URL 상수에 웹앱 URL을 넣습니다.
Code.gs      Apps Script 백엔드 코드 (doGet -> handleGet_ 로 위임)
Auth.gs      Apps Script 4자리 PIN 인증 모듈 (PropertiesService 저장)
```

## 잠금 (4자리 PIN)

- 첫 접속: 4자리 PIN을 두 번 입력해 **본인이 직접 등록**합니다.
- 이후 접속: 4자리 PIN 입력으로 해제. 해제 상태는 그 기기 브라우저(localStorage 토큰)에 120일 유지됩니다.
- 해제 후 우측 상단 `⚙` 에서 **PIN 변경**, 같은 화면에서 **이 기기 잠금**이 가능합니다.
- PIN은 `Auth.gs`의 `ScriptProperties`에 SHA-256 해시 + 랜덤 salt로만 저장되고, `index.html`·저장소에는 번호가 들어가지 않습니다.
- 토큰이 없는 API 호출은 `{"ok":false,"error":"locked"}` 만 돌려주며 영상 제목·링크는 내려주지 않습니다. 5회 연속 실패하면 5분 잠깁니다.

### PIN을 잊었을 때 (재설정)

Apps Script 편집기 → 프로젝트 설정 → 스크립트 속성에서 `PIN_HASH`, `PIN_SALT` 를 삭제하면 다음 접속에서 새 PIN을 등록할 수 있습니다. (`TOK_` 로 시작하는 속성을 함께 지우면 기존 기기 토큰도 모두 무효가 됩니다.)

## 백엔드가 읽는 것

| 원천 | 쓰임 |
|---|---|
| `Pickle_Shorts_Queue/input` | 대기 중 작업 (큐 투입 시각, 대본 JSON의 음성 길이) |
| `Pickle_Shorts_Queue/processed` | 미니PC가 꺼내 간 작업 (더빙 중) |
| `Pickle_Shorts_Queue/output` | `_done.json`·`_dubbed.mp4` → 완료 |
| `Pickle_Shorts_Queue/pipeline_status.json` | 있으면 제목·단계·링크를 우선 반영 (선택) |
| `SNR_Publications_DB > Publications` | 논문 쇼츠 제목·유튜브 링크 매칭 |

예상 남은 시간은 실측값으로 계산합니다: **90초 + 음성 길이 × 1.5** (12컷·4분 47초 음성 기준 약 9분).

## 배포 / 수정

1. `Code.gs`·`Auth.gs`를 Apps Script 편집기에 반영하고 **배포 → 배포 관리 → 수정 → 새 버전**
2. `index.html`을 이 저장소에 커밋 → GitHub Pages 자동 갱신

## API

| 호출 | 응답 |
|---|---|
| `?action=auth` | `{ ok, pin_set, locked_until }` |
| `?action=setup&pin=####` | 최초 1회 PIN 등록 → `{ ok, token }` |
| `?action=verify&pin=####` | `{ ok, token }` (실패 시 `wrong_pin`/`cooldown`) |
| `?action=change&token=..&pin=..&newpin=..` | PIN 변경 |
| `?token=..&refresh=1` | 대시보드 데이터 (토큰 없으면 `locked`) |

## 접근 범위

웹앱은 "모든 사용자" 공개이지만 PIN 토큰 없이는 데이터를 내려 주지 않습니다.
드라이브 폴더 자체는 공개되지 않습니다(파일 링크는 소유 계정 권한을 따릅니다).
