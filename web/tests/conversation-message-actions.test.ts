import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageCopyText, messageTimeLabel } from '../src/lib/conversation/transcript';
import { conversationLensPreference, conversationLensStorageKey, rememberConversationLensPreference } from '../src/lib/conversation/lens';

describe('message actions', () => {
  it('copies only the words of a message', () => {
    expect(messageCopyText([{ piece: 'text', text: 'One' }, { piece: 'image' }, { piece: 'text', text: 'Two' }])).toBe('One\n\nTwo');
    expect(messageCopyText([{ piece: 'image' }, { piece: 'text', text: '  ' }])).toBe('');
  });

  it('says the time alone today and the day before that', () => {
    const now = new Date(2026, 10, 21, 15, 0);
    const today = messageTimeLabel(new Date(2026, 10, 21, 9, 5).getTime() / 1000, now)!;
    const earlier = messageTimeLabel(new Date(2026, 10, 19, 9, 5).getTime() / 1000, now)!;
    expect(today.short).not.toContain(',');
    expect(earlier.short).toContain(',');
    expect(earlier.short.endsWith(today.short)).toBe(true);
    expect(messageTimeLabel(null)).toBeNull();
    expect(messageTimeLabel(0)).toBeNull();
  });
});

describe('Focus or Full preference', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('uses the choice for this conversation and defaults to Focus', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) } });
    store.set('panels.conversation.lens', 'full');
    expect(conversationLensPreference('first')).toBe('focus');
    rememberConversationLensPreference('first', 'full');
    expect(conversationLensPreference('second')).toBe('focus');
    expect(conversationLensPreference('first')).toBe('full');
    store.set(conversationLensStorageKey('first'), 'sideways');
    expect(conversationLensPreference('first')).toBe('focus');
    vi.stubGlobal('window', { localStorage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } } });
    expect(conversationLensPreference('first')).toBe('focus');
    expect(() => rememberConversationLensPreference('first', 'full')).not.toThrow();
  });
});
