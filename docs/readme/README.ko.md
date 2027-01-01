<h1 align="center">Power Timeline</h1>

<p align="center">
  Steam Deck 및 SteamOS 휴대용 기기용 실시간 하드웨어 투시, 배터리 타임라인, 게임별 전력 분석, 컨트롤러 테스트, 충전 제한 및 Home Assistant MQTT 연동 플러그인(<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">기능</a> · <a href="#install">설치</a> · <a href="#notes">참고</a> · <a href="#license">라이선스</a> · <a href="../../CHANGELOG.md">변경 기록</a>
</p>

<p align="center">
  <img src="../qam-en.jpg" alt="Power Timeline 빠른 액세스 메뉴" width="680">
</p>
<p align="center">
  <img src="../hardware-en.jpg" alt="하드웨어 투시" width="49%">
  <img src="../games-en.jpg" alt="게임 기록" width="49%">
</p>

<h2 id="features">기능</h2>

- **빠른 액세스 메뉴**: 인터랙티브 하드웨어 투시(온도·전력·메모리·저장장치·USB-C·Bluetooth·조작부 즉시 확인), Steam 충전 제한 슬라이더, 24시간 곡선, 7개 언어 전환.
- **배터리 타임라인**: 1 / 3 / 7일 배터리 잔량 및 기기 전체 전력 곡선에 게임 활동·전원 전환·절전 구간 표시.
- **하드웨어 투시**: APU 전력 레일 및 4코어 텔레메트리, USB-C 전력 분배, 팬 제어(자동 / 최대 속도), 4종 온도 기록(칩·배터리·Wi-Fi·SSD).
- **게임 기록**: 완충 예상 시간·평균 전력·누적 에너지·최근 플레이 순 정렬, 상세 그래프에서 기기 전체·APU·주변 장치 전력 동시 비교.
- **전원 및 배터리**: 일별 배터리 건강도 기록, 충전 제한, 항해 모드(설정한 상·하한에서 충전 자동 제어, 능동 방전 없음).
- **컨트롤러 테스트**: 내장 및 USB/Bluetooth 컨트롤러의 버튼·스틱·트리거·트랙패드·3D 자이로·진동·LED를 점검하고 종료 시 자동 복원.
- **설정 및 스마트홈**: 선택형 LAN MQTT / Home Assistant 자동 검색, 서명 검증 플러그인 자동 업데이트, 개인정보 보호 진단 QR 내보내기, 항목별 저장 공간 정리, °C/°F·7개 언어 전환 및 오프라인 라이선스.

<h2 id="install">설치</h2>

[Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)가 필요합니다.

1. [최신 릴리스](https://github.com/ZacharyQin/power-timeline/releases/latest)에서 **`power-timeline-<version>.zip`**을 다운로드합니다(`-sources.zip`·`Source code` 제외).
2. **Decky 설정 → 일반**에서 **개발자 모드**를 켭니다.
3. **개발자 → ZIP 파일에서 플러그인 설치**에서 ZIP을 선택합니다.

새 ZIP을 덮어 설치하면 기록이 유지됩니다. 데이터는 기기 내부 `~/homebrew/data/power-timeline/`에 저장됩니다(최근 7일 1초·7~30일 1분·30일 이후 5분 3단계 고밀도 보관, 256 MiB 상한, 삭제 시 유지).

<h2 id="notes">참고</h2>

- 기기 전체 전력과 완충 사용 시간은 배터리 단독 방전 시에만 집계되며, 프로세스별 CPU/GPU 수치는 활동 가중치 추정입니다.
- Rust 백엔드는 센서 읽기 및 팬/충전 제어 용도로만 root 권한을 사용하며, 모드 해제 또는 종료 시 시스템 기본값으로 복원합니다.
- 모든 기록은 기기 내부에만 저장되며, 사용자가 직접 LAN MQTT 브로커를 켜지 않는 한 외부 전송은 없습니다.
- Steam Deck OLED(`Galileo`) 및 LCD(`Jupiter`) 실기 검증을 거쳤으며, ASUS ROG Ally / Ally X, MSI Claw A1M / Claw 8 AI+ 등 SteamOS/Bazzite 휴대용 기기용 투시 모델과 텔레메트리를 지원합니다.

<details>
<summary>소스에서 빌드</summary>

Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1, `bubblewrap` / `dbus-daemon`이 필요합니다.

```sh
python3 -m venv .venv-test && . .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release && pnpm build && pnpm test:unit && pnpm package
```

자세한 테스트 및 검증 절차는 [TESTING.md](../../TESTING.md)를 참고하세요.

</details>

<h2 id="license">라이선스</h2>

[BSD 3-Clause](../../LICENSE) (Copyright © 2026 Zachary). Valve·SteamOS·Decky와 무관한 독립 커뮤니티 플러그인입니다.

<details>
<summary>서드파티 고지 및 소스</summary>

플러그인 내 **설정 → 오픈소스 라이선스**(`dist/notices.json`)에서 오프라인으로 전문을 확인할 수 있습니다. Valve 공개 CAD 기반 도해는 **CC-BY-NC-SA-4.0**([`licenses/`](../../licenses/)). 각 릴리스에 `power-timeline-<version>-sources.zip`과 [재빌드 안내](../../licenses/REBUILD.txt)가 포함됩니다.

</details>
