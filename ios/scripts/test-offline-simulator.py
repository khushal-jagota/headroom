#!/usr/bin/env python3
"""One local HTTP stub and the existing UI test host; never operates simulator lifecycle."""

import copy
import hashlib
import http.server
import json
import os
import plistlib
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import live_socket_stub

ROOT = Path(__file__).resolve().parents[2]
APPROVAL_FEEDBACK = os.environ.get("PANELS_APPROVAL_FEEDBACK") == "1"
DESIGN_REVIEW = APPROVAL_FEEDBACK or os.environ.get("PANELS_DESIGN_REVIEW") == "1"
ARTIFACT_LINKS_PROOF = os.environ.get("PANELS_ARTIFACT_LINKS_PROOF") == "1"
REVIEW_COMPLETION = os.environ.get("PANELS_REVIEW_COMPLETION") == "1"
REACHABILITY_SMOKE = os.environ.get("PANELS_REACHABILITY_SMOKE") == "1"
UPDATES_SMOKE = os.environ.get("PANELS_UPDATES_SMOKE") == "1"
MACHINE_NAMES_SMOKE = os.environ.get("PANELS_MACHINE_NAMES_SMOKE") == "1"
USAGE_CARDS_SMOKE = os.environ.get("PANELS_USAGE_CARDS_SMOKE") == "1"
DEVICE = os.environ.get("PANELS_OFFLINE_DEVICE") or (
    "566D051B-B6BB-4046-9038-66C05CCC2B96" if REVIEW_COMPLETION else None
)
if not DEVICE:
    sys.exit("Set PANELS_OFFLINE_DEVICE to your simulator UDID (xcrun simctl list devices available).")
LANE_LOCK = (
    "/tmp/panels-"
    + os.environ.get("PANELS_OFFLINE_LANE", "PanelsLaneB" if REVIEW_COMPLETION else "PanelsLaneA")
    + ".lock"
)
BUNDLE = os.environ.get("PANELS_OFFLINE_BUNDLE", "app.panels.ios.pios-offline")
INSTALLATION_ID = "fixture-" + str(int(time.time() * 1000))
TABLE_SCROLL_SMOKE = os.environ.get("PANELS_TABLE_SCROLL_SMOKE") == "1"
PAGES_SMOKE = os.environ.get("PANELS_PAGES_SMOKE") == "1" or TABLE_SCROLL_SMOKE
REPLACEMENT_SMOKE = os.environ.get("PANELS_REPLACEMENT_SMOKE") == "1"
# Review's other card kinds beside the message fixture: a worker question, a permission
# ask, a refused decision and a reviewer move, for the one-off Review screen walk.
REVIEW_QUEUE = os.environ.get("PANELS_REVIEW_QUEUE") == "1"
# A long queue, for the walk over many skipped cards:
# 35 Tickets beside the message fixture, the history message later than 19 of them.
REVIEW_LONG = os.environ.get("PANELS_REVIEW_LONG") == "1"
# The docks under an opened artifact, and the one Markdown display, for the one-off walk:
# a proposal and a message that link artifacts, and a long conversation with block Markdown.
ARTIFACT_DOCK_SMOKE = APPROVAL_FEEDBACK or os.environ.get("PANELS_ARTIFACT_DOCK_SMOKE") == "1"
FADE_REVIEW = os.environ.get("PANELS_FADE_REVIEW") == "1"
# The permanent split-cards walk changes its fixture, so it runs alone on a fresh stub.
# Selecting it alone turns on its split gate and the Review message fixture.
REVIEW_SPLIT = (
    os.environ.get("PANELS_REVIEW_SPLIT") == "1"
    or os.environ.get("PANELS_OFFLINE_TEST") == "ReviewMessagesTests/testSplitCardsSkipAndReturn"
)
REVIEW_MESSAGES = (
    os.environ.get("PANELS_REVIEW_MESSAGES") == "1" or PAGES_SMOKE or REPLACEMENT_SMOKE or REVIEW_QUEUE
    or ARTIFACT_DOCK_SMOKE or REVIEW_LONG or REVIEW_SPLIT
)
DOCK_MARKDOWN = (
    "## Evidence table\n\n"
    "| Check | Result |\n| --- | --- |\n| Host tests | Passed |\n| Simulator walk | Passed |\n\n"
    "```swift\nlet dock = ArtifactDock.reviewProposal(itemID: id)\n```\n\n"
    "```panels-chart\n"
    '{"kind":"bar","title":"Merged PRs per week","series":[{"name":"Panels","points":'
    '[{"label":"Week 1","value":4},{"label":"Week 2","value":7}]},{"name":"Website","points":'
    '[{"label":"Week 1","value":2},{"label":"Week 2","value":3}]}]}\n'
    "```\n"
)


def usage_cards_limits(refreshed: bool) -> dict[str, Any]:
    """USAGE_CARDS_SMOKE's every-machine limits: before a refresh, Mac 1's Codex card read
    failed after an account switch; after one, Mac 1 answered with the new account."""
    now = time.time()
    def at(seconds_ago: float) -> str:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now - seconds_ago))
    def limits(used: float, seconds_ago: float) -> dict[str, Any]:
        return {"checkedAt": at(seconds_ago), "windows": [
            {"id": "five_hour", "kind": "session", "label": "5 hours", "usedPercent": used, "resetsAt": at(-7200)},
            {"id": "seven_day", "kind": "weekly", "label": "7 days", "usedPercent": used / 2, "resetsAt": at(-86400 * 3)},
        ]}
    mac = {
        "machine_id": "mac-1", "machine_name": "Mac 1", "backend_key": "codex",
        "account_label": "new@example.com", "account_detail": None,
        "previous_account_label": None if refreshed else "old@example.com",
        "card_read_at": at(5 if refreshed else 3600),
        "card_refresh_failure": None if refreshed else {"failed_at": at(60), "reason": "The machine did not answer."},
        "limits": limits(12 if refreshed else 64, 5 if refreshed else 3700),
    }
    home = {
        "machine_id": "home", "machine_name": "VPS 1", "backend_key": "codex",
        "account_label": "me@example.com", "account_detail": None, "previous_account_label": None,
        "card_read_at": at(5 if refreshed else 90), "card_refresh_failure": None,
        "limits": limits(30, 5 if refreshed else 90),
    }
    return {"readings": [home, mac], "failures": [] if refreshed else [{
        "machine_id": "mac-1", "machine_name": "Mac 1", "backend_key": "claude",
        "outcome": "unauthenticated", "detail": None, "failed_at": at(60),
    }]}


def main() -> int:
    server_only = "--server-only" in sys.argv
    review = "--review" in sys.argv
    if review and not server_only and "/" not in os.environ.get("PANELS_OFFLINE_TEST", ""):
        raise SystemExit("--review requires one explicit class/method in PANELS_OFFLINE_TEST")
    if not server_only and "--locked" not in sys.argv:
        return subprocess.call(
            ["lockf", LANE_LOCK, sys.executable, __file__, *sys.argv[1:], "--locked"]
        )
    output = Path(os.environ["PANELS_OFFLINE_OUTPUT"]).resolve()
    output.mkdir(parents=True, exist_ok=True)
    if not server_only:
        devices = json.loads(
            subprocess.check_output(["xcrun", "simctl", "list", "devices", "--json"])
        )
        assert any(
            d["udid"] == DEVICE and d["state"] == "Booted"
            for group in devices["devices"].values()
            for d in group
        )
    base_ticket = json.loads((ROOT / "ios/PanelsTests/Fixtures/ticket-full.json").read_text())
    if MACHINE_NAMES_SMOKE:
        base_ticket.update(locale="macos", machine_id="mac-names-proof")
    tickets = {}
    for index in range(1, 36 if REVIEW_LONG else 4):
        ticket = copy.deepcopy(base_ticket)
        ticket.update(
            id=f"offline-{index}",
            title=(["Approve offline", "Send back offline", "Record offline"][index - 1]
                   if index <= 3 else f"Long queue {index}"),
            recap="Offline recovery proof",
            conversation_id="stub",
            field_values={},
            field_summaries={},
            artifacts=[],
        )
        ticket["pending_proposal"].update(
            body="A short proposal to check on the train.", proposal_id=1, created_at=index
        )
        tickets[ticket["id"]] = ticket
    manifest = {
        "worker_types": [
            {
                "worker_type": base_ticket["worker_type"],
                "label": "Product design",
                "stages": [
                    {"id": base_ticket["stage"], "label": "Current", "is_terminal": False},
                    {"id": "done", "label": "Done", "is_terminal": True},
                ],
                "advance": {base_ticket["stage"]: "done"},
                "fields": [{"id": "wireframe", "label": "Proposal"}],
                "ceiling_range": ["done"],
            }
        ]
    }
    if DESIGN_REVIEW:
        workflow = dict(
            worker_type="coding",
            label="Coding",
            stages=[
                dict(id="needs_brief", label="Brief", is_terminal=False, gating_field="brief"),
                dict(
                    id="needs_what_changes", label="What Changes", is_terminal=False,
                    gating_field="what_changes",
                ),
                dict(
                    id="needs_implementation", label="Implementation", is_terminal=False,
                    gating_field="implementation",
                ),
                dict(
                    id="needs_consequences", label="Consequences", is_terminal=False,
                    gating_field="consequences",
                ),
                dict(id="done", label="Done", is_terminal=True),
            ],
            advance=dict(
                needs_brief="needs_what_changes",
                needs_what_changes="needs_implementation",
                needs_implementation="needs_consequences",
                needs_consequences="done",
            ),
            fields=[
                dict(id=x, label=y)
                for x, y in [
                    ("brief", "Brief"), ("what_changes", "What Changes"),
                    ("implementation", "Implementation"), ("consequences", "Consequences"),
                ]
            ],
            ceiling_range=[
                "needs_brief", "needs_what_changes", "needs_implementation",
                "needs_consequences", "done",
            ],
        )
        manifest = {"worker_types": [workflow]}
        for ticket in tickets.values():
            ticket.update(
                worker_type="coding", workflow=workflow, stage="needs_what_changes",
                ceiling="needs_what_changes", manager_id=None,
                title="Match the iPhone app to the web",
                recap=(
                    "The approved design brings the web sidebar cards, focused work and one "
                    "decision area to the phone. Every proposal keeps its own note until its "
                    "decision lands. The existing protected route carries each decision."
                ),
                field_values={"brief": "Match the phone to the approved web design."},
                field_approvals={
                    "brief": dict(
                        method="owner", principal=dict(kind="owner", id="owner"),
                        display_label="Approved by User",
                    )
                },
            )
            ticket["pending_proposal"].update(
                field="what_changes",
                body=(
                    "Make the work that needs your attention easy to read.\n\n"
                    "## One decision area\n\nRead the proposal, add an optional note, then "
                    "choose **Approve**. Use `Send it back` with a note when the work needs "
                    "a revision.\n\n| Surface | Change |\n| --- | --- |\n"
                    "| Workspace | Focused sidebar cards |\n| Review | Pinned decisions |\n\n"
                    "```swift\nlet focus = true\n```"
                ),
            )

    # Holder pages reuse this host and the exact authored chart catalogue from the web.
    catalogue_source = (ROOT / "ios/scripts/page-component-examples.ts").read_text()
    catalogue = (
        json.loads(
            catalogue_source.split(
                "export const pageComponentExamples: PageComponentExample[] = ", 1
            )[1]
            .strip()
            .removesuffix(";")
        )
        if PAGES_SMOKE
        else []
    )
    words_chart = dict(
        type="chart",
        id="words",
        placement="primary",
        kind="bar",
        title="Words written",
        unit="words",
        measure_id="words",
        target=1000,
        manual=dict(model="daily_quota", increments=[100, 250]),
    )
    checklist = dict(
        type="checklist",
        id="release-checklist",
        title="Before release",
        items=[
            dict(
                id="first",
                label="Check the build",
                state="open",
                detail="Read the evidence before release.",
                action="Checked",
                deadline="2026-11-04",
            ),
            dict(
                id="next",
                label="Prepare release notes",
                state="blocked",
                detail="Explain the change.",
            ),
        ],
    )

    def holder_page(
        blocks: list[Any], headline: str | None, status: str, revision: int = 1
    ) -> dict[str, Any]:
        page: dict[str, Any] = dict(
            kind="headroom.page", version=1, title="", summary="", blocks=blocks
        )
        if headline:
            page["headline"] = dict(block_id=headline)
        return dict(page=page, page_revision=revision, status=status)

    kit_blocks = [copy.deepcopy(item["samples"][0]["block"]) for item in catalogue]
    kit_blocks += [
        dict(
            type="text", id="prose", text="Read the [release evidence](/files/tickets/offline-1/kit-proof.md)."
        ),
        dict(
            type="grid",
            id="grid",
            blocks=[
                dict(
                    type="metrics",
                    id="metric",
                    items=[dict(label="Activation", value="35%", change="+2 pp", tone="good")],
                ),
                dict(
                    type="properties", id="properties", items=[dict(label="Owner", value="Chief")]
                ),
            ],
        ),
        dict(
            type="section",
            id="section",
            title="Next steps",
            summary="Use the same page kit.",
            blocks=[
                dict(
                    type="callout",
                    id="callout",
                    tone="attention",
                    title="Check the evidence",
                    text="Source history is partial.",
                )
            ],
        ),
        dict(
            type="segmented",
            id="views",
            views=[
                dict(
                    id="plan",
                    label="Plan",
                    blocks=[
                        dict(
                            type="rows",
                            id="rows",
                            items=[
                                dict(
                                    title="Investigate",
                                    detail="Read the report",
                                    status="In progress",
                                    tone="attention",
                                    meta="Today",
                                )
                            ],
                        )
                    ],
                ),
                dict(
                    id="status",
                    label="Status",
                    blocks=[dict(type="status", id="status", label="Ready", tone="good")],
                ),
            ],
        ),
        dict(
            type="chart",
            id="number",
            kind="number",
            placement="primary",
            title="Reading only",
            target=10,
            series=[dict(name="Current", points=[dict(label="Today", value=8)])],
        ),
    ]
    # Holder pages by holder: "chief" or a Manager id. Each carries its headline's status.
    pages: dict[str, dict[str, Any]] = (
        {"chief": holder_page([copy.deepcopy(words_chart)] + kit_blocks, "words", "attention")}
        if PAGES_SMOKE
        else {}
    )
    if TABLE_SCROLL_SMOKE:
        tickets["offline-1"]["pending_proposal"]["body"] = (
            "[Open table evidence](/files/tickets/offline-1/table-proof.md)"
        )
    table_proof = dict(
        type="table", id="scroll-proof", caption="Table scroll proof",
        columns=["Track", "Owner", "Reading", "Evidence"],
        rows=[
            ["First shared row", "Chief of Staff", "120",
             "A wide evidence cell that stays in its column"],
            ["Second shared row", "Release manager", "240",
             "Another wide evidence cell with its original row"],
        ],
        cell_tones=[
            ["neutral", "good", "good", "neutral"],
            ["neutral", "attention", "good", "neutral"],
        ],
    )
    manual: dict[str, Any] = dict(
        measure_id="words",
        definition_revision=1,
        write_revision=1,
        timezone="UTC",
        current_date="2026-11-04",
        date="2026-11-04",
        observation=dict(value=400),
        latest_observation=dict(value=400),
    )
    manual_receipts: dict[str, Any] = {}
    decision_receipts: dict[str, dict[str, Any]] = {}
    state: dict[str, Any] = {
        "review_skips": {},
        "offline": False,
        # Set by /proof/artifact-revision: the dock artifact's file changes on the server.
        "artifact_revision": False,
        # The Origin header of each write from the proof page.
        "page_posts": [],
        "slow": (
            not REVIEW_COMPLETION and not PAGES_SMOKE
            and not REACHABILITY_SMOKE and not DESIGN_REVIEW and not MACHINE_NAMES_SMOKE
            and not USAGE_CARDS_SMOKE
        ),
        # Machines that USAGE_CARDS_SMOKE's Usage refresh asked, in order.
        "usage_refreshed": [],
        "writes": [],
        "messages": [],
        "recording": None,
        "chief_conversation": "stub",
        "tail_requests": [],
        # Delivery faults for OfflineOperationTests, armed per kind (message, decision,
        # read) by /proof/drop/<kinds> and /proof/lose/<kinds>. A drop closes the
        # connection before the write; a lost response closes it after a first commit.
        "drop": set(),
        "lose": set(),
        "dropped": [],
        "lost": [],
        "refuse_messages": 0,
        "refused_messages": [],
        "message_attempts": {},
        "decision_posts": {},
        "decision_receipt_reads": {},
        "reads": [],
        "read_attempts": {},
        "agent_messages": 0,
    }
    state.update(
        read_through=3 if TABLE_SCROLL_SMOKE else 1,
        historical_read=TABLE_SCROLL_SMOKE,
        new_message=False,
        refused=False,
        review_owner="chief",
        refuse_decisions=False,
        # Conversations whose running turn waits on an ask, and the asks' own words.
        asks={},
        ask_answers=[],
    )
    review_read_armed = threading.Event()
    review_read_held = threading.Event()
    review_read_release = threading.Event()
    if UPDATES_SMOKE:
        state.update(slow=False, update_phase="offer", update_retry_count=0, update_reads=0)

    def with_card(value: dict[str, Any]) -> dict[str, Any]:
        # The server's own card builder supplies the words, as the real home does.
        card = subprocess.run(
            ["node", "--input-type=module", "-e",
             "import { update_card } from " + json.dumps((ROOT / "server/environments/updates/logic/card.ts").as_uri()) + ";"
             "let input = ''; process.stdin.on('data', (chunk) => { input += chunk; });"
             "process.stdin.on('end', () => process.stdout.write(JSON.stringify(update_card(JSON.parse(input)))));"],
            input=json.dumps(value), capture_output=True, text=True, check=True).stdout
        return dict(value, card=json.loads(card))

    def update_status() -> dict[str, Any]:
        # One-off native review data only. These are the existing update API fields.
        phase = state.get("update_phase", "offer")
        offer = phase in ("offer", "behind", "refused")
        updating = phase in ("updating", "restart")
        failed = phase == "failed"
        snapshot = dict(stops_agents=True, agents=["Release reviewer"], machine_ids=["machine-active"])
        def machine(identity: str, name: str, row_state: str, present: bool = True,
                    attempt: str | None = None, retry: bool = False) -> dict[str, Any]:
            return dict(machine_id=identity, name=name, platform="darwin-arm64", present=present,
                        build_id="old-build", target_build_id="new-build", changed=row_state != "current",
                        state=row_state, attempt_id=attempt, request_id="request-" + identity if attempt else None,
                        detail="The machine kept its previous version." if row_state == "failed" else None,
                        can_retry=retry)
        retried = state["update_retry_count"] > 1
        machines = [
            machine("machine-active", "Office", "updating" if updating else "current", attempt="server-attempt" if updating else None),
            machine("machine-away", "Travel", "waiting", present=False, attempt="previous-attempt"),
            machine("machine-failed", "Studio", ("updating" if retried else "failed") if phase == "machines" else "current",
                    attempt="previous-attempt" if phase == "machines" else None, retry=phase == "machines" and not retried),
            machine("machine-current", "Home", "current"),
            machine("machine-unavailable", "Workshop", "unavailable"),
        ]
        if phase == "complete":
            # Nothing offered and every machine current: the review's "no offer" screenshot.
            for row in machines:
                row.update(present=True, changed=False, state="current", attempt_id=None,
                           request_id=None, detail=None, can_retry=False)
        available = copy.deepcopy(machines)
        for row in available:
            row.update(attempt_id=None, request_id=None, can_retry=False)
            if row["machine_id"] == "machine-active": row["state"] = "available"
        attempt = dict(attempt_id="server-attempt", from_sha="running-release", to_sha="offered-release",
                       state="installing" if updating else "failed" if failed else "done",
                       detail="The server kept its previous version." if failed else None,
                       deadline_at=state.get("update_deadline", "2099-01-01T00:00:00Z") if updating else None,
                       interruption=snapshot)
        return with_card(dict(
            state="available" if offer else "updating" if updating else "failed" if failed else "up_to_date",
            allowed_actions=["update"] if offer else ["retry"] if failed else [],
            available=dict(app_sha="offered-release", compatibility=dict(
                ios=dict(minimum_build=10_000_000 if phase == "behind" else 1), desktop_shell=dict(minimum_bridge_version=3),
                machine=dict(minimum_protocol_version=3, maximum_protocol_version=5), outbox_format=2
            )) if offer else None,
            attempt=attempt, app_sha="offered-release" if phase == "complete" else "running-release", detail=attempt["detail"],
            writes_admitted=not updating, write_pause_reason="update" if updating else None,
            deadline_at=attempt["deadline_at"],
            machines=machines, available_machines=available if offer else [],
            # Progress must use the retained press snapshot, not a later candidate.
            interruption=snapshot if offer else dict(stops_agents=False, agents=[], machine_ids=[]),
            client_versions=[dict(kind="ios", device_id="review-phone", version="0.1", build=9),
                dict(kind="desktop", device_id="review-desktop", version="1", bridge_version=2),
                dict(kind="machine", device_id="machine-unavailable", version="1", protocol_version=2, outbox_format=1)]
        ))

    if REVIEW_QUEUE:
        state["asks"] = {
            "ask-question": dict(
                owner=("manager", "review-asks"), at=6,
                pending_user_input=dict(request_id="request-1", questions=[dict(
                    question_id="release", header="Release",
                    question="Which build should go to TestFlight first?",
                    options=[
                        dict(label="Build 15", description="Has the paywall fix and the new icon."),
                        dict(label="Build 16", description="Adds the widget, still under test."),
                    ],
                    multi_select=False, allow_other=True,
                )]),
                pending_permission_ask=None,
            ),
            "ask-permission": dict(
                owner=("ticket", "ask-ticket"), at=7,
                pending_user_input=None,
                pending_permission_ask=dict(
                    ask_id="ask-1", title="Run the tests on the Mac simulator?",
                    detail='xcodebuild test -scheme Wren -destination "platform=iOS Simulator,name=PanelsLaneB"',
                    options=[
                        dict(option_id="allow", label="Allow once", option_kind="allow_once"),
                        dict(option_id="always", label="Always allow", option_kind="allow_always"),
                        dict(option_id="reject", label="Decline", option_kind="reject_once"),
                    ],
                ),
            ),
        }
    if REVIEW_MESSAGES:
        state["slow"] = False
        if not REVIEW_LONG:
            tickets = {"offline-1": tickets["offline-1"]}
        tickets["offline-1"]["pending_proposal"]["created_at"] = 2
    if REVIEW_QUEUE:
        # The Ticket page shows the waiting proposal for its stage's gating field.
        manifest["worker_types"][0]["stages"][0]["gating_field"] = "wireframe"
        tickets["offline-1"].update(
            title="Rebuild the iPhone Review queue",
            recap="Review shows one card per purpose and a summary at the end.",
        )
        tickets["offline-1"]["pending_proposal"]["body"] = (
            "Split each Review entry into one card per purpose.\n\n"
            "- A proposal card with its note, Return and Approve\n"
            "- A message card with Reply and Mark read\n"
            "- An ask card that answers the agent's question"
        )
        asker = copy.deepcopy(tickets["offline-1"])
        asker.update(id="ask-ticket", title="Ship Wren build 15", conversation_id="ask-permission",
                     recap="The release build is ready for its test run.", pending_proposal=None)
        tickets["ask-ticket"] = asker
    if ARTIFACT_DOCK_SMOKE:
        # The Ticket page shows the waiting proposal and its note, as in the queue walk.
        manifest["worker_types"][0]["stages"][0]["gating_field"] = "wireframe"
        tickets["offline-1"]["pending_proposal"]["body"] = (
            "The proof is in the [dock evidence](/files/tickets/offline-1/dock-proof.md)."
        )
    if FADE_REVIEW:
        # One-off appearance evidence, reused for the before and after captures.
        tickets["offline-1"]["pending_proposal"]["body"] += "\n\n" + "\n\n".join(
            f"Fade boundary paragraph {index}. Read the proposal, add a note, then review and merge. "
            "This repeated text must disappear smoothly above the pinned note bar."
            for index in range(1, 19)
        )
    if ARTIFACT_LINKS_PROOF:
        state["slow"] = False
        state["artifact_reads"] = {"text": 0, "photo": 0, "html": 0}
        tickets = {"offline-1": tickets["offline-1"]}
        tickets["offline-1"]["title"] = "Artifact links stay inline"
        tickets["offline-1"]["pending_proposal"]["body"] = (
            "Read [Migration verification]"
            "(/files/tickets/t_8rmd1ebk/artifacts/migration-verification.txt) before approval."
            "\n\n[HTML preview](/files/tickets/t_8rmd1ebk/artifacts/merge-preview.html)"
            "\n\n[Review photo](/files/tickets/t_8rmd1ebk/artifacts/review-photo.png)"
            "\n\n[Ticket notes](/files/tickets/t_8rmd1ebk/artifacts/ticket-notes.md)"
        )
    lock = threading.RLock()

    approval_gates: dict[str, dict[str, Any]] = {}
    approval_checkpoints: list[dict[str, Any]] = []
    reviewer_template = copy.deepcopy(tickets["offline-1"])
    reviewer_requests = []
    approval_requests: list[dict[str, Any]] = []
    approval_template = copy.deepcopy(tickets.get("offline-1")) if APPROVAL_FEEDBACK else None
    approval_revision = 10

    def approval_checkpoint(name: str) -> int:
        nonlocal approval_revision
        with lock:
            gate = approval_gates.get(name)
            if not gate:
                return 200
            gate["held"] = True
            checkpoint: dict[str, Any] = {"point": name}
            if gate["replace_proposal"]:
                ticket = tickets["offline-1"]
                proposal = ticket["pending_proposal"]
                approval_revision += 1
                checkpoint.update(proposal_id=proposal["proposal_id"], replacement_proposal_id=approval_revision)
                ticket["proof_revision"] = approval_revision
                proposal.update(proposal_id=approval_revision, created_at=approval_revision, body="Replacement proposal.")
        if gate["replace_proposal"]:
            # Publish through the existing one-second navigation stream. The fixture owns
            # this hold because the approval spinner can block XCTest's tap from returning.
            time.sleep(2)
            status = 200
        elif gate["release"].wait(42):
            status = 507 if gate["fail"] else 200
        else:
            status = 504
        with lock:
            gate["held"] = False
            approval_checkpoints.append(dict(checkpoint, status=status))
            if gate["replace_proposal"]:
                del approval_gates[name]
        return status

    def native_control_allowed() -> bool:
        if not server_only:
            return True
        try:
            return os.environ.get("PANELS_OWNED_UDID") == DEVICE and time.time() < float(
                os.environ["PANELS_WORK_END"]
            )
        except (KeyError, ValueError):
            return False

    def saved_replacement_reference() -> dict[str, Any]:
        """Read the owned test app's actual saved view, without modifying its store."""
        device = os.environ.get("PANELS_REPLACEMENT_DEVICE_ID")
        if not device or "PANELS_OFFLINE_BUNDLE" not in os.environ:
            raise ValueError("Replacement disk proof requires an explicit test device and bundle")
        containers = (
            Path.home()
            / "Library/Developer/CoreSimulator/Devices"
            / device
            / "data/Containers/Data/Application"
        )
        matches = [
            path.parent
            for path in containers.glob("*/.com.apple.mobile_container_manager.metadata.plist")
            if plistlib.loads(path.read_bytes()).get("MCMMetadataIdentifier") == BUNDLE
        ]
        if len(matches) != 1:
            raise ValueError("The owned replacement app has no unique data container")
        store = matches[0] / "Library/Application Support/PanelsPhoneStore/phone.store"
        with sqlite3.connect("file:" + str(store) + "?mode=ro", uri=True) as connection:
            rows = connection.execute(
                "SELECT ZKEY, ZPAYLOAD FROM ZLOCALRECORD WHERE ZKIND = 'cache' AND ZSERVER = ?",
                (url,),
            ).fetchall()
        saved = {}
        for key, payload in rows:
            if "/api/navigation/view/snapshot#" not in key:
                continue
            snapshot = json.loads(payload)
            chief = next(
                (
                    record["value"]
                    for record in snapshot["content"]["records"]
                    if record["kind"] == "chief"
                ),
                None,
            )
            if chief is not None:
                saved[key.rsplit("#", 1)[-1]] = chief.get("conversation_id")
        if saved.get("latest") != "stub" or saved.get("workspace") != "stub":
            raise ValueError("The app did not persist its old Chief reference before relaunch")
        proof = {
            "device": device,
            "bundle": BUNDLE,
            "saved_chief_references": saved,
            "store_open_mode": "read-only",
        }
        (output / "replacement-saved-reference.json").write_text(json.dumps(proof, indent=2))
        return proof

    def stop_clip() -> None:
        recording = state["recording"]
        if recording:
            recording.send_signal(signal.SIGINT)
            recording.communicate(timeout=15)
            state["recording"] = None

    def select_workspace_fixture() -> None:
        # Explicit selection leaves all other DESIGN_REVIEW journeys unchanged.
        if not state.get("workspace_fixture"):
            state["workspace_baseline"] = (copy.deepcopy(tickets), copy.deepcopy(pages))
        state.update(
            workspace_fixture=True,
            workspace_moved=False,
            workspace_pages=False,
            workspace_reopened=[],
            writes=[],
            workspace_requests=[],
        )
        tickets.clear()
        for identity, title, parent, status in [
            ("weekly", "Review the weekly summary", None, "approval"),
            ("onboarding", "Check the onboarding flow", "wren", "approval"),
            ("notes", "Choose the release notes", "wren", "assigned"),
            ("build", "Prepare build 9", "wren", "working"),
            ("testers", "Confirm the tester list", "wren", "unread"),
            ("article", "Publish the sleep article", "science", "agent_approval"),
            ("page-two", "Review the second page", "wren", "approval"),
        ]:
            ticket = copy.deepcopy(base_ticket)
            ticket.update(
                id=identity,
                title=title,
                recap="",
                worker_type="coding",
                stage="needs_what_changes",
                ceiling="needs_what_changes",
                ceiling_holder=dict(kind="owner", id="owner"),
                conversation_id="stub",
                pending_proposal=None,
                proof_parent=parent,
                proof_status=status,
            )
            tickets[identity] = ticket
        pages.update(
            wren=holder_page([copy.deepcopy(checklist)], checklist["id"], "bad"),
            science=holder_page([copy.deepcopy(words_chart)], "words", "good"),
        )

    def headlines() -> list[dict[str, Any]]:
        def find(blocks: list[Any], identity: str) -> dict[str, Any] | None:
            for item in blocks:
                if item.get("id") == identity:
                    return item
                nested = item.get("blocks", []) + [
                    block for view in item.get("views", []) for block in view.get("blocks", [])
                ]
                found = find(nested, identity)
                if found:
                    return found
            return None

        rows = []
        for holder, saved in pages.items():
            headline = saved["page"].get("headline")
            block = find(saved["page"]["blocks"], headline["block_id"]) if headline else None
            if not block:
                continue
            items = block.get("items", [])
            rows.append(dict(
                holder_kind="chief" if holder == "chief" else "manager",
                holder_id=None if holder == "chief" else holder,
                block=block, deadline=headline.get("deadline"), status=saved["status"],
                completed=bool(items) and all(item["state"] == "done" for item in items),
                page_revision=saved["page_revision"],
            ))
        return rows

    def workspace_records() -> dict[tuple[str, str], dict[str, Any]]:
        records = {
            ("chief", "chief"): dict(
                kind="chief", id="chief", value=dict(label="Chief of Staff", conversation_id="stub")
            ),
            ("project", "wren"): dict(kind="project", id="wren", value=dict(name="Wren")),
        }
        for identity, title, settled, created_at in [
            ("wren", "Wren release", False, 1),
            ("science", "Science site", False, 2),
            ("settled-one", "Previous release", True, 3),
            ("settled-two", "Earlier research", True, 4),
        ]:
            records[("manager", identity)] = dict(
                kind="manager",
                id=identity,
                value=dict(
                    title=title,
                    recap="",
                    recap_preview="",
                    recap_reference=None,
                    created_at=created_at,
                    updated_at=1,
                    project_id="wren",
                    settled=settled and identity not in state["workspace_reopened"],
                    conversation_id="stub",
                ),
            )
        for ticket in tickets.values():
            record = ticket_record(ticket, None)
            value = record["value"]
            status = ticket["proof_status"]
            if ticket["id"] == "notes" and state["workspace_moved"]:
                status = "approval"
            value.update(
                manager_kind="manager" if ticket["proof_parent"] else "chief",
                manager_id=ticket["proof_parent"],
                project_id="wren",
                ticket_status="awaiting_approval"
                if status in ("approval", "agent_approval")
                else "agent",
                stage_ownership="user" if status == "assigned" else "worker",
                conversation_id=ticket["id"],
                ceiling_holder=dict(kind="manager", id="science")
                if status == "agent_approval"
                else dict(kind="owner", id="owner"),
            )
            if status == "assigned":
                value["ticket_status"] = "empty"
            # The server sends each Ticket with its decision. This stub states it per proof status.
            value.update(
                group={"approval": "awaiting_approval", "agent_approval": "status_awaiting_approval",
                       "assigned": "assigned"}.get(status, "agent"),
                awaiting_approval=status == "approval",
                awaiting_agent_approval=status == "agent_approval",
                assigned=status == "assigned",
                agent_state="working" if status == "working" else "idle",
            )
            records[("ticket", ticket["id"])] = record
            conversation = conversation_record(ticket["id"], 0, 1 if status == "unread" else None)
            conversation["value"]["attention"]["current"]["signal"]["working"] = status == "working"
            records[("conversation", ticket["id"])] = conversation
        records[("conversation", "stub")] = conversation_record("stub", 0, None)
        return records

    def ticket_record(ticket: dict[str, Any], proposal: dict[str, Any] | None) -> dict[str, Any]:
        stage: dict[str, Any] = next((item for item in ticket.get("workflow", {}).get("stages", [])
                      if item["id"] == ticket["stage"]), {})
        holder = (ticket["ceiling_holder"] if DESIGN_REVIEW or REVIEW_QUEUE
                  else {"kind": "owner", "id": "owner"})
        backlogged = ticket.get("is_backlogged", False) if DESIGN_REVIEW else False
        owner = holder == {"kind": "owner", "id": "owner"}
        parked = proposal is not None and not backlogged
        # The server sends each Ticket with its decision. This stub states it for its few shapes.
        decision = {
            "group": "backlog" if backlogged else "awaiting_approval" if parked and owner
            else "status_awaiting_approval" if parked else "agent",
            "awaiting_approval": parked and owner,
            "awaiting_agent_approval": parked and not owner,
            "assigned": False,
            "agent_state": "idle",
        }
        return {
            "kind": "ticket",
            "id": ticket["id"],
            "value": {
                "title": ticket["title"],
                "recap": ticket["recap"],
                "recap_preview": ticket["recap"],
                "recap_updated_at": None,
                "recap_stage_changed": False,
                "machine_id": ticket.get("machine_id", "75a49e78-97de-4e28-8dc5-79646761c46f"),
                "recap_reference": None,
                "worker_type": ticket["worker_type"],
                "stage_label": stage.get("label", "Current"),
                "workflow_label": "Product design",
                "stage": ticket["stage"],
                "ticket_status": "awaiting_approval" if proposal else "empty",
                "blocked": False,
                "created_at": 1,
                "updated_at": ticket.get("proof_revision", 1),
                "worker_step_claim_out": False,
                "deadline": None,
                "project_id": None,
                "manager_kind": ticket["manager"]["kind"],
                "manager_id": ticket["manager_id"],
                "conversation_id": ticket["conversation_id"],
                "is_backlogged": ticket.get("is_backlogged", False) if DESIGN_REVIEW else False,
                "ceiling": ticket["ceiling"] if DESIGN_REVIEW else ticket["stage"],
                "ceiling_holder": (
                    ticket["ceiling_holder"] if DESIGN_REVIEW or REVIEW_QUEUE
                    else {"kind": "owner", "id": "owner"}
                ),
                "gating_field": stage.get("gating_field") if DESIGN_REVIEW else "wireframe",
                "proposal_field": proposal["field"] if proposal else None,
                "proposal_id": proposal["proposal_id"] if proposal else 0,
                "proposal_created_at": proposal["created_at"] if proposal else None,
                "stage_ownership": "worker",
                "terminal": stage.get("is_terminal", False),
                "locale": ticket.get("locale", "vps"),
                **decision,
            },
        }

    def conversation_record(identity: str, read: int, unread_at: int | None) -> dict[str, Any]:
        unread = unread_at is not None
        return {
            "kind": "conversation",
            "id": identity,
            "value": {
                "first_unread_owner_message_at": unread_at,
                "owner_read_through_sequence": read,
                "error_acknowledged_through_sequence": 0,
                "attention": {
                    "current": {
                        "signal": {"working": False, "message_for_owner": unread},
                        "awaiting_answer": False,
                        "last_turn_failed": False,
                    },
                    "durable": {"message_for_owner": unread, "last_turn_failed": False},
                },
            },
        }

    def review_fixture() -> tuple[dict[tuple[str, str], dict[str, Any]], list[tuple[str, str]], dict[tuple[str, str], dict[str, Any]]]:
        """This fixture's records, its Review entries in queue order, and the waiting parts of each entry."""
        records = {
            ("chief", "chief"): {
                "kind": "chief",
                "id": "chief",
                "value": {
                    "label": "Chief of Staff",
                    "conversation_id": state["chief_conversation"],
                },
            }
        }
        if DESIGN_REVIEW:
            for key, project, title in [
                ("design-panels", "Panels", "Atlas"),
                ("design-wren", "Wren", "Ship Wren to the App Store"),
                ("design-write", "Write", "Write 1,000 words a day"),
            ]:
                records[("project", key)] = dict(kind="project", id=key, value=dict(name=project))
                records[("manager", key)] = dict(
                    kind="manager", id=key,
                    value=dict(
                        title=title, recap="", recap_preview="", recap_reference=None,
                        created_at=1, updated_at=1, project_id=key, settled=False,
                        conversation_id=None,
                    ),
                )
        cards: dict[tuple[str, str], int] = {}
        parts: dict[tuple[str, str], dict[str, Any]] = {}

        def part(key: tuple[str, str]) -> dict[str, Any]:
            return parts.setdefault(key, {"proposal": False, "messages": [], "ask": None})

        owner = state["review_owner"] if REVIEW_MESSAGES else None
        for ticket in tickets.values():
            # A Ticket that owns the unread conversation is a message-only card here,
            # so its conversation link opens first, as the connected case expects.
            # "ticket-split" keeps its proposal: one card with a proposal and a message.
            message_owner = owner == "ticket" and ticket["id"] == "offline-1"
            proposal = None if message_owner else ticket["pending_proposal"]
            records[("ticket", ticket["id"])] = ticket_record(ticket, proposal)
            # The pages smoke reaches Review for its message card only. A proposal that
            # moved to another reviewer leaves the window.
            if (proposal and (not PAGES_SMOKE or TABLE_SCROLL_SMOKE)
                    and ticket.get("ceiling_holder", {}).get("kind", "owner") == "owner"):
                cards[("ticket", ticket["id"])] = proposal["created_at"]
                part(("ticket", ticket["id"]))["proposal"] = True
        conversations = [("stub", state["read_through"], None)]
        if REVIEW_MESSAGES:
            unread = state["read_through"] < (4 if state["new_message"] else 3)
            stub_owner = {
                "chief": "chief",
                "ticket": "offline-1",
                "ticket-split": "offline-1",
                "manager": "review-manager",
            }
            addresses = [
                (
                    "chief",
                    "ticket" if owner == "ticket-split" else owner,
                    stub_owner[owner],
                    "stub",
                    state["chief_conversation"] == "stub",
                    (1 if state["read_through"] < 3 else 3) if unread else None,
                ),
                (
                    "chief-history",
                    "chief",
                    "chief",
                    "history",
                    False,
                    None if state["historical_read"] else 20 if REVIEW_LONG else 5,
                ),
            ]
            conversations = [
                ("stub", state["read_through"], addresses[0][5]),
                ("history", 0, addresses[1][5]),
            ]
            if owner == "manager":
                records[("project", "review")] = {
                    "kind": "project",
                    "id": "review",
                    "value": {"name": "Review"},
                }
                records[("manager", "review-manager")] = {
                    "kind": "manager",
                    "id": "review-manager",
                    "value": {
                        "title": "Review orchestrator",
                        "recap": "",
                        "recap_preview": "",
                        "recap_reference": None,
                        "created_at": 1,
                        "updated_at": 1,
                        "project_id": "review",
                        "settled": False,
                        "conversation_id": "stub",
                    },
                }
            for address_id, kind, identity, conversation, current, waiting in addresses:
                records[("address", address_id)] = {
                    "kind": "address",
                    "id": address_id,
                    "value": {
                        "owner_kind": kind,
                        "owner_id": identity,
                        "conversation_id": conversation,
                        "current": current,
                        "parent_kind": "chief" if kind == "ticket" else None,
                        "parent_id": "chief" if kind == "ticket" else None,
                    },
                }
                if waiting is None:
                    continue
                key = ("ticket", identity) if kind == "ticket" else ("address", address_id)
                cards[key] = min(cards.get(key, waiting), waiting)
                part(key)["messages"].append(conversation)
        for identity, read, unread_at in conversations:
            records[("conversation", identity)] = conversation_record(identity, read, unread_at)
            if REVIEW_MESSAGES:
                # The newest message to the owner, as the server's record carries it.
                records[("conversation", identity)]["value"]["latest_owner_message_sequence"] = (
                    8 if identity == "history" else 4 if state["new_message"] else 3
                )
        for identity, ask in state["asks"].items():
            conversation = conversation_record(identity, 0, None)
            waiting = bool(ask["pending_user_input"] or ask["pending_permission_ask"])
            conversation["value"]["latest_ask_at"] = ask["at"]
            # The waiting ask in the conversation route's shape, as the server's record carries it.
            conversation["value"]["pending_ask"] = (
                dict(kind="permission", **ask["pending_permission_ask"])
                if ask["pending_permission_ask"]
                else dict(kind="user_input", **ask["pending_user_input"])
                if ask["pending_user_input"]
                else None
            )
            conversation["value"]["attention"]["current"]["awaiting_answer"] = waiting
            conversation["value"]["attention"]["current"]["signal"]["working"] = True
            records[("conversation", identity)] = conversation
            kind, owner_id = ask["owner"]
            if kind == "manager":
                records[("project", "wren")] = dict(kind="project", id="wren", value=dict(name="Wren"))
                records[("manager", owner_id)] = dict(kind="manager", id=owner_id, value=dict(
                    title="Ship Wren to the App Store", recap="Build 15 is on TestFlight review.",
                    recap_preview="", recap_reference=None, created_at=1, updated_at=1,
                    project_id="wren", settled=False, conversation_id=identity))
                records[("address", identity + "-address")] = dict(kind="address", id=identity + "-address", value=dict(
                    owner_kind="manager", owner_id=owner_id, conversation_id=identity, current=True,
                    parent_kind=None, parent_id=None))
                if waiting:
                    cards[("address", identity + "-address")] = ask["at"]
                    part(("address", identity + "-address"))["ask"] = identity
            elif waiting:
                cards[("ticket", owner_id)] = min(cards.get(("ticket", owner_id), ask["at"]), ask["at"])
                part(("ticket", owner_id))["ask"] = identity
        if state.get("workspace_fixture"):
            records = workspace_records()
            cards = {}
            parts = {}
        order = sorted(
            cards,
            key=lambda key: (cards[key], "message" if key[0] == "address" else "ticket", key[1]),
        )
        return records, order, parts

    def shows_newer(marks: dict[str, Any], card: dict[str, Any]) -> bool:
        """The server's one skip rule (server/review_skips/logic/marks.ts)."""
        def later(left: Any, right: Any) -> bool:
            return left is not None and (right is None or left > right)
        if card["proposal"]:
            held = marks.get("proposal")
            if not held or (card["proposal"]["identity"] != held["identity"]
                            and tuple(card["proposal"]["order"]) > tuple(held["order"])):
                return True
        held_messages = marks.get("messages", {})
        for conversation, sequence in card["messages"].items():
            if conversation not in held_messages or later(sequence, held_messages[conversation]):
                return True
        held_asks = marks.get("asks", {})
        return any(conversation not in held_asks or raised > held_asks[conversation]
                   for conversation, raised in card["asks"].items())

    def review_queue() -> dict[str, Any]:
        """`GET /api/review/queue` for this fixture: entries in order, skips evaluated, exact counts."""
        records, order, parts = review_fixture()
        counts = {"new_entries": 0, "skipped_entries": 0, "new_cards": 0, "skipped_cards": 0}

        def mark(proposal: Any = None, messages: Any = None, asks: Any = None) -> dict[str, Any]:
            return {"proposal": proposal, "messages": messages or {}, "asks": asks or {}}

        def skipped(skip_key: tuple[str, str], card: dict[str, Any]) -> bool:
            skip = state["review_skips"].get(skip_key)
            return skip is not None and not shows_newer(skip["marks"], card)

        def count(is_skipped: bool, entry: bool) -> None:
            counts["skipped_cards" if is_skipped else "new_cards"] += 1
            if entry:
                counts["skipped_entries" if is_skipped else "new_entries"] += 1

        def message(skip_key: tuple[str, str], conversation: str, address_id: str,
                    owner_kind: str, owner_id: str, title: str, recap: str) -> dict[str, Any]:
            value = records[("conversation", conversation)]["value"]
            sequence = value.get("latest_owner_message_sequence")
            skip_mark = mark(messages={conversation: sequence})
            return dict(conversation_id=conversation, address_id=address_id,
                        address_current=bool(records[("address", address_id)]["value"]["current"]),
                        owner_kind=owner_kind, owner_id=owner_id, title=title,
                        waiting_since=value["first_unread_owner_message_at"],
                        owner_read_through_sequence=value["owner_read_through_sequence"],
                        latest_sequence=sequence, recap=recap, recap_reference=None,
                        skipped=skipped(skip_key, skip_mark), skip_mark=skip_mark)

        def ask(skip_key: tuple[str, str], conversation: str, address_id: str | None,
                owner_kind: str, owner_id: str, title: str, recap: str) -> dict[str, Any]:
            value = records[("conversation", conversation)]["value"]
            raised = value["latest_ask_at"]
            skip_mark = mark(asks={conversation: raised})
            return dict(conversation_id=conversation, address_id=address_id, owner_kind=owner_kind,
                        owner_id=owner_id, title=title, waiting_since=raised, recap=recap,
                        recap_reference=None, pending_ask=value.get("pending_ask"),
                        skipped=skipped(skip_key, skip_mark), skip_mark=skip_mark)

        def address_of(conversation: str, owner_kind: str, owner_id: str) -> str:
            return next(record["id"] for record in records.values()
                        if record["kind"] == "address"
                        and record["value"]["conversation_id"] == conversation
                        and record["value"]["owner_kind"] == owner_kind
                        and record["value"]["owner_id"] == owner_id)

        entries = []
        for key in order:
            waiting = parts[key]
            if key[0] == "ticket":
                value = records[key]["value"]
                skip_key = ("ticket", key[1])
                title, recap = value["title"], value["recap"]
                proposal = None
                if waiting["proposal"]:
                    identity = json.dumps([key[1], value["gating_field"], value["proposal_field"],
                                           value["proposal_created_at"], value["proposal_id"]],
                                          separators=(",", ":"))
                    skip_mark = mark(proposal={"identity": identity, "order": [
                        value["proposal_created_at"], value["proposal_id"]]})
                    proposal = dict(identity=identity, ticket_id=key[1], field=value["gating_field"],
                                    proposal_field=value["proposal_field"], title=title,
                                    waiting_since=value["proposal_created_at"],
                                    proposal_id=value["proposal_id"],
                                    skipped=skipped(skip_key, skip_mark), skip_mark=skip_mark)
                messages = [message(skip_key, conversation, address_of(conversation, "ticket", key[1]),
                                    "ticket", key[1], title, recap)
                            for conversation in waiting["messages"]]
                question = (ask(skip_key, waiting["ask"], None, "ticket", key[1], title, recap)
                            if waiting["ask"] else None)
                held = ([proposal] if proposal else []) + messages + ([question] if question else [])
                for item in held:
                    count(item["skipped"], False)
                entry_skipped = all(item["skipped"] for item in held)
                counts["skipped_entries" if entry_skipped else "new_entries"] += 1
                combined = mark()
                for item in held:
                    held_mark = item["skip_mark"]
                    combined["proposal"] = held_mark["proposal"] or combined["proposal"]
                    combined["messages"].update(held_mark["messages"])
                    combined["asks"].update(held_mark["asks"])
                entries.append(dict(kind="ticket", id=key[1], title=title, stage=value["stage"],
                                    waiting_since=min(item["waiting_since"] for item in held),
                                    skipped=entry_skipped, skip_mark=combined, proposal=proposal,
                                    messages=messages, ask=question))
                continue
            address = records[key]["value"]
            conversation = address["conversation_id"]
            owner_kind, owner_id = address["owner_kind"], address["owner_id"]
            owner_value = records[(owner_kind, owner_id)]["value"]
            title = owner_value.get("title") or owner_value.get("label") or ""
            recap = owner_value.get("recap", "") if owner_kind != "chief" else ""
            skip_key = ("conversation", conversation)
            unread = (message(skip_key, conversation, key[1], owner_kind, owner_id, title, recap)
                      if waiting["messages"] else None)
            question = (ask(skip_key, conversation, key[1], owner_kind, owner_id, title, recap)
                        if waiting["ask"] else None)
            held = ([unread] if unread else []) + ([question] if question else [])
            for item in held:
                count(item["skipped"], True)
            combined = mark()
            for item in held:
                combined["messages"].update(item["skip_mark"]["messages"])
                combined["asks"].update(item["skip_mark"]["asks"])
            entries.append(dict(kind="conversation", id=conversation, address_id=key[1],
                                owner_kind=owner_kind, owner_id=owner_id, title=title,
                                waiting_since=min(item["waiting_since"] for item in held),
                                skipped=all(item["skipped"] for item in held), skip_mark=combined,
                                message=unread, ask=question))
        return dict(available=True, installation_id="fixture",
                    running_worker_count=7 if REVIEW_COMPLETION else 4 if REVIEW_QUEUE else 0,
                    counts=counts, entries=entries)

    def view_snapshot(request: dict[str, Any]) -> dict[str, Any]:
        """The server's scoped view for this fixture: owners, rail windows, counts."""
        records, order, _ = review_fixture()

        windows = []
        for window in request["windows"]:
            members = []
            if (
                DESIGN_REVIEW and window["section"] == "rail_tickets"
                and window["owner"]["kind"] == "chief"
            ):
                members = [("ticket", key) for key in tickets][:window["limit"]]
            if DESIGN_REVIEW and window["section"] == "rail_parents":
                members = [
                    ("manager", key) for key in ["design-panels", "design-wren", "design-write"]
                ]
            previous_anchor = next_anchor = None
            total = len(members) if DESIGN_REVIEW else 0
            if state.get("workspace_fixture"):
                section = window["section"]
                owner_id = (window.get("owner") or {}).get("id")
                members = []
                if section == "rail_parents":
                    members = [
                        ("manager", key)
                        for key in (
                            ["science"] if state["workspace_moved"] else ["wren", "science"]
                        )
                        + state["workspace_reopened"]
                    ]
                elif section == "rail_tickets":
                    ids = [
                        key
                        for key, ticket in tickets.items()
                        if (ticket["proof_parent"] or "chief") == owner_id and key != "page-two"
                    ]
                    if owner_id == "wren" and state["workspace_pages"]:
                        if window.get("anchor") == "workspace-next":
                            ids = ["page-two"]
                            previous_anchor = "workspace-first"
                        else:
                            next_anchor = "workspace-next"
                    members = [("ticket", key) for key in ids]
                elif section == "settled":
                    members = [
                        ("manager", key)
                        for key in ["settled-one", "settled-two"]
                        if key not in state["workspace_reopened"]
                    ]
                total = len(members) + (1 if next_anchor else 4 if previous_anchor else 0)
                state["workspace_requests"].append(copy.deepcopy(window))
            windows.append(
                {
                    "window_id": json.dumps([window["section"], window["owner"]]),
                    "request": window,
                    "members": [{"kind": kind, "id": identity} for kind, identity in members],
                    "total": total,
                    "previous": previous_anchor,
                    "next": next_anchor,
                    "forward_overlap": None,
                    "backward_overlap": None,
                }
            )
        content = {
            "records": list(records.values()),
            "windows": windows,
            "counts": {
                "running_conversations": 7 if REVIEW_COMPLETION else 4 if REVIEW_QUEUE else 0,
                "out_claims": 0,
                "review": len(order),
                "unread": 0,
                "settled": 2 - len(state["workspace_reopened"])
                if state.get("workspace_fixture")
                else 0,
            },
        }
        version = hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()
        return {
            "event": "snapshot",
            "wire_version": 3,
            "projection_version": 8,
            "view_id": "fixture",
            "scope_generation": request["scope_generation"],
            "ordering_generation": "fixture",
            "coverage": {
                "scope": "fixture",
                "schema_version": 11,
                "semantics": "attention-knowledge-v11-recap-freshness",
                "epoch": "fixture",
                "revision": "1",
            },
            "content_version": version,
            "mode": "current",
            "authority": {
                "delivery_session_id": "fixture",
                "availability": {"state": "current", "generation": "1", "reason": None},
                "permit": {
                    "scope": "fixture",
                    "runtime_epoch": "fixture",
                    # One installation per run: the phone keeps its Review skips per
                    # installation, so a run never sees an earlier run's skips.
                    "installation_id": INSTALLATION_ID,
                    "generation": "1",
                },
            },
            "content": content,
        }

    def row(message: dict[str, Any]) -> dict[str, Any]:
        return {
            "kind": "row",
            "key": message["sender_message_id"],
            "sender_message_id": message["sender_message_id"],
            "body": {"kind": "inline", "value": {"kind": "prompt", "content": message["content"]}},
        }

    def conversation_view(path: str) -> dict[str, Any]:
        value: dict[str, Any] = {
            "page": {"items": [row(m) for m in state["messages"]], "older": None},
            "coverage": {"through_sequence": len(state["messages"])},
            "status": {
                "authority": "current",
                "turn_running": False,
                "rest": {"plan_progress": {}},
            },
        }
        if REPLACEMENT_SMOKE and "/conversations/" in path:
            identity = path.split("/conversations/", 1)[1].split("/", 1)[0]
            text = "New Chief transcript" if identity == "replacement" else "Old Chief transcript"
            value["page"]["items"] = [
                {
                    "kind": "row",
                    "key": identity + "-message",
                    "body": {
                        "kind": "inline",
                        "value": {
                            "kind": "agent_message",
                            "content": [{"piece": "text", "text": text}],
                        },
                    },
                }
            ]
            value["coverage"]["through_sequence"] = 8
            value["status"]["rest"]["latest_happened"] = {"kind": "agent_message", "excerpt": text}
        if not REVIEW_MESSAGES and not REPLACEMENT_SMOKE:
            # Agent messages the owner has not read: an open conversation marks them read.
            for index in range(1, state["agent_messages"] + 1):
                value["page"]["items"].append(
                    {
                        "kind": "row",
                        "key": f"agent-{index}",
                        "source_sequence": 1 + index,
                        "body": {
                            "kind": "inline",
                            "value": {
                                "kind": "agent_message",
                                "content": [{"piece": "text", "text": f"Agent update {index}"}],
                            },
                        },
                    }
                )
            if state["agent_messages"]:
                value["coverage"]["through_sequence"] = max(
                    len(state["messages"]), 1 + state["agent_messages"]
                )
        if ARTIFACT_DOCK_SMOKE and "/conversations/history/" not in path:
            # A long transcript whose rows carry block Markdown, for the scroll check.
            for index in range(1, 61):
                text = (
                    f"Rich update {index}\n\n" + DOCK_MARKDOWN
                    + "\n[Conversation evidence](/files/tickets/offline-1/dock-proof.md)"
                    if index % 10 == 0 else f"Plain update {index}\n\n- one\n- two"
                )
                value["page"]["items"].append({
                    "kind": "row", "key": f"dock-{index}", "source_sequence": 100 + index,
                    "body": {"kind": "inline", "value": {
                        "kind": "agent_message", "content": [{"piece": "text", "text": text}],
                    }},
                })
            value["coverage"]["through_sequence"] = 160
        if REVIEW_MESSAGES and "/conversations/history/" in path:
            value["page"]["items"] = [
                {
                    "kind": "row",
                    "key": "history",
                    "body": {
                        "kind": "inline",
                        "value": {
                            "kind": "agent_message",
                            "content": [{"piece": "text", "text": "Historical transcript"}],
                        },
                    },
                }
            ]
        return value

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: object) -> None:
            with (output / "requests.log").open("a") as f:
                f.write(fmt % args + "\n")

        def respond(self, data: object, status: int = 200) -> None:
            encoded = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            try:
                self.wfile.write(encoded)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def disconnected(self) -> bool:
            if state["offline"]:
                self.drop_connection()
                return True
            return False

        def drop_connection(self) -> None:
            self.close_connection = True
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.connection.close()

        def delivery(self) -> dict[str, Any]:
            """Exactly-once evidence: effects, attempts and the faults that fired."""
            def text(message: dict[str, Any]) -> str:
                return "\n".join(
                    piece.get("text", "")
                    for piece in message.get("content", [])
                    if piece.get("piece") == "text"
                )
            return {
                "writes": [write for write in state["writes"] if isinstance(write, str)],
                "messages": [
                    {"id": message["sender_message_id"], "text": text(message)}
                    for message in state["messages"]
                ],
                "message_attempts": state["message_attempts"],
                "refused_messages": state["refused_messages"],
                "decision_posts": state["decision_posts"],
                "approval_checkpoints": approval_checkpoints,
                "approval_requests": approval_requests,
                "decision_receipt_reads": state["decision_receipt_reads"],
                "reads": state["reads"],
                "read_attempts": state["read_attempts"],
                "armed": sorted(state["drop"]) + sorted(state["lose"]),
                "dropped": state["dropped"],
                "lost": state["lost"],
            }

        def do_GET(self) -> None:
            value: dict[str, Any]
            path = urlparse(self.path).path
            query = parse_qs(urlparse(self.path).query)
            if path == "/api/review-skips":
                self.respond({"entries": list(state["review_skips"].values())})
                return
            if path == "/api/review/queue":
                with lock:
                    self.respond(review_queue())
                return
            if MACHINE_NAMES_SMOKE and path == "/api/machines":
                self.respond({"machines": [{"machine_id": "mac-names-proof", "name": state.get("machine_name", "Mac 1")}]})
                return
            if USAGE_CARDS_SMOKE and path == "/api/machines":
                self.respond({"machines": [
                    {"machine_id": "home", "name": "VPS 1", "available": True},
                    {"machine_id": "mac-1", "name": "Mac 1", "available": True},
                    {"machine_id": "mac-2", "name": "Mac 2", "available": False},
                ]})
                return
            if USAGE_CARDS_SMOKE and path == "/api/conversation/usage/limits":
                self.respond(usage_cards_limits(bool(state["usage_refreshed"])))
                return
            if USAGE_CARDS_SMOKE and path == "/proof/usage-cards/refreshed":
                self.respond({"machines": state["usage_refreshed"]})
                return
            if MACHINE_NAMES_SMOKE and path == "/api/executor/health":
                self.respond({"mode": "remote", "connection_state": "disconnected", "last_contact_at_ms": None})
                return
            if path.startswith("/proof/"):
                name = path.removeprefix("/proof/")
                if name.startswith("reviewer/"):
                    _, kind, number = name.split("/")
                    with lock:
                        tickets.clear()
                        ticket = copy.deepcopy(reviewer_template)
                        manager_id = "design-panels" if kind == "manager" else None
                        ticket.update(id=f"offline-{number}", manager_id=manager_id, manager_title="Atlas" if manager_id else None,
                            manager=dict(kind=kind, id=manager_id or "chief"), recap="Private reviewer check",
                            title=("Atlas" if manager_id else "Chief") + " · Review the draft", proof_revision=int(number))
                        ticket["pending_proposal"].update(created_at=int(number), proposal_id=int(number), body="Approve the draft for the next stage.")
                        tickets[ticket["id"]] = ticket
                    self.respond({})
                    return
                if name == "reviewer-writes":
                    self.respond(reviewer_requests)
                    return
                if APPROVAL_FEEDBACK and name.startswith("approval/"):
                    nonlocal approval_revision
                    action, key = name.removeprefix("approval/").split("/", 1)
                    if action == "checkpoint":
                        self.respond({}, approval_checkpoint(key))
                        return
                    with lock:
                        if action == "arm":
                            replace_proposal = key == "replacement"
                            point = "draft" if replace_proposal else key
                            approval_gates[point] = dict(release=threading.Event(), held=False, fail=False,
                                                         replace_proposal=replace_proposal)
                        elif action in ("release", "fail"):
                            if not approval_gates.get(key, {}).get("held"):
                                self.respond({"error": f"{key} is not held"}, 409)
                                return
                            gate = approval_gates.pop(key)
                            gate["fail"] = action == "fail"
                            gate["release"].set()
                        elif action == "held":
                            self.respond({"held": bool(approval_gates.get(key, {}).get("held"))})
                            return
                        elif action == "card":
                            approval_revision += 1
                            ticket = copy.deepcopy(approval_template)
                            final = key in ("final", "artifact")
                            stage = "needs_consequences" if final else "needs_what_changes"
                            field = "consequences" if final else "what_changes"
                            ticket.update(title=f"Approval proof {key}", stage=stage, ceiling=stage,
                                          proof_revision=approval_revision, ticket_status="awaiting_approval",
                                          ceiling_holder=dict(kind="owner", id="owner"))
                            ticket["pending_proposal"].update(field=field, proposal_id=approval_revision,
                                created_at=approval_revision, body=(
                                    approval_template["pending_proposal"]["body"] if key == "artifact"
                                    else f"Displayed proposal {key}."
                                ))
                            tickets.clear()
                            tickets["offline-1"] = ticket
                            state.update(slow=False, read_through=3, historical_read=True)
                            self.respond({"proposal_id": approval_revision})
                            return
                        else:
                            self.respond({}, 400)
                            return
                    self.respond({})
                    return
                if MACHINE_NAMES_SMOKE and name == "machine-name/rename":
                    with lock:
                        state["machine_name"] = "Studio"
                    self.respond({"name": "Studio"})
                    return
                if REVIEW_MESSAGES and name in ("review-open-chief", "review-open-summary"):
                    # Reuse this host for the retained Review path walk. Synthetic pushes
                    # select a different destination without popping the artifact first.
                    if not native_control_allowed():
                        self.respond({"error": "An owned device and active turn are required"}, 409)
                        return
                    payload = dict(aps={"alert": {"title": "Review navigation proof", "body": name}},
                                   server_url=url,
                                   route="/#/agents/chief-of-staff" if name == "review-open-chief" else "/#/review")
                    file = output / (name + ".apns")
                    file.write_text(json.dumps(payload))
                    result = subprocess.run(["xcrun", "simctl", "push", DEVICE, BUNDLE, str(file)], capture_output=True)
                    self.respond({"output": (result.stdout + result.stderr).decode()},
                                 200 if result.returncode == 0 else 500)
                    return
                if UPDATES_SMOKE and name.startswith("updates/"):
                    phase = name.removeprefix("updates/")
                    if phase not in ("offer", "behind", "updating", "restart", "failed", "machines", "refused", "complete"):
                        self.respond({"error": "Unknown update fixture phase"}, 400)
                        return
                    with lock:
                        state["update_phase"] = phase
                        state.pop("update_deadline", None)
                    self.respond({"phase": phase})
                    return
                if UPDATES_SMOKE and name == "update-state":
                    self.respond(dict(phase=state["update_phase"], reads=state["update_reads"],
                                      retry_count=state["update_retry_count"], writes=state["writes"]))
                    return
                if DESIGN_REVIEW and name == "workspace-fixture":
                    with lock:
                        select_workspace_fixture()
                    self.respond({})
                    return
                if (
                    DESIGN_REVIEW
                    and state.get("workspace_fixture")
                    and name.startswith("workspace-")
                ):
                    with lock:
                        if name == "workspace-update":
                            state["workspace_moved"] = True
                        elif name == "workspace-restore":
                            state["workspace_moved"] = False
                        elif name == "workspace-reset":
                            baseline_tickets, baseline_pages = state.pop("workspace_baseline")
                            tickets.clear()
                            tickets.update(baseline_tickets)
                            pages.clear()
                            pages.update(baseline_pages)
                            state["workspace_fixture"] = False
                        elif name == "workspace-pages":
                            state["workspace_pages"] = True
                        elif name == "workspace-requests":
                            self.respond(state["workspace_requests"])
                            return
                        else:
                            self.respond({"error": "Unknown Workspace proof action"}, 400)
                            return
                    self.respond({})
                    return
                if ARTIFACT_LINKS_PROOF and name == "artifact-reads":
                    with lock:
                        self.respond(state["artifact_reads"])
                    return
                if DESIGN_REVIEW and name == "scopes":
                    self.respond(state.get("scope_writes", []))
                    return
                if DESIGN_REVIEW and name == "settings-writes":
                    self.respond(state.get("settings_writes", []))
                    return
                if REPLACEMENT_SMOKE and name.startswith("replacement/"):
                    action = name.split("/", 1)[1]
                    with lock:
                        if action == "old":
                            state["chief_conversation"] = "stub"
                        elif action == "clear":
                            state["chief_conversation"] = None
                        elif action == "new":
                            state["chief_conversation"] = "replacement"
                        elif action == "saved":
                            # Read only: the walk waits for the app's own save before it ends the app.
                            try:
                                saved_replacement_reference()
                            except (ValueError, OSError, sqlite3.Error) as error:
                                self.respond({"error": str(error)}, 409)
                                return
                        elif action == "relaunch-new":
                            try:
                                saved_replacement_reference()
                            except (ValueError, OSError, sqlite3.Error) as error:
                                self.respond({"error": str(error)}, 409)
                                return
                            state["chief_conversation"] = "replacement"
                        elif action == "unread":
                            state["read_through"] = 1
                        elif action == "state":
                            self.respond(
                                {
                                    "current": state["chief_conversation"],
                                    "tails": state["tail_requests"],
                                }
                            )
                            return
                        elif action == "review-observation":
                            (output / "replacement-review-observation.json").write_text(
                                json.dumps(query)
                            )
                        else:
                            self.respond({"error": "Unknown replacement action"}, 400)
                            return
                    self.respond({})
                    return
                if DESIGN_REVIEW and name.startswith("consequences-review/"):
                    action = name.rsplit("/", 1)[-1]
                    with lock:
                        if action == "implementation":
                            ticket = copy.deepcopy(tickets["offline-1"])
                            state["consequences_proposal"] = copy.deepcopy(
                                ticket["pending_proposal"]
                            )
                            tickets.clear()
                            tickets["offline-1"] = ticket
                            state["writes"] = []
                            state["consequences_decisions"] = []
                            ticket.update(
                                stage="needs_implementation", ceiling="needs_implementation"
                            )
                        else:
                            ticket = tickets["offline-1"]
                        if action in {"implementation", "proposal", "revision"}:
                            proposal = copy.deepcopy(state["consequences_proposal"])
                            revision = {
                                "implementation": 101, "proposal": 102, "revision": 103
                            }[action]
                            proposal.update(
                                field="implementation"
                                if action == "implementation" else "consequences",
                                            proposal_id=revision, created_at=revision,
                                            body="Assembled native review " + action)
                            ticket.update(pending_proposal=proposal, proof_revision=revision,
                                          ticket_status="awaiting_approval")
                        elif action == "state":
                            self.respond(
                                dict(ticket=ticket, decisions=state["consequences_decisions"])
                            )
                            return
                        else:
                            self.respond({"error": "Unknown Consequences review action"}, 400)
                            return
                    self.respond({})
                    return
                if DESIGN_REVIEW and name.startswith("design-state/"):
                    mode = name.rsplit("/", 1)[-1]
                    with lock:
                        ticket = tickets["offline-1"]
                        ticket["conversation_id"] = None if mode == "noconv" else "stub"
                        if mode == "final":
                            ticket["stage"] = "needs_consequences"
                            ticket["pending_proposal"]["field"] = "consequences"
                        elif mode == "normal":
                            ticket["stage"] = "needs_what_changes"
                            ticket["pending_proposal"]["field"] = "what_changes"
                        if mode == "refused":
                            ticket["pending_proposal"]["proposal_id"] += 1
                        if mode == "settings":
                            # Rare Ticket settings need a Ticket with no proposal waiting.
                            ticket["pending_proposal"] = None
                            ticket["ticket_status"] = "agent"
                            ticket["proof_revision"] = ticket.get("proof_revision", 1) + 1
                        if mode == "refuse-recap":
                            state["refuse_recap"] = True
                    self.respond({})
                    return
                if REVIEW_MESSAGES and name == "arm-review-read":
                    # Let the next reply land normally while the unread fetch waits.
                    state["refused"] = True
                    review_read_armed.set()
                elif REVIEW_MESSAGES and name == "review-read-status":
                    self.respond({"held": review_read_held.is_set() and not review_read_release.is_set()})
                    return
                elif REVIEW_MESSAGES and name == "release-review-read":
                    review_read_release.set()
                elif name.startswith("review-owner/"):
                    state["review_owner"] = name.split("/")[-1]
                elif name == "review-final":
                    # A local fixture transition clears the queue after Revisit.
                    # It does not issue any product mutation or real conversation send.
                    with lock:
                        state["read_through"] = 4
                        state["historical_read"] = True
                        for ticket in tickets.values():
                            ticket["pending_proposal"] = None
                        for ask in state["asks"].values():
                            ask.update(pending_user_input=None, pending_permission_ask=None)
                elif REVIEW_QUEUE and name == "review-new-proposal":
                    # Another proposal arrives while Review shows its summary.
                    with lock:
                        arrival = copy.deepcopy(tickets["offline-1"])
                        arrival.update(id="offline-new", title="Add the summary screen",
                                       recap="The final Review page in four states.")
                        arrival["pending_proposal"].update(
                            created_at=9, proposal_id=1,
                            body="Show what waits, in two tones, with one quiet return button.")
                        tickets["offline-new"] = arrival
                elif REVIEW_QUEUE and name.startswith("review-move/"):
                    # The proposal now waits on Chief: it leaves the owner's window.
                    with lock:
                        ticket = tickets[name.split("/", 1)[1]]
                        ticket["ceiling_holder"] = {"kind": "chief", "id": "chief"}
                        ticket["proof_revision"] = ticket.get("proof_revision", 1) + 1
                elif REVIEW_LONG and name == "review-long-older":
                    # Fifteen proposals older than every card arrive, so the skipped cards no
                    # longer fit the first window from the top.
                    with lock:
                        for index in range(1, 16):
                            older = copy.deepcopy(tickets["offline-4"])
                            older.update(id=f"older-{index}", title=f"Older {index}")
                            older["pending_proposal"].update(created_at=index / 100, proposal_id=1)
                            tickets[older["id"]] = older
                elif REVIEW_LONG and name.startswith("review-long-change/"):
                    # A newer proposal id on a skipped proposal: it is new again.
                    with lock:
                        ticket = tickets[name.split("/", 1)[1]]
                        ticket["pending_proposal"]["proposal_id"] += 1
                        ticket["proof_revision"] = ticket.get("proof_revision", 1) + 1
                elif REVIEW_QUEUE and name == "review-refuse-decisions":
                    state["refuse_decisions"] = True
                elif REVIEW_QUEUE and name == "ask-answers":
                    self.respond(state["ask_answers"])
                    return
                elif name == "new-message":
                    state["new_message"] = True
                elif name == "artifact-revision":
                    state["artifact_revision"] = True
                elif name == "page-posts":
                    self.respond(state["page_posts"])
                    return
                elif DESIGN_REVIEW and name == "stall-refresh":
                    state["stall_refresh"] = True
                elif DESIGN_REVIEW and name == "unstall-refresh":
                    state["stall_refresh"] = False
                elif name == "offline":
                    state["offline"] = True
                elif name == "card-reads-offline":
                    # Every read of a Review card's conversation fails as offline, while the
                    # view still arrives: the phone never reads these cards.
                    state["card_reads_offline"] = True
                elif name == "online":
                    state["offline"] = False
                    state["slow"] = False
                elif name == "fast":
                    state["slow"] = False
                elif name == "writes":
                    self.respond(state["writes"])
                    return
                elif name.startswith(("drop/", "lose/")):
                    fault, kinds = name.split("/", 1)
                    with lock:
                        state[fault].update(kinds.split(","))
                elif name == "refuse/message":
                    with lock:
                        state["refuse_messages"] += 1
                elif name == "agent-message":
                    with lock:
                        state["agent_messages"] += 1
                elif name == "delivery":
                    with lock:
                        self.respond(self.delivery())
                    return
                elif name.startswith("start/") and (
                    os.environ.get("PANELS_OFFLINE_RECORD_CLIPS", "0" if server_only else "1")
                    == "1"
                ):
                    if not native_control_allowed():
                        self.respond({"error": "An owned device and active turn are required"}, 409)
                        return
                    stop_clip()
                    state["recording"] = subprocess.Popen(
                        [
                            "xcrun",
                            "simctl",
                            "io",
                            DEVICE,
                            "recordVideo",
                            "--codec=h264",
                            "--force",
                            str(output / (name.split("/")[-1] + ".mp4")),
                        ],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.PIPE,
                    )
                    while True:
                        line = state["recording"].stderr.readline()
                        if b"Recording started" in line or not line:
                            break
                elif name == "stop":
                    stop_clip()
                elif (REVIEW_QUEUE or FADE_REVIEW) and name.startswith("screenshot/"):
                    # The one-off Review walk names each screen; simctl captures the device.
                    if not native_control_allowed():
                        self.respond({"error": "An owned device and active turn are required"}, 409)
                        return
                    subprocess.run(["xcrun", "simctl", "io", DEVICE, "screenshot",
                                    str(output / (name.split("/", 1)[1] + ".png"))],
                                   check=True, capture_output=True)
                self.respond({})
                return
            if self.disconnected():
                return
            if state.get("card_reads_offline") and path.startswith(
                "/api/conversation/conversations/"
            ) and (path.endswith("/events") or path.count("/") == 4):
                self.drop_connection()
                return
            # The store's refresh reads the update status. Held here, the refresh after a
            # reviewer change stalls as on a slow connection, until the proof releases it.
            while path == "/api/updates" and state.get("stall_refresh"):
                time.sleep(0.1)
            if state.get("request_failed"):
                self.respond({"error": {"message": "Request failed on the reachable server."}}, 503)
                return
            if path == "/api/live":
                if state["offline"]:
                    return
                # The navigation view and conversation tail send a fresh snapshot frame each
                # second, so the app follows fixture changes without a change-driven read.
                def frames(subscription):
                    # A cold slow load holds the view's first frame as it held the snapshot read.
                    if subscription["kind"] == "navigation":
                        if state["slow"]:
                            return []
                        with lock:
                            view = json.loads(subscription["params"]["view"])
                            return [("snapshot", json.dumps(view_snapshot(view)))]
                    with lock:
                        return [("snapshot", json.dumps(conversation_view(
                            f"/api/conversation/conversations/{subscription['conversation_id']}/view")))]

                def recorded(subscription):
                    if REPLACEMENT_SMOKE and subscription["kind"] == "conversation_view":
                        state["tail_requests"].append(subscription["conversation_id"])
                        (output / "replacement-tail-requests.json").write_text(
                            json.dumps(state["tail_requests"])
                        )

                live_socket_stub.serve(
                    self, frames, alive=lambda: not state["offline"], on_subscribe=recorded
                )
                return
            while state["slow"]:
                time.sleep(0.1)
            page = dict(
                match_count=0, return_count=0, limit=30, offset=0, complete=True, next_offset=None
            )
            if DESIGN_REVIEW and not state.get("workspace_fixture") and path == "/api/headlines":
                design = []
                for key, status in [("design-panels", "good"), ("design-wren", "bad")]:
                    design.append(dict(
                        holder_kind="manager", holder_id=key, block=copy.deepcopy(checklist),
                        deadline=None, status=status, completed=False, page_revision=1,
                    ))
                self.respond(
                    dict(
                        headlines=design, status_date="2026-11-15",
                        next_refresh_at=time.time()+3600,
                    )
                )
                return
            if TABLE_SCROLL_SMOKE and not state.get("workspace_fixture") and path == "/api/headlines":
                self.respond(dict(
                    headlines=[], status_date="2026-11-04", next_refresh_at=time.time() + 3600
                ))
                return
            if TABLE_SCROLL_SMOKE and path == "/api/chief/page":
                self.respond(dict(
                    page=dict(kind="headroom.page", version=1, blocks=[table_proof]),
                    page_revision=1,
                ))
                return
            if TABLE_SCROLL_SMOKE and path == "/api/chief/page/readings":
                self.respond(dict(
                    page_id="chief", revision=1, status="good", status_date="2026-11-04",
                    next_refresh_at=time.time() + 3600, values=[], sources=[], charts={},
                ))
                return
            if TABLE_SCROLL_SMOKE and path in (
                "/files/tickets/offline-1/table-proof.md",
                "/files/tickets/offline-1/nested-proof.md",
            ):
                content = (
                    b"# Table artifact proof\n\n[Next artifact](nested-proof.md)"
                    if path.endswith("/table-proof.md") else b"# Nested artifact proof"
                )
                self.send_response(200)
                self.send_header("Content-Type", "text/markdown")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            if ARTIFACT_DOCK_SMOKE and path == "/api/artifact-catalog/ticket/offline-1":
                # The Ticket page keeps its three files behind the collapsed Artifacts row.
                self.respond(dict(revision="dock", directory="", offset=0, total=3, entries=[
                    dict(key=f"managed:{name}", path=name, label=name, kind="2",
                         href=f"/files/tickets/offline-1/{name}", directory=None, child_count=0)
                    for name in ("dock-proof.md", "nested-dock.md", "proof.html")
                ]))
                return
            if ARTIFACT_DOCK_SMOKE and path in (
                "/files/tickets/offline-1/dock-proof.md",
                "/files/tickets/offline-1/nested-dock.md",
            ):
                content = (
                    ("# Dock artifact proof\n\n" + DOCK_MARKDOWN
                     + "\n[Nested dock artifact](nested-dock.md)\n"
                     + ("\nRevised dock evidence\n" if state["artifact_revision"] else "")
                     + ("\n\n" + "\n\n".join(
                         f"Artifact boundary paragraph {index}. The preview scrolls beneath its shared note dock."
                         for index in range(1, 19)
                     ) if FADE_REVIEW else "")).encode()
                    if path.endswith("/dock-proof.md") else b"# Nested dock proof"
                )
                self.send_response(200)
                self.send_header("Content-Type", "text/markdown")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            if (PAGES_SMOKE or state.get("workspace_fixture")) and path == "/api/headlines":
                self.respond(
                    dict(
                        headlines=headlines(),
                        status_date="2026-11-04",
                        next_refresh_at=time.time() + 3600,
                    )
                )
                return
            holder = (
                "chief" if path.startswith("/api/chief/") else
                path.split("/")[3] if path.startswith("/api/managers/") else None
            )
            if (PAGES_SMOKE or state.get("workspace_fixture")) and holder in pages and (
                path.endswith("/page") or path.endswith("/page/readings")
            ):
                saved = pages[holder]
                if path.endswith("/page"):
                    self.respond(dict(page=saved["page"], page_revision=saved["page_revision"]))
                    return
                measured = any(
                    block.get("measure_id") == "words" for block in saved["page"]["blocks"]
                )
                values = (
                    [
                        dict(
                            measure_id="words",
                            date=f"2026-11-{day:02d}",
                            status="value",
                            value=manual["observation"]["value"] if day == 4 else day * 100,
                        )
                        for day in range(1, 5)
                    ]
                    if measured
                    else []
                )
                self.respond(
                    dict(
                        page_id=holder,
                        revision=saved["page_revision"],
                        status=saved["status"],
                        status_date="2026-11-04",
                        next_refresh_at=time.time() + 3600,
                        values=values,
                        sources=[],
                        charts={},
                    )
                )
                return
            if (
                PAGES_SMOKE or state.get("workspace_fixture")
            ) and path == "/api/measures/words/manual-state":
                response = copy.deepcopy(manual)
                response["date"] = query.get("date", [manual["date"]])[0]
                self.respond(response)
                return
            if PAGES_SMOKE and path == "/files/tickets/offline-1/kit-proof.md":
                content = b"# Release evidence\nNative page artifact."
                self.send_response(200)
                self.send_header("Content-Type", "text/markdown")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            if state.get("workspace_fixture") and path == "/api/machines":
                self.respond(
                    dict(
                        machines=[
                            dict(
                                machine_id="75a49e78-97de-4e28-8dc5-79646761c46f",
                                name="Home",
                                icon="house",
                                color="blue",
                                is_home=True,
                                available=True,
                                waiting_tickets=0,
                            )
                        ]
                    )
                )
                return
            if state.get("workspace_fixture") and path == "/api/executor/health":
                self.respond(dict(mode="local"))
                return
            if state.get("workspace_fixture") and path == "/api/conversation/backends":
                self.respond(dict(backends=[dict(backend_key="codex", installed=True,
                    available_models=[dict(model_id="sol", display_name="Sol", enabled=True)],
                    reasoning_effort_options=["medium"], default_model_id="sol",
                    default_reasoning_effort="medium")]))
                return
            if state.get("workspace_fixture") and path.startswith("/api/managers/"):
                identity = path.split("/")[3]
                record = workspace_records().get(("manager", identity))
                if record and path.endswith("/conversation"):
                    self.respond(dict(conversation_id="stub"))
                    return
                if record and path.endswith("/workspace-content"):
                    self.respond(dict(goal="", recap=""))
                    return
                if record and path.endswith("/workspace"):
                    manager = json.loads(
                        (ROOT / "ios/PanelsTests/Fixtures/manager.json").read_text()
                    )
                    manager.update(
                        id=identity,
                        title=record["value"]["title"],
                        goal="",
                        recap="",
                        tickets=[],
                        artifacts=[],
                        project="Wren",
                        project_id="wren",
                    )
                    manager["manager"]["conversation_id"] = "stub"
                    self.respond(manager)
                    return
            if ARTIFACT_LINKS_PROOF and path == (
                "/files/tickets/t_8rmd1ebk/artifacts/merge-preview.html"
            ):
                # Only the web view's own loads count; the app also reads the page once more
                # to save its offline copy, through URLSession.
                with lock:
                    if "AppleWebKit" in (self.headers.get("User-Agent") or ""):
                        state["artifact_reads"]["html"] += 1
                    read = state["artifact_reads"]["html"]
                content = (
                    "<!doctype html><html><head><meta name='viewport' "
                    "content='width=device-width, initial-scale=1'>"
                    "</head><body><h1>Merged HTML preview " + str(read) + "</h1>"
                    # The viewer's browser links: an image, a new window and an outside page.
                    "<p><a href='review-photo.png'>Open screenshot</a></p>"
                    "<p><a href='review-photo.png' target='_blank'>Screenshot in a new window</a></p>"
                    "<p><a href='https://example.com/outside'>Outside page</a></p>"
                    "<p><a href='#' onclick=\"window.open(''); return false\">Blank window</a></p>"
                    "</body></html>"
                ).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            if ARTIFACT_LINKS_PROOF and path == "/files/tickets/t_8rmd1ebk/artifacts/ticket-notes.md":
                # A Panels screen written as agents write it, relative to the artifact.
                content = (b"# Ticket notes\n\n[Open the ticket](#/workspace/offline-1)\n\n"
                           b"[Review this ticket](#/review?ticket=offline-1)\n")
                self.send_response(200)
                self.send_header("Content-Type", "text/markdown")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            if ARTIFACT_LINKS_PROOF and path in {
                "/files/tickets/t_8rmd1ebk/artifacts/migration-verification.txt",
                "/files/tickets/t_8rmd1ebk/artifacts/review-photo.png",
            }:
                photo = path.endswith(".png")
                with lock:
                    state["artifact_reads"]["photo" if photo else "text"] += 1
                content = (
                    (
                        ROOT / "ios/Panels/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
                    ).read_bytes()
                    if photo
                    else b"Migration verification body must appear only after a tap."
                )
                self.send_response(200)
                self.send_header("Content-Type", "image/png" if photo else "text/plain")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            if REPLACEMENT_SMOKE and path == "/api/headlines":
                value = {
                    "headlines": [],
                    "status_date": "2026-11-14",
                    "next_refresh_at": time.time() + 3600,
                }
            elif (REPLACEMENT_SMOKE or state.get("workspace_fixture")) and path.endswith("/page"):
                value = {"page": {"blocks": []}, "page_revision": 1}
            elif (REPLACEMENT_SMOKE or state.get("workspace_fixture")) and path.endswith(
                "/page/readings"
            ):
                value = dict(
                    page_id="chief" if "/chief/" in path else path.split("/")[3],
                    revision=1, status="neutral", status_date="2026-11-04",
                    next_refresh_at=time.time() + 3600, values=[], sources=[], charts={},
                )
            elif path == "/api/managers":
                value = {"managers": [], "page": page}
            elif path == "/api/tickets":
                value = tickets[query["id"][0]] if "id" in query else {"tickets": [], "page": page}
            elif (
                path.startswith("/api/tickets/")
                and path.endswith("/workspace")
                and path.split("/")[3] in tickets
            ):
                # TicketResources uses the selected workspace document, not the CLI detail read.
                # Both decode the same Ticket controls from this fixture's retained state.
                value = tickets[path.split("/")[3]]
            elif path == "/files/tickets/offline-1/proof.html" and REVIEW_MESSAGES:
                # The sibling screenshot writes its line only when it loads, so the walk can
                # tell a page with its images from a page alone.
                content = (
                    b"<!doctype html><html><body><h1>Inline artifact proof</h1>"
                    b"<img src='shots/proof-shot.png' width='120' alt='' "
                    b"onload=\"document.getElementById('shot').textContent='Screenshot loaded'\">"
                    b"<p id='shot'></p><p id='post'></p>"
                    # A link on the server whose connection drops, so its load fails in place.
                    b"<p><a href='broken-link'>Broken link</a></p>"
                    b"<script>fetch('page-post', {method: 'POST', body: 'proof'}).then(r => { if (r.ok) "
                    b"document.getElementById('post').textContent = 'Page post landed' })</script></body></html>"
                )
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            elif path == "/files/tickets/offline-1/broken-link" and REVIEW_MESSAGES:
                self.close_connection = True
                return
            elif path == "/files/tickets/offline-1/shots/proof-shot.png" and REVIEW_MESSAGES:
                content = (ROOT / "ios/Panels/Assets.xcassets/AppIcon.appiconset/AppIcon.png").read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)
                return
            elif path.endswith("/events") and REVIEW_MESSAGES:
                history = "/conversations/history/" in path
                with lock:
                    hold = not history and review_read_armed.is_set()
                    if hold:
                        review_read_armed.clear()
                        review_read_held.set()
                if hold:
                    review_read_release.wait(timeout=60)
                    review_read_held.clear()
                entries = (
                    [(8, "Historical message")]
                    if history
                    else [
                        (2, "First unread message"),
                        (
                            3,
                            "Last unread message\n\n"
                            "[proof.html](/files/tickets/offline-1/proof.html)",
                        ),
                    ]
                )
                if state["new_message"] and not history:
                    entries.append((4, "Arrived after display"))
                value = {
                    "events": [
                        {"kind": "message_to_owner", "sequence": seq, "payload": {"text": text}}
                        for seq, text in entries
                    ]
                }
            elif path == "/api/navigation/view/snapshot":
                value = view_snapshot(json.loads(query["view"][0]))
            elif path == "/api/workers/chief-of-staff/settings":
                value = {
                    "employee_id": "chief",
                    "label": "Chief of Staff",
                    "recap": "Saved workspace",
                    "skill": {"name": "chief", "description": "", "markdown_body": ""},
                    "launch_defaults": {"employee_backend": "codex"},
                }
            elif path == "/api/workers":
                value = {
                    "workers": [],
                    "chief_of_staff": {
                        "employee_id": "chief",
                        "label": "Chief of Staff",
                        "recap": "Saved workspace",
                        "skill": {"name": "chief", "description": "", "markdown_body": ""},
                        "launch_defaults": {"employee_backend": "codex"},
                        "conversation_signal": {"working": False, "message_for_owner": False},
                    }
                }
            elif path == "/api/skills":
                # Settings' Config section reads the managed skills, as the server's
                # read_skills_home returns them.
                value = {
                    "skills": [
                        {"name": "panels-manager", "description": "Supervise one Manager.", "markdown_body": ""},
                        {"name": "panels-worker", "description": "Working a Panels ticket.", "markdown_body": ""},
                    ]
                }
            elif path == "/api/managers/review-manager/workspace-content":
                manager = json.loads((ROOT / "ios/PanelsTests/Fixtures/manager.json").read_text())
                value = {"goal": manager["goal"], "recap": manager["recap"]}
            elif path == "/api/managers/review-manager/workspace":
                value = json.loads((ROOT / "ios/PanelsTests/Fixtures/manager.json").read_text())
                value.update(
                    id="review-manager", title="Review orchestrator", tickets=[], artifacts=[]
                )
                value["manager"]["conversation_id"] = "stub"
            elif path == "/api/chief/conversation":
                value = {"conversation_id": state["chief_conversation"]}
            elif UPDATES_SMOKE and path == "/api/updates":
                with lock:
                    state["update_reads"] += 1
                    if state["update_phase"] == "restart" and "update_deadline" not in state:
                        state["update_deadline"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 12))
                    value = update_status()
            elif path == "/api/updates":
                value = dict(state="up_to_date", app_sha="running", allowed_actions=[], machines=[], available_machines=[],
                             client_versions=[], interruption=dict(stops_agents=False, agents=[], machine_ids=[]))
            elif path.endswith("/manifest"):
                value = manifest
            elif "/decision-operations/" in path:
                if APPROVAL_FEEDBACK and approval_checkpoint("receipt") != 200:
                    self.respond({}, 503)
                    return
                with lock:
                    operation = path.rsplit("/", 1)[-1]
                    reads = state["decision_receipt_reads"]
                    reads[operation] = reads.get(operation, 0) + 1
                self.respond({"receipt_contract": 1, "receipt": decision_receipts.get(path)})
                return
            elif path.endswith("/view/receipts"):
                ids = json.loads(query["message_ids"][0])
                value = {
                    "receipts": [
                        {"sender_message_id": m["sender_message_id"], "fate": "prompt"}
                        for m in state["messages"]
                        if m["sender_message_id"] in ids
                    ]
                }
            elif path.endswith("/view"):
                value = conversation_view(path)
            elif "/answer-receipts/" in path:
                value = {"receipt": None}
            elif path.split("/")[-1] in state["asks"] and path.startswith("/api/conversation/conversations/"):
                ask = state["asks"][path.split("/")[-1]]
                value = {
                    "backend_key": "codex", "model": "sol", "held_prompts": [],
                    "owner_read_through_sequence": 0, "latest_sequence": 3, "is_running": True,
                    "pending_permission_ask": ask["pending_permission_ask"],
                    "pending_user_input": ask["pending_user_input"],
                }
            elif (
                path.endswith("/conversations/stub")
                or (REPLACEMENT_SMOKE and path.endswith("/conversations/replacement"))
                or path.endswith("/conversations/history")
                or path.endswith("/start-values")
            ):
                value = {
                    "backend_key": "codex",
                    **({"machine_id": "mac-names-proof"} if MACHINE_NAMES_SMOKE else {}),
                    "model": "sol",
                    "held_prompts": [],
                    "owner_read_through_sequence": 0
                    if path.endswith("history")
                    else state["read_through"],
                }
            elif path == "/api/native-push/device-registration":
                value = {}
            else:
                self.respond({"error": {"message": "Unexpected stub route " + path}}, 404)
                return
            self.respond(value)

        def do_PATCH(self) -> None:
            path = urlparse(self.path).path
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))) or "{}")
            if state.get("workspace_fixture") and path.startswith("/api/managers/"):
                identity = path.split("/")[3]
                if identity in ("settled-one", "settled-two") and body == {"settled": False}:
                    state["workspace_reopened"].append(identity)
                    state["writes"].append(dict(path=path, body=body))
                    (output / "workspace-proof-writes.json").write_text(json.dumps(state["writes"]))
                    self.respond({})
                    return
                self.respond({"error": "Unexpected Manager write"}, 400)
                return
            if DESIGN_REVIEW and path.startswith("/api/tickets/") and path.split("/")[3] in tickets:
                with lock:
                    ticket = tickets[path.split("/")[3]]
                    assert set(body) <= {"ceiling", "ceiling_holder"}
                    assert set(body) == {"ceiling_holder"} and body["ceiling_holder"] == ticket["manager"]
                    reviewer_requests.append(dict(ticket=ticket["id"], change=body))
                    (output / "requests.json").write_text(json.dumps(reviewer_requests, indent=2))
                    ticket.update(body)
                    state.setdefault("scope_writes", []).append(dict(path=path, body=body))
                    self.respond(ticket)
                return
            holder = (
                "chief" if path == "/api/chief/page" else
                path.split("/")[3]
                if path.startswith("/api/managers/") and path.endswith("/page") else None
            )
            if not (PAGES_SMOKE or state.get("workspace_fixture")) or holder not in pages:
                self.respond({}, 404)
                return
            with lock:
                saved = pages[holder]
                wire_body = copy.deepcopy(body)
                if body.pop("expected_revision") != saved["page_revision"]:
                    self.respond(dict(error=dict(message="This page changed.")), 409)
                    return
                saved["page"] = body["page"]
                saved["page_revision"] += 1
                state["writes"].append(
                    dict(path=path, body=wire_body if state.get("workspace_fixture") else body)
                )
                (output / "operations.json").write_text(json.dumps(state["writes"]))
                self.respond(dict(page=saved["page"], page_revision=saved["page_revision"]))

        def do_POST(self) -> None:
            value: dict[str, Any]
            if self.disconnected():
                return
            path = urlparse(self.path).path
            if USAGE_CARDS_SMOKE and path == "/api/conversation/backends/refresh":
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                with lock:
                    state["usage_refreshed"].append(parse_qs(urlparse(self.path).query).get("machine_id", [""])[0])
                self.respond({"backends": [], "usage_outcomes": []})
                return
            if USAGE_CARDS_SMOKE and path == "/api/conversation/usage/rates/refresh":
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                self.respond({"sources": []})
                return
            if path == "/files/tickets/offline-1/page-post" and REVIEW_MESSAGES:
                # The proof page's own write. Like the server's trusted ingress, a write
                # whose Origin is not the server's own address is refused.
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                origin = self.headers.get("Origin")
                allowed = origin is None or origin == f"http://127.0.0.1:{self.server.server_port}"
                with lock:
                    state["page_posts"].append(origin)
                self.respond({"ok": allowed} if allowed else {"error": {"message": "request origin is not allowed"}},
                             200 if allowed else 403)
                return
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))) or "{}")
            if path == "/api/review-skips":
                for row in body.get("entries", []):
                    key = (row["kind"], row["id"])
                    old = state["review_skips"].get(key)
                    if old:
                        marks = old["marks"]
                        incoming = row["marks"]
                        if incoming.get("proposal"):
                            marks["proposal"] = incoming["proposal"]
                        marks.setdefault("messages", {}).update(incoming.get("messages", {}))
                        marks.setdefault("asks", {}).update(incoming.get("asks", {}))
                        row["marks"] = marks
                    state["review_skips"][key] = row
                self.respond({"entries": list(state["review_skips"].values())})
                return
            kind = (
                "message" if path.endswith("/send")
                else "decision" if "/decision-operations/" in path
                else "read" if path.endswith("/owner-read")
                else None
            )
            identity_of = {
                "message": lambda: body.get("sender_message_id"),
                "decision": lambda: path.rsplit("/", 1)[-1],
                "read": lambda: str(body.get("through_sequence")),
            }
            committed = False
            if DESIGN_REVIEW and (
                path == "/api/recap-requests"
                or (path.startswith("/api/tickets/") and path.endswith(("/backlog", "/resume")))
            ):
                # Rare Ticket settings wait in their sheet: answer slowly enough to see it.
                time.sleep(3)
                with lock:
                    state.setdefault("settings_writes", []).append(dict(path=path, body=body))
                    if path == "/api/recap-requests":
                        refused = state.get("refuse_recap", False)
                        self.respond(
                            dict(fate="refused", refusal_reason="backend_did_not_start")
                            if refused else dict(fate="queued", refusal_reason=None)
                        )
                        return
                    ticket = tickets[path.split("/")[3]]
                    ticket["is_backlogged"] = path.endswith("/backlog")
                    ticket["proof_revision"] = ticket.get("proof_revision", 1) + 1
                    self.respond({})
                    return
            with lock:
                if kind:
                    attempts = {
                        "message": state["message_attempts"],
                        "decision": state["decision_posts"],
                        "read": state["read_attempts"],
                    }[kind]
                    attempt = identity_of[kind]()
                    attempts[attempt] = attempts.get(attempt, 0) + 1
                    if APPROVAL_FEEDBACK and kind == "decision":
                        approval_requests.append(body)
                    if kind in state["drop"]:
                        state["drop"].discard(kind)
                        state["dropped"].append({"kind": kind, "id": attempt})
                        self.drop_connection()
                        return
                if UPDATES_SMOKE and path.startswith("/api/updates/"):
                    state["writes"].append(dict(path=path, body=body,
                        app_sha=self.headers.get("X-Panels-App-SHA"),
                        native_build=self.headers.get("X-Panels-iOS-Build"),
                        client_identity=self.headers.get("X-Panels-Client")))
                    (output / "operations.json").write_text(json.dumps(state["writes"]))
                    if path == "/api/updates/attempts/previous-attempt/machines/machine-failed/retry":
                        state["update_retry_count"] += 1
                        if state["update_retry_count"] == 1:
                            self.respond(dict(error=dict(message="This machine update changed. Read the status and try again.")), 409)
                            return
                        value = dict(attempt=update_status()["attempt"], machine=update_status()["machines"][2])
                    elif path in ("/api/updates/install", "/api/updates/attempts/server-attempt/retry"):
                        if state["update_phase"] == "refused":
                            self.respond(dict(error=dict(message="This update changed. Read the status and try again.")), 409)
                            return
                        state["update_phase"] = "updating"
                        value = dict(attempt=update_status()["attempt"])
                    else:
                        self.respond(dict(error=dict(message="Unexpected update target")), 409)
                        return
                elif PAGES_SMOKE and path == "/api/measures/words/manual-writes":
                    identity = body["request_id"]
                    if identity in manual_receipts:
                        self.respond(manual_receipts[identity])
                        return
                    if (
                        body["operation"] == "replace"
                        and body["expected_write_revision"] != manual["write_revision"]
                    ):
                        self.respond(dict(error=dict(message="This reading changed.")), 409)
                        return
                    value_number = (
                        body["value"]
                        if body["operation"] == "replace"
                        else manual["observation"]["value"] + body["delta"]
                    )
                    manual.update(
                        date=body["date"],
                        observation=dict(value=value_number),
                        latest_observation=dict(value=value_number),
                        write_revision=manual["write_revision"] + 1,
                    )
                    value = dict(
                        receipt=dict(request_id=identity, date=body["date"]),
                        state=copy.deepcopy(manual),
                        replayed=False,
                    )
                    manual_receipts[identity] = value
                    state["writes"].append(dict(path=path, body=body))
                elif REVIEW_MESSAGES and path.endswith("/owner-read"):
                    state["writes"].append(body)
                    if "/history/" in path:
                        state["historical_read"] = True
                    else:
                        state["read_through"] = body["through_sequence"]
                    value = {"owner_read_through_sequence": body["through_sequence"]}
                elif (
                    REVIEW_MESSAGES
                    and path.endswith("/send")
                    and "owner_read_through_sequence" not in body
                ):
                    # Final-page Chief messages use the ordinary conversation path,
                    # without the unread-run boundary that belongs to a Review reply.
                    state["writes"].append(body)
                    state["messages"].append(body)
                    value = {
                        "conversation_id": body.get("conversation_id")
                        or state["chief_conversation"]
                        or "stub",
                        "fate": "started",
                    }
                elif REVIEW_MESSAGES and path.endswith("/send"):
                    state["writes"].append(body)
                    if not state["refused"]:
                        state["refused"] = True
                        value = {"conversation_id": "stub", "fate": "refused"}
                    else:
                        state["read_through"] = body["owner_read_through_sequence"]
                        state["messages"].append(body)
                        value = {"conversation_id": "stub", "fate": "queued"}
                elif path.endswith("/send"):
                    identity = body["sender_message_id"]
                    landed = any(m["sender_message_id"] == identity for m in state["messages"])
                    if not landed and state["refuse_messages"]:
                        state["refuse_messages"] -= 1
                        state["refused_messages"].append(identity)
                        value = {"conversation_id": "stub", "fate": "refused"}
                    else:
                        if not landed:
                            state["messages"].append(body)
                            state["writes"].append("message")
                            committed = True
                        value = {"conversation_id": "stub", "fate": "started"}
                elif path.endswith("/owner-read"):
                    # A read only moves forward; a repeat at the same point has no effect.
                    if body["through_sequence"] > state["read_through"]:
                        state["read_through"] = body["through_sequence"]
                        state["reads"].append(body["through_sequence"])
                        state["writes"].append("read")
                        committed = True
                    value = {"owner_read_through_sequence": state["read_through"]}
                elif "/decision-operations/" in path:
                    if path in decision_receipts:
                        self.respond({"receipt_contract": 1, "receipt": decision_receipts[path]})
                        return
                    ticket = tickets[path.split("/")[3]]
                    proposal = ticket["pending_proposal"]
                    refused = (
                        not proposal
                        or state["refuse_decisions"]
                        or body["proposal_id"] != proposal["proposal_id"]
                        or body["field"] != proposal["field"]
                    )
                    receipt = dict(
                        operation_id=path.rsplit("/", 1)[-1],
                        ticket_id=ticket["id"],
                        decision=body["decision"],
                        field=body["field"],
                        proposal_id=body["proposal_id"],
                        outcome="refused" if refused else "applied",
                        created_at=int(time.time()),
                        transition=(
                            None
                            if refused
                            else dict(
                                stage=(
                                    ticket["stage"] if body["decision"] == "send_back"
                                    else ticket["workflow"]["advance"][ticket["stage"]]
                                    if DESIGN_REVIEW
                                    else "done"
                                ),
                                ceiling=body.get("next_ceiling", ticket["ceiling"]),
                                ceiling_holder=body.get("next_holder", ticket["ceiling_holder"]),
                                ticket_status="ready",
                                proposal_id=body["proposal_id"] + 1,
                            )
                        ),
                        error=(
                            dict(code="validation", message="This changed, review again", detail={})
                            if refused
                            else None
                        ),
                    )
                    print("REVIEWER approval", body, "assigned", ticket["manager"], "refused", refused, flush=True)
                    assert not refused and body["decision"] == "approve" and body["next_holder"] == ticket["manager"]
                    reviewer_requests.append(dict(ticket=ticket["id"], approval=body))
                    (output / "requests.json").write_text(json.dumps(reviewer_requests, indent=2))
                    decision_receipts[path] = receipt
                    committed = True
                    if not refused:
                        if DESIGN_REVIEW:
                            ticket.update(receipt["transition"])
                            ticket["proof_revision"] = ticket.get("proof_revision", 1) + 1
                            if "consequences_decisions" in state:
                                state["consequences_decisions"].append(body)
                        ticket["pending_proposal"] = None
                        state["writes"].append(
                            "approve" if body["decision"] == "approve" else "sendBack"
                        )
                    value = {"receipt_contract": 1, "receipt": receipt}
                elif path.endswith(("/permission-answers", "/user-input-answers")):
                    ask = state["asks"][path.split("/")[-2]]
                    ask.update(pending_user_input=None, pending_permission_ask=None)
                    state["ask_answers"].append(dict(path=path, body=body))
                    value = {"fate": "applied"}
                elif path.endswith("/voice-transcriptions"):
                    assert len(body["audio"]) > 50
                    state["writes"].append("voice")
                    value = {"transcript": "Recorded guidance restored after reconnect."}
                else:
                    self.respond({}, 404)
                    return
                (output / "operations.json").write_text(json.dumps(state["writes"]))
                if committed and kind in state["lose"]:
                    # The write is done; the reply never reaches the phone.
                    state["lose"].discard(kind)
                    state["lost"].append({"kind": kind, "id": identity_of[kind]()})
                    (output / "delivery.json").write_text(json.dumps(self.delivery()))
                    self.drop_connection()
                    return
                (output / "delivery.json").write_text(json.dumps(self.delivery()))
            self.respond(value)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"
    (output / "stub-url.txt").write_text(url)
    env = os.environ.copy()
    env["TEST_RUNNER_PANELS_OFFLINE_STUB_URL"] = url
    env["TEST_RUNNER_PANELS_REVIEW_COMPLETION"] = "1" if REVIEW_COMPLETION else "0"
    env["TEST_RUNNER_PANELS_REVIEW_SPLIT"] = "1" if REVIEW_SPLIT else "0"
    env["TEST_RUNNER_PANELS_REVIEW_QUEUE"] = "1" if REVIEW_QUEUE else "0"
    env["TEST_RUNNER_PANELS_REVIEW_LONG"] = "1" if REVIEW_LONG else "0"
    control = None
    # The update review drops the listener during an expected restart, as the reachability
    # review does, so PANELS_UPDATES_SMOKE=1 starts the same connection control.
    if REACHABILITY_SMOKE or UPDATES_SMOKE:
        port = server.server_port

        class ConnectionControl(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                nonlocal server
                action = self.path.removeprefix("/")
                if action == "offline" and not state["offline"]:
                    state["offline"] = True
                    server.shutdown()
                    server.server_close()
                elif action == "online":
                    state["request_failed"] = False
                    if state["offline"]:
                        state["offline"] = False
                        server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
                        threading.Thread(target=server.serve_forever, daemon=True).start()
                elif action == "request-failed":
                    state["request_failed"] = True
                else:
                    self.send_error(400)
                    return
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()

        control = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ConnectionControl)
        threading.Thread(target=control.serve_forever, daemon=True).start()
        env["TEST_RUNNER_PANELS_REACHABILITY_CONTROL_URL"] = (
            f"http://127.0.0.1:{control.server_port}"
        )
    try:
        if server_only:
            # The caller owns build, test, device and deadline. This mode starts
            # only the existing loopback fixture, with no native preflight.
            ready = {"PANELS_OFFLINE_STUB_URL": url}
            if control:
                ready["PANELS_REACHABILITY_CONTROL_URL"] = f"http://127.0.0.1:{control.server_port}"
            stopped = threading.Event()
            signal.signal(signal.SIGTERM, lambda *_: stopped.set())
            signal.signal(signal.SIGINT, lambda *_: stopped.set())
            (output / "fixture-ready.json").write_text(json.dumps(ready))
            stopped.wait()
            return 0
        return subprocess.call(
            [
                "xcodebuild",
                "-project",
                str(ROOT / "ios/Panels.xcodeproj"),
                "-scheme",
                "PanelsReview" if review else "PanelsNotifications",
                "-configuration",
                "Debug",
                "-destination",
                "id=" + DEVICE,
                "-derivedDataPath",
                str(output / "build"),
                "-resultBundlePath",
                str(output / f"Offline-{int(time.time())}.xcresult"),
                "-jobs",
                "4",
                "-parallel-testing-enabled",
                "NO",
                "-collect-test-diagnostics",
                "never",
                "PANELS_APP_BUNDLE_IDENTIFIER=" + BUNDLE,
                "CODE_SIGNING_ALLOWED=NO",
                (
                    "-only-testing:PanelsReviewUITests/"
                    if review
                    else "-only-testing:PanelsNotificationUITests/"
                )
                + (
                    os.environ.get("PANELS_OFFLINE_TEST")
                    or (
                        "ReviewMessagesTests/testSplitCardsSkipAndReturn"
                        if REVIEW_SPLIT
                        else "ReviewMessagesTests/testUnreadReplyRefusalQueueAndHistoricalNavigation"
                        if REVIEW_MESSAGES
                        else "OfflineOperationTests"
                    )
                ),
                "test",
            ],
            env=env,
        )
    finally:
        stop_clip()
        if not server_only:
            subprocess.run(["xcrun", "simctl", "terminate", DEVICE, BUNDLE], check=False)
        state["offline"] = True
        server.shutdown()
        server.server_close()
        if control:
            control.shutdown()
            control.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
