/**
 * The backend, model and effort that start a Worker's conversation. Tickets, Managers, Goals and
 * the Worker launch defaults store it, and web imports it. A Ticket's model can be null, which
 * means the backend's default.
 */
export interface LaunchConfiguration<
  Backend extends string = string,
  Model extends string | null = string,
> {
  employee_backend: Backend;
  employee_launch_model: Model;
  employee_launch_reasoning_effort: string | null;
}
