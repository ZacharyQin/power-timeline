<h1 align="center">Power Timeline</h1>

<p align="center">
  Raio-X de hardware em tempo real, linha do tempo da bateria, consumo por jogo, teste de comandos, controlo de carga e telemetria MQTT/Home Assistant para Steam Deck e portáteis SteamOS (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">Funcionalidades</a> · <a href="#install">Instalar</a> · <a href="#notes">Notas</a> · <a href="#license">Licença</a> · <a href="../../CHANGELOG.md">Alterações</a>
</p>

<p align="center">
  <img src="../qam-en.jpg" alt="Power Timeline Acesso Rápido" width="680">
</p>
<p align="center">
  <img src="../hardware-en.jpg" alt="Raio-X de hardware" width="49%">
  <img src="../games-en.jpg" alt="Histórico de jogos" width="49%">
</p>

<h2 id="features">Funcionalidades</h2>

- **Acesso Rápido**: Corte de hardware interativo (temperaturas, potência, memória, armazenamento, USB-C, Bluetooth e controlos no local), deslizador de limite de carga da Steam, curva de 24 horas e seletor de 7 idiomas.
- **Linha do tempo da bateria**: Curvas de 1 / 3 / 7 dias de bateria e potência total com jogos, mudanças de alimentação e suspensão.
- **Raio-X de hardware**: Linhas da APU e 4 núcleos em tempo real, divisão USB-C, controlo da ventoinha (Automático / Máximo) e histórico de 4 sensores de temperatura (chip, bateria, Wi-Fi, SSD).
- **Histórico de jogos**: Ordenação por autonomia estimada, potência média, energia acumulada ou jogados recentemente; gráfico combinado de Sistema, APU e Periféricos.
- **Energia e bateria**: Histórico diário de saúde da bateria, Limite de carga e Modo Vela (inicia/para a carga na faixa configurada, sem descarga ativa).
- **Teste de comandos**: Teste integrado para comandos internos e USB/Bluetooth (analógicos, gatilhos, trackpads, giroscópio 3D, vibração e LEDs) com reposição automática.
- **Definições e Casa Inteligente**: MQTT local / Home Assistant opcional, atualizador integrado assinado, diagnóstico QR com privacidade, limpeza por categoria, °C/°F e licenças offline.

<h2 id="install">Instalar</h2>

Requer [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Transfere **`power-timeline-<version>.zip`** da [última release](https://github.com/ZacharyQin/power-timeline/releases/latest) *(não `-sources.zip` nem `Source code`)*.
2. Ativa o **Modo de Programador** em **Definições do Decky → Geral**.
3. Abre **Programador → Instalar plugin a partir de ficheiro ZIP** e escolhe o ZIP.

Instala um ZIP mais recente por cima para atualizar sem perder dados. Tudo fica localmente em `~/homebrew/data/power-timeline/` (armazenamento denso em 3 níveis: 1s até 7 dias, 1m de 7–30 dias e 5m após 30 dias dentro do limite de 256 MiB, preservado ao desinstalar).

<h2 id="notes">Notas</h2>

- A potência total e a autonomia são calculadas apenas em descarga confirmada a bateria; os valores de CPU/GPU por processo são estimativas.
- O backend Rust corre como root apenas para ler sensores e gerir ventoinha/limite de carga; desativar o modo ou o plugin repõe os valores do sistema.
- Todos os registos ficam no dispositivo (nada é enviado salvo se ativares o teu próprio broker MQTT local).
- Testado na Steam Deck OLED (`Galileo`) e LCD (`Jupiter`), com modelos Raio-X e telemetria adaptados para ASUS ROG Ally / Ally X, MSI Claw A1M / Claw 8 AI+ e outros portáteis SteamOS/Bazzite.

<details>
<summary>Compilar a partir do código-fonte</summary>

Requer Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1 e `bubblewrap` / `dbus-daemon`.

```sh
python3 -m venv .venv-test && . .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release && pnpm build && pnpm test:unit && pnpm package
```

Ver [TESTING.md](../../TESTING.md) para testes E2E, cobertura e verificação de fontes.

</details>

<h2 id="license">Licença</h2>

[BSD 3-Clause](../../LICENSE) (Copyright © 2026 Zachary). Plugin comunitário independente, sem afiliação com Valve, SteamOS ou Decky.

<details>
<summary>Atribuições de terceiros e código-fonte</summary>

Avisos completos offline em **Definições → Licenças de código aberto** (`dist/notices.json`). Ilustrações adaptadas do CAD público da Valve seguem **CC-BY-NC-SA-4.0** ([`licenses/`](../../licenses/)). Código-fonte correspondente incluído em cada release como `power-timeline-<version>-sources.zip` ([instruções](../../licenses/REBUILD.txt)).

</details>
