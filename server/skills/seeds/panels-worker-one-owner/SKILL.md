---
name: "panels-worker-one-owner"
description: "Stage-by-stage guidance for judging whether a thing in a codebase has too many owners, and giving it one owner."
---

# One Owner

# One-owner ticket stages

This Worker takes one thing in a codebase, judges whether several places own what one place should, and if so gives it one owner and one rule, then deletes the other owners. The goal is code that is more structured and modular, and less tangled. Keep facts distinct from inference.

Build only what the approved design needs. Add a test only for a distinct failure risk that existing coverage does not prove. Never deploy.


## Brief

Stage: `needs_brief`. Owner: worker. Result: `brief`.

### needs\_brief — receive the thing

Name the thing or the symptom in the requester's words. Add what is already known, and mark each claim as unchecked. Name other work that touches the same code.


## Is There a Problem

Stage: `needs_problem`. Owner: worker. Result: `problem`.

### needs\_problem — judge whether there is a problem

This is where the value of the Ticket is decided.

- **Read wide first.** Read the whole system around the thing, across every layer and client, before you decide its edges. A thing drawn too narrow comes back: the old owners stay in the parts that you did not read.
- **Find every owner.** List every place that decides, stores, copies or corrects the thing. Patches, timers and fix-on-fix layers count.
- **Show the harm.** Name where the copies disagree, the bugs that follow, and the fix history. If the start was a symptom, reproduce it and tie it to the cause.
- **Give an honest verdict.** "It is fine" is a good answer when one place already owns the thing. Say what certainty each link has.
- **Keep it simple.** The field gives the verdict and the few facts behind it. The full list of owners goes in an artifact.

If the approved verdict is "fine", ask the requester to close the Ticket as done. There is nothing to design.


## Design

Stage: `needs_design`. Owner: worker. Result: `design`.

### needs\_design — design the one owner

Write no code in this stage.

- **One owner and one rule,** each in a sentence. The owner lives where the thing belongs: a fact at its source of truth, a behavior in one module. Other places read the owner and decide nothing.
- **Removed, merged and kept,** in a table in plain words. Delete the old owners. Never add a new owner beside them: "unify" work that leaves the old copies fails.
- **What the user will see,** and any choice the requester must make, with your recommendation.
- **The proof:** the reported case, plus the tests that show the rule holds.


## Implementation

Stage: `needs_implementation`. Owner: worker. Result: `implementation`.

### needs\_implementation — build it

Build the approved design and nothing more. Delete every old owner in the table, and search to confirm that none is left. Update the docs so that they state the rule. Show the reported case before and after, and the tests that pass. Propose a concise package: what was done, the evidence, and what Consequences will do.


## Consequences

Stage: `needs_consequences`. Owner: worker. Result: `consequences`.

### needs\_consequences — land it

Complete the repository's integration route to the target branch, as the coding Worker does: open a pull request, merge it when its required checks pass, and verify the merge. Stop any services that you started. Never deploy to production. A good Consequences is a short, verified report that names every merge and the branch it landed on.


## Done

Stage: `done`. Owner: terminal. Result: `none`.

- **done** — finished.

