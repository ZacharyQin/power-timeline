<h1 align="center">Power Timeline</h1>

<p align="center">
  Steam Deck용 실시간 하드웨어 투시, 배터리 타임라인, 게임별 소비 전력 및 사용 시간, 충전 제한 제어 플러그인(<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">주요 기능</a> · <a href="#install">설치 및 업데이트</a> · <a href="#good-to-know">알아 두기</a> · <a href="#license">라이선스</a> · <a href="../../CHANGELOG.md">변경 기록</a>
</p>

<p align="center">
  <img src="../qam-menu-ko.jpg" alt="Power Timeline 빠른 액세스 메뉴 미리보기" width="640"><br>
  <sub>이미지는 0.3.x 기준입니다. 0.4.0에서는 인터랙티브 하드웨어 투시 스테이지, 인라인 충전 제한 슬라이더, 접이식 단일 국기 언어 버튼으로 개편되었습니다.</sub>
</p>

메뉴를 닫아도 백그라운드에서 계속 기록하므로 배터리 수명 상태, 전력이 어디에 쓰였는지, 각 게임이 완충 시 실제로 얼마나 가는지 언제든 확인할 수 있습니다.

<h2 id="features">주요 기능</h2>

### 빠른 액세스 메뉴(QAM)
- **실시간 하드웨어 투시**: Steam Deck 내부 온도, 팬 동작, 연결된 주변 기기를 한눈에 보여 줍니다. APU, 메모리(활성 / VRAM / zram), 배터리, 팬, Wi-Fi, NVMe SSD, microSD, USB-C / 충전기 / 독 / 외장 디스플레이, Bluetooth, 본체 조작부 중 원하는 영역을 선택하면 그 자리에서 상세 시트가 열립니다.
- **자주 쓰는 제어 바로 접근**: **Steam 충전 제한** 스위치와 슬라이더를 바로 조절하고 **최근 24시간 배터리 곡선**을 확인하며, 왼쪽 아래 국기 버튼으로 6개 언어를 바로 전환할 수 있습니다(**B** 또는 **위쪽**으로 닫기).

### 전체 화면(Steam Deck `1280×800` 맞춤 5개 페이지)
- **배터리 타임라인**: 최근 1·3·7일 배터리 잔량과 기기 전체 전력을 게임 활동, 전원 전환, 절전 구간과 함께 확인하고 이벤트 선택기로 바로 이동합니다.
- **하드웨어 투시**: 실시간 투시도, APU 전력 레일 및 4코어 텔레메트리, USB-C 전력 분배, 팬 제어(**시스템 자동** / **최대 속도**), 칩·배터리·Wi-Fi·SSD 4종 온도 기록을 한곳에서 봅니다.
- **게임 기록**: 완충 시 예상 사용 시간, 평균 전력, 누적 에너지, 최근 플레이 순으로 정렬합니다. 핵심 지표는 기기 전체 배터리 방전 실측을 기준으로 하며, 상세 그래프에 **기기 전체 / APU / 주변 장치** 전력을 함께 표시합니다.
- **전원 및 배터리**: 현재 완충 용량과 설계 용량 비교, 일별 배터리 건강도 기록과 함께 충전 제한 및 **항해 모드**(예: 상한 80%·차이 10% 설정 시 70%까지 내려간 뒤 80%까지 충전, 능동 방전 없음)를 제공합니다.
- **설정**: 항목별 저장 공간 확인 및 선택 정리, 언어 및 °C/°F 전환, 오프라인 오픈소스 라이선스와 **통계 설명** 페이지를 제공합니다.

> **게임패드 조작**: 전체 화면에서 왼쪽 메뉴에서 **A**를 누르면 오른쪽 본문으로 들어가고, **B**로 왼쪽 메뉴로 돌아오며, **B**를 한 번 더 누르면 QAM으로 바로 복귀합니다.

<h2 id="install">설치 및 업데이트</h2>

먼저 [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)가 설치되어 있어야 합니다.

1. [최신 릴리스](https://github.com/ZacharyQin/power-timeline/releases/latest)에서 **`power-timeline-<version>.zip`**을 다운로드합니다(`-sources.zip`이나 `Source code (zip)`이 아닙니다).
2. Steam Deck에서 **Decky 설정 → 일반**으로 이동해 **개발자 모드**를 켭니다.
3. **개발자 → ZIP 파일에서 플러그인 설치**에서 다운로드한 ZIP을 선택합니다.

**업데이트 및 데이터**
- 새 버전 ZIP을 덮어 설치하면 기존 기록과 설정이 그대로 유지됩니다.
- 모든 데이터는 기기 내부 `~/homebrew/data/power-timeline/`에 저장됩니다. 전력 기록은 256 MiB 상한에 도달하면 가장 오래된 기록부터 자동 정리되어 저장 공간을 가득 채우지 않습니다.
- 플러그인을 삭제해도 기록은 유지되며, **설정**에서 항목별로 언제든 정리할 수 있습니다.

<h2 id="good-to-know">알아 두기</h2>

- **기기 전체 전력 및 사용 시간**: 배터리 단독 방전이 확인된 구간에서만 계산됩니다. 전원 연결 중에는 충전 전력을 기기 소비로 대신하지 않고 실제 입력과 하드웨어 수치를 표시합니다.
- **게임별 전력 분석**: 프로세스별 CPU/GPU 수치는 활동 가중치 기반 추정치이며(화면 등 주변 소비 제외), 목록의 평균 전력과 완충 사용 시간은 항상 기기 전체 배터리 방전 실측을 따릅니다.
- **권한 및 안전**: 네이티브 Rust 백엔드는 센서 읽기와 팬/충전 제어 용도로만 root 권한을 사용합니다. 충전 제한은 Steam 기본 설정과 동기화되며, 항해 모드나 최대 팬 속도를 끄거나 플러그인을 종료하면 시스템 기본값으로 자동 복원됩니다.
- **개인정보**: 모든 기록은 Steam Deck 기기에만 저장되며 외부로 전송되지 않습니다.
- **지원 기종**: 주로 Steam Deck OLED(`Galileo`)에서 실기 검증했습니다. LCD(`Jupiter`)도 인식하지만 모든 시나리오의 실기 검증은 완료되지 않았습니다.
- **언어**: 영어, 중국어 간체, 포르투갈어, 스페인어, 일본어, 한국어를 지원하며 직접 선택하기 전에는 Steam 표시 언어를 따릅니다.

<details>
<summary>소스에서 빌드하기(개발자용)</summary>

Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1 및 Linux `bubblewrap` / `dbus-daemon`이 필요합니다.

```sh
python3 -m venv .venv-test
. .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release
pnpm build
pnpm test:unit
pnpm package
```

전체 E2E 테스트, 커버리지 기준 및 소스 재빌드 검증은 [TESTING.md](../../TESTING.md)를 참고하세요.

</details>

<h2 id="license">라이선스</h2>

소프트웨어는 [BSD 3-Clause](../../LICENSE) 라이선스를 따릅니다(Copyright © 2026 Zachary). Valve, SteamOS 또는 Decky와 무관한 독립 커뮤니티 플러그인입니다.

<details>
<summary>서드파티 고지 및 재빌드 소스</summary>

플러그인 내 **설정 → 오픈소스 라이선스**에서 모든 구성 요소의 출처와 라이선스 전문을 오프라인으로 확인할 수 있습니다(`dist/notices.json` 포함). Valve 공개 CAD를 바탕으로 제작한 하드웨어 도해는 별도의 **CC-BY-NC-SA-4.0** 라이선스가 적용됩니다([`licenses/`](../../licenses/) 참고). 각 릴리스에는 일치하는 `power-timeline-<version>-sources.zip`과 [재빌드 안내](../../licenses/REBUILD.txt)가 함께 제공됩니다.

</details>
