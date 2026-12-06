/** Collection entries route writes to the domain that owns their membership rules. */
import { apply } from '../tickets/core/apply.ts';
import type { Collection, MembershipWrite } from './contracts.ts';
interface CollectionEntry {
  add(write: MembershipWrite): void;
  remove(write: MembershipWrite): void;
}
export const ENTRIES: Record<Collection, CollectionEntry> = {
  manager_tickets: {
    add(write) {
      apply(write.tx, 'classify', write.member_id, {
        manager_id: write.container_id,
        principal: write.principal,
        now: write.now,
        review_transfer_notices: write.review_transfer_notices,
      });
    },
    remove(write) {
      apply(write.tx, 'unclassify', write.member_id, {
        manager_id: write.container_id,
        principal: write.principal,
        now: write.now,
        review_transfer_notices: write.review_transfer_notices,
      });
    },
  },
  blockers: {
    add(write) {
      apply(write.tx, 'block', write.member_id, write.container_id, write.now);
    },
    remove(write) {
      apply(write.tx, 'unblock', write.member_id, write.container_id, write.now);
    },
  },
};
