/**
 * Whose avatar is which. The saved avatars come from one read, `GET /api/avatars`, which also
 * names each avatar's colour. While the editor is open, its draft replaces the saved avatar on
 * every screen, so a change shows everywhere before Done.
 */
import type { Avatar } from "../../../../server/managers/logic/avatar";
import type { AvatarsResponse, AvatarEntry } from "../../../../server/managers/contracts";
import { mutateJsonAndWaitForScreen } from "../mutate";

/** The Chief, or one Manager. */
export type AvatarOwner = { kind: "chief" } | { kind: "manager"; id: string };
export const ownerKey = (owner: AvatarOwner) => owner.kind === "chief" ? "chief" : owner.id;

const drafts = $state<Record<string, Avatar>>({});

export function setDraft(owner: AvatarOwner, avatar: Avatar) { drafts[ownerKey(owner)] = avatar; }
export function clearDraft(owner: AvatarOwner) { delete drafts[ownerKey(owner)]; }

export function savedEntry(data: AvatarsResponse | undefined, owner: AvatarOwner): AvatarEntry | null {
  if (!data) return null;
  return owner.kind === "chief" ? data.chief : data.managers.find((entry) => entry.id === owner.id) ?? null;
}
/** What a screen shows for an owner: the editor's draft, or the saved avatar. */
export function shownAvatar(data: AvatarsResponse | undefined, owner: AvatarOwner): { avatar: Avatar; colour: string } | null {
  const entry = savedEntry(data, owner);
  if (!entry) return null;
  return { avatar: drafts[ownerKey(owner)] ?? entry.avatar, colour: entry.colour };
}

export const sameAvatar = (a: Avatar, b: Avatar) => a.character === b.character && a.eyes === b.eyes;

/**
 * Saves a choice. The default is saved as no choice, so the owner follows it. The draft stays on
 * screen until the read shows the saved avatar, so nothing flashes back.
 */
export async function saveAvatar(owner: AvatarOwner, avatar: Avatar, avatarDefault: Avatar): Promise<void> {
  const choice = sameAvatar(avatar, avatarDefault) ? null : avatar;
  if (owner.kind === "chief")
    await mutateJsonAndWaitForScreen("/api/workers/chief-of-staff/avatar", { method: "PUT", body: { avatar: choice } });
  else
    await mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(owner.id)}`, { method: "PATCH", body: { avatar: choice } });
}
