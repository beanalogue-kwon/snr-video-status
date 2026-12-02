# S&R Lab 영상 제작 현황 대시보드

진료실 미니PC의 영상 제작 큐(`Pickle_Shorts_Queue`)를 읽어 **지금 어떤 영상이 어느 단계에 있고, 얼마나 남았는지** 한눈에 보여 주는 화면입니다.

- 라이브: https://beanalogue-kwon.github.io/snr-video-status/
- 백엔드: Google Apps Script 웹앱 `SNR_Video_Status_API`
- 프론트엔드: 이 저장소의 `index.html` (GitHub Pages, 30초 자동 새로고침)

## 구성

- `index.html` : 화면 (단일 파일, 빌드 없음). 상단 `API_URL`에 웹앱 URL이 들어 있습니다.
- `Code.gs` : Apps Script 백엔드 코드 (`doGet` -> JSON / JSONP)

## 백엔드가 읽는 것

| 원천 | 쓰임 |
|---|---|
| `Pickle_Shorts_Queue/input` | 대기 중 작업 (큐 투입 시각, 대본 JSON의 음성 길이) |
| `Pickle_Shorts_Queue/processed` | 미니PC가 꺼내 간 작업 (더빙 중) |
| `Pickle_Shorts_Queue/output` | `_done.json` / `_dubbed.mp4` -> 완료 |
| `Pickle_Shorts_Queue/pipeline_status.json` | 있으면 제목·단계·링크를 우선 반영 (선택) |
| `SNR_Publications_DB > Publications` | 논문 쇼츠 제목·유튜브 링크 매칭 |

예상 남은 시간은 실측값으로 계산합니다: **90초 + 음성 길이 x 1.5** (12컷·4분 47초 음성 기준 약 9분).

## 배포 / 수정

1. `Code.gs`를 Apps Script 편집기에 붙여 넣고 **배포 -> 새 배포 -> 웹앱** (실행 계정: 나, 액세스: 모든 사용자).
2. 배포 URL을 `index.html`의 `API_URL`에 넣고 커밋하면 GitHub Pages가 자동 갱신됩니다.

## 접근 범위

웹앱은 "모든 사용자" 공개이며 영상 제목·단계·드라이브/유튜브 링크만 내려 줍니다.
드라이브 폴더 자체는 공개되지 않습니다(파일 링크는 소유 계정 권한을 따릅니다).
