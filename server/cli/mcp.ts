/**
 * `panels mcp`: a stdio MCP tool server for any agent that speaks MCP. It holds no secret.
 * Each tool call is an ordinary Panels request over this machine's existing channel, so the
 * home runs it as the calling agent, with the login that only the home keeps.
 */
import { createInterface } from 'node:readline';
import type { CommandResult, Invocation } from './contracts.ts';
import { CliFailure } from './errors.ts';
import { send } from './http.ts';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
/** The exit code of a write the machine could not confirm. */
const UNCONFIRMED_EXIT = 3;

const account = { type: 'string', description: 'The Google account, as its email address.' };
const mail = {
  account,
  to: {
    type: 'array',
    items: { type: 'string' },
    description: 'Recipient email addresses. While this is a test, only connected accounts.',
  },
  subject: { type: 'string' },
  body: { type: 'string', description: 'Plain text.' },
};

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean | string>;
  call(inv: Invocation, input: Record<string, any>): Promise<unknown>;
}

const TOOLS: Tool[] = [
  {
    name: 'gmail_accounts',
    description: 'List the Google accounts that the owner connected in Panels.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { title: 'List Gmail accounts', readOnlyHint: true },
    call: async (inv) => {
      const result = await send(inv, 'GET', '/api/google-accounts');
      return { accounts: result.accounts };
    },
  },
  {
    name: 'gmail_search',
    description:
      'Search one Gmail account with Gmail search syntax, for example "from:alice newer_than:7d". Returns up to 25 messages with sender, subject, date and snippet.',
    inputSchema: {
      type: 'object',
      properties: {
        account,
        query: { type: 'string' },
        max_results: { type: 'integer', minimum: 1, maximum: 25 },
      },
      required: ['account', 'query'],
    },
    annotations: { title: 'Search Gmail', readOnlyHint: true, openWorldHint: true },
    call: (inv, input) =>
      send(inv, 'GET', '/api/gmail/search', {
        params: { account: input.account, query: input.query, max_results: input.max_results },
      }),
  },
  {
    name: 'gmail_read',
    description: 'Read one message: headers and its plain text body.',
    inputSchema: {
      type: 'object',
      properties: { account, message_id: { type: 'string' } },
      required: ['account', 'message_id'],
    },
    annotations: { title: 'Read a Gmail message', readOnlyHint: true, openWorldHint: true },
    call: (inv, input) =>
      send(inv, 'GET', '/api/gmail/messages/' + encodeURIComponent(String(input.message_id)), {
        params: { account: input.account },
      }),
  },
  {
    name: 'gmail_send',
    description: 'Send a plain text mail now, from one connected account.',
    inputSchema: {
      type: 'object',
      properties: mail,
      required: ['account', 'to', 'subject', 'body'],
    },
    annotations: { title: 'Send a mail now', destructiveHint: true, openWorldHint: true },
    call: (inv, input) => send(inv, 'POST', '/api/gmail/send', { json_body: input }),
  },
  {
    name: 'gmail_propose_send',
    description:
      'Propose a mail for the owner to approve. It appears as a card in this conversation. The home sends it only if the owner approves, and you get the outcome as a message. Use this when the mail needs the owner to agree first.',
    inputSchema: {
      type: 'object',
      properties: {
        ...mail,
        reason: { type: 'string', description: 'Why this mail should go, for the owner.' },
      },
      required: ['account', 'to', 'subject', 'body', 'reason'],
    },
    annotations: { title: 'Propose a mail for approval', readOnlyHint: false },
    call: async (inv, input) => {
      const card = await send(inv, 'POST', '/api/gmail/mail-approvals', { json_body: input });
      return {
        approval_id: card.approval_id,
        state: card.state,
        note: 'The owner decides on the card. You will get the outcome as a message.',
      };
    },
  },
];

function failure_text(failure: CliFailure, sends: boolean): string {
  // The CLI's own usage hint names `panels mcp`, which means nothing to the agent.
  const text = (failure.result.stderr || failure.result.stdout)
    .split('\n')
    .filter((line) => !line.startsWith('Use: '))
    .join('\n')
    .trim();
  // A send that timed out or went unconfirmed may still have gone out.
  return sends && failure.result.exit_code !== 1
    ? `${text}\nThis send has no clear outcome. It may have gone out. Do not send it again before you check the Sent folder.`
    : failure.result.exit_code === UNCONFIRMED_EXIT
      ? `${text}\nThe machine could not confirm that the home received this call.`
      : text;
}

async function handle(inv: Invocation, message: any): Promise<unknown> {
  switch (message.method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(message.params?.protocolVersion)
          ? message.params.protocolVersion
          : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'panels', version: inv.environment.PLAN_APP_SHA ?? 'source' },
      };
    case 'ping':
      return {};
    case 'tools/list':
      return {
        tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({
          name,
          description,
          inputSchema,
          annotations,
        })),
      };
    case 'tools/call': {
      const tool = TOOLS.find((entry) => entry.name === message.params?.name);
      if (!tool) throw Object.assign(new Error('unknown tool'), { code: -32602 });
      try {
        const result = await tool.call(inv, message.params?.arguments ?? {});
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        if (!(error instanceof CliFailure)) throw error;
        return {
          content: [{ type: 'text', text: failure_text(error, tool.name === 'gmail_send') }],
          isError: true,
        };
      }
    }
    default:
      throw Object.assign(new Error(`method not found: ${message.method}`), { code: -32601 });
  }
}

export async function run_mcp_command(inv: Invocation): Promise<CommandResult> {
  // Every Claude launch starts this server. With no Google account it has nothing to offer,
  // so it exits at once: the agent then has no Panels tools and no idle process.
  let accounts: unknown[] = [];
  try {
    accounts = (await send(inv, 'GET', '/api/google-accounts')).accounts ?? [];
  } catch (error) {
    if (!(error instanceof CliFailure)) throw error;
  }
  if (accounts.length === 0)
    return { exit_code: 0, stdout: '', stderr: 'No Google account is connected in Panels.\n' };
  const write = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
  const running = new Set<Promise<void>>();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
      continue;
    }
    // A notification has no id and gets no answer.
    if (message.id === undefined || message.id === null) continue;
    // Calls run side by side: one slow search does not hold up the next call.
    const task = handle(inv, message).then(
      (result) => void write({ jsonrpc: '2.0', id: message.id, result }),
      (error: any) =>
        void write({
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: Number.isInteger(error?.code) ? error.code : -32603,
            message: String(error?.message ?? error),
          },
        }),
    );
    running.add(task);
    void task.finally(() => running.delete(task));
  }
  await Promise.allSettled([...running]);
  return { exit_code: 0, stdout: '', stderr: '' };
}
