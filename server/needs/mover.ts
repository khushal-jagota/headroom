/**
 * The mover: the one loop that carries out open needs.
 *
 * Needs say what must happen. The mover decides when: it takes open needs whose outside
 * conditions hold and hands them to delivery. A commit wakes it through the change signal, and a
 * slow timer backs that up. It writes need state only through `needs/data.ts`, and the recipient
 * ledger settles what it sent in the ledger's own write.
 *
 * Steps: each open step opener whose Ticket is ready starts, one per Ticket at a time, taking
 * machines in turn. A step never waits behind a running turn: the turn's end wakes the mover.
 * A change that stops a live turn leaves a `stopping` step need: the mover interrupts that turn,
 * and the next opener waits until it has stopped.
 *
 * Memory notices: each open memory notice steers into its Ticket's conversation, as that Ticket's
 * one task at a time.
 *
 * Notices: every open notice for one recipient goes in one message, under one submission id. A
 * start that admission refuses returns the notices to open, and the next pass offers them again.
 */
import type { Database } from '../core/database/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { Principal } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import {
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
} from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import {
  ConversationStartAborted,
  conversation_operation_scope,
  observe_conversation_operation,
} from '../runtime/abort.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { read_manager } from '../managers/data.ts';
import { manager_lifecycle_lock } from '../managers/service.ts';
import { CHIEF_SETTINGS_KEY } from '../worker_settings/service.ts';
import { automatic_ticket_admitted } from '../runtime/automatic_work.ts';
import * as tickets_data from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import * as worker_step_readiness from '../runtime/worker_step_readiness.ts';
import {
  start_ready_worker_step,
  tell_a_worker_it_lost_its_memory,
  type WorkerStepStartOptions,
} from '../runtime/worker_step_start.ts';
import {
  is_command_stage,
  start_ready_command_step,
  type CommandRunTransport,
} from '../runtime/command_step_start.ts';
import { read_command_run } from '../command_runs/home.ts';
import { NOTICE_SUBMISSION_PREFIX } from './contracts.ts';
import * as needs from './data.ts';

export const NOTICE_SENDER_LABEL = 'Panels';

export interface MoverOptions {
  database: Database;
  clock: Clock;
  conversation_system: ConversationSystem;
  /** The lifecycle owner must fence this callback before it releases the database. */
  assert_database_owned: () => void;
  workspace_context: {
    automatic_tickets_created_after?: number;
    db_path: string;
    workspace_root: string | null;
  };
  /** Worker steps, when this mover starts them. Without it the mover sends notices only. */
  steps?:
    | (Omit<WorkerStepStartOptions, 'signal' | 'automatic_tickets_created_after'> & {
        /** Carries command stages to their machines. Without it a command stage never starts. */
        command_runs?: CommandRunTransport | null;
      })
    | null;
  /** True holds every pass back, as an update in progress does. */
  before_poll?: () => boolean;
}

/** A database view that refuses work once the lifecycle owner released the database. */
function owned_database(database: Database, assert_owned: () => void): Database {
  return {
    read: (work) => {
      assert_owned();
      return database.read(work);
    },
    write: (work, options) => {
      assert_owned();
      return database.write(work, options);
    },
    close: () => {
      throw new Error('the mover does not own database closure');
    },
  };
}

const recipient_key = (recipient: Principal) => `${recipient.kind}:${recipient.id}`;

/** Where one notice submission goes: a Ticket's Worker, a Manager or the Chief. */
interface NoticeRoute {
  /** The conversation link lock that every send to this recipient takes. */
  readonly lock: string;
  readonly machine_id: string;
  readonly work_class: 'supervisor' | 'worker';
  readonly current: () => string | null;
  readonly send: (current: string | null) => Promise<conversation_start.DeliveredMessage>;
}

/**
 * Send one notice submission. Fates that delivery settles in its ledger reach the needs from
 * there. The mover settles only what never reached the ledger: a refused start, and a recipient
 * that is gone or cannot be resolved.
 */
async function deliver_notices(
  submission: needs.NoticeSubmission,
  options: MoverOptions & { signal: AbortSignal },
): Promise<boolean> {
  const { conversation_system, clock, signal } = options;
  const database = owned_database(options.database, options.assert_database_owned);
  const now = () => clock.nowUnix();
  const give_back = (retry_after = false) =>
    database.write(
      (tx) => needs.return_submission(tx, submission.submission_id, now(), { retry_after }),
      { changeSignal: 'silent' },
    );
  const check = () => {
    if (signal.aborted) throw new ConversationStartAborted();
    options.assert_database_owned();
  };
  conversation_start.configure_conversation_start(database, {
    ...options.workspace_context,
    execution_refusal: (sql, ticket) =>
      conversation_start.configured_ticket_execution_refusal(database, sql, ticket),
  });
  const recipient = submission.recipient;
  const content = text_message_content(submission.message);
  const common = {
    sender_label: NOTICE_SENDER_LABEL,
    mode: 'steer' as const,
    signal,
    sender_message_id: submission.submission_id,
  };
  let route: NoticeRoute;
  try {
    if (recipient.kind === 'ticket') {
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, recipient.id));
      route = {
        lock: `ticket:${recipient.id}`,
        machine_id: ticket.machine_id,
        work_class: 'worker',
        current: () =>
          database.read((sql) => tickets_data.read_ticket(sql, recipient.id)).conversation_id,
        send: (current) =>
          conversation_start.send_to_ticket_conversation(
            conversation_system,
            database,
            recipient.id,
            content,
            {
              ...common,
              conversation_id: current,
              created_conversation_id: conversation_start.new_conversation_id(),
              now: now(),
            },
          ),
      };
    } else {
      let agent_key: string;
      let resolved: ReturnType<typeof conversation_start.agent_resolve>;
      if (recipient.kind === 'manager') {
        const item = database.read((sql) => read_manager(sql, recipient.id).item);
        agent_key = item.manager_agent_key;
        resolved = conversation_start.manager_resolve(database, item);
      } else {
        agent_key = CHIEF_SETTINGS_KEY;
        resolved = conversation_start.agent_resolve(database);
      }
      const required_manager_id = recipient.kind === 'manager' ? recipient.id : null;
      route = {
        lock: `agent:${agent_key}`,
        machine_id: resolved.machine_id,
        work_class: 'supervisor',
        current: () => conversation_start.read_agent_conversation(database, agent_key),
        send: (current) =>
          conversation_start.send_to_agent_conversation(
            conversation_system,
            database,
            agent_key,
            content,
            resolved,
            {
              ...common,
              conversation_id: current,
              created_conversation_id: conversation_start.new_conversation_id(),
              required_manager_id,
            },
          ),
      };
    }
  } catch (error) {
    // A recipient that is gone cannot hear the notice. Its notices finish.
    if (error instanceof PlannerError && error.code === 'not_found') {
      database.write((tx) =>
        needs.settle_submission(tx, submission.submission_id, 'delivered', now()),
      );
      return false;
    }
    // Saved settings name a backend this build lacks. The notices wait for a new choice.
    if (error instanceof PlannerError && error.message === 'unknown agent backend') {
      give_back(true);
      return false;
    }
    give_back();
    throw error;
  }
  const starts = conversation_system.start_admission;
  let admitted_start = false;
  let offered = false;
  return observe_conversation_operation(
    () =>
      conversation_start.conversation_link_lock(route.lock).run(async () => {
        check();
        const current = route.current();
        if (starts !== undefined) {
          const destination =
            current === null
              ? route.machine_id
              : (database.read((sql) => conversation_machine_id(sql, current)) ?? route.machine_id);
          const request = {
            identity: submission.submission_id,
            work_class: route.work_class,
            destination,
          };
          const running =
            current !== null &&
            (await observe_conversation_operation(
              () => conversation_system.is_running(current),
              signal,
            ));
          check();
          if (running) starts.register_queued(request);
          else if (!starts.try_start(request)) {
            give_back();
            return false;
          }
          admitted_start = true;
        }
        let delivered: conversation_start.DeliveredMessage;
        try {
          delivered = await route.send(current);
        } catch (error) {
          if (signal.aborted || error instanceof ConversationStartAborted) throw error;
          // The notices may have arrived. They are not sent again.
          database.write((tx) =>
            needs.settle_submission(tx, submission.submission_id, 'uncertain', now()),
          );
          throw error;
        }
        check();
        offered = true;
        const fate = delivered.fate;
        if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed)
          starts?.finish(submission.submission_id);
        else if (fate instanceof PromptDeliveryUncertain)
          starts?.uncertain(submission.submission_id);
        // The ledger settles a fate it recorded. These settle again harmlessly.
        if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed) {
          database.write((tx) =>
            needs.settle_submission(tx, submission.submission_id, 'refused', now()),
          );
          return false;
        }
        if (fate instanceof PromptDeliveryUncertain) {
          database.write((tx) =>
            needs.settle_submission(tx, submission.submission_id, 'uncertain', now()),
          );
          return false;
        }
        return true;
      }, signal),
    signal,
  ).finally(() => {
    if (admitted_start && !offered) starts?.finish_unbound(submission.submission_id);
  });
}

export class Mover {
  private readonly options: MoverOptions;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  private stopped = false;
  private pass: Promise<string[]> | undefined;
  private rerun = false;
  private interval = 0;
  /** Deliveries in progress, by recipient. One recipient takes one message at a time. */
  private readonly in_flight = new Map<string, Promise<unknown>>();
  /** Stops already sent to a running command, by step need. A home restart sends them again. */
  private readonly command_stops_sent = new Set<string>();
  /** The machine the last step started on, so the next pass starts on another one first. */
  private last_destination: string | null = null;
  private readonly controllers = new Map<string, AbortController>();
  private readonly actual = new Set<Promise<void>>();
  /** Step and notice sends in progress. */
  private readonly tasks = new Set<Promise<unknown>>();
  private closing: Promise<void> | undefined;
  private shutdown_settlement: Promise<void> | undefined;

  constructor(options: MoverOptions) {
    this.options = options;
    // Notices that a stopped process took and never handed to delivery are open again.
    options.database.write((tx) => needs.release_unsent_submissions(tx, options.clock.nowUnix()), {
      changeSignal: 'silent',
    });
  }
  /**
   * One pass: stop the turns that changes asked to stop, start every ready step, and offer every
   * recipient with open notices one message. Returns the Tickets and submissions it started.
   * Steps run on after the pass returns; `drain` waits for them.
   */
  poll_once(): Promise<string[]> {
    this.options.assert_database_owned();
    if (this.stopped || this.options.before_poll?.()) return Promise.resolve([]);
    if (this.pass) return this.pass;
    const admission = this.options.conversation_system.write_admission?.lease('save');
    if (admission && !admission.admitted) {
      admission.release();
      return Promise.resolve([]);
    }
    this.pass = Promise.resolve()
      .then(() => this.poll_admitted())
      .finally(() => {
        admission?.release();
        this.pass = undefined;
      });
    return this.pass;
  }
  private async poll_admitted(): Promise<string[]> {
    if (this.stopped) return [];
    const started: string[] = [];
    if (this.options.steps) {
      await this.stop_turns();
      await this.drop_dead_held_openers();
      started.push(...this.start_steps());
      try {
        this.send_memory_notices();
      } catch (error) {
        console.error('memory notices could not be sent', error);
      }
    }
    return [...started, ...this.send_notices()];
  }
  /**
   * A change stopped a live turn: interrupt it if it still runs, then the stop is done. A command
   * attempt's turn is its run: the mover asks its machine to stop it once, and the run's result
   * ends the stop, so the next step never shares the checkout with it.
   */
  private async stop_turns(): Promise<void> {
    const { database, conversation_system } = this.options;
    const stops = database.read(needs.stopping_turns);
    const waiting = new Set(stops.map((stop) => stop.need_key));
    for (const key of this.command_stops_sent)
      if (!waiting.has(key)) this.command_stops_sent.delete(key);
    for (const stop of stops) {
      if (this.stopped) return;
      // One stop that fails stays for the next pass, and holds up only its own Ticket.
      try {
        const run = database.read((sql) => read_command_run(sql, String(stop.attempt_id)));
        if (run !== null) {
          if (run.ended_at_ms !== null)
            database.write((tx) => needs.turn_stopped(tx, stop.need_key));
          else if (!this.command_stops_sent.has(stop.need_key)) {
            const transport = this.options.steps?.command_runs;
            if (!transport) continue;
            await transport.stop_command_run(run.machine_id, {
              attempt_id: run.attempt_id,
              ticket_id: run.ticket_id,
            });
            this.command_stops_sent.add(stop.need_key);
          }
          continue;
        }
        // A command attempt that never started has no run to stop, and the Worker's turn is not
        // its turn.
        if (database.read((sql) => step_attempts.is_command_attempt(sql, stop.attempt_id))) {
          database.write((tx) => needs.turn_stopped(tx, stop.need_key));
          continue;
        }
        // Only the stopped attempt's own turn ends. The next step's opener can go before the stop
        // is done, and a turn that it started is left running. An attempt whose opener never
        // started a turn has nothing to stop: delivery drops its held opener.
        if (
          stop.turn_number !== null &&
          stop.conversation_id !== null &&
          (await conversation_system.is_running(stop.conversation_id))
        )
          await conversation_system.interrupt(stop.conversation_id, {
            turn_number: stop.turn_number,
          });
        database.write((tx) => needs.turn_stopped(tx, stop.need_key));
      } catch (error) {
        console.error(`a turn could not be stopped (ticket=${stop.ticket_id})`, error);
      }
    }
  }
  /**
   * A backlog, a block or an ended attempt drops a step opener that waits behind a turn, with the
   * reason delivery would give. The attempt hears of it as it would at delivery.
   */
  private async drop_dead_held_openers(): Promise<void> {
    const { database, conversation_system } = this.options;
    for (const held of database.read(needs.dead_held_step_openers)) {
      if (this.stopped) return;
      try {
        await conversation_system.discard_held_prompt(held.conversation_id, held.held_prompt_id, {
          suppression_reason: held.reason,
        });
      } catch (error) {
        console.error(
          `a held step opener could not be dropped (conversation=${held.conversation_id})`,
          error,
        );
      }
    }
  }
  /** Ready Tickets with an open step opener, taking machines in turn and admission's order. */
  private ready_ticket_ids(destinations: Map<string, string>): string[] {
    const database = this.options.database;
    return database.read((sql) => {
      let ready = needs.open_step_tickets(sql).filter((id) => {
        try {
          const ticket = tickets_data.read_ticket(sql, id);
          if (
            conversation_start.configured_ticket_execution_refusal(database, sql, ticket) !== null
          )
            return false;
          if (
            !worker_step_readiness.is_ready_for_worker_step(sql, ticket, {
              worker_type_definition: ticket.workflow,
            })
          )
            return false;
          destinations.set(id, ticket.machine_id);
          return true;
        } catch (error) {
          if (error instanceof PlannerError && error.code === 'not_found') return false;
          throw error;
        }
      });
      const starts = this.options.conversation_system.start_admission;
      if (starts) {
        starts.retain_deferred(
          'worker-preparation:',
          new Set(ready.map((id) => `worker-preparation:${id}`)),
        );
        ready.sort(
          (left, right) =>
            starts.priority([`worker-preparation:${left}`])[1] -
            starts.priority([`worker-preparation:${right}`])[1],
        );
      }
      const groups = new Map<string, string[]>();
      for (const id of ready) {
        const group = groups.get(destinations.get(id)!) ?? [];
        group.push(id);
        groups.set(destinations.get(id)!, group);
      }
      let order = [...groups.keys()];
      const previous = this.last_destination === null ? -1 : order.indexOf(this.last_destination);
      if (previous >= 0) order = [...order.slice(previous + 1), ...order.slice(0, previous + 1)];
      ready = [];
      while (order.length) {
        const destination = order.shift()!;
        const group = groups.get(destination)!;
        ready.push(group.shift()!);
        if (group.length) order.push(destination);
      }
      return ready;
    });
  }
  private start_steps(): string[] {
    const destinations = new Map<string, string>();
    return this.ready_ticket_ids(destinations).filter((id) =>
      this.run_ticket_task(id, destinations.get(id)!, 'step'),
    );
  }
  /** Send each open memory notice: its Worker hears what compaction took. */
  send_memory_notices(): string[] {
    return this.options.database.read(needs.open_memory_notice_tickets).filter((id) => {
      const machine = this.options.database.read(
        (sql) =>
          sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [id])
            ?.machine_id,
      );
      return machine !== undefined && this.run_ticket_task(id, machine, 'memory');
    });
  }
  /** One task per Ticket at a time. It runs on after the pass; `drain` waits for it. */
  private run_ticket_task(
    ticket_id: string,
    destination: string,
    task: 'step' | 'memory',
  ): boolean {
    const key = `ticket:${ticket_id}`;
    const steps = this.options.steps!;
    const created_after = this.options.workspace_context.automatic_tickets_created_after;
    if (this.stopped || this.in_flight.has(key)) return false;
    if (
      !this.options.database.read((sql) => automatic_ticket_admitted(sql, ticket_id, created_after))
    )
      return false;
    const controller = new AbortController();
    const operations = conversation_operation_scope(controller.signal);
    this.controllers.set(key, controller);
    const options = {
      ...steps,
      automatic_tickets_created_after: created_after,
      signal: controller.signal,
    };
    const work = Promise.resolve().then<unknown>(() =>
      task === 'memory'
        ? tell_a_worker_it_lost_its_memory(ticket_id, options)
        : this.options.database.read((sql) =>
              is_command_stage(tickets_data.read_ticket(sql, ticket_id)),
            )
          ? start_ready_command_step(ticket_id, options)
          : start_ready_worker_step(ticket_id, options),
    );
    this.in_flight.set(key, work);
    this.tasks.add(work);
    this.last_destination = destination;
    const actual = work
      .then(
        () => {},
        () => {},
      )
      .then(() => operations.settled());
    this.actual.add(actual);
    void actual.finally(() => this.actual.delete(actual)).catch(() => {});
    void work
      .catch((error) => {
        if (error instanceof ConversationStartAborted) return;
        console.error(
          `worker step task ended in an unhandled failure (ticket=${ticket_id})`,
          error,
        );
      })
      .finally(() => {
        this.in_flight.delete(key);
        this.controllers.delete(key);
        this.tasks.delete(work);
      });
    return true;
  }
  /** Wait for the step and notice sends the passes started. */
  async drain(): Promise<void> {
    const results = await Promise.allSettled([...this.tasks]);
    for (const result of results)
      if (result.status === 'rejected' && !(result.reason instanceof ConversationStartAborted))
        throw result.reason;
  }
  /** Offer each recipient one message. The sends run on after the pass; `drain` waits for them. */
  private send_notices(): string[] {
    const { database, clock, conversation_system } = this.options;
    const read_options = {
      now: clock.nowUnix(),
      automatic_tickets_created_after:
        this.options.workspace_context.automatic_tickets_created_after,
    };
    const starts = conversation_system.start_admission;
    const submissions: needs.NoticeSubmission[] = [];
    for (const recipient of database.read((sql) => needs.notice_recipients(sql, read_options))) {
      if (this.stopped) break;
      if (this.in_flight.has(recipient_key(recipient))) continue;
      const sending = [...this.in_flight.keys()].filter((key) => !key.startsWith('ticket:')).length;
      if (starts !== undefined && sending + submissions.length >= starts.limit) break;
      const submission = database.write(
        (tx) => needs.claim_notice_submission(tx, recipient, read_options),
        { changeSignal: 'silent' },
      );
      if (submission !== null) submissions.push(submission);
    }
    starts?.retain_deferred(
      NOTICE_SUBMISSION_PREFIX,
      new Set(submissions.map((submission) => submission.submission_id)),
    );
    for (const submission of submissions) {
      const delivery = this.deliver(submission);
      this.tasks.add(delivery);
      void delivery
        .catch(() => {})
        .finally(() => {
          this.tasks.delete(delivery);
          // A finished send can free a start slot, so the mover looks again.
          this.wake();
        });
    }
    return submissions.map((submission) => submission.submission_id);
  }
  private deliver(submission: needs.NoticeSubmission): Promise<boolean> {
    const key = recipient_key(submission.recipient);
    const controller = new AbortController();
    const operations = conversation_operation_scope(controller.signal);
    this.controllers.set(key, controller);
    const send = () => deliver_notices(submission, { ...this.options, signal: controller.signal });
    // A Manager's notices wait while its lifecycle changes, as every Manager message does.
    const delivery = Promise.resolve().then(() =>
      submission.recipient.kind === 'manager'
        ? observe_conversation_operation(
            () => manager_lifecycle_lock(submission.recipient.id).run(send),
            controller.signal,
          )
        : send(),
    );
    this.in_flight.set(key, delivery);
    const actual = delivery
      .then(
        () => {},
        () => {},
      )
      .then(() => operations.settled());
    this.actual.add(actual);
    void actual.finally(() => this.actual.delete(actual)).catch(() => {});
    return delivery
      .catch((error: unknown) => {
        if (error instanceof ConversationStartAborted) throw error;
        console.error(
          `notice delivery ended in an uncertain failure (submission=${submission.submission_id})`,
          error,
        );
        throw error;
      })
      .finally(() => {
        this.in_flight.delete(key);
        this.controllers.delete(key);
      });
  }
  start(interval: number): void {
    this.options.assert_database_owned();
    if (this.started) throw new Error('mover already started');
    if (this.stopped) throw new Error('mover is stopped');
    this.started = true;
    this.interval = interval * 1000;
    // The first pass runs now, as the server starts.
    this.pass_now();
  }
  /** A commit, a free start slot or the timer: try the open needs again. */
  wake(): void {
    if (!this.started || this.stopped) return;
    if (this.pass) {
      this.rerun = true;
      return;
    }
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pass_now();
    }, 0);
    this.timer.unref();
  }
  private pass_now(): void {
    void this.poll_once()
      .catch((error: unknown) => {
        if (error instanceof ConversationStartAborted) return;
        console.error('mover pass failed', error);
      })
      .finally(() => {
        if (this.stopped) return;
        if (this.rerun) {
          this.rerun = false;
          this.wake();
        } else {
          if (this.timer !== undefined) clearTimeout(this.timer);
          const delay =
            this.options.conversation_system.start_admission?.poll_delay(this.interval / 1000) ??
            this.interval / 1000;
          this.timer = setTimeout(() => this.wake(), delay * 1000);
          this.timer.unref();
        }
      });
  }
  settled(): Promise<void> {
    return (
      this.shutdown_settlement ??
      Promise.allSettled([
        ...(this.pass ? [this.pass] : []),
        ...this.in_flight.values(),
        ...this.actual,
      ]).then(() => {})
    );
  }
  stop(options: StopOptions): Promise<void> {
    if (this.closing) return this.closing;
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.shutdown_settlement = Promise.allSettled([
      ...(this.pass ? [this.pass] : []),
      ...this.in_flight.values(),
      ...this.actual,
    ]).then((results) => {
      const failure = results.find(
        (result) =>
          result.status === 'rejected' && !(result.reason instanceof ConversationStartAborted),
      );
      if (failure?.status === 'rejected') throw failure.reason;
    });
    this.closing = observe_shutdown(
      this.shutdown_settlement,
      { deadline: options.deadline },
      'Shutdown deadline expired; ownership retained: mover',
      ['mover'],
    );
    for (const controller of this.controllers.values()) controller.abort();
    return this.closing;
  }
}
