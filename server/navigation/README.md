# Shared navigation engine

Navigation owns every record derivation and one shared view engine. Later domains do not register navigation sources or implement views. Their writes use the write door. Source triggers populate `navigation_dirty`, except for Tickets: the Ticket door, `apply()`, marks Tickets through its observer in `data/ticket_changes.ts`. Then the navigation commit step resolves dependencies, derives all affected roots, updates records, journals the revision, and updates the shared projection.

`data/derivation.ts` covers Tickets, Managers, Chief, Projects, conversations, addresses, and totals. Ticket records carry the approval limit label from the Ticket’s saved workflow. It reads canonical source rows. `views/projection.ts` owns memberships, counts, owner relationships, and change footprints. `views/read.ts` owns bounded windows, closures, Review context, paging, overlap, and recap references.

## Working agents

`GET /api/navigation/view/working-agents` reads the stored `running_conversations` count and lists each active conversation once, even for Done Tickets or settled Managers. The list uses the canonical owner, the current machine and the same activity that navigation receives. If an agent record is incomplete, the row keeps its conversation ID and known details. Unknown fields are null and `reason` names the missing details. Each row includes the number of live background tasks and their descriptions. A task's `started_at` is the latest recorded start in Unix seconds, or null if unknown. Panels records no per-task progress timestamp, so age alone cannot establish a stall.

## Ordering and bounded reads

Intl.Collator compares title and identity operands in ICU order. Its generation is separate because Node does not expose ICU sort-key bytes. Existing projection tables retain semantic comparator operands. The `navigation_view_ordered` index stores physical positions for indexed page reads. Public anchors retain semantic operands, not physical positions. Insertions, deletions, and title changes do not turn an old anchor into an ordinal offset.

Count-only windows load no membership rows. Page reads fetch only admitted rows and logarithmic anchor-search points. Dynamic Review priority uses the bounded submitted history keys. Projection writes rebuild the order of groups whose membership or sort operands changed. The write cost is O(N log N) sort plus N replacements for each changed group. Known follow-up: a changed group is sorted again in full inside the write transaction. The measured cost is 313 ms at 10,000 members, per changed group. Measure this on a copy of live before anyone optimizes it.

## Publication and delivery

The shared startup creates the real conversation publication source under runtime ownership. Navigation attaches through its `SignalAttachment` snapshot and batch protocol. It stores the supplied installation and validates it inside each read snapshot. The producer supplies working, pending-question, unread-message, and failure facts from the same source transaction. Navigation creates no producer permit.

The attachment accepts exact replay and rejects conflicting batches, cursor gaps, and stale conversation revisions. Deletions retain revision tombstones. Reattachment installs a complete snapshot without resetting the running producer's cursor or conversation revisions. A start keeps the stored records when the code fingerprint in `navigation_derivation` matches this build, the schema version is current, and the projection is complete. It then derives again only the conversations whose attention facts changed, plus every source written while navigation was detached. Otherwise it rebuilds everything and stores the new fingerprint. The fingerprint covers the navigation sources, their direct imports, and the application schema. Publication participation precedes artifact links and the retained navigation finalizer in the source transaction.

One coordinator checks the journal after a burst of commits and on a timer for missed signals. It reads affected views and sends each subscriber a patch or checkpoint. A rescope on an open subscription reads the new view and sends a `rescope` frame. That frame compares the new view with the last view that this subscription sent. It holds only new or changed rows and windows, so a click does not resend the rail. Epoch changes, missing retained footprints, and revoked authority close the connection. Reconnection starts a fresh snapshot; Last-Event-ID is not a replay contract here. Snapshot sends retain their authority through asynchronous send hooks. Content reads validate the durable recap digest and stream bounded Unicode chunks.

## Adding later domain writers

No navigation registration is required. Preserve source trigger declarations and parameter names, and write through the shared door. A Ticket write goes through `apply()`, which marks navigation itself.

Resource providers remain separate. Implement `ResourceProvider` from `server/resource_versions/contracts.ts`, add it to that registry, and test recognized keys, body coherence, revisions, and authority.
