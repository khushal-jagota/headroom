<script lang="ts">
  /** The composer (Composer.svelte) for a draft that is not a conversation message: a Review
   *  reply, the Chief box on Review, a proposal note, an ask's own answer.
   *
   * It draws nothing of its own. It keeps the draft's files in the shared upload drafts under
   * `draftKey`, so a reply keeps its uploads when its card is drawn again, and starts each
   * upload as a file arrives. The caller owns the words and what a send does. */
  import { untrack } from "svelte";
  import Composer from "./Composer.svelte";
  import { attachmentByteLabel, type ComposerAttachment } from "./composer/attachments";
  import { videoUploadAdapter } from "../../lib/conversation/videoUploads/adapter";
  import { attachmentTransfersFor, openAttachmentDraft, liveAttachmentDrafts, publishAttachmentDraft } from "../../lib/conversation/videoUploads/uploads";
  import type { PendingAttachment, UploadDestination } from "../../lib/conversation/videoUploads/contracts";
  import type { PendingConversationFile } from "../../lib/conversation/pendingFiles";
  import { releasePendingImages, type PendingConversationImage } from "../../lib/conversation/pendingImages";
  import type { VoiceCaptureState } from "../../lib/conversation/voiceCapture";

  type Attributes = Record<string, string | boolean | undefined>;

  let {
    value = $bindable(""),
    input = $bindable(null),
    placeholder,
    label,
    disabled = false,
    sentText = null,
    sentAttachmentNames = [],
    held = null,
    inputAttributes = {},
    onkeydown,
    onsubmit,
    draftKey,
    uploadDestination,
    uploads = $bindable([]),
    images = $bindable([]),
    files = $bindable([]),
    intakeBusy = $bindable(false),
    onError,
    attachmentUnavailable,
    attachmentDisabled = false,
    voice,
    send
  }: {
    value?: string;
    input?: HTMLTextAreaElement | null;
    placeholder: string;
    label?: string;
    disabled?: boolean;
    /** The words on their way, greyed until the send answers. */
    sentText?: string | null;
    sentAttachmentNames?: readonly string[];
    held?: { box: number; input: number } | null;
    inputAttributes?: Attributes;
    onkeydown?: (event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => void;
    /** Enter. Without it Enter adds nothing and sends nothing; Shift+Enter adds a line. */
    onsubmit?: () => void;
    draftKey?: string;
    uploadDestination: UploadDestination;
    uploads?: PendingAttachment[];
    images?: PendingConversationImage[];
    files?: PendingConversationFile[];
    /** A send or decision waits until the files are read. */
    intakeBusy?: boolean;
    onError?: (error: unknown) => void;
    /** Only an exact backend restriction removes the +, with this reason under the box. */
    attachmentUnavailable?: string;
    /** A caller can suspend file intake while keeping the words usable. */
    attachmentDisabled?: boolean;
    voice?: {
      state: VoiceCaptureState;
      available: boolean;
      start: () => void;
      cancel: () => void;
      stop: () => void;
      retry: () => void;
    };
    send?: {
      label: string;
      title?: string;
      ready: boolean;
      sending?: boolean;
      result?: "sent" | "failed" | "unsure";
      disabled?: boolean;
      /** The send goes even while files are still being read; it waits for them itself. */
      allowWhileIntake?: boolean;
      attributes?: Attributes;
      onclick: () => void;
    };
  } = $props();

  let intakeError = $state("");
  const localKey = $props.id();
  let registryKey = $derived(draftKey ?? localKey);
  $effect(() => {
    const key = registryKey;
    const shared = liveAttachmentDrafts.get(key);
    untrack(() => {
      uploads = shared ?? openAttachmentDraft(key, uploads);
      const transfers = attachmentTransfersFor(key, videoUploadAdapter);
      for (const attachment of uploads) if (attachment.phase === "validating" && attachment.uploadId) void transfers.validate(attachment);
    });
  });
  $effect(() => { intakeBusy = uploads.some((attachment) => attachment.phase !== "ready"); });

  let attachments = $derived<ComposerAttachment[]>([
    ...images.map((value) => ({ kind: "image" as const, value })),
    ...files.map((value) => ({ kind: "file" as const, value })),
    ...uploads.map((value) => ({ kind: "video" as const, value }))
  ]);

  function intake(chosen: readonly File[]): void {
    if (chosen.length === 0 || disabled || attachmentDisabled || attachmentUnavailable) return;
    intakeError = "";
    onError?.(null);
    const key = registryKey;
    const transfers = attachmentTransfersFor(key, videoUploadAdapter);
    for (const file of chosen) {
      try {
        const current = liveAttachmentDrafts.get(key) ?? uploads;
        let attachment = $state(transfers.create(file, Math.max(0, ...current.map((entry) => entry.id)) + 1, uploadDestination));
        const replaced = current.filter((entry) => (entry.phase === "interrupted" || (entry.phase === "failed" && !entry.file)) && entry.fileName === file.name);
        for (const previous of replaced) transfers.remove(previous);
        const replacement = current.filter((entry) => !replaced.includes(entry));
        publishAttachmentDraft(key, [...replacement, attachment]);
        void transfers.start(attachment);
        void transfers.measure(attachment);
      } catch (problem) {
        intakeError = problem instanceof Error ? problem.message : "The attachment could not be read.";
        onError?.(problem);
      }
    }
  }

  function remove(attachment: ComposerAttachment): void {
    if (attachment.kind === "image") {
      images = images.filter((image) => image.id !== attachment.value.id);
      releasePendingImages([attachment.value]);
    } else if (attachment.kind === "file") {
      files = files.filter((file) => file.id !== attachment.value.id);
    } else {
      attachmentTransfersFor(registryKey, videoUploadAdapter).remove(attachment.value);
      publishAttachmentDraft(registryKey, uploads.filter((entry) => entry !== attachment.value));
    }
  }
  /** The send round, unavailable while files are read unless it waits for them itself. */
  let sendRound = $derived.by(() => {
    if (!send) return undefined;
    const { allowWhileIntake, ...round } = send;
    return { ...round, disabled: round.disabled || (intakeBusy && !allowWhileIntake) };
  });
  function uploadProgress(attachment: PendingAttachment): string {
    return attachment.phase === "uploading" ? `Uploading ${Math.floor(attachment.receivedBytes / Math.max(1, attachment.byteCount) * 100)}%`
      : attachment.phase === "validating" ? "Checking file…" : attachment.phase === "ready" ? attachmentByteLabel(attachment.byteCount)
      : attachment.error || "Select the file again.";
  }
</script>

<Composer
  bind:text={value}
  bind:input
  {placeholder}
  {label}
  {inputAttributes}
  boxAttributes={{ "data-composer-draft": "" }}
  {disabled}
  {sentText}
  {sentAttachmentNames}
  {held}
  {attachments}
  attachmentProgress={uploadProgress}
  attachmentsDisabled={attachmentDisabled}
  addHidden={Boolean(attachmentUnavailable)}
  onFiles={intake}
  onRemoveAttachment={remove}
  onRetryAttachment={(attachment) => void attachmentTransfersFor(registryKey, videoUploadAdapter).start(attachment)}
  {voice}
  send={sendRound}
  {onsubmit}
  submitBlocked={intakeBusy && !send?.allowWhileIntake}
  {onkeydown}
/>
{#if intakeError}<p class="composer-attachment-note is-error" role="alert" data-composer-attachment-error>{intakeError}</p>{/if}
{#if attachmentUnavailable}<p class="composer-attachment-note" data-composer-attachment-unavailable>{attachmentUnavailable}</p>{/if}

<style>
  .composer-attachment-note { margin: var(--space-1) 0 0; font-size: var(--type-sm); color: var(--tone-secondary); }
  .composer-attachment-note.is-error { color: var(--text-danger, inherit); }
</style>
