// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readdirSync, readFileSync } from 'node:fs';
// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SPIN_KEYFRAMES } from '../src/lib/spinnerClock';

// Every spinner turns in step only while each one runs the shared keyframes on the shared timing:
// lib/spinnerClock.ts finds spinners by that keyframes name. A spinner with keyframes of its own,
// or another duration, turns out of step again, and nothing on screen fails.
type DirEntry = { name: string; parentPath: string; isFile(): boolean };
const root = new URL('../../', import.meta.url);
function files(folder: string): string[] {
  return readdirSync(new URL(folder, root), { recursive: true, withFileTypes: true })
    .filter((entry: DirEntry) => entry.isFile() && /\.(svelte|css)$/.test(entry.name))
    .map((entry: DirEntry) => `${entry.parentPath.replace(/\/$/, "")}/${entry.name}`);
}
const sources = [...files('web/src/'), ...files('assets/')].map((path) => ({ path, text: readFileSync(path, 'utf8') as string }));

describe('spinners in step', () => {
  it('turns every spinner on the one keyframes and the one timing', () => {
    const turning = sources.flatMap(({ path, text }) =>
      [...text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)]
        .filter((match) => /rotate\(/.test(match[2]))
        .map((match) => `${match[1]} in ${path.slice(fileURLToPath(root).length)}`));
    expect(turning).toEqual([`${SPIN_KEYFRAMES} in assets/app.css`]);
    // Without a start, a spinner that rests turned (the system line) begins its turn from there.
    expect(sources.find(({ path }) => path.endsWith('assets/app.css'))!.text).toMatch(new RegExp(`@keyframes ${SPIN_KEYFRAMES} \\{\\s*from \\{\\s*transform: rotate\\(0deg\\);`));
    const uses = sources.flatMap(({ text }) => [...text.matchAll(new RegExp(`animation:\\s*${SPIN_KEYFRAMES}\\s+([^\\s;]+)`, 'g'))].map((match) => match[1]));
    expect(uses.length).toBeGreaterThan(5);
    expect(new Set(uses)).toEqual(new Set(['var(--motion-loop-spin)']));
  });
});
