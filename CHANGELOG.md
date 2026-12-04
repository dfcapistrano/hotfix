# Changelog

## Não versionado, 04/12/2026

- [#20](https://github.com/dfcapistrano/hotfix/pull/20) Pedido respondido antes de o corpo chegar inteiro fecha a conexão 1 s depois da resposta, em vez de segurá-la até o prazo de 30 s; a emissão de partida conta no limite de dois corpos por conta

## Não versionado, 03/12/2026

- [#19](https://github.com/dfcapistrano/hotfix/pull/19) Ranking com 10⁶ partidas: índices `runs_best` e `runs_board` levam `top`, `bests` e `standing` de segundos (ou minutos, com poucas contas no topo) para menos de 30 ms
- Segunda camada de limites: teto de 512 conexões no servidor e, no Caddy, corpo de até 2 MB e prazo de 15 s para corpo parado
- [#17](https://github.com/dfcapistrano/hotfix/pull/17) Partida que levaria qualquer conta ao top 3 de um ranking passa por revisão antes de entrar; a regra de conta nova no top 10 continua
- [#18](https://github.com/dfcapistrano/hotfix/pull/18) Cookie de sessão sem geração (`gen`) ou sem tipo (`typ`) deixa de valer: quem entrou antes de 03/12/2026 entra de novo uma vez

## Não versionado, 02/12/2026

- [#15](https://github.com/dfcapistrano/hotfix/pull/15) Servidor mais resistente a abuso: sair encerra as sessões da conta em todos os aparelhos (`users.session_gen`); o corpo dos pedidos só é lido para partida aberta da própria conta, com teto pelo tempo de jogo, dois por conta e prazo de 30 s; sinais novos de relógio que mandam para revisão (`cpGapMax`, `cpStartMs`, `cpPauseMaxMs`); conta nova que entraria no top 10 passa por revisão; cópia no desafio comparada pela partida refeita (`runs.play_hash`); calibração com janela por conta e contas de 7 dias ou mais; faxina das partidas recusadas sem placar e do relatório do navegador; posição de quem está logado sai de cache; lista de revisão com até 5 por conta

## Não versionado, 30/11/2026

- [#14](https://github.com/dfcapistrano/hotfix/pull/14) Combo mais satisfatório (simulação versão 3): erro derruba o multiplicador um nível em vez de zerar, nota S e A sobem o multiplicador, uma função a cada 60 caracteres fora da campanha, corrente de abates (+10% por elo, até +50%) e palavras curtas um pouco mais lentas. Na tela: medidor do multiplicador, régua de ritmo na função, raios do combo até cada bug, pistas que esquentam com o nível e notas musicais por tecla. Conquista nova "Pipeline verde" e "maior corrente" no resultado
- [#13](https://github.com/dfcapistrano/hotfix/pull/13) Logo e favicon: o bug do jogo em âmbar sobre o fundo do menu, em `brand/`
- [#12](https://github.com/dfcapistrano/hotfix/pull/12) Login pelo GitHub no lugar do X: a API do X cobra cada login, a do GitHub não. Variáveis `GITHUB_CLIENT_ID` e `GITHUB_CLIENT_SECRET`
- [#11](https://github.com/dfcapistrano/hotfix/pull/11) Botão "Entrar com X" não aparece mais com o login desligado: o atributo `hidden` vale para qualquer elemento
- [#10](https://github.com/dfcapistrano/hotfix/pull/10) Limites contra abuso no envio de partidas, faxina do banco (`LOG_KEEP`), entrada validada, cache do ranking, `AGENTS.md`, testes automatizados (`npm test`), CI, licença MIT e `SECURITY.md`
- [#7](https://github.com/dfcapistrano/hotfix/pull/7) Patrocínio em texto no menu e no resultado, via `CONFIG.sponsor`
- [#6](https://github.com/dfcapistrano/hotfix/pull/6) Calibração com partidas reais (`npm run review calibrar`), relógio que não atrasa em máquina lenta, teclas injetadas no instante certo
- [#5](https://github.com/dfcapistrano/hotfix/pull/5) Atlas de glifos no canvas, fantasmas-isca e checagem de ambiente
- [#4](https://github.com/dfcapistrano/hotfix/pull/4) Pontos de controle a cada 10 s (`POST /api/runs/:id/checkpoint`)
- [#3](https://github.com/dfcapistrano/hotfix/pull/3) Detecção de bots só no servidor (`server/judge.js`), `JUDGE_TUNING` e sinais novos
- [#2](https://github.com/dfcapistrano/hotfix/pull/2) Comandos do bem, chefes, treino, raio-x, conquistas, cartão de compartilhar e três fases novas (13 no total)
- [#1](https://github.com/dfcapistrano/hotfix/pull/1) Desafio do dia com seed compartilhada e ranking que vira à meia-noite de Brasília

## Inicial, 29/11/2026

Jogo de digitação com campanha, infinito, combos, armadilhas, ranking global, login pelo X e deploy em Docker.
