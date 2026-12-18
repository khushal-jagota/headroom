export interface Project {
  id: string;
  name: string;
  summary: string;
  folder_path: string | null;
  repository_url: string | null;
  default_branch: string | null;
  created_at: number;
  updated_at: number;
  /** The project's colour, 1 to PROJECT_COLOURS: see PROJECTS_WITH_COLOURS in logic/index.ts. */
  colour: number;
}
export interface CreateProjectBody {
  name: string;
  summary: string;
  folder_path?: string | null;
  repository_url?: string | null;
  default_branch?: string | null;
}
export interface UpdateProjectBody {
  /** Null restores the colour from creation order. */
  colour?: number | null;
  name?: string;
  summary?: string;
  folder_path?: string | null;
  repository_url?: string | null;
  default_branch?: string | null;
}
