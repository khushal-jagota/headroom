import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { ReviewSkipsResponse } from './contracts.ts';
import { parse_review_skips_write, read_review_skips, write_review_skips } from './data.ts';

/** The owner's shared Review skips. Writes only merge: no write makes a skip older or removes one. */
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get('/review-skips', async (): Promise<ReviewSkipsResponse> => ({
    entries: services.database.read(read_review_skips),
  }));
  app.post('/review-skips', async (request): Promise<ReviewSkipsResponse> => {
    const sent = parse_review_skips_write(request.body);
    return {
      entries: services.database.write((tx) => {
        write_review_skips(tx, sent);
        return read_review_skips(tx);
      }),
    };
  });
};
