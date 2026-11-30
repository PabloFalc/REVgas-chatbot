# Como escrever testes

O projeto usa **Vitest** para testes unitários e e2e. As duas suítes têm configs separadas:

| Suíte | Config | Onde ficam | O que sobe |
| --- | --- | --- | --- |
| Unit | `vitest.config.ts` | `tests/unit/**/*.spec.ts` | nada externo (mocks/DI em memória) |
| E2e | `vitest.config.e2e.ts` | `tests/e2e/**/*.e2e.spec.ts` | app real + Postgres + Redis |

Comandos:

| Tarefa | Comando |
| --- | --- |
| Unit | `pnpm test` (não precisa de `.env` nem de infra) |
| Unit com cobertura | `pnpm test:cov` (falha abaixo dos limites, veja [Cobertura](#cobertura)) |
| E2e | `pnpm test:e2e` (precisa de infra: `pnpm docker:init` + `pnpm db:migrate`) |
| Infra local | `pnpm docker:init` / `pnpm docker:stop` |

> **Testar a conversa na mão, sem WhatsApp:** `pnpm chat` sobe o app e abre um chat no terminal,
> com o Chatwoot local mostrando a mesma conversa. Passo a passo em
> [chat-simulator.md](./chat-simulator.md).

## Testes unitários

Para classes com dependências, monte um módulo de teste com `Test.createTestingModule` e
resolva o que precisar pelo container. Mocke as dependências externas — unit não toca em banco
nem rede.

```ts
import { Test } from '@nestjs/testing';
import { HealthService } from './health.service';
import { HealthRegistryService } from './services/registry.service';

describe('HealthService', () => {
  let service: HealthService;
  let registry: HealthRegistryService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [HealthService, HealthRegistryService],
    }).compile();

    service = module.get(HealthService);
    registry = module.get(HealthRegistryService);
  });

  it('deve retornar status ok quando todos os checks passam', async () => {
    registry.register({
      name: 'database',
      check: async () => ({ status: 'ok', responseTime: 5 }),
      onModuleInit: () => {},
    });

    const result = await service.check();

    expect(result.status).toBe('ok');
  });
});
```

O unitário fica em `tests/unit/`, espelhando a árvore de `src/`. O e2e fica em `tests/e2e/`.

### Asserção pelo resultado, mocks tipados e nome do spec

- Afirme o que saiu: mensagens no `FakeWhatsappClient`, estado salvo (um `Map` em memória no lugar de `vi.fn()` que só registra chamada) e eventos. Use `toHaveBeenCalled*` só quando a chamada é o efeito (por exemplo, "não chamou `createSale`") ou quando a unidade só delega a outra.
- Não afirme a lista inteira de chamadas de um fake quando só uma ordem importa: afirme o efeito (com `checkpoint` falhando, nenhum `createSale`).
- Monte dependências com `mockOf<T>()({ ... })` (`tests/support/mock-of.ts`) em vez de `as unknown as T`: cada método informado precisa ter a assinatura real.
- O spec leva o nome do arquivo que testa (`messages.spec.ts` testa `messages.ts`; um spec por arquivo em `utils/`). Teste de integração com `fetch` simulado ou vários módulos leva o sufixo `.integration.spec.ts`; teste de um comportamento que cruza vários arquivos do mesmo diretório leva o sufixo do comportamento (`free-text.fallback.spec.ts`).

### Testes de fluxo partem do cenário da spec

- Cite o `CEN-*` no `it(...)` ou no `describe` e tire a asserção do "Então" do cenário, não do que o código devolve.
- Compare com o texto literal esperado, não com a função que gera a mensagem (`msg.x(...)`): assim o teste falha se o texto mudar.
- Cubra também a variante sem valor opcional (por exemplo, sem `storePhone`): `createFakeTools({ storePhone: undefined })`.
- Listas de `Step` nos testes são derivadas do tipo (`Record<Step, true>`), para um step novo sem handler falhar o teste.

## Falha injetada nos fakes de integração

Todo fake de integração (`FakeRevgasClient` e seus sub-fakes, `FakeViacepClient`, `FakeWhatsappClient`, `FakeChatwootClient`) tem `failNext(kind, times = 1)` e `clearFailures()`. A falha vale só para as próximas `times` chamadas, na ordem em que foram pedidas, e o fake volta ao normal depois. O erro lançado é o mesmo que o cliente HTTP real lançaria (`src/core/errors/*`), então o fluxo inteiro encontra o erro como ele chega da integração. Prefira isso a um mock que lança `Error` num `createSale` ou `createCustomer`.

| Fake | `kind` aceitos |
| --- | --- |
| RevGás (`customers`, `sales`, `products`, `deals`, `paymentTypes`, `establishments`) | `timeout`, `network`, `duplicate` (409), `validation` (422), `rate_limited` (429), `server_error` (5xx), `no_data` (200 sem `data`), `invalid_schema` |
| ViaCEP | `timeout`, `network`, `rate_limited`, `server_error`, `no_data` (CEP inexistente), `invalid_schema`, `invalid_json` |
| WhatsApp | `timeout`, `network`, `unauthorized`, `rate_limited`, `rejected`, `server_error`, `invalid_schema` |
| Chatwoot | `timeout`, `network`, `unauthorized`, `not_found`, `rejected`, `server_error`, `invalid_schema` |

```ts
const revgas = new FakeRevgasClient();
revgas.sales.failNext('timeout');
await expect(revgas.sales.create(input)).rejects.toBeInstanceOf(RevgasUnknownOutcomeError);
```

Pontos que mudam o erro:

- No RevGás, escrita (`POST`/`PUT`) e leitura (`GET`) falham de forma diferente, como no `RevgasHttp`: `timeout`, `network` e `server_error` numa escrita viram `RevgasUnknownOutcomeError`; numa leitura viram `RevgasUnavailableError`.
- `no_data` numa listagem devolve página vazia (ou lista vazia); num recurso único lança `RevgasResponseError`.
- `failNext()` sem argumentos continua valendo no ViaCEP e no Chatwoot (`server_error`).
- Cada `describe` de falha em `failure-queue.spec.ts`, `fake-viacep.client.spec.ts`, `fake-whatsapp.client.spec.ts` e `fake-chatwoot.client.spec.ts` compara o erro do fake com o do cliente real. Ao mudar o mapeamento de erros de um cliente, esses testes mostram o que o fake precisa acompanhar.
- Exemplo de fluxo completo, do `flow-tools` ao step: `tests/unit/modules/conversation/flow-tools/fake-failure.spec.ts`.

`new FakeRevgasClient({ withoutTimestamps: true })` faz as vendas virem só com `competence`, como no OpenAPI (sem `date` nem `created_at`). A API real hoje devolve `created_at`, `date` e `competence`; o OpenAPI está desatualizado nisso, e o fake cobre os dois formatos.

### Contrato com o OpenAPI

`tests/unit/integrations/revgas/contract.spec.ts` faz duas coisas:

1. passa cada resposta dos fakes pelos schemas Zod dos clientes reais (inclusive vendas sem timestamp e página sem `data`);
2. confere que os campos obrigatórios de cada schema Zod existem no schema correspondente do `revgas-openapi.yaml`.

O OpenAPI fica em `docs/project/private/revgas-openapi.yaml`, que não vai para o repositório. Sem o arquivo, a segunda parte é pulada (`describe.skipIf`), então ela roda só localmente e o CI não a executa.

## Tempo e expiração

Os TTLs do Redis sustentam o fluxo (pedido 900 s, lock 120 s, dedup 24 h, janela e bloqueio de CPF 3600 s, identidade 7 dias). Para testar o que acontece quando cada um vence, use o fake de cache com relógio, sem `setTimeout` real:

```ts
import { createFakeCache } from '../support/infra/cache/fake-cache';

vi.useFakeTimers();
const cache = createFakeCache();
const repository = new ConversationRepository(cache as unknown as RedisService, logger);

await repository.saveOrder(phone, state);
await cache.advance(900_000);
await expect(repository.loadOrder(phone)).resolves.toBeNull();
```

- `createFakeCache()` implementa o que os repositórios usam do `RedisService` (`get`, `set` com TTL, `setIfAbsent`, `deleteIfEquals`, `setKeepTtl`, `increment`, `schedule*`, `clear`, `scanKeys`, `withPrefix`). `cache.ttl({ prefix, key })` devolve os segundos restantes (`-1` sem prazo, `-2` ausente), como o comando `TTL`.
- Sem argumentos, o relógio é o `Date.now()`, então `cache.advance(ms)` avança junto os timers falsos do Vitest (`vi.useFakeTimers()` antes). Use isso quando o código testado também espera (`withPhoneLock`, `sleep`).
- Com `createFakeCache({ clock: createManualClock() })` o tempo só anda por `cache.advance(ms)`, sem tocar nos timers.
- O fake e o `RedisService` passam pela mesma lista de comportamentos (`tests/support/infra/cache/cache-behaviors.ts`): `fake-cache.spec.ts` roda no unitário e `tests/e2e/cache/redis-parity.e2e.spec.ts` roda contra o Redis real. Ao mudar uma primitiva do `RedisService`, acrescente o caso nessa lista.
- Para provar que algo **não** aconteceu (nenhuma resposta, nenhum envio) num e2e, não espere um tempo fixo: use `trackHandling` (`tests/e2e/handling.ts`) e aguarde `settle()`, que resolve quando o `handle` do webhook terminou.

## Cobertura

`pnpm test:cov` roda a suíte unitária com o provider v8 e mede todo `src/**` (exceto pastas `testing/` e `*.d.ts`), inclusive arquivos que nenhum unitário importa. O relatório sai no terminal e em `coverage/`. O job `unit-tests` do CI roda esse comando e **falha** se algum limite de `vitest.config.ts` não for atingido:

| Escopo | Linhas | Branches |
| --- | --- | --- |
| Global | 92% | 89% |
| `src/modules/conversation/flow/**` | 95% | |
| `src/modules/order/**` | 85% | |
| `src/infra/cache/**` | 85% | |

Os limites ficam um ponto abaixo da cobertura medida na criação (93,4% de linhas, 91,0% de branches). Suba os números quando a cobertura subir; não os abaixe para fazer um PR passar, escreva o teste que falta.

O job `e2e-tests` roda `pnpm test:e2e --coverage` e publica a pasta `coverage/` como artefato `cobertura-e2e` (relatório HTML), sem limite. As coberturas de unitário e e2e não são somadas: os repositórios que só o e2e exercita (`knowledge.repository`, parte do `handoff.repository`) aparecem baixos no relatório unitário e altos no do e2e.

### Testes que dependem do sistema operacional

`scripts/deploy/deploy.spec.ts` confere a permissão `600` do arquivo gerado, que o NTFS não aplica. Esse teste usa `it.skipIf(process.platform === 'win32')` e continua valendo no CI (Linux); no Windows ele aparece como pulado e o restante da suíte passa.

## Testes e2e

> **Pré-requisitos do e2e:** Postgres e Redis no ar. O e2e usa um banco separado, derivado da
> `DATABASE_URL` com o sufixo `_e2e` (ex.: `revgas` vira `revgas_e2e`). O `globalSetup`
> (`tests/e2e/global-setup-e2e.ts`) cria o banco se não existir e aplica as migrations a cada execução,
> então o banco de desenvolvimento não recebe resíduo dos testes. O usuário da `DATABASE_URL` precisa
> poder criar bancos e a extensão `vector`. O unitário (`pnpm test`) não lê `.env`: o
> `vitest.config.ts` define o ambiente.

> O Postgres do e2e precisa ter o **pgvector** (imagem `pgvector/pgvector:pg17`, já no
> `docker-compose.yml`) e as migrations aplicadas (`pnpm db:migrate`). A suíte
> `tests/e2e/knowledge/` usa a tabela `knowledge_chunks`; veja
> [knowledge.md](../modules/knowledge.md#banco-local-pgvector).

E2e sobe o app **inteiro** (Fastify + DI + plugins) e faz requisições HTTP de verdade via
`supertest`. O app é criado pelo helper `createApp` (`tests/e2e/setup-e2e.ts`), que já roda
`setupPlugins` e fica em `NODE_ENV=test`.

```ts
export async function createApp(extraImports: (Type | DynamicModule)[] = []): Promise<NestFastifyApplication>;
```

`createApp` monta um módulo de teste `[AppModule, ...extraImports]`. Os `extraImports` servem para
montar módulos só de teste — ex.: `tests/e2e/core/drizzle-exception.e2e.spec.ts` passa um módulo com
rotas que disparam erros do banco.

`tests/e2e/app.e2e.spec.ts` cobre o app padrão: `GET /health` → `200`.

Os dois `vitest.config*.ts` definem `RATE_LIMIT_ENABLED=false` (limite 9999), `SCHEDULERS_ENABLED=false`,
`PRESSURE_ENABLED=false` e `LOG_LEVEL=silent` (suba com `LOG_LEVEL=debug` ao depurar). O `vitest.config.ts`
também fixa `VIACEP_MODE=fake`.

> O e2e roda no banco `<nome>_e2e`, não no de desenvolvimento. Mesmo assim a limpeza é
> **escopada por suíte** (apaga só os dados daquele teste), porque as suítes compartilham esse banco
> e nunca se usa `TRUNCATE` global.

Estrutura típica de uma suíte que grava no banco (ver `tests/e2e/metrics/bot-events.e2e.spec.ts`):

```ts
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { inArray } from 'drizzle-orm';
import { db } from 'src/infra/database/drizzle-client';
import { botEvents } from 'src/infra/database/schemas';
import supertest from 'supertest';
import { createApp } from '../setup-e2e';

describe('Métricas (e2e)', () => {
  let app: NestFastifyApplication;
  let request: ReturnType<typeof supertest>;
  const cycles: string[] = [];

  beforeAll(async () => {
    app = await createApp();
    request = supertest(app.getHttpServer());
  }, 30000);

  afterAll(async () => {
    if (cycles.length) await db.delete(botEvents).where(inArray(botEvents.cycleId, cycles));
    await app.close();
  }, 30000);
});
```

Pontos do padrão:

- A limpeza apaga **só** as linhas que a suíte criou (por uma coluna natural, como `cycle_id`).
- `request` é reaproveitado em toda a suíte.
- O `app.close()` no `afterAll` libera as conexões.

## Armadilhas (gotchas)

### Identificadores únicos por suíte

O e2e roda **em série** (`fileParallelism: false`), mas todas as suítes compartilham o mesmo
banco e o mesmo Redis. Como a limpeza é escopada (não global), **cada suíte deve usar ids,
telefones e ids de mensagem próprios** pra não colidir com outra.

### WhatsApp sempre simulado

`vitest.config.e2e.ts` força `REVGAS_MODE`, `VIACEP_MODE`, `LLM_MODE`, `WHATSAPP_MODE` e `CHATWOOT_MODE` para `fake`, independentemente do `.env` local.

`vitest.config.e2e.ts` define `WHATSAPP_MODE=fake` (e um app secret/verify token de teste), então
o e2e nunca envia mensagem real, mesmo com token no `.env`. Para ver o que o bot respondeu, pegue o
simulador com `app.get(WHATSAPP_CLIENT)` (é um `FakeWhatsappClient`: `sent`, `read`, `clear()`) e
assine o corpo com `signPayload` (`src/integrations/whatsapp/webhook/signature.ts`). Use ids de
mensagem únicos: ids repetidos são ignorados por 24h no Redis. O webhook responde 200 antes de
processar, então espere o envio com `vi.waitFor(() => expect(whatsapp.sent).toHaveLength(1))`. Exemplo:
`tests/e2e/conversation/whatsapp-webhook.e2e.spec.ts`.

### Chatwoot sempre simulado

O mesmo arquivo define `CHATWOOT_MODE=fake`, `CHATWOOT_INBOX_ID=1` e um `CHATWOOT_WEBHOOK_SECRET` de teste, então nenhum teste depende de um Chatwoot rodando. Pegue o simulador com `app.get(CHATWOOT_CLIENT)` para conferir contatos, conversas, mensagens e notas, e assine o corpo do webhook com `signChatwootPayload` (`src/integrations/chatwoot/webhook/signature.ts`). Use ids de mensagem únicos (dedup de 24h no Redis). Exemplo: `tests/e2e/conversation/chatwoot-webhook.e2e.spec.ts`.

## Checklist para uma suíte e2e nova

1. Crie `tests/e2e/<área>/<algo>.e2e.spec.ts`.
2. Use `createApp` + `supertest` no `beforeAll`.
3. Escolha ids, telefones e ids de mensagem **exclusivos** dessa suíte.
4. Apague no `afterAll` só as linhas que a suíte criou.
5. Feche o app com `app.close()` no `afterAll`.
6. Rode `pnpm docker:init`, `pnpm db:migrate` e depois `pnpm test:e2e`.
