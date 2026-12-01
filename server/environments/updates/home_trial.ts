import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WriteAdmission } from '../write_admission.ts';
import { attempt_path, missing } from './attempts.ts';

/** A trial only observes fresh leases on the enrolled machine's local socket.
 * The first reply tells the machine to retry, without admitting any ordinary work.
 * Its next compatible lease from the same process proves it is still exchanging messages.
 */
export class HomeUpdateTrial {
  private replied_to: string | null = null;

  readonly attempt_id: string;
  private readonly admission: WriteAdmission;

  constructor(attempt_id: string, admission: WriteAdmission) {
    this.attempt_id = attempt_id;
    this.admission = admission;
  }

  get active(): boolean {
    return this.admission.writes_closed && this.admission.generation === 0;
  }

  observed(incarnation: string): void {
    if (this.active && this.replied_to === incarnation)
      this.admission.prepared_home_attempt = this.attempt_id;
  }

  replied(incarnation: string): void {
    if (this.active) this.replied_to = incarnation;
  }

  get prepared_attempt_id(): string | null {
    return this.active && this.admission.prepared_home_attempt === this.attempt_id
      ? this.attempt_id
      : null;
  }
}

export function read_home_trial(
  admission: WriteAdmission | undefined,
  revision: string | null,
): HomeUpdateTrial | null {
  if (!admission?.writes_closed || !revision || admission.path === null) return null;
  try {
    const attempt = JSON.parse(readFileSync(attempt_path(dirname(admission.path)), 'utf8'));
    const owner = readFileSync(admission.path, 'utf8').trim();
    if (
      attempt.state === 'installing' &&
      (attempt.to_sha === revision ||
        (attempt.from_sha === revision && attempt.steps?.rollback_app_restored !== undefined)) &&
      owner &&
      attempt.attempt_id === owner
    )
      return new HomeUpdateTrial(owner, admission);
    return null;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
