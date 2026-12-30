<h1 align="center">Power Timeline</h1>

<p align="center">
  Rayos X de hardware en vivo, línea de tiempo de batería, consumo por juego, probador de mandos, control de carga y telemetría MQTT/Home Assistant para Steam Deck y portátiles SteamOS (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">Funciones</a> · <a href="#install">Instalar</a> · <a href="#notes">Notas</a> · <a href="#license">Licencia</a> · <a href="../../CHANGELOG.md">Cambios</a>
</p>

<p align="center">
  <img src="../qam-en.jpg" alt="Power Timeline Acceso rápido" width="680">
</p>
<p align="center">
  <img src="../hardware-en.jpg" alt="Rayos X de hardware" width="49%">
  <img src="../games-en.jpg" alt="Historial de juegos" width="49%">
</p>

<h2 id="features">Funciones</h2>

- **Acceso rápido**: Corte de hardware interactivo (temperaturas, potencia, memoria, almacenamiento, USB-C, Bluetooth y controles al instante), deslizador de límite de carga de Steam, curva de 24 horas y selector de 7 idiomas.
- **Línea de tiempo de batería**: Curvas de 1 / 3 / 7 días de carga y potencia total con juegos, cambios de alimentación y suspensión.
- **Rayos X de hardware**: Rieles de la APU y 4 núcleos en vivo, reparto USB-C, control del ventilador (Automático / Máximo) e historial de 4 sensores de temperatura (chip, batería, Wi-Fi, SSD).
- **Historial de juegos**: Ordena por autonomía estimada, potencia media, energía total o jugados recientemente; gráfica combinada de Sistema, APU y Periféricos.
- **Energía y batería**: Historial diario de salud de la batería, Límite de carga y Modo Vela (inicia/detiene la carga dentro del rango elegido sin descargar activamente).
- **Prueba de mandos**: Probador integrado para controles internos y USB/Bluetooth (sticks, gatillos, trackpads, giroscopio 3D, vibración y LEDs) con restauración automática.
- **Ajustes y Hogar Inteligente**: MQTT en red local / Home Assistant opcional, actualizador firmado en el plugin, exportación QR de diagnóstico privado, limpieza por categoría, °C/°F y licencias sin conexión.

<h2 id="install">Instalar</h2>

Requiere [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Descarga **`power-timeline-<version>.zip`** desde la [última versión](https://github.com/ZacharyQin/power-timeline/releases/latest) *(no `-sources.zip` ni `Source code`)*.
2. Activa el **Modo desarrollador** en **Ajustes de Decky → General**.
3. Ve a **Desarrollador → Instalar plugin desde archivo ZIP** y selecciona el ZIP.

Instala un ZIP más reciente encima para actualizar sin perder datos. Todo se guarda localmente en `~/homebrew/data/power-timeline/` (historial denso en 3 niveles: 1s por 7 días, 1m de 7–30 días y 5m tras 30 días dentro de 256 MiB, conservado al desinstalar).

<h2 id="notes">Notas</h2>

- La potencia total y la autonomía se miden solo durante descarga confirmada con batería; las cifras de CPU/GPU por proceso son estimaciones.
- El backend Rust se ejecuta como root solo para leer sensores y controlar ventilador/límite de carga; desactivar un modo o el plugin restaura los valores del sistema.
- Todos los registros permanecen en tu dispositivo (nada se envía salvo que actives tu propio broker MQTT local).
- Probado en Steam Deck OLED (`Galileo`) y LCD (`Jupiter`), con modelos Rayos X y telemetría adaptados para ASUS ROG Ally / Ally X, MSI Claw A1M / Claw 8 AI+ y otros portátiles SteamOS/Bazzite.

<details>
<summary>Compilar desde el código fuente</summary>

Requiere Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1 y `bubblewrap` / `dbus-daemon`.

```sh
python3 -m venv .venv-test && . .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release && pnpm build && pnpm test:unit && pnpm package
```

Ver [TESTING.md](../../TESTING.md) para pruebas E2E, cobertura y verificación de fuentes.

</details>

<h2 id="license">Licencia</h2>

[BSD 3-Clause](../../LICENSE) (Copyright © 2026 Zachary). Plugin comunitario independiente, no afiliado con Valve, SteamOS ni Decky.

<details>
<summary>Atribuciones de terceros y fuentes</summary>

Avisos completos sin conexión en **Ajustes → Licencias de código abierto** (`dist/notices.json`). Los gráficos adaptados del CAD público de Valve siguen **CC-BY-NC-SA-4.0** ([`licenses/`](../../licenses/)). Cada versión incluye `power-timeline-<version>-sources.zip` ([instrucciones](../../licenses/REBUILD.txt)).

</details>
