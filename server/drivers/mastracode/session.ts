/** Run the installed npm package in the supervised child, never in the Panels process. */
import { createInterface } from 'node:readline';
import { dangerous_mode_policy } from './dangerous_mode_policy.ts';
const [entry, resource, model, saved, access] = process.argv.slice(2);
// Dangerous mode: MastraCode's own full access. Otherwise it denies every tool that asks.
const dangerous_mode = access === 'dangerous_mode';
function emit(value: object) {
  process.stdout.write(JSON.stringify(value) + '\n');
}
async function main() {
  console.log = console.error;
  process.env.MASTRACODE_DISABLE_TITLE_GENERATION = '1';
  const { createMastraCode, runMC, denyPolicy, autoApprovePolicy } = await import(entry);
  const policy = dangerous_mode ? dangerous_mode_policy(autoApprovePolicy, denyPolicy) : denyPolicy;
  const boot = await createMastraCode({
    cwd: process.cwd(),
    createInitialThread: false,
    resumeLatestThread: false,
    disableEnvFile: true,
    unixSocketPubSub: false,
    initialState: { projectPath: process.cwd(), yolo: dangerous_mode },
  });
  const { controller, session } = boot;
  const models = (await controller.listAvailableModels())
    .filter((item: { hasApiKey: boolean }) => item.hasApiKey)
    .map((item: { id: string }) => item.id);
  if (!resource) {
    emit([...new Set(models)]);
    return;
  }
  if (!models.includes(model))
    throw new Error('Model unavailable. Check your saved MastraCode login and refresh Backends.');
  await controller.setResourceId(session, { resourceId: resource });
  if (saved) {
    const record = await session.thread.getById({ threadId: saved });
    if (record?.resourceId !== resource)
      throw new Error('MastraCode thread missing or in another workspace.');
    await session.thread.switch({ threadId: saved });
  } else await session.thread.create();
  const thread = session.thread.getId();
  if (!thread || (saved && thread !== saved))
    throw new Error('MastraCode could not select the exact thread.');
  await session.model.switch(model);
  // A saved session preference can override initialState and bypass the policy.
  await session.state.set({ yolo: dangerous_mode });
  function check() {
    if (
      session.state.get().yolo !== dangerous_mode ||
      session.identity.getResourceId() !== resource ||
      session.thread.getId() !== thread ||
      session.model.get() !== model
    )
      throw new Error('MastraCode changed permissions, thread, resource or model.');
  }
  check();
  emit({ type: 'ready', thread, resource, model });
  async function prompt(text: string) {
    check();
    const run = runMC({
      controller,
      session,
      prompt: text,
      thread: { id: thread },
      resourceId: resource,
      model,
      policy,
    });
    for await (const event of run) {
      switch (event.type) {
        case 'agent_start':
          check();
          emit({ type: event.type });
          break;
        case 'message_update':
          if (event.event.type === 'text-delta') emit({ type: 'delta', text: event.event.delta });
          break;
        case 'tool_start':
          emit({ type: event.type, id: event.toolCallId, name: event.toolName });
          break;
        case 'tool_end':
          emit({ type: event.type, id: event.toolCallId, failed: event.denied || event.isError });
          break;
      }
    }
    const result = await run.result;
    check();
    if (
      result.status !== 'completed' ||
      result.finishReason !== 'complete' ||
      result.threadId !== thread ||
      result.error
    )
      throw new Error(result.error?.message ?? 'MastraCode did not confirm completion.');
    emit({ type: 'result', thread, text: result.text });
  }
  const input = createInterface({ input: process.stdin });
  input.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.stop) session.abort();
    else void prompt(msg.text).catch(fail);
  });
  await new Promise((resolve) => input.once('close', resolve));
}
function fail(error: unknown) {
  emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  process.stdout.end(() => process.exit(1));
}
main().then(() => process.stdout.end(() => process.exit(0)), fail);
