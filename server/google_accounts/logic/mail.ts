/** Mail rules with no network: who may receive, how a mail is encoded, how a body is read. */
import { PlannerError } from '../../core/contracts.ts';

export const MAX_SUBJECT_LENGTH = 500;
export const MAX_BODY_LENGTH = 50_000;
/** A read returns at most this much body text, so one mail cannot flood an agent's context. */
export const MAX_READ_BODY_LENGTH = 20_000;

export interface OutgoingMail {
  account: string;
  to: string[];
  subject: string;
  body: string;
}

const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export function normalized_address(value: unknown): string {
  if (typeof value !== 'string' || !ADDRESS.test(value.trim()))
    throw new PlannerError('validation', 'a recipient must be one plain email address');
  return value.trim().toLowerCase();
}

/**
 * Validate a mail and apply the spike's recipient rule: every recipient must be one of the
 * connected Google accounts, which are the owner's own addresses.
 */
export function outgoing_mail(raw: unknown, connected: readonly string[]): OutgoingMail {
  const value = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const account = normalized_address(value.account);
  if (!connected.includes(account))
    throw new PlannerError('validation', 'the sending account is not a connected Google account');
  const to = Array.isArray(value.to) ? value.to.map(normalized_address) : [];
  if (to.length === 0 || to.length > 10)
    throw new PlannerError('validation', 'a mail needs one to ten recipients');
  const outside = to.filter((address) => !connected.includes(address));
  if (outside.length)
    throw new PlannerError(
      'recipient_not_allowed',
      'mail can go only to the connected Google accounts while this route is a test',
      { refused: outside },
    );
  if (typeof value.subject !== 'string' || value.subject.length > MAX_SUBJECT_LENGTH)
    throw new PlannerError('validation', 'subject must be text of at most 500 characters');
  if (typeof value.body !== 'string' || !value.body.length || value.body.length > MAX_BODY_LENGTH)
    throw new PlannerError('validation', 'body must be text of 1 to 50000 characters');
  return { account, to: [...new Set(to)], subject: value.subject, body: value.body };
}

/** RFC 2047 encoded word, so any subject survives as one header line. */
function header_text(value: string): string {
  const flat = value.replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(flat)
    ? flat
    : `=?UTF-8?B?${Buffer.from(flat, 'utf8').toString('base64')}?=`;
}

/** The base64url message that Gmail's send endpoint takes. */
export function raw_message(mail: OutgoingMail): string {
  const message = [
    `From: ${mail.account}`,
    `To: ${mail.to.join(', ')}`,
    `Subject: ${header_text(mail.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(mail.body, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n'),
  ].join('\r\n');
  return Buffer.from(message, 'utf8').toString('base64url');
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

function find_part(part: GmailPart, mime: string): string | null {
  if (part.mimeType === mime && part.body?.data)
    return Buffer.from(part.body.data, 'base64url').toString('utf8');
  for (const child of part.parts ?? []) {
    const found = find_part(child, mime);
    if (found !== null) return found;
  }
  return null;
}

/** Plain text when the mail has it, otherwise its HTML without tags. */
export function body_text(payload: GmailPart): string {
  const plain = find_part(payload, 'text/plain');
  const text =
    plain ??
    (find_part(payload, 'text/html') ?? '')
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>|<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  return text.length > MAX_READ_BODY_LENGTH
    ? text.slice(0, MAX_READ_BODY_LENGTH) + '\n[cut: the mail continues]'
    : text;
}

export function header(
  headers: readonly { name?: string; value?: string }[] | undefined,
  name: string,
): string | null {
  const wanted = name.toLowerCase();
  return headers?.find((entry) => entry.name?.toLowerCase() === wanted)?.value ?? null;
}
