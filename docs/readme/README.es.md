<h1 align="center">Power Timeline</h1>

<p align="center">
  Hardware Digital Twin en vivo, línea de tiempo de batería, consumo y autonomía por juego y control de carga para Steam Deck (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">Funciones</a> · <a href="#install">Instalar</a> · <a href="#good-to-know">A tener en cuenta</a> · <a href="#license">Licencia</a> · <a href="../../CHANGELOG.md">Cambios</a>
</p>

<p align="center">
  <img src="../qam-menu-es.jpg" alt="Vista previa de Power Timeline en Acceso rápido" width="640"><br>
  <sub>Captura de 0.3.x — la versión 0.4.0 renueva Acceso rápido con el escenario interactivo Hardware Digital Twin, deslizador integrado de límite de carga y selector de idioma por bandera.</sub>
</p>

Power Timeline sigue registrando en segundo plano aunque cierres el menú, para que siempre sepas cuánta capacidad conserva tu batería, en qué se gastó la carga y cuánto dura realmente cada juego con carga completa.

<h2 id="features">Funciones</h2>

### Menú de Acceso rápido (QAM)
- **Hardware Digital Twin en vivo**: Diagrama en corte en tiempo real de tu Steam Deck con temperaturas, animación del ventilador y periféricos conectados. Selecciona cualquier zona —APU, RAM (activa / VRAM / zram), batería, ventilador, Wi-Fi, NVMe SSD, microSD, USB-C / cargador / dock / pantalla externa, Bluetooth o controles— para ver detalles al instante.
- **Controles a mano**: Activa y ajusta el **Límite de carga de Steam** directamente en el deslizador, revisa la curva de las **últimas 24 horas** y cambia de idioma desde el botón de bandera en la esquina inferior izquierda (**B** o **Arriba** lo cierra).

### Pantalla completa (5 páginas para `1280×800`)
- **Línea de tiempo de batería**: Revisa 1, 3 o 7 días de carga y potencia total junto con juegos, cambios de alimentación, suspensión y salto rápido por eventos.
- **Rayos X de hardware**: Corte en vivo, rieles de la APU y telemetría de 4 núcleos, reparto USB-C, control del ventilador (**Automático del sistema** / **Velocidad máxima**) e historial de 4 sensores de temperatura (chip, batería, Wi-Fi, SSD).
- **Historial de juegos**: Ordena por autonomía estimada a carga completa, potencia media, energía total o jugados recientemente. Las métricas principales usan la descarga real del dispositivo completo, mientras la gráfica compara **Sistema**, **APU** y **Periféricos** a la vez.
- **Energía y batería**: Compara capacidad actual frente a la de diseño y consulta la salud diaria de la batería, junto al Límite de carga y el **Modo Vela** (por ejemplo, límite del 80% con delta del 10%: espera a bajar al 70% para volver a cargar hasta el 80%, sin descargar activamente).
- **Ajustes**: Consulta el espacio por categoría y limpia lo que necesites, cambia idioma o °C/°F y lee sin conexión las licencias y la guía **Cómo funcionan los números**.

> **Mando**: En pantalla completa, pulsa **A** en el menú izquierdo para entrar al contenido, **B** para volver al menú y **B** otra vez para regresar al QAM.

<h2 id="install">Instalar</h2>

Requiere [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Descarga **`power-timeline-<version>.zip`** desde la [última versión](https://github.com/ZacharyQin/power-timeline/releases/latest) *(no descargues `-sources.zip` ni `Source code (zip)`)*.
2. En Steam Deck, abre **Ajustes de Decky → General** y activa el **Modo desarrollador**.
3. Ve a **Desarrollador → Instalar plugin desde archivo ZIP** y elige el archivo descargado.

**Actualización y datos**
- Para actualizar, instala el nuevo ZIP encima: tu historial y ajustes se conservan automáticamente.
- Todos los datos se guardan localmente en `~/homebrew/data/power-timeline/`. El historial de energía tiene un límite de 256 MiB y recorta automáticamente los registros más antiguos al llenarse.
- Desinstalar el plugin no borra el historial; puedes limpiar categorías concretas cuando quieras en **Ajustes**.

<h2 id="good-to-know">A tener en cuenta</h2>

- **Potencia y autonomía totales**: Solo se miden durante descarga confirmada con batería. Enchufada se muestran la entrada real y la telemetría sin sustituir el consumo por la potencia de carga.
- **Consumo por juego**: Las cifras de CPU/GPU por proceso son estimaciones ponderadas por actividad; la potencia media y la autonomía de la lista siempre se calculan a partir de la descarga medida del dispositivo completo.
- **Permisos y seguridad**: El backend nativo en Rust se ejecuta como root solo para leer sensores y ajustar ventilador/límite de carga. El Límite de carga se sincroniza con Steam; desactivar el Modo Vela, el ventilador al máximo o desinstalar el plugin restaura los valores del sistema.
- **Privacidad**: Todo se queda en tu Steam Deck; no se envía ningún dato.
- **Modelos**: Probado principalmente en Steam Deck OLED (`Galileo`); el modelo LCD (`Jupiter`) se detecta, aunque sin pruebas completas en hardware físico.
- **Idiomas**: Disponible en inglés, chino simplificado, portugués, español, japonés y coreano; sigue el idioma de Steam hasta que elijas otro.

<details>
<summary>Compilar desde el código fuente</summary>

Requiere Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1 y `bubblewrap` / `dbus-daemon`.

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

Consulta [TESTING.md](../../TESTING.md) para pruebas E2E, cobertura y verificación de fuentes.

</details>

<h2 id="license">Licencia</h2>

Software bajo licencia [BSD 3-Clause](../../LICENSE) (Copyright © 2026 Zachary). Plugin independiente de la comunidad, no afiliado con Valve, SteamOS ni Decky.

<details>
<summary>Atribuciones de terceros y fuentes de reconstrucción</summary>

Abre **Ajustes → Licencias de código abierto** en el plugin para consultar los avisos sin conexión (`dist/notices.json`). Los gráficos de hardware adaptados del CAD público de Valve están bajo **CC-BY-NC-SA-4.0** (ver [`licenses/`](../../licenses/)). Cada lanzamiento incluye `power-timeline-<version>-sources.zip` con [instrucciones de reconstrucción](../../licenses/REBUILD.txt).

</details>
