/** Exact ordered text that Panels supplies for one explicit worker step. */
import type { Ticket } from '../../tickets/contracts.ts';
import { stage_ownership_mode, gating_field } from '../../tickets/logic/rules/stages.ts';
import { proposal_reviewer } from '../../tickets/logic/rules/review.ts';
import type { WorkflowDefinition } from '../../worker_types/contracts.ts';
import { render_workflow_guide, stage_owner_label } from '../../worker_types/guidance.ts';
function first_read(ticket: Ticket): string {
  return ticket.workflow.fields.some((field) => field.id === 'brief')
    ? 'panels ticket show brief'
    : 'panels ticket show workflow';
}
export const READ_SEND_BACK =
  'Read the current send-back reason with panels ticket show --send-back.';
export const FOLLOW_YOUR_WORKFLOW_GUIDE =
  'Follow this Ticket’s workflow guide. ' +
  'Read the full guide again with panels ticket show workflow if needed.';
export interface WorkerStepInput {
  name: string;
  text: string;
  quoted: boolean;
}
export class WorkerStepPrompt {
  readonly inputs: readonly WorkerStepInput[];
  constructor(values: { inputs: readonly WorkerStepInput[] }) {
    this.inputs = values.inputs;
  }
  get model_text(): string {
    return this.inputs.map(_render_worker_step_input).join('\n\n');
  }
}
export function compose_worker_step_prompt(
  ticket: Ticket,
  options: {
    worker_type_definition: WorkflowDefinition;
    /** The attempt resumes a step whose last turn was cut off, for this reason. */
    resume_reason?: string | null;
    read_send_back?: boolean;
  },
): WorkerStepPrompt {
  const field = gating_field(options.worker_type_definition, ticket.stage) ?? 'the next step';
  const ownership = stage_ownership_mode(ticket.stage, options);
  const owner_label = stage_owner_label(ownership);
  const waits_for_review =
    proposal_reviewer({
      stage: ticket.stage,
      ceiling: ticket.ceiling,
      holder: ticket.ceiling_holder,
      workflow: options.worker_type_definition,
    }) !== null;
  let instruction =
    field === 'consequences' && ownership !== 'user'
      ? `Work ticket ${ticket.id} — ${ticket.title}. It is at Stage '${ticket.stage}'; ` +
        'complete the authorized Consequences work and submit its verified report. ' +
        (waits_for_review
          ? 'The ceiling holder reviews the Consequences report. '
          : 'The Consequences report settles below the ceiling. ') +
        'Preserve actual blockers and required human work. ' +
        'Do not repeat completed side effects. ' +
        `Stage owner: ${owner_label}.`
      : ownership === 'user'
        ? `Work ticket ${ticket.id} — ${ticket.title}. It is at Stage '${ticket.stage}'; ` +
          `open the collaborative discussion for the '${field}' field. ` +
          'Ask bounded questions or resume the Stage conversation, and do not file a ' +
          'proposal until the discussion has enough shared understanding. ' +
          (field === 'consequences'
            ? waits_for_review
              ? 'Once the required human work is complete, the Consequences report waits for the ceiling holder to review it. '
              : 'Once the required human work is complete, the Consequences report settles below the ceiling. '
            : 'Once filed, the answer settles below the ceiling and waits for approval at or beyond it. ') +
          `Stage owner: ${owner_label}.`
        : `Work ticket ${ticket.id} — ${ticket.title}. It is at Stage '${ticket.stage}'; ` +
          `take the next step and propose the '${field}' field for approval. ` +
          `Stage owner: ${owner_label}.`;
  if (options.resume_reason != null)
    instruction =
      `Your last turn on this step was cut off: ${options.resume_reason}. ` +
      'Check what it left behind, and do not repeat an external action that may already have happened. ' +
      instruction;
  const brief = ticket.field_values.brief;
  // Never send a clipped Brief. Large fields stay available through the CLI.
  const include_brief = brief && brief.length <= 16_384;
  instruction += include_brief
    ? ' Read the complete Brief below first. If you suspect later edits, read panels ticket show brief in full.'
    : ` Read your Ticket first: ${first_read(ticket)}. Read the entire result in sections if needed.`;
  if (ticket.workflow.specialist_skill)
    instruction += ` Specialist skill: ${ticket.workflow.specialist_skill}. Read it in full if missing from context.`;
  instruction += ` ${FOLLOW_YOUR_WORKFLOW_GUIDE}`;
  if (options.read_send_back) instruction += ` ${READ_SEND_BACK}`;
  if (ticket.starting_branch)
    instruction += ` The Ticket starting branch is ${ticket.starting_branch}. Target it for the pull request unless the Ticket explicitly names another target.`;
  return new WorkerStepPrompt({
    inputs: [
      {
        name: 'stage instruction',
        text: instruction,
        quoted: false,
      },
      ...(field === 'consequences'
        ? [
            {
              name: 'Consequences work and recovery',
              text: options.worker_type_definition.stages.find(
                (stage) => stage.id === ticket.stage,
              )!.instructions,
              quoted: true,
            },
          ]
        : []),
      ...(include_brief ? [{ name: 'Ticket Brief', text: brief, quoted: true }] : []),
    ],
  });
}
function _render_worker_step_input(item: WorkerStepInput): string {
  return item.quoted ? `[${item.name}]\n${item.text}\n[/${item.name}]` : item.text;
}

export function worker_step_memory_loss_prompt(ticket: Ticket): string {
  return (
    'Your context was compacted, so the conversation you were working from is gone. ' +
    `Re-read your Ticket with ${first_read(ticket)}, read the full result and reload panels and panels-worker. ` +
    (ticket.workflow.specialist_skill
      ? `Reload ${ticket.workflow.specialist_skill} in full. `
      : '') +
    `Follow this Ticket’s workflow guide, then continue this step. ${READ_SEND_BACK}` +
    '\n\n[Ticket workflow guidance]\n' +
    render_workflow_guide(ticket.workflow) +
    '\n[/Ticket workflow guidance]' +
    (ticket.starting_branch
      ? `\n\nThe Ticket starting branch is ${ticket.starting_branch}. Target it for the pull request unless the Ticket explicitly names another target.`
      : '')
  );
}

export function mid_step_memory_loss_prompt(ticket: Ticket): string {
  return (
    `You are part-way through a step on ticket ${ticket.id} — ${ticket.title}, at Stage '${ticket.stage}'. ` +
    worker_step_memory_loss_prompt(ticket)
  );
}
