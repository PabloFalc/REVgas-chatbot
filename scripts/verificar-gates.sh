#!/bin/sh
# Gates de verificação do código de produção em src/ (arquivos .ts fora de *.spec.ts).
# Roda na raiz do repositório: pnpm gates. Só lê arquivos; sai com 1 se algum gate reprovar.

cd "$(dirname "$0")/.." || exit 1

falhas=0
LIMITE_LINHAS=200

# Arquivos que já passavam de 200 linhas quando o gate entrou, cada um com teto próprio (arquivo:linhas). Arquivo novo não entra aqui sem decisão; crescer além do teto reprova.
EXCECOES_TAMANHO="
src/modules/conversation/conversation.service.ts:671
src/modules/conversation/flow/steps/address.step.ts:458
src/modules/conversation/flow/free-text.ts:321
src/cli/metrics-seed-demo.data.ts:400
src/modules/conversation/flow/steps/summary.step.ts:390
src/modules/conversation/flow/messages.ts:240
src/modules/conversation/conversation.repository.ts:327
src/modules/handoff/handoff.service.ts:336
src/modules/conversation/flow/testing/simulation.ts:271
src/modules/conversation/flow/typed-answers.ts:243
src/modules/conversation/flow/testing/arbitraries.ts:243
src/modules/conversation/flow/steps/product.step.ts:243
src/integrations/llm/openai-compatible-llm.client.ts:238
src/modules/conversation/flow/steps/customer.step.ts:227
src/modules/conversation/flow/option-match.ts:224
src/config/env.ts:227
src/integrations/chatwoot/http-chatwoot.client.ts:211
src/modules/conversation/flow-tools.ts:210
src/modules/conversation/flow/intent.ts:205
src/modules/conversation/flow/testing/journeys.ts:218
src/config/plugins/pino.config.ts:213
src/infra/cache/redis.service.ts:205
"

producao() {
  find src -name '*.ts' ! -name '*.spec.ts' "$@"
}

reprovar() {
  echo "REPROVOU: $1"
  falhas=1
}

echo "Gate 1: sem any, @ts-ignore e @ts-expect-error em produção"
achados=$(producao -exec grep -nE 'as any|: any|<any>|@ts-ignore|@ts-expect-error' {} + 2>/dev/null)
if [ -n "$achados" ]; then
  echo "$achados"
  reprovar "tipo any ou supressão de erro de tipo"
fi

echo "Gate 2: arquivo acima de $LIMITE_LINHAS linhas, ou acima do teto próprio na lista de exceções"
for arquivo in $(producao); do
  linhas=$(wc -l <"$arquivo" | tr -d ' ')
  teto=$(echo "$EXCECOES_TAMANHO" | awk -F: -v f="$arquivo" '$1 == f { print $2 }')
  if [ -z "$teto" ]; then
    if [ "$linhas" -gt "$LIMITE_LINHAS" ]; then
      echo "$arquivo: $linhas linhas"
      reprovar "arquivo novo acima do limite"
    fi
  elif [ "$linhas" -gt "$teto" ]; then
    echo "$arquivo: $linhas linhas (teto $teto)"
    reprovar "arquivo da lista de exceções acima do teto"
  fi
done

echo "Gate 3: regras de dependência"
achados=$(find src/utils -name '*.ts' ! -name '*.spec.ts' -exec grep -nE "from '(\.\./|src/)" {} + 2>/dev/null)
if [ -n "$achados" ]; then
  echo "$achados"
  reprovar "utils importa fora de utils"
fi
achados=$(find src/integrations -name '*.ts' ! -name '*.spec.ts' -exec grep -nE "from '(\.\./)+modules|from 'src/modules" {} + 2>/dev/null)
if [ -n "$achados" ]; then
  echo "$achados"
  reprovar "integrations importa modules"
fi
achados=$(find src/modules/conversation/flow -name '*.ts' ! -name '*.spec.ts' -exec grep -nE "from '(@nestjs/|ioredis|drizzle-orm|pg')" {} + 2>/dev/null)
if [ -n "$achados" ]; then
  echo "$achados"
  reprovar "flow importa Nest, Redis ou banco"
fi

if [ "$falhas" -eq 0 ]; then
  echo "Todos os gates passaram."
fi
exit "$falhas"
