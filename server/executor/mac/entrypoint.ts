#!/usr/bin/env node
/**
 * The signed launcher and versioned runtimes enter the same ordinary CLI.
 * Installed machines, launchers and older updaters start from this exact path, so it stays
 * here. The rest of the machine code lives in `../machine/`.
 */
import { main } from '../../cli/main.ts';
import { setFlagsFromString } from 'node:v8';
// Node 24 WASM wrapper lifetime race: https://github.com/nodejs/node/issues/66366
if (process.versions.node.startsWith('24.')) setFlagsFromString('--no-wasm-code-gc');
await main();
