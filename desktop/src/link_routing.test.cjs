// The link rule of the desktop window. No Electron process or Mac window starts.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');

const { routeLink, userJustActed, USER_ACTION_WINDOW_MS } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'link_routing.js'));

const clicked = { serverAddress: 'https://panels.test', screensUrl: 'panels://app/', userJustActed: true };
const scripted = { ...clicked, userJustActed: false };

test('an app link opens its app after a click, and does nothing for a page script', () => {
  for (const link of ['slack://channel?id=1', 'zoommtg://zoom.us/join?confno=1', 'vscode://file/a.ts']) {
    assert.deepEqual(routeLink(link, clicked), { kind: 'app', url: new URL(link).href });
    assert.deepEqual(routeLink(link, scripted), { kind: 'ignore' });
  }
});

test('remote access, launchers, files and shares stay refused, even after a click', () => {
  for (const link of [
    'rdp://full%20address=s:host', 'ms-rd:subscribe?url=https://x.test', 'jnlp://x.test/app.jnlp',
    'ms-officecmd:{"id":1}', 'ms-onenote:https://x.test/a', 'search-ms:query=a', 'ms-msdt:/id x',
    'vnc://host', 'telnet://host', 'ssh://host', 'x-man-page://ls', 'ms-word:ofe|u|https://x.test/a.docx',
    'file:///etc/passwd', 'smb://host/share', 'javascript:alert(1)', 'panels://setup/',
  ]) {
    assert.equal(routeLink(link, clicked).kind, 'refuse', link);
    assert.equal(routeLink(link, scripted).kind, 'refuse', link);
  }
});

test('web pages, email, and server API and file links open outside the desktop window', () => {
  assert.deepEqual(routeLink('https://github.com/a', scripted), { kind: 'browser', url: 'https://github.com/a' });
  assert.deepEqual(routeLink('mailto:a@b.test', scripted), { kind: 'browser', url: 'mailto:a@b.test' });
  assert.deepEqual(routeLink('https://panels.test/api/meta', scripted), { kind: 'browser', url: 'https://panels.test/api/meta' });
  assert.deepEqual(routeLink('panels://app/files/tickets/t_1/a.html', scripted), { kind: 'browser', url: 'https://panels.test/files/tickets/t_1/a.html' });
  assert.deepEqual(routeLink('https://panels.test/files/tickets/t_1/a.html', scripted), { kind: 'browser', url: 'https://panels.test/files/tickets/t_1/a.html' });
  assert.equal(routeLink('not a link', clicked).kind, 'refuse');
});

test('server preview and path-style links open in the browser with their full address', () => {
  for (const link of [
    'https://panels.test/dev/tickets/example/?mode=preview#result',
    'https://panels.test/review',
  ]) {
    assert.deepEqual(routeLink(link, clicked), { kind: 'browser', url: link });
  }
});

test('root and index links open the screen named by the fragment', () => {
  assert.deepEqual(routeLink('https://panels.test/#/review', clicked), { kind: 'screen', url: 'panels://app/#/review' });
  assert.deepEqual(routeLink('https://panels.test/index.html#/review', clicked), { kind: 'screen', url: 'panels://app/index.html#/review' });
  assert.deepEqual(routeLink('panels://app/#/review', clicked), { kind: 'screen', url: 'panels://app/#/review' });
});

test('a relative preview link opens at the connected server address', () => {
  assert.deepEqual(routeLink('panels://app/dev/tickets/example/?mode=preview#result', clicked), {
    kind: 'browser',
    url: 'https://panels.test/dev/tickets/example/?mode=preview#result',
  });
});

test('a click counts for one second, and no click at all never counts', () => {
  assert.equal(userJustActed(0, 5_000), false);
  assert.equal(userJustActed(5_000, 5_000 + USER_ACTION_WINDOW_MS), true);
  assert.equal(userJustActed(5_000, 5_001 + USER_ACTION_WINDOW_MS), false);
});
