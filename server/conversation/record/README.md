# The conversation record

`ConversationStore` owns event appends. Each append writes its sequence, events,
lifecycle facts and synchronous participants through one write door.
The caller publishes the returned rows to the tail only after the method returns.
Transient frames never enter the durable event record.

The prior-delivery check uses the conversation index to search only that conversation's events.

A turn reservation also writes its automatic-start bindings in the same transaction.
The shared admission engine borrows the store's read/write capability and owns no
connection. Positive acceptance or exact source retirement settles those bindings.

Every synchronous method makes one transaction attempt. The core wraps writes in
`settle_recording` to apply the contention and save retry policy:

```ts
const written = await store.settle_recording(conversation_id, () =>
    store.append_events(conversation_id, payloads, options),
);
for (const row of written) {
    live_tail.publish_event(row);
}
```

The core retains its per-conversation ordering across that wait. No provider call
belongs in the retry operation. Before shutdown releases database ownership, the
core awaits `finish_writes()`.

`RecordingSettlementOptions.shutdown_signal` belongs only to runtime shutdown.
It cancels a new outer settlement attempt or the generic exponential-backoff wait.
An already-started write, including every SQLite BUSY retry, keeps its original
promise and runs to completion. Caller departure never aborts this signal.
The core fences native observers and new operations separately. It joins the
fenced task cleanup before it detaches children, including a child that an
interrupted stop restores. This never joins an unfenced provider promise.
It then awaits `finish_writes()` before runtime ownership can be released.
The lifecycle awaits the core's `shutdown()` and performs no second detach.

`transact_events` accepts domain writes and returned event payloads. The store
alone appends those payloads. A domain that already owns a transaction uses
`append_in_transaction` with its scoped `TransactionSql`. Neither path opens or
commits another writer. Participants cannot return promises or retain SQL access.

`ConversationRecordStore` and `RecordParticipants` in `contracts.ts` define the
core interface and domain seams. Attention, Manager notices, credentials,
deployment recovery, and runtime publication stay with their owning units.
An isolated record instance does not prove those integrations.

The executor participant owns a write-door savepoint around its domain writer.
A refusal after take rolls back the event and commits its refusal receipt outside
that savepoint. The store publishes no written events for that refused outcome.

The record saves pending custody before a local child starts, then accepts the exact
generation, boot, and process identity. Each turn binds that custody to its immutable
occurrence. Confirmed retirement clears only that source's automatic-start bindings.

Startup inspects custody before it enters the writer. The writer accepts each proof
only if the complete source row and turn occurrence still match. An uncertain source
keeps its lifecycle facts and blocks a replacement child. Historical conversations
without custody keep their existing restart rule.

The startup method reconciles lifecycle facts without a synthetic closing event.
The same transaction saves turn boundaries, item positions, counts and tool results.
An item points to its event for the body. Raw events remain authoritative.
After the HTTP listener starts, the writer rebuilds incomplete or stale facts in small batches.
SQLite BUSY and LOCKED errors retry after 50 ms. For other transient errors, the rebuild logs each failure and retries after one second.
The delay doubles up to 60 seconds and resets after a successful batch. The writer releases its lease before each wait.
The reader uses facts only when their version and sequence match the conversation.
A page and its live changes share the same layout rules. A display change never changes `FACTS_VERSION`.

`server/conversation/views/fixture_oracle.json` is a hand-kept fixture oracle.
Update it in the same change as any intended change to view output.

Without a deployment participant, `reconcile_in_transaction` rotates
`conversation_runtime_epoch` before it reconciles the facts. When Unit 19 supplies
`reconcile_deployment`, that participant owns the complete order: import captured
evidence against the old epoch, then rotate once. The store does not rotate again.
The real core must reuse one startup transaction and must not reconcile twice.

Prompt admission checks recovery after child preparation and before the backend write. Explicit recovery uses its saved references. An ordinary prompt can carry context for the eligible interruptions of its own conversation. Both paths record the delivery intent and restore the matching Worker claim in the admission transaction. An ineligible interruption contributes no context or claim change. A definite child startup refusal binds eligible interruptions for failure settlement.

`fail_recovery_claims(conversation_id, turn_number)` compares Ticket claim revisions before and after the participant callback. A changed claim emits the change signal. A failed callback rolls back the transaction. The core persistence scope supplies retries and shutdown ownership. Provider operations stay outside these transactions.

The core snapshots previous-process task IDs before it starts children. `tell_agents_of_background_tasks_lost_at_restart()` queues the existing lost-task prompt only for those IDs. New tasks stay untouched.
