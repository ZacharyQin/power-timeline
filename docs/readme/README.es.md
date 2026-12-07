<h1 align="center">Power Timeline</h1>

> “¿La batería de mi Steam Deck ha perdido capacidad? ¿Cuánta energía puede almacenar ahora con una carga completa?”
>
> “¿En qué se ha gastado la batería? ¿Cuánto se gastó al dejar la Steam Deck sin usar y cuánto al jugar?”

Power Timeline es un plugin de Decky para Steam Deck. Permite comparar la capacidad de carga completa de la batería con su capacidad de diseño y reúne el nivel de batería, la actividad de los juegos y los periodos de suspensión en una misma línea temporal. Mira cuánta energía puede almacenar ahora la batería y vuelve atrás para ver cuándo se gastó la carga. Cerrar la página no detiene el registro.

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#what">Qué ves</a> · <a href="#install">Instalar</a> · <a href="#try-it">Primer uso</a> · <a href="#limits">Ten en cuenta</a> · <a href="#language">Idioma</a> · <a href="../../CHANGELOG.md">Cambios</a>
</p>
<p align="center">
  <img src="../qam-menu-es.jpg" alt="Power Timeline en el menú de acceso rápido: batería, flujo de energía pequeño, límite de carga de Steam y últimas 24 horas" width="640">
</p>

Vista previa del menú de acceso rápido (captura de 0.3.x; 0.4.0 introduce el escenario interactivo Hardware Digital Twin, el deslizador integrado de límite de carga y el selector compacto de idioma por bandera).

<h2 id="what">Qué ves</h2>

**Hardware Digital Twin interactivo en el menú de acceso rápido (QAM)**

Abre **Power Timeline** en el acceso rápido para inspeccionar un diagrama en corte en vivo de tu Steam Deck con mapa térmico y animación del ventilador. Selecciona cualquier zona —APU, memoria (activa / VRAM / zram), batería, ventilador, Wi-Fi, NVMe SSD, microSD, USB-C / cargador / dock / pantalla externa, Bluetooth y controles— para abrir la ficha de detalles sin salir del QAM.

Debajo del escenario, el QAM muestra el estado de batería, un interruptor y deslizador integrado para el **Límite de carga de Steam**, la **curva de batería de 24 horas** y una barra inferior compacta (**bandera de idioma**, **Línea de tiempo**, **Historial de juegos**, **Ajustes**).

**Cinco páginas completas adaptadas a Steam Deck (`1280×800`)**

- **Línea de tiempo de batería**: Revisa 1, 3 o 7 días de nivel de batería y potencia total junto con actividad de juegos, cambios de alimentación, suspensión y selector de eventos.
- **Rayos X de hardware**: Reúne el corte en vivo, rieles de la APU y telemetría de cuatro núcleos, reparto de potencia USB-C, control del ventilador (**Automático del sistema** / **Velocidad máxima**) e historial de 4 sensores de temperatura (chip, batería, Wi-Fi, SSD) en 1 h, 1 d, 3 d o 7 d.
- **Historial de juegos**: Biblioteca compacta ordenable por autonomía estimada a carga completa, potencia media efectiva, energía acumulada o jugados recientemente, basada en la descarga medida del dispositivo completo y mostrando juntos **Sistema**, **APU** y **Periféricos** en la gráfica.
- **Energía y batería**: Capacidad actual, capacidad de diseño, **historial diario de salud de la batería** (`battery-health.sqlite3`), Límite de carga y **Modo Vela** (rango de histéresis superior/inferior; desactivado por defecto, sin descarga activa).
- **Ajustes**: Uso de almacenamiento por categoría con limpieza selectiva, idioma, °C/°F, **Licencias de código abierto** sin conexión y la guía **Cómo funcionan los números**.

<h2 id="install">Instalar</h2>

### Instala Decky antes

Si Decky no está instalado, sigue las instrucciones oficiales de [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation). Las mismas instrucciones están en la [wiki](https://wiki.deckbrew.xyz/en/user-guide/install).

### Descarga el paquete

Abre la [última release](https://github.com/ZacharyQin/power-timeline/releases/latest). Descarga `power-timeline-<version>.zip` para instalar. El archivo separado `power-timeline-<version>-sources.zip` sirve para recompilar. No descargues Source code (zip). Ese archivo es el código fuente, y Decky no puede instalarlo.

Si descargaste el ZIP en otro ordenador, cópialo a la Steam Deck.

### Instálalo en Decky

Los nombres de abajo son los de la interfaz de Decky en español. Este plugin no está en la tienda, así que se instala desde un ZIP.

1. Pulsa el botón de acceso rápido, abre el menú y ve al icono del enchufe. El título debe decir Decky. Si ya estás dentro de un plugin, pulsa la flecha a la izquierda del título hasta que diga Decky.
2. Elige el engranaje. La indicación es «Abrir los ajustes de Decky».
3. Abre General. En Otros, activa Modo desarrollador.
4. Desarrollador aparece entonces en la lista de la izquierda. Ábrelo.
5. En Plugins de terceros, busca Instalar plugin desde archivo ZIP y elige Navegar.
6. El cuadro dice que el equipo de Decky no ha revisado este plugin. La primera vez, espera unos 5 segundos antes de poder continuar.
7. Elige `power-timeline-<version>.zip`.

Cuando esté instalado, vuelve a la lista bajo el icono del enchufe y abre **Power Timeline**.

El servicio se ejecuta como root para leer el hardware. No cambia por su cuenta la política de energía del sistema, ni modifica los demás plugins.

### Actualizar y desinstalar

Para actualizar, descarga el ZIP `power-timeline-` nuevo en la misma página de la última release e instálalo otra vez con los pasos de arriba.

La desinstalación se hace en Plugins, dentro de los ajustes de Decky. Desinstalar no borra el historial. El historial suele estar en `~/homebrew/data/power-timeline/`. Para borrar también el historial, puedes borrar esa carpeta de datos.

El historial usa columnas numéricas nativas de SQLite, un diccionario de texto y tablas relacionales de errores y motivos, en lugar de JSON por muestra. Al actualizar una base JSON antigua, se valida una base nueva separada y se conserva una copia completa `timeline.pre-typed-*.sqlite3` antes del cambio atómico, sin reducir la precisión. Desde 0.3.3, la base activa tiene un límite de 256 MiB: al llenarse elimina el lote más antiguo por orden de registro y sus datos relacionados, reutiliza las páginas libres y sigue grabando. Las sesiones recortadas se indican como parciales y solo suman los intervalos conservados; se conserva la última muestra. Las copias de seguridad no se borran automáticamente; estas y los diarios de transacciones ocupan espacio adicional. Antes de volver a una versión antigua, detén el plugin y restaura también la base anterior correspondiente, no solo el código.

<h2 id="try-it">Primer uso</h2>

1. Abre el menú de acceso rápido, ve al icono del enchufe y elige **Power Timeline**.
2. Selecciona zonas en el escenario de hardware para ver detalles al instante, o baja para ajustar el límite de carga y revisar la curva de 24 horas.
3. Usa la barra inferior para abrir **Línea de tiempo**, **Historial de juegos** o **Ajustes** (o abre **Energía y batería** desde la tarjeta de batería).
4. En las páginas completas, pulsa **A** en el menú izquierdo para entrar al contenido, **B** para volver al menú izquierdo y **B** de nuevo para regresar al QAM.

Al activarlo por primera vez no hay historial previo. Las gráficas respetan el presupuesto de muestras (288 en QAM, 600 en páginas completas), conservando eventos, energía y cobertura sobre el historial completo, y los iconos de juegos se guardan en caché en `game-icons.sqlite3`.

<h2 id="limits">Ten en cuenta</h2>

- La potencia de todo el aparato solo existe cuando se confirma que la batería se está descargando. Enchufado, queda desconocida. La potencia de carga, la potencia neta de la batería y la potencia de la APU no ocupan su lugar.
- La energía de los juegos es una estimación. Dos juegos a la vez no reciben cada uno el total del aparato.
- Un número que falta sigue siendo desconocido. No se muestra como 0. El tiempo hasta llenarse sale de la estimación del sistema. No es una cuenta exacta.
- El interruptor y el deslizador de límite de carga se sincronizan con el ajuste nativo de Steam; el Modo Vela usa ese límite superior junto con el Delta configurado.
- Los registros se quedan en el aparato. No se envían.
- Probado en una Steam Deck (Galileo). Los demás modelos no están verificados.

<details>
<summary>Qué incluye la estimación de energía</summary>

La estimación de energía del juego cubre la energía de CPU y GPU que se puede repartir según la actividad de los procesos. No es la energía de todo el aparato al ejecutar ese juego. No incluye la pantalla, la potencia del SoC leída aparte, ni el uso del sistema que no se asignó a ese juego.

</details>

<h2 id="language">Idioma</h2>

Sigue el idioma de la interfaz de Steam hasta que elijas uno.

Puedes elegir chino simplificado, inglés, portugués, español, japonés y coreano. En el acceso rápido, selecciona el botón de bandera única a la izquierda de la barra inferior para desplegar la bandeja desplazable hacia la derecha (**B** o **Arriba** la pliega). También puedes cambiarlo en **Ajustes**. La elección se recuerda.

Este documento existe en los mismos seis idiomas. Usa los enlaces de arriba.

<details>
<summary>Cómo corresponden los idiomas de Steam</summary>

| Bandera | Interfaz | Idioma de Steam |
| --- | --- | --- |
| China | Chino simplificado | Simplificado, tradicional y otros chinos |
| Estados Unidos | Inglés | Inglés, y cualquier idioma no listado abajo |
| Portugal | Portugués | El portugués y el portugués de Brasil comparten este texto |
| España | Español | El español y el español latinoamericano comparten este texto |
| Japón | Japonés | Japonés |
| Corea del Sur | Coreano | Coreano |

</details>

<details>
<summary>Compilar desde el código</summary>

Hacen falta Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, bubblewrap/DBus en Linux y Zig 0.14.1.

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

`pnpm build` genera el backend Rust optimizado en tamaño y la interfaz; `pnpm package` crea el ZIP de ejecución y el ZIP de fuentes separado. No pongas la base de datos en la carpeta del plugin.

</details>

## Licencia

[BSD 3-Clause](../../LICENSE) se aplica al software de este proyecto. Copyright (c) 2026, Zachary. Este es un plugin independiente, no un proyecto oficial de Valve, SteamOS o Decky.

En la interfaz de página completa, abre **Ajustes → Licencias de código abierto** para leer atribuciones y textos originales sin conexión. La compilación identifica el código incluido y distingue componentes del anfitrión/sistema, iconos y gráficos. El código de terceros conserva sus condiciones; los gráficos derivados del CAD de Valve tienen condiciones propias **CC-BY-NC-SA-4.0**, no BSD. Los avisos originales están en [`licenses/`](../../licenses/). El paquete instalado incluye `dist/notices.json`. La misma release proporciona `power-timeline-<version>-sources.zip`, con el código correspondiente de la aplicación/Decky API y las [instrucciones de recompilación](../../licenses/REBUILD.txt).
