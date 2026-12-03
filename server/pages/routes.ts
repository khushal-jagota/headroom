import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { calendar_now } from './calendar.ts';
import { headlines_json } from './headlines.ts';
export const routes: FastifyPluginAsync<AreaServices> = async (app, s) => {
  app.get('/headlines', async () =>
    s.database.read((sql) => headlines_json(sql, calendar_now(s.clock))),
  );
};
