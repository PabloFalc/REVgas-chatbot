# Variáveis de ambiente

A configuração do app é **validada no boot** por um schema Zod em `src/config/env.ts`, montado a partir de `src/config/env-schema/` (a **fonte
da verdade**). O `process.env` é parseado uma vez; se algo obrigatório faltar ou for inválido, a
aplicação **não sobe** (fail-closed). Todo o código importa `env` desse módulo — nunca lê
`process.env` direto.

> **Onde fica o quê.** O `.env` é **local e ignorado pelo git** (nunca o commite). O
> [`.env.example`](../../../.env.example) é o template versionado, só com **placeholders** — copie-o
> para `.env` e preencha. Em produção, use **secrets** do servidor/CI, nunca um arquivo no repo.
>
> **`pnpm test` não precisa de `.env`:** `vitest.config.ts` define as variáveis do ambiente unitário e aponta `DOTENV_CONFIG_PATH` para `/dev/null`. O `pnpm test:e2e` lê o `.env` (veja [testing.md](./testing.md#testes-e2e)).

## Convenções de tipo

- **Booleanos** usam `z.stringbool()` — aceitam `true/false`, `1/0`, `yes/no`. (Evita o problema
  do `z.coerce.boolean()`, que trata `"false"` como `true`.)
- **Números** são coeridos de string (`z.coerce.number()`).
- **Obrigatória** = sem `default` no schema → o boot falha se ausente. **Opcional** = tem default
  ou é `optional()`.

---

## Núcleo / servidor

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `NODE_ENV` | Não | `development` | `development` \| `production` \| `test`. Controla hardening por ambiente (máscara de erros, `/health` enxuto, Swagger desligado em produção). Valor errado relaxa proteções de produção. |
| `PORT` | Não | `3100` | Porta HTTP. |
| `HOST` | Não | `0.0.0.0` | Interface de bind. `0.0.0.0` aceita conexões externas (necessário em container). |
| `LOG_LEVEL` | Não | por `NODE_ENV` (ver abaixo) | `fatal` \| `error` \| `warn` \| `info` \| `debug` \| `trace` \| `silent`. Sobrescreve o nível do logger (Pino). Sem ela, o default é `debug` em dev e `info` nos demais ambientes. A suíte de testes fixa `LOG_LEVEL=silent` em `vitest.config.ts` e `vitest.config.e2e.ts`. Use para subir/baixar a verbosidade sem editar código — ex.: `LOG_LEVEL=trace` ao caçar um bug, ou `LOG_LEVEL=debug` para ligar logs ao depurar um teste. |
| `LOG_FILE` | Não | — | Caminho de um arquivo para os logs (a pasta é criada; acrescenta ao fim). Com ela, nada de log sai no terminal: em dev o texto é o mesmo do `pino-pretty`, sem cores; fora de dev, JSON. O `pnpm chat` liga sozinho (`logs/chat.log`, ver [chat-simulator.md](./chat-simulator.md)). |

> **Logger (`src/config/plugins/pino.config.ts`).** Em **dev** a saída é colorida e legível
> (`pino-pretty`, prefixo `[Contexto]`); em **produção** é JSON estruturado; em **test** é silenciada
> por padrão. Use o estilo *object-first* do Pino (`logger.info({ component, ... }, 'mensagem')`) —
> em código injete `PinoLogger` do `nestjs-pino`; fora do DI use `createLogger(contexto)`.
> **Redaction:** em **todos** os ambientes, segredos (`authorization`, `cookie`, `password`, `token`,
> `secret`), `address` e `street` viram `[REDACTED]` no objeto e nos campos filhos (`REDACT_PATHS`).
> CPF, e-mail e telefone são tratados em **qualquer nível**, inclusive dentro de listas, por
> `redactPii` (`formatters.log`): `cpf` e `email` viram `[REDACTED]`; `phone`, `phones`, `from`, `to`,
> `phoneNumber`, `phone_number`, `wa_id`, `recipient` e `recipient_id` são mascarados com
> `maskPhone` (o nome da chave é comparado sem diferenciar maiúsculas). A varredura só entra em
> objetos simples e arrays (instâncias como `Error`, `Date` e `Buffer` passam intactas), copia em vez
> de alterar o objeto logado, suporta referência circular e troca por `[Truncated]` o que passar de
> `PII_MAX_DEPTH` (12) níveis. Os exception filters logam apenas campos seguros
> (`name`/`code`/`message`/`stack`), nunca o erro ou o `body` da request cru.

## CORS & proxy

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `CORS_ORIGIN` | **Em produção** | vazio (modo aberto em dev) | Allowlist de origens (lista separada por vírgula). É a **fonte única** do CORS. Em dev vazio/`*` → modo aberto. Em **produção é obrigatória e não pode conter `*`** (o boot falha — ver [refinamentos](#validações-de-boot)). Ex.: `https://app.exemplo.com,https://admin.exemplo.com`. |
| `TRUSTED_PROXY` | Não | vazio (não confia) | Confiança no `X-Forwarded-For`. Vazio = `trustProxy:false`. Confiar em qualquer peer permite **spoof de IP** e **bypass do rate limit** (a chave do throttler é `req.ip`). Atrás de proxy/LB informe o **IP/CIDR** do proxy. Contagem de hops (`1`) é **recusada no boot**: desde o Fastify 5.12 ela não confia em nenhum proxy, o que quebraria o rate limit sem aviso. |

## Banco de dados (Postgres)

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `DATABASE_URL` | **Sim** | — | String de conexão Postgres (`postgresql://user:pass@host:porta/db`). Sem ela o boot falha. |
| `SEED_ALLOW_REMOTE` | Não | `false` | Só lida pelo `pnpm metrics:seed-demo`. O seed recusa host que não seja `localhost`, `127.0.0.1`, `::1` ou `postgres`; `true` libera banco remoto. Com `NODE_ENV=production` o seed recusa sempre. |
| `DB_POOL_MAX` | Não | `20` | Máx. de conexões no pool. Baixo demais = gargalo; alto demais pode estourar o limite do servidor Postgres. |
| `DB_IDLE_TIMEOUT_MS` | Não | `30000` | Tempo até fechar conexão ociosa. |
| `DB_CONNECTION_TIMEOUT_MS` | Não | `5000` | Tempo máx. para abrir conexão antes de falhar. |
| `DB_STATEMENT_TIMEOUT_MS` | Não | `10000` | Tempo máx. de uma query. Mitiga **DoS por query lenta** / exaustão de conexões. |

## Redis (estado da conversa, throttler)

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `REDIS_HOST` | Não | `127.0.0.1` | Host do Redis. |
| `REDIS_PORT` | Não | `6379` | Porta do Redis. |
| `REDIS_PASSWORD` | Em produção | vazio | Senha (`AUTH`). Sem ela, um Redis exposto fica aberto a quem alcança a porta — e ele guarda o rate limit e o estado das conversas. Em produção o boot falha sem ela. |
| `REDIS_DB` | Não | `0` | Índice do banco lógico do Redis (0 a 15). Os e2e usam `1` (`vitest.config.e2e.ts`) para não dividir chaves com o bot em dev. Redis gerenciado com um banco só (cluster) aceita apenas `0`. |
| `REDIS_TLS` | Não | `false` | Liga TLS (`rediss://`). `false` em dev; **ligue em produção**. Redis gerenciado (Upstash/ElastiCache/Redis Cloud/Railway) normalmente **exige** TLS. |

## Comportamentos ligados por padrão

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `SCHEDULERS_ENABLED` | Não | `true` | `false` impede os cinco agendadores de iniciar: atualização do catálogo, lembretes, fotografia da fila de handoff, retenção de métricas e varredura de tentativas de venda. Só a suíte de testes desliga; em produção deixe sem definir. |
| `RATE_LIMIT_ENABLED` | Não | `true` | `false` sobe os limites de taxa para 9999 por minuto (padrão, `/health` e webhooks). Só a suíte de testes desliga. |
| `PRESSURE_ENABLED` | Não | `true` | `false` não registra o plugin Under Pressure (veja a seção abaixo). Só a suíte de testes desliga. |

Com `NODE_ENV=production`, `SCHEDULERS_ENABLED`, `RATE_LIMIT_ENABLED` e `PRESSURE_ENABLED` em `false` fazem a validação falhar e a aplicação não sobe.

## Under Pressure (circuit breaker de memória)

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `PRESSURE_MAX_HEAP_BYTES` | Não | `500000000` | Limite de heap; acima dele o app passa a responder `503` (proteção de sobrecarga). Calibre ao limite de memória do container. |
| `PRESSURE_MAX_RSS_BYTES` | Não | `800000000` | Idem para RSS. |

## API RevGás

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `REVGAS_MODE` | Não | vazio = automático | `live`, `hybrid` ou `fake`. Vazio: `hybrid` se houver `REVGAS_API_KEY`, senão `fake`. Valor fora da lista derruba o boot. `fake` em produção = demo (dados simulados, nada vai ao ERP) e gera aviso. |
| `REVGAS_ALLOW_LIVE_SALES` | Com `REVGAS_MODE=live` | `false` | Confirmação explícita de que o bot pode criar vendas reais no ERP. `REVGAS_MODE=live` sem `REVGAS_ALLOW_LIVE_SALES=true` derruba o boot em qualquer ambiente. |
| `REVGAS_API_URL` | Não | `https://api.revgas.com/v1` | URL base da API pública do ERP RevGás. Vazio usa o default; validada como URL. |
| `REVGAS_API_KEY` | Obrigatória em `live`/`hybrid` | vazio = não definida | API Key solicitada ao suporte da RevGás. **Fica só no servidor** (RNF02): nunca vai para o front, para o prompt da IA nem para logs. Vazar = qualquer um cria/consulta vendas no ERP da revenda. Sem ela nesses modos, `resolveRevgasConfig` lança erro. |
| `REVGAS_ESTABLISHMENT_ID` | Obrigatória em `live`/`hybrid` | vazio = não definida | ID do estabelecimento (revenda) no ERP, numérico inteiro positivo. Sem ele nesses modos, `resolveRevgasConfig` lança erro; valor não numérico derruba o boot. |
| `REVGAS_TIMEOUT_MS` | Não | `10000` | Timeout de cada chamada à API. Muito baixo = falsos erros; muito alto = cliente espera no WhatsApp. |
| `REVGAS_MIN_INTERVAL_MS` | Não | `1100` | Intervalo mínimo entre chamadas à API, para respeitar o limite de requisições do ERP. Menor que o limite = respostas 429. |

> A chave e o estabelecimento só são exigidos em `live`/`hybrid` (checagem em `resolveRevgasConfig`, não no schema global), então o app sobe em `fake` sem nada configurado.

## WhatsApp (Cloud API da Meta)

Onde achar cada valor no painel da Meta: [whatsapp.md](../integrations/whatsapp.md).

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `WHATSAPP_MODE` | Não | vazio = automático | `live` ou `fake`. Vazio: `live` se houver `WHATSAPP_ACCESS_TOKEN`, senão `fake`. Em `fake` nada sai para o WhatsApp (as respostas vão para o log em dev); em produção gera aviso. |
| `WHATSAPP_API_URL` | Não | `https://graph.facebook.com` | URL base da Graph API. Validada como URL. |
| `WHATSAPP_API_VERSION` | Não | `v23.0` | Versão da Graph API (`vNN.N`). Versões antigas são desativadas pela Meta (~2 anos); atualize quando a Meta avisar. |
| `WHATSAPP_PHONE_NUMBER_ID` | Obrigatória em `live` | vazio | ID do número que envia as mensagens (não é o telefone). Só dígitos. Também filtra o webhook: eventos de outros números da conta são ignorados. |
| `WHATSAPP_ACCESS_TOKEN` | Obrigatória em `live` | vazio | Token da Graph API. **Fica só no servidor**: vazado, permite mandar mensagens em nome da revenda. O token temporário do painel expira em 24h; em produção use token de usuário do sistema. Mínimo de 32 caracteres. Expirado → envios falham com `unauthorized` (código 190) no log. |
| `WHATSAPP_APP_SECRET` | Obrigatória em `live` e em produção | vazio | Chave secreta do app (≥ 32 caracteres); confere o `X-Hub-Signature-256` de cada POST no webhook. Sem ela (só possível em `fake` fora de produção), o webhook aceita qualquer requisição. |
| `WHATSAPP_VERIFY_TOKEN` | Obrigatória em `live` e em produção | vazio | Texto escolhido por você (≥ 16 caracteres), repetido na configuração do webhook na Meta. Sem ele, a verificação (`GET /webhooks/whatsapp`) sempre responde 403. |
| `WHATSAPP_TIMEOUT_MS` | Não | `10000` | Timeout de cada envio. Timeout vira resultado desconhecido (a mensagem pode ter saído) e não é repetido. |
| `WHATSAPP_ALLOWED_SENDERS` | Em produção com `REVGAS_MODE` diferente de `live` | vazio = todos | Números que o bot atende, separados por vírgula, só dígitos do `wa_id` (ex.: `5586999990000,5586988887777`). Mensagens de outros números são descartadas logo depois da assinatura, sem resposta, com log `warn` e telefone mascarado. Valor com outro caractere derruba o boot. |

> As quatro obrigatórias só são exigidas em `live` (checagem em `resolveWhatsappConfig`), então o app sobe em `fake` sem nada configurado. **Em produção**, `WHATSAPP_APP_SECRET` e `WHATSAPP_VERIFY_TOKEN` são exigidos em qualquer modo: sem eles a rota pública do webhook ficaria sem autenticação, e o boot falha. Os testes e2e forçam `fake` (`vitest.config.e2e.ts`).

## Chatwoot (handoff para atendente)

Como obter cada valor no painel do Chatwoot: [chatwoot.md](../integrations/chatwoot.md).

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `CHATWOOT_MODE` | Não | vazio = automático | `live`, `fake` ou `off`. Vazio: `live` se houver `CHATWOOT_API_TOKEN`, senão `off`. Em `off` o pedido de atendente responde com `STORE_PHONE`, não há espelho e o webhook recusa tudo (401). Em `NODE_ENV=production`, `fake` é recusado no boot e `off` exige `STORE_PHONE`. |
| `CHATWOOT_URL` | Não | `http://localhost:3000` | URL base do Chatwoot. Validada como URL; a barra final é removida. |
| `CHATWOOT_ACCOUNT_ID` | Obrigatória em `live` | vazio | Id numérico da conta (aparece na URL do painel). |
| `CHATWOOT_INBOX_ID` | Obrigatória em `live` | vazio | Id numérico da caixa do tipo API. Eventos de outra caixa são ignorados no webhook. |
| `CHATWOOT_API_TOKEN` | Obrigatória em `live` | vazio | Token de acesso do usuário administrador; usado só para contatos. **Fica só no servidor**: nunca em log, resposta ou prompt. |
| `CHATWOOT_BOT_TOKEN` | Obrigatória em `live` | vazio | Token do Agent Bot (não conectado à caixa); usado para conversas, mensagens, notas e status. **Fica só no servidor.** |
| `CHATWOOT_WEBHOOK_SECRET` | Obrigatória em `live` | vazio | Segredo do canal da caixa (≥ 16 caracteres); confere `X-Chatwoot-Signature`. Sem ele o webhook recusa tudo. **Fica só no servidor.** |
| `CHATWOOT_TIMEOUT_MS` | Não | `5000` | Timeout de cada chamada. Estourou, a chamada falha, o erro é engolido no espelho (log `warn`) e nada é repetido. |
| `SERVICE_HOURS` | Não | vazio = sempre aberto | Horário de atendimento da revenda (fuso fixo `America/Fortaleza`), por exemplo `seg-sex 08:00-18:00; sab 08:00-12:00`. Entradas separadas por `;`; dias `dom seg ter qua qui sex sab` (intervalo `seg-sex` ou lista `seg,qua,sex`, sem diferenciar maiúsculas e acentos); horário `HH:MM-HH:MM` com fim maior que o início (`24:00` vale como fim). Valor inválido derruba o boot. Fora do horário o bot avisa e mantém o cliente na fila. |

> `live` exige as cinco variáveis (checagem em `resolveChatwootConfig`), então o app sobe em `off` ou `fake` sem nada configurado. Os testes e2e forçam `fake` (`vitest.config.e2e.ts`).

O Chatwoot local (Docker) tem o próprio arquivo de segredos, `docker/chatwoot.env` (fora do git, modelo em `docker/chatwoot.env.example`); não é lido pelo app.

## LLM (Gemini via API compatível com OpenAI)

Chave gratuita em [aistudio.google.com](https://aistudio.google.com) (plano gratuito).

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `LLM_MODE` | Não | vazio = automático | `live` ou `fake`. Vazio: `live` se houver `LLM_API_KEY`, senão `fake`. Em `fake` a LLM não é chamada. |
| `LLM_API_URL` | Não | `https://generativelanguage.googleapis.com/v1beta/openai` | URL base da API compatível com OpenAI. Validada como URL; a barra final é removida. |
| `LLM_API_KEY` | Obrigatória em `live` | vazio | Chave da API. **Fica só no servidor**: nunca em log, erro ou resposta HTTP. |
| `LLM_MODEL` | Não | `gemini-3.5-flash` | Nome do modelo enviado em cada chamada. |
| `LLM_TIMEOUT_MS` | Não | `8000` | Timeout de cada chamada. Sem retry: estourou, a chamada falha e o bot segue pelos botões. |

> `live` exige a chave (checagem em `resolveLlmConfig`), então o app sobe em `fake` sem nada configurado. `fake` em produção só loga um aviso e o bot fica só com botões. Os testes e2e forçam `fake` (`vitest.config.e2e.ts`).

## Embedding (busca semântica da base de conhecimento)

Usa a mesma API compatível com OpenAI do LLM (`POST {URL}/embeddings`). O modo segue `LLM_MODE`.

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `EMBEDDING_API_URL` | Não | vazio = `LLM_API_URL` | URL base da API de embedding. Validada como URL; a barra final é removida. |
| `EMBEDDING_API_KEY` | Não | vazio = `LLM_API_KEY` | Chave da API de embedding. **Segredo, fica só no servidor**: nunca em log, erro, resposta HTTP ou prompt. |
| `EMBEDDING_MODEL` | Não | `gemini-embedding-001` | Nome do modelo enviado em cada chamada. Trocar exige reingerir a base (`pnpm kb:ingest`). |
| `EMBEDDING_DIMENSIONS` | Não | `768` | Tamanho do vetor (inteiro positivo). Se mudar, a coluna do banco precisa de migration e a base deve ser reingerida. |
| `EMBEDDING_BATCH_SIZE` | Não | `16` | Textos por chamada (1 a 100). Lotes maiores são divididos em chamadas em sequência. |

> Em `live`, é preciso `EMBEDDING_API_KEY` ou `LLM_API_KEY` (checagem em `resolveEmbeddingConfig`). O timeout é o `LLM_TIMEOUT_MS`. Os testes e2e forçam `fake` via `LLM_MODE` (`vitest.config.e2e.ts`).

## Knowledge (base de conhecimento)

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `AI_CALLS_PER_PHONE_HOUR` | Não | `30` | Máximo de chamadas de IA por telefone em 1 hora (mínimo 1). Interpretar mensagem custa 1 e responder dúvida custa 2. Acima disso o bot segue sem IA. |
| `KNOWLEDGE_DIR` | Não | `knowledge/base` | Pasta dos arquivos `.md` ingeridos por `pnpm kb:ingest` (relativa ao diretório de execução). |
| `KNOWLEDGE_TOP_K` | Não | `3` | Máximo de trechos enviados à IA por pergunta (1 a 10). |
| `KNOWLEDGE_MIN_SIMILARITY` | Não | `0.7` | Similaridade mínima (0 a 1) para um trecho valer só pelo vetor. Ainda não calibrado (`pnpm rag:check`). |
| `KNOWLEDGE_MIN_SIMILARITY_TEXT` | Não | `0.6` | Similaridade mínima (0 a 1) quando o trecho também casa na busca por texto. Não pode ser maior que `KNOWLEDGE_MIN_SIMILARITY`. |

## ViaCEP (consulta de CEP)

API pública e gratuita, sem chave. Detalhes em `docs/guides/integrations/viacep.md`.

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `VIACEP_MODE` | Não | vazio = automático | `live` ou `fake`. Vazio: `live`. A suíte de testes fixa `fake` nos dois `vitest.config*.ts`. Em `fake` a rede não é usada. |
| `VIACEP_API_URL` | Não | `https://viacep.com.br/ws` | URL base. Validada como URL; a barra final é removida. |
| `VIACEP_TIMEOUT_MS` | Não | `5000` | Timeout de cada consulta. Estourou, a consulta falha com `ViacepError`. |

## Loja (endereço padrão)

Usadas pelo módulo `address` quando o cliente digita o endereço sem cidade ou UF.

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `STORE_CITY` | Não | `Teresina` | Cidade assumida quando o endereço não traz cidade. |
| `STORE_STATE` | Não | `PI` | UF (2 letras) assumida quando o endereço não traz UF. |
| `MVP_NOTICE` | Não | `true` | Liga o aviso de MVP na saudação e na confirmação do pedido, em qualquer `REVGAS_MODE`. Com venda simulada (`hybrid`/`fake`) o aviso diz que é demonstração e que nada é registrado, entregue ou cobrado. Em `live` diz que é ambiente de testes: o pedido fica registrado na RevGás para validação, sem entrega e sem cobrança. `false` desliga o aviso; a confirmação de venda simulada continua dizendo que é demonstração. |
| `STORE_PHONE` | Não | vazio | Telefone da revenda em texto livre (ex.: `(86) 3222-0000`), mostrado quando o CPF já está em outro cadastro e, com o Chatwoot desligado ou fora do ar, quando o cliente pede atendente. Sem ela, a mensagem diz só "fale direto com a revenda". |

## Documentação (Swagger/Scalar)

| Variável | Obrigatória | Default | Função e consequências |
|---|---|---|---|
| `DOC_TOKEN` | Não | vazio | Protege `/openapi.json` e `/docs` (header `x-doc-token`). Vazio = doc aberta (sem proteção) em dev/test. Em **produção** a doc não é montada de qualquer forma. Gere com `openssl rand -hex 16`. |

---

## Variável do entrypoint da imagem Docker (não validada pelo app)

| Variável | Default | Função |
|---|---|---|
| `RUN_MIGRATIONS` | vazio | Lida só por `docker/entrypoint.sh`, não pelo schema Zod. Com `true` (exatamente), o contêiner roda `node dist/cli/migrate.js` antes de subir a API e **aborta o start** se a migration falhar. Vazio ou qualquer outro valor não roda migration. Com várias réplicas, ligue em uma só ou rode a migration como passo separado do deploy. |

---

## Variáveis do docker-compose (não validadas pelo app)

O `docker-compose.yml` usa estas para subir o container do Postgres local (`revgas-pg`; o Redis é `revgas-redis`). **Não** são lidas pelo
app (que usa só a `DATABASE_URL`); existem para conveniência de dev e têm default embutido
(`${VAR:-default}`). Mantenha-as **em sincronia** com a `DATABASE_URL`.

| Variável | Default | Função |
|---|---|---|
| `POSTGRES_USER` | `docker` | Usuário do Postgres do container. |
| `POSTGRES_PASSWORD` | `docker` | Senha do Postgres do container. **Troque** em qualquer ambiente compartilhado. |
| `POSTGRES_DB` | `revgas` | Nome do banco criado no container. |

---

## Validações de boot

Além dos tipos, o schema aplica refinamentos que **derrubam o boot** se violados:

- `DATABASE_URL` / `REVGAS_API_URL` / `WHATSAPP_API_URL` / `LLM_API_URL` (se preenchidas) mal formadas → erro.
- **Em produção**, `CORS_ORIGIN` ausente → erro (`CORS_ORIGIN é obrigatório em produção`).
- **Em produção**, `CORS_ORIGIN` contendo `*` → erro (`CORS_ORIGIN não pode conter "*"`).
- Em produção, `REDIS_PASSWORD` vazia → erro (`REDIS_PASSWORD é obrigatório em produção`).
- `REVGAS_MODE=live` sem `REVGAS_ALLOW_LIVE_SALES=true` → erro, em qualquer ambiente, porque `live` cria vendas reais na RevGás.
- Em produção com `REVGAS_MODE` diferente de `live` (vazio também conta), `WHATSAPP_ALLOWED_SENDERS` vazia → erro. Vendas simuladas indicam implantação de teste, que não deve atender desconhecidos.

---

## Checklist de produção

- [ ] `NODE_ENV=production`
- [ ] `CORS_ORIGIN` com as origens reais do front, **sem `*`**
- [ ] `TRUSTED_PROXY` conforme a topologia (IP/CIDR do proxy/LB; contagem de hops não é aceita)
- [ ] `DATABASE_URL` do banco gerenciado
- [ ] `RUN_MIGRATIONS=true` (ou migration como passo do deploy; ver [README](../../../README.md#imagem-de-produção))
- [ ] `REDIS_PASSWORD` definido e `REDIS_TLS=true` (se gerenciado)
- [ ] `REVGAS_API_KEY` (e `REVGAS_ESTABLISHMENT_ID`) via secrets (nunca no repo nem no front)
- [ ] `REVGAS_MODE=hybrid` em demonstração; `live` só com `REVGAS_ALLOW_LIVE_SALES=true` e a decisão de criar vendas reais
- [ ] `WHATSAPP_MODE=live` com token permanente, `WHATSAPP_APP_SECRET` e `WHATSAPP_VERIFY_TOKEN` via secrets
- [ ] `WHATSAPP_ALLOWED_SENDERS` com os números de teste, se as vendas forem simuladas
- [ ] `DOC_TOKEN` definido (ou doc desativada)
- [ ] `PRESSURE_MAX_*` calibrados ao limite de memória do container

> Estas decisões de segurança também estão consolidadas em
> [security/SECURITY.md](../../security/SECURITY.md).


## Métricas

| Variável | Obrigatória | Default | Função e consequências |
| --- | --- | --- | --- |
| `METRICS_ENABLED` | Não | `true` | Liga os eventos do bot e sua limpeza. `false` desliga ambos sem alterar o fluxo. |
| `METRICS_RETENTION_DAYS` | Não | `180` | Inteiro positivo. Eventos anteriores ao limite são removidos ao iniciar e a cada 24 horas; desligado por `SCHEDULERS_ENABLED=false`. |
| `METRICS_QUEUE_SNAPSHOT_SECONDS` | Não | `300` | Inteiro de 30 em diante. Intervalo da fotografia da fila de handoff (`handoff_queue_snapshot`). Só roda com `METRICS_ENABLED=true` e `SCHEDULERS_ENABLED=true`. Com várias instâncias, uma trava no Redis evita fotografias duplicadas. |

O Metabase usa `docker/metabase.env`, ignorado pelo Git. `POSTGRES_PASSWORD` e `MB_DB_PASS` devem ter a mesma senha do banco de configuração; essa credencial é diferente da usada para ler `bot_events`. Setup e catálogo em [metrics.md](../modules/metrics.md).
