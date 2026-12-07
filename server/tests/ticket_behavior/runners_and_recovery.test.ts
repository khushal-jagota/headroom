/** Runner outcomes and recovery: failed and late turns, restarts, deploys and absent machines. */
import { expect, test } from 'vitest';
import { open_world, type World } from './driver.ts';

/** A Ticket under a Manager whose Worker is running its first step. */
async function working_ticket(world: World) {
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  expect(world.take().filter((delivery) => delivery.to !== `manager:${manager}`)).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener' },
  ]);
  return { manager, ticket };
}

test('a failed turn errors the Ticket and alerts its Manager', async () => {
  const world = await open_world();
  const { manager, ticket } = await working_ticket(world);
  await world.end_turn(ticket, 'failed');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored', agent_state: 'errored' });
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain('failed');
});

test('a failed turn alerts the Chief that supervises the Ticket (incident #11)', async () => {
  // A failed turn errors its attempt, and the error alert goes to the supervisor, whoever holds
  // the review. Before "Move runners and recovery onto attempts", a failed turn alerted the review
  // holder instead, so an owner-held Ticket alerted nobody.
  const world = await open_world();
  const ticket = await world.create({ supervisor: 'chief', ceiling: 'needs_what_changes' });
  await world.settle();
  world.take();
  await world.end_turn(ticket, 'failed');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored' });
  expect(world.take()).toMatchObject([{ to: 'chief', kind: 'notice', ticket }]);
});

test('restart Worker after a failed turn starts one fresh step (incidents #14, #26, #37)', async () => {
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  const before = (await world.ticket(ticket)).conversation_id;
  await world.end_turn(ticket, 'failed');
  await world.settle();
  world.take();
  const restarted = await world.owner.restart_worker(ticket);
  expect(restarted.status).toBe(200);
  // The restart queues the fresh step, and the mover starts it.
  expect(restarted.body).toMatchObject({ ticket_id: ticket, step_queued: true });
  await world.settle();
  const after = await world.ticket(ticket);
  expect(after).toMatchObject({ needs: 'working', agent_state: 'working' });
  expect(after.conversation_id).not.toBe(before);
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
});

test('restart Worker after a send back starts one fresh step (incident #26)', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  expect((await world.owner.send_back(ticket, 'Smaller, please.')).status).toBe(200);
  await world.settle();
  world.take();
  const restarted = await world.owner.restart_worker(ticket);
  expect(restarted.status, JSON.stringify(restarted.body)).toBe(200);
  await world.settle();
  // The note reached the old conversation, so the fresh step does not repeat it. A note
  // that had not arrived yet would travel with the fresh step.
  expect(restarted.body).toMatchObject({ revision_restarted_in_fresh_conversation: false });
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
});

test('a turn that ends after Done leaves the Ticket Done (incident #27)', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_consequences' });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  await world.work(ticket);
  await world.settle();
  // The Worker files Consequences and is still in its turn when the owner approves.
  expect((await world.worker(ticket).propose(ticket, 'Consequences.')).status).toBe(200);
  await world.settle();
  expect((await world.owner.approve(ticket)).status).toBe(200);
  await world.settle();
  world.take();
  // Done stops a live turn ("Derive needs and run the mover"). The mover interrupts it, so the
  // turn ends after Done, as in #27, and the Ticket stays Done.
  expect(await world.turn_running(ticket)).toBe(false);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'done',
    needs: 'done',
    ticket_status: 'empty',
  });
  expect(world.take()).toEqual([]);
});

test('a turn that ends without a proposal waits silently until a message (#29, #33, #34)', async () => {
  // #29 and #34: nothing wakes the Worker, and it is not errored. No fix is decided.
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  await world.end_turn(ticket);
  await world.settle();
  world.advance(3600);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'agent_owned',
    needs: 'working',
    agent_state: 'idle',
  });
  expect(world.take()).toEqual([]);
  // #33: a direct message wakes the idle Worker.
  expect((await world.owner.message({ ticket }, 'Go.')).body).toMatchObject({ fate: 'started' });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'message', text: 'Go.' },
  ]);
});

test('a deploy during a step sends the Worker one resume step opener (incident #8)', async () => {
  // The deploy cuts the turn off, and the core's recovery rule queues a resume attempt. Before
  // "Move runners and recovery onto attempts", deploy recovery sent its own recovery prompt.
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  await world.restart({ deploy: true });
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener' });
  expect(opener!.text).toContain('Your last turn on this step was cut off');
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'working', agent_state: 'working' });
  // The recovered step finishes like any other.
  await world.work(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ pending_proposal: { field: 'what_changes' } });
});

test('a server restart during a step resumes the Worker (incident #31)', async () => {
  // Before "Move runners and recovery onto attempts", the step stayed out with no turn running,
  // and nobody heard of it. The server start proves the turn stopped, and the core resumes it.
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  await world.restart();
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener' });
  expect(opener!.text).toContain(
    'Your last turn on this step was cut off: Panels restarted while the turn ran. Check',
  );
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'working', agent_state: 'working' });
});

test('a step cut off three times in a row errors once and tells its Manager', async () => {
  // Resumes are capped at two in a row for one step. The 158 repeat notices came from recovery
  // with no cap.
  const world = await open_world();
  const { manager, ticket } = await working_ticket(world);
  for (const resume of [1, 2]) {
    await world.restart();
    await world.settle();
    expect(world.take(), `resume ${resume}`).toMatchObject([
      { to: `ticket:${ticket}`, kind: 'step_opener' },
    ]);
  }
  await world.restart();
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored', agent_state: 'errored' });
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain(
    'the step was cut off 3 times in a row, the last time because Panels restarted while the turn ran',
  );
  // The alert does not repeat at the next start.
  await world.restart();
  await world.settle();
  expect(world.take()).toEqual([]);
  // Four server starts take about 3 s here and more on a loaded CI runner.
}, 20_000);

test('no step starts while the machine is away, and one starts when it returns', async () => {
  const world = await open_world();
  world.machine_offline();
  const ticket = await world.create({ ceiling: 'needs_what_changes' });
  await world.settle();
  expect(world.take()).toEqual([]);
  world.machine_online();
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
});
