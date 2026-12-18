import type { BackendInstanceId } from '../drivers/core/identity.ts';
import type { LaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import type { NumericJSON } from '../core/http/numeric_json.ts';
import type { Avatar } from './logic/avatar.ts';
import type { PageDocument as WirePageDocument } from '../../web/src/lib/pageKit/contracts.ts';
export type ManagerPageDocument = NumericJSON<WirePageDocument>;
export interface ManagerOrderPlacement {
  before?: string;
  after?: string;
}
export interface ManagerOrderEntry {
  id: string;
  title: string;
  settled: boolean;
}
/** Route-required Manager contracts. Manager CRUD remains with the Manager area. */
export type ManagerLaunchConfiguration = LaunchConfiguration<BackendInstanceId>;
export interface Manager {
  id: string;
  title: string;
  goal: string;
  recap: string;
  recap_updated_at: number | null;
  project_id: string;
  project_name: string;
  manager_launch_configuration: ManagerLaunchConfiguration;
  settled: boolean;
  created_at: number;
  updated_at: number;
  launch_configuration_is_explicit: boolean;
  page: ManagerPageDocument | null;
  page_revision: number;
  manager_agent_key: string;
}
export interface ManagerRead {
  item: Manager;
}
/** The colour family an avatar is dyed in: a project colour or the Chief's gold. */
export type AvatarColour = `colour-${number}` | 'colour-gold';
/** One avatar as `GET /api/avatars` reports it. `avatar` is the choice, or the default without one. */
export interface AvatarEntry {
  avatar: Avatar;
  avatar_default: Avatar;
  colour: AvatarColour;
}
export interface ManagerAvatarEntry extends AvatarEntry {
  id: string;
}
/** `GET /api/avatars`: every Manager, settled ones too, in sidebar order. */
export interface AvatarsResponse {
  chief: AvatarEntry;
  managers: ManagerAvatarEntry[];
}
