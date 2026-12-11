/** A Manager page whose charts show each state a chart card can be in. */
import { api, cli } from './api.ts';
import type { ServerHandle } from './server.ts';

/** The test server's today, from FAKE_NOW. */
const TODAY = '2026-07-04';

const day = (back: number) => {
  const date = new Date(TODAY + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - back);
  return date.toISOString().slice(0, 10);
};

/** Sixty days, oldest first. The last is today, so far. */
const SPARSE = [0,0,0,1,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2,0,0,1,1,1,1,0,0,0,0,1,0,0,1,0,1,0,1,1,0];
const BUSY = SPARSE.map((_, i) => i === 59 ? 38 : Math.round(70 + i * 1.3 + ((i + 3) % 7 < 5 ? 45 : 0) + 25 * Math.sin(i * 1.7) + (i % 11 === 0 ? 40 : 0)));
const ZEROS = SPARSE.map(() => 0);

async function measure(server: ServerHandle, project: string, name: string, readings: number[]): Promise<string> {
  const created = await cli(server, ['measure', 'create'], { stdin: JSON.stringify({
    project_id: project, name, unit: 'events', origin: 'manual', kind: 'period_count', timezone: 'UTC', period: 'day',
  }) });
  const id = String(created.id ?? created.measure?.id);
  for (const [index, reading] of readings.entries()) {
    const date = day(readings.length - 1 - index);
    await api.post(server, `/api/measures/${id}/manual-writes`, {
      request_id: `${id}-${date}`, date, expected_definition_revision: 1, basis: 'date', operation: 'increment', delta: reading,
    });
  }
  return id;
}

/** Create a Manager whose page holds two columns of measure charts, one per state. */
export async function seedChartStatesPage(server: ServerHandle): Promise<string> {
  const project = String((await cli(server, ['project', 'create', '--name', 'Chart states'])).id);
  const manager = String((await cli(server, ['manager', 'create', '--title', 'Chart states', '--project-id', project])).id);
  const empty = await measure(server, project, 'Installs', []);
  const sparse = await measure(server, project, 'Opens', SPARSE);
  const busy = await measure(server, project, 'Visits', BUSY);
  const zeros = await measure(server, project, 'Refunds', ZEROS);
  const chart = (id: string, kind: 'line' | 'bar', title: string, measure_id: string, caption?: string) =>
    ({ type: 'chart', id, kind, placement: 'supporting', title, measure_id, ...(caption ? { caption } : {}) });
  await cli(server, ['page', 'edit', '--manager', manager], { stdin: JSON.stringify({ page: {
    kind: 'headroom.page', version: 1, title: 'Chart states', summary: 'One chart for each state a chart card can be in.', blocks: [{ type: 'grid', id: 'charts', columns: 2, blocks: [
      chart('empty', 'line', 'App Store installs', empty, 'First-time downloads.'),
      chart('sparse', 'line', 'First opens', sparse, 'Per install.'),
      chart('busy', 'line', 'Website visits', busy),
      chart('sparse-bars', 'bar', 'First opens by day', sparse),
      chart('empty-bars', 'bar', 'Paywall shown', empty),
      chart('zeros', 'line', 'Refunds', zeros),
    ] }],
  } }) });
  return manager;
}
