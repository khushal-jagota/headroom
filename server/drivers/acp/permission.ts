import type { PermissionOption, RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable';
import { PermissionAskOption } from '../../conversation/events.ts';
import { is_record } from '../../core/records.ts';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

// A title or a prose description alone does not establish what the tool will touch.
// Read only the target fields. Raw input can also contain file contents and credentials.
export function permission_scope({ toolCall: tool, options }: RequestPermissionRequest) {
  const input = is_record(tool.rawInput) ? tool.rawInput : {};
  const paths = new Set<string>();
  for (const location of tool.locations ?? []) paths.add(location.path);
  for (const item of tool.content ?? []) if (item.type === 'diff') paths.add(item.path);
  const path = text(input.path);
  if (path) paths.add(path);
  const files = [...paths].filter((path) => path.trim());
  const command = text(input.command) ?? text(input.CommandLine);
  const access = tool.kind && tool.kind !== 'other' ? tool.kind : null;
  const has_target = access === 'execute' ? !!command : files.length > 0 || (!access && !!command);
  const detail = [
    access ? `Access: ${access}` : 'The agent did not specify the access it needs.',
    ...files.map((path) => `File: ${path}`),
    ...(command ? [`Command: ${command}`] : []),
  ];
  if (access === 'execute' && !command) detail.push('The agent did not specify a command.');
  else if (!has_target) detail.push('The agent did not specify a target.');

  // A reply carries only an ID. If two choices share one, neither can be selected unambiguously.
  const distinct = options.filter(
    (option) => options.filter((other) => other.optionId === option.optionId).length === 1,
  );
  const shown = (option: PermissionOption) =>
    option.kind.startsWith('reject') || (!!access && has_target);
  // An allow choice without a named target stays hidden. Only Dangerous mode can choose it.
  return {
    detail: detail.join('\n'),
    offered: distinct.filter(shown),
    withheld: distinct.filter((option) => !shown(option)),
  };
}

export function permission_choice(option: PermissionOption): PermissionAskOption {
  // ACP can describe a plan bypass and ordinary approval with the same allow_once kind.
  const bypass =
    option.kind.startsWith('allow') &&
    (option.optionId === 'plan_bypass' ||
      /\b(?:bypass (?:the )?plan|plan bypass)\b/i.test(option.name));
  const scope = {
    allow_once: bypass ? 'Bypass plan once' : 'Allow once',
    allow_always: bypass ? 'Bypass plan persistently' : 'Allow persistent access',
    reject_once: 'Deny once',
    reject_always: 'Always deny',
  }[option.kind];
  const name = option.name.trim();
  const redundant = name.toLowerCase() === scope.toLowerCase() || /^(allow|deny)$/i.test(name);
  return new PermissionAskOption({
    option_id: option.optionId,
    option_kind: bypass ? 'allow_plan_bypass' : option.kind,
    label: name && !redundant ? `${scope} — ${name}` : scope,
  });
}
