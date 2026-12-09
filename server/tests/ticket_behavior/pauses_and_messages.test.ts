/** Blockers, backlog, Done, paired stages and direct messages: when a Worker turn may start. */
import { expect, test } from 'vitest';
import { open_world, type World } from './driver.ts';

/** Take a Ticket through every stage to Done, approving each proposal as the owner. */
async function finish(world: World, ticket: string): Promise<void> {
  for (let step = 0; step < 6; step++) {
    await world.settle();
    const detail = await world.ticket(ticket);
    if (detail.stage === 'done') return;
    if (detail.pending_proposal) {
      const approved = await world.owner.approve(ticket, { ceiling: 'none' });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    } else await world.work(ticket, `Work for ${detail.stage}.`);
  }
  throw new Error(`${ticket} did not reach Done`);
}

test('a Ticket created behind a blocker parks its Brief, and starts once unblocked and approved', async () => {
  const world = await open_world();
  const blocker = await world.create({ ceiling: 'needs_consequences' });
  const blocked = await world.create({ blocked_by: [blocker] });
  await world.settle();
  expect(world.take().map((delivery) => delivery.to)).toEqual([`ticket:${blocker}`]);
  expect(await world.ticket(blocked)).toMatchObject({ blocked: true, needs: 'blocked' });
  // A parked Brief behind a live blocker asks for no approval yet.
  expect(world.attention(blocked).on).toEqual([]);
  await finish(world, blocker);
  await world.settle();
  // Creation behind a blocker does not approve the Brief. Done lifts the block only.
  expect(await world.ticket(blocked)).toMatchObject({
    blocked: false,
    stage: 'needs_brief',
    needs: 'owner_approval',
    pending_proposal: { field: 'brief' },
  });
  // The blocker's Done changed the blocked Ticket too, so its review asks for attention now.
  expect(world.attention(blocked)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 1 },
  });
  expect(world.take().filter((delivery) => delivery.to === `ticket:${blocked}`)).toEqual([]);
  expect((await world.owner.approve(blocked, { ceiling: 'none' })).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([{ kind: 'step_opener', stage: 'needs_what_changes' }]);
});

test('a block stops new steps, and an unblock lets the next step open', async () => {
  const world = await open_world();
  const blocker = await world.create();
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  await world.settle();
  world.take();
  expect((await world.owner.block(ticket, blocker)).status).toBe(200);
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    blocked: true,
  });
  expect(world.take()).toEqual([]);
  expect((await world.owner.unblock(ticket, blocker)).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_implementation' },
  ]);
});

test('backlog stops new steps, and resume opens the waiting step', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  await world.settle();
  world.take();
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    is_backlogged: true,
    needs: 'backlog',
  });
  expect(world.take()).toEqual([]);
  expect((await world.owner.resume(ticket)).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_implementation' },
  ]);
});

test('backlog quiets a parked owner review, and resume asks again', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(world.attention(ticket).on).toEqual(['awaiting_approval']);
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  expect(world.attention(ticket).on).toEqual([]);
  expect((await world.owner.resume(ticket)).status).toBe(200);
  expect(world.attention(ticket)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 2 },
  });
});

test('the final approval reaches Done and starts no further turn (#23)', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_consequences' });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  await world.work(ticket);
  await world.settle();
  await world.work(ticket, 'Consequences.');
  await world.settle();
  world.take();
  expect((await world.owner.approve(ticket)).status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'done',
    needs: 'done',
    field_values: { consequences: 'Consequences.' },
  });
  expect(world.take()).toEqual([]);
});

test('a paired stage opens once per entry, and again after a send back', async () => {
  const world = await open_world();
  const ticket = await world.create({ worker_type: 'exploration' });
  await world.settle();
  // An exploration Brief waits for its own approval.
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_brief',
    pending_proposal: { field: 'brief' },
  });
  expect(world.take()).toEqual([]);
  expect((await world.owner.approve(ticket, { ceiling: 'none' })).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_understanding' },
  ]);
  // The opener does not repeat while the stage waits for the user.
  await world.settle();
  expect(world.take()).toEqual([]);
  await world.work(ticket, 'Understanding.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    pending_proposal: { field: 'understanding' },
  });
  expect((await world.owner.send_back(ticket, 'Not yet.')).status).toBe(200);
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ kind: 'step_opener', stage: 'needs_understanding' });
  expect(opener!.text).toContain('Not yet.');
});

test('a direct message reaches a blocked Ticket and opens no step', async () => {
  const world = await open_world();
  const blocker = await world.create();
  const blocked = await world.create({ blocked_by: [blocker] });
  await world.settle();
  world.take();
  const sent = await world.owner.message({ ticket: blocked }, 'Go.');
  expect(sent.body).toMatchObject({ fate: 'started' });
  await world.settle();
  const [message, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(message).toMatchObject({ to: `ticket:${blocked}`, how: 'turn', kind: 'message' });
  expect(message!.text.endsWith('Go.')).toBe(true);
  await world.end_turn(blocked);
  await world.settle();
  expect(await world.ticket(blocked)).toMatchObject({ blocked: true, stage: 'needs_brief' });
  expect(world.take()).toEqual([]);
});

test('a direct message reaches a Done Ticket and leaves it Done', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_consequences' });
  await finish(world, ticket);
  world.take();
  const sent = await world.owner.message({ ticket }, 'One more thing.');
  expect(sent.body).toMatchObject({ fate: 'started' });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'message', text: 'One more thing.' },
  ]);
  await world.end_turn(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ stage: 'done', needs: 'done' });
  expect(world.take()).toEqual([]);
});

test('an agent message that a backlogged Ticket would drop is refused with its reason', async () => {
  // The sender hears the refusal instead of `accepted`, so the message is not dropped unseen.
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({ supervisor: { manager } });
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  await world.settle();
  world.take();
  expect(await world.manager(manager).send_message({ ticket }, 'Status?')).toMatchObject({
    status: 400,
    body: { error: { detail: { ticket_id: ticket, reason: 'ticket_is_backlogged' } } },
  });
  await world.settle();
  expect(world.take()).toEqual([]);
});

test('an accepted message that a backlog drops before delivery tells its sender once', async () => {
  // The message waits behind the Worker's running turn. The Ticket goes to the backlog
  // meanwhile, so delivery drops the message when the turn ends. The sender heard `accepted`,
  // so it hears of the drop through a notice.
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({ supervisor: { manager }, ceiling: 'needs_what_changes' });
  world.stop_steering();
  await world.settle();
  expect(await world.turn_running(ticket)).toBe(true);
  world.take();
  expect((await world.manager(manager).send_message({ ticket }, 'Status?')).body).toMatchObject({
    fate: 'accepted',
  });
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain(
    `Your message to Ticket \`${ticket}\` (Behavior Ticket) was not delivered: the Ticket is in the backlog. It began: "Status?"`,
  );
  await world.settle();
  expect(world.take()).toEqual([]);
});

test("a Worker's message that the backend refuses tells that Worker", async () => {
  // The sender is a Ticket, so the notice goes to its Worker's conversation.
  const world = await open_world();
  const sender = await world.create({ title: 'Sender', ceiling: 'needs_what_changes' });
  const recipient = await world.create({ title: 'Recipient', ceiling: 'needs_what_changes' });
  await world.settle();
  await world.end_turn(sender);
  await world.end_turn(recipient);
  await world.settle();
  world.take();
  await world.refuse_next_prompt(recipient);
  expect(
    (await world.worker(sender).send_message({ ticket: recipient }, 'Can you share the file?'))
      .body,
  ).toMatchObject({ fate: 'accepted' });
  await world.settle();
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `ticket:${sender}`, how: 'turn', kind: 'notice' });
  expect(notice!.text).toContain(
    `Your message to Ticket \`${recipient}\` (Recipient) was not delivered:`,
  );
  expect(notice!.text).toContain('It began: "Can you share the file?"');
  await world.end_turn(sender);
  await world.settle();
  expect(world.take()).toEqual([]);
});

// A delete does not wait for the Worker: it stops the Worker's conversation and goes ahead.
test('a delete while the Worker is in a turn goes ahead, and stops the Worker', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes' });
  await world.settle();
  expect(await world.turn_running(ticket)).toBe(true);
  const { conversation_id } = await world.ticket(ticket);
  expect((await world.owner.delete(ticket)).status).toBe(200);
  expect(await world.conversation_running(conversation_id)).toBe(false);
  await world.settle();
  expect(world.take().filter((delivery) => delivery.kind === 'step_opener')).toHaveLength(1);
});

// A step opener can wait in the conversation behind a turn. A backlog that comes meanwhile
// drops it at once, so the queue never shows it, and the step opens once the backlog ends.
test('a backlog drops a step opener held behind a turn, and resume opens the step', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes' });
  world.stop_steering();
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  expect((await world.owner.message({ ticket }, 'Look around.')).body).toMatchObject({
    fate: 'started',
  });
  expect((await world.owner.resume(ticket)).status).toBe(200);
  await world.settle();
  world.take();
  expect(await world.held_prompts(ticket)).toBe(1);
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  await world.settle();
  expect(await world.held_prompts(ticket)).toBe(0);
  await world.end_turn(ticket);
  await world.settle();
  expect(world.take()).toEqual([]);
  expect((await world.owner.resume(ticket)).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
});

// An attempt that ends while its opener waits behind a turn drops that opener at once. Only the
// opener of the step that is still due stays in the queue.
test('a held opener drops when its attempt ends, and a send back leaves only its own', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  world.stop_steering();
  await world.settle();
  await world.work(ticket, 'First.');
  await world.settle();
  expect((await world.owner.message({ ticket }, 'Look around.')).body).toMatchObject({
    fate: 'started',
  });
  expect((await world.owner.send_back(ticket, 'Note one.')).status).toBe(200);
  await world.settle();
  expect(await world.held_prompts(ticket)).toBe(1);
  // The Worker files from the owner's turn: the held opener's attempt ends.
  expect((await world.worker(ticket).propose(ticket, 'Second.')).status).toBe(200);
  await world.settle();
  expect(await world.held_prompts(ticket)).toBe(0);
  world.take();
  expect((await world.owner.send_back(ticket, 'Note two.')).status).toBe(200);
  await world.settle();
  expect(await world.held_prompts(ticket)).toBe(1);
  await world.end_turn(ticket);
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ how: 'turn', kind: 'step_opener', stage: 'needs_what_changes' });
  expect(opener!.text).toContain('Note two.');
});
