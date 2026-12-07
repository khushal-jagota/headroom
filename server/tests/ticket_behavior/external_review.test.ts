/** The external reviewer: a ready command that a command stage calls by name.
 *
 * Distinct risk: the reviewer must read only its context file, run its agent with the agent's own
 * read-only flags, and print a review that the core files as the stage's proposal. A send back's
 * note must reach the agent as its focus, and an agent that cannot review must fail the stage.
 * `command_stages.test.ts` proves the core with a typed-in output. Here the real `panels`
 * command runs on a real git repository, with stand-in agent CLIs because CI has no agent
 * logins. Real Codex and Claude runs are the Ticket's evidence, not part of this suite. */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test } from 'vitest';
import { run } from '../../cli/main.ts';
import { open_world, type World } from './driver.ts';

const stage = (id: string, label: string, gating_field: string | null) => ({
  id,
  label,
  gating_field,
  is_terminal: gating_field === null,
  ownership_mode: gating_field === null ? null : 'agent',
  instructions: '',
});
/** Brief, then the Worker's work, then the external review. */
function workflow(agent: string) {
  return {
    label: 'Reviewed work',
    guidance: '',
    stages: [
      stage('needs_brief', 'Brief', 'brief'),
      stage('needs_work', 'Work', 'work'),
      {
        ...stage('needs_external_review', 'External review', 'external_review'),
        ownership_mode: 'command',
        command: {
          text: `panels ready-command external-review --agent ${agent}`,
          time_limit_seconds: 1800,
          secret_names: [],
          safe_to_rerun: true,
        },
      },
      stage('done', 'Done', null),
    ],
    fields: [
      { id: 'brief', label: 'Brief' },
      { id: 'work', label: 'Work' },
      { id: 'external_review', label: 'External review' },
    ],
  };
}

/** A checkout whose Ticket commit changes one line against origin's default branch. */
function checkout(): string {
  const folder = mkdtempSync(join(tmpdir(), 'external-review-checkout-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
      cwd: folder,
      encoding: 'utf8',
    }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(folder, 'sum.ts'), 'export const sum = (a: number, b: number) => a + b;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Base');
  git('update-ref', 'refs/remotes/origin/HEAD', git('rev-parse', 'HEAD'));
  git('checkout', '-q', '-b', 'ticket');
  writeFileSync(join(folder, 'sum.ts'), 'export const sum = (a: number, b: number) => a - b;\n');
  git('commit', '-q', '-am', 'Change the sum');
  return folder;
}

/** `codex` and `claude` stand-ins that record their arguments and prompt, then review. */
function stand_in_agents(): { bin: string; record: string } {
  const bin = mkdtempSync(join(tmpdir(), 'external-review-agents-'));
  const record = join(bin, 'record');
  const script = `#!/bin/sh
printf '%s\\n' "$0" "$@" > "${record}.args"
cat > "${record}.prompt"
if [ -n "$STAND_IN_FAIL" ]; then echo "not logged in" >&2; exit 3; fi
printf '%s\\n' 'The change breaks the sum.' '' '## Findings' '' '- high: sum.ts:1 subtracts.'
`;
  for (const name of ['codex', 'claude']) {
    writeFileSync(join(bin, name), script);
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, record };
}

/** Run the real command as machine code would: in the checkout, with the context file. */
async function review(
  world: World,
  run_index: number,
  agent: string,
  folder: string,
  options: { environment?: Record<string, string>; worker_backend?: string } = {},
) {
  const context_file = join(
    mkdtempSync(join(tmpdir(), 'external-review-context-')),
    'context.json',
  );
  const context = world.command_runs[run_index]!.context as Record<string, any>;
  const ticket = {
    ...context.ticket,
    worker_backend: options.worker_backend ?? context.ticket.worker_backend,
  };
  writeFileSync(context_file, JSON.stringify({ ...context, ticket, worktree: folder }));
  const agents = stand_in_agents();
  const status = () => execFileSync('git', ['status', '--porcelain'], { cwd: folder }).toString();
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: folder }).toString();
  const [status_before, head_before] = [status(), head()];
  const result = await run(['ready-command', 'external-review', '--agent', agent], {
    ...process.env,
    ...options.environment,
    PATH: agents.bin + delimiter + process.env.PATH,
    PANELS_COMMAND_CONTEXT: context_file,
  });
  // A review leaves the checkout as it found it.
  expect([status(), head()]).toEqual([status_before, head_before]);
  const read = (suffix: string) => {
    try {
      return readFileSync(agents.record + suffix, 'utf8');
    } catch {
      return '';
    }
  };
  return { ...result, args: read('.args').split('\n'), prompt: read('.prompt') };
}

async function at_review(world: World) {
  const manager = await world.create_manager();
  // The test world's Workers run on Codex, so the stage names Claude, as a workflow author would.
  const [worker, agent] = ['codex', 'claude'];
  const ticket = await world.create({
    title: 'Fix the sum',
    supervisor: { manager },
    ceiling: 'needs_external_review',
    holder: { manager },
    workflow: workflow(agent),
  });
  await world.settle();
  world.take();
  await world.work(ticket, 'Changed the sum.');
  await world.settle();
  world.take();
  expect(world.command_runs).toHaveLength(1);
  return { ticket, manager, agent, worker };
}

test('the review is the proposal, the agent runs read-only, and a send back note is its focus', async () => {
  const world = await open_world();
  const { ticket, manager, agent } = await at_review(world);
  const folder = checkout();

  const first = await review(world, 0, agent, folder);
  expect(first.exit_code).toBe(0);
  expect(first.args).toEqual(
    expect.arrayContaining([
      '--print',
      '--restricted',
      '--tools',
      'Read,Grep,Glob',
      '--strict-mcp-config',
    ]),
  );
  expect(first.prompt).toContain('The work is called "Fix the sum"');
  expect(first.prompt).toContain('### work\n\nChanged the sum.');
  expect(first.prompt).toContain('+export const sum = (a: number, b: number) => a - b;');
  expect(first.prompt).not.toContain('focus on this');
  expect(first.stdout).toMatch(
    /^\*\*External review\*\* by (Codex|Claude), read-only, of `\w+\.\.\w+`/,
  );
  expect(first.stdout).toContain('- high: sum.ts:1 subtracts.');

  world.end_command(ticket, { output: first.stdout });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'awaiting_approval',
    pending_proposal: { field: 'external_review', body: first.stdout },
  });

  world.take();
  expect(
    (await world.manager(manager).send_back(ticket, 'Check the negative numbers.')).status,
  ).toBe(200);
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  const second = await review(world, 1, agent, folder);
  expect(second.exit_code).toBe(0);
  expect(second.prompt).toContain('## The human asked you to focus on this');
  expect(second.prompt).toContain('> Check the negative numbers.');
});

test('an agent that cannot review fails the stage, and the Worker cannot review itself', async () => {
  const world = await open_world();
  const { ticket, manager, worker } = await at_review(world);
  const folder = checkout();

  const own = await review(world, 0, worker, folder);
  expect(own.exit_code).toBe(1);
  expect(own.stderr).toContain(`The Ticket's Worker runs on ${worker}`);
  expect(own.args).toEqual(['']);

  // Codex reviews for a Claude Worker. Its own sandbox refuses writes.
  const failed = await review(world, 0, 'codex', folder, {
    environment: { STAND_IN_FAIL: '1' },
    worker_backend: 'claude',
  });
  expect(failed.args).toEqual(
    expect.arrayContaining([
      'exec',
      '--sandbox',
      'read-only',
      '--ignore-user-config',
      '--ignore-rules',
    ]),
  );
  expect(failed.exit_code).toBe(1);
  expect(failed.stdout).toBe('');
  expect(failed.stderr).toContain('codex exited with status 3.\nnot logged in');

  world.end_command(ticket, { exit_status: failed.exit_code, output: failed.stdout });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'errored',
    pending_proposal: null,
  });
  expect(world.take()).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
});
