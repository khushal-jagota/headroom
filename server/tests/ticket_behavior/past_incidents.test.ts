/** Past incidents with a Ticket-core cause, numbered as in past-failures.md. Incidents that
 * other files already cover: #3 and #23 in stage_flow; #8, #11, #14, #26, #27, #29, #31, #33,
 * #34 and #37 in runners_and_recovery. */
import { expect, test } from 'vitest';
import { open_world } from './driver.ts';

test('#7: a review notice that waited behind a busy Manager is dropped once resolved', async () => {
  const world = await open_world();
  world.stop_steering();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  // The Manager is still in its first turn, so the notice waits for it.
  await world.settle({ busy_supervisors: true });
  await world.work(ticket);
  await world.settle({ busy_supervisors: true });
  world.take();
  expect((await world.owner.approve(ticket, { ceiling: 'none' })).status).toBe(200);
  await world.settle({ busy_supervisors: true });
  world.take();
  await world.end_supervisor_turn({ manager });
  await world.settle();
  expect(world.take().filter((delivery) => delivery.to === `manager:${manager}`)).toEqual([]);
});

test('#18: a send back during a running turn leaves the newer proposal as filed', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'First.')).status).toBe(200);
  await world.settle();
  expect((await world.owner.send_back(ticket, 'Note one.')).status).toBe(200);
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'Second.')).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'owner_approval',
    pending_proposal: { field: 'what_changes', proposal_id: 2, body: 'Second.' },
  });
});

test('a send back during a running turn reaches the Worker (found by this suite)', async () => {
  // No incident number. A send back stops the running turn, and the new attempt's opener
  // carries the note ("Derive needs and run the mover").
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'First.')).status).toBe(200);
  await world.settle();
  expect((await world.owner.send_back(ticket, 'Note one.')).status).toBe(200);
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'Second.')).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  expect(
    world.deliveries.some(
      (delivery) => delivery.to === `ticket:${ticket}` && delivery.text.includes('Note one.'),
    ),
  ).toBe(true);
});

test('#28: a step queued behind a running turn opens the stage the Ticket is at', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  // A direct message starts a turn that no step owns.
  expect((await world.owner.message({ ticket }, 'Look around.')).body).toMatchObject({
    fate: 'started',
  });
  expect((await world.owner.resume(ticket)).status).toBe(200);
  await world.settle();
  world.take();
  // In that turn the Worker files What Changes, which approves itself below the ceiling.
  expect((await world.worker(ticket).propose(ticket, 'What changes.')).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_implementation' },
  ]);
});

test('#30: a Manager message to a blocked Worker reaches it, and a refile does not notify twice', async () => {
  // A block stops new work, not a message sent on purpose. The Manager sends as an agent does,
  // through the CLI, and hears `accepted` before delivery, so the message must reach the Worker.
  // The Worker files its proposal again over the parked one. The Manager already heard of that
  // review, so it hears nothing more.
  const world = await open_world();
  const manager = await world.create_manager();
  const blocker = await world.create();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect((await world.owner.block(ticket, blocker)).status).toBe(200);
  world.take();
  expect((await world.manager(manager).send_message({ ticket }, 'Status?')).body).toMatchObject({
    fate: 'accepted',
  });
  await world.settle();
  expect(world.take()).toMatchObject([
    {
      to: `ticket:${ticket}`,
      how: 'turn',
      kind: 'message',
      text: expect.stringContaining('Status?'),
    },
  ]);
  expect((await world.worker(ticket).propose(ticket, 'What changes, again.')).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'blocked',
    pending_proposal: { proposal_id: 2, body: 'What changes, again.' },
  });
  expect(world.take()).toEqual([]);
});

test('#36: a resume opener the backend refuses errors the Ticket and tells its Manager', async () => {
  // The deploy's resume now comes from the core's recovery rule as a step opener, so the refusal
  // reaches the attempt through the opener's outcome, and the alert names the resume opener.
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  world.take();
  await world.refuse_next_prompt(ticket);
  await world.restart({ deploy: true });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored', agent_state: 'errored' });
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain('the resume opener was refused');
  // The initial start and deploy restart both compose a server before the notice can arrive.
}, 10_000);
