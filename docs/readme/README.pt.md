<h1 align="center">Power Timeline</h1>

<p align="center">
  Hardware Digital Twin em tempo real, linha do tempo da bateria, consumo e autonomia por jogo e controlo de carga para Steam Deck (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">Funcionalidades</a> · <a href="#install">Instalar</a> · <a href="#good-to-know">Bom saber</a> · <a href="#license">Licença</a> · <a href="../../CHANGELOG.md">Alterações</a>
</p>

<p align="center">
  <img src="../qam-menu-pt.jpg" alt="Pré-visualização do Power Timeline no Acesso Rápido" width="640"><br>
  <sub>Pré-visualização da 0.3.x — a versão 0.4.0 renova o Acesso Rápido com o palco interativo Hardware Digital Twin, seletor deslizante de limite de carga e botão de bandeira expansível.</sub>
</p>

O Power Timeline continua a registar em segundo plano mesmo depois de fechares o menu, para saberes sempre quanta capacidade a bateria ainda retém, onde a carga foi gasta e quanto tempo cada jogo realmente dura com carga cheia.

<h2 id="features">Funcionalidades</h2>

### Menu de Acesso Rápido (QAM)
- **Hardware Digital Twin em tempo real**: Corte interativo da Steam Deck com temperaturas ao vivo, animação da ventoinha e periféricos ligados. Seleciona qualquer zona — APU, memória (ativa / VRAM / zram), bateria, ventoinha, Wi-Fi, NVMe SSD, microSD, USB-C / carregador / dock / ecrã externo, Bluetooth ou controlos — para ver detalhes no local.
- **Controlos à mão**: Liga e ajusta o **Limite de carga da Steam** diretamente no deslizador, consulta a curva das **últimas 24 horas** e muda de idioma pelo botão de bandeira no canto inferior esquerdo (**B** ou **Cima** fecha).

### Ecrã Completo (5 páginas para `1280×800`)
- **Linha do tempo da bateria**: Revê 1, 3 ou 7 dias de bateria e potência total junto com jogos, mudanças de alimentação, suspensão e salto rápido por eventos.
- **Raio-X de hardware**: Corte em tempo real, linhas da APU e telemetria dos 4 núcleos, divisão de energia USB-C, controlo da ventoinha (**Automático do sistema** / **Velocidade máxima**) e histórico de 4 sensores de temperatura (chip, bateria, Wi-Fi, SSD).
- **Histórico de jogos**: Ordena por autonomia estimada com carga cheia, potência média, energia acumulada ou jogados recentemente. Os indicadores principais usam a descarga real do aparelho inteiro, enquanto o gráfico compara **Sistema**, **APU** e **Periféricos** juntos.
- **Energia e bateria**: Compara capacidade atual vs. de projeto e acompanha a saúde diária da bateria, com Limite de carga e **Modo Vela** (por exemplo, limite de 80% com delta de 10%: só volta a carregar ao descer a 70% e para aos 80%, sem descarregar ativamente).
- **Definições**: Vê o espaço ocupado por categoria e limpa o que quiseres, muda idioma ou °C/°F e consulta offline as licenças e o guia **Como os números funcionam**.

> **Comando**: Nas páginas completas, prime **A** no menu esquerdo para entrar no conteúdo, **B** para voltar ao menu e **B** outra vez para regressar ao QAM.

<h2 id="install">Instalar</h2>

Requer [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Transfere **`power-timeline-<version>.zip`** da [última release](https://github.com/ZacharyQin/power-timeline/releases/latest) *(não transfiras `-sources.zip` nem `Source code (zip)`)*.
2. Na Steam Deck, abre **Definições do Decky → Geral** e ativa o **Modo de Programador**.
3. Vai a **Programador → Instalar plugin a partir de ficheiro ZIP** e seleciona o ZIP transferido.

**Atualização e dados**
- Para atualizar, basta instalar o novo ZIP por cima — histórico e definições são preservados.
- Todos os dados ficam localmente em `~/homebrew/data/power-timeline/`. O histórico de energia tem limite de 256 MiB e remove automaticamente os registos mais antigos quando enche.
- Desinstalar o plugin não apaga o histórico; podes limpar qualquer categoria em **Definições**.

<h2 id="good-to-know">Bom saber</h2>

- **Potência e autonomia do aparelho**: Contabilizadas apenas em descarga confirmada a bateria. Ligado à corrente, mostra a alimentação real e a telemetria sem substituir pelo valor de carga.
- **Consumo por jogo**: Valores de CPU/GPU por processo são estimativas ponderadas pela atividade; a potência média e a autonomia mostradas na lista vêm sempre da descarga medida do aparelho inteiro.
- **Permissões e segurança**: O backend nativo em Rust corre como root apenas para ler sensores e gerir ventoinha/limite de carga. O Limite de carga sincroniza com a Steam; desligar o Modo Vela, a ventoinha máxima ou desinstalar o plugin repõe automaticamente os valores do sistema.
- **Privacidade**: Tudo fica na tua Steam Deck; nada é enviado pela rede.
- **Modelos**: Testado principalmente na Steam Deck OLED (`Galileo`); a LCD (`Jupiter`) é detetada, mas sem verificação completa em hardware físico.
- **Idiomas**: Disponível em inglês, chinês simplificado, português, espanhol, japonês e coreano; segue o idioma da Steam até escolheres outro.

<details>
<summary>Compilar a partir do código-fonte</summary>

Requer Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1 e `bubblewrap` / `dbus-daemon`.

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

Consulta [TESTING.md](../../TESTING.md) para testes E2E, cobertura e verificação de fontes.

</details>

<h2 id="license">Licença</h2>

Software sob licença [BSD 3-Clause](../../LICENSE) (Copyright © 2026 Zachary). Plugin comunitário independente, sem afiliação com a Valve, SteamOS ou Decky.

<details>
<summary>Atribuições de terceiros e código-fonte de reconstrução</summary>

Abre **Definições → Licenças de código aberto** no plugin para ler todas as licenças offline (`dist/notices.json`). As ilustrações de hardware adaptadas do CAD público da Valve seguem separadamente a licença **CC-BY-NC-SA-4.0** (ver [`licenses/`](../../licenses/)). Cada release inclui `power-timeline-<version>-sources.zip` e [instruções de reconstrução](../../licenses/REBUILD.txt).

</details>
