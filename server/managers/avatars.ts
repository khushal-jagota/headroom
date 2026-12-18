/** Manager and Chief avatars: each stored default, the owner's choice, and the colour. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { PROJECTS_WITH_COLOURS } from '../projects/logic/index.ts';
import { CHIEF_SETTINGS_KEY } from '../worker_settings/service.ts';
import {
  CHIEF_DEFAULT_AVATAR,
  isAvatarCharacter,
  isAvatarEyes,
  next_default_avatar,
  type Avatar,
} from './logic/avatar.ts';
import type { AvatarColour, AvatarEntry, AvatarsResponse } from './contracts.ts';

/**
 * The colour a Manager's avatar is dyed in: its project's colour. The "Manager colours and
 * avatar settings" decision changes the colour only here.
 */
export function avatar_colour_of_manager(manager: { project_colour: number }): AvatarColour {
  return `colour-${manager.project_colour}`;
}
export const CHIEF_AVATAR_COLOUR: AvatarColour = 'colour-gold';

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
export function new_manager_default_avatar(sql: ReadSql): Avatar {
  const rows = sql.all<{ character: string | null; eyes: string | null }>(
    'SELECT avatar_default_character AS character, avatar_default_eyes AS eyes FROM managers',
  );
  return next_default_avatar(rows.flatMap((row) => stored_avatar(row.character, row.eyes) ?? []));
}

export function read_chief_avatar(sql: ReadSql): AvatarEntry {
  const row = sql.get<{ avatar_character: string | null; avatar_eyes: string | null }>(
    'SELECT avatar_character, avatar_eyes FROM chief_settings WHERE employee_id=?',
    [CHIEF_SETTINGS_KEY],
  );
  if (!row) throw new Error('Chief settings are missing');
  return {
    avatar: stored_avatar(row.avatar_character, row.avatar_eyes) ?? CHIEF_DEFAULT_AVATAR,
    avatar_default: CHIEF_DEFAULT_AVATAR,
    colour: CHIEF_AVATAR_COLOUR,
  };
}

export function set_chief_avatar(tx: TransactionSql, avatar: Avatar | null): AvatarEntry {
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
    avatar_default_character: string | null;
    avatar_default_eyes: string | null;
    avatar_character: string | null;
    avatar_eyes: string | null;
    project_colour: number;
  }>(
    'SELECT m.id, m.avatar_default_character, m.avatar_default_eyes, m.avatar_character, ' +
      `m.avatar_eyes, p.colour AS project_colour FROM managers m JOIN (${PROJECTS_WITH_COLOURS}) p ` +
      'ON p.id=m.project_id ORDER BY m.sidebar_position, m.id',
  );
  return {
    chief: read_chief_avatar(sql),
    managers: rows.map((row) => {
      const avatar_default = stored_avatar(row.avatar_default_character, row.avatar_default_eyes);
      if (!avatar_default) throw new Error(`Manager ${row.id} has no stored avatar default`);
      return {
        id: row.id,
        avatar: stored_avatar(row.avatar_character, row.avatar_eyes) ?? avatar_default,
        avatar_default,
        colour: avatar_colour_of_manager(row),
      };
    }),
  };
}
