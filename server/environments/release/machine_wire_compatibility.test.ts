import { expect, test } from 'vitest';
import { check_machine_wire } from './machine_wire_compatibility.ts';

function schema() {
  const update = {
    type: 'object',
    properties: { target: { type: 'string' } },
    required: ['target'],
  };
  return {
    roots: ['Work'],
    manifest: { protocol_version: 27 },
    $defs: {
      MacUpdateCheck: update,
      MacUpdateReport: { type: 'object', properties: {} },
      MacRuntimeManifest: { type: 'object', properties: {} },
      ExecutorIdentity: { type: 'object', properties: {} },
      LeaseReply: {
        type: 'object',
        properties: { update: { $ref: '#/$defs/MacUpdateCheck' } },
        required: ['update'],
      },
      LeaseRefused: {
        type: 'object',
        properties: { update: { $ref: '#/$defs/MacUpdateCheck' } },
        required: ['update'],
      },
      Work: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'] },
    },
  };
}
test('wire changes require a protocol increase, while optional fields remain additive', () => {
  const before = schema(),
    candidate = schema();
  Object.assign(candidate.$defs.Work.properties, { extra: { type: 'boolean' } });
  expect(() => check_machine_wire(before, candidate, 1)).not.toThrow();
  candidate.$defs.Work.properties.task.type = 'number';
  expect(() => check_machine_wire(before, candidate, 1)).toThrow('protocol increase');
  candidate.manifest.protocol_version++;
  expect(() => check_machine_wire(before, candidate, 1)).not.toThrow();
});
test('protocol increase never permits update-channel or lease-offer restrictions', () => {
  const before = schema(),
    candidate = schema();
  candidate.manifest.protocol_version++;
  candidate.$defs.MacUpdateCheck.properties.target.type = 'number';
  expect(() => check_machine_wire(before, candidate, 1)).toThrow('update channel');
  candidate.$defs.MacUpdateCheck = structuredClone(before.$defs.MacUpdateCheck);
  delete (candidate.$defs.LeaseRefused.properties as Record<string, unknown>).update;
  expect(() => check_machine_wire(before, candidate, 1)).toThrow('update offer');
  candidate.$defs.LeaseRefused = structuredClone(before.$defs.LeaseRefused);
  before.roots.push('LeaseReply');
  expect(() => check_machine_wire(before, candidate, 1)).toThrow('channel root');
  expect(() => check_machine_wire(before, before, 2)).toThrow('version 1');
});

// A new event stays behind peer capability negotiation. Widening its enum keeps every old message valid.
test('a gated event enum can widen at the same protocol but cannot lose old values', () => {
  const before = schema(),
    candidate = schema();
  Object.assign(before.$defs, { Method: { type: 'string', enum: ['prompt', 'turn_ended'] } });
  Object.assign(candidate.$defs, {
    Method: { type: 'string', enum: ['prompt', 'turn_ended', 'agent_turn_started'] },
  });
  expect(() => check_machine_wire(before, candidate, 1)).not.toThrow();
  Object.assign(candidate.$defs, { Method: { type: 'string', enum: ['agent_turn_started'] } });
  expect(() => check_machine_wire(before, candidate, 1)).toThrow('protocol increase');
});

// A peer opts into the new command. The gate still rejects ambiguous or removed variants.
test('a discriminated command union can add a distinct tagged branch at the same protocol', () => {
  const command = (kind: string) => ({
    type: 'object',
    properties: { kind: { const: kind, type: 'string' } },
  });
  const start = { $ref: '#/$defs/Start' };
  const prepare = { $ref: '#/$defs/Prepare' };
  const union = (oneOf: (typeof start)[]) => ({
    type: 'object',
    discriminator: { propertyName: 'kind' },
    properties: { kind: { type: 'string' } },
    required: ['kind'],
    oneOf,
  });
  const before = schema(),
    candidate = schema();
  Object.assign(before.$defs, { Command: union([start]), Start: command('start') });
  const command_union = union([start, prepare]);
  const preparation = command('prepare_files');
  Object.assign(candidate.$defs, {
    Command: command_union,
    Start: command('start'),
    Prepare: preparation,
  });
  expect(() => check_machine_wire(before, candidate, 1)).not.toThrow();
  preparation.properties.kind.const = 'start';
  expect(() => check_machine_wire(before, candidate, 1)).toThrow('protocol increase');
  preparation.properties.kind.const = 'prepare_files';
  command_union.oneOf = [prepare];
  expect(() => check_machine_wire(before, candidate, 1)).toThrow('protocol increase');
});
