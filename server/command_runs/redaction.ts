/**
 * A command can print a credential value that it read, and its output becomes a proposal body.
 * Machine code keeps each value that it passed to a run, in memory only, and replaces it with
 * `[redacted:NAME]` in the run's output and log before either is written.
 */

/** The values that one run has read, by the name it read them under. */
export class RunSecrets {
  /** Longest first, so a value that contains another is replaced whole. */
  private values: { readonly bytes: Buffer; readonly marker: Buffer }[] = [];
  add(name: string, value: string): void {
    const bytes = Buffer.from(value);
    if (bytes.length === 0 || this.values.some((known) => known.bytes.equals(bytes))) return;
    this.values = [...this.values, { bytes, marker: Buffer.from(`[redacted:${name}]`) }].sort(
      (left, right) => right.bytes.length - left.bytes.length,
    );
  }
  /** The longest value, in bytes. A stream holds back one byte less than this. */
  longest(): number {
    return this.values[0]?.bytes.length ?? 0;
  }
  redact(text: Buffer): Buffer {
    for (const { bytes, marker } of this.values) {
      let at = text.indexOf(bytes);
      if (at < 0) continue;
      const parts: Buffer[] = [];
      let from = 0;
      while (at >= 0) {
        parts.push(text.subarray(from, at), marker);
        from = at + bytes.length;
        at = text.indexOf(bytes, from);
      }
      parts.push(text.subarray(from));
      text = Buffer.concat(parts);
    }
    return text;
  }
}

/**
 * One output stream of a run. A value can arrive split across two chunks, so the stream holds
 * back the last bytes that could still be the start of one, until more output or the end.
 */
export class RedactedStream {
  private held = Buffer.alloc(0);
  private readonly secrets: RunSecrets;
  private readonly sink: (chunk: Buffer) => void;
  constructor(secrets: RunSecrets, sink: (chunk: Buffer) => void) {
    this.secrets = secrets;
    this.sink = sink;
  }
  write(chunk: Buffer): void {
    const text = this.secrets.redact(Buffer.concat([this.held, chunk]));
    const kept = Math.min(text.length, Math.max(0, this.secrets.longest() - 1));
    this.held = Buffer.from(text.subarray(text.length - kept));
    if (text.length > kept) this.sink(text.subarray(0, text.length - kept));
  }
  end(): void {
    const rest = this.secrets.redact(this.held);
    this.held = Buffer.alloc(0);
    if (rest.length > 0) this.sink(rest);
  }
}
