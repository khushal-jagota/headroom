import { search_messages } from './read.ts';
import type { SearchCaller, SearchQuery, SearchResults } from './contracts.ts';

export interface SearchRequest {
  database_path: string;
  caller: SearchCaller;
  query: SearchQuery;
}
export type SearchResponse = { results: SearchResults } | { error: string };

process.once('message', ({ database_path, caller, query }: SearchRequest) => {
  let response: SearchResponse;
  try {
    response = { results: search_messages(database_path, caller, query) };
  } catch (error) {
    // Send an error code rather than query text, database rows, or filesystem paths.
    response = { error: (error as NodeJS.ErrnoException).code ?? 'search_failed' };
  }
  process.send!(response, undefined, undefined, () => process.disconnect());
});
