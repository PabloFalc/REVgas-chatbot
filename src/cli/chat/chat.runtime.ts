import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { clearLine, createInterface, cursorTo, type Interface } from 'node:readline';
import { env } from '../../config/env';
import { closeDatabasePool } from '../../infra/database/drizzle-client';
import { resolveChatwootConfig } from '../../integrations/chatwoot/shared/chatwoot.config';
import { FakeWhatsappClient } from '../../integrations/whatsapp/fake-whatsapp.client';
import {
  WHATSAPP_WEBHOOK,
  type WhatsappWebhook,
} from '../../integrations/whatsapp/webhook/whatsapp-webhook';
import { WHATSAPP_CLIENT } from '../../integrations/whatsapp/whatsapp.client';
import { ConversationService } from '../../modules/conversation/conversation.service';
import { ConversationRepository } from '../../modules/conversation/state/conversation.repository';
import { createServer } from '../../server';
import { type ChatArgs, SIMULATOR_PHONE_NUMBER_ID } from './chat.args';
import { ChatSession } from './chat.session';

const POLL_INTERVAL_MS = 250;
const PROMPT = 'você › ';

interface ChatTerminal {
  rl: Interface;
  tty: boolean;
  setBusy(value: boolean): void;
  showPrompt(keepTyped?: boolean): void;
  print(text: string): void;
}

type SimulatorApp = Awaited<ReturnType<typeof startSimulatorApp>>;

async function startSimulatorApp() {
  const app = await createServer();
  await app.listen(env.PORT, env.HOST);

  const client = app.get(WHATSAPP_CLIENT);
  if (!(client instanceof FakeWhatsappClient)) {
    await app.close();
    throw new Error('O WhatsApp não subiu em modo fake; o simulador não continua.');
  }
  const webhook = app.get<WhatsappWebhook>(WHATSAPP_WEBHOOK);
  const conversation = app.get(ConversationService);
  const conversations = app.get(ConversationRepository);
  return { app, client, webhook, conversation, conversations };
}

function openTerminal(): ChatTerminal {
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: PROMPT });
  const tty = process.stdout.isTTY === true;
  let busy = true;
  let closed = false;
  rl.on('close', () => {
    closed = true;
  });
  rl.on('SIGINT', () => rl.close());

  const showPrompt = (keepTyped = false) => {
    if (tty && !closed && !busy) rl.prompt(keepTyped);
  };

  const print = (text: string) => {
    if (tty) {
      clearLine(process.stdout, 0);
      cursorTo(process.stdout, 0);
    }
    process.stdout.write(`${text}\n`);
    showPrompt(true);
  };

  const setBusy = (value: boolean) => {
    busy = value;
  };
  return { rl, tty, setBusy, showPrompt, print };
}

function createChatSession(
  args: ChatArgs,
  simulator: SimulatorApp,
  print: (text: string) => void,
): ChatSession {
  const { client, webhook, conversation, conversations } = simulator;
  return new ChatSession({
    phone: args.phone,
    name: args.name,
    phoneNumberId: SIMULATOR_PHONE_NUMBER_ID,
    outbox: client.sent,
    deliver: payload => conversation.handle(webhook.parse(payload)),
    reset: async () => {
      await conversations.clearOrder(args.phone);
      await conversations.cancelReminder(args.phone);
    },
    print,
    nextMessageId: () => `wamid.chat.${randomUUID()}`,
  });
}

function welcomeBanner(args: ChatArgs): string {
  return [
    'Simulador de chat do bot (WhatsApp fake: nada vai para a Meta)',
    `  cliente: ${args.name} (${args.phone})`,
    `  RevGás: ${args.revgas} · Chatwoot: ${resolveChatwootConfig(env).mode}`,
    `  app em http://localhost:${env.PORT} · logs em ${resolve(process.cwd(), args.logFile)}`,
    'Digite como o cliente. /ajuda mostra os comandos, /sair encerra.',
    '',
  ].join('\n');
}

async function converse(session: ChatSession, terminal: ChatTerminal): Promise<void> {
  for await (const line of terminal.rl) {
    terminal.setBusy(true);
    if (!terminal.tty) process.stdout.write(`${PROMPT}${line}\n`);
    const outcome = await session.handle(line);
    terminal.setBusy(false);
    if (outcome === 'exit') break;
    terminal.showPrompt();
  }
}

export async function runChat(args: ChatArgs): Promise<void> {
  const simulator = await startSimulatorApp();
  const terminal = openTerminal();
  const session = createChatSession(args, simulator, terminal.print);

  terminal.print(welcomeBanner(args));

  const timer = setInterval(() => session.flush(), POLL_INTERVAL_MS);
  terminal.setBusy(false);
  terminal.showPrompt();

  try {
    await converse(session, terminal);
  } finally {
    clearInterval(timer);
    terminal.rl.close();
    process.stdout.write('\nEncerrando...\n');
    await simulator.app.close();
    await closeDatabasePool();
  }
}
