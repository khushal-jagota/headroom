import {
  EXACT_MESSAGE_INDEX,
  STEMMED_MESSAGE_INDEX,
} from '../../../conversation/search/storage.ts';
import type { SchemaStepBody } from './contracts.ts';

const message_kinds = "('prompt','agent_message','message_to_owner')";
const indexes = [EXACT_MESSAGE_INDEX, STEMMED_MESSAGE_INDEX] as const;

function sender_kind(payload: string): string {
  // Older owner prompts predate stored principals.
  return `coalesce(json_extract(${payload},'$.sender.kind'), CASE
    WHEN json_extract(${payload},'$.recipient') IS NULL
      AND coalesce(json_extract(${payload},'$.system_generated'),0)=0
      AND json_extract(${payload},'$.sender_label')='owner' THEN 'owner' END)`;
}

const insert_document = `
  INSERT INTO conversation_search_documents(conversation_id,sequence,created_at,kind,sender_kind)
    VALUES (new.conversation_id,new.sequence,new.created_at,new.kind,${sender_kind('new.payload')});
  ${indexes
    .map(
      (index) => `INSERT INTO ${index}(rowid,body,conversation)
    SELECT id,body,conversation FROM conversation_search_content
    WHERE conversation_id=new.conversation_id AND sequence=new.sequence;`,
    )
    .join('\n  ')}`;

const delete_document = `
  ${indexes
    .map(
      (index) => `INSERT INTO ${index}(${index},rowid,body,conversation)
    SELECT 'delete',id,body,conversation FROM conversation_search_content
    WHERE conversation_id=old.conversation_id AND sequence=old.sequence;`,
    )
    .join('\n  ')}
  DELETE FROM conversation_search_documents
    WHERE conversation_id=old.conversation_id AND sequence=old.sequence;`;

export const conversation_message_search_step: SchemaStepBody = {
  revision: 'ts_20261215_conversation_message_search',
  apply(tx) {
    // An explicit document ID keeps the FTS reference stable even if VACUUM moves the event.
    tx.run(`CREATE TABLE conversation_search_documents (
      id INTEGER PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      kind TEXT NOT NULL,
      sender_kind TEXT,
      UNIQUE(conversation_id,sequence)
    )`);
    // Mirror message_content_text over legacy text fields and text pieces, in order.
    // FTS5 reads this view internally, where json_each is unavailable during a rebuild.
    tx.run(`CREATE VIEW conversation_search_content AS
      SELECT d.id,d.conversation_id,d.sequence,hex(d.conversation_id) AS conversation,
        coalesce(CASE WHEN json_type(e.payload,'$.content')='array'
          THEN (WITH RECURSIVE pieces(i) AS (
            SELECT 0 UNION ALL
            SELECT i+1 FROM pieces WHERE i+1<json_array_length(e.payload,'$.content')
          )
          SELECT group_concat(json_extract(e.payload,'$.content['||i||'].text'),char(10)||char(10) ORDER BY i)
            FROM pieces WHERE json_extract(e.payload,'$.content['||i||'].piece')='text')
          ELSE json_extract(e.payload,'$.text') END,'') AS body
      FROM conversation_search_documents d
      CROSS JOIN conversation_events e ON e.conversation_id=d.conversation_id AND e.sequence=d.sequence`);
    tx.run(`CREATE VIRTUAL TABLE ${EXACT_MESSAGE_INDEX} USING fts5(
      body, conversation, content='conversation_search_content', content_rowid='id',
      tokenize='unicode61 remove_diacritics 2', prefix='3'
    )`);
    tx.run(`CREATE VIRTUAL TABLE ${STEMMED_MESSAGE_INDEX} USING fts5(
      body, conversation, content='conversation_search_content', content_rowid='id',
      tokenize='porter unicode61 remove_diacritics 2'
    )`);
    tx.run(`INSERT INTO conversation_search_documents(conversation_id,sequence,created_at,kind,sender_kind)
      SELECT e.conversation_id,e.sequence,e.created_at,e.kind,${sender_kind('e.payload')}
      FROM conversation_events e NOT INDEXED WHERE e.kind IN ${message_kinds} ORDER BY e.rowid`);
    for (const index of indexes) tx.run(`INSERT INTO ${index}(${index}) VALUES ('rebuild')`);
    tx.run(`CREATE TRIGGER conversation_search_insert AFTER INSERT ON conversation_events
      WHEN new.kind IN ${message_kinds} BEGIN ${insert_document} END`);
    tx.run(`CREATE TRIGGER conversation_search_delete BEFORE DELETE ON conversation_events
      WHEN old.kind IN ${message_kinds} BEGIN ${delete_document} END`);
    tx.run(`CREATE TRIGGER conversation_search_update_old BEFORE UPDATE ON conversation_events
      WHEN old.kind IN ${message_kinds} BEGIN ${delete_document} END`);
    tx.run(`CREATE TRIGGER conversation_search_update_new AFTER UPDATE ON conversation_events
      WHEN new.kind IN ${message_kinds} BEGIN ${insert_document} END`);
  },
};
