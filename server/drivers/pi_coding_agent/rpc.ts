import type { OwnedProcess } from '../../lifecycle/owned_processes.ts';
import { Deferred } from '../../core/deferred.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import {
  CONTROL_REQUEST_TIMEOUT_SECONDS,
  STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS,
  CHILD_OUTPUT_LINE_LIMIT_BYTES,
} from '../acp/configuration.ts';

export interface PiModel {
  provider: string;
  id: string;
  name: string;
}
interface Replies {
  get_state: { model?: PiModel; sessionFile?: string; sessionId: string };
  get_available_models: { models: PiModel[] };
  set_model: PiModel;
  prompt: { disposition: string };
  abort: void;
}
export type PiEvent =
  | { type: 'message_update'; assistantMessageEvent: { type: string; delta: string } }
  | {
      type: 'message_end';
      message: {
        role: string;
        stopReason: string;
        errorMessage?: string;
        content: { type: string; text: string }[];
      };
    }
  | { type: 'tool_execution_start'; toolName: string; toolCallId: string }
  | { type: 'tool_execution_end'; toolCallId: string; isError: boolean }
  | { type: 'agent_settled'; aborted: boolean };
export class PiRefusal extends Error {}

export class PiRpc {
  private sequence = 0;
  private readonly pending = new Map<string, Deferred<unknown>>();
  private failure?: Error;
  private stderr = '';
  private readonly owned: OwnedProcess;
  constructor(
    owned: OwnedProcess,
    event: (value: PiEvent) => void,
    closed: (error: Error) => void,
  ) {
    this.owned = owned;
    const fail = (error: Error) => {
      if (this.failure) return;
      this.failure = error;
      for (const reply of this.pending.values()) reply.reject(error);
      closed(error);
    };
    owned.child.stderr.setEncoding('utf8').on('data', (text: string) => {
      this.stderr = (this.stderr + text).slice(-STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS);
    });
    void owned.output_failed.then(fail);
    void this.read(event).catch(fail);
  }

  // Pi uses LF only. Unicode separators are legal within a JSON string.
  private async read(event: (value: PiEvent) => void) {
    let partial = '';
    for await (const chunk of this.owned.child.stdout.setEncoding('utf8')) {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop()!;
      if (partial.length > CHILD_OUTPUT_LINE_LIMIT_BYTES)
        throw new Error('Pi RPC record too large');
      for (const line of lines) {
        if (!line.trim()) continue;
        const value = JSON.parse(line);
        if (value.type === 'response') {
          const reply = this.pending.get(value.id);
          if (value.success) reply?.resolve(value.data);
          else reply?.reject(new PiRefusal(value.error));
        } else if (value.type === 'extension_ui_request') {
          if (['select', 'input', 'editor', 'confirm'].includes(value.method))
            this.write({ type: 'extension_ui_response', id: value.id, cancelled: true });
        } else event(value);
      }
    }
    throw new Error('Pi RPC closed. ' + this.stderr.trim());
  }

  private write(record: object) {
    if (this.failure) throw this.failure;
    this.owned.child.stdin.write(JSON.stringify(record) + '\n');
  }

  async request<K extends keyof Replies>(
    type: K,
    fields: object = {},
    signal?: AbortSignal,
  ): Promise<Replies[K]> {
    signal?.throwIfAborted();
    const id = String(++this.sequence);
    const reply = new Deferred<unknown>();
    this.pending.set(id, reply);
    try {
      this.write({ type, id, ...fields });
      const result = await observe_promise(
        reply.promise,
        signal ?? CONTROL_REQUEST_TIMEOUT_SECONDS * 1000,
      );
      if (!result.completed) throw new Error(`Pi did not answer ${type}.`);
      return result.value as Replies[K];
    } finally {
      this.pending.delete(id);
    }
  }
}
