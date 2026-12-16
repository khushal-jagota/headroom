import { TICKET_PROJECT_ID } from '../tickets/data/project.ts';

// Use role identity for retained past sessions. Canonical associations also cover legacy
// conversations that predate role markers, and project assignment comes from current records.
export function activity_roles(scope: 'all' | 'starts') {
  return `
  identities AS MATERIALIZED (
    SELECT c.conversation_id, c.backend_key, tc.ticket_id,
      (SELECT owner_id FROM conversation_history_catalog h INDEXED BY deploy_capture_history_conversation
       WHERE h.conversation_id=c.conversation_id AND h.owner_kind='manager' LIMIT 1) AS history_manager,
      (SELECT json_extract(value,'$[1]') FROM json_each(c.identity_environment_variables)
       WHERE json_extract(value,'$[0]')='PLAN_ACTOR') AS role,
      (SELECT json_extract(value,'$[1]') FROM json_each(c.identity_environment_variables)
       WHERE json_extract(value,'$[0]')='PLAN_TICKET_ID') AS role_ticket,
      (SELECT agent_key FROM agents a WHERE a.conversation_id=c.conversation_id LIMIT 1) AS current_agent
    FROM conversations c LEFT JOIN ticket_conversations tc USING(conversation_id)
    WHERE c.created_at<=? AND c.latest_sequence>0
      ${scope === 'starts' ? 'AND c.conversation_id IN (SELECT conversation_id FROM starts)' : ''}
  ), ownership AS (
    SELECT *, coalesce(ticket_id, CASE WHEN role='worker' THEN role_ticket END) AS worker,
      coalesce(history_manager, CASE WHEN current_agent GLOB 'manager_*' THEN substr(current_agent,9) END) AS manager
    FROM identities
  ), tracked AS MATERIALIZED (
    SELECT c.conversation_id, c.backend_key, c.worker,
      CASE WHEN worker IS NOT NULL THEN 'worker:'||worker
           WHEN manager IS NOT NULL THEN 'manager:'||manager ELSE 'chief' END AS agent,
      CASE WHEN worker IS NOT NULL THEN ${TICKET_PROJECT_ID} ELSE supervisor.project_id END AS project_id
    FROM ownership c
    LEFT JOIN tickets t ON t.id=c.worker
    LEFT JOIN managers m ON m.id=t.manager_id
    LEFT JOIN managers supervisor ON supervisor.id=c.manager
    WHERE worker IS NOT NULL OR manager IS NOT NULL OR role='chief' OR current_agent='chief_of_staff'
  )`;
}

// Extra prompts in one accepted batch are adjacent records with the same timestamp.
export const PROMPT_START = `e.kind='prompt' AND coalesce(json_extract(e.payload,'$.mode'),'')<>'steer'
          AND NOT EXISTS (
            SELECT 1 FROM conversation_events p
            WHERE p.conversation_id=e.conversation_id AND p.sequence=e.sequence-1
              AND p.created_at=e.created_at AND p.kind='prompt'
              AND coalesce(json_extract(p.payload,'$.mode'),'')<>'steer'
          )`;

export const MAINTENANCE = `coalesce(json_extract(e.payload,'$.system_generated'),0)=1
          AND coalesce(json_extract(e.payload,'$.text'),'')=?`;
