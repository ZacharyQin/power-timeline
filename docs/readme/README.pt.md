<h1 align="center">Power Timeline</h1>

> “A bateria da minha Steam Deck perdeu capacidade? Quanta energia consegue guardar agora com uma carga completa?”
>
> “Para onde foi a carga da bateria? Quanto se gastou com a Steam Deck parada e quanto a jogar?”

O Power Timeline é um plugin Decky para a Steam Deck. Permite comparar a capacidade de carga completa da bateria com a capacidade de projeto e reúne o nível da bateria, a atividade dos jogos e os períodos de suspensão numa só linha temporal. Vê quanta energia a bateria consegue guardar agora e volta atrás para perceber quando a carga foi gasta. Fechar a página não pára o registo.

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#what">O que vês</a> · <a href="#install">Instalar</a> · <a href="#try-it">Primeira utilização</a> · <a href="#limits">Tenha em atenção</a> · <a href="#language">Idioma</a> · <a href="../../CHANGELOG.md">Registo</a>
</p>
<p align="center">
  <img src="../qam-menu-pt.jpg" alt="Power Timeline no menu de acesso rápido: bateria, fluxo de energia pequeno, limite de carga do Steam e últimas 24 horas" width="640">
</p>

Pré-visualização do menu de acesso rápido (captura da versão 0.3.x; a 0.4.0 introduz o palco interativo Hardware Digital Twin, seletor deslizante de limite de carga e bandeira expansível de idioma).

<h2 id="what">O que vês</h2>

**Hardware Digital Twin interativo no menu de acesso rápido (QAM)**

Abre o **Power Timeline** no acesso rápido para ver um palco em corte do Steam Deck com visualização térmica em tempo real e animação da ventoinha. Seleciona qualquer zona — APU, memória (ativa / VRAM / zram), bateria, ventoinha, Wi-Fi, NVMe SSD, microSD, USB-C / carregador / dock / ecrã externo, Bluetooth e controlos — para abrir o painel de detalhes sem sair do QAM.

Abaixo do palco, o QAM inclui o estado da bateria, um controlo deslizante direto para o **Limite de carga do Steam**, a **curva de bateria das últimas 24 horas** e uma barra inferior compacta (**bandeira de idioma**, **Linha do tempo**, **Histórico de jogos**, **Definições**).

**Cinco páginas completas otimizadas para o Steam Deck (`1280×800`)**

- **Linha do tempo da bateria**: Consulta os últimos 1, 3 ou 7 dias de carga e potência do aparelho com atividade de jogos, mudanças de alimentação, suspensão e seletor de eventos.
- **Raio-X de hardware**: Reúne o corte em tempo real, linhas da APU e telemetria dos quatro núcleos, divisão de energia USB-C, controlo da ventoinha (**Automático do sistema** / **Velocidade máxima**) e histórico de 4 sensores de temperatura (chip, bateria, Wi-Fi, SSD) em 1 h, 1 d, 3 d ou 7 d.
- **Histórico de jogos**: Biblioteca compacta ordenável por autonomia estimada com carga cheia, potência média efetiva, energia acumulada ou jogados recentemente, baseada na descarga medida do aparelho inteiro e exibindo juntos **Sistema**, **APU** e **Periféricos** no gráfico.
- **Energia e bateria**: Capacidade atual, capacidade de projeto, **histórico diário de saúde da bateria** (`battery-health.sqlite3`), Limite de carga e **Modo Vela** (faixa de histerese superior/inferior; desligado por omissão, sem descarga ativa).
- **Definições**: Uso de armazenamento por categoria com limpeza seletiva, idioma, °C/°F, **Licenças de código aberto** offline e guia **Como os números funcionam**.

<h2 id="install">Instalar</h2>

### Instalar o Decky primeiro

Se o Decky não estiver instalado, segue as instruções oficiais do [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation). As mesmas instruções estão na [wiki](https://wiki.deckbrew.xyz/en/user-guide/install).

### Descarregar o pacote

Abre a [release mais recente](https://github.com/ZacharyQin/power-timeline/releases/latest). Descarrega `power-timeline-<version>.zip` para instalar. O arquivo separado `power-timeline-<version>-sources.zip` destina-se à recompilação. Não descarregues Source code (zip). Esse arquivo é o código-fonte, e o Decky não o instala.

Se descarregaste o ZIP noutro computador, copia-o para a Steam Deck.

### Instalar no Decky

Os nomes abaixo são os do Decky em português de Portugal. Se o Decky estiver em português do Brasil, o texto do mesmo item pode diferir. Este plugin não está na loja, por isso instala-se a partir de um ZIP.

1. Prime o botão de acesso rápido, abre o menu e vai ao ícone da ficha. O título deve dizer Decky. Se já estiveres dentro de um plugin, prime a seta à esquerda do título até aparecer Decky.
2. Escolhe a engrenagem. A indicação é «Abrir as Definições Decky».
3. Abre Geral. Em Outros, liga o Modo de programador.
4. Programador passa a aparecer na lista à esquerda. Abre-o.
5. Em Plugins de terceiros, encontra Instalar plugin a partir de um ficheiro ZIP e escolhe Navegar.
6. A caixa diz que a equipa do Decky não reviu este plugin. Da primeira vez, espera cerca de 5 segundos antes de continuares.
7. Escolhe `power-timeline-<version>.zip`.

Depois de instalado, volta à lista sob o ícone da ficha e abre **Power Timeline**.

O serviço corre como root para ler o hardware. Não altera sozinho a política de energia do sistema, nem mexe nos outros plugins.

### Atualizar e desinstalar

Para atualizar, descarrega o novo ZIP `power-timeline-` na mesma página da release mais recente e instala-o outra vez com os passos acima.

A desinstalação faz-se em Plugins, nas definições do Decky. Desinstalar não apaga o histórico. O histórico fica normalmente em `~/homebrew/data/power-timeline/`. Para apagar também o histórico, podes apagar essa pasta de dados.

O histórico usa colunas numéricas nativas de SQLite, um dicionário de texto e tabelas relacionais de erros e motivos, em vez de JSON por amostra. Ao atualizar uma base JSON antiga, valida uma nova base separada e guarda uma cópia completa `timeline.pre-typed-*.sqlite3` antes da troca atómica, sem reduzir a precisão. Desde 0.3.3, a base ativa tem um limite de 256 MiB: quando fica cheia, remove o lote mais antigo por ordem de registo e os dados relacionados, reutiliza as páginas livres e continua a registar. As sessões cortadas são indicadas como parciais e só somam os intervalos conservados; mantém-se a última amostra. As cópias de segurança não são apagadas automaticamente; estas e os diários de transações ocupam espaço adicional. Para voltar a uma versão antiga, para o plugin e restaura também a base antiga correspondente, não apenas o código.

<h2 id="try-it">Primeira utilização</h2>

1. Abre o menu de acesso rápido, vai ao ícone da ficha e seleciona **Power Timeline**.
2. Seleciona zonas no palco de hardware para ver detalhes no local, ou desce para ajustar o limite de carga e ver a curva das últimas 24 horas.
3. Usa a barra inferior para abrir **Linha do tempo**, **Histórico de jogos** ou **Definições** (ou abre **Energia e bateria** a partir do cartão de bateria).
4. Nas páginas completas, prime **A** no menu esquerdo para entrar no conteúdo, **B** para voltar ao menu esquerdo e **B** novamente para regressar ao QAM.

Na primeira ativação não existe histórico anterior. Os gráficos respeitam o orçamento de amostras (288 no QAM, 600 nas páginas completas), preservando eventos, energia e cobertura no histórico completo, e os ícones de jogos são mantidos em cache em `game-icons.sqlite3`.

<h2 id="limits">Tenha em atenção</h2>

- A potência de todo o aparelho só existe quando a descarga da bateria está confirmada. Ligado à corrente, fica desconhecida. A potência de carga, a potência líquida da bateria e a potência da APU não ocupam o lugar.
- A energia dos jogos é uma estimativa. Dois jogos ao mesmo tempo não recebem cada um o total do aparelho.
- Um número em falta continua desconhecido. Não aparece como 0. O tempo até ficar cheia vem da estimativa do sistema. Não é uma contagem exata.
- O interruptor e o seletor deslizante de limite de carga sincronizam diretamente com a definição nativa da Steam; o Modo Vela utiliza esse limite superior junto com o Delta configurado.
- Os registos ficam no aparelho. Não são enviados.
- Experimentado numa Steam Deck (Galileo). Os outros modelos não foram verificados.

<details>
<summary>O que a estimativa de energia inclui</summary>

A estimativa de energia do jogo cobre a energia de CPU e GPU que pode ser repartida pela atividade dos processos. Não é a energia de todo o aparelho ao correr esse jogo. Não inclui o ecrã, a potência do SoC lida à parte, nem o uso do sistema que não foi atribuído a esse jogo.

</details>

<h2 id="language">Idioma</h2>

Segue o idioma da interface da Steam até escolheres um.

Podes escolher chinês simplificado, inglês, português, espanhol, japonês e coreano. No menu de acesso rápido, seleciona o botão de bandeira única à esquerda na barra inferior para expandir a lista de idiomas para a direita (**B** ou **Cima** fecha). Também podes mudar nas **Definições**. A escolha fica guardada.

Este documento existe nas mesmas seis línguas. Usa as ligações no topo.

<details>
<summary>Como as línguas da Steam correspondem</summary>

| Bandeira | Interface | Língua da Steam |
| --- | --- | --- |
| China | Chinês simplificado | Simplificado, tradicional e outros chineses |
| Estados Unidos | Inglês | Inglês, e qualquer língua não listada abaixo |
| Portugal | Português | Português e português do Brasil partilham este texto |
| Espanha | Espanhol | Espanhol e espanhol latino-americano partilham este texto |
| Japão | Japonês | Japonês |
| Coreia do Sul | Coreano | Coreano |

</details>

<details>
<summary>Compilar a partir do código</summary>

São necessários Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, bubblewrap/DBus em Linux e Zig 0.14.1.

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

`pnpm build` gera o backend Rust otimizado em tamanho e a interface; `pnpm package` cria o ZIP de execução e o ZIP de fontes separado. Não ponhas a base de dados na pasta do plugin.

</details>

## Licença

[BSD 3-Clause](../../LICENSE) aplica-se ao software deste projeto. Copyright (c) 2026, Zachary. Este é um plugin independente, não um projeto oficial da Valve, do SteamOS ou do Decky.

Na interface de página completa, abra **Definições → Licenças de código aberto** para ler atribuições e textos originais offline. A compilação identifica o código incluído e distingue componentes do anfitrião/sistema, ícones e gráficos. O código de terceiros mantém os seus termos; os gráficos derivados do CAD da Valve têm termos próprios **CC-BY-NC-SA-4.0**, não BSD. Os avisos originais estão em [`licenses/`](../../licenses/). O pacote instalado inclui `dist/notices.json`. A mesma release fornece `power-timeline-<version>-sources.zip`, com o código correspondente da aplicação/Decky API e [instruções de recompilação](../../licenses/REBUILD.txt).
