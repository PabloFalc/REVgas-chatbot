import type { Reply } from 'src/modules/conversation/contracts/conversation.types';
import type { Entry, Sequence } from './arbitraries';
import type { Trace, Turn } from './simulation';

function projectReply(reply: Reply): unknown {
  if (reply.type === 'text') return { text: reply.text };
  if (reply.type === 'buttons') {
    return {
      body: reply.body,
      buttons: reply.buttons.map(button => `${button.id} | ${button.title}`),
    };
  }
  return {
    body: reply.body,
    buttonText: reply.buttonText,
    sections: reply.sections.map(section => ({
      title: section.title ?? null,
      rows: section.rows.map(row => `${row.id} | ${row.title} | ${row.description ?? ''}`),
    })),
  };
}

function labelOf(turn: Turn): string {
  const content = turn.input?.content;
  if (!content) return 'sem entrada';
  if (content.type === 'text') return `texto: ${content.text}`;
  if (content.type === 'choice') return `escolha: ${content.id}`;
  return `não suportado: ${content.originalType ?? ''}`;
}

function projectTurn(turn: Turn): unknown {
  return {
    entrada: labelOf(turn),
    passo: `${turn.before?.step ?? '-'} -> ${turn.after?.step ?? '-'}`,
    revisao: turn.after?.revision ?? null,
    respostas: turn.replies.map(projectReply),
    vendas: turn.saleCalls.map(call => `${call.outcome} x${call.quantity}`),
    ia: turn.aiCalls.map(call => call.tool),
    handoff: turn.handoffReasons,
    erro: turn.thrown === undefined ? null : String(turn.thrown),
  };
}

function describeEntry(entry: Entry): string {
  if (entry.kind === 'text') return `texto: ${entry.text}`;
  if (entry.kind === 'choice') return `escolha: ${entry.id}`;
  if (entry.kind === 'confirm') return `confirmar revisão ${entry.revision} (${entry.cycle})`;
  if (entry.kind === 'pick') return `escolher opção ${entry.index}`;
  if (entry.kind === 'fail') return `falhar ${entry.tool} (${entry.mode})`;
  if (entry.kind === 'expire') return 'expirar pedido';
  return 'mensagem não suportada';
}

export function projectTrace(name: string, sequence: Sequence, trace: Trace): string {
  const projection = {
    jornada: name,
    cliente: sequence.knownCustomer ? 'cadastrado' : 'novo',
    entradas: sequence.entries.map(describeEntry),
    turnos: trace.turns.map(projectTurn),
  };
  return `${JSON.stringify(projection, null, 2)}\n`;
}
