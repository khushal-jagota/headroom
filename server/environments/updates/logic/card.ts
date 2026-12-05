/** The update card's words. Web, the iPhone and the desktop update page draw this card. */
import type {
  MachineUpdateState,
  UpdateCardFacts,
  UpdateCardExperience,
  UpdateCardMachine,
  UpdateCardView,
  UpdateInterruption,
} from '../view_contracts.d.ts';

export const update_copy = {
  confirm: {
    title: 'Update Panels?',
    lead: "Panels restarts and can't be used until it's back.",
    interruption: 'Running agents stop, then pick up again.',
    cancel: 'Cancel',
    action: 'Update',
  },
  updating: { title: 'Updating Panels', lead: "Panels reopens by itself when it's done." },
  late: {
    title: "Panels isn't back yet",
    lead: "It's taking longer than usual. Panels reopens by itself when it's back.",
  },
  failed: {
    title: "The update didn't install",
    restored: 'Panels is back on the version you had.',
    retry: 'Try again',
    continue: 'Continue',
    card: "Update didn't install",
    row: "Didn't install",
  },
  current: 'Panels is up to date',
  phone: {
    update: 'Update Panels',
    behind: 'Update this app in TestFlight first.',
    testflight: 'Open TestFlight',
  },
} satisfies UpdateCardExperience['copy'];

function experience(facts: UpdateCardFacts): UpdateCardExperience {
  const attempt = facts.attempt;
  const failed = facts.machines.filter(
    (machine) =>
      machine.state === 'failed' ||
      (machine.state === 'unavailable' && machine.attempt_id !== null),
  );
  const names = failed.map((machine) => machine.name);
  const last_name = names.at(-1);
  const phone_title =
    names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${last_name}` : last_name;
  return {
    copy: update_copy,
    failure:
      attempt?.state === 'failed'
        ? {
            detail: attempt.detail,
            previous_version_available:
              !!attempt.from_sha &&
              attempt.from_sha === facts.app_sha &&
              attempt.rollback_failed !== true &&
              facts.writes_admitted !== false,
          }
        : null,
    machine_failure: phone_title
      ? {
          title: `${names.length === 1 ? phone_title : `${names.length} machines`} didn't update`,
          phone_title: `${phone_title} didn't update`,
          phone_lead:
            names.length === 1
              ? 'It keeps running the version it had.'
              : 'They keep running the version they had.',
          can_retry: failed.some((machine) => machine.can_retry),
        }
      : null,
  };
}

export function update_card(facts: UpdateCardFacts): UpdateCardView {
  const allows = (action: UpdateCardFacts['allowed_actions'][number]) =>
    facts.allowed_actions.includes(action);
  const card = {
    detail: null,
    action: null,
    track: false,
    experience: experience(facts),
    impact: impact(facts),
    warnings: facts.state === 'available' ? device_warnings(facts) : [],
    machines: card_machines(facts).map((machine) => ({
      ...machine,
      label: machine_label(machine),
    })),
  };
  switch (facts.state) {
    case 'available':
      return {
        ...card,
        title: 'Update available',
        tone: 'settled',
        action:
          allows('update') && facts.available !== null
            ? { label: update_copy.confirm.action, does: 'install' }
            : null,
      };
    case 'updating':
      return { ...card, title: 'Updating…', tone: 'changing', track: true };
    case 'failed':
      return {
        ...card,
        title: update_copy.failed.card,
        tone: 'wrong',
        detail: facts.detail ?? facts.attempt?.detail ?? null,
        action:
          allows('retry') && facts.attempt !== null
            ? { label: update_copy.failed.retry, does: 'retry' }
            : null,
      };
    default:
      return { ...card, ...settled(facts) };
  }
}

/** With no server update in question, the card speaks for the machines and the last check. */
function settled(facts: UpdateCardFacts): Pick<UpdateCardView, 'title' | 'tone' | 'detail'> {
  const installed =
    facts.attempt?.state === 'done' &&
    facts.app_sha !== '' &&
    facts.attempt.to_sha === facts.app_sha;
  const unchecked = facts.state === 'check_unavailable';
  const detail = unchecked ? 'Couldn’t confirm the latest version.' : null;
  const rows = facts.machines;
  if (rows.some((row) => row.state === 'failed' || row.state === 'unavailable'))
    return { title: 'Machine update needs attention', tone: 'wrong', detail };
  if (rows.some((row) => row.state === 'updating'))
    return { title: 'Updating machines…', tone: 'changing', detail };
  if (rows.some((row) => row.state === 'waiting'))
    return { title: 'Machine updates', tone: 'done', detail };
  // A failed check is a problem even after an install. The install shows only while unchecked.
  if (unchecked)
    return { title: 'Couldn’t check for updates', tone: 'wrong', detail: facts.detail };
  if (facts.state === 'up_to_date') return { title: 'Up to date', tone: 'done', detail: null };
  if (installed) return { title: 'Update installed', tone: 'done', detail: null };
  return { title: 'Not checked for updates', tone: 'done', detail: null };
}

/** An offer, a running update, or a failed one that offers Try again, which stops agents again. */
function impact(facts: UpdateCardFacts): UpdateCardView['impact'] {
  const interruption: UpdateInterruption | null | undefined =
    facts.state === 'available'
      ? facts.interruption
      : facts.state === 'updating' ||
          (facts.state === 'failed' && facts.allowed_actions.includes('retry'))
        ? facts.attempt?.interruption
        : null;
  if (!interruption) return null;
  return interruption.stops_agents
    ? { sentence: 'This update stops your agents', agents: interruption.agents }
    : { sentence: 'Your agents keep running', agents: [] };
}

/**
 * While a newer release is offered, each machine describes that offer. Only a target that the
 * last update left unfinished stays, so the owner can still see and retry it.
 */
function card_machines(facts: UpdateCardFacts): readonly MachineUpdateState[] {
  if (facts.state !== 'available' || facts.available === null) return facts.machines;
  return facts.machines.map((machine) =>
    machine.attempt_id !== null && machine.state !== 'current'
      ? machine
      : (facts.available_machines.find((offered) => offered.machine_id === machine.machine_id) ??
        machine),
  );
}

function machine_label(machine: MachineUpdateState): UpdateCardMachine['label'] {
  switch (machine.state) {
    case 'current':
      return machine.attempt_id ? 'Done' : 'Up to date';
    case 'available':
      return machine.present ? 'Will update' : 'Updates when it is back';
    case 'waiting':
      return 'Updates when it is back';
    case 'updating':
      return 'Updating…';
    case 'failed':
      return 'Update failed';
    case 'unavailable':
      return 'Needs an update to continue';
  }
}

/** Only the update on offer warns about the devices it will affect. */
function device_warnings(facts: UpdateCardFacts): string[] {
  const limits = facts.available?.compatibility;
  if (!limits) return [];
  const warnings = new Set<string>();
  for (const client of facts.client_versions) {
    if (
      client.kind === 'ios' &&
      client.build !== undefined &&
      client.build < limits.ios.minimum_build
    )
      warnings.add('Update the iPhone app in TestFlight first.');
    else if (
      client.kind === 'desktop' &&
      client.bridge_version !== undefined &&
      client.bridge_version < limits.desktop_shell.minimum_bridge_version
    )
      warnings.add('Your desktop app needs an update first.');
    else if (
      client.kind === 'machine' &&
      ((client.protocol_version !== undefined &&
        (client.protocol_version < limits.machine.minimum_protocol_version ||
          client.protocol_version > limits.machine.maximum_protocol_version)) ||
        (client.outbox_format !== undefined && client.outbox_format !== limits.outbox_format))
    ) {
      const name = facts.machines.find((row) => row.machine_id === client.device_id)?.name;
      warnings.add(`${name ?? 'A machine'} needs an update to continue.`);
    }
  }
  return [...warnings];
}
