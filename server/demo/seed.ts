import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { seed_machine_lease } from '../machines/fixture.ts';
import { readFileSync } from 'node:fs';
import { RealClock } from '../core/clock.ts';
import { OWNER } from '../core/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { createDatabaseFromSeed } from '../core/database/index.ts';
import type { ApplicationSchemaSeed } from '../core/database/contracts.ts';
import { PromptDeliveryMode, ResolvedConversationStart } from '../conversation/contracts.ts';
import {
  ConversationTurnEnding,
  MessageToOwnerEventPayload,
  PromptEventPayload,
  TurnEndedEventPayload,
} from '../conversation/events.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { ConversationStore } from '../conversation/record/data/store.ts';
import { DEFAULT_LAUNCH } from '../drivers/built_in.ts';
import { bootstrap_application } from '../environments/bootstrap.ts';
import { create_manager, manager_agent_key } from '../managers/data.ts';
import { createNavigationRegistry } from '../navigation/data/registry.ts';
import { createProject } from '../projects/data/index.ts';
import { read_skill_source_rows, write_skill_source } from '../skills/data.ts';
import { apply } from '../tickets/core/apply.ts';
import { write_create_ticket } from '../tickets/routes.ts';
import { with_worker_runtime_definitions } from '../worker_types/configuration.ts';

export function seedDemo(databasePath: string): void {
  const clock = new RealClock();
  const now = clock.nowUnix();
  const schema = JSON.parse(
    readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
  ) as ApplicationSchemaSeed;
  const database = createDatabaseFromSeed(databasePath, schema, (tx) => {
    bootstrap_application(tx, now);
    seed_machine_lease(tx, HOME_MACHINE_ID, 0);
  });
  try {
    database.write((tx) => {
      for (const { skill_name } of read_skill_source_rows(tx)) {
        write_skill_source(
          tx,
          skill_name,
          `---\nname: ${skill_name}\ndescription: Sample skill for the Panels demo.\n---\n\nThis home shows recorded work.\n`,
          { now, generated_from_workflow: true },
        );
      }
    });
    const { ticketID, managerID } = database.write((tx) =>
      with_worker_runtime_definitions(tx, () => {
        const project = createProject(
          tx,
          {
            name: 'Cedar Street Library',
            summary: 'A fictional neighborhood library prepares for its summer opening.',
          },
          now,
        );
        const manager = create_manager(tx, {
          title: 'Plan the summer opening',
          goal: 'Prepare the Saturday schedule, signs, and volunteer assignments.',
          project_id: project.id,
          clock,
        });
        const createTicket = (title: string, brief: string) =>
          write_create_ticket(
            tx,
            {
              title,
              brief,
              worker_type: 'coding',
              ceiling: 'needs_what_changes',
              manager: { kind: 'manager', id: manager.id },
            },
            OWNER,
            now,
          ).id as string;
        const ticketID = createTicket(
          'Draft the opening-day schedule',
          'Give visitors a clear schedule for the library’s summer opening.',
        );
        createTicket(
          'Prepare the welcome signs',
          'Draft signs for the entrance, reading room, and book return.',
        );
        apply(tx, 'propose', ticketID, {
          body: 'Publish a one-page schedule with a welcome at 10:00, a story hour at 11:00, and a library tour at noon.',
          principal: { kind: 'ticket', id: ticketID },
          now,
        });
        return { ticketID, managerID: manager.id };
      }),
    );
    const ticketConversation = 'demo-opening-schedule';
    const managerConversation = 'demo-opening-planning';
    const store = new ConversationStore(database, { integer_now: () => now });
    const backend = DEFAULT_LAUNCH.employee_backend;
    const model = DEFAULT_LAUNCH.employee_launch_model;
    function createConversation(conversationID: string) {
      store.create_conversation(
        new ResolvedConversationStart({
          conversation_id: conversationID,
          backend_key: backend,
          model,
          reasoning_effort: null,
          role_materials: null,
          workspace_folder: '/',
          workspace_path_policy: 'executor_default',
          access: 'full',
        }),
      );
    }
    function recordConversation(
      conversationID: string,
      sender: Principal,
      label: string,
      prompt: string,
      reply: string,
    ) {
      const events = store.append_events(conversationID, [
        new PromptEventPayload({
          content: text_message_content(prompt),
          sender_label: 'Owner',
          mode: PromptDeliveryMode.queue,
          sender: OWNER,
        }),
        new MessageToOwnerEventPayload({
          content: text_message_content(reply),
          sender,
          sender_label: label,
          recipient: OWNER,
        }),
        new TurnEndedEventPayload({ ending: ConversationTurnEnding.completed }),
      ]);
      store.advance_owner_read_through_sequence(conversationID, events.at(-1)!.sequence);
    }
    createConversation(ticketConversation);
    createConversation(managerConversation);
    database.write((tx) => {
      apply(tx, 'conversation_started', ticketID, {
        conversation_id: ticketConversation,
        backend,
        model,
        reasoning_effort: null,
        now,
      });
      tx.run('UPDATE agents SET conversation_id=? WHERE agent_key=?', [
        managerConversation,
        manager_agent_key(managerID),
      ]);
    });
    recordConversation(
      ticketConversation,
      { kind: 'ticket', id: ticketID },
      'Worker',
      'Draft a short schedule for families who visit the library.',
      'I suggest a welcome at 10:00, story hour at 11:00, and a tour at noon. Each event starts in the reading room. The schedule is ready for review.',
    );
    recordConversation(
      managerConversation,
      { kind: 'manager', id: managerID },
      'Manager',
      'What do we still need for opening day?',
      'The schedule is ready for review. The welcome signs need a first draft. Volunteers will meet by the entrance at 9:30.',
    );
    const navigation = createNavigationRegistry();
    database.write((tx) => {
      navigation.rebuild(tx);
      navigation.finalize(tx);
    });
  } finally {
    database.close();
  }
}
