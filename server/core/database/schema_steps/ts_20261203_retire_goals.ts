/**
 * Goals end. Each Manager goal's page becomes one section of its Manager's page, and its
 * selected checklist becomes that page's headline. A Chief goal is not copied: its record
 * and page are only kept as files. `retired_goal_files.ts` writes every goal's record and
 * copies its files before this step runs, so nothing in the goals table is lost.
 *
 * The goals table, its triggers, its conversation catalog rows, its agents, and the goal
 * rows of notifications, wakes and navigation go. A stored message to or from a goal
 * now names the goal's holder. A source a goal held passes to the goal's
 * holder, and measure sources lose their goal responsibility column. The CHECK lists that still admit a 'goal' value elsewhere are
 * left alone: no code writes that value, and rebuilding those tables gains nothing.
 */
import type { SchemaStepBody } from './contracts.ts';

// The IDs of a page's blocks and checklist items, which must be unique across the page.
const page_ids = (page: string) =>
  `SELECT json_extract(t.value,'$.id') FROM json_tree(${page},'$.blocks') t WHERE t.type='object' AND json_extract(t.value,'$.id') IS NOT NULL AND (json_extract(t.value,'$.type') IS NOT NULL OR t.path LIKE '%.items')`;
// IDs of a Manager goal's page that its holder's page or another of its goals already uses.
const taken_ids = `(SELECT * FROM (${page_ids('(SELECT m.page FROM managers m WHERE m.id=goals.holder_id)')}) UNION ALL SELECT json_extract(t.value,'$.id') FROM goals o, json_tree(o.page,'$.blocks') t WHERE o.holder_kind='manager' AND o.holder_id=goals.holder_id AND o.id<>goals.id AND t.type='object' AND json_extract(t.value,'$.id') IS NOT NULL AND (json_extract(t.value,'$.type') IS NOT NULL OR t.path LIKE '%.items'))`;
// A stored principal that names a goal becomes the goal's holder.
const holder_principal = (field: string) =>
  `'$.${field}',CASE WHEN json_extract(payload,'$.${field}.kind')='goal' THEN json(coalesce((SELECT CASE WHEN g.holder_kind='manager' THEN json_object('kind','manager','id',g.holder_id) END FROM goals g WHERE g.id=json_extract(payload,'$.${field}.id')),json_object('kind','chief','id','chief'))) ELSE json(json_extract(payload,'$.${field}')) END`;
const goal_sections =
  "SELECT json_object('type','section','id',g.id,'title',g.title,'blocks',json(json_extract(g.page,'$.blocks'))) AS value, 1 AS part, g.created_at AS position, g.id AS tie FROM goals g WHERE g.holder_kind='manager' AND g.holder_id=managers.id";
const holder_blocks =
  "SELECT value, 0 AS part, CAST(key AS INTEGER) AS position, '' AS tie FROM json_each(coalesce(managers.page,'{\"blocks\":[]}'),'$.blocks')";
const headline_goal =
  "FROM goals g WHERE g.holder_kind='manager' AND g.holder_id=managers.id AND g.primary_checklist_block_id IS NOT NULL AND EXISTS(SELECT 1 FROM json_tree(g.page) t WHERE t.type='object' AND json_extract(t.value,'$.type')='checklist' AND json_extract(t.value,'$.id')=g.primary_checklist_block_id)";

export const retire_goals_step: SchemaStepBody = {
  revision: 'ts_20261203_retire_goals',
  apply(tx) {
    // An ID that would clash in the merged page gains the goal's ID as a prefix.
    tx.run(
      `UPDATE goals SET primary_checklist_block_id=id||'.'||primary_checklist_block_id WHERE holder_kind='manager' AND primary_checklist_block_id IN ${taken_ids}`,
    );
    tx.run(
      `UPDATE goals SET page=(WITH RECURSIVE clash(n,v) AS (SELECT row_number() OVER (ORDER BY v), v FROM (SELECT DISTINCT v FROM (${page_ids('goals.page').replace("SELECT json_extract(t.value,'$.id')", "SELECT json_extract(t.value,'$.id') AS v")}) WHERE v IN ${taken_ids})), done(n,text) AS (SELECT 0, json(goals.page) UNION ALL SELECT done.n+1, replace(done.text,'"id":'||json_quote(clash.v),'"id":'||json_quote(goals.id||'.'||clash.v)) FROM done JOIN clash ON clash.n=done.n+1) SELECT text FROM done ORDER BY n DESC LIMIT 1) WHERE holder_kind='manager'`,
    );
    tx.run(
      "UPDATE managers SET page_revision=page_revision+1, page=json_set(coalesce(page,json_object('kind','headroom.page','version',1,'title',title,'summary','','blocks',json('[]'))),'$.blocks',json((SELECT json_group_array(json(value) ORDER BY part,position,tie) FROM (" +
        holder_blocks +
        ' UNION ALL ' +
        goal_sections +
        ")))) WHERE EXISTS(SELECT 1 FROM goals g WHERE g.holder_kind='manager' AND g.holder_id=managers.id)",
    );
    tx.run(
      "UPDATE managers SET page_revision=page_revision+1, page=json_set(page,'$.headline',json((SELECT CASE WHEN g.deadline IS NULL THEN json_object('block_id',g.primary_checklist_block_id) ELSE json_object('block_id',g.primary_checklist_block_id,'deadline',g.deadline) END " +
        headline_goal +
        " ORDER BY g.active DESC, g.created_at DESC, g.id LIMIT 1))) WHERE json_extract(page,'$.headline') IS NULL AND EXISTS(SELECT 1 " +
        headline_goal +
        ')',
    );
    // A stored message to or from a goal now names the goal's holder. Its sender label still
    // names the goal. json_replace leaves an absent field absent.
    tx.run(
      `UPDATE conversation_events SET payload=json_replace(payload,${['sender', 'recipient', 'prompt_sender'].map(holder_principal).join(',')}) WHERE instr(payload,'"kind":"goal"')>0`,
    );
    tx.run("DELETE FROM conversation_history_catalog WHERE owner_kind='goal'");
    tx.run("DELETE FROM notification_deliveries WHERE subject_kind='goal'");
    tx.run("DELETE FROM notification_attention_state WHERE subject_kind='goal'");
    tx.run("DELETE FROM notification_attention_edges WHERE subject_kind='goal'");
    tx.run("DELETE FROM notification_preferences WHERE subject_key='goals'");
    // Foreign keys are off here, so the batch members do not cascade.
    tx.run(
      "DELETE FROM manager_wake_batch_members WHERE batch_id IN (SELECT id FROM manager_wake_batches WHERE target_kind='goal') OR wake_id IN (SELECT id FROM manager_wakes WHERE target_kind='goal')",
    );
    tx.run("DELETE FROM manager_wake_suppressions WHERE target_kind='goal'");
    tx.run("DELETE FROM manager_wakes WHERE target_kind='goal'");
    tx.run("DELETE FROM manager_wake_batches WHERE target_kind='goal'");
    tx.run("DELETE FROM navigation_dirty WHERE kind IN ('goal','goals')");
    tx.run("DELETE FROM navigation_view_index WHERE kind='goal'");
    tx.run(
      "DELETE FROM navigation_view_memberships WHERE kind='goal' OR section_key LIKE '[\"goals\",%'",
    );
    tx.run(
      "DELETE FROM navigation_view_ordered WHERE kind='goal' OR section_key LIKE '[\"goals\",%'",
    );
    tx.run('DELETE FROM navigation_view_counts WHERE section_key LIKE \'["goals",%\'');
    tx.run("DELETE FROM resource_source_versions WHERE source_kind='goals'");
    for (const name of [
      'history_goal_insert',
      'history_goal_update',
      'navigation_goals_delete',
      'navigation_goals_insert',
      'navigation_goals_update',
      'resource_goals_delete',
      'resource_goals_insert',
      'resource_goals_update',
      'signal_source_agents_delete',
      'signal_source_agents_insert',
      'signal_source_agents_update',
    ])
      tx.run(`DROP TRIGGER ${name}`);
    tx.run('DROP INDEX goals_active');
    tx.run('DROP INDEX goals_holder');
    // A source a goal held passes to the goal's holder, or to the Chief.
    tx.run(
      "UPDATE measure_sources SET responsible_manager_id=(SELECT g.holder_id FROM goals g WHERE g.id=measure_sources.responsible_goal_id), responsible_kind=CASE WHEN (SELECT g.holder_id FROM goals g WHERE g.id=measure_sources.responsible_goal_id) IS NULL THEN 'chief' ELSE 'manager' END, responsible_goal_id=NULL, responsibility_revision=responsibility_revision+1 WHERE responsible_kind='goal'",
    );
    tx.run(
      "CREATE TABLE measure_sources_next (\n      id TEXT PRIMARY KEY, name TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),\n      account TEXT NOT NULL,\n      responsible_kind TEXT NOT NULL CHECK(responsible_kind IN ('chief','manager')),\n      responsible_manager_id TEXT REFERENCES managers(id) ON DELETE RESTRICT,\n      responsibility_revision INTEGER NOT NULL CHECK(responsibility_revision>0),\n      enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), local_time TEXT,\n      source_revision INTEGER NOT NULL CHECK(source_revision>0),\n      script_revision_counter INTEGER NOT NULL DEFAULT 0 CHECK(script_revision_counter>=0),\n      active_script TEXT, active_script_revision INTEGER, active_script_sha256 TEXT,\n      active_script_author_kind TEXT, active_script_author_id TEXT, active_script_created_at INTEGER,\n      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,\n      CHECK((responsible_kind='chief' AND responsible_manager_id IS NULL) OR\n            (responsible_kind='manager' AND responsible_manager_id IS NOT NULL)),\n      CHECK((active_script IS NULL AND active_script_revision IS NULL AND active_script_sha256 IS NULL\n             AND active_script_author_kind IS NULL AND active_script_author_id IS NULL AND active_script_created_at IS NULL) OR\n            (active_script IS NOT NULL AND active_script_revision IS NOT NULL AND active_script_sha256 IS NOT NULL\n             AND active_script_author_kind IS NOT NULL AND active_script_author_id IS NOT NULL AND active_script_created_at IS NOT NULL)),\n      CHECK(enabled=0 OR (active_script IS NOT NULL AND local_time IS NOT NULL)))",
    );
    tx.run(
      'INSERT INTO measure_sources_next (id,name,project_id,account,responsible_kind,responsible_manager_id,responsibility_revision,enabled,local_time,source_revision,script_revision_counter,active_script,active_script_revision,active_script_sha256,active_script_author_kind,active_script_author_id,active_script_created_at,created_at,updated_at) SELECT id,name,project_id,account,responsible_kind,responsible_manager_id,responsibility_revision,enabled,local_time,source_revision,script_revision_counter,active_script,active_script_revision,active_script_sha256,active_script_author_kind,active_script_author_id,active_script_created_at,created_at,updated_at FROM measure_sources',
    );
    tx.run('DROP TABLE measure_sources');
    tx.run('ALTER TABLE measure_sources_next RENAME TO measure_sources');
    tx.run('CREATE INDEX idx_measure_sources_project ON measure_sources(project_id,id)');
    tx.run('CREATE INDEX idx_measure_sources_slot ON measure_sources(enabled,local_time,id)');
    for (const [name, event] of [
      ['delete', 'DELETE'],
      ['insert', 'INSERT'],
      ['update', 'UPDATE'],
    ])
      tx.run(
        `CREATE TRIGGER "resource_measures_measure_sources_${name}" AFTER ${event} ON measure_sources BEGIN INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('automatic-measures','all',1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1; END`,
      );
    tx.run('DROP TABLE goals');
    tx.run(
      "CREATE TRIGGER signal_source_agents_delete BEFORE DELETE ON agents BEGIN INSERT INTO signal_publication_dirty SELECT OLD.conversation_id WHERE OLD.conversation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM signal_publication_dirty WHERE conversation_id=OLD.conversation_id);INSERT INTO signal_publication_associations(value) SELECT json_object('owner_kind',CASE WHEN OLD.agent_key='chief_of_staff' THEN 'chief' ELSE 'manager' END,'owner_id',CASE WHEN OLD.agent_key='chief_of_staff' THEN 'chief' ELSE substr(OLD.agent_key,9) END,'relation','current','before_conversation_id',OLD.conversation_id,'after_conversation_id',NULL) WHERE 1 AND (OLD.agent_key='chief_of_staff' OR substr(OLD.agent_key,1,8)='manager_') AND OLD.conversation_id IS NOT NULL; END",
    );
    tx.run(
      "CREATE TRIGGER signal_source_agents_insert AFTER INSERT ON agents BEGIN INSERT INTO signal_publication_dirty SELECT NEW.conversation_id WHERE NEW.conversation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM signal_publication_dirty WHERE conversation_id=NEW.conversation_id);INSERT INTO signal_publication_associations(value) SELECT json_object('owner_kind',CASE WHEN NEW.agent_key='chief_of_staff' THEN 'chief' ELSE 'manager' END,'owner_id',CASE WHEN NEW.agent_key='chief_of_staff' THEN 'chief' ELSE substr(NEW.agent_key,9) END,'relation','current','before_conversation_id',NULL,'after_conversation_id',NEW.conversation_id) WHERE 1 AND (NEW.agent_key='chief_of_staff' OR substr(NEW.agent_key,1,8)='manager_') AND NULL IS NOT NEW.conversation_id; END",
    );
    tx.run(
      "CREATE TRIGGER signal_source_agents_update BEFORE UPDATE ON agents BEGIN INSERT INTO signal_publication_dirty SELECT OLD.conversation_id WHERE OLD.conversation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM signal_publication_dirty WHERE conversation_id=OLD.conversation_id);INSERT INTO signal_publication_dirty SELECT NEW.conversation_id WHERE NEW.conversation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM signal_publication_dirty WHERE conversation_id=NEW.conversation_id);INSERT INTO signal_publication_associations(value) SELECT json_object('owner_kind',CASE WHEN NEW.agent_key='chief_of_staff' THEN 'chief' ELSE 'manager' END,'owner_id',CASE WHEN NEW.agent_key='chief_of_staff' THEN 'chief' ELSE substr(NEW.agent_key,9) END,'relation','current','before_conversation_id',OLD.conversation_id,'after_conversation_id',NEW.conversation_id) WHERE OLD.agent_key IS NEW.agent_key AND (NEW.agent_key='chief_of_staff' OR substr(NEW.agent_key,1,8)='manager_') AND OLD.conversation_id IS NOT NEW.conversation_id;INSERT INTO signal_publication_associations(value) SELECT json_object('owner_kind',CASE WHEN OLD.agent_key='chief_of_staff' THEN 'chief' ELSE 'manager' END,'owner_id',CASE WHEN OLD.agent_key='chief_of_staff' THEN 'chief' ELSE substr(OLD.agent_key,9) END,'relation','current','before_conversation_id',OLD.conversation_id,'after_conversation_id',NULL) WHERE OLD.agent_key IS NOT NEW.agent_key AND (OLD.agent_key='chief_of_staff' OR substr(OLD.agent_key,1,8)='manager_') AND OLD.conversation_id IS NOT NULL;INSERT INTO signal_publication_associations(value) SELECT json_object('owner_kind',CASE WHEN NEW.agent_key='chief_of_staff' THEN 'chief' ELSE 'manager' END,'owner_id',CASE WHEN NEW.agent_key='chief_of_staff' THEN 'chief' ELSE substr(NEW.agent_key,9) END,'relation','current','before_conversation_id',NULL,'after_conversation_id',NEW.conversation_id) WHERE OLD.agent_key IS NOT NEW.agent_key AND (NEW.agent_key='chief_of_staff' OR substr(NEW.agent_key,1,8)='manager_') AND NULL IS NOT NEW.conversation_id; END",
    );
    // After the new triggers, so the goal agent leaves no goal publication behind.
    tx.run("DELETE FROM agents WHERE substr(agent_key,1,5)='goal_'");
  },
};
