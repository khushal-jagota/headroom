import { PlannerError } from '../../core/contracts.ts';

export interface MessageMatch {
  expression: string;
  include_stems: boolean;
}

export function quote_search_term(text: string): string {
  return '"' + text.replaceAll('"', '""') + '"';
}

export function message_match(input: string): MessageMatch {
  const values: string[] = [];
  const clauses: string[] = [];
  let plain = true;
  for (const part of input.matchAll(/"([^"]*)"|([^\s"]+)|(")/gu)) {
    const [, phrase, word, unclosed_quote] = part;
    if (unclosed_quote)
      throw new PlannerError('validation', 'Close the quoted search phrase with a double quote.');
    const text = phrase ?? word!;
    const prefix = word?.endsWith('*') ?? false;
    if (prefix) {
      const term = text.slice(0, -1);
      if (!/^[\p{L}\p{N}]{3,}$/u.test(term))
        throw new PlannerError(
          'validation',
          'A search prefix needs at least three letters or digits.',
        );
      clauses.push(quote_search_term(term) + '*');
    } else {
      if (!/[\p{L}\p{N}\p{Co}]/u.test(text)) continue;
      clauses.push(quote_search_term(text));
    }
    plain &&= phrase === undefined && !prefix;
    values.push(text);
  }
  if (!clauses.length) throw new PlannerError('validation', 'query must contain a searchable word');
  const required = clauses.join(' AND ');
  const expression =
    plain && clauses.length > 1
      ? `(${required}) OR ${quote_search_term(values.join(' '))}`
      : required;
  return {
    expression: `body : (${expression})`,
    include_stems: plain && values.every((term) => /^[a-z]+$/i.test(term)),
  };
}
