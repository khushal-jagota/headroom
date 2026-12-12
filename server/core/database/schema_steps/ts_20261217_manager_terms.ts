import type { SchemaStepBody } from './contracts.ts';

const old_id_key = 'PLAN_SPRINT_ITEM_ID';
const id_key = 'PLAN_MANAGER_ID';
const old_kind = 'sprint_item';

function identity_value(name: string) {
  return `(SELECT json_extract(value,'$[1]')
    FROM json_each(CASE WHEN json_valid(identity_environment_variables) THEN identity_environment_variables ELSE '[]' END)
    WHERE json_extract(value,'$[0]')='${name}' LIMIT 1)`;
}

function principal_paths(fields: readonly string[]) {
  return fields.map((field) => `$.${field}.kind`);
}

function has_old_principal(json: string, paths: readonly string[]) {
  return paths.map((path) => `json_extract(${json},'${path}')='${old_kind}'`).join(' OR ');
}

function manager_principals(json: string, paths: readonly string[]) {
  const values = paths.map((path) => {
    const kind = `json_extract(${json},'${path}')`;
    return `'${path}',CASE WHEN ${kind}='${old_kind}' THEN 'manager' ELSE ${kind} END`;
  });
  return `json_replace(${json},${values.join(',')})`;
}

export const manager_terms_step: SchemaStepBody = {
  revision: 'ts_20261217_manager_terms',
  apply(tx) {
    for (const [trigger, event] of [
      ['history_owner_insert', 'INSERT'],
      ['history_owner_update', 'UPDATE OF identity_environment_variables,created_at'],
    ]) {
      tx.run(`DROP TRIGGER ${trigger}`);
      tx.run(`CREATE TRIGGER ${trigger} AFTER ${event} ON conversations BEGIN
        DELETE FROM conversation_history_catalog WHERE owner_kind='manager' AND conversation_id=NEW.conversation_id;
        INSERT OR IGNORE INTO conversation_history_catalog
        SELECT 'manager',${identity_value(id_key)},conversation_id,created_at
        FROM conversations
        WHERE conversation_id=NEW.conversation_id AND json_valid(identity_environment_variables)
          AND ${identity_value('PLAN_ACTOR')}='manager' AND ${identity_value(id_key)} IS NOT NULL;
      END`);
    }
    tx.run(`CREATE TRIGGER manager_identity_migration_conflict
      BEFORE UPDATE OF identity_environment_variables ON conversations
      WHEN (SELECT count(DISTINCT json_extract(value,'$[1]'))
        FROM json_each(OLD.identity_environment_variables)
        WHERE json_extract(value,'$[0]') IN ('${old_id_key}','${id_key}')) > 1
      BEGIN SELECT RAISE(ABORT,'Conflicting saved Manager identity'); END`);
    tx.run(`UPDATE conversations
      SET identity_environment_variables=(
        SELECT json_group_array(json(CASE
          WHEN json_extract(value,'$[0]')='${old_id_key}' THEN json_replace(value,'$[0]','${id_key}')
          WHEN json_extract(value,'$[0]')='PLAN_ACTOR' AND json_extract(value,'$[1]')='sprint_item_supervisor'
            THEN json_replace(value,'$[1]','manager')
          ELSE value END) ORDER BY key)
        FROM json_each(identity_environment_variables)
        WHERE (json_extract(value,'$[0]')<>'${old_id_key}' OR ${identity_value(id_key)} IS NULL)
          AND NOT (json_extract(value,'$[0]')='${id_key}' AND json_extract(value,'$[1]') IS NULL)
      )
      WHERE json_valid(identity_environment_variables)
        AND (instr(identity_environment_variables,'${old_id_key}')>0
          OR instr(identity_environment_variables,'sprint_item_supervisor')>0)`);
    tx.run('DROP TRIGGER manager_identity_migration_conflict');
    tx.run(`UPDATE conversations
      SET role_text=replace(replace(role_text,'Sprint Item supervisor','Manager'),'${old_id_key}','${id_key}')
      WHERE (instr(role_text,'${old_id_key}')>0 OR instr(role_text,'Sprint Item supervisor')>0)
        AND ${identity_value('PLAN_ACTOR')}='manager'`);

    const paths = principal_paths(['sender', 'recipient', 'prompt_sender']);
    tx.run(`UPDATE conversation_events SET payload=${manager_principals('payload', paths)}
      WHERE instr(payload,'${old_kind}')>0 AND (${has_old_principal('payload', paths)})`);

    const canonical = "json_extract(payload,'$.canonical')";
    const held_paths = principal_paths(['sender', 'recipient']);
    tx.run(`UPDATE conversation_held_prompts
      SET payload=json_replace(${manager_principals('payload', held_paths)},
        '$.canonical',printf('%s',${manager_principals(canonical, paths)}))
      WHERE instr(payload,'${old_kind}')>0 AND
        (${has_old_principal('payload', held_paths)} OR ${has_old_principal(canonical, paths)})`);
  },
};
