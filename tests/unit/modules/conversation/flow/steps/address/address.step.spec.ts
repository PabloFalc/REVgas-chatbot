import {
  type FlowInput,
  type OrderState,
  ToolError,
} from 'src/modules/conversation/flow/flow.types';
import { handoffButton } from 'src/modules/conversation/flow/human-handoff/handoff';
import { msg } from 'src/modules/conversation/flow/messages/messages';
import { buttons, text } from 'src/modules/conversation/flow/messages/replies';
import { asks, handlers } from 'src/modules/conversation/flow/steps/address/address.step';
import { asks as registry } from 'src/modules/conversation/flow/steps/registry';
import {
  CpfTakenError,
  type CustomerCandidate,
  CustomerRejectedError,
} from 'src/modules/customer/contracts/customer.types';
import { handoffNote } from 'src/modules/handoff/contracts/handoff-note';
import type { KnowledgeAnswer } from 'src/modules/knowledge/contracts/knowledge.types';
import { describe, expect, it, vi } from 'vitest';
import {
  createFakeTools,
  FAKE_NOW,
  FAKE_PHONE,
} from '../../../../../../support/modules/conversation/flow/testing/fake-tools';

const say = (body: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'text', text: body },
});
const pick = (id: string): FlowInput => ({
  phone: FAKE_PHONE,
  content: { type: 'choice', id, title: id },
});

const a1 = {
  street: 'Rua das Flores',
  number: '120',
  neighborhood: 'Centro',
  city: 'Teresina',
  state: 'PI',
};
const a2 = { ...a1, street: 'Av. Frei Serafim', number: '900' };
const a3 = { ...a1, street: 'Rua Nova', number: '5' };

const known: OrderState = {
  step: 'chooseAddress',
  customer: { id: 1, name: 'Maria da Silva', tagId: null },
  addresses: [a1, a2],
};

describe('chooseAddress', () => {
  it('até 2 endereços vira botões com endereços numerados no corpo', async () => {
    const result = await asks.chooseAddress?.(known, createFakeTools());
    const reply = result?.replies[0];
    expect(reply?.type).toBe('buttons');
    if (reply?.type !== 'buttons') return;
    expect(reply.buttons.map(b => b.id)).toEqual(['address:0', 'address:1', 'address:new']);
    expect(reply.body).toContain(`1. ${msg.addressFull(a1)}`);
    expect(reply.body).toContain(`2. ${msg.addressFull(a2)}`);
    expect(reply.buttons.every(b => b.title.length <= 20)).toBe(true);
  });

  it('mais de 2 endereços vira lista com até 9 mais outro', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ ...a1, number: String(i) }));
    const result = await asks.chooseAddress?.({ ...known, addresses: many }, createFakeTools());
    const reply = result?.replies[0];
    expect(reply?.type).toBe('list');
    if (reply?.type !== 'list') return;
    const ids = reply.sections[0].rows.map(r => r.id);
    expect(ids).toHaveLength(10);
    expect(ids[8]).toBe('address:8');
    expect(ids[9]).toBe('address:new');
  });

  it('3 endereços já usam lista', async () => {
    const result = await asks.chooseAddress?.(
      { ...known, addresses: [a1, a2, a3] },
      createFakeTools(),
    );
    expect(result?.replies[0].type).toBe('list');
  });

  it('escolher um endereço guarda e segue o fluxo', async () => {
    const result = await handlers.chooseAddress?.(known, pick('address:1'), createFakeTools());
    expect(result?.state?.address).toEqual(a2);
    expect(result?.state?.step).toBe('chooseProduct');
  });

  it('índice inexistente repete a pergunta', async () => {
    const result = await handlers.chooseAddress?.(known, pick('address:7'), createFakeTools());
    expect(result?.state?.step).toBe('chooseAddress');
    expect(result?.state?.address).toBeUndefined();
    expect(result?.replies[0].type).toBe('buttons');
  });

  it('address:new vai pedir o endereço', async () => {
    const result = await handlers.chooseAddress?.(known, pick('address:new'), createFakeTools());
    expect(result?.state?.step).toBe('askNewAddress');
    expect(result?.replies).toEqual([text(msg.askNewAddress)]);
  });
});

describe('chooseAddress com rua igual', () => {
  const longStreet = {
    street: 'Rua Desembargador Freitas',
    number: '100',
    neighborhood: 'Centro',
    city: 'Teresina',
    state: 'PI',
  };
  const sameStreet = { ...longStreet, number: '250', neighborhood: 'Fátima' };
  const twins: OrderState = { ...known, addresses: [longStreet, sameStreet] };

  it('botões de endereço têm títulos únicos mesmo com rua igual', async () => {
    const result = await asks.chooseAddress?.(twins, createFakeTools());
    const reply = result?.replies[0];
    expect(reply?.type).toBe('buttons');
    if (reply?.type !== 'buttons') return;
    expect(reply.buttons).toEqual([
      { id: 'address:0', title: 'Endereço 1' },
      { id: 'address:1', title: 'Endereço 2' },
      { id: 'address:new', title: msg.otherAddress },
    ]);
    expect(reply.body).toContain(`1. ${msg.addressFull(longStreet)}`);
    expect(reply.body).toContain(`2. ${msg.addressFull(sameStreet)}`);
  });

  it("resposta '2' escolhe o segundo endereço", async () => {
    const result = await handlers.chooseAddress?.(twins, say('2'), createFakeTools());
    expect(result?.state?.address).toEqual(sameStreet);
  });

  it.each([
    ['Endereço 2', 1],
    ['endereco 1', 0],
    ['Rua Desembargador Freitas, 250 – Fátima', 1],
  ])('resposta digitada "%s" escolhe o endereço certo', async (raw, index) => {
    const result = await handlers.chooseAddress?.(twins, say(raw), createFakeTools());
    expect(result?.state?.address).toEqual(twins.addresses?.[index]);
  });
});

describe('askNewAddress', () => {
  const state: OrderState = { ...known, step: 'askNewAddress' };

  it('CEP com traço consulta só com dígitos e pede o número', async () => {
    const tools = createFakeTools();
    const result = await handlers.askNewAddress?.(state, say('64000-123'), tools);
    expect(tools.calls).toEqual([{ name: 'addressFromCep', args: ['64000123'] }]);
    expect(result?.state?.step).toBe('askAddressField');
    expect(result?.state?.missingField).toBe('number');
    expect(result?.replies).toEqual([text(msg.askNumber)]);
  });

  it('CEP não encontrado avisa e continua', async () => {
    const tools = createFakeTools({ addressFromCep: async () => null });
    const result = await handlers.askNewAddress?.(state, say('64000123'), tools);
    expect(result?.state?.step).toBe('askNewAddress');
    expect(result?.replies).toEqual([text(msg.cepNotFound)]);
  });

  it('texto livre completo vai para a confirmação', async () => {
    const tools = createFakeTools();
    const result = await handlers.askNewAddress?.(state, say('Rua das Flores 120 Centro'), tools);
    expect(tools.calls[0].name).toBe('addressFromText');
    expect(result?.state?.step).toBe('confirmAddress');
    expect(result?.state?.draftAddress).toEqual(a1);
    expect(result?.replies[0]).toEqual(
      buttons(msg.confirmAddress(a1), [
        { id: 'address:ok', title: msg.addressOk },
        { id: 'address:retype', title: msg.addressRetype },
      ]),
    );
  });

  it('texto livre incompleto pede o campo que falta', async () => {
    const tools = createFakeTools({
      addressFromText: async () => ({ ...a1, neighborhood: undefined }),
    });
    const result = await handlers.askNewAddress?.(state, say('Rua das Flores 120'), tools);
    expect(result?.state?.missingField).toBe('neighborhood');
    expect(result?.replies).toEqual([text(msg.askNeighborhood)]);
  });

  it('CEP com ViaCEP fora pede o endereço por extenso', async () => {
    const tools = createFakeTools({
      addressFromCep: async () => {
        throw new ToolError(new Error('viacep fora'));
      },
    });
    const result = await handlers.askNewAddress?.(state, say('64000-123'), tools);
    expect(result).toEqual({ state, replies: [text(msg.cepLookupUnavailable)] });
    expect(msg.cepLookupUnavailable).toMatch(/rua.*número.*bairro/i);
  });

  it('depois do aviso, endereço por texto segue sem CEP', async () => {
    const tools = createFakeTools({
      addressFromCep: async () => {
        throw new ToolError(new Error('viacep fora'));
      },
    });
    const warned = await handlers.askNewAddress?.(state, say('64000123'), tools);
    const after = warned?.state as OrderState;
    const result = await handlers.askNewAddress?.(after, say('Rua das Flores 120 Centro'), tools);
    expect(result?.state?.step).toBe('confirmAddress');
    expect(result?.state?.draftAddress).toEqual(a1);
    expect(tools.calls.at(-1)).toEqual({
      name: 'addressFromText',
      args: ['Rua das Flores 120 Centro'],
    });
  });

  it('erro que não é de ferramenta no CEP é relançado', async () => {
    const tools = createFakeTools({
      addressFromCep: async () => {
        throw new Error('bug');
      },
    });
    await expect(handlers.askNewAddress?.(state, say('64000123'), tools)).rejects.toThrow('bug');
  });

  it('IA devolvendo null pede o CEP', async () => {
    const tools = createFakeTools({ addressFromText: async () => null });
    const result = await handlers.askNewAddress?.(state, say('sei lá'), tools);
    expect(result?.state?.step).toBe('askNewAddress');
    expect(result?.replies).toEqual([text(msg.didNotUnderstandAddress)]);
  });
});

describe('askNewAddress com texto pendente', () => {
  it('askNewAddress com texto pendente que a IA não entende', async () => {
    const tools = createFakeTools({ addressFromText: async () => null });
    const result = await asks.askNewAddress?.(
      { ...known, step: 'askNewAddress', pendingAddressText: 'blablabla' },
      tools,
    );
    expect(result?.replies).toEqual([text(msg.didNotUnderstandAddress)]);
    expect(result?.state?.step).toBe('askNewAddress');
    expect(result?.state?.pendingAddressText).toBeUndefined();
  });
});

describe('askAddressField', () => {
  const base: OrderState = {
    ...known,
    step: 'askAddressField',
    missingField: 'number',
    draftAddress: { ...a1, number: undefined },
  };

  it('número com complemento separa o complemento', async () => {
    const result = await handlers.askAddressField?.(base, say('120 apto 3'), createFakeTools());
    expect(result?.state?.draftAddress).toMatchObject({ number: '120', complement: 'apto 3' });
    expect(result?.state?.step).toBe('confirmAddress');
  });

  it.each([
    ['nº 120', '120'],
    ['n° 120', '120'],
    ['n. 120', '120'],
    ['n 120', '120'],
    ['num 120', '120'],
    ['numero 120', '120'],
    ['número 120', '120'],
    ['Número: 120', '120'],
    ['é 120', '120'],
    ['eh 120', '120'],
    ['120.', '120'],
    ['120A', '120A'],
  ])('"%s" grava o número %s', async (typed, number) => {
    const result = await handlers.askAddressField?.(base, say(typed), createFakeTools());
    expect(result?.state?.draftAddress?.number).toBe(number);
    expect(result?.state?.draftAddress).not.toHaveProperty('complement');
    expect(result?.state?.step).toBe('confirmAddress');
  });

  it('prefixo com complemento separa os dois', async () => {
    const result = await handlers.askAddressField?.(base, say('nº 120, apto 2'), createFakeTools());
    expect(result?.state?.draftAddress).toMatchObject({ number: '120', complement: 'apto 2' });
  });

  it.each([
    ['casa 3', '3'],
    ['lote 5', '5'],
  ])('"%s" grava o número %s sem repetir o rótulo', async (typed, number) => {
    const result = await handlers.askAddressField?.(base, say(typed), createFakeTools());
    expect(result?.state?.draftAddress?.number).toBe(number);
    expect(result?.state?.draftAddress).not.toHaveProperty('complement');
  });

  it('"apto 12" guarda o apto como complemento e pede o número de novo', async () => {
    const result = await handlers.askAddressField?.(base, say('apto 12'), createFakeTools());
    expect(result?.state?.draftAddress?.number).toBeUndefined();
    expect(result?.state?.draftAddress?.complement).toBe('apto 12');
    expect(result?.state?.step).toBe('askAddressField');
    expect(result?.state?.missingField).toBe('number');
    expect(result?.replies).toEqual([text(msg.askNumberAfterUnit('apto 12'))]);
  });

  it('número depois do "apto 12" mantém o apto no complemento', async () => {
    const tools = createFakeTools();
    const first = await handlers.askAddressField?.(base, say('apto 12'), tools);
    const second = await handlers.askAddressField?.(first?.state ?? base, say('150'), tools);
    expect(second?.state?.draftAddress).toMatchObject({ number: '150', complement: 'apto 12' });
    expect(second?.state?.step).toBe('confirmAddress');
  });

  it('número com complemento longo não é recusado pela quantidade de dígitos', async () => {
    const result = await handlers.askAddressField?.(
      base,
      say('1500, apto 1203 bloco 2'),
      createFakeTools(),
    );
    expect(result?.state?.draftAddress).toMatchObject({
      number: '1500',
      complement: 'apto 1203 bloco 2',
    });
    expect(result?.state?.step).toBe('confirmAddress');
  });

  it.each([
    '64000123',
    '64000-123',
    'nº 64000-123',
    '86999123456',
    '(86) 99912-3456',
    '86 99912-3456',
    '86 9 9912 3456',
  ])('"%s" não vira número', async typed => {
    const result = await handlers.askAddressField?.(base, say(typed), createFakeTools());
    expect(result?.state?.draftAddress?.number).toBeUndefined();
    expect(result?.state?.step).toBe('askAddressField');
  });

  it('s/n vira S/N', async () => {
    const result = await handlers.askAddressField?.(base, say('s/n'), createFakeTools());
    expect(result?.state?.draftAddress?.number).toBe('S/N');
  });

  it('"910?" grava só o número', async () => {
    const result = await handlers.askAddressField?.(base, say('910?'), createFakeTools());
    expect(result?.state?.draftAddress?.number).toBe('910');
    expect(result?.state?.draftAddress).not.toHaveProperty('complement');
    expect(result?.state?.step).toBe('confirmAddress');
  });

  it('número com pergunta no complemento não grava a pergunta', async () => {
    const result = await handlers.askAddressField?.(
      base,
      say('10, quando vocês entregam?'),
      createFakeTools(),
    );
    expect(result?.state?.draftAddress?.number).toBe('10');
    expect(result?.state?.draftAddress).not.toHaveProperty('complement');
    expect(result?.state?.ambiguousText).toBe('quando vocês entregam?');
    expect(result?.replies).toEqual([
      buttons(msg.askIfQuestion, [
        { id: 'ambiguous:question', title: msg.isQuestion },
        { id: 'ambiguous:address', title: msg.isAddress },
      ]),
    ]);
  });

  it('número com pergunta: tocar em "É uma dúvida" responde e segue para a confirmação sem pedir o número', async () => {
    const tools = createFakeTools({
      answerQuestion: async question => {
        tools.calls.push({ name: 'answerQuestion', args: [question] });
        return { kind: 'answered', text: 'Entregamos todos os dias.' } as KnowledgeAnswer;
      },
    });
    const asked = await handlers.askAddressField?.(base, say('10, quando vocês entregam?'), tools);
    const result = await handlers.askAddressField?.(
      asked?.state as OrderState,
      pick('ambiguous:question'),
      tools,
    );
    expect(tools.calls).toContainEqual({
      name: 'answerQuestion',
      args: ['quero saber quando vocês entregam?'.replace('quero saber ', '')],
    });
    expect(result?.replies[0]).toMatchObject({
      type: 'buttons',
      body: 'Entregamos todos os dias.',
    });
    expect(result?.state?.draftAddress?.number).toBe('10');
    expect(result?.state?.ambiguousText).toBeUndefined();
    const resumed = await asks.askAddressField?.(
      { ...(result?.state as OrderState), questionModeSince: undefined },
      tools,
    );
    expect(resumed?.state?.step).toBe('confirmAddress');
  });

  it('número com complemento ambíguo: tocar em "É o endereço" grava o complemento', async () => {
    const asked = await handlers.askAddressField?.(
      base,
      say('10 ao lado da farmácia?'),
      createFakeTools(),
    );
    expect(asked?.state?.ambiguousText).toBe('ao lado da farmácia?');
    const result = await handlers.askAddressField?.(
      asked?.state as OrderState,
      pick('ambiguous:address'),
      createFakeTools(),
    );
    expect(result?.state?.step).toBe('confirmAddress');
    expect(result?.state?.draftAddress).toMatchObject({
      number: '10',
      complement: 'ao lado da farmácia?',
    });
    expect(result?.state?.ambiguousText).toBeUndefined();
  });

  it('número com pergunta fixa responde direto sem gravar a pergunta', async () => {
    const result = await handlers.askAddressField?.(
      base,
      say('10, posso tirar uma dúvida?'),
      createFakeTools(),
    );
    expect(result?.state?.draftAddress?.number).toBe('10');
    expect(result?.state?.draftAddress).not.toHaveProperty('complement');
    expect(result?.state?.ambiguousText).toBeUndefined();
  });

  it('número com complemento de endereço continua gravando o complemento', async () => {
    const result = await handlers.askAddressField?.(base, say('10, apto 3'), createFakeTools());
    expect(result?.state?.draftAddress).toMatchObject({ number: '10', complement: 'apto 3' });
  });

  it('"10 casa B" continua gravando o complemento', async () => {
    const result = await handlers.askAddressField?.(base, say('10 casa B'), createFakeTools());
    expect(result?.state?.draftAddress).toMatchObject({ number: '10', complement: 'casa B' });
  });

  it('número inválido repete a pergunta', async () => {
    const result = await handlers.askAddressField?.(base, say('perto da praça'), createFakeTools());
    expect(result?.state?.step).toBe('askAddressField');
    expect(result?.replies).toEqual([text(msg.askNumber)]);
  });

  it('campo de texto aceita texto e segue para o próximo faltante', async () => {
    const state: OrderState = {
      ...base,
      missingField: 'street',
      draftAddress: { number: '10', city: 'Teresina', state: 'PI' },
    };
    const result = await handlers.askAddressField?.(state, say('Rua Nova'), createFakeTools());
    expect(result?.state?.draftAddress?.street).toBe('Rua Nova');
    expect(result?.state?.missingField).toBe('neighborhood');
  });
});

describe('confirmAddress', () => {
  const newCustomer: OrderState = {
    step: 'confirmAddress',
    customer: { name: 'Joana Lima', cpf: '12345678909' },
    draftAddress: a1,
  };

  it('retype limpa o rascunho e pede o endereço', async () => {
    const result = await handlers.confirmAddress?.(
      newCustomer,
      pick('address:retype'),
      createFakeTools(),
    );
    expect(result?.state?.step).toBe('askNewAddress');
    expect(result?.state?.draftAddress).toBeUndefined();
  });

  it('ok de cliente novo cria o cadastro e segue o fluxo', async () => {
    const tools = createFakeTools();
    const result = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    expect(tools.calls).toEqual([
      {
        name: 'createCustomer',
        args: [{ phone: FAKE_PHONE, name: 'Joana Lima', cpf: '12345678909', address: a1 }],
      },
      { name: 'markVerified', args: [FAKE_PHONE, 2] },
    ]);
    expect(result?.state?.customer).toEqual({ id: 2, name: 'Joana Lima', tagId: null });
    expect(result?.state?.address).toEqual(a1);
    expect(result?.state?.draftAddress).toBeUndefined();
    expect(result?.state?.step).toBe('chooseProduct');
  });

  it('falha logo após criar o cadastro guarda o cliente criado e avisa indisponível', async () => {
    const tools = createFakeTools();
    const original = registry.chooseProduct;
    registry.chooseProduct = async () => {
      throw new ToolError(new Error('fora'));
    };
    let result: Awaited<ReturnType<NonNullable<typeof handlers.confirmAddress>>> | undefined;
    try {
      result = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    } finally {
      registry.chooseProduct = original;
    }
    expect(result?.replies).toEqual([text(msg.unavailable)]);
    expect(result?.state).toMatchObject({
      step: 'chooseProduct',
      customer: { id: 2, tagId: null },
      address: a1,
    });
    expect(result?.state?.draftAddress).toBeUndefined();
  });

  it('ok de cliente conhecido não cria cadastro', async () => {
    const tools = createFakeTools();
    const state: OrderState = { ...known, step: 'confirmAddress', draftAddress: a3 };
    const result = await handlers.confirmAddress?.(state, pick('address:ok'), tools);
    expect(tools.calls).toEqual([]);
    expect(result?.state?.address).toEqual(a3);
  });

  it('CPF já cadastrado abre handoff com mensagem neutra', async () => {
    const createCustomer = async () => {
      throw new ToolError(new CpfTakenError());
    };
    const findCustomers = async () => [];
    const tools = createFakeTools({ createCustomer, findCustomers });
    const result = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    expect(result).toEqual({
      state: null,
      replies: [text(msg.identityHandoff), text(msg.handoffQueued)],
    });
    const requests = tools.calls.filter(call => call.name === 'requestHandoff');
    expect(requests).toEqual([
      {
        name: 'requestHandoff',
        args: [{ phone: FAKE_PHONE, reason: 'identity_failure', summary: null }],
      },
    ]);
    const note = handoffNote('identity_failure', null);
    const said = JSON.stringify(result?.replies);
    for (const leaked of ['12345678909', '123.456', 'Joana', 'Rua das Flores']) {
      expect(said).not.toContain(leaked);
      expect(note).not.toContain(leaked);
    }
    expect(said).not.toMatch(/cadastr|outro telefone|já tem/i);

    const offline = createFakeTools({
      createCustomer,
      findCustomers,
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
    });
    const fallback = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), offline);
    expect(fallback).toEqual({
      state: null,
      replies: [
        text('Não consegui confirmar seus dados por aqui. Fale com a revenda: 86999990000.'),
      ],
    });
    expect(JSON.stringify(fallback?.replies)).not.toMatch(/fila|cadastr|outro telefone/i);
  });

  it('CPF já cadastrado também é reconhecido sem o ToolError', async () => {
    const tools = createFakeTools({
      createCustomer: async () => {
        throw new CpfTakenError();
      },
      findCustomers: async () => [],
    });
    const result = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    expect(result?.state).toBeNull();
  });

  it('erro de ferramenta desconhecido é relançado', async () => {
    const tools = createFakeTools({
      createCustomer: async () => {
        throw new ToolError(new Error('fora'));
      },
    });
    const failure = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ToolError);
    expect((failure as ToolError).cause).not.toBeInstanceOf(ToolError);
    expect((failure as ToolError).cause).toEqual(new Error('fora'));
    expect((failure as ToolError).state).toEqual({ ...newCustomer, registerPending: true });
  });

  it('falha ao marcar verificado não impede o pedido do cliente criado', async () => {
    const tools = createFakeTools({
      markVerified: async () => {
        throw new ToolError(new Error('redis fora'));
      },
    });
    const result = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    expect(result?.state?.customer).toMatchObject({ id: 2 });
    expect(result?.state?.step).toBe('chooseProduct');
  });

  it('cadastro que falha não marca verificado', async () => {
    const tools = createFakeTools({
      createCustomer: async () => {
        throw new ToolError(new CpfTakenError());
      },
      findCustomers: async () => [],
    });
    await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    expect(tools.calls.map(call => call.name)).not.toContain('markVerified');
  });
});

describe('confirmAddress: recusa e reenvio do cadastro', () => {
  const newCustomer: OrderState = {
    step: 'confirmAddress',
    customer: { name: 'Joana Lima', cpf: '12345678909' },
    draftAddress: a1,
  };
  const rejected = async () => {
    throw new ToolError(new CustomerRejectedError());
  };
  const taken = async () => {
    throw new ToolError(new CpfTakenError());
  };
  const sameCpf = { id: 7, name: 'Joana Lima', cpf: '12345678909', tagId: 3 };
  const otherCpf = { id: 8, name: 'Pessoa Ficticia', cpf: '11144477735', tagId: null };
  const leaks = ['12345678909', '123.456', '11144477735', 'Pessoa Ficticia'];
  const pending: OrderState = { ...newCustomer, registerPending: true };

  it('cadastro recusado mantém o endereço e oferece atendente', async () => {
    const tools = createFakeTools({ createCustomer: rejected });
    const result = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    expect(result?.state).toMatchObject({
      step: 'confirmAddress',
      customer: { name: 'Joana Lima', cpf: '12345678909' },
      draftAddress: a1,
      registerAttempts: 1,
    });
    expect(result?.replies).toEqual([
      buttons(msg.registerFailed, [
        { id: 'register:fix', title: 'Corrigir dados' },
        handoffButton(),
      ]),
    ]);
    expect(JSON.stringify(result?.replies)).not.toContain('12345678909');
    expect(tools.calls.map(call => call.name)).not.toContain('requestHandoff');

    const fix = await handlers.confirmAddress?.(
      result?.state as OrderState,
      pick('register:fix'),
      tools,
    );
    expect(fix?.state).toMatchObject({ step: 'askName', draftAddress: a1, registerAttempts: 1 });
    expect(fix?.replies).toEqual([text(msg.askName)]);
  });

  it('segunda recusa abre handoff de identidade sem CPF', async () => {
    const tools = createFakeTools({ createCustomer: rejected });
    const first = await handlers.confirmAddress?.(newCustomer, pick('address:ok'), tools);
    const second = await handlers.confirmAddress?.(
      first?.state as OrderState,
      pick('address:ok'),
      tools,
    );
    expect(second).toEqual({
      state: null,
      replies: [text(msg.identityHandoff), text(msg.handoffQueued)],
    });
    const requests = tools.calls.filter(call => call.name === 'requestHandoff');
    expect(requests).toHaveLength(1);
    const request = requests[0].args[0] as Parameters<typeof tools.requestHandoff>[0];
    expect(request.reason).toBe('identity_failure');
    const note = handoffNote(request.reason, request.summary);
    for (const leaked of [...leaks, 'Joana']) {
      expect(JSON.stringify(request)).not.toContain(leaked);
      expect(note).not.toContain(leaked);
      expect(JSON.stringify(second?.replies)).not.toContain(leaked);
    }
  });

  it('409 depois de timeout recupera o cadastro pelo CPF completo e segue o pedido', async () => {
    const tools = createFakeTools({
      createCustomer: taken,
      findCustomers: async phone => {
        tools.calls.push({ name: 'findCustomers', args: [phone] });
        return [sameCpf];
      },
    });
    const result = await handlers.confirmAddress?.(pending, pick('address:ok'), tools);
    const names = tools.calls.map(call => call.name);
    expect(names).not.toContain('requestHandoff');
    expect(names).not.toContain('registerCpfMismatch');
    expect(tools.calls).toContainEqual({ name: 'findCustomers', args: [FAKE_PHONE] });
    expect(tools.calls).toContainEqual({ name: 'markVerified', args: [FAKE_PHONE, 7] });
    expect(result?.state).toMatchObject({
      step: 'chooseProduct',
      customer: { id: 7, name: 'Joana Lima', tagId: 3 },
      address: a1,
    });
    expect(result?.state?.draftAddress).toBeUndefined();
  });

  it('409 com CPF de outro cadastro continua no handoff neutro', async () => {
    const cases: [OrderState, CustomerCandidate[]][] = [
      [pending, [otherCpf]],
      [pending, [sameCpf, { ...sameCpf, id: 9 }]],
      [pending, []],
      [newCustomer, [sameCpf]],
    ];
    for (const [state, found] of cases) {
      const tools = createFakeTools({ createCustomer: taken, findCustomers: async () => found });
      const result = await handlers.confirmAddress?.(state, pick('address:ok'), tools);
      expect(result).toEqual({
        state: null,
        replies: [text(msg.identityHandoff), text(msg.handoffQueued)],
      });
      const names = tools.calls.map(call => call.name);
      expect(names).not.toContain('markVerified');
      expect(names).not.toContain('registerCpfMismatch');
      expect(tools.calls.filter(call => call.name === 'requestHandoff')).toEqual([
        {
          name: 'requestHandoff',
          args: [{ phone: FAKE_PHONE, reason: 'identity_failure', summary: null }],
        },
      ]);
      const said = JSON.stringify(result?.replies);
      for (const leaked of leaks) expect(said).not.toContain(leaked);
      expect(said).not.toMatch(/cadastr|outro telefone|já tem/i);
    }
  });

  it('busca do cadastro fora do ar depois do 409 avisa indisponível sem handoff', async () => {
    const tools = createFakeTools({
      createCustomer: taken,
      findCustomers: async () => {
        throw new ToolError(new Error('fora'));
      },
    });
    await expect(
      handlers.confirmAddress?.(pending, pick('address:ok'), tools),
    ).rejects.toBeInstanceOf(ToolError);
    const names = tools.calls.map(call => call.name);
    expect(names).not.toContain('requestHandoff');
    expect(names).not.toContain('markVerified');
  });

  it('texto "corrigir dados" depois da recusa leva ao nome e, sem recusa, refaz o endereço', async () => {
    const tools = createFakeTools();
    const afterRejection = { ...newCustomer, registerAttempts: 1 };
    const fix = await handlers.confirmAddress?.(afterRejection, say('corrigir dados'), tools);
    expect(fix?.state).toMatchObject({ step: 'askName', draftAddress: a1, registerAttempts: 1 });
    expect(fix?.replies).toEqual([text(msg.askName)]);

    const retype = await handlers.confirmAddress?.(newCustomer, say('corrigir dados'), tools);
    expect(retype?.state?.step).toBe('askNewAddress');
    expect(retype?.state?.draftAddress).toBeUndefined();
  });

  it.each(['corrigir o endereço', 'quero corrigir o endereço', 'corrige endereço'])(
    '"%s" depois da recusa refaz o endereço em vez de voltar ao nome',
    async raw => {
      const afterRejection = { ...newCustomer, registerAttempts: 1 };
      const result = await handlers.confirmAddress?.(afterRejection, say(raw), createFakeTools());
      expect(result?.state?.step).toBe('askNewAddress');
      expect(result?.state?.draftAddress).toBeUndefined();
      expect(result?.state?.customer).toEqual(newCustomer.customer);
    },
  );

  it('register:fix com cliente já verificado é ignorado', async () => {
    const tools = createFakeTools();
    const verified: OrderState = {
      ...known,
      step: 'confirmAddress',
      draftAddress: a3,
      registerAttempts: 1,
    };
    const result = await handlers.confirmAddress?.(verified, pick('register:fix'), tools);
    expect(result?.state?.step).toBe('confirmAddress');
    expect(result?.state?.customer).toEqual(known.customer);
    expect(tools.calls).toEqual([]);
  });

  it('CEN-FLOW-02: falha de identidade sem telefone da loja não interpola valor ausente', async () => {
    const tools = createFakeTools({
      createCustomer: rejected,
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
      storePhone: undefined,
    });
    const result = await handlers.confirmAddress?.(
      { ...newCustomer, registerAttempts: 1 },
      pick('address:ok'),
      tools,
    );
    expect(result).toEqual({
      state: null,
      replies: [text('Não consegui confirmar seus dados por aqui. Fale direto com a revenda.')],
    });
    expect(JSON.stringify(result?.replies)).not.toMatch(/undefined|null|\d|fila/);
  });

  it('segunda recusa com atendimento indisponível passa o contato da loja', async () => {
    const tools = createFakeTools({
      createCustomer: rejected,
      requestHandoff: async () => ({ status: 'unavailable', open: true, nextOpening: null }),
    });
    const result = await handlers.confirmAddress?.(
      { ...newCustomer, registerAttempts: 1 },
      pick('address:ok'),
      tools,
    );
    expect(result).toEqual({
      state: null,
      replies: [
        text('Não consegui confirmar seus dados por aqui. Fale com a revenda: 86999990000.'),
      ],
    });
  });
});

describe('confirmAddress com produto oferecido', () => {
  it('cliente novo reconfere o produto com o cliente criado', async () => {
    const p13 = { id: 1, name: 'Botijão P13' };
    const tools = createFakeTools({ listProducts: async () => [{ id: 2, name: 'Botijão P45' }] });
    const spy = vi.spyOn(tools, 'listProducts');
    const state: OrderState = {
      step: 'confirmAddress',
      customer: { name: 'Joana Lima', cpf: '12345678909' },
      draftAddress: a1,
      product: p13,
      quantity: 2,
    };
    const result = await handlers.confirmAddress?.(state, pick('address:ok'), tools);
    expect(spy).toHaveBeenCalledWith({ id: 2, tagId: null });
    expect(result?.state?.product).toBeUndefined();
    expect(result?.state?.quantity).toBeUndefined();
  });
});

describe('endereço digitado, sem IA', () => {
  const single: OrderState = { ...known, addresses: [a1] };
  const interprets = (tools: ReturnType<typeof createFakeTools>) =>
    tools.calls.filter(call => call.name === 'interpret');

  it.each(['sim', 'esse', 'esse mesmo', 'meu endereço', 'o de sempre', '1', 'pode ser'])(
    '"%s" seleciona o único endereço salvo sem chamar o LLM',
    async raw => {
      const tools = createFakeTools();
      const result = await handlers.chooseAddress?.(single, say(raw), tools);
      expect(result?.state?.address).toEqual(a1);
      expect(result?.state?.step).not.toBe('chooseAddress');
      expect(interprets(tools)).toEqual([]);
    },
  );

  it('com dois endereços, o número escolhe', async () => {
    const tools = createFakeTools();
    const result = await handlers.chooseAddress?.(known, say('2'), tools);
    expect(result?.state?.address).toEqual(a2);
    expect(interprets(tools)).toEqual([]);
  });

  it('com dois endereços, "sim" não escolhe e pergunta de novo sem LLM', async () => {
    const tools = createFakeTools();
    const result = await handlers.chooseAddress?.(known, say('sim'), tools);
    expect(result?.state?.address).toBeUndefined();
    expect(result?.state?.step).toBe('chooseAddress');
    expect(result?.replies[0]).toEqual(text(msg.ambiguousChoice));
    expect(interprets(tools)).toEqual([]);
  });

  it.each(['outro endereço', 'outro', 'novo endereço', 'não'])(
    '"%s" abre o cadastro de novo endereço',
    async raw => {
      const tools = createFakeTools();
      const result = await handlers.chooseAddress?.(known, say(raw), tools);
      expect(result?.state?.step).toBe('askNewAddress');
      expect(interprets(tools)).toEqual([]);
    },
  );

  it('"2" com um só endereço não escolhe por posição', async () => {
    const tools = createFakeTools();
    const result = await handlers.chooseAddress?.(single, say('2'), tools);
    expect(result?.state?.address).toBeUndefined();
  });

  it('frase com produto e "para meu endereço" não repete a pergunta do endereço', async () => {
    const tools = createFakeTools({
      interpret: async () => ({
        intent: 'order',
        products: ['Botijão P13'],
        quantity: 1,
        confidence: 0.9,
      }),
    });
    const result = await handlers.chooseAddress?.(
      single,
      say('quero um p13 para meu endereço'),
      tools,
    );
    expect(result?.state?.address).toEqual(a1);
    expect(result?.state?.step).not.toBe('chooseAddress');
    expect(result?.state?.product).toMatchObject({ name: 'Botijão P13' });
  });

  it('frase com "meu endereço" que o LLM não aplica ainda seleciona o único endereço', async () => {
    const tools = createFakeTools();
    const result = await handlers.chooseAddress?.(
      single,
      say('pode mandar no meu endereço, tá?'),
      tools,
    );
    expect(result?.state?.address).toEqual(a1);
  });

  it('confirmAddress: "sim" confirma e "corrigir" digita de novo, sem LLM', async () => {
    const draft: OrderState = {
      step: 'confirmAddress',
      customer: { id: 1, name: 'Maria da Silva', tagId: null },
      draftAddress: a3,
    };
    const tools = createFakeTools();
    const ok = await handlers.confirmAddress?.(draft, say('sim'), tools);
    expect(ok?.state?.address).toEqual(a3);
    const retype = await handlers.confirmAddress?.(draft, say('corrigir'), tools);
    expect(retype?.state?.step).toBe('askNewAddress');
    const no = await handlers.confirmAddress?.(draft, say('não'), tools);
    expect(no?.state?.step).toBe('askNewAddress');
    expect(interprets(tools)).toEqual([]);
  });
});

describe('dúvida no meio do endereço', () => {
  const joana = { name: 'Joana Lima', cpf: '12345678909' };
  const draft = { city: 'Teresina', state: 'PI' };
  const onStreet: OrderState = {
    step: 'askAddressField',
    customer: joana,
    missingField: 'street',
    draftAddress: draft,
  };
  const onNumber: OrderState = {
    ...onStreet,
    missingField: 'number',
    draftAddress: { ...draft, street: 'Rua das Flores' },
  };
  const onNeighborhood: OrderState = {
    ...onStreet,
    missingField: 'neighborhood',
    draftAddress: { ...draft, street: 'Rua das Flores', number: '910' },
  };
  const onNew: OrderState = { step: 'askNewAddress', customer: joana };
  const asked = '2026-10-21T14:58:00.000Z';
  const resume = { id: 'order:start', title: msg.resumeOrder };
  const handoff = { id: 'handoff:request', title: msg.talkToAgent };
  const ambiguity = buttons(msg.askIfQuestion, [
    { id: 'ambiguous:question', title: msg.isQuestion },
    { id: 'ambiguous:address', title: msg.isAddress },
  ]);
  const names = (tools: ReturnType<typeof createFakeTools>) => tools.calls.map(call => call.name);

  it('pergunta sobre os assuntos na rua responde e não grava a rua', async () => {
    const tools = createFakeTools();
    const result = await handlers.askAddressField?.(
      onStreet,
      say('Quais dúvidas voce pode tiar apra mim'),
      tools,
    );
    expect(result?.state?.draftAddress).toEqual(draft);
    expect(result?.state?.step).toBe('askAddressField');
    expect(result?.state?.questionModeSince).toBe(FAKE_NOW.toISOString());
    expect(result?.replies).toHaveLength(1);
    expect(result?.replies[0]).toMatchObject({ type: 'buttons', buttons: [resume] });
    expect(names(tools)).not.toContain('interpret');
    expect(names(tools)).not.toContain('answerQuestion');
  });

  it('convite com interjeição no bairro responde e não grava o bairro', async () => {
    const tools = createFakeTools();
    const result = await handlers.askAddressField?.(
      onNeighborhood,
      say('mano, tire minhas dúvidas'),
      tools,
    );
    expect(result?.state?.draftAddress).toEqual(onNeighborhood.draftAddress);
    expect(result?.state?.missingField).toBe('neighborhood');
    expect(result?.replies).toEqual([buttons(msg.questionInvite, [resume])]);
    expect(tools.calls).toEqual([]);
  });

  it('dúvida com erro de digitação no endereço novo não chama addressFromText', async () => {
    const tools = createFakeTools();
    const result = await handlers.askNewAddress?.(
      onNew,
      say('Quias dúbidas voce pode tirar para mim?'),
      tools,
    );
    expect(names(tools)).not.toContain('addressFromText');
    expect(names(tools)).not.toContain('interpret');
    expect(result?.state?.draftAddress).toBeUndefined();
    expect(result?.state?.step).toBe('askNewAddress');
    expect(result?.replies[0]).toMatchObject({ type: 'buttons', buttons: [resume] });
  });

  it('texto ambíguo no endereço pergunta com dois botões e não chama a IA', async () => {
    const tools = createFakeTools();
    const phrase = 'liste para mim as dúvidas que pode tirar de mim';
    const result = await handlers.askAddressField?.(onStreet, say(phrase), tools);
    expect(result?.replies).toEqual([ambiguity]);
    expect(result?.state).toEqual({ ...onStreet, ambiguousText: phrase });
    expect(tools.calls).toEqual([]);

    const onNewTools = createFakeTools();
    const question = 'vocês entregam no domingo?';
    const fromNew = await handlers.askNewAddress?.(onNew, say(question), onNewTools);
    expect(fromNew?.replies).toEqual([ambiguity]);
    expect(fromNew?.state).toEqual({ ...onNew, ambiguousText: question });
    expect(onNewTools.calls).toEqual([]);
  });

  it('"É meu endereço" aplica o texto guardado ao campo', async () => {
    const result = await handlers.askAddressField?.(
      { ...onStreet, ambiguousText: 'Rua da Dúvida', questionModeSince: asked },
      pick('ambiguous:address'),
      createFakeTools(),
    );
    expect(result?.state?.draftAddress?.street).toBe('Rua da Dúvida');
    expect(result?.state?.missingField).toBe('number');
    expect(result?.state?.ambiguousText).toBeUndefined();
    expect(result?.state?.questionModeSince).toBeUndefined();
    expect(result?.replies).toEqual([text(msg.askNumber)]);

    const tools = createFakeTools();
    const fromNew = await handlers.askNewAddress?.(
      { ...onNew, ambiguousText: 'Rua das Flores 120 Centro?' },
      pick('ambiguous:address'),
      tools,
    );
    expect(tools.calls).toEqual([
      { name: 'addressFromText', args: ['Rua das Flores 120 Centro?'] },
    ]);
    expect(fromNew?.state?.step).toBe('confirmAddress');
    expect(fromNew?.state?.ambiguousText).toBeUndefined();
  });

  it('"É uma dúvida" responde o texto guardado e entra no modo dúvida', async () => {
    const tools = createFakeTools({
      answerQuestion: async question => {
        tools.calls.push({ name: 'answerQuestion', args: [question] });
        return { kind: 'answered', text: 'Entregamos todos os dias.' } as KnowledgeAnswer;
      },
    });
    const result = await handlers.askAddressField?.(
      { ...onNumber, ambiguousText: 'vocês entregam no domingo?' },
      pick('ambiguous:question'),
      tools,
    );
    expect(result?.replies).toEqual([buttons('Entregamos todos os dias.', [resume])]);
    expect(result?.state).toEqual({ ...onNumber, questionModeSince: FAKE_NOW.toISOString() });
    expect(tools.calls).toContainEqual({
      name: 'answerQuestion',
      args: ['vocês entregam no domingo?'],
    });
  });

  it('"É uma dúvida" sobre preço responde com os preços e "Continuar pedido"', async () => {
    const p13 = { id: 1, name: 'Botijão P13' };
    const prices = [{ product: p13, minPrice: 110, varies: false }];
    const question = 'quanto custa o P13?';
    const tools = createFakeTools({
      interpret: async raw => {
        tools.calls.push({ name: 'interpret', args: [raw] });
        return { intent: 'price', products: ['Botijão P13'], confidence: 0.9 };
      },
      basePrices: async () => prices,
    });
    const result = await handlers.askAddressField?.(
      { ...onStreet, ambiguousText: question },
      pick('ambiguous:question'),
      tools,
    );
    expect(result?.replies).toEqual([buttons(msg.prices(prices), [resume])]);
    expect(result?.state).toEqual({ ...onStreet, questionModeSince: FAKE_NOW.toISOString() });
    expect(tools.calls).toContainEqual({ name: 'interpret', args: [question] });
    expect(names(tools)).not.toContain('answerQuestion');
    expect(names(tools)).not.toContain('addressFromText');
  });

  it('"É uma dúvida" com leitura que não é dúvida cai na base', async () => {
    const tools = createFakeTools({
      interpret: async () => ({ intent: 'order', products: ['Botijão P13'], confidence: 0.9 }),
    });
    const result = await handlers.askNewAddress?.(
      { ...onNew, ambiguousText: 'quero um P13?' },
      pick('ambiguous:question'),
      tools,
    );
    expect(result?.replies).toEqual([buttons(msg.notKnown, [handoff, resume])]);
    expect(result?.state).toEqual({ ...onNew, questionModeSince: FAKE_NOW.toISOString() });
    expect(result?.state?.product).toBeUndefined();
    expect(tools.calls).toContainEqual({ name: 'answerQuestion', args: ['quero um P13?'] });
  });

  it('no modo dúvida, CEP válido retoma o endereço', async () => {
    const tools = createFakeTools();
    const result = await handlers.askNewAddress?.(
      { ...onNew, questionModeSince: asked },
      say('64000-123'),
      tools,
    );
    expect(result?.state?.step).toBe('askAddressField');
    expect(result?.state?.missingField).toBe('number');
    expect(result?.state?.questionModeSince).toBeUndefined();
    expect(result?.replies).toEqual([text(msg.askNumber)]);
  });

  it('no modo dúvida, número retoma o endereço', async () => {
    const result = await handlers.askAddressField?.(
      { ...onNumber, questionModeSince: asked },
      say('910'),
      createFakeTools(),
    );
    expect(result?.state?.draftAddress?.number).toBe('910');
    expect(result?.state?.questionModeSince).toBeUndefined();
  });

  it('no modo dúvida, rua sem sinal pergunta com os botões', async () => {
    const tools = createFakeTools();
    const state = { ...onStreet, questionModeSince: asked };
    const result = await handlers.askAddressField?.(state, say('Rua das Flores'), tools);
    expect(result?.replies).toEqual([ambiguity]);
    expect(result?.state).toEqual({ ...state, ambiguousText: 'Rua das Flores' });
    expect(tools.calls).toEqual([]);

    const fromNew = await handlers.askNewAddress?.(
      { ...onNew, questionModeSince: asked },
      say('Rua das Flores 120'),
      createFakeTools(),
    );
    expect(fromNew?.replies).toEqual([ambiguity]);
    expect(fromNew?.state?.draftAddress).toBeUndefined();
  });

  it('endereço comum fora do modo dúvida continua gravado', async () => {
    for (const street of [
      'Rua das Flores',
      'Av. Frei Serafim',
      'Rua Paraíba',
      'Quadra 12 Casa 3',
    ]) {
      const result = await handlers.askAddressField?.(onStreet, say(street), createFakeTools());
      expect(result?.state?.draftAddress?.street).toBe(street);
    }
  });
});
