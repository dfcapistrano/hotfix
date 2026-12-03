# Segurança

## Como relatar

Use o relato privado do GitHub: [abrir um relato](https://github.com/dfcapistrano/hotfix/security/advisories/new) (aba **Security** do repositório, botão **Report a vulnerability**). O relato chega só a quem mantém o projeto.

**Não abra issue nem pull request públicos** para falha de segurança ou para uma forma de burlar o anti-trapaça: com o código aberto, a descrição pública vira receita antes da correção.

No relato, inclua:

- o que acontece e o que deveria acontecer;
- os passos para reproduzir, de preferência num servidor local;
- a versão (commit) em que você testou;
- o impacto que você vê: o que alguém consegue ler, alterar ou derrubar.

O projeto é mantido por uma pessoa, então a resposta pode levar alguns dias. Não há programa de recompensa. Quem relata é creditado na correção, se quiser.

## O que interessa

- Falha no servidor: ler ou alterar dados de outra conta, entrar como outra pessoa, executar código, derrubar o serviço ou encher o banco.
- Falha no login pelo GitHub ou nos cookies de sessão.
- Arquivo ou dado servido que não deveria ser público.
- **Placar que o servidor aceita sem a partida ter sido jogada por uma pessoa**: bot que passa pelo juiz, log forjado, partida reaproveitada, relógio enganado. Vale como relato de segurança mesmo sem "invadir" nada.
- Forma de manipular a calibração dos limiares ou a revisão manual.

## O que já é sabido

- **A detecção no navegador não é barreira.** Quem controla o navegador apaga o relatório de `src/anticheat.js`; isso está escrito no próprio arquivo. O que decide é o servidor, que refaz a partida e julga o log. Um relato só interessa se o servidor aceitar a partida.
- **Os limiares do repositório são os padrões.** Em produção eles podem ser trocados por configuração que não está aqui, então um bot calibrado pelo código pode ser recusado no site. Se for relatar algo que passa em produção, basta uma partida.
- As iscas (`CANARY`, `DECOYS`, os textos invisíveis da página) são públicas de propósito.
- **O juiz mede o log, não quem digitou.** Um script que imita o ritmo de gente em tempo real, ou uma partida do desafio ensaiada antes (a seed do dia é pública), não se distingue só pelo log. Por isso o placar de conta nova que entraria no topo passa por revisão manual, e pausa longa ou trecho sem ponto de controle também. Relato que contorne essas barreiras interessa.

## Como testar sem prejudicar ninguém

O jogo roda inteiro na sua máquina, com login de teste e banco local (veja o [README](README.md) e o [AGENTS.md](AGENTS.md)). Teste lá.

Em `hotfix.dxfx.dev`:

- use só a sua conta;
- não tente derrubar o serviço nem enviar volume;
- não deixe placar falso no ranking: se uma partida de teste for aceita, avise no relato para ela ser removida;
- pare assim que confirmar a falha.

## Versões

Só a `main` e o que está publicado em `hotfix.dxfx.dev` recebem correção.
