# Fluxo de criação de venda — RevGás AI Flow

> Extraído de [revgas-ai-flow.md](revgas-ai-flow.md). Descreve a conversa e a máquina de estados.

O fluxo tem 8 passos e só chama "criar venda" no passo 7, depois do "confirmo" do cliente. Pedido de atendente (e falha ao criar a venda, se o cliente quiser) transfere a conversa para um atendente no Chatwoot (F07, 2026-11-09; ver [Handoff para atendente](#handoff-para-atendente)). Sem o Chatwoot configurado (`CHATWOOT_MODE=off`), o bot volta a responder com o telefone da revenda.

## Diagrama

```mermaid
flowchart TD
    A["1. Cliente manda mensagem<br/>Webhook do WhatsApp chega no backend"] --> B["2. Identificar cliente<br/>API: buscar cliente pelo telefone"]
    B --> C{Cliente existe?}
    C -- não --> D["Coletar nome e CPF"]
    C -- sim --> V["Verificar identidade<br/>CPF completo"]
    D --> F["3. Endereço<br/>CEP ou texto, confirmação; cliente novo é cadastrado aqui"]
    V --> F
    F --> E["4. Produto e quantidade<br/>API: produtos com estoque; quantidade de 1 a 10, até o estoque"]
    E --> G["5. Forma de pagamento<br/>Dinheiro (com troco), Pix, cartão de débito ou cartão de crédito"]
    G --> H["6. Resumo e confirmação<br/>Itens, endereço e total vindo da API"]
    H --> I{Cliente confirmou?}
    I -- "não, corrige" --> X["chooseCorrection<br/>produto, endereço ou pagamento"]
    X --> F
    I -- sim --> J["7. Criar venda<br/>API: criar venda"]
    J --> K{API respondeu 2xx?}
    K -- não --> L["Avisar falha<br/>Tentar de novo (volta ao 7) ou atendente"]
    K -- sim --> M["8. Avisar o cliente<br/>Nº da venda"]
    style J stroke-width:3px
```

## Passo a passo

O estado do pedido (`OrderState.step`) vive no Redis por 15 min. Os valores de `Step` e o que cada um faz:

| Step | O que faz | Entrada esperada |
| --- | --- | --- |
| `askName` | Cliente novo: pede o nome (a IA tira o nome de frases como "meu nome é João Silva") | Texto |
| `askCpf` | Cliente novo: pede o CPF (o cadastro na RevGás acontece depois, ao confirmar o endereço) | Texto (CPF inválido → pede de novo) |
| `confirmCpf` | Cliente existente: pede o CPF completo (ver [Verificação de identidade](#verificação-de-identidade)) | Texto (CPF) / botão (`identity:owner-changed`, `identity:agent`) |
| `offerRepeat` | Cliente verificado: oferece repetir o último pedido (ver [Repetir último pedido](#repetir-último-pedido)) | Botão (`repeat:yes\|new`) |
| `chooseAddress` | Mostra os endereços salvos (≤ 2 em botões "Endereço 1", "Endereço 2" e "Outro endereço", com o endereço completo numerado no corpo; mais em lista). Aceita digitado o número, "Endereço N" ou o endereço | Botão / lista (`address:<i>`, `address:new`) |
| `askNewAddress` | Pede CEP ou endereço completo (ViaCEP ou IA). CEP sozinho com o ViaCEP fora: avisa que não consultou o CEP, pede rua, número e bairro e continua na etapa | Texto |
| `askAddressField` | Pede o campo que faltou no endereço | Texto |
| `confirmAddress` | Confirma o endereço montado | Botão (`address:ok`, `address:retype`) |
| `pickProduct` | Texto livre citou um produto ambíguo: lista só os candidatos | Lista (`product:<id>`) |
| `chooseProduct` | Lista produtos (≤ 10 em lista; acima disso 9 + busca). Nenhum produto disponível: avisa com o botão "Falar com atendente" e o estado não muda | Lista (`product:<id>`, `product:search`) |
| `searchProduct` | Busca produto por texto | Texto |
| `chooseQuantity` | Quantidade em botões (1, 2, outra) | Botão (`qty:*`) |
| `askQuantity` | Quantidade digitada (1 a 10; ver [Limite de quantidade](#limite-de-quantidade)) | Texto numérico |
| `choosePayment` | Formas de pagamento com preço para o produto e o cliente (≤ 3 em botões) | Botão / lista (`pay:<TYPE>`) |
| `askNeedsChange` | Dinheiro: precisa de troco? | Botão (`change:no\|yes`) |
| `askChangeAmount` | Dinheiro: troco para quanto (a partir do total; igual ao total vira sem troco; um valor só, "200 300" não vale; "dinheiro, troco pra 300" já vale na escolha da forma) | Texto numérico |
| `summary` | Itens, endereço, pagamento e total vindo da API. O id de confirmar leva a revisão do resumo e os 8 primeiros caracteres do `cycleId` (`summary:confirm:<revisão>:<ciclo>`); botão de outra revisão, de outro ciclo ou sem a marca do ciclo não confirma e repete o resumo atual | Botão (`summary:confirm:<revisão>:<ciclo>`, `summary:fix`, `summary:cancel`) |
| `chooseCorrection` | O que corrigir | Botão (`fix:product\|address\|payment`); digitando "quantidade" vai direto à quantidade (`fix:quantity`), mantendo produto, endereço e pagamento |
| `creatingSale` | Cria a venda (único POST, sem retry automático) | — |
| `saleFailed` | Falha ao criar: avisa e oferece "Tentar de novo", que recota como o confirmar do resumo (preço igual envia; preço diferente mostra o resumo novo; sem preço volta ao pagamento) | Botão (`retry:sale`) |

Ao concluir, o estado é apagado e o bot envia o número da venda. O status pode ser consultado depois (F05); a API não tem tempo estimado.

### Cadastro de cliente novo

O CPF é pedido em `askCpf`, mas o cliente só é criado na RevGás quando confirma o endereço (`confirmAddress`, em `flow/steps/address/address.step.ts`). O CPF fica no estado só até esse ponto e é apagado logo depois do cadastro; o estado não guarda CPF de cliente conhecido. Se a RevGás diz que o CPF já tem cadastro com outro telefone, o bot abre handoff com motivo `identity_failure` e responde só a mensagem neutra de identidade (`identityHandoff`), sem dizer que o CPF já existe; a nota vai sem pedido nem dados do cliente. Sem canal humano, envia o telefone da revenda (`identityContactStore`). Nos dois casos o estado é apagado e o bot não pede outro CPF. Se a RevGás rejeita o cadastro por outro motivo, volta a `askName`.

### Limite de quantidade

A quantidade vai de 1 a 10 (`MAX_QUANTITY`) e nunca passa do estoque do produto. A checagem fica num ponto só, em `nextStep` (`flow/routing/next-step.ts`), então vale para botão, texto digitado, texto livre da IA e repetir pedido. Acima do estoque, o bot informa o limite e volta a `chooseQuantity`. Acima de 10, avisa que pedidos maiores são atendidos por um atendente e abre handoff com motivo `quantity_limit`; a quantidade pedida fica em `requestedQuantity` e vai na nota, sem reduzir nem vender. Sem canal humano, manda o telefone da revenda e volta a `chooseQuantity`. Decisão de 2026-11-23, revista na T-HAND-06.

### Mensagens simultâneas e trava por telefone

O `ConversationService` processa uma mensagem por vez por telefone (trava no Redis). Se a trava não é obtida em 120 s, o bot não segue sem ela: pede que o cliente reenvie a mensagem. A mesma mensagem (mesmo id) entregue duas vezes é descartada (dedup por 24 h). Erro do Redis ao ler ou gravar o estado do pedido, o bloqueio de CPF ou o estado do handoff não é engolido: o bot responde "instabilidade" e o estado não muda. Limitação conhecida: a trava expira em 120 s e não é renovada, então um turno mais longo que isso pode se sobrepor ao seguinte; a venda continua protegida pelo checkpoint `creatingSale`, gravado antes do POST, e renovar a trava é a correção se o bot rodar em mais de uma instância.

### Regra do `nextStep`

Depois de qualquer etapa, `nextStep` vai para **o que falta no pedido**, nesta ordem: endereço,
produto, quantidade, pagamento. No endereço, a ordem é: rascunho em andamento (`askAddressField`),
texto de endereço pendente (`askNewAddress`, que o transforma em rascunho) e, por fim,
`chooseAddress` se há salvos ou `askNewAddress`. No produto, se há candidatos do texto livre vai
para `pickProduct`; senão, `chooseProduct`. Com tudo
preenchido, calcula a cotação (sem preço para o pagamento → volta a `choosePayment`) e vai para
`askNeedsChange` (dinheiro sem troco definido) ou `summary`. A checagem de quantidade (limite e estoque) também roda aqui. Por isso "Corrigir" limpa só o campo
escolhido e o fluxo retoma dali.

### Comandos globais

Valem em qualquer etapa (`global-commands.ts`), nesta ordem: **emergência de gás** (ver
[Emergência de gás](#emergência-de-gás)), que vem antes de tudo; **palavrão** no texto (ver
[Palavrões](#palavrões)) recebe a resposta de ofensa e a pergunta da etapa; `cancelar` descarta o rascunho (bloqueado em `creatingSale`); sem estado, oferece o botão "Falar com atendente" (`handoff:cancellation`), que abre handoff `sale_cancellation` (o bot nunca cancela venda no ERP); `atendente`/`humano`/`falar com alguem` e o botão "Falar com atendente" (id `handoff:request`) pedem o handoff **direto** (ver [Handoff para atendente](#handoff-para-atendente));
o botão "Fazer pedido" (id `order:start`) inicia o pedido (sem estado) ou repete a pergunta da etapa (com estado);
`desconto`/`promoção` responde que o preço é o da tabela e repete a pergunta; mensagem que não é
texto/botão/lista (áudio, imagem) pede texto e repete a pergunta. O estado não muda, exceto no cancelar.

### Formas de pagamento sem preço

`choosePayment` cota cada forma ativa (`quote`, com o cliente, o produto e a quantidade do pedido) e
mostra só as que têm preço; as opções guardadas em `paymentOptions` são essas. Sem produto no
pedido, mostra todas. Nenhuma com preço: "Estou com instabilidade agora..." e o estado não muda.
Acontece no modo fake e também no `hybrid`, porque lá as formas de pagamento vêm do fake (inclui
cartão de débito) e os acordos de preço vêm da RevGás real; no `live`, quando uma forma ativa não
tem acordo para o produto.

### Palavrões

Antes de qualquer etapa, e também na primeira mensagem, o texto passa por um filtro no código, sem
IA (`src/modules/conversation/flow/understanding/profanity.ts`): lista de palavrões e ofensas em português, comparada por **palavra
inteira**, sem acento e em minúsculas, com letras repetidas juntadas ("porraaa"), troca de
números e símbolos por letras ("p0rra", "c@ralho") e plural simples. Se casar, o bot responde como
na ofensa da IA ("Vamos manter a conversa respeitosa...", com o botão "Falar com atendente" da 2ª
ofensa em diante) e repete a pergunta da etapa, **sem gravar nada**. Assim nome, CPF, rua, bairro,
número e busca de produto nunca recebem palavrão. Só a emergência vem antes ("tá vazando a porra do
gás" é emergência). A ofensa pela IA (`intent: 'offense'`) continua como segunda camada. Ficaram
fora da lista palavras que também são nome, lugar ou animal ("veado", "piranha", "rola", "pica") e
abreviações comuns ("fds"); os testes cobrem nomes e ruas reais com pedaços de palavrão ("Cunha",
"Puttini", "Rua Fodor", "Cuiabá") e os bairros da base.

## Emergência de gás

Mensagem que fala de vazamento ou cheiro de gás (`flow/human-handoff/emergency.ts`, `detectEmergency`) é tratada
**antes de qualquer outro comando e sem IA**, em qualquer etapa e também sem pedido em andamento,
**exceto com o atendente no controle** (handoff `active`, ver abaixo).

- **Detecção:** texto normalizado (sem acento e sem diferenciar maiúsculas). Vale frase como "vazamento", "vazando", "cheiro de gás", "gás escapando", e também a palavra de gás (`gás`, `glp`, `botijão`) a até 4 palavras de um termo de vazamento ("sinto cheiro forte no botijão"). "O gás acabou", "gás de cozinha" e "botijão vazio" não disparam.
- **Resposta:** texto fixo de segurança (feche o registro, não acenda fogo nem mexa em interruptores ou tomadas, abra portas e janelas, saia do local e ligue para os Bombeiros no 193), seguido da resposta do handoff com o motivo `emergency`.
- **Pedido:** o estado não muda. O botão de atendente não é preciso: o cliente já entra na fila (ou recebe o telefone da revenda, se não houver Chatwoot).
- **Já na fila (`queued`):** o texto de segurança e a resposta "Seu atendimento já está na fila..." vão ao cliente como acima, e o bot também deixa a nota interna "Emergência: cliente relatou possível vazamento de gás" na conversa do Chatwoot.
- **Atendente no controle (`active`), decisão do usuário (2026-11-10):** o bot continua em silêncio. Ele não manda o texto de segurança: repassa a mensagem ao atendente como sempre e deixa a nota interna "Emergência: cliente relatou possível vazamento de gás" na conversa (`HandoffService.flagEmergency`). Falha do Chatwoot vira aviso no log e não impede o repasse. É a exceção ao "em qualquer etapa" desta seção.

## Verificação de identidade

Cliente que o telefone já identifica na RevGás precisa digitar o CPF completo antes de ver
endereços ou pedidos (`confirmCpf`, em `flow/steps/customer/customer.step.ts`; regras em `flow/identity/identity.ts`).
O início do pedido e a consulta de status usam a mesma verificação. O telefone pode ter mudado de
dono e pode ter mais de um cadastro: o CPF digitado é comparado com todos os cadastros do telefone,
e o bot nunca escolhe um deles pela última venda.

- **Validade:** 7 dias, guardada no Redis numa chave por telefone com o id do cliente na RevGás. Verificar outro cliente no mesmo telefone substitui o vínculo. Dentro do prazo o `start` pula a pergunta.
- **Acerto:** o CPF bate com exatamente um cadastro. O bot grava o vínculo, zera as tentativas e segue com esse cliente.
- **Erros:** CPF válido que não bate com nenhum cadastro conta como tentativa e mostra os botões "Número mudou de dono" e "Falar com atendente". Na 3ª o telefone fica bloqueado por 1 h e a conversa vai para o atendimento humano. CPF com dígitos inválidos não conta como tentativa: o bot pede de novo, com o botão de atendente.
- **Saída humana (`identity_failure`):** telefone bloqueado, CPF que bate com mais de um cadastro, 3ª tentativa errada ou toque em "Falar com atendente" abrem handoff com o motivo `identity_failure`. A nota nunca leva CPF. Sem atendimento humano disponível, o bot manda o telefone da revenda e não promete ticket.
- **Número mudou de dono:** o botão emite `identity_check` com `owner_changed`, descarta os dados do titular antigo e começa o cadastro de cliente novo (`askName`), mantendo produto e quantidade já ditos. Nada é apagado na RevGás.
- **Cadastro sem CPF:** se nenhum cadastro do telefone tem CPF (e o telefone não está bloqueado), o bot trata como cliente novo: `welcomeNew`, `askName`, `askCpf`, endereço e `POST /customers`, igual ao "Número mudou de dono". Sem acesso administrativo à RevGás não dá para corrigir esses dados, então o cadastro antigo fica intacto: o bot não grava CPF nele e não mostra nome, endereço nem pedidos. "Cadê meu pedido" nesse telefone responde "não encontrei pedido para este número". Limitação conhecida: o telefone passa a ter dois cadastros na RevGás, e a revenda junta os dois depois. Nas conversas seguintes o bot pede o CPF e ele bate só com o cadastro novo.
- **Privacidade:** o estado não guarda CPF nem parte dele. As respostas nunca repetem os dígitos digitados e não revelam se o CPF existe, de quem é ou quantos cadastros o telefone tem.
- **Texto livre:** em `confirmCpf` o bot não chama a IA. Respostas fixas (dúvidas, status do pedido) continuam valendo; o resto repete o pedido do CPF.
- **Métricas:** `identity_check` com `verified`, `failed` ou `owner_changed`, sem id de cliente.
- **Cliente novo:** quem acabou de se cadastrar (digitou o CPF inteiro) já fica verificado por 7 dias; o próximo pedido não pede o CPF.
- **Estado antigo:** um estado gravado antes da mudança em `askCpfPrefix` recomeça pelo `start`.

## Status do pedido

F05 é uma consulta só leitura. Frases como "cadê meu gás", "status do pedido" e "já saiu pra entrega?" acionam o fluxo sem IA; o texto livre também aceita a intenção `order_status`. "Quero um gás" segue como compra nova.

O telefone precisa identificar um cliente com CPF e verificação válida por 7 dias. Sem verificação, o bot pede o CPF completo e consulta logo após o acerto. Telefone desconhecido recebe texto fixo e o botão "Fazer pedido", sem consultar vendas.

A consulta lê até 10 vendas WhatsApp dos últimos 7 dias e mostra a não cancelada mais recente: número, status, entregador e data de entrega quando disponíveis. `OPEN` significa recebido, `ACTIVE` em andamento, `CONFIRM` confirmado, `CHECK` em conferência e `WARNING` com pendência, oferecendo atendente. Status desconhecido fica como em andamento. Não há tempo estimado. Sem venda recente, oferece "Fazer pedido"; falha da RevGás usa a mensagem de indisponibilidade.

O pedido em andamento é preservado. Após responder, o bot repete a pergunta da etapa (o status não é dúvida e não entra no [modo dúvida](#modo-dúvida)); se precisou verificar o CPF, retoma essa mesma etapa. Se a pergunta veio durante a própria confirmação do CPF, o bot responde o status e segue o atendimento do cliente verificado, sem pedir o CPF de novo.

## Repetir último pedido

Depois de verificado (`welcomeKnown`), se o cliente ainda não informou nada do pedido, o bot
oferece repetir o último (`offerRepeat`, em `flow/steps/repeat.step.ts`) com os botões "Repetir" e "Novo pedido".

- **Origem:** a venda não cancelada mais recente do cliente, só se tiver 1 produto, 1 pagamento e endereço completo.
- **Condições:** produto na lista do cliente, forma de pagamento ainda disponível e preço calculado por `tools.quote`. Se algo falhar (inclusive erro numa dessas consultas), segue o fluxo normal sem aviso.
- **Não oferece** se o texto livre inicial já trouxe produto, quantidade, pagamento ou endereço.
- **Repetir** preenche endereço, produto, quantidade, pagamento e preço atual e vai para `nextStep`: o resumo, ou a pergunta de troco se o pagamento for dinheiro. Nunca cria a venda sem o "Confirmar".
- **Novo pedido** segue o fluxo normal.
- **Digitado:** "sim" ou "repetir" valem como o botão "Repetir"; "novo", "novo pedido" ou "não" valem como "Novo pedido" (sem diferenciar maiúsculas nem acentos). Outro texto livre na oferta passa pela IA como em qualquer etapa.

## Lembrete de pedido parado

Se o cliente some no meio do pedido, o bot manda um lembrete aos 10 min sem mensagem dele
(`flow/routing/reminder.ts`, enviado pelo `ReminderScheduler`).

- Uma vez por período parado; nova mensagem do cliente abre um novo período.
- Nunca durante `creatingSale`.
- Repete a pergunta da etapa atual com o aviso de que o pedido fica guardado por mais 5 minutos.
- Não renova o TTL de 15 min do pedido: só mensagem do cliente renova.
- O agendador varre a cada 30 s e fica desligado com `SCHEDULERS_ENABLED=false`.
- **No [modo dúvida](#modo-dúvida)** o agendamento é de 2 min 30 s (`QUESTION_NUDGE_AFTER_MS`, 150.000 ms): sai uma vez "Parece que sua dúvida foi resolvida. Vamos continuar seu pedido?" seguido da pergunta da etapa, e o modo dúvida termina. O aviso não renova o TTL, não grava `reminder_sent` e reagenda o lembrete de 10 min para `lastInboundAt + 600.000 ms`. Também não sai com handoff `queued` ou `active`. Linha do tempo: resposta em t=0, aviso entre 150 e 180 s, lembrete aos 600 s, expiração aos 900 s.

## Handoff para atendente

Guia técnico: [chatwoot.md](../guides/integrations/chatwoot.md). O estado do handoff fica no Redis por
telefone, separado do pedido (que expira em 15 min).

| Estado | Quem fala com o cliente | Como entra | Como sai |
| --- | --- | --- | --- |
| (nenhum) | Bot | n/a | Pedido claro de atendente → `queued`; mensagem humana no Chatwoot → `active` |
| `queued` | Ninguém responde ainda; o bot só avisa que está na fila | Pedido de atendente ou falha da venda | 1ª mensagem humana → `active`; conversa resolvida no Chatwoot ou 72 h → nenhum |
| `active` | Atendente; o bot só repassa ao Chatwoot | 1ª mensagem humana | Conversa resolvida no Chatwoot ou 24 h sem mensagem do atendente → nenhum |

- **Quem entra na fila direto:** só pedido claro. As palavras `atendente`, `humano` e `falar com alguem` (`asksForAgent` em `flow/human-handoff/handoff.ts`), o toque no botão "Falar com atendente" (`handoff:request`, inclusive o da etapa `saleFailed`), a emergência de gás e as exceções comerciais: venda rejeitada pela RevGás (`sale_rejected`), quantidade acima de 10 (`quantity_limit`) e pedido de cancelamento sem rascunho (`sale_cancellation`). Quando **só a IA** acha que o cliente pediu atendente (intenção `handoff`), o bot **não** transfere: oferece o botão e repete a pergunta da etapa, sem mudar o estado. Decisão do usuário (2026-11-15), depois que "não quero tirar minhas dúvidas" em `askNeedsChange` foi lido como pedido de atendente e o cliente entrou na fila.
- **Entrada na fila:** nota interna com o resumo (motivo, etapa, produto, quantidade, endereço, pagamento, total, nome; nunca CPF). Antes da verificação de identidade a nota não leva nome, endereço nem pedido. A resposta ao cliente é só o texto do handoff ("Você está na fila de atendimento...", "Seu atendimento já está na fila..."); fora do horário (`SERVICE_HOURS`) o bot diz quando abre e que a conversa já ficou na fila: a entrada na fila não depende do horário e o "oi" não faz nada especial (cai na regra de `queued` abaixo).
- **Em `queued`** o bot não segue o fluxo do pedido: não lê nem altera o pedido, não chama a IA e não cria venda. Qualquer mensagem (texto, botão ou não suportada) recebe só o aviso de fila, e é espelhada no Chatwoot. A exceção é o aviso de uma venda já criada que não chegou ao cliente (`conversation:sale-notice`): ele sai antes do aviso de fila, para o número da venda não se perder se o handoff expirar sem dono. Se a mensagem for de emergência, a instrução de segurança sai antes do aviso da venda. Com o atendente já na conversa (`active`), o bot não envia o aviso: grava uma nota privada para o atendente informar o número. Os avisos de fila de motivo `customer_request`, `quantity_limit` e `sale_failed` trazem o botão "Voltar ao pedido" (`queue:leave`); o botão ou as frases exatas "voltar", "voltar ao pedido", "sair da fila", "cancelar atendimento" e "quero pedir" chamam `leaveQueue`: nota privada no ticket, conversa `resolved`, estado e thread limpos, evento `handoff_left`, e o bot retoma o pedido salvo ou recomeça no mesmo turno. Venda incerta, rejeitada, cancelamento, falha de identidade e emergência não oferecem a saída (o ticket precisa de um humano); só `queued` sai, com `active` a mensagem segue ao atendente; quem pede atendente de novo recebe "Seu atendimento já está na fila", sem outro ticket nem nota. O lembrete de 10 min também não é enviado em `queued` nem em `active`. A emergência de gás continua valendo (ver [Emergência de gás](#emergência-de-gás)).
- **Em `active`** o pedido e o lembrete são apagados; mensagens do cliente vão só ao Chatwoot (não suportadas viram `[cliente enviou áudio]`); as do atendente chegam como `*Maria (atendente):* ...`. Mensagem de vazamento não recebe o texto de segurança: vai ao atendente com uma nota interna de emergência (ver [Emergência de gás](#emergência-de-gás)).
- **Espelho:** todas as mensagens do cliente e do bot são copiadas para uma conversa do Chatwoot por ciclo, depois do envio ao WhatsApp e sem nunca atrasar a resposta. CPF vira `[CPF ocultado]`; mensagem só de dígitos, quando não há estado anterior (pode ser um CPF digitado fora de etapa), não é espelhada.
- **Chatwoot indisponível ou desligado:** volta ao telefone da revenda (`STORE_PHONE`).

## Texto livre e fallback

A IA (`interpret`) só é chamada quando a etapa não entendeu a mensagem. Botões, listas e
palavras-chave funcionam sem IA, e os comandos globais (inclusive a emergência) vêm antes de tudo.
Código em `flow/understanding/free-text.ts` e `flow/understanding/intent/intent.ts`; o serviço de IA fica em `src/modules/assistant/`.

| Situação | Comportamento |
| --- | --- |
| Botão, lista ou palavra-chave que a etapa entende | Igual antes. Sem IA |
| Comandos globais (emergência, palavrão, cancelar, agradecimento, pausa, atendente, desconto) | Antes de tudo. Sem IA |
| Etapa de botão recebe texto que não entende | IA |
| `askName` | Texto com dígito, palavra de pedido ou `?` → IA; convite para perguntar ("tenho dúvidas") ou pergunta sobre os assuntos ("me resume o que você sabe") → resposta fixa, sem IA; senão, a IA lê o nome (`readName`, ver abaixo); sem IA, validação de nome de sempre |
| `askCpf`, `askQuantity`, `askChangeAmount` | Primeiro a validação de sempre; se falhar e o texto não for só números e pontuação, mas tiver ao menos 2 letras seguidas → IA; senão, o erro de sempre |
| `confirmCpf` | Validação do CPF; respostas fixas sem IA; o resto repete o pedido do CPF. Nunca IA |
| Aceno logo depois da venda (sem estado, até 10 min depois de `Venda criada`; marcador `conversation:recent-sale`) | Só "ok", "blz", "beleza", "certo", "show", "perfeito", "top", "fechou", "ótimo", "legal", "massa", "tá", "tmj" (até 3 palavras desse grupo), emoji de aceno (👍 🙏 ✅...), figurinha ou reação → "Combinado! Quando precisar de gás, é só chamar por aqui." Não abre pedido nem passa pelo fluxo; o turno é registrado e espelhado no Chatwoot. Fora da janela, ou com pedido em andamento, "ok" segue o fluxo de sempre. Áudio e imagem não contam como aceno |
| Botão de um passo antigo sem pedido em andamento (o estado vence em 15 min) | Qualquer botão `pay:`, `qty:`, `summary:` (menos `summary:cancel`), `address:`, `change:`, `fix:`, `product:`, `repeat:`, `retry:`, `register:`, `ambiguous:`, fora da janela de 10 min pós-venda | "Esse pedido não está mais aberto. Vamos começar um novo." (o texto não diz o motivo porque o botão também pode vir de um pedido cancelado ou de um atendimento encerrado) e depois o início normal. Texto solto ("sim", número) não tem sinal confiável sem guardar estado novo, então não ganha o aviso |
| Primeira mensagem (sem estado) | Só cumprimento (`oi`, `ola`, `bom dia`, `boa tarde`, `boa noite`, `opa`, `eai`, `e ai`, `menu`) → `start` sem IA; convite para perguntar ou pergunta sobre os assuntos → resposta fixa, sem IA; texto com 2 letras seguidas → IA antes do `start` |
| Qualquer texto que iria para a IA e é só um convite para perguntar | Convite, sem IA (ver [Dúvidas, preço e guard rails](#dúvidas-preço-e-guard-rails)) |
| `askNewAddress`, `askAddressField` | Só chamam `interpret` depois do toque em "É uma dúvida". Antes de gravar o campo ou chamar `addressFromText`, checam dúvida sem IA (ver [Modo dúvida](#modo-dúvida)): sinal forte → resposta fixa; sinal fraco → botões "É uma dúvida" / "É meu endereço"; senão, o caminho de sempre |
| `searchProduct` | Sem mudança (já recebe texto livre) |
| `creatingSale`, `saleFailed` | Nunca chama a IA |

O que a IA devolve e como vira pedido:

- Saída validada com Zod: `intent`, `topic`, `unknownProduct`, `products`, `quantity`, `payment`, `address`, `newAddress` e `confidence`. As intenções são `order_status`, `order`, `question`, `price`, `handoff`, `off_topic`, `offense` e `other`. `topic` vem em `question` (`hours`, `payments`, `invite`, `capabilities` ou `general`) e em `price` (`delivery_fee`, para taxa de entrega e frete); fora dessas combinações é descartado. `unknownProduct` é o item pedido que não está no catálogo.
- Frase negada não pede nada: o prompt manda classificar "não quero tirar minhas dúvidas" ou "não preciso de atendente" como `other`.
- **Só `order` altera o pedido.** As outras intenções são respondidas pelo roteamento abaixo e o estado não muda ("quanto tá o P13?" não põe o P13 no pedido).
- Confiança abaixo de 0,6 ou falha da IA (`null`) → "Não entendi." e repete a pergunta. O estado não muda.
- Produto e pagamento só entram se existirem em `listProducts` / `listPaymentOptions`. Preço, total e troco nunca vêm da IA.
- Vários produtos que batem → `pickProduct` com a lista filtrada; quantidade e pagamento ditos são mantidos.
- O que o cliente disser **substitui** o que já estava no pedido. O bot responde "Anotado: ..." com o que mudou e `nextStep` pergunta só o que falta.
- Endereço: o texto vira rascunho pelo caminho de sempre (confirmação); "outro endereço" sem texto apaga o endereço e mostra `chooseAddress` ou `askNewAddress`.
- Mensagem que a IA classifica como `other` (sem relação com o pedido e fora das outras intenções) → "Não entendi." Dúvidas, preços e o resto seguem o roteamento da próxima seção.
- Quem quer comprar e também pergunta o preço ou o total ("quero 2 P13, quanto fica no pix?") é `order`: o pedido segue e o total aparece no resumo.

### Dúvidas, preço e guard rails

`routeIntent` (`flow/understanding/intent/intent.ts`) responde pela intenção. Com pedido em andamento, a resposta a uma
**dúvida** (`invite`, `capabilities`, `hours`, `payments`, `general`, `price`, `delivery_fee`) sai
sozinha com o botão "Continuar pedido" (id `order:start`), sem a pergunta da etapa, e o pedido entra no
[modo dúvida](#modo-dúvida); se a resposta oferece atendente, os botões são "Falar com atendente" e
"Continuar pedido"; se passa de 1024 caracteres, vai em texto e os botões seguem em "Quando quiser, é só
continuar o pedido.". As demais respostas (fora do assunto, ofensa, `handoff` só da IA, produto que não
vendemos) continuam seguidas da pergunta da etapa, assim como desconto, agradecimento, status e "Não
entendi". Sem pedido, a resposta sai numa única mensagem
com o botão "Fazer pedido" (id `order:start`); nenhum pedido é criado nem lembrete agendado. Se a
resposta passa de 1024 caracteres (limite do corpo de botões do WhatsApp, por exemplo uma lista de
preços longa), ela vai em texto e os botões seguem numa mensagem curta ("Quer fazer um pedido?", ou
"Quer falar com um atendente ou fazer um pedido?" quando oferece o atendente).

| Intenção | Resposta | Quem responde |
| --- | --- | --- |
| `question`, assunto `hours` | "Nosso horário de atendimento: ..." + "Estamos abertos agora." ou "Estamos fechados agora." Sem `SERVICE_HOURS`: "Não tenho o horário..." + oferta de atendente | Código (`SERVICE_HOURS`), nunca a IA nem a base |
| `question`, assunto `payments` | "Aceitamos: Dinheiro, Pix, Cartão de débito e Cartão de crédito." (formas ativas na RevGás) | Código |
| `question`, assunto `invite` (o cliente só avisa que tem uma dúvida: "tenho dúvidas", "posso perguntar uma coisa?", "quero que você tire dúvidas comigo") | "Claro! Pode perguntar. Consigo te ajudar com horário, entrega, formas de pagamento, vale-gás, troca de botijão e segurança." Não busca na base nem oferece atendente | Texto fixo. Detectado pelo código (`flow/understanding/question/question-invite.ts`, frase inteira, sem IA; aceita interjeição antes, como "mano," ou "meu deus,", as formas "tira/tire/tirar" e até 1 erro de digitação nas palavras-chave) ou pela IA (`topic: 'invite'`) |
| `question`, assunto `capabilities` (o cliente pergunta o que o bot sabe responder: "quais dúvidas posso tirar?", "me resume o que você sabe") | "Posso tirar dúvidas sobre:" + uma linha por assunto + "É só perguntar." Os assuntos são os que o código responde (Horário de atendimento, Formas de pagamento, Preços dos produtos) e os títulos das seções da base (`KnowledgeService.topics()`), que mudam junto com a base depois do `pnpm kb:ingest`. Não passa pela busca nem pelo corte de relevância | Código + títulos da base. Detectado pelo código (`flow/understanding/question/capabilities.ts`, sem IA, com até 1 erro de digitação nas palavras-chave: "Quias dúbidas...") ou pela IA (`topic: 'capabilities'`) |
| `question`, assunto `general` | Resposta a partir da base de conhecimento ([knowledge.md](../guides/modules/knowledge.md)), no formato que o cliente pedir: lista, resumo, tópicos, passo a passo, comparação ("diferença entre P13 e P45"), juntando várias seções ("o que preciso saber antes de pedir?"); pedido de lista ou resumo pode ter até 1200 caracteres, o resto até 600. Sem resposta: "Não tenho essa informação. Quer falar com um atendente?" + botão "Falar com atendente" | Base + IA, com checagens de saída |
| `price` | "Preços de hoje:" + uma linha por produto (`- P13: R$ 110,00` ou `- P13: a partir de R$ 105,00`) + "O total aparece no resumo do pedido." Se o cliente citou produtos do catálogo, só eles. Sem preço: "Não consegui consultar os preços agora..." + oferta | Código, só acordo base da RevGás (nunca o acordo do cliente); a IA só classifica |
| `price`, assunto `delivery_fee` (taxa de entrega, frete, valor da entrega) | "Não tenho o valor da entrega por aqui. O resumo do pedido mostra o total antes de você confirmar. Quer falar com um atendente?" + botão "Falar com atendente". A cotação da RevGás (`Quote`: preço unitário e total) não tem taxa de entrega, então o bot não informa valor | Texto fixo; a IA só classifica |
| `handoff` (só a IA) | "Se quiser falar com um atendente, é só tocar no botão." + botão "Falar com atendente". **Não** entra na fila | Texto fixo. Transferência direta só pelos comandos globais |
| `off_topic` | "Sou o assistente da revenda: posso te ajudar com pedidos e dúvidas sobre gás e entrega." | Texto fixo |
| `offense` | 1ª vez: "Vamos manter a conversa respeitosa. Posso te ajudar com seu pedido de gás." Da 2ª em diante, o mesmo texto com o botão "Falar com atendente" | Texto fixo |
| `order` com produto que não vendemos | "Não temos {item}. Temos: P13, P45, Água 20L." (só letras, números, espaço e hífen, até 30 caracteres). Se outro produto da mesma mensagem foi aceito ("quero P13 e carvão"), o pedido segue e o aviso vem antes: "Não temos carvão. Anotado: Botijão P13." | Código |

- **Oferta de atendente:** o botão "Falar com atendente" (`handoff:request`) vem junto da resposta (com "Continuar pedido" nas dúvidas com pedido aberto; antes da pergunta da etapa nas demais). Só o toque no botão aceita; "sim" digitado não.
- **Cliente travado:** 3 "Não entendi" seguidos viram "Não estou conseguindo entender. Quer falar com um atendente?" com o botão. O contador fica no Redis (TTL 15 min), fora do pedido, e zera quando uma mensagem é entendida.
- **Ofensas:** contador por telefone no Redis (TTL 1 h), fora do pedido. Vale para o palavrão pego pelo código ([Palavrões](#palavrões)) e para a ofensa da IA.
- **Texto guiado:** quando a IA não entende em `askCpf`, `askQuantity` ou `askChangeAmount`, o bot mostra o texto de ajuda da etapa (por exemplo, "Mande a quantidade...") em vez de "Não entendi.", até chegar ao 3º seguido.
- **Limite de IA por telefone:** `AI_CALLS_PER_PHONE_HOUR` (padrão 30 por hora). `interpret` custa 1, ler o nome (`readName`) custa 1, ler endereço em texto livre (`addressFromText`) custa 1 e responder dúvida custa 2; a lista de assuntos não usa IA. Passou do limite ou se o contador falhar, a chamada de IA é bloqueada e o bot continua sem IA com os botões do fluxo (no endereço, pede o endereço de novo). Ver [environment.md](../guides/conventions/environment.md).
- **A base nunca informa** preço, porcentagem, horário de funcionamento nem formas de pagamento; essas respostas vêm do código.

### Modo dúvida

O pedido fica guardado (`questionModeSince` no estado do Redis) enquanto o cliente tira dúvidas; o bot
não pede dados da etapa até o cliente retomar ou ficar 2 min 30 s em silêncio. Detecção em
`flow/understanding/question/question-signal.ts`, sem IA (INV-10, ADR 0022).

- **Entra** quando o bot responde uma dúvida com pedido aberto, quando o cliente toca "É uma dúvida" ou
  com uma frase de pausa como mensagem inteira: "vamos voltar", "voltar", "volta", "pera", "peraí",
  "espera", "calma", "pausa", com "esquece," opcional antes ("esquece, vamos voltar"). A pausa responde
  "Tudo bem, seu pedido fica guardado. Pode perguntar o que quiser." com "Continuar pedido" e não
  descarta nada. Vem depois de cancelar/desistir e agradecimento e antes de atendente. "esquece" ou
  "deixa pra lá" sozinhos continuam descartando o rascunho, inclusive no modo dúvida.
- **Nova dúvida** responde igual e reinicia os 2 min 30 s.
- **Sai** com o toque em "Continuar pedido" (repete a pergunta da etapa com os botões dela), com o aviso
  dos 2 min 30 s ([Lembrete](#lembrete-de-pedido-parado)), sempre que o bot repete a pergunta da etapa
  (agradecimento, desconto, "Não entendi"...) e quando a etapa aceita uma resposta: botão da etapa, CEP
  válido em `askNewAddress`, número ou S/N quando falta o número, ou texto que o `freeText` aplica ao
  pedido.
- **Endereço digitado** (`askNewAddress`, `askAddressField`): antes de gravar o campo ou chamar
  `addressFromText`, o texto é classificado.
  - Sinal forte (convite para perguntar ou pergunta sobre os assuntos, com interjeição e até 1 erro por
    palavra-chave): resposta fixa e modo dúvida. Nada vai ao `draftAddress`, à IA de endereço nem ao
    `interpret`.
  - Sinal fraco (termina com "?", começa com quais/qual/como/quanto/quando/onde/vocês/vcs/posso, ou
    tem "dúvida"/"pergunta") e, no modo dúvida, qualquer texto sem sinal forte ("Rua das Flores"):
    "Não entendi se isso é uma dúvida ou parte do endereço. Qual dos dois?" com "É uma dúvida"
    (`ambiguous:question`) e "É meu endereço" (`ambiguous:address`). O texto fica em `ambiguousText`
    no pedido, nunca em log, evento, Chatwoot ou prompt antes do toque.
  - "É meu endereço" aplica o texto ao campo pendente (ou ao `addressFromText` em `askNewAddress`),
    como antes. "É uma dúvida" passa o texto pelo `interpret` e responde pelo `routeIntent`: preço,
    horário, pagamento e taxa de entrega pelo código; o resto (ou leitura que não é dúvida) pela base de
    conhecimento. Com a IA fora, cai no "não sei" com oferta de atendente e o pedido fica intacto.
  - Endereço comum fora do modo dúvida ("Rua das Flores", "Av. Frei Serafim, 910", CEP, "S/N") é
    gravado como sempre.

**Primeira mensagem só com dúvida.** Se a primeira mensagem é uma dúvida (ou preço, convite para perguntar, pergunta sobre os assuntos, fora do assunto etc.), o bot responde e mostra o botão "Fazer pedido". Não cria pedido nem pede identificação até o cliente tocar. Vale mesmo com palavra de pedido: o prompt manda classificar dúvida, problema ou condição sobre o serviço como `question` ("quero trocar o casco do botijão mas ele está danificado"), e só `order` inicia o cadastro com os dados extraídos.

**Nome com ajuda da IA.** Em `askName`, texto sem dígito, palavra de pedido nem `?` vai para `readName`: a IA devolve o nome dito ("meu nome é João Silva" → "João Silva") e se parece nome de pessoa. O bot aceita só se parecer nome, tiver nome e sobrenome e todas as palavras estiverem no texto do cliente (nome inventado pela IA é recusado); senão, "Preciso do nome completo...". Sem IA (falha, limite por telefone ou modo fake) ou texto com mais de 200 caracteres, vale a validação de sempre (duas palavras com letra, até 100 caracteres). O CPF sai do texto antes do prompt (`removeCpfs`) e palavrão nunca chega aqui (o filtro vem antes).

**Identificação primeiro.** Na primeira mensagem, o que foi dito fica guardado (produto, quantidade, pagamento e
endereço como texto pendente) e o `start` segue: cliente novo dá nome e CPF; cadastrado confirma o CPF completo. A saudação (boas-vindas) vem primeiro, depois o "Anotado: ..." e a pergunta seguinte. Em `askName`, texto com palavra de pedido vale como nome só quando a IA responde com confiança que não é pedido nem pergunta e o texto é um nome válido; com a IA fora do ar ou incerta, o bot diz "Não entendi" e pede o nome de novo. Texto
livre em `askName`/`askCpf` anota os campos, mas repete a pergunta de identificação. Quando o
cliente fica conhecido, o produto guardado é conferido de novo com a lista dele e descartado se não estiver nela.

## Atalhos e transições especiais

- **Fora de ordem (passos 3–5):** se o cliente escreve "2 botijões no Pix pra mesma casa", a IA extrai tudo de uma vez e o bot só pergunta o que faltou (ver [Texto livre e fallback](#texto-livre-e-fallback)).
- **Repetir último pedido:** cliente conhecido e verificado pode ir direto do passo 2 para o passo 6 (ver [Repetir último pedido](#repetir-último-pedido)).
- **Pedido de atendente:** de qualquer estado, entra na fila do Chatwoot (ver [Handoff para atendente](#handoff-para-atendente)); o pedido em andamento não muda. Em `saleFailed` o motivo é `sale_failed`; nas demais, `customer_request`.
- **Falha ao criar a venda (`saleFailed`):** dois botões, "Tentar de novo" e "Falar com atendente". Se a venda foi criada mas o registro posterior no Redis falha, a confirmação com o número da venda ainda é enviada.
- **Pedido de desconto:** resposta fixa ("o preço é o da tabela"); o estado não muda.
- **Dúvida no meio do fluxo:** respondida pela base ou pelo código com o botão "Continuar pedido", sem repetir a pergunta da etapa; o pedido fica guardado no [modo dúvida](#modo-dúvida) (ver [Dúvidas, preço e guard rails](#dúvidas-preço-e-guard-rails)). Sem resposta, oferece o atendente.
- **Emergência de gás:** texto de segurança e fila do atendente, em qualquer etapa; com o atendente no controle (`active`), só repasse e nota interna (ver [Emergência de gás](#emergência-de-gás)).
- **Expiração e lembrete:** o estado no Redis tem TTL de 15 min; se o cliente sumir, o carrinho expira. Aos 10 min sem mensagem, o bot manda um lembrete (ver [Lembrete de pedido parado](#lembrete-de-pedido-parado)).
- **Fallback da IA:** se a IA falhar, demorar, passar do limite por telefone ou não entender, o bot diz "Não entendi." e repete a pergunta com os botões do estado atual (3 seguidos oferecem o atendente).

## Aviso de MVP

A variável `MVP_NOTICE` (padrão `true`) liga o aviso na saudação e na confirmação do pedido. O texto depende do modo:

- vendas simuladas (`REVGAS_MODE` `hybrid` ou `fake`): "ambiente de demonstração do MVP; o pedido é só um teste, nada é registrado, entregue ou cobrado". A confirmação vira "Pedido de demonstração nº ... Total: ...", e a resposta de status do pedido começa com "Pedido de demonstração.";
- `REVGAS_MODE=live`: "ambiente de testes do MVP; o pedido fica registrado no sistema da RevGás para validação, mas nenhuma entrega será feita e nada será cobrado". A confirmação traz o número da venda devolvido pela RevGás.

Com `MVP_NOTICE=false` o aviso some da saudação e, no modo live, da confirmação. Em venda simulada a confirmação continua dizendo que é demonstração, para não afirmar um pedido que não existe.

## Observações sobre o fluxo

- O diagrama não mostra o atalho "repetir último pedido" nem a saída da verificação (telefone da revenda); eles só aparecem no texto.
- "Corrigir" abre `chooseCorrection` (produto, endereço ou pagamento); só o campo escolhido é limpo e `nextStep` retoma dali.
- "Cancelar pedido" no resumo (`summary:cancel`) descarta só o rascunho, que ainda não foi enviado à RevGás.
- O passo 8 envia só o número da venda. A API não tem tempo estimado nem webhook de status comercial; status e entregador (`deliverer_name`, `delivered_at`) dá para ler consultando a venda, pela consulta de status (F05).
- O preço vem dos acordos da RevGás e pode depender da forma de pagamento. Se depender, o passo 4 mostra no máximo um preço de referência e o total definitivo só sai no passo 6, depois do pagamento.
