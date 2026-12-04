/**
 * Prove that an open conversation keeps marking messages read after a quiet turn.
 *
 * A quiet turn starts from a hidden prompt (Ask for a recap) and says nothing to the
 * owner. In Focus it leaves the timeline as a membership removal with no new item, and
 * that removal took the reader's newest read witness. The reader then stopped sending
 * reads until a reload. Reader unit tests prove the reader's response to such a frame;
 * only the real server proves that a recap turn produces that frame, and that the
 * browser's read reaches the server.
 */
import { api, bindConversation, expect, openPage, test, WAIT_MS } from './support/fixtures.ts';
import { getJson, post } from './support/conversation.ts';

test('an open conversation reads through a quiet recap turn and the turns after it', async ({
  signalServer: server,
  newContext,
}) => {
  const project = await api.post(server, '/api/projects', { name: 'Quiet turn' });
  const item = await api.post(server, '/api/managers', { title: 'Quiet manager', project_id: project.id });
  const conversation = 'quiet-turn';
  const signals = `/api/test/signals/${conversation}`;
  await post(server, `${signals}/start`);
  await post(server, `${signals}/message`, { kind: 'manager', id: item.id, label: 'Quiet manager', text: 'First message.' });
  await post(server, `${signals}/finish`);
  await bindConversation(server, 'agent', item.manager.agent_key, conversation);

  const page = await openPage(await newContext(), server, `#/workspace/manager/${item.id}`, '[data-screen="workspace"]');
  await page.setViewportSize({ width: 1440, height: 1000 });
  const readThroughEnd = () => expect.poll(async () => {
    const state = await getJson(server, `/api/conversation/conversations/${conversation}`);
    return state.owner_read_through_sequence === state.latest_sequence;
  }, { timeout: WAIT_MS }).toBe(true);

  for (let round = 1; round <= 2; round++) {
    const close = page.locator('[data-conversation-state="opened"] button:has-text("Close")').first();
    if (await close.count()) await close.click();
    await page.locator('[data-request-recap-action]').first().click();
    await page.locator('[data-conversation-rest-bar]').first().click();
    await post(server, `${signals}/backend-news`, { events: [
      { kind: 'tool_call_started', tool_call_id: `recap-${round}`, title: 'panels recap', tool_kind: 'execute', detail: '{"command":"panels recap"}' },
      { kind: 'tool_call_finished', tool_call_id: `recap-${round}`, tool_call_status: 'completed', detail: 'recap written' },
      { kind: 'AgentMessageCompleted', text: `I filed recap ${round}.` },
    ] });
    await post(server, `${signals}/finish`);
    // The turn files its recap, so the page offers the next ask.
    await api.patch(server, `/api/managers/${item.id}`, { recap: `Recap ${round} filed.` });
    await readThroughEnd();
  }
});
