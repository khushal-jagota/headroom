/**
 * A command can print a credential value that it read, and its output becomes a proposal body.
 * Machine code keeps each value that it passed to a run, in memory only, and replaces it with
 * `[redacted:NAME]` in the run's output and log before either is written. Only exact bytes match:
 * a value that the command encodes, such as in base64, is not found.
 */

interface Secret {
  readonly name: string;
  readonly bytes: Buffer;
}
/** A masked byte range and the name its marker shows. */
interface Masked {
  start: number;
  end: number;
  name: string;
}

/** The values that one run has read, by the name it read them under. */
export class RunSecrets {
  private values: Secret[] = [];
  add(name: string, value: string): void {
    const bytes = Buffer.from(value);
    if (bytes.length === 0 || this.values.some((known) => known.bytes.equals(bytes))) return;
    this.values = [...this.values, { name, bytes }];
  }
  /** The longest value, in bytes. */
  longest(): number {
    return Math.max(0, ...this.values.map((value) => value.bytes.length));
  }
  /**
   * Every byte range of `text` that is part of a value, merged, so overlapping or nested values
   * are masked whole. With `partial_tail`, the end of `text` that starts a value is masked too.
   */
  masked(text: Buffer, partial_tail: boolean): Masked[] {
    const found: Masked[] = [];
    for (const { name, bytes } of this.values) {
      for (let at = text.indexOf(bytes); at >= 0; at = text.indexOf(bytes, at + 1))
        found.push({ start: at, end: at + bytes.length, name });
      if (partial_tail)
        for (let length = Math.min(bytes.length - 1, text.length); length > 0; length--)
          if (text.subarray(text.length - length).equals(bytes.subarray(0, length))) {
            found.push({ start: text.length - length, end: text.length, name });
            break;
          }
    }
    found.sort((left, right) => left.start - right.start || right.end - left.end);
    const merged: Masked[] = [];
    for (const range of found) {
      const last = merged.at(-1);
      if (last !== undefined && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    return merged;
  }
}

/**
 * One output stream of a run. It holds back raw bytes that could still be part of a value, and
 * masks only what it lets out, so a value split across chunks is still found whole.
 */
export class RedactedStream {
  private held = Buffer.alloc(0);
  private ended = false;
  private readonly secrets: RunSecrets;
  private readonly sink: (chunk: Buffer) => void;
  constructor(secrets: RunSecrets, sink: (chunk: Buffer) => void) {
    this.secrets = secrets;
    this.sink = sink;
  }
  write(chunk: Buffer): void {
    // Output that arrives after the end has no file to go to.
    if (this.ended) return;
    const text = Buffer.concat([this.held, chunk]);
    const masked = this.secrets.masked(text, false);
    // A value that starts at or after `cut` can still be incomplete, so those bytes wait.
    let cut = Math.max(0, text.length - Math.max(0, this.secrets.longest() - 1));
    for (const range of masked) if (range.start < cut && range.end > cut) cut = range.start;
    this.emit(text, cut, masked);
    this.held = Buffer.from(text.subarray(cut));
  }
  end(): void {
    if (this.ended) return;
    this.ended = true;
    // A command stopped while it printed a value leaves its start here. That is masked too.
    this.emit(this.held, this.held.length, this.secrets.masked(this.held, true));
    this.held = Buffer.alloc(0);
  }
  private emit(text: Buffer, cut: number, masked: readonly Masked[]): void {
    if (cut === 0) return;
    const parts: Buffer[] = [];
    let from = 0;
    for (const range of masked) {
      if (range.start >= cut) break;
      parts.push(text.subarray(from, range.start), Buffer.from(`[redacted:${range.name}]`));
      from = range.end;
    }
    parts.push(text.subarray(from, cut));
    this.sink(Buffer.concat(parts));
  }
}
