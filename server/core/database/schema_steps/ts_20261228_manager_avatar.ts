import { next_default_avatar, type Avatar } from '../../../managers/logic/avatar.ts';
import type { SchemaStepBody } from './contracts.ts';

const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

/**
 * Each Manager stores its default avatar and the owner's choice; the Chief stores only a choice.
 * Existing Managers receive defaults in creation order, as if each had been created afresh.
 */
export const manager_avatar_step: SchemaStepBody = {
  revision: 'ts_20261228_manager_avatar',
  apply(tx, data) {
    if (!data) throw new Error('Manager avatar defaults require stopped database access');
    for (const column of [
      'avatar_default_character',
      'avatar_default_eyes',
      'avatar_character',
      'avatar_eyes',
    ])
      tx.run(`ALTER TABLE managers ADD COLUMN ${column} TEXT`);
    tx.run('ALTER TABLE chief_settings ADD COLUMN avatar_character TEXT');
    tx.run('ALTER TABLE chief_settings ADD COLUMN avatar_eyes TEXT');
    const defaults: Avatar[] = [];
    for (const { id } of data.all<{ id: string }>(
      'SELECT id FROM managers ORDER BY created_at, id',
    )) {
      const avatar = next_default_avatar(defaults);
      defaults.push(avatar);
      tx.run(
        `UPDATE managers SET avatar_default_character=${quote(avatar.character)}, ` +
          `avatar_default_eyes=${quote(avatar.eyes)} WHERE id=${quote(id)}`,
      );
    }
  },
};
