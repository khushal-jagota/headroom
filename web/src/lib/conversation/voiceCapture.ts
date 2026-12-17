import { clientFetch } from "../clientIdentity";
/** Speaking into the composer, from the first tap to the words landing in the draft.
 *
 * The whole voice flow is one small machine with four resting places — idle, recording,
 * transcribing, failed — and this module is that machine, framework-free so it can be
 * driven in tests. The Svelte composer only draws whatever state it is told and forwards
 * taps back in; the browser machinery (getUserMedia, MediaRecorder, the wake lock, the
 * interval, the fetch) all arrives through injectable dependencies with real defaults.
 *
 * Nothing spoken is ever lost silently: a failed transcription keeps the browser Blob,
 * retry uploads it again, and only an explicit cancel throws it away.
 */

import { mutationHeaders } from "../releaseMonitor";
import { VOICE_TRANSCRIPTION_LIMIT_MS } from "../requestLimit/config";
import { CONVERSATION_BASE } from "./wire";

export type VoiceCaptureState =
  | { phase: "idle"; startError?: "denied" | "unavailable" }
  /** `levels` is how loud the microphone has been, newest last, each 0..1, while a meter is
   *  listening; absent where the browser cannot measure. */
  | { phase: "recording"; elapsedMs: number; levels?: readonly number[] }
  | { phase: "transcribing"; keptMs: number }
  | { phase: "failed"; keptMs: number };

export type VoiceTranscriptionBody = { audio: string; media_type: string };

export type VoiceTranscriptionResult = {
  transcript: string;
};

/** A transcription request that the server refused. */
export class VoiceTranscriptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceTranscriptionError";
  }
}

export async function postVoiceTranscription(
  body: VoiceTranscriptionBody,
  signal?: AbortSignal
): Promise<VoiceTranscriptionResult> {
  const headers = await mutationHeaders({ "Content-Type": "application/json" });
  let response: Response;
  let raw: string;
  try {
    response = await clientFetch(
      `${CONVERSATION_BASE}/voice-transcriptions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal
      },
      VOICE_TRANSCRIPTION_LIMIT_MS
    );
    raw = await response.text();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new VoiceTranscriptionError("The server could not be reached.");
  }
  if (response.ok) {
    try {
      const parsed = JSON.parse(raw) as { transcript?: unknown };
      return {
        transcript: typeof parsed.transcript === "string" ? parsed.transcript : ""
      };
    } catch {
      throw new VoiceTranscriptionError("The server sent something that is not JSON.");
    }
  }
  throw failureFrom(raw, response.status);
}

function failureFrom(raw: string, status: number): VoiceTranscriptionError {
  let message = `The server answered ${status}.`;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "detail" in parsed) {
      const detail = (parsed as { detail: unknown }).detail;
      if (typeof detail === "string" && detail !== "") message = detail;
    }
  } catch {
    // Not JSON. The status is all the server said.
  }
  return new VoiceTranscriptionError(message);
}

/** m:ss, the way a person reads a short recording's length. */
export function formatVoiceTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

/** Whether this browser can record voice at all. */
export function voiceCaptureSupported(): boolean {
  return (
    typeof MediaRecorder !== "undefined"
    && typeof navigator !== "undefined"
    && typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

export function voiceCaptureAvailable(
  supported: boolean,
  transcriptAccepted: boolean
): boolean {
  return supported && transcriptAccepted;
}

// --- the injectable browser edges -----------------------------------------------------------

export type VoiceRecorderLike = {
  mimeType?: string;
  start: () => void;
  stop: () => void;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
};

export type VoiceStreamLike = {
  getTracks: () => { stop: () => void }[];
};

export type VoiceCaptureDeps = {
  getStream: () => Promise<VoiceStreamLike>;
  makeRecorder: (stream: VoiceStreamLike) => VoiceRecorderLike;
  transcribe: (
    body: VoiceTranscriptionBody,
    signal: AbortSignal
  ) => Promise<VoiceTranscriptionResult>;
  now: () => number;
  /** Start the elapsed-time ticker; returns the stop. */
  startTicker: (tick: () => void) => () => void;
  /** Hold a screen wake lock; returns the release. */
  acquireWakeLock: () => () => void;
  /** Listen to how loud the open stream is, for the recording's level bars. Null when
   *  this browser cannot measure; recording works the same without it. */
  openMeter: (stream: VoiceStreamLike) => VoiceLevelMeter | null;
};

export type VoiceLevelMeter = {
  /** The loudness right now, 0..1. */
  read: () => number;
  close: () => void;
};

/** How many recent levels a recording keeps for its bars. */
export const VOICE_LEVEL_HISTORY = 32;

/** The microphone's loudness from the browser's own analyser: the RMS of one window of
 *  samples, lifted so ordinary speech fills most of a bar. Best-effort: anything the
 *  browser refuses leaves the recording without bars. */
function defaultOpenMeter(stream: VoiceStreamLike): VoiceLevelMeter | null {
  const Context = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (typeof Context !== "function") return null;
  let context: AudioContext | null = null;
  try {
    context = new Context();
    const source = context.createMediaStreamSource(stream as unknown as MediaStream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    void context.resume?.().catch(() => {});
    const samples = new Uint8Array(analyser.fftSize);
    const opened = context;
    return {
      read: () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          const centred = (sample - 128) / 128;
          sum += centred * centred;
        }
        return Math.min(1, Math.sqrt(sum / samples.length) * 4);
      },
      close: () => {
        source.disconnect();
        void opened.close().catch(() => {});
      }
    };
  } catch {
    void context?.close().catch(() => {});
    return null;
  }
}

function defaultMakeRecorder(stream: VoiceStreamLike): VoiceRecorderLike {
  const webmSupported =
    typeof MediaRecorder.isTypeSupported === "function"
    && MediaRecorder.isTypeSupported("audio/webm");
  return new MediaRecorder(
    stream as unknown as MediaStream,
    webmSupported ? { mimeType: "audio/webm" } : undefined
  ) as unknown as VoiceRecorderLike;
}

/** The screen stays awake while someone is speaking to it. Best-effort: a browser without
 *  the lock records fine, and losing the lock to a tab switch re-asks on return. */
function defaultAcquireWakeLock(): () => void {
  let released = false;
  let sentinel: { release?: () => Promise<void> } | null = null;
  const ask = (): void => {
    navigator.wakeLock
      ?.request("screen")
      .then((lock) => {
        if (released) void lock.release?.();
        else sentinel = lock;
      })
      .catch(() => {});
  };
  const onVisibility = (): void => {
    if (document.visibilityState === "visible" && !released) ask();
  };
  ask();
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    released = true;
    document.removeEventListener("visibilitychange", onVisibility);
    void sentinel?.release?.()?.catch(() => {});
  };
}

function defaultDeps(): VoiceCaptureDeps {
  return {
    getStream: () => navigator.mediaDevices.getUserMedia({ audio: true }),
    makeRecorder: defaultMakeRecorder,
    transcribe: (body, signal) => postVoiceTranscription(body, signal),
    now: () => Date.now(),
    // Fast enough for the level bars to move with the voice; the clock only shows seconds.
    startTicker: (tick) => {
      const timer = setInterval(tick, 100);
      return () => clearInterval(timer);
    },
    acquireWakeLock: defaultAcquireWakeLock,
    openMeter: defaultOpenMeter
  };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let at = 0; at < bytes.length; at += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  }
  return btoa(binary);
}

// --- the machine ----------------------------------------------------------------------------

export type VoiceCapture = {
  state: () => VoiceCaptureState;
  /** Ask for the microphone and start recording. A refusal (no permission, no device)
   *  leaves the machine idle. */
  startRecording: () => Promise<void>;
  /** Stop recording and hand what was said to the transcriber. */
  stopRecording: () => void;
  /** Whatever is underway, undone: recording discarded, transcription aborted, a kept
   *  failure thrown away. Always lands on idle. */
  cancel: () => void;
  /** From a failure, run the transcription again from what is kept. */
  retry: () => void;
  dispose: () => void;
};

export function createVoiceCapture(
  options: {
    onState: (state: VoiceCaptureState) => void;
    /** The transcript, trimmed, after a transcription lands — "" when the recording came
     *  back as nothing, which the caller treats as a no-op. */
    onTranscript: (transcript: string) => void;
  },
  overrides: Partial<VoiceCaptureDeps> = {}
): VoiceCapture {
  const deps: VoiceCaptureDeps = { ...defaultDeps(), ...overrides };
  let state: VoiceCaptureState = { phase: "idle" };
  let stream: VoiceStreamLike | null = null;
  let recorder: VoiceRecorderLike | null = null;
  let chunks: Blob[] = [];
  let startedAt = 0;
  let recordingCancelled = false;
  let stopTicker: (() => void) | null = null;
  let meter: VoiceLevelMeter | null = null;
  let levels: number[] = [];
  let releaseWakeLock: (() => void) | null = null;
  let kept: {
    blob: Blob;
    mediaType: string;
    keptMs: number;
  } | null = null;
  let abort: AbortController | null = null;

  function setState(next: VoiceCaptureState): void {
    state = next;
    options.onState(next);
  }

  function stopTracks(): void {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
  }

  function endRecordingMachinery(): void {
    stopTicker?.();
    stopTicker = null;
    meter?.close();
    meter = null;
    levels = [];
    releaseWakeLock?.();
    releaseWakeLock = null;
  }

  async function startRecording(): Promise<void> {
    if (state.phase !== "idle") return;
    let opened: VoiceStreamLike;
    try {
      opened = await deps.getStream();
    } catch (error) {
      if (state.phase === "idle") {
        const denied = error instanceof DOMException && error.name === "NotAllowedError";
        setState({ phase: "idle", startError: denied ? "denied" : "unavailable" });
      }
      return;
    }
    if (state.phase !== "idle") {
      for (const track of opened.getTracks()) track.stop();
      return;
    }
    stream = opened;
    chunks = [];
    recordingCancelled = false;
    try {
      recorder = deps.makeRecorder(opened);
      recorder.ondataavailable = (event) => {
        if (event.data) chunks.push(event.data);
      };
      recorder.onstop = () => onRecorderStopped();
      recorder.start();
    } catch {
      stopTracks();
      recorder = null;
      setState({ phase: "idle", startError: "unavailable" });
      return;
    }
    startedAt = deps.now();
    meter = deps.openMeter(opened);
    levels = [];
    setState(meter === null
      ? { phase: "recording", elapsedMs: 0 }
      : { phase: "recording", elapsedMs: 0, levels: [] });
    releaseWakeLock = deps.acquireWakeLock();
    stopTicker = deps.startTicker(() => {
      if (state.phase !== "recording") return;
      const elapsedMs = deps.now() - startedAt;
      if (meter === null) {
        setState({ phase: "recording", elapsedMs });
        return;
      }
      levels = [...levels, meter.read()].slice(-VOICE_LEVEL_HISTORY);
      setState({ phase: "recording", elapsedMs, levels });
    });
  }

  function stopRecording(): void {
    if (state.phase !== "recording" || recorder === null) return;
    const keptMs = deps.now() - startedAt;
    endRecordingMachinery();
    recordingCancelled = false;
    setState({ phase: "transcribing", keptMs });
    recorder.stop();
  }

  function onRecorderStopped(): void {
    stopTracks();
    const taken = chunks;
    chunks = [];
    recorder = null;
    if (recordingCancelled) return;
    if (state.phase !== "transcribing") return;
    const mediaType = taken[0]?.type || "audio/webm";
    kept = {
      blob: new Blob(taken, { type: mediaType }),
      mediaType,
      keptMs: state.keptMs
    };
    void transcribeKept();
  }

  async function transcribeKept(): Promise<void> {
    const holding = kept;
    if (holding === null) {
      kept = null;
      setState({ phase: "idle" });
      return;
    }
    if (state.phase !== "transcribing") {
      setState({ phase: "transcribing", keptMs: holding.keptMs });
    }
    const controller = new AbortController();
    abort = controller;
    try {
      const body = {
        audio: await blobToBase64(holding.blob),
        media_type: holding.mediaType
      };
      const answer = await deps.transcribe(body, controller.signal);
      if (controller.signal.aborted) return;
      abort = null;
      kept = null;
      setState({ phase: "idle" });
      options.onTranscript(answer.transcript.trim());
    } catch (error) {
      if (controller.signal.aborted) return;
      abort = null;
      setState({ phase: "failed", keptMs: holding.keptMs });
    }
  }

  function cancel(): void {
    if (state.phase === "recording") {
      recordingCancelled = true;
      endRecordingMachinery();
      recorder?.stop();
      stopTracks();
      setState({ phase: "idle" });
      return;
    }
    if (state.phase === "transcribing") {
      abort?.abort();
      abort = null;
      recordingCancelled = true; // a still-flushing recorder must not restart the flow
      kept = null;
      setState({ phase: "idle" });
      return;
    }
    if (state.phase === "failed") {
      kept = null;
      setState({ phase: "idle" });
    }
  }

  function retry(): void {
    if (state.phase !== "failed" || kept === null) return;
    setState({ phase: "transcribing", keptMs: kept.keptMs });
    void transcribeKept();
  }

  return {
    state: () => state,
    startRecording,
    stopRecording,
    cancel,
    retry,
    dispose: () => {
      cancel();
      endRecordingMachinery();
      stopTracks();
    }
  };
}
