<script lang="ts" module>
  import type { PermissionAskOption } from "../../../lib/conversation/wire";

  /** What an answered permission ask says it was: the chosen option's kind, in the words of
   *  the composer tile that answered it. An option of no known kind keeps its own label. */
  export function permissionAnswerLabel(options: readonly PermissionAskOption[], answeredLabel: string | null): string {
    if (answeredLabel === null) return "Permission answered";
    const kind = options.find((option) => option.label === answeredLabel)?.option_kind ?? null;
    if (kind === "allow_once") return "Permission allowed once";
    if (kind === "allow_always") return "Permission always allowed";
    if (kind === "reject_once") return "Permission denied";
    if (kind === "reject_always") return "Permission always denied";
    if (kind === null) {
      // The recorded label names no offered option: read the common words.
      const label = answeredLabel.trim().toLowerCase();
      if (label === "allow once" || label === "allow") return "Permission allowed once";
      if (label === "always allow") return "Permission always allowed";
      if (label === "deny" || label === "reject") return "Permission denied";
    }
    return `Permission · ${answeredLabel}`;
  }
</script>

<script lang="ts">
  /** A permission ask or a question, as the thread keeps it. While it waits, one still row in
   *  the accent (the composer above asks it); once settled, the row says how it ended and
   *  opens onto the record: the command a permission covered, or the answers given. */
  import ConversationItem from "./ConversationItem.svelte";
  import MessagePieces from "../MessagePieces.svelte";
  import { askDeadSentence, type TranscriptRow } from "../../../lib/conversation/transcript";
  import { readableConversationDetail } from "../../../lib/conversation/conversationDetail";

  type AskRow = Extract<TranscriptRow, { kind: "permission_ask" } | { kind: "user_input" }>;

  let {
    row,
    conversationId,
    activityUncertain = false,
    destinationName = undefined
  }: {
    row: AskRow;
    /** Where an answer's attachments are served from. */
    conversationId: string;
    /** The machine's activity is unknown: a waiting ring stands still and says so. */
    activityUncertain?: boolean;
    destinationName?: string;
  } = $props();

  let open = $state(false);

  const machine = $derived(destinationName ?? "the machine");
  const waiting = $derived(row.state === "live" && !row.answerFate);
  const isPermission = $derived(row.kind === "permission_ask");

  const preview = $derived.by(() => {
    if (row.kind === "permission_ask") return row.title;
    if (row.questions.length === 0) return null;
    return row.questions.length === 1 ? row.questions[0]!.question : `${row.questions.length} questions`;
  });

  const label = $derived.by(() => {
    if (waiting) return row.kind === "permission_ask" ? "Needs your permission" : "Needs your answer";
    if (row.kind === "permission_ask") {
      if (row.state === "dead") return "Permission expired";
      const answered = permissionAnswerLabel(row.options, row.answeredOptionLabel);
      return row.answeredByDangerousMode ? `${answered} by Dangerous mode` : answered;
    }
    if (row.state === "dead") return "Question expired";
    if (row.state === "failed") return "Question failed";
    return "Question answered";
  });

  /** How it ended, after the preview, only where the label alone would overstate it. */
  const ended = $derived.by(() => {
    if (waiting) return activityUncertain ? `Availability on ${machine} unknown` : null;
    if (row.answerFate === "saved") return "Not delivered yet";
    if (row.answerFate === "unconfirmed") return "Not confirmed";
    return null;
  });

  /** Today's full sentence for an answer that has not reached the machine, in the details. */
  const fateSentence = $derived(
    row.answerFate === "saved" ? `Answer saved at home; delivery to ${machine} is pending.`
      : row.answerFate === "unconfirmed" ? `Answer was saved; application on ${machine} is unconfirmed.`
      : null
  );

  /** Why it can no longer be answered, where that says more than "expired". */
  const deadSentence = $derived.by(() => {
    if (row.state !== "dead" || row.deadReason !== "no_ending_recorded") return null;
    const sentence = askDeadSentence(row.deadReason);
    return `${sentence[0]!.toUpperCase()}${sentence.slice(1)}.`;
  });

  const failure = $derived(row.kind === "user_input" && row.state === "failed"
    ? row.failureDetail ?? "The answer could not be delivered."
    : null);

  const command = $derived(row.kind === "permission_ask" ? readableConversationDetail(row.detail) : null);
  const answers = $derived(row.kind === "user_input" && row.state === "answered" ? row.answers : null);
  const words = $derived([deadSentence, failure, fateSentence].filter((line): line is string => line !== null));

  const opens = $derived(!waiting && (command !== null || answers !== null || words.length > 0));
</script>

{#snippet record()}
  {#if answers && row.kind === "user_input"}
    <div class="cv-item-words" data-conversation-user-input-answers>
      {#each row.questions as question (question.question_id)}
        {@const answer = answers[question.question_id]}
        <div class="cv-ask-answer">
          <span>{question.header || question.question}</span>{#if answer?.answers.length}<span> · {answer.answers.join(", ")}</span>{/if}
          {#if answer?.attachments?.length}<MessagePieces content={answer.attachments} {conversationId} />{/if}
        </div>
      {/each}
    </div>
  {/if}
  {#each words as line (line)}<div class="cv-item-words">{line}</div>{/each}
  {#if command}<pre data-conversation-ask-detail>{command}</pre>{/if}
{/snippet}

<ConversationItem
  icon={isPermission ? "shield" : "question"}
  status={waiting ? "waiting" : "done"}
  turning={!activityUncertain}
  {label}
  {preview}
  {ended}
  {open}
  onToggle={() => (open = !open)}
  details={opens ? record : undefined}
  eager
  copyText={command ? () => command ?? "" : undefined}
  data-conversation-row={row.kind}
  data-conversation-ask-state={row.kind === "permission_ask" ? row.state : undefined}
  data-conversation-user-input-state={row.kind === "user_input" ? row.state : undefined}
/>

<style>
  .cv-ask-answer + .cv-ask-answer { margin-top: var(--cv-s1); }
</style>
