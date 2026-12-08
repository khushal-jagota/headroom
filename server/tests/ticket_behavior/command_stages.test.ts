/** Command stages: a stage whose step is one command that Panels runs on the Ticket's machine.
 *
 * Distinct risk: the core must turn a run's ending into exactly one of a proposal, a fail or a
 * resume, by attempt, and keep the command and the Worker apart. The machine transport has its
 * own cases in `command_runs.test.ts`; here the case plays the machine through the home's real
 * run records and receiver, so the mover, readiness, `apply()` and the needs run for real. */
import { expect, test } from 'vitest';
import { open_world, type World } from './driver.ts';

const CHECKS = {
  text: 'npm test',
  time_limit_seconds: 600,
  secret_names: [] as string[],
  safe_to_rerun: false,
};
/** Brief, then the Worker's work, then the command's checks, then the Worker's review. */
function workflow(command: Partial<typeof CHECKS> = {}) {
  return {
    label: 'Checked work',
    guidance: '',
    stages: [
      {
        id: 'needs_brief',
        label: 'Brief',
        gating_field: 'brief',
        is_terminal: false,
        ownership_mode: 'agent',
        instructions: '',
      },
      {
        id: 'needs_work',
        label: 'Work',
        gating_field: 'work',
        is_terminal: false,
        ownership_mode: 'agent',
        instructions: '',
      },
      {
        id: 'needs_checks',
        label: 'Checks',
        gating_field: 'checks',
        is_terminal: false,
        ownership_mode: 'command',
        instructions: '',
        command: { ...CHECKS, ...command },
      },
      {
        id: 'needs_review',
        label: 'Review',
        gating_field: 'review',
        is_terminal: false,
        ownership_mode: 'agent',
        instructions: '',
      },
      {
        id: 'done',
        label: 'Done',
        gating_field: null,
        is_terminal: true,
        ownership_mode: null,
        instructions: '',
      },
    ],
    fields: [
      { id: 'brief', label: 'Brief' },
      { id: 'work', label: 'Work' },
      { id: 'checks', label: 'Checks' },
      { id: 'review', label: 'Review' },
    ],
  };
}
/** A Ticket whose Worker filed its work, so its command stage is next. */
async function at_checks(world: World, command: Partial<typeof CHECKS> = {}) {
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_checks',
    holder: { manager },
    workflow: workflow(command),
  });
  await world.settle();
  world.take();
  await world.work(ticket, 'The work.');
  await world.settle();
  return { ticket, manager };
}

test('a command starts while the Worker is in a turn, and its output is the proposal at the ceiling', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_checks',
    holder: { manager },
    workflow: workflow(),
  });
  await world.settle();
  world.take();
  // The Worker files its work, and its turn still runs. Worker status does not gate a stage, so
  // the command starts at once.
  expect((await world.worker(ticket).propose(ticket, 'The work.')).status).toBe(200);
  await world.settle();
  expect(await world.turn_running(ticket)).toBe(true);
  expect(world.command_runs).toMatchObject([
    {
      ticket_id: ticket,
      command_text: 'npm test',
      time_limit_seconds: 600,
      context: {
        stage: { id: 'needs_checks', field: 'checks' },
        accepted_fields: { brief: 'Agreed brief.', work: 'The work.' },
        decision_notes: [],
        secret_names: [],
      },
    },
  ]);
  expect(world.take()).toEqual([]);
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'agent_owned' });
  await world.end_turn(ticket);

  world.end_command(ticket, { output: 'All 12 checks pass.\n', checkout_changed: true });
  await world.settle();
  const attempt = world.command_runs[0]!.attempt_id;
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_checks',
    ticket_status: 'awaiting_approval',
    pending_proposal: {
      field: 'checks',
      body: 'All 12 checks pass.\n',
      proposed_by: 'command',
      command_run: { run_record: `command-runs/${attempt}`, checkout_changed: true },
    },
  });
  expect(world.take()).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);

  // The next agent stage's opener names the command stage and its run record.
  expect((await world.manager(manager).approve(ticket)).status).toBe(200);
  await world.settle();
  const [opener] = world.take().filter((delivery) => delivery.kind === 'step_opener');
  expect(opener).toMatchObject({ to: `ticket:${ticket}`, stage: 'needs_review' });
  expect(opener!.text).toContain(
    `The Stage before this one, 'Checks', was a command that Panels ran. ` +
      `Its run record is in your Ticket folder at artifacts/command-runs/${attempt}/`,
  );
  expect(opener!.text).toContain('The checkout changed during that run.');
});

test('a fail stops the stage, tells the supervisor once, and a restart runs the command again', async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world);
  expect(world.command_runs).toHaveLength(1);
  world.end_command(ticket, { exit_status: 1, output: '3 checks fail.\n' });
  await world.settle();
  const first = world.command_runs[0]!.attempt_id;
  const reason = `the command exited with status 1. Run record: /files/tickets/${ticket}/artifacts/command-runs/${first}/run.json`;
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_checks',
    ticket_status: 'errored',
    pending_proposal: null,
  });
  // The supervisor hears of it once. The Worker is not woken, and nothing runs again.
  const notices = world.take();
  expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
  expect(notices[0]!.text).toContain(reason);
  await world.settle();
  expect(world.take()).toEqual([]);
  expect(world.command_runs).toHaveLength(1);

  // Restart is the explicit rerun, and its reply says so: no model, no turn to stop.
  const restarted = await world.owner.restart_worker(ticket);
  expect(restarted).toMatchObject({
    status: 200,
    body: { reruns_command: true, step_queued: true, step_waits_for: null },
  });
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  expect(world.command_runs[1]!.context).toMatchObject({ decision_notes: [] });
});

// Risk: a command that passes quietly, or prints more than a result carries, fails its stage
// instead of filing what it has. Both bodies must name the run record, which keeps the output.
test('exit 0 with no output, or with output too large to carry, still files a proposal', async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world);
  world.end_command(ticket, { output: '' });
  await world.settle();
  const record = (run: number) =>
    `/files/tickets/${ticket}/artifacts/command-runs/${world.command_runs[run]!.attempt_id}/run.json`;
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'awaiting_approval',
    pending_proposal: {
      body: `The command exited 0 with no output. Run record: ${record(0)}\n`,
      proposed_by: 'command',
    },
  });
  world.take();
  expect((await world.manager(manager).send_back(ticket, 'Print the full log.')).status).toBe(200);
  await world.settle();
  world.end_command(ticket, { output: 'Line 1 of many.\n', output_too_large: true });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'awaiting_approval',
    pending_proposal: {
      body: `Line 1 of many.\n\n*The output was cut here. The run record keeps the rest, up to 16 MB: ${record(1)}*\n`,
    },
  });
});

// Risk: the run's result arrives after the Worker filed the stage, and replaces its proposal.
test("a Worker can file a command stage's proposal, and the run's late result changes nothing", async () => {
  const world = await open_world();
  const { ticket } = await at_checks(world);
  expect(world.command_runs).toHaveLength(1);
  expect((await world.worker(ticket).propose(ticket, 'My own checks.')).status).toBe(200);
  await world.settle();
  world.end_command(ticket, { output: 'All 12 checks pass.\n' });
  await world.settle();
  const filed = await world.ticket(ticket);
  expect(filed).toMatchObject({
    ticket_status: 'awaiting_approval',
    pending_proposal: { field: 'checks', body: 'My own checks.' },
  });
  expect(filed.pending_proposal.proposed_by).not.toBe('command');
});

test('an interruption fails a command that is not safe to rerun', async () => {
  const world = await open_world();
  const { ticket } = await at_checks(world);
  world.end_command(ticket, {
    ending: 'interrupted',
    exit_status: null,
    output: null,
    detail: 'Machine code restarted while the command ran.',
  });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'errored' });
  expect(world.take()[0]!.text).toContain(
    'the command was interrupted: Machine code restarted while the command ran. Run record: ',
  );
  expect(world.command_runs).toHaveLength(1);
});

test('an interruption resumes a command that is safe to rerun, with its notes, up to the core cap', async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world, { safe_to_rerun: true });
  world.end_command(ticket);
  await world.settle();
  world.take();
  expect((await world.manager(manager).send_back(ticket, 'Run the slow suite too.')).status).toBe(
    200,
  );
  await world.settle();
  for (let run = 2; run <= 4; run++) {
    expect(world.command_runs).toHaveLength(run);
    // A command keeps nothing between runs, so each resumed run gets the note again.
    expect(world.command_runs[run - 1]!.context).toMatchObject({
      decision_notes: [expect.stringContaining('Run the slow suite too.')],
    });
    world.end_command(ticket, { ending: 'interrupted', exit_status: null, output: null });
    await world.settle();
  }
  // Two resumes in a row, then the core's cap errors the attempt.
  expect(world.command_runs).toHaveLength(4);
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'errored' });
  expect(world.take().at(-1)!.text).toContain('the step was cut off 3 times in a row');
});

test('a send back runs the command again with its note, and a restart stops a run first', async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world);
  world.end_command(ticket);
  await world.settle();
  world.take();
  expect((await world.manager(manager).send_back(ticket, 'Run the slow suite too.')).status).toBe(
    200,
  );
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  expect(world.command_runs[1]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Run the slow suite too.')],
  });
  // The Worker hears nothing of a command stage's send back.
  expect(world.take().filter((delivery) => delivery.to === `ticket:${ticket}`)).toEqual([]);

  // A restart while the run goes on stops it, and the next run waits for its end.
  expect(await world.owner.restart_worker(ticket)).toMatchObject({
    status: 200,
    body: { reruns_command: true, step_waits_for: 'the last run is still being stopped' },
  });
  await world.settle();
  expect(world.command_stops).toEqual([
    { attempt_id: world.command_runs[1]!.attempt_id, ticket_id: ticket },
  ]);
  expect(world.command_runs).toHaveLength(2);
  world.end_command(ticket, { ending: 'stopped', exit_status: null, output: null });
  await world.settle();
  expect(world.command_runs).toHaveLength(3);
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'agent_owned' });
});

test('an approval note before a command reaches the command, and the Worker as a message', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_work',
    holder: { manager },
    workflow: workflow(),
  });
  await world.settle();
  world.take();
  await world.work(ticket, 'The work.');
  await world.settle();
  world.take();
  const approved = await world.manager(manager).approve(ticket, {
    ceiling: 'needs_checks',
    holder: { manager },
    note: 'Skip the flaky suite.',
  });
  expect(approved).toMatchObject({
    status: 200,
    body: {
      receipt: {
        transition: {
          stage: 'needs_checks',
          note_delivery:
            'The next Stage is a command. The note went to the command, and to the Worker as a message.',
        },
      },
    },
  });
  await world.settle();
  expect(world.command_runs[0]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Skip the flaky suite.')],
  });
  const told = world.take().filter((delivery) => delivery.to === `ticket:${ticket}`);
  expect(told).toMatchObject([{ kind: 'notice' }]);
  expect(told[0]!.text).toContain('Skip the flaky suite.');
  expect(told[0]!.text).toContain("The next Stage, 'Checks', is a command that Panels runs");
});

test('a delete while a command runs goes ahead at once, and the mover stops the run', async () => {
  const world = await open_world();
  const { ticket } = await at_checks(world);
  const run = world.command_runs[0]!;
  // A running command never holds a delete up, even one that is not forced.
  expect((await world.owner.delete(ticket)).status).toBe(200);
  await world.settle();
  expect(world.command_stops).toEqual([{ attempt_id: run.attempt_id, ticket_id: ticket }]);
  // The stopped run's result reaches a Ticket that is gone, and changes nothing.
  world.end_command(ticket, { ending: 'stopped', exit_status: null, output: null });
  await world.settle();
  expect(world.command_runs).toHaveLength(1);
});

test('a Ticket that starts at a command stage needs no Worker, and its send back still runs', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const [brief, , checks, review, done] = workflow().stages;
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_checks',
    holder: { manager },
    workflow: {
      ...workflow(),
      stages: [brief, checks, review, done],
      fields: workflow().fields.filter((field) => field.id !== 'work'),
    },
  });
  await world.settle();
  expect(world.command_runs).toHaveLength(1);
  expect((await world.ticket(ticket)).conversation_id).toBeNull();
  world.end_command(ticket);
  await world.settle();
  world.take();
  expect((await world.manager(manager).send_back(ticket, 'Once more.')).status).toBe(200);
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  expect(world.command_runs[1]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Once more.')],
  });
});

// Risk: a command reads a key that its stage did not declare, or after its run ended. The home is
// the one place that serves a value, so these are its rules. The machine's relay and redaction
// have their real-process case in `command_runs/machine.test.ts`.
test('a running command reads only its declared keys, one value at a time', async () => {
  const world = await open_world();
  world.save_credential('reviewer_api', { kind: 'bearer', token: 'synthetic-token' });
  world.save_credential('store_signing', {
    kind: 'fields',
    fields: { key_id: 'synthetic-id', private_key: 'synthetic-pem' },
  });
  world.save_credential('undeclared_api', { kind: 'bearer', token: 'other-token' });
  const { ticket } = await at_checks(world, {
    secret_names: ['reviewer_api', 'store_signing', 'missing_api'],
  });
  expect(world.command_runs).toHaveLength(1);

  expect(world.read_command_credential(ticket, 'reviewer_api')).toEqual({
    value: 'synthetic-token',
  });
  expect(world.read_command_credential(ticket, 'store_signing', { field: 'key_id' })).toEqual({
    value: 'synthetic-id',
  });
  expect(() => world.read_command_credential(ticket, 'store_signing')).toThrow(
    'The credential "store_signing" holds several values. Name one with --field: key_id, private_key.',
  );
  expect(() => world.read_command_credential(ticket, 'undeclared_api')).toThrow(
    'This command stage does not declare the credential "undeclared_api". Add it to the stage\'s secret names.',
  );
  expect(() => world.read_command_credential(ticket, 'missing_api')).toThrow(
    'No credential is named "missing_api". Ask the owner to save it.',
  );

  world.end_command(ticket);
  await world.settle();
  expect(() => world.read_command_credential(ticket, 'reviewer_api')).toThrow(
    `Command run for attempt ${world.command_runs[0]!.attempt_id} has ended, so it cannot read credentials.`,
  );
});
