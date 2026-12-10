/**
 * Stage ownership takes the names `agent` and `paired`.
 *
 * Each stored value is renamed by what it does today. A `worker` stage runs on its own, so it
 * becomes `agent`. A `user` stage is a discussion that the Worker opens and files after
 * agreement, so it becomes `paired`. The old `paired` value ran as a Worker stage, so it becomes
 * `agent`. Both stores change: every Worker type and every Ticket's own workflow copy. A terminal
 * stage keeps its null. The stages keep their order.
 */
import type { SchemaStepBody } from './contracts.ts';

export const stage_ownership_names_step: SchemaStepBody = {
  revision: 'ts_20261215_stage_ownership_names',
  apply(tx) {
    tx.run(
      "UPDATE worker_types SET definition_json=json_set(definition_json,'$.stages',json((" +
        "SELECT json_group_array(json_set(s.value,'$.ownership_mode'," +
        "CASE json_extract(s.value,'$.ownership_mode') WHEN 'worker' THEN 'agent' WHEN 'user' THEN 'paired' WHEN 'paired' THEN 'agent' END" +
        ') ORDER BY s.key) ' +
        "FROM json_each(worker_types.definition_json,'$.stages') s))) " +
        "WHERE json_type(definition_json,'$.stages')='array'",
    );
    tx.run(
      "UPDATE tickets SET workflow_json=json_set(workflow_json,'$.stages',json((" +
        "SELECT json_group_array(json_set(s.value,'$.ownership_mode'," +
        "CASE json_extract(s.value,'$.ownership_mode') WHEN 'worker' THEN 'agent' WHEN 'user' THEN 'paired' WHEN 'paired' THEN 'agent' END" +
        ') ORDER BY s.key) ' +
        "FROM json_each(tickets.workflow_json,'$.stages') s))) " +
        "WHERE json_type(workflow_json,'$.stages')='array'",
    );
  },
};
