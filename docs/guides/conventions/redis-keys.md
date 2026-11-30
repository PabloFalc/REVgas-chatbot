# Chaves do Redis e TTLs

Todas as chaves seguem `<prefixo>:<chave>`, em que a chave é, em geral, o telefone do cliente. A tabela lista o prefixo, o TTL, o que a chave guarda e onde o valor é definido. Para conferir as retenções do [ADR 0022](https://github.com/FelipeDuan/revgas-planejamento/blob/main/docs/adr/0022-dados-pessoais-fora-do-llm-e-retencao.md) (vínculo de 7 dias, rascunho de 900 s e deduplicação de 24 h), compare com as linhas `conversation:identity`, `conversation:order` e `whatsapp:inbound`.

Os tempos ficam em segundos e são escritos com `MINUTE_SECONDS`, `HOUR_SECONDS` e `DAY_SECONDS` de `src/utils/duration.ts`.

| Prefixo | TTL | Guarda | Origem |
|---|---|---|---|
| `whatsapp:inbound` | 24 h | Deduplicação da mensagem recebida (`SET NX`) | `conversation.repository.ts` |
| `conversation:order` | 15 min (900 s) | Rascunho do pedido; gravações seguintes mantêm o TTL (`KEEPTTL`) | `conversation.repository.ts` |
| `conversation:lock` | 2 min | Trava de processamento por telefone | `conversation.repository.ts` |
| `conversation:identity` | 7 dias | Vínculo telefone e cliente verificado | `conversation.repository.ts` |
| `conversation:cpf-attempts` | 1 h | Contador de CPF errado | `conversation.repository.ts` |
| `conversation:cpf-blocked` | 1 h | Bloqueio após o limite de CPF errado | `conversation.repository.ts` |
| `conversation:misunderstood` | 15 min | Contador de "não entendi" | `conversation.repository.ts` |
| `conversation:offense` | 1 h | Contador de ofensas | `conversation.repository.ts` |
| `conversation:emergency` | 10 min | Aviso de emergência já enviado | `conversation.repository.ts` |
| `conversation:sale-notice` | 24 h | Aviso pendente de venda | `conversation.repository.ts` |
| `conversation:recent-sale` | 10 min | Marca de que o cliente acabou de fechar uma venda | `conversation.repository.ts` |
| `conversation:reminders` | sem TTL | Conjunto ordenado dos lembretes agendados | `conversation.repository.ts` |
| `handoff:state` | 7 dias | Estado do handoff por telefone | `handoff.repository.ts` |
| `handoff:thread` | 7 dias | Conversa do Chatwoot ligada ao telefone | `handoff.repository.ts` |
| `handoff:contact` | 30 dias | Contato do Chatwoot ligado ao telefone | `handoff.repository.ts` |
| `handoff:desk-event` | 24 h | Deduplicação de evento do Chatwoot | `handoff.repository.ts` |
| `metrics:queue-snapshot` | 0,9 x `METRICS_QUEUE_SNAPSHOT_SECONDS` | Trava da fotografia da fila entre instâncias | `queue-snapshot.scheduler.ts` |
| `assistant:ai-usage` | 1 h | Contador de chamadas de IA por telefone | `ai-usage.repository.ts` |
| `catalog` | 24 h | Cópia do catálogo, atualizada a cada 30 min | `catalog.repository.ts` |

O throttler da API também usa o Redis, mas com chaves e tempos próprios (`rate-limit.guard.ts`).
