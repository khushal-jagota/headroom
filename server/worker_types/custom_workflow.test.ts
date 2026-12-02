import { expect, test } from 'vitest';
import { custom_workflow_from_dict } from './store.ts';
import { workflow_manifest } from './registry.ts';

const workflow = {
  label: 'Work',
  guidance: '',
  stages: [
    {
      id: 'work',
      label: 'Work',
      gating_field: 'work',
      is_terminal: false,
      ownership_mode: 'worker',
      instructions: '',
    },
    {
      id: 'done',
      label: 'Done',
      gating_field: null,
      is_terminal: true,
      ownership_mode: null,
      instructions: '',
    },
  ],
  fields: [{ id: 'work', label: 'Work' }],
};

test('shown workflows round trip and stale derived values fail', () => {
  const parsed = custom_workflow_from_dict(workflow);
  const shown = workflow_manifest(parsed);
  expect(custom_workflow_from_dict(shown)).toEqual(parsed);
  const adapted = workflow_manifest(parsed, 'coding', null);
  expect(custom_workflow_from_dict(adapted, 'coding', 'panels-worker-coding')).toEqual(parsed);
  expect(() => custom_workflow_from_dict({ ...shown, default_ceiling: 'done' })).toThrow(
    'default_ceiling does not match',
  );
  expect(() => custom_workflow_from_dict({ ...workflow, surprise: true })).toThrow(
    'missing or unknown keys',
  );
});

// The documented example must remain valid input to the same parser as Ticket creation.
test('the create schema example contains a valid custom workflow', async () => {
  const { ticket_schema_document } = await import('../cli/ticket_schema.ts');
  const example = ticket_schema_document(['create']).create!.example;
  expect(() => custom_workflow_from_dict(example.workflow)).not.toThrow();
});
