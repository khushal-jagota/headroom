import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, send } from '../../cli/http.ts';
import { scalar_text } from '../../cli/text.ts';
import { type NumericJSON, numeric_value } from '../../core/http/numeric_json.ts';
import type { SearchResults } from './contracts.ts';

export async function run_conversation_search(inv: Invocation): Promise<CommandResult> {
  const { query, from, since, before, limit, sort, cursor, as_json } = inv.values;
  const params = Object.fromEntries(
    Object.entries({ query, from, since, before, limit, sort, cursor }).filter(
      ([, value]) => value != null,
    ),
  );
  const results: NumericJSON<SearchResults> = await send(inv, 'GET', '/api/conversation/search', {
    params,
  });
  const lines = results.messages.flatMap((message) => [
    `${new Date(numeric_value(message.created_at)! * 1000).toISOString()}  ${message.title}  ·  ${message.sender_label}`,
    `  ${message.excerpt.replace(/\s+/g, ' ')}`,
    `  ${message.conversation_id} #${scalar_text(message.sequence)}`,
  ]);
  if (!lines.length) lines.push('No matching messages.');
  if (results.next_cursor)
    lines.push(`More matches. Repeat the search with --cursor ${results.next_cursor}.`);
  return emit(results, as_json, lines.join('\n'));
}
