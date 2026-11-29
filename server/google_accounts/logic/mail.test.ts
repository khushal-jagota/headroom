import { describe, expect, it } from 'vitest';
import { outgoing_mail, raw_message } from './mail.ts';

const connected = ['wren@example.com', 'owner@example.com'];

describe('outgoing mail', () => {
  // The spike's condition: no mail leaves for an address the owner does not own.
  it('refuses any recipient that is not a connected account', () => {
    expect(() =>
      outgoing_mail(
        {
          account: 'wren@example.com',
          to: ['owner@example.com', 'stranger@example.org'],
          subject: 'Hi',
          body: 'Hello',
        },
        connected,
      ),
    ).toThrow(expect.objectContaining({ code: 'recipient_not_allowed' }));
  });

  // A subject with a line break must not add headers, and non-ASCII text must survive.
  it('encodes one header line and a UTF-8 body', () => {
    const mail = outgoing_mail(
      {
        account: 'Wren@Example.com',
        to: ['owner@example.com'],
        subject: 'Café\r\nBcc: stranger@example.org',
        body: 'Grüße',
      },
      connected,
    );
    const message = Buffer.from(raw_message(mail), 'base64url').toString('utf8');
    const [head, body] = message.split('\r\n\r\n');
    expect(head).not.toMatch(/^Bcc:/m);
    expect(head).toMatch(/^From: wren@example\.com$/m);
    const subject = /^Subject: =\?UTF-8\?B\?(.+)\?=$/m.exec(head!)![1]!;
    expect(Buffer.from(subject, 'base64').toString('utf8')).toBe('Café Bcc: stranger@example.org');
    expect(Buffer.from(body!.replace(/\r\n/g, ''), 'base64').toString('utf8')).toBe('Grüße');
  });
});
