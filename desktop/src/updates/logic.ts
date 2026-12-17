import { UpdateConnectionError, type DesktopRelease, type DesktopServerStatus, type UpdateLifecycle } from './contracts';

export function desktopRelease(tag: string, draft: boolean, prerelease: boolean): DesktopRelease | null {
  const match = /^desktop-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  if (!match || draft || prerelease) return null;
  const version = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  if (!version.every(Number.isSafeInteger)) return null;
  return { tag, version };
}

export function newestDesktopRelease(releases: readonly DesktopRelease[]): DesktopRelease | null {
  return releases.reduce<DesktopRelease | null>((newest, release) => {
    if (newest === null) return release;
    for (let index = 0; index < 3; index++) {
      const difference = release.version[index]! - newest.version[index]!;
      if (difference !== 0) return difference > 0 ? release : newest;
    }
    return newest;
  }, null);
}

/** null means that an automatic install cannot run while a window exists or before download. */
export function installDelay(state: UpdateLifecycle, now: number, delay: number): number | null {
  if (!state.downloaded || state.noWindowSince === null) return null;
  return Math.max(0, state.noWindowSince + delay - now);
}

export function serverUpdateNotice(result: PromiseSettledResult<DesktopServerStatus | null>): string | null {
  if (result.status === 'rejected') return result.reason instanceof UpdateConnectionError
    ? 'Panels cannot reach its server.' : 'Panels could not read the server’s update status.';
  const status = result.value;
  switch (status?.state) {
    case 'up_to_date': return null;
    case 'check_unavailable': return 'The server could not check for updates.';
    case 'updating': return 'The server update is in progress.';
    case 'failed': return ['The server update failed.', status.card?.detail ?? status.detail].join(' ').trim();
    case 'available': return status.card?.title ?? 'A server update is available.';
    default: return 'The server has no update check result yet.';
  }
}

export function installedAtLeast(installed: string, target: string): boolean {
  const current = desktopRelease(`desktop-v${installed}`, false, false);
  const required = desktopRelease(`desktop-v${target}`, false, false);
  return !!current && !!required && newestDesktopRelease([current, required]) === current;
}
