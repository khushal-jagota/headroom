/** For tickets t LEFT JOIN managers m ON m.id=t.manager_id. */
export const TICKET_PROJECT_ID =
  'CASE WHEN t.manager_id IS NOT NULL THEN m.project_id ELSE t.project_id END';
