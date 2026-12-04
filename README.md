# Hotfix

Typing defense para devs: digite o código que os bugs carregam antes que cheguem à produção.

A partida é uma simulação determinística (`src/sim.js`): com modo, seed e log de teclas, qualquer máquina chega ao mesmo placar. O servidor refaz a partida e só então aceita o ranking global.

## Requisitos

- Node.js >= 22.13 (`package.json` `engines`; o banco usa `node:sqlite`)
- Sem dependências npm

## Como rodar

```bash
cp .env.example .env
npm start
```

O servidor escuta na porta **5173** por padrão (`PORT` em `server/util.js`). Abra http://localhost:5173.

## Scripts

| Comando | O que faz |
| --- | --- |
| `npm start` | Sobe o servidor (`server/index.js`) |
| `npm test` | Roda os testes (`test/*.test.js`) |
| `npm run review` | Lista as partidas em revisão |
| `npm run review metricas [n]` | Métricas das últimas n partidas (padrão **30**) |
| `npm run review calibrar [n]` | Julga de novo as últimas n partidas já julgadas (padrão **2000**; até **20** por conta, só de contas com **7** dias ou mais) da versão atual da simulação e imprime a linha `JUDGE_TUNING` |
| `npm run review aceitar <id>` | Libera a partida no ranking |
| `npm run review recusar <id>` | Tira a partida do ranking |

## Docker

```bash
docker compose up -d --build
```

O app fica em **127.0.0.1:3040** (contêiner na porta 3000). Para publicar na VPS: `./deploy/deploy.sh`.

## Modos e regras

Números abaixo saem de `src/sim.js`, `src/content.js` e `src/daily.js`. Integridade da prod começa em **100**.

**Campanha.** 13 fases em `STAGES`: HTML, CSS, JavaScript, Git, Bash, Python, SQL, TypeScript, Docker/K8s, Go, C, Regex, Rust. No fim de cada fase entra um chefe (incidente da linguagem). Se ele chegar à prod, tira **35**.

**Desafio do dia.** Mesmas regras do infinito, com seed compartilhada. O dia vira à meia-noite de Brasília (`America/Sao_Paulo`). Com servidor, a seed é sorteada no primeiro pedido do dia; sem servidor, sai da data.

**Infinito.** Linguagens se misturam até a prod cair. Começa com 3 desbloqueadas; a cada **22 s** de jogo pode entrar mais uma, até as 13.

**Treino.** Uma fase só, sem chefe, sem ranking e sem conquistas. O servidor nem emite partida.

**Combo.** Só em funções (snippets). O alcance depende do ritmo desde a mira (`gradeFor`): menos de 10 caracteres, ou ritmo abaixo de **3,8 cps**, não arranca nada (nota C). **B** (≥ 3,8 cps) arranca 4 caracteres de cada bug; **A** (≥ 5,5) arranca 8 e sobe o multiplicador meio nível; **S** (≥ 7,5) limpa os bugs da tela e sobe o multiplicador um nível. Armadilhas, comandos do bem e o chefe não entram no combo. Fora da campanha entra uma função a cada **60** caracteres sorteados.

**Multiplicador.** Sobe um nível a cada **25** acertos, até **×8**. Um erro de digitação derruba um nível só (e zera a sequência); bug na prod e armadilha digitada voltam a ×1.

**Corrente.** Abater um bug e mirar o próximo em até **2 s** mantém a corrente. Cada elo depois do primeiro vale **+10%** nos pontos do abate, até **+50%**. Bugs que o combo derruba também entram na corrente. Erro, bug na prod ou armadilha digitada quebram a corrente.

**Armadilhas (vermelho, com caveira).** Não digite. Se passarem da base, não causam dano. Se você digitar até o fim, tira **15** da prod.

**Comandos do bem (verde).** Digite até o fim.

- Cura **14** da prod: `git revert HEAD`, `kubectl rollout undo`, `git checkout stable`
- Para os bugs por **4 s**: `git stash`, `docker pause bugs`, `kill -STOP %1`

## Configuração do site

Em `src/config.js` (`CONFIG`):

- `supportUrl` — link “Pague um café”. Vazio ou com `SEU_USUARIO` esconde o link
- `sponsor` — `{ name, tagline, url }` no menu e no resultado. Só aparece com nome e url `https://`
- `siteUrl` — endereço no texto de compartilhar. Vazio = endereço atual
- `debug` — em `localhost` ou `127.0.0.1` com `?debug=1`, mostra as métricas anti-bot no resultado

## Variáveis de ambiente

Copie `.env.example` para `.env`. As que o código lê:

| Variável | Uso |
| --- | --- |
| `PUBLIC_URL` | Endereço público, sem barra no fim (callback OAuth) |
| `PORT` | Porta HTTP (padrão 5173) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | OAuth app do GitHub (login, sem escopo) |
| `SESSION_SECRET` | Assina cookies. Obrigatório em produção |
| `DB_PATH` | Arquivo SQLite (padrão `data/hotfix.db`) |
| `JUDGE_TUNING` | JSON com limiares de `server/judge.js` |
| `LOG_KEEP` | Quantas partidas, as mais novas, ficam com o log de teclas (padrão **20000**; `0` guarda todos) |
| `NODE_ENV` | `production` exige `SESSION_SECRET` e desliga o login de teste |
| `HOTFIX_DEV_LOGIN` | `1` liga login de teste. Ignorado quando `GITHUB_CLIENT_ID` e `GITHUB_CLIENT_SECRET` estão definidos, ou em produção |

## Resumo da API

Rotas em `server/index.js`:

| Método | Caminho | Função |
| --- | --- | --- |
| `GET` | `/api/me` | Usuário da sessão e modo de login (`github`, `dev` ou `off`) |
| `GET` | `/api/auth/github/login` | Começa o OAuth do GitHub |
| `GET` | `/api/auth/github/callback` | Termina o OAuth |
| `POST` | `/api/auth/dev` | Login de teste |
| `POST` | `/api/auth/logout` | Encerra as sessões da conta em todos os aparelhos |
| `GET` | `/api/leaderboard` | Ranking (`?mode=campaign\|endless\|daily`) |
| `GET` | `/api/daily` | Seed, virada e placar do desafio de hoje |
| `POST` | `/api/runs` | Emite partida (seed). Modos: `campaign`, `endless`, `daily` |
| `POST` | `/api/runs/:id` | Envia o log; o servidor refaz e julga |
| `POST` | `/api/runs/:id/checkpoint` | Ponto de controle a cada **10 s** de jogo |

Arquivos públicos: `/`, `/index.html`, `/styles.css`, `/src/*.js` e os ícones da aba em `/brand/` (`favicon.svg`, `favicon.png` e `apple-touch-icon.png`). `server/`, `.env` e `data/` não são servidos.

## Limites e faxina do banco

- O envio é recusado antes de a partida ser refeita, e sem guardar o log, se os ticks informados não cabem no tempo de relógio desde a emissão (`tooFast` em `server/judge.js`).
- O log aceita no máximo **200** teclas mais **30** por segundo de partida (`LIMITS` em `server/judge.js`).
- O corpo do envio e do ponto de controle só é lido depois de conferir que a partida é da conta e está aberta. O teto do envio é o maior log que cabe no tempo desde a emissão (até **1,5 MB**), cada conta lê no máximo **2** corpos ao mesmo tempo (contando os da emissão de partida), e pedido que não chega inteiro em **30 s** é cortado (`server/runs.js`, `server/index.js`).
- Pedido respondido antes de o corpo chegar inteiro (sem login, partida de outra conta, corpo grande demais) tem a conexão fechada **1 s** depois da resposta, em vez de ficar lendo o resto (`server/index.js`).
- Segunda camada: o servidor aceita no máximo **512** conexões ao mesmo tempo (`server/index.js`), e o Caddy recusa corpo acima de **2 MB** e corta corpo parado por **15 s** (`deploy/hotfix.caddy`).
- Sair encerra as sessões da conta em todos os aparelhos: o cookie leva a geração das sessões (`users.session_gen`), e sair a incrementa (`server/auth.js`).
- Partida que levaria a conta ao top **3** de um ranking (campanha, infinito ou desafio do dia) vai para revisão, seja qual for a conta; a que entraria no top **10**, vinda de conta com menos de **10** partidas aceitas, também vai (`server/runs.js`). Partida que não melhora o placar da conta naquele ranking não passa por essa regra. No desafio, a mesma partida (refeita, acerto por acerto) em duas contas também vai.
- Ao subir e de hora em hora (`db.purge` em `server/db.js`): partidas sem placar emitidas há mais de **24 h** (nunca enviadas, ou recusadas antes de ser refeitas) são removidas, e só as `LOG_KEEP` partidas mais novas ficam com o log de teclas, inclusive as que aguardam revisão. Placar e sinais continuam; o relatório do navegador sai junto com o log, menos nas que aguardam revisão.
- A lista de revisão (`npm run review`, `db.pending` em `server/db.js`) mostra no máximo **5** partidas por conta, as de maior placar; as outras continuam aguardando e aparecem quando essas forem decididas.
- As linhas do ranking, o número de jogadores do dia e o melhor placar de cada jogador (de onde sai a posição de quem está logado) ficam **5 s** em cache na memória (`server/runs.js`).

## Testes

`npm test` usa o `node:test` do próprio Node, sem dependências, e leva menos de um segundo. O GitHub roda a mesma suíte em cada PR, no Node 22.13 e no 24 (`.github/workflows/testes.yml`).

| Arquivo | O que cobre |
| --- | --- |
| `test/sim.test.js` | Simulação: partidas de referência, refazer pelo log, regras de acerto, erro, armadilha e comando do bem |
| `test/content.test.js` | Conteúdo das fases, iscas, desafio do dia, conquistas e raio-x |
| `test/judge.test.js` | Juiz: formato do envio, o que é recusado, pontos de controle, limiares e calibração |
| `test/util.test.js` | Cookies assinados e leitura do corpo dos pedidos |
| `test/db.test.js` | Ranking, log repetido e faxina, num banco temporário |
| `test/api.test.js` | A API de ponta a ponta, contra um servidor de verdade com login de teste |
| `test/auth.test.js` | Login pelo GitHub, com a API deles simulada |

Os jogadores de teste ficam em `test/helpers.js`: um que não digita, um metrônomo, um que cola texto e um digitador com ritmo irregular. Não cobertos: o que depende de navegador (`render.js`, `input.js`, `anticheat.js`, `main.js`) e o login contra o GitHub de verdade.

## Modo estático

Se o jogo estiver só como arquivos (sem `/api`), as chamadas falham e o cliente trata como `null` (`src/api.js`). Não há ranking global: vale o ranking local deste navegador (`localStorage`).

## Segurança

Falha de segurança ou forma de burlar o anti-trapaça: relate em privado, como descrito no [SECURITY.md](SECURITY.md). Não abra issue pública.

## Estrutura

```
index.html          página
styles.css
src/                cliente e simulação
brand/              logo e ícones
server/             HTTP, auth, ranking, juiz, revisão
test/               testes (node:test)
deploy/             deploy.sh e Caddy
Dockerfile
docker-compose.yml
.env.example
AGENTS.md           guia para agentes de código
SECURITY.md         como relatar falhas
LICENSE
```

## Licença

[MIT](LICENSE).
