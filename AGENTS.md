# AGENTS.md

Instruções para devs e IAs de código que trabalham neste repositório.
Arquitetura, convenções e guias por área estão em `CLAUDE.md` (em inglês); este arquivo não os repete.

Planejamento, especificações, backlog e arquivos de task ficam no repositório `revgas-planejamento`, não aqui.
Quando este texto citar `docs/invariantes.md` ou `plano/tasks/`, o caminho é relativo àquele repositório.

## Projeto e leitura inicial

Chatbot WhatsApp de revenda de gás, integrado ao RevGás e ao Chatwoot.
Stack: NestJS 11, Fastify, Redis, Drizzle/Postgres, Zod, Vitest e Biome.
Leia a task, seus arquivos, chamadores e testes antes de editar.
Ao alterar integração, leia o guia correspondente em `docs/guides/integrations/`.
Ao alterar eventos ou painel, leia `docs/guides/modules/metrics.md`.
Confira os guias no código; documentação não comprova comportamento.
Responda e escreva documentação em pt-BR.

## Ordem de trabalho

1. Identifique cenário, requisito e invariante; elimine ambiguidade comercial.
2. Localize o padrão existente, escreva a regressão e confirme que ela falha pelo motivo esperado.
3. Implemente a menor alteração que atende à task.
4. Rode as verificações aplicáveis e leia a saída; não declare comando que não executou.
5. Informe arquivos, resultados e limitações; pare ao cumprir o aceite.

Se faltar regra comercial ou contrato externo, pare a parte dependente e pergunte.
Melhoria fora da task vira sugestão, sem ampliar o escopo.
Combine com o responsável antes de editar arquivos compartilhados.

## Comandos

Gerenciador: pnpm 10.33.0 (campo `packageManager` do `package.json`). Todos os scripts abaixo existem no `package.json`.

| Objetivo | Comando | Observação |
|---|---|---|
| Verificação completa | `pnpm verify` | `pnpm lint && pnpm exec tsc --noEmit --incremental false && pnpm gates && pnpm test`. Não inclui E2E |
| Lint | `pnpm lint` | Biome check |
| Tipos sem emissão | `pnpm exec tsc --noEmit --incremental false` | Não oculte erro de tipo |
| Gates de código | `pnpm gates` | Roda `scripts/verificar-gates.sh`. Ver "Gates" abaixo |
| Unitários | `pnpm test` | Vitest run |
| Contrato de regressão | `pnpm test:contract` | Subconjunto de specs que protege o comportamento homologado. A versão com Postgres e Redis é `pnpm test:contract:e2e` |
| Matriz de rastreabilidade | `pnpm matriz:sync` | Reposiciona as linhas de `rastreabilidade/matriz.json` pelo texto do símbolo e regera `matriz.yaml` (não edite o YAML). `tests/unit/rastreabilidade/matriz.spec.ts` falha quando a linha está defasada |
| Teste específico | `pnpm test tests/unit/modules/conversation/reminder.scheduler.spec.ts` | Sem `--` antes do caminho: com `--` o filtro é ignorado e todos os testes rodam |
| E2E | `pnpm test:e2e` | Precisa de Postgres e Redis; veja `CLAUDE.md` e `docs/guides/conventions/testing.md` |
| Build | `pnpm build` | Gera `dist`; não rode em tarefa somente leitura |
| Gerar migração | `pnpm db:generate` | Só em task que autorize alterar schema |
| Aplicar migração | `pnpm db:migrate` | Confirme alvo e autorização antes |

Rode `pnpm verify` antes de abrir o PR. A contagem de testes aparece na saída do `pnpm test`; este arquivo não a repete porque ela muda a cada PR.

## Gates

`pnpm gates` roda `scripts/verificar-gates.sh` sobre os `.ts` de `src/` que não são `*.spec.ts`. Ele reprova (saída 1) quando encontra:

- `as any`, `: any`, `<any>`, `@ts-ignore` ou `@ts-expect-error`;
- arquivo novo acima de 200 linhas. Os que já passavam disso estão listados em `EXCECOES_TAMANHO` no próprio script; incluir um arquivo ali exige decisão do responsável;
- `src/utils` importando fora de `utils`, `src/integrations` importando `modules`, ou `src/modules/conversation/flow` importando `@nestjs/`, `ioredis`, `drizzle-orm` ou `pg`.

A CI roda o gate no job `lint` de `.github/workflows/tests.yml`.

Fora do gate hoje: `NODE_ENV === 'test'` em código de produção (há ocorrências em `src/core/guards`, `src/config/plugins` e em agendadores) e limiar de complexidade, que nunca foi medido.

## Arquivos `.d.mts` à mão

Os `.mjs` de `docker/metabase/`, `scripts/deploy/` e `rastreabilidade/` têm um `.d.mts` ao lado, escrito à mão para o TypeScript e os specs enxergarem as funções. Nada gera nem confere esses arquivos: ao mudar uma assinatura no `.mjs`, atualize o `.d.mts` correspondente no mesmo PR.

CI, conforme o YAML:

- `.github/workflows/pull-request.yml` dispara em PR com base `integracao`, `develop`, `refactor`, `staging` ou `main`.
- `.github/workflows/tests.yml` tem os jobs `lint` (`pnpm lint` e `pnpm gates`), `typecheck`, `unit-tests` (`pnpm test:cov`) e `e2e-tests`.

Checks live (`pnpm revgas:check`, `pnpm llm:check`, `pnpm rag:check`), simulador (`pnpm chat`) e servidor de desenvolvimento exigem autorização da task.

## Exemplos no código

Pontos de partida para achar o padrão antes de escrever. Cada linha cita arquivo e símbolo; localize o símbolo com `grep`.

| Área | Onde olhar |
|---|---|
| Composição | `FlowToolsService` em `src/modules/conversation/flow-tools/flow-tools.ts` conecta serviços a FlowTools |
| Step | `src/modules/conversation/flow/steps/summary.step.ts`: `handlers` e `asks` recebem estado e tools |
| Repositório | `OrderRepository` em `src/modules/order/order.repository.ts` adapta domínio ao cliente |
| Integração | `HybridRevgasClient` em `src/integrations/revgas/hybrid-revgas.client.ts` implementa o contrato |
| Tabela Drizzle | `src/infra/database/schemas/metrics/bot-events.table.ts` |
| Migração da tabela | `drizzle/0003_sturdy_red_skull.sql` (cria `bot_events`); preserve o histórico |
| Evento | `MetricEvent` em `src/modules/metrics/contracts/metrics.types.ts` |
| Emissão do evento | `events.record({ name: 'reminder_sent', ... })` em `src/modules/conversation/reminder.scheduler.ts` |
| Persistência | `BotEventsRepository` em `src/modules/metrics/bot-events.repository.ts` |
| Teste | `it('envia e salva mantendo o TTL')` em `tests/unit/modules/conversation/reminder.scheduler.spec.ts` |
| Helper | `isValidCpf` em `src/utils/personal-data/cpf.ts`; procure antes de duplicar validação |
| Configuração | `src/config/env.ts`; leia o schema, nunca valores secretos |
| E2E | pasta `tests/e2e/` |

Mantenha dependências concretas na composição; steps recebem ferramentas.
Não importe Nest, Redis ou HTTP nos steps para contornar FlowTools.
Reaproveite o token `DRIZZLE` (`src/infra/database/drizzle-client.ts`) como em `BotEventsRepository`.
Teste efeitos observáveis com fakes e fixtures claramente fictícias.
Não escreva comentários no código; explique na task ou no PR.
Commits: `tipo: descrição` em pt-BR, sem coautor de IA.
PR para `refactor`, revisado por outro dev.

## Invariantes

Critérios exigidos, inclusive onde o código ainda falha. A lista completa (INV-01 a INV-15), o estado atual e a task de cada uma ficam em `docs/invariantes.md` no `revgas-planejamento`.

- IA interpreta; regra determinística autoriza; humano resolve exceção.
- Venda depende de confirmação válida para o pedido apresentado.
- Não repita POST de resultado incerto; preserve a tentativa e peça humano.
- Preserve o checkpoint antes do envio (`tools.checkpoint` em `src/modules/conversation/flow/steps/summary.step.ts`).
- Bot e lembrete não disputam a fila humana, mesmo antes de `active`.
- Preserve o retorno após a resolução (`leaveQueue` em `src/modules/handoff/handoff.service.ts`).
- Lembrete não renova o TTL (`saveOrderKeepingTtl` em `src/modules/conversation/state/conversation.repository.ts`).
- Métrica simulada é distinguível de real: `bot_events` e `sale_attempts` têm a coluna `is_simulated`. Mantenha-a gravada em todo evento.
- A validade da identidade verificada (sete dias) está em `IDENTITY_TTL_SECONDS`, em `src/modules/conversation/state/redis-keys.ts`. Regras de CPF: `docs/invariantes.md`.
- Valide fronteiras; não remova guardas para fazer testes passarem.

## A IA nunca faz

- Abrir `.env` ou `segredos/`.
- Criar venda real, executar check live ou enviar mensagem real sem autorização específica.
- Apagar migração, banco ou dados; executar destruição sem confirmar o alvo.
- Colocar CPF, telefone, nome, endereço, token ou chave reais em log, evento, fixture ou documentação.
- Enviar dados pessoais ao LLM; teste a limpeza antes de ampliar interpretações.
- Tratar o modo hybrid como escrita real: clientes e criação de venda são fake (`HybridRevgasClient`: `customers` e `sales.create` vêm do cliente fake).
- Instalar dependência ou mudar arquitetura sem necessidade e sem acordo do responsável.
- Declarar contrato externo comprovado apenas por fake.

## Critério de parada

Encerre com o cenário coberto, o escopo respeitado e as verificações com resultado.
Relate erro preexistente com arquivo e linha; não o esconda.
Se a correção exigir outra frente, coordene antes de ampliar o diff.
Deploy, migração de produção e venda de homologação exigem pedido específico.
