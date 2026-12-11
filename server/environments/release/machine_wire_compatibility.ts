/** Conservative schema admission: optional additions never narrow an old message. */
import { isDeepStrictEqual } from 'node:util';
import { is_record } from '../../core/records.ts';

type Definitions = Record<string, unknown>;

/** A required string tag with unique values keeps oneOf branches disjoint. */
function tagged_branches(schema: Definitions, defs: Definitions): Map<string, string> | null {
  const tag = is_record(schema.discriminator) ? schema.discriminator.propertyName : null;
  if (
    typeof tag !== 'string' ||
    !Array.isArray(schema.required) ||
    !schema.required.includes(tag) ||
    !Array.isArray(schema.oneOf)
  )
    return null;
  const branches = new Map<string, string>();
  const tags = new Set<string>();
  for (const arm of schema.oneOf) {
    if (
      !is_record(arm) ||
      Object.keys(arm).length !== 1 ||
      typeof arm.$ref !== 'string' ||
      !arm.$ref.startsWith('#/$defs/')
    )
      return null;
    const branch = defs[arm.$ref.slice(8)];
    const property =
      is_record(branch) && is_record(branch.properties) ? branch.properties[tag] : null;
    const value = is_record(property) ? property.const : null;
    if (typeof value !== 'string' || tags.has(value)) return null;
    tags.add(value);
    branches.set(arm.$ref, value);
  }
  return branches;
}

function preserves_tagged_branches(
  old: Definitions,
  next: Definitions,
  defs: { old: Definitions; next: Definitions },
): boolean {
  const before = tagged_branches(old, defs.old);
  const after = tagged_branches(next, defs.next);
  return (
    before !== null &&
    after !== null &&
    [...before].every(([ref, value]) => after.get(ref) === value)
  );
}

function additive(
  old: unknown,
  next: unknown,
  defs?: { old: Definitions; next: Definitions },
): boolean {
  if (isDeepStrictEqual(old, next)) return true;
  if (!is_record(old) || !is_record(next)) return false;
  for (const [name, value] of Object.entries(old)) {
    if (!(name in next)) return false;
    if (name === 'enum') {
      // A wider enum accepts every previous message. New event senders still need peer opt-in.
      if (
        !Array.isArray(value) ||
        !Array.isArray(next[name]) ||
        !value.every((entry) =>
          (next[name] as unknown[]).some((candidate) => isDeepStrictEqual(entry, candidate)),
        )
      )
        return false;
    } else if (name === 'oneOf' && defs && preserves_tagged_branches(old, next, defs)) {
      // A new command with its own tag cannot overlap older commands. Its sender still needs opt-in.
      continue;
    } else if (name === 'properties' || name === '$defs') {
      if (!is_record(value) || !is_record(next[name])) return false;
      for (const [field, schema] of Object.entries(value))
        if (!(field in next[name]) || !additive(schema, next[name][field], defs)) return false;
    } else if (!additive(value, next[name], defs)) return false;
  }
  // A new constraint can reject old data. Only annotations and optional properties are additions.
  return Object.keys(next).every(
    (name) =>
      name in old || ['description', 'title', 'default', 'properties', '$defs'].includes(name),
  );
}
function definitions(schema: unknown): Record<string, unknown> {
  if (!is_record(schema) || !is_record(schema.$defs))
    throw new Error('Invalid executor wire schema');
  return schema.$defs;
}
const channel_roots = [
  'MacUpdateCheck',
  'MacUpdateReport',
  'MacRuntimeManifest',
  'ExecutorIdentity',
  'LeaseReply',
  'LeaseRefused',
] as const;
function channel_closure(schema: unknown): Record<string, unknown> {
  const defs = definitions(schema),
    kept: Record<string, unknown> = {};
  const visit = (name: string) => {
    if (name in kept) return;
    if (!(name in defs)) throw new Error('Missing update-channel definition: ' + name);
    let definition = defs[name];
    if (name === 'LeaseReply' || name === 'LeaseRefused') {
      if (
        !is_record(definition) ||
        !is_record(definition.properties) ||
        !('update' in definition.properties)
      )
        throw new Error('Lease envelope lost the machine update offer');
      definition = {
        ...definition,
        properties: { update: definition.properties.update },
        required:
          Array.isArray(definition.required) && definition.required.includes('update')
            ? ['update']
            : [],
      };
    }
    kept[name] = definition;
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (is_record(value)) {
        if (typeof value.$ref === 'string') {
          if (!value.$ref.startsWith('#/$defs/'))
            throw new Error('External wire reference is unsupported');
          visit(value.$ref.slice(8));
        }
        Object.values(value).forEach(walk);
      }
    };
    walk(definition);
  };
  for (const name of channel_roots) visit(name);
  return kept;
}
export function check_machine_wire(
  previous: unknown,
  candidate: unknown,
  channel_version: number,
): void {
  if (channel_version !== 1) throw new Error('Machine update channel must remain version 1');
  if (
    !is_record(previous) ||
    !is_record(candidate) ||
    !Array.isArray(previous.roots) ||
    !Array.isArray(candidate.roots)
  )
    throw new Error('Invalid machine wire roots');
  for (const name of channel_roots)
    if (previous.roots.includes(name) && !candidate.roots.includes(name))
      throw new Error('Machine update channel root was removed: ' + name);
  if (!additive({ $defs: channel_closure(previous) }, { $defs: channel_closure(candidate) }))
    throw new Error('Machine update channel changed non-additively');
  if (
    !is_record(previous) ||
    !is_record(candidate) ||
    !is_record(previous.manifest) ||
    !is_record(candidate.manifest)
  )
    throw new Error('Invalid wire version manifest');
  const before = previous.manifest.protocol_version,
    after = candidate.manifest.protocol_version;
  if (
    !Number.isSafeInteger(before) ||
    !Number.isSafeInteger(after) ||
    Number(after) < Number(before)
  )
    throw new Error('Invalid machine protocol progression');
  if (
    after === before &&
    (!Array.isArray(previous.roots) ||
      !Array.isArray(candidate.roots) ||
      previous.roots.some((root) => !(candidate.roots as unknown[]).includes(root)))
  )
    throw new Error('Machine wire roots changed without a protocol increase');
  if (after === before) {
    const defs = { old: definitions(previous), next: definitions(candidate) };
    if (!additive({ $defs: defs.old }, { $defs: defs.next }, defs))
      throw new Error('Non-additive machine wire change requires a protocol increase');
  }
}
