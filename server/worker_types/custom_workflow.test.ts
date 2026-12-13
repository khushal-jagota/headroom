import { expect, test } from 'vitest';
import { custom_workflow_from_dict } from './store.ts';
import { workflow_manifest } from './registry.ts';
import { ticket_schema_document } from '../cli/ticket_schema.ts';

const workflow = ticket_schema_document(['create']).create!.example.workflow;

test('the documented workflow round trips and stale derived values fail', () => {
  const parsed = custom_workflow_from_dict(workflow);
  const shown = workflow_manifest(parsed);
  expect(custom_workflow_from_dict(shown)).toEqual(parsed);
  const adapted = workflow_manifest(parsed, 'coding', null);
  expect(custom_workflow_from_dict(adapted, 'coding', 'panels-worker-coding')).toEqual(parsed);
  expect(() => custom_workflow_from_dict({ ...shown, default_ceiling: 'done' })).toThrow(
    'default_ceiling does not match',
  );
  expect(() => custom_workflow_from_dict({ ...shown, surprise: true })).toThrow(
    'missing or unknown keys',
  );
});

// A valid stage order alone cannot detect an omitted or misplaced Brief field.
test('new custom workflows require the Brief stage and its field first', () => {
  const { stages, fields, label, guidance } = custom_workflow_from_dict(workflow);
  const check = (order: typeof stages, results: typeof fields) =>
    custom_workflow_from_dict({ label, guidance, stages: order, fields: results });
  const error = /Brief.*first/;
  expect(() => check(stages.slice(1), fields.slice(1))).toThrow(error);
  expect(() => check([stages[1], stages[0], ...stages.slice(2)], fields)).toThrow(error);
  expect(() => check(stages, [...fields].reverse())).toThrow(error);
});
