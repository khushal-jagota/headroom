/**
 * The external reviewer: a ready command that a command stage calls by name. It runs another
 * model's agent CLI once, without a conversation, on the Ticket's changes against its starting
 * branch. The agent runs read-only by its own sandbox or tool flags, with the machine's normal
 * login. Its review is printed, and the core files it as the stage's proposal.
 */
import { readFile } from 'node:fs/promises';
import { COMMAND_CONTEXT_ENVIRONMENT } from '../command_runs/contracts.ts';
import { BUILT_IN_MANIFESTS, built_in_driver_of } from '../drivers/built_in_manifests.ts';
import { child_lifetime, OneShotChildren } from '../lifecycle/owned_processes.ts';

/** The prompt carries the patch up to this size. The agent reads the files for the rest. */
const MAX_PATCH_BYTES = 200 * 1024;
/** A failure names the last part of the agent's standard error. */
const ERROR_TAIL_BYTES = 4 * 1024;

/** The review could not run. The command exits nonzero, so the stage fails. */
export class ReviewCouldNotRun extends Error {}

/** The parts of the command context file that the reviewer reads. */
interface ReviewContext {
  readonly ticket: {
    readonly title: string;
    /** The branch the checkout started from. */
    readonly base_branch: string | null;
    readonly worker_backend: string;
  };
  readonly accepted_fields: Readonly<Record<string, string>>;
  readonly decision_notes: readonly string[];
  readonly worktree: string;
}
interface ChildResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The drivers whose CLI can review, by driver name. */
export function review_agents(): string[] {
  return BUILT_IN_MANIFESTS.filter((driver) => driver.manifest.read_only_prompt_arguments).map(
    (driver) => driver.driver_kind,
  );
}

export async function run_external_review(
  agent: string,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const driver = BUILT_IN_MANIFESTS.find((candidate) => candidate.driver_kind === agent);
  const read_only_arguments = driver?.manifest.read_only_prompt_arguments;
  if (!driver || !read_only_arguments)
    throw new ReviewCouldNotRun(
      `${agent} cannot review. Name one of these agents: ${review_agents().join(', ')}.`,
    );
  const context = await read_context(environment);
  if (built_in_driver_of(context.ticket.worker_backend)?.driver_kind === agent)
    throw new ReviewCouldNotRun(
      `The Ticket's Worker runs on ${agent}, so ${agent} cannot be its external reviewer. Name the other agent.`,
    );
  const children = new OneShotChildren();
  try {
    const git = (...args: string[]) =>
      run_child(children, ['git', ...args], context.worktree, environment);
    const base_ref = await review_base(git, context.ticket.base_branch);
    const base = (await git_output(git, 'merge-base', base_ref, 'HEAD')).trim();
    const head = (await git_output(git, 'rev-parse', 'HEAD')).trim();
    const range = `${base.slice(0, 12)}..${head.slice(0, 12)}`;
    const heading = `**External review** by ${driver.client.label}, read-only, of \`${range}\`: this Ticket's commits against \`${base_ref}\`.`;
    if (base === head) return `${heading}\n\nThere are no commits to review.\n`;
    // No diff driver or text conversion: those run commands from the checkout's Git config.
    const diff = ['diff', '--no-ext-diff', '--no-textconv'];
    const stat = await git_output(git, ...diff, '--stat', base, head);
    const patch = await git_output(git, ...diff, base, head);
    const prompt = review_prompt(context, base_ref, range, stat, patch);
    const result = await run_child(
      children,
      [driver.manifest.executable.name, ...read_only_arguments],
      context.worktree,
      environment,
      prompt,
    );
    if (result.code !== 0)
      throw new ReviewCouldNotRun(
        `${agent} exited with status ${result.code ?? 'none'}.${error_tail(result.stderr)}`,
      );
    const review = result.stdout.trim();
    if (!review)
      throw new ReviewCouldNotRun(`${agent} returned no review.${error_tail(result.stderr)}`);
    return `${heading}\n\n${review}\n`;
  } finally {
    children.seal();
    await children.settled();
  }
}

async function read_context(environment: NodeJS.ProcessEnv): Promise<ReviewContext> {
  const path = environment[COMMAND_CONTEXT_ENVIRONMENT];
  if (!path)
    throw new ReviewCouldNotRun(
      `${COMMAND_CONTEXT_ENVIRONMENT} is not set. Run this command from a command stage.`,
    );
  try {
    return JSON.parse(await readFile(path, 'utf8')) as ReviewContext;
  } catch (error) {
    throw new ReviewCouldNotRun(`The command context ${path} could not be read: ${String(error)}`);
  }
}

/**
 * The branch the checkout started from, as origin has it, else as the checkout has it. With no
 * such branch, the clone started from origin's default branch.
 */
async function review_base(
  git: (...args: string[]) => Promise<ChildResult>,
  base_branch: string | null,
): Promise<string> {
  const candidates =
    base_branch === null ? ['origin/HEAD'] : [`origin/${base_branch}`, base_branch];
  for (const candidate of candidates)
    if ((await git('rev-parse', '--verify', '--quiet', `${candidate}^{commit}`)).code === 0)
      return candidate;
  throw new ReviewCouldNotRun(`The branch ${base_branch ?? 'origin/HEAD'} is not in the checkout.`);
}

async function git_output(
  git: (...args: string[]) => Promise<ChildResult>,
  ...args: string[]
): Promise<string> {
  const result = await git(...args);
  if (result.code !== 0)
    throw new ReviewCouldNotRun(`git ${args[0]} failed.${error_tail(result.stderr)}`);
  return result.stdout;
}

export function review_prompt(
  context: Pick<ReviewContext, 'ticket' | 'accepted_fields' | 'decision_notes'>,
  base_ref: string,
  range: string,
  stat: string,
  patch: string,
): string {
  const fields = Object.entries(context.accepted_fields)
    .map(([field, value]) => `### ${field}\n\n${value.trim()}`)
    .join('\n\n');
  const patch_bytes = Buffer.byteLength(patch);
  const shown_patch =
    patch_bytes > MAX_PATCH_BYTES
      ? `${whole_lines(Buffer.from(patch).subarray(0, MAX_PATCH_BYTES).toString('utf8'))}\n[The patch is cut here at ${MAX_PATCH_BYTES} of ${patch_bytes} bytes. Read the changed files in the checkout for the rest.]`
      : patch;
  // A fence longer than any run of backticks in the patch, so the patch cannot close it.
  let longest_run = 2;
  for (const run of shown_patch.matchAll(/`+/g)) longest_run = Math.max(longest_run, run[0].length);
  const fence = '`'.repeat(longest_run + 1);
  const focus = context.decision_notes.length
    ? [
        '## The human asked you to focus on this',
        '',
        'A person wrote this note with the decision that started this review. Give it first place.',
        '',
        ...context.decision_notes.map((note) => `> ${note.trim().replaceAll('\n', '\n> ')}`),
        '',
      ]
    : [];
  return [
    'You are an external code reviewer. Review the changes of one piece of work, once.',
    'The checkout in your working directory holds the work. You can read it. Do not change anything.',
    '',
    `The work is called "${context.ticket.title}". Its changes are the commits ${range}, against ${base_ref}.`,
    'The accepted fields below say what the work is meant to do.',
    '',
    ...focus,
    '## Check the changes for',
    '',
    '1. Work that does not do what the accepted fields say.',
    '2. Correctness bugs: inputs or states that give a wrong result or a crash.',
    '3. Work that the accepted fields ask for and the changes leave out.',
    '',
    'Report only real problems that you can point to. Do not report style.',
    '',
    '## Write the review in this form',
    '',
    'Markdown, with no preamble. First a verdict of one to three sentences.',
    'Then a "Findings" heading and one bullet for each finding: its severity (high, medium or low),',
    'the file and line, and the problem with the input or state that shows it.',
    'If you find nothing, write "No findings." under that heading.',
    '',
    '## Accepted fields',
    '',
    fields || '(none)',
    '',
    '## Changed files',
    '',
    '```',
    stat.trimEnd(),
    '```',
    '',
    '## Patch',
    '',
    fence + 'diff',
    shown_patch.trimEnd(),
    fence,
    '',
  ].join('\n');
}

async function run_child(
  children: OneShotChildren,
  argv: readonly string[],
  cwd: string,
  environment: NodeJS.ProcessEnv,
  stdin = '',
): Promise<ChildResult> {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let child;
  try {
    child = children.spawn(argv[0]!, argv.slice(1), { cwd, env: environment, stdio: 'pipe' });
  } catch (error) {
    throw new ReviewCouldNotRun(`${argv[0]} could not start: ${String(error)}`);
  }
  const started = new Promise<Error | null>((resolve) => {
    child.once('spawn', () => resolve(null));
    child.once('error', resolve);
  });
  child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
  // An agent that exits before it reads its prompt closes the pipe. Its exit status says why.
  child.stdin.on('error', () => {});
  child.stdin.end(stdin);
  const failed = await started;
  if (failed) throw new ReviewCouldNotRun(`${argv[0]} could not start: ${failed.message}`);
  await child_lifetime(child).closed;
  return {
    code: child.exitCode,
    stdout: Buffer.concat(stdout).toString('utf8'),
    stderr: Buffer.concat(stderr).toString('utf8'),
  };
}

/** The text up to its last line break, so a cut never ends inside a line or a character. */
function whole_lines(text: string): string {
  return text.slice(0, text.lastIndexOf('\n') + 1);
}

function error_tail(stderr: string): string {
  const tail = stderr.trim().slice(-ERROR_TAIL_BYTES);
  return tail ? `\n${tail}` : '';
}
