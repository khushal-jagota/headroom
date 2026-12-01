/** Staging gate: the branch's machine wire must stay compatible with the live release on main. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { check_machine_wire } from './machine_wire_compatibility.ts';

const schema_path = 'server/executor/wire.schema.json';
const previous = JSON.parse(
  execFileSync('git', ['show', `origin/main:${schema_path}`], { encoding: 'utf8' }),
);
const candidate = JSON.parse(readFileSync(schema_path, 'utf8'));
check_machine_wire(previous, candidate, 1);
console.log('Machine wire is compatible with main');
