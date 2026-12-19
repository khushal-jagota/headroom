/** Manager and Chief avatars: each stored default, the owner's choice, and the colour. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { CHIEF_SETTINGS_KEY } from '../worker_settings/service.ts';
import {
  CHIEF_DEFAULT_AVATAR,
  isAvatarCharacter,
  isAvatarEyes,
  next_default_avatar,
  type Avatar,
  type AvatarColour,
  type ManagerColour,
  MANAGER_COLOURS,
  AVATAR_COLOURS,
  next_manager_colour,
} from './logic/avatar.ts';
import type { AvatarEntry, AvatarsResponse } from './contracts.ts';

const CHIEF_DEFAULT_COLOUR: AvatarColour = 'colour-steel';

export function parse_colour(raw: unknown, chief: true): AvatarColour | null;
export function parse_colour(raw: unknown, chief?: false): ManagerColour | null;
export function parse_colour(raw: unknown, chief = false): AvatarColour | null {
  if (raw === null) return null;
  const colour = (chief ? AVATAR_COLOURS : MANAGER_COLOURS).find((key) => key === raw);
  if (!colour) throw new PlannerError('validation', 'Choose a colour from the avatar palette');
  return colour;
}

/** A request's `avatar`: a choice of two catalog keys, or null to clear the choice. */
export function parse_avatar_choice(raw: unknown): Avatar | null {
  if (raw === null) return null;
  if (
    !is_record(raw) ||
    Object.keys(raw).sort().join(',') !== 'character,eyes' ||
    !isAvatarCharacter(raw.character) ||
    !isAvatarEyes(raw.eyes)
  )
    throw new PlannerError(
      'validation',
      'avatar must be null or { character, eyes } with keys from the avatar catalog',
    );
  return { character: raw.character, eyes: raw.eyes };
}

function stored_avatar(character: string | null, eyes: string | null): Avatar | null {
  if (character === null && eyes === null) return null;
  if (!isAvatarCharacter(character) || !isAvatarEyes(eyes))
    throw new Error(`A stored avatar is not in the catalog: ${character} ${eyes}`);
  return { character, eyes };
}

/** The default a Manager created now stores, spread across the defaults already stored. */
export function new_manager_default_avatar(sql: ReadSql): Avatar & { colour: ManagerColour } {
  const rows = sql.all<{
    character: string | null;
    eyes: string | null;
    colour: ManagerColour;
    settled: number;
  }>(
    'SELECT avatar_default_character AS character, avatar_default_eyes AS eyes, COALESCE(colour, colour_default) AS colour, settled FROM managers',
  );
  const used: AvatarColour[] = rows.filter((row) => !row.settled).map((row) => row.colour);
  used.push(read_chief_avatar(sql).colour);
  return {
    ...next_default_avatar(rows.flatMap((row) => stored_avatar(row.character, row.eyes) ?? [])),
    colour: next_manager_colour(used),
  };
}

export function read_chief_avatar(sql: ReadSql): AvatarEntry {
  const row = sql.get<{
    avatar_character: string | null;
    avatar_eyes: string | null;
    colour: AvatarColour | null;
  }>('SELECT avatar_character, avatar_eyes, colour FROM chief_settings WHERE employee_id=?', [
    CHIEF_SETTINGS_KEY,
  ]);
  if (!row) throw new Error('Chief settings are missing');
  return {
    avatar: stored_avatar(row.avatar_character, row.avatar_eyes) ?? CHIEF_DEFAULT_AVATAR,
    avatar_default: CHIEF_DEFAULT_AVATAR,
    colour: row.colour ?? CHIEF_DEFAULT_COLOUR,
    colour_default: CHIEF_DEFAULT_COLOUR,
  };
}

export function set_chief_avatar(
  tx: TransactionSql,
  avatar: Avatar | null,
  colour?: AvatarColour | null,
): AvatarEntry {
  if (colour !== undefined)
    tx.run('UPDATE chief_settings SET colour=? WHERE employee_id=?', [colour, CHIEF_SETTINGS_KEY]);
  tx.run('UPDATE chief_settings SET avatar_character=?, avatar_eyes=? WHERE employee_id=?', [
    avatar?.character ?? null,
    avatar?.eyes ?? null,
    CHIEF_SETTINGS_KEY,
  ]);
  return read_chief_avatar(tx);
}

export function read_avatars(sql: ReadSql): AvatarsResponse {
  const rows = sql.all<{
    id: string;
    settled: number;
    avatar_default_character: string | null;
    avatar_default_eyes: string | null;
    avatar_character: string | null;
    avatar_eyes: string | null;
    colour_default: ManagerColour;
    colour: ManagerColour | null;
  }>(
    'SELECT id, settled, avatar_default_character, avatar_default_eyes, avatar_character, avatar_eyes, colour_default, colour FROM managers ORDER BY sidebar_position, id',
  );
  return {
    chief: read_chief_avatar(sql),
    managers: rows.map((row) => {
      const avatar_default = stored_avatar(row.avatar_default_character, row.avatar_default_eyes);
      if (!avatar_default) throw new Error(`Manager ${row.id} has no stored avatar default`);
      return {
        id: row.id,
        settled: Boolean(row.settled),
        avatar: stored_avatar(row.avatar_character, row.avatar_eyes) ?? avatar_default,
        avatar_default,
        colour: row.colour ?? row.colour_default,
        colour_default: row.colour_default,
      };
    }),
  };
}
