/** `panels ticket schema`: the keys the Ticket create and edit routes accept, offline. */
import {
  TICKET_CREATE_KEYS,
  TICKET_EDIT_KEYS,
  type TicketCreateKey,
  type TicketEditKey,
} from '../tickets/logic/body_keys.ts';

const CREATE: Record<TicketCreateKey, string> = {
  worker_type: 'Worker type id from panels worker-type list. Required unless workflow is given.',
  workflow:
    'For presets and custom workflows, needs_brief must come first and gate the first field, brief. Consequences is optional. Supply label, guidance, stages and fields for custom workflows. Copied derived values must match.',
  employee_backend: 'Backend that runs the Worker. Default: the Worker type setting.',
  employee_launch_model: 'Model on that backend.',
  employee_launch_reasoning_effort: 'Reasoning effort, for a model that takes one, or null.',
  machine_id: 'Destination from panels machine list. Default: the home.',
  title: 'Required. A short title.',
  brief:
    'Optional Markdown text for the required Brief. If omitted or blank, the Worker drafts it. The same ceiling applies to both authors.',
  deadline: 'A date (YYYY-MM-DD) or ISO week (YYYY-Www), or null.',
  starting_branch:
    'Remote branch for the initial checkout and default pull request target, or null.',
  project: 'Project name. Use project or project_id.',
  project_id: 'Project id.',
  manager:
    'Who supervises it: {"kind":"manager","id":"MANAGER_ID"} or {"kind":"chief","id":"chief"}. Default: the Chief.',
  blocked_by_ticket_ids: 'Ticket ids this Ticket waits for.',
  ceiling: 'The Stage where proposals start waiting for a person. Default: the brief.',
  ceiling_holder:
    'Use {"kind":"owner","id":"owner"} or the direct supervisor from manager. The creator is the default only if eligible. Otherwise set ceiling_holder explicitly.',
};
const EDIT: Record<TicketEditKey, string> = {
  title: 'A new title.',
  deadline: 'A date (YYYY-MM-DD) or ISO week (YYYY-Www), or null to clear it.',
  starting_branch: 'Remote branch for new checkouts and default pull request target, or null.',
  project: 'Project name, or null.',
  project_id: 'Project id, or null.',
  manager: 'Move it: {"kind":"manager","id":"MANAGER_ID"} or {"kind":"chief","id":"chief"}.',
  recap: 'Replace the recap text.',
  field_values:
    'Stage result fields to replace: {"FIELD_ID": "text"}. Editing clears the approval.',
  replaced_field_values:
    'Required with field_values: the text each field held when you read it, {"FIELD_ID": "text"}. The edit is refused if a field changed since.',
  ceiling: 'A new ceiling Stage.',
  ceiling_holder: 'Who decides at the ceiling: owner, the Chief, or a Manager, as {"kind","id"}.',
};
const EXAMPLES: Record<'create' | 'edit', Record<string, unknown>> = {
  create: {
    worker_type: 'coding',
    title: 'Add the export button',
    brief: 'Add an export button to the report page.',
    manager: { kind: 'chief', id: 'chief' },
    workflow: {
      label: 'Export',
      guidance: 'Keep the export simple.',
      stages: [
        {
          id: 'needs_brief',
          label: 'Brief',
          gating_field: 'brief',
          is_terminal: false,
          ownership_mode: 'worker',
          instructions: 'Describe the job.',
        },
        {
          id: 'needs_work',
          label: 'Work',
          gating_field: 'work',
          is_terminal: false,
          ownership_mode: 'worker',
          instructions: 'Do the work.',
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
      fields: [
        { id: 'brief', label: 'Brief' },
        { id: 'work', label: 'Work' },
      ],
    },
  },
  edit: { title: 'Add the CSV export button', deadline: '2026-12-01' },
};
export function ticket_schema_document(operations: string[]) {
  return Object.fromEntries(
    operations.map((operation) => {
      const keys = operation === 'create' ? TICKET_CREATE_KEYS : TICKET_EDIT_KEYS;
      const meaning: Record<string, string> = operation === 'create' ? CREATE : EDIT;
      return [
        operation,
        {
          command: `panels ticket ${operation}${operation === 'edit' ? ' TICKET_ID' : ''} < FILE`,
          keys: Object.fromEntries(keys.map((key) => [key, meaning[key]])),
          example: EXAMPLES[operation as 'create' | 'edit'],
        },
      ];
    }),
  );
}
export function ticket_schema_text(document: ReturnType<typeof ticket_schema_document>): string {
  const sections = Object.entries(document).map(([operation, entry]) => {
    const width = Math.max(...Object.keys(entry.keys).map((key) => key.length)) + 2;
    return [
      `ticket ${operation} takes one JSON object: ${entry.command}`,
      ...Object.entries(entry.keys).map(([key, meaning]) => `  ${key.padEnd(width)}${meaning}`),
      'Example:',
      `  ${JSON.stringify(entry.example)}`,
    ].join('\n');
  });
  return sections.join('\n\n');
}
