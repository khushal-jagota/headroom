/**
 * Risk: every Claude launch keeps an idle `panels mcp` process when no Google account is
 * connected. The server must exit at once then, and still serve once an account exists.
 */
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const MAIN = join(dirname(fileURLToPath(import.meta.url)), 'main.ts');
let home: Server | undefined;
afterEach(() => home?.close());

async function serve(accounts: unknown[]): Promise<string> {
  home = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify(request.url === '/api/google-accounts' ? { accounts } : { error: {} }),
    );
  });
  home.listen(0, '127.0.0.1');
  await once(home, 'listening');
  return `http://127.0.0.1:${(home.address() as { port: number }).port}`;
}

/** Start `panels mcp` with stdin left open, as Claude does, and send one initialize. */
async function run(base: string): Promise<{ code: number | null; stdout: string }> {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('PLAN_')),
  );
  const child = spawn(process.execPath, [MAIN, 'mcp'], {
    env: { ...environment, PLAN_SERVER_URL: base },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    if (stdout.includes('\n')) child.stdin.end();
  });
  child.stdin.write(
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
  );
  const [code] = await once(child, 'exit');
  return { code, stdout };
}

test('panels mcp exits at once when the home lists no Google account', async () => {
  expect(await run(await serve([]))).toEqual({ code: 0, stdout: '' });
});

test('panels mcp serves its tools when an account is connected', async () => {
  const { code, stdout } = await run(await serve([{ email: 'owner@example.com' }]));
  expect(code).toBe(0);
  expect(JSON.parse(stdout).result.serverInfo.name).toBe('panels');
});
