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

test('a failed turn alerts the holder: the Chief, or nobody for the owner (incident #11)', async () => {
  const world = await open_world();
  // The owner sees the error on the Ticket itself. No agent hears of it.
  const owned = await world.create({ supervisor: 'chief', ceiling: 'needs_what_changes' });
  await world.settle();
  world.take();
  await world.end_turn(owned, 'failed');
  await world.settle();
  expect(await world.ticket(owned)).toMatchObject({ needs: 'errored' });
  expect(world.take()).toEqual([]);
  const ticket = await world.create({
    supervisor: 'chief',
    ceiling: 'needs_what_changes',
    holder: 'chief',
  });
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
  expect(restarted.body).toMatchObject({ ticket_id: ticket, started: true });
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

test('a deploy during a step sends the Worker one recovery prompt (incident #8)', async () => {
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  await world.restart({ deploy: true });
  await world.settle();
  expect(world.take()).toMatchObject([{ to: `ticket:${ticket}`, how: 'turn', kind: 'recovery' }]);
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'working', agent_state: 'working' });
  // The recovered step finishes like any other.
  await world.work(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ pending_proposal: { field: 'what_changes' } });
});

test.fails(
  'a server restart during a step resumes the Worker or tells its Manager (incident #31)',
  async () => {
    // Today the step stays out with no turn running, and nobody hears of it.
    const world = await open_world();
    const { manager, ticket } = await working_ticket(world);
    await world.restart();
    await world.settle();
    const deliveries = world.take();
    expect(
      deliveries.some(
        (delivery) =>
          (delivery.to === `ticket:${ticket}` && delivery.kind === 'recovery') ||
          (delivery.to === `manager:${manager}` && delivery.ticket === ticket),
      ),
    ).toBe(true);
  },
);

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
