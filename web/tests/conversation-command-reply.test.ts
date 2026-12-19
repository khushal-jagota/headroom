import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import { rowForBody } from "../src/lib/conversation/view/presentation";

// The projected body is the only place a command's reply exists. SSR proves the body
// reaches the transcript as its own line, with every line of the reply kept.
describe("command reply", () => {
  it("draws the backend's reply as a Command row that holds its whole text", () => {
    const row = rowForBody(
      { key: "e2", source_sequence: 2, created_at: 2 },
      {
        kind: "command_reply",
        reply_text: "Goal: ship the fix\nactive · 0 tokens",
      },
    );
    const html = render(ConversationTranscript, {
      props: {
        rows: [],
        visibleRows: [],
        lens: "focus",
        conversationId: "c",
        commandName: "/goal",
        projectedItems: [
          { kind: "row", key: row.key, row, behindTheFoldOf: null },
        ],
      },
    }).body;
    expect(html).toContain('data-conversation-row="command_reply"');
    expect(html).toMatch(/>Command<\/span>.*>\/goal<\/span>/s);
    expect(html).toContain("Goal: ship the fix\nactive · 0 tokens");
  });
});

// A system notice is stored separately from backend command output. Prove that its
// notice_text reaches its own transcript row without conversion into an agent message.
it("draws a system notice as a Model row of its own identity", () => {
  const row = rowForBody(
    { key: "e3", source_sequence: 3, created_at: 3 },
    {
      kind: "system_notice",
      notice_text: "Automatic compaction did not finish.\nRun /compact before you continue.",
    },
  );
  expect(row).toMatchObject({
    kind: "system_notice",
    noticeText: "Automatic compaction did not finish.\nRun /compact before you continue.",
  });
  const html = render(ConversationTranscript, {
    props: {
      rows: [],
      visibleRows: [],
      lens: "focus",
      conversationId: "c",
      projectedItems: [
        { kind: "row", key: row.key, row, behindTheFoldOf: null },
      ],
    },
  }).body;
  expect(html).toContain('data-conversation-row="system_notice"');
  expect(html).toContain(">Model</span>");
  expect(html).not.toContain("aria-expanded");
  expect(html).toContain("Automatic compaction did not finish.\nRun /compact before you continue.");
});

// A task is one row for its whole life: the ring while it runs, its icon once it ends. An end
// whose start the thread does not hold still says the task.
it("draws a background task as one row that runs, then completes", () => {
  const rows = [
    rowForBody(
      { key: "e2", source_sequence: 2, created_at: 2 },
      {
        kind: "background_task_started",
        task_id: "t1",
        task_description: "Check tests",
        task_status: null,
        launches_subagent: false,
      },
    ),
    rowForBody(
      { key: "e3", source_sequence: 3, created_at: 3 },
      {
        kind: "background_task_ended",
        task_id: "t1",
        task_description: "Check tests",
        task_status: "completed",
      },
    ),
  ];
  const html = render(ConversationTranscript, {
    props: {
      rows: [],
      visibleRows: [],
      lens: "full",
      conversationId: "c",
      projectedItems: rows.map((row) => ({
        kind: "row" as const,
        key: row.key,
        row,
        behindTheFoldOf: null,
      })),
    },
  }).body;
  expect(html).toContain('data-conversation-task-status="running"');
  expect(html).toContain('data-conversation-task-status="completed"');
  expect(html.match(/>Background task<\/span>/g)).toHaveLength(2);
  expect(html).not.toContain("Background task started");
  // A task the conversation no longer runs, with no ending recorded, stops turning.
  const gone = render(ConversationTranscript, {
    props: {
      rows: [],
      visibleRows: [],
      lens: "full",
      conversationId: "c",
      taskGone: true,
      projectedItems: [{ kind: "row" as const, key: rows[0]!.key, row: rows[0]!, behindTheFoldOf: null }],
    },
  }).body;
  expect(gone).toContain('data-conversation-task-status="gone"');
  expect(gone).not.toContain("data-conversation-live-mark");
});

// File-only answers have no answer text. Prove projection and rendering retain the actual
// stored file reference, rather than showing a blank completed answer.
describe("structured answer attachment", () => {
  it("draws a file-only answer as the existing file card with the conversation file address", () => {
    const row = rowForBody(
      { key: "answer", source_sequence: 4, created_at: 4 },
      {
        kind: "user_input",
        request_id: "request",
        state: "answered",
        dead_reason: null,
        failure_detail: null,
        answer_fate: "applied",
        questions: [
          {
            question_id: "proof",
            header: "Proof",
            question: "Show the evidence",
            options: [],
            multi_select: false,
            allow_other: true,
          },
        ],
        answers: [
          {
            question_id: "proof",
            answers: [],
            attachments: [
              {
                piece: "file",
                stored_file_id: "f_answer",
                file_name: "evidence.txt",
                media_type: "text/plain",
                byte_count: 13,
              },
            ],
          },
        ],
      },
    );
    const html = render(ConversationTranscript, {
      props: {
        rows: [],
        visibleRows: [],
        lens: "focus",
        conversationId: "question-conversation",
        projectedItems: [
          { kind: "row", key: row.key, row, behindTheFoldOf: null },
        ],
      },
    }).body;
    expect(html).toContain("evidence.txt");
    expect(html).toContain(
      "/conversations/question-conversation/files/f_answer",
    );
    expect(html).toContain("data-conversation-user-input-answers");
  });
});

it("draws safety refusals as Safety check blocked rows, with any reason visible immediately", () => {
  const rows = [
    rowForBody({ key: "a", source_sequence: 1, created_at: 1 }, { kind: "safety_check_refused", tool_call_id: "a", tool_name: "Bash", reason: "Blocked by classifier" }),
    rowForBody({ key: "b", source_sequence: 2, created_at: 2 }, { kind: "safety_check_refused", tool_call_id: "b", tool_name: "Read", reason: null }),
  ];
  const html = render(ConversationTranscript, { props: {
    rows: [], visibleRows: [], lens: "full", conversationId: "c",
    projectedItems: rows.map(row => ({ kind: "row" as const, key: row.key, row, behindTheFoldOf: null })),
  } }).body;
  expect(html.match(/>Safety check blocked<\/span>/g)).toHaveLength(2);
  expect(html).toContain("Blocked by classifier");
  expect(html).not.toContain("aria-expanded");
});
