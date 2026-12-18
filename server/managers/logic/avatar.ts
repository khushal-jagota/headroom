/**
 * The Felt 2 avatar catalog: 18 characters and 12 eyes, in the approved order. The server,
 * the web app and the iPhone app name a choice by these keys. The order is the editor's order
 * and the tie order for new defaults; never reorder or rename a key, because rows store them.
 */
export const AVATAR_CHARACTERS = [
  'wizard',
  'toadstool',
  'racer',
  'diver',
  'ghost',
  'officer',
  'painter',
  'headphones',
  'press',
  'jester',
  'director',
  'terminal',
  'daisy',
  'orbit',
  'flare',
  'kettle',
  'centurion',
  'wings',
] as const;
export const AVATAR_EYES = [
  'deadpan',
  'round',
  'stern',
  'worried',
  'pips',
  'skeptic',
  'lizard',
  'joy',
  'spark',
  'spiral',
  'crosses',
  'hearts',
] as const;
export type AvatarCharacter = (typeof AVATAR_CHARACTERS)[number];
export type AvatarEyes = (typeof AVATAR_EYES)[number];
export interface Avatar {
  character: AvatarCharacter;
  eyes: AvatarEyes;
}
/** The Chief's avatar until the owner chooses another. */
export const CHIEF_DEFAULT_AVATAR: Avatar = { character: 'centurion', eyes: 'deadpan' };

export function isAvatarCharacter(value: unknown): value is AvatarCharacter {
  return (AVATAR_CHARACTERS as readonly unknown[]).includes(value);
}
export function isAvatarEyes(value: unknown): value is AvatarEyes {
  return (AVATAR_EYES as readonly unknown[]).includes(value);
}

/**
 * The stored default for a new Manager: the character used by the fewest existing Manager
 * defaults, and the eyes the same way, each choosing independently. The Chief's default counts
 * as one more use of its character and its eyes. Ties go to the earlier key in catalog order.
 */
export function next_default_avatar(existing_defaults: readonly Avatar[]): Avatar {
  const used = [CHIEF_DEFAULT_AVATAR, ...existing_defaults];
  return {
    character: least_used(
      AVATAR_CHARACTERS,
      used.map((avatar) => avatar.character),
    ),
    eyes: least_used(
      AVATAR_EYES,
      used.map((avatar) => avatar.eyes),
    ),
  };
}
function least_used<Key extends string>(catalog: readonly Key[], uses: readonly Key[]): Key {
  const counts = new Map<Key, number>(catalog.map((key) => [key, 0]));
  for (const key of uses) if (counts.has(key)) counts.set(key, counts.get(key)! + 1);
  // reduce keeps the first of equal counts, so the catalog order breaks ties.
  return catalog.reduce((best, key) => (counts.get(key)! < counts.get(best)! ? key : best));
}
