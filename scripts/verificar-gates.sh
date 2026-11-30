#!/bin/sh
# Gates de verificação do código de produção em src/ (arquivos .ts fora de *.spec.ts).
# Roda na raiz do repositório: pnpm gates. Só lê arquivos; sai com 1 se algum gate reprovar.

cd "$(dirname "$0")/.." || exit 1

falhas=0
LIMITE_LINHAS=200

# Arquivos que já passavam de 200 linhas quando o gate entrou. Arquivo novo não entra aqui sem decisão.
EXCECOES_TAMANHO="
src/modules/conversation/conversation.service.ts
src/modules/conversation/flow/steps/address.step.ts
src/modules/conversation/flow/free-text.ts
src/cli/metrics-seed-demo.data.ts
src/modules/conversation/flow/steps/summary.step.ts
src/modules/conversation/flow/messages.ts
src/modules/conversation/conversation.repository.ts
src/modules/handoff/handoff.service.ts
src/modules/conversation/flow/testing/simulation.ts
src/modules/conversation/flow/typed-answers.ts
src/modules/conversation/flow/testing/arbitraries.ts
src/modules/conversation/flow/steps/product.step.ts
src/integrations/llm/openai-compatible-llm.client.ts
src/modules/conversation/flow/steps/customer.step.ts
src/modules/conversation/flow/option-match.ts
src/config/env.ts
src/integrations/chatwoot/http-chatwoot.client.ts
src/modules/conversation/flow-tools.ts
src/modules/conversation/flow/intent.ts
src/modules/conversation/flow/testing/journeys.ts
src/config/plugins/pino.config.ts
src/infra/cache/redis.service.ts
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

echo "Gate 2: arquivo acima de $LIMITE_LINHAS linhas fora da lista de exceções"
for arquivo in $(producao); do
  linhas=$(wc -l <"$arquivo" | tr -d ' ')
  if [ "$linhas" -gt "$LIMITE_LINHAS" ]; then
    case "$EXCECOES_TAMANHO" in
      *"
$arquivo
"*) ;;
      *)
        echo "$arquivo: $linhas linhas"
        reprovar "arquivo novo acima do limite"
        ;;
    esac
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
