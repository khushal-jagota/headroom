/** Stage flow and review routing: what a proposal, a decision and an edit lead to. */
import { expect, test } from 'vitest';
import { open_world } from './driver.ts';

test('a proposal below the ceiling approves itself and the next step opens at once', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    field_values: { what_changes: 'What changes.' },
    pending_proposal: null,
  });
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener', stage: 'needs_implementation' },
  ]);
});

test('a proposal at the ceiling parks and its holder hears of it once', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  world.take();
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_what_changes',
    ticket_status: 'awaiting_approval',
    needs: 'agent_approval',
    pending_proposal: { field: 'what_changes', body: 'What changes.' },
  });
  const notices = world.take();
  expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
  expect(notices[0]!.text).toContain(`Ticket \`${ticket}\` (Behavior Ticket) filed a proposal`);
  // An unrelated edit, such as a recap, sends no second notice.
  expect((await world.worker(ticket).edit(ticket, { recap: 'Waiting.' })).status).toBe(200);
  await world.settle();
  expect(world.take()).toEqual([]);
});

test('a proposal parked for the owner reaches the review list and no agent', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  world.take();
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(world.take()).toEqual([]);
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'owner_approval' });
  const review = await world.review();
  expect(review.cards.map((card: any) => card.ticket_id ?? card.id)).toContain(ticket);
  // The owner's review is attention: it rises once, an unrelated edit does not raise it again,
  // and the decision ends it.
  expect(world.attention(ticket)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 1 },
  });
  expect((await world.worker(ticket).edit(ticket, { recap: 'Waiting.' })).status).toBe(200);
  expect(world.attention(ticket).raised).toEqual({ awaiting_approval: 1 });
  expect((await world.owner.approve(ticket, { ceiling: 'none' })).status).toBe(200);
  expect(world.attention(ticket).on).toEqual([]);
});

test('an approval opens the next step with the decision in one prompt (#23)', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  world.take();
  const approved = await world.manager(manager).approve(ticket, {
    ceiling: 'needs_implementation',
    holder: { manager },
    note: 'Keep it small.',
  });
  expect(approved.status).toBe(200);
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({
    to: `ticket:${ticket}`,
    how: 'turn',
    kind: 'step_opener',
    stage: 'needs_implementation',
  });
  expect(opener!.text).toContain('Manager Behavior Manager approved the What Changes proposal');
  expect(opener!.text).toContain('Keep it small.');
});

test('a send back returns the Ticket to the same step with the note', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  await world.work(ticket, 'First try.');
  await world.settle();
  world.take();
  expect((await world.owner.send_back(ticket, 'Redo it with more detail.')).status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_what_changes',
    pending_proposal: null,
    ticket_status: 'agent_owned',
  });
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ kind: 'step_opener', stage: 'needs_what_changes' });
  expect(opener!.text).toContain('Redo it with more detail.');
});

test('an edit of a settled field changes the value and starts no work', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation', holder: 'owner' });
  await world.settle();
  await world.work(ticket, 'What changes.');
  await world.settle();
  await world.work(ticket, 'Implementation.');
  await world.settle();
  world.take();
  const edited = await world.owner.edit(ticket, {
    field_values: { what_changes: 'Edited.' },
    replaced_field_values: { what_changes: 'What changes.' },
  });
  expect(edited.status, JSON.stringify(edited.body)).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    field_values: { what_changes: 'Edited.' },
    pending_proposal: { field: 'implementation' },
  });
  expect(world.take()).toEqual([]);
});

test('a holder move hands the parked proposal to the new holder', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: 'owner',
  });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  world.take();
  const moved = await world.owner.edit(ticket, {
    ceiling_holder: { kind: 'manager', id: manager },
  });
  expect(moved.status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'agent_approval',
    ceiling_holder: { kind: 'manager', id: manager },
  });
  // Today the new holder hears twice: the handover, then the parked proposal itself.
  expect(world.take()).toMatchObject([
    {
      to: `manager:${manager}`,
      kind: 'message',
      text: 'The user moved the review of Behavior Ticket to you.',
    },
    { to: `manager:${manager}`, kind: 'notice', ticket },
  ]);
  // Back to the owner: the Manager hears nothing more, and the review list shows it.
  expect(
    (await world.owner.edit(ticket, { ceiling_holder: { kind: 'owner', id: 'owner' } })).status,
  ).toBe(200);
  await world.settle();
  expect(world.take()).toEqual([]);
  const review = await world.review();
  expect(JSON.stringify(review.cards)).toContain(ticket);
});

test('a Ticket move with a parked proposal returns it to the owner (#3)', async () => {
  const world = await open_world();
  const first = await world.create_manager('First Manager');
  const second = await world.create_manager('Second Manager');
  const ticket = await world.create({
    supervisor: { manager: first },
    ceiling: 'needs_what_changes',
    holder: { manager: first },
  });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  world.take();
  expect(world.attention(ticket).on).toEqual([]);
  expect((await world.owner.move(ticket, { manager: second })).status).toBe(200);
  await world.settle();
  // The old Manager can no longer act, so the proposal returns to the owner, as attention.
  expect(await world.ticket(ticket)).toMatchObject({
    manager: { kind: 'manager', id: second },
    ceiling_holder: { kind: 'owner', id: 'owner' },
    needs: 'owner_approval',
  });
  expect(world.attention(ticket)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 1 },
  });
  expect(world.take()).toEqual([]);
  expect(JSON.stringify((await world.review()).cards)).toContain(ticket);
});
