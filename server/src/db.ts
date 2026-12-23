import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { assertHealthy, damagedFileToRescue, isCorruption, isTransientWrite, lostDatabase, recoverDatabase, rescueSpending, rescueProgress, snapshotSync, sweepLeftovers, type Recovery } from './services/backups.ts'
import { OPEN_SPAN, calendarRecordSpan } from '../../shared/calendar-model.ts'

type Row = Record<string, any>

/**
 * Whether a stored message is something that was said in a conversation: her own visible words, or an answer of Faro's
 * (not what it writes on its way to a tool, nor a tool's result). `row`: the name of the row in a trigger.
 */
const saidRow = (row = '') => {
  const c = row && `${row}.`
  return `(${c}hidden = 0 AND ${c}content != '' AND ((${c}role = 'user' AND ${c}source IN ('mac', 'iphone', 'desktop', 'web')) OR (${c}role = 'assistant' AND ${c}source = 'agent' AND ${c}tool_calls IS NULL)))`
}

/** Exported for tests that replay one upgrade on old data (e.g. the vault's grants, test/independencia.test.ts). */
/**
 * Tables kept outside the numbered migrations (created if missing on every start), so work on them cannot clash over
 * a migration's number. Notices outside the app (services/push.ts): push_devices, what each iPhone set up (its
 * background token's hash, its APNs token); notice_deliveries, which device showed which notice outside the app
 * (ids only, never text; «Borrar todo» empties it). settings_history: each change of a setting of the registry
 * (settings/registry.ts) — what, from what to what, who made it and when; only the latest few hundred are kept.
 */
export const SIDE_TABLES = `
  -- SET NULL removes the origin when a chat is erased. Remember only that the task came
  -- from a chat, never the deleted id or any of its messages. Removing the task clears it.
  CREATE TABLE IF NOT EXISTS detached_task_origins (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS detach_task_origin AFTER UPDATE OF origin_conversation_id ON tasks
    WHEN OLD.origin_conversation_id IS NOT NULL AND NEW.origin_conversation_id IS NULL BEGIN
    INSERT OR IGNORE INTO detached_task_origins(task_id) VALUES (NEW.id);
  END;
  CREATE TABLE IF NOT EXISTS collaboration_requests (
    id TEXT PRIMARY KEY,
    requester_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    approval_id TEXT REFERENCES approvals(id) ON DELETE SET NULL,
    task_id TEXT UNIQUE,
    state TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS collaboration_origin ON collaboration_requests(conversation_id, created_at);
  CREATE TABLE IF NOT EXISTS collaboration_grants (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL REFERENCES collaboration_requests(id) ON DELETE CASCADE,
    requester_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS collaboration_grant_scope ON collaboration_grants(requester_id, recipient_id, scope_key);
  -- The «enséñamelo antes» lock is gone (gate/preferences.ts): its table leaves the installs that had it.
  DROP TABLE IF EXISTS holds;
  CREATE TABLE IF NOT EXISTS standing_instructions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    quote TEXT NOT NULL DEFAULT '',
    message_id TEXT,
    conversation_id TEXT,
    bank INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    removed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS vault_login_methods (
    item_id TEXT PRIMARY KEY REFERENCES vault_items(id) ON DELETE CASCADE,
    auth_method TEXT NOT NULL CHECK(auth_method IN ('password','email_code'))
  );
  CREATE TABLE IF NOT EXISTS vault_create_requests (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    human_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    intent_key TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL CHECK(json_valid(payload))
  );
  CREATE TABLE IF NOT EXISTS ask_human_answers (
    ask_id TEXT NOT NULL REFERENCES asks(id) ON DELETE CASCADE,
    source_key TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    human_message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    PRIMARY KEY(ask_id, source_key)
  );
  CREATE TABLE IF NOT EXISTS vault_edit_proposals (
    ask_id TEXT PRIMARY KEY REFERENCES asks(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    human_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    intent_key TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL CHECK(json_valid(payload))
  );
  CREATE TRIGGER IF NOT EXISTS vault_proposal_card_cleanup AFTER DELETE ON vault_edit_proposals BEGIN
    DELETE FROM asks WHERE id = OLD.ask_id;
  END;
  CREATE TRIGGER IF NOT EXISTS vault_proposal_item_cleanup BEFORE DELETE ON vault_items BEGIN
    DELETE FROM vault_edit_proposals WHERE EXISTS (SELECT 1 FROM json_each(payload, '$.before') WHERE json_extract(value, '$.id') = OLD.id);
  END;
  -- A card that would delete an entry that went another way leaves; the one being applied (decided) keeps its receipt.
  CREATE TRIGGER IF NOT EXISTS vault_removal_item_cleanup BEFORE DELETE ON vault_items BEGIN
    DELETE FROM vault_edit_proposals WHERE json_extract(payload, '$.decision') IS NULL AND EXISTS (SELECT 1 FROM json_each(payload, '$.removals') WHERE json_extract(value, '$.id') = OLD.id);
  END;
  -- Finanzas left Faro (1 Dec 2026): the tables of its review of her movements leave the installs that had them. What
  -- they pointed at is handled by services/finance-farewell.ts, which reads none of them: the settings go; the review's
  -- chat and its questions stay hers, with only what was provably Finanzas' turned into notes.
  DROP TABLE IF EXISTS banking_review_research;
  DROP TABLE IF EXISTS banking_reviews;
  DROP TABLE IF EXISTS banking_review_answer_receipts;
  DROP TABLE IF EXISTS ask_followups;
  -- start_ms, end_ms: the span of instants the record's events fall in (calendarRecordSpan), so a read of a range takes
  -- the records that meet it (services/internal-calendar.ts). The default is the open span: read for every range.
  -- A database made before has none of them: Db.spanCalendar adds them (the index too) and fills them.
  CREATE TABLE IF NOT EXISTS faro_calendar_records (id TEXT PRIMARY KEY, payload TEXT NOT NULL, revision INTEGER NOT NULL,
    start_ms INTEGER NOT NULL DEFAULT -9007199254740991, end_ms INTEGER NOT NULL DEFAULT 9007199254740991);
  CREATE INDEX IF NOT EXISTS faro_calendar_revision ON faro_calendar_records(revision);
  CREATE TABLE IF NOT EXISTS faro_calendar_mutations (id TEXT PRIMARY KEY, hash TEXT NOT NULL, record_ids TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS faro_calendar_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS calendar_event_receipts (
    request_id TEXT PRIMARY KEY, draft_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','saved')),
    event_id TEXT, occurrence TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ask_reply_policy (
    ask_id TEXT PRIMARY KEY REFERENCES asks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('manual_unlock', 'private_entry')),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memory_categories (
    memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memory_scope_changes (
    memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
    changed_at TEXT NOT NULL,
    preceding_message_ids TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memory_evidence (
    memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    source_hash TEXT NOT NULL,
    PRIMARY KEY (memory_id, source_hash)
  );
  CREATE TRIGGER IF NOT EXISTS vault_metadata_revision AFTER UPDATE ON vault_items BEGIN
    INSERT INTO settings (key, value) VALUES ('vault.revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT);
  END;
  CREATE TRIGGER IF NOT EXISTS vault_insert_revision AFTER INSERT ON vault_items BEGIN
    INSERT INTO settings (key, value) VALUES ('vault.revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT);
  END;
  CREATE TRIGGER IF NOT EXISTS vault_delete_revision AFTER DELETE ON vault_items BEGIN
    INSERT INTO settings (key, value) VALUES ('vault.revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT);
  END;
  CREATE TRIGGER IF NOT EXISTS vault_grant_revision AFTER INSERT ON vault_grants BEGIN
    INSERT INTO settings (key, value) VALUES ('vault.revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT);
  END;
  CREATE TRIGGER IF NOT EXISTS vault_revoke_revision AFTER DELETE ON vault_grants BEGIN
    INSERT INTO settings (key, value) VALUES ('vault.revision', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT);
  END;
  CREATE TABLE IF NOT EXISTS payment_attempts (
    intent_key TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS payment_trust_turns (
    message_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS payment_trust_conversation ON payment_trust_turns(conversation_id, created_at);
  CREATE TABLE IF NOT EXISTS push_devices (
    device_id TEXT PRIMARY KEY,
    fetch_hash TEXT,
    apns_token TEXT,
    apns_env TEXT,
    topic TEXT,
    apns_error TEXT,
    apns_ok_at TEXT,
    state TEXT,
    state_at TEXT,
    fetch_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS push_devices_fetch ON push_devices(fetch_hash);
  CREATE TABLE IF NOT EXISTS notice_deliveries (
    device TEXT NOT NULL,
    notice TEXT NOT NULL,
    via TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (device, notice)
  );
  CREATE INDEX IF NOT EXISTS notice_deliveries_at ON notice_deliveries(at);
  CREATE TABLE IF NOT EXISTS settings_history (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    origin TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS settings_history_name ON settings_history(name, id);
  -- What looks back over a few weeks (the routines Faro proposes) reads a date range, not the whole history.
  CREATE INDEX IF NOT EXISTS messages_created ON messages(created_at);

  -- What was said, word by word (memory/said.ts): her visible words and Faro's answers, in any conversation. The words
  -- stay in messages; the index follows every change and what is deleted leaves it for good (secure-delete), like the
  -- index of memories. Only plain columns here: a copy of the file is opened without Faro's own functions.
  CREATE VIEW IF NOT EXISTS said AS SELECT seq, content FROM messages WHERE ${saidRow()};
  CREATE VIRTUAL TABLE IF NOT EXISTS said_fts USING fts5(
    content, content='said', content_rowid='seq', tokenize='unicode61 remove_diacritics 2'
  );
  INSERT INTO said_fts(said_fts, rank) VALUES ('secure-delete', 1);
  -- What each exchange means (her words and the answer), for the searches that share no word with it.
  CREATE TABLE IF NOT EXISTS said_vectors (
    seq INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    to_seq INTEGER NOT NULL,
    model TEXT NOT NULL,
    embedding BLOB
  );
  CREATE INDEX IF NOT EXISTS said_vectors_room ON said_vectors(conversation_id, seq);
  -- What she and Faro have in hand (memory/matters.ts): how each thing stands, whose move it is and by when.
  CREATE TABLE IF NOT EXISTS matters (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    rooms TEXT NOT NULL CHECK(json_valid(rooms)),
    title TEXT NOT NULL,
    state TEXT NOT NULL,
    turn TEXT NOT NULL CHECK(turn IN ('person', 'faro', 'other')),
    due_at TEXT,
    evidence TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('open', 'done', 'dropped')),
    tainted INTEGER NOT NULL DEFAULT 0,
    bank INTEGER NOT NULL DEFAULT 0,
    category TEXT,
    created_at TEXT NOT NULL,
    news_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS matters_agent ON matters(agent_id, status, news_at);
  CREATE INDEX IF NOT EXISTS matters_room ON matters(conversation_id);
  CREATE TRIGGER IF NOT EXISTS said_ai AFTER INSERT ON messages WHEN ${saidRow('new')} BEGIN
    INSERT INTO said_fts(rowid, content) VALUES (new.seq, new.content);
  END;
  CREATE TRIGGER IF NOT EXISTS said_ad AFTER DELETE ON messages WHEN ${saidRow('old')} BEGIN
    INSERT INTO said_fts(said_fts, rowid, content) VALUES ('delete', old.seq, old.content);
    DELETE FROM said_vectors WHERE conversation_id = old.conversation_id AND seq <= old.seq AND to_seq >= old.seq;
  END;
  CREATE TRIGGER IF NOT EXISTS said_au AFTER UPDATE OF content, role, source, hidden, tool_calls ON messages
  WHEN ${saidRow('old')} OR ${saidRow('new')} BEGIN
    INSERT INTO said_fts(said_fts, rowid, content) SELECT 'delete', old.seq, old.content WHERE ${saidRow('old')};
    INSERT INTO said_fts(rowid, content) SELECT new.seq, new.content WHERE ${saidRow('new')};
    DELETE FROM said_vectors WHERE conversation_id = old.conversation_id AND seq <= old.seq AND to_seq >= old.seq;
  END;
`

// For the migration that made research_checkpoints: a change of privacy also took what a search was reading in that room.
const researchPrivacyTriggers = [
  ['conversation', 'UPDATE OF incognito, bank ON conversations'],
  ['scheduled', 'UPDATE OF incognito, bank, origin_conversation_id, conversation_id ON tasks'],
  ['new_scheduled', 'INSERT ON tasks'],
  ['delegated', 'UPDATE OF incognito, bank, thread_id, origin_conversation_id, parent_id, root_id ON agent_tasks'],
  ['new_delegated', 'INSERT ON agent_tasks'],
  ['thread', 'UPDATE OF conversation_id ON agent_threads'],
].map(([name, event]) => `CREATE TRIGGER research_privacy_${name} AFTER ${event}
  WHEN EXISTS (SELECT 1 FROM research_checkpoints) BEGIN
    DELETE FROM research_checkpoints WHERE message_seq IN (
      SELECT m.seq FROM research_checkpoints r JOIN messages m ON m.seq = r.message_seq
      WHERE EXISTS (SELECT 1 FROM private_research_rooms p WHERE p.room = m.conversation_id));
  END;`).join('\n')

/**
 * Whether the list of tool groups at `path` of `column` has "mac" and not yet "files" (FILES_FROM_MAC). A value that
 * is not valid JSON, or holds no list there (NULL, no cap, a text), has neither and stays as it was: json_each,
 * json_type and json_extract throw on a malformed value, and an update that throws at start keeps Faro from starting.
 */
function addsFiles(column: string, path = '$'): string {
  const groups = `CASE WHEN json_type(CASE WHEN json_valid(${column}) THEN ${column} END, '${path}') = 'array' THEN json_extract(${column}, '${path}') ELSE '[]' END`
  return `EXISTS (SELECT 1 FROM json_each(${groups}) WHERE value = 'mac') AND NOT EXISTS (SELECT 1 FROM json_each(${groups}) WHERE value = 'files')`
}

/**
 * File search used to share Mac control's grant in the Mac app. Every list of tool groups there that has "mac" gets
 * "files" too, so nothing that could search loses it: an agent's groups, the narrower grants of a routine and of work
 * handed on, and those carried by a queued run, a step kept on its card and a consultation
 * (services/finance-farewell.ts lists them). Run once at start by the Mac app only (App.seed): on Faro Server «mac»
 * is its own desktop, which never held the search, and none of these is carried there (only its main agent gets the
 * search, as a new group).
 */
export const FILES_FROM_MAC = `
  UPDATE agents SET tools = json_insert(tools, '$[#]', 'files') WHERE ${addsFiles('agents.tools')};
  UPDATE tasks SET cap = json_insert(cap, '$[#]', 'files') WHERE ${addsFiles('tasks.cap')};
  UPDATE agent_tasks SET cap = json_insert(cap, '$[#]', 'files') WHERE ${addsFiles('agent_tasks.cap')};
  UPDATE run_queue SET opts = json_insert(opts, '$.cap[#]', 'files') WHERE ${addsFiles('run_queue.opts', '$.cap')};
  UPDATE approvals SET step = json_insert(step, '$.cap[#]', 'files') WHERE ${addsFiles('approvals.step', '$.cap')};
  UPDATE collaboration_requests SET payload = json_insert(payload, '$.cap[#]', 'files') WHERE ${addsFiles('collaboration_requests.payload', '$.cap')};`

export const MIGRATIONS: string[] = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE providers (
    id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    base_url TEXT,
    has_key INTEGER NOT NULL DEFAULT 0,
    extra TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'specialist',
    glyph TEXT NOT NULL,
    color TEXT NOT NULL,
    tagline TEXT NOT NULL DEFAULT '',
    persona TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    reasoning TEXT NOT NULL DEFAULT 'auto',
    tools TEXT NOT NULL DEFAULT '[]',
    notes TEXT NOT NULL DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'chat',
    summary TEXT NOT NULL DEFAULT '',
    summary_until INTEGER NOT NULL DEFAULT 0,
    reflected_until INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX conversations_agent ON conversations(agent_id, updated_at);

  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    context TEXT NOT NULL DEFAULT '',
    reasoning TEXT NOT NULL DEFAULT '',
    tool_calls TEXT,
    tool_call_id TEXT,
    tool_name TEXT,
    images TEXT,
    meta TEXT,
    usage TEXT,
    source TEXT NOT NULL DEFAULT 'app',
    hidden INTEGER NOT NULL DEFAULT 0,
    provider TEXT,
    model TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX messages_conversation ON messages(conversation_id, seq);

  CREATE TABLE memories (
    id TEXT PRIMARY KEY,
    agent_id TEXT,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    importance INTEGER NOT NULL DEFAULT 3,
    pinned INTEGER NOT NULL DEFAULT 0,
    source TEXT,
    use_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE memories_fts USING fts5(
    content, kind, content='memories', content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, content, kind) VALUES (new.rowid, new.content, new.kind);
  END;
  CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, kind) VALUES ('delete', old.rowid, old.content, old.kind);
  END;
  CREATE TRIGGER memories_au AFTER UPDATE OF content, kind ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, kind) VALUES ('delete', old.rowid, old.content, old.kind);
    INSERT INTO memories_fts(rowid, content, kind) VALUES (new.rowid, new.content, new.kind);
  END;

  CREATE TABLE profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    content TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    schedule TEXT NOT NULL,
    next_run_at TEXT,
    last_run_at TEXT,
    last_result TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    conversation_id TEXT,
    created_by TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE rules (
    id TEXT PRIMARY KEY,
    agent_id TEXT,
    category TEXT NOT NULL DEFAULT '*',
    tool TEXT NOT NULL DEFAULT '*',
    conditions TEXT NOT NULL DEFAULT '{}',
    effect TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    uses INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE approvals (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    conversation_id TEXT,
    tool TEXT NOT NULL,
    category TEXT NOT NULL,
    tier INTEGER NOT NULL,
    title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}',
    action TEXT NOT NULL DEFAULT '{}',
    action_hash TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    decided_at TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX approvals_status ON approvals(status, created_at);

  CREATE TABLE ledger (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    approval_id TEXT,
    rule_id TEXT,
    merchant TEXT NOT NULL,
    domain TEXT,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'authorized',
    vault_item TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE vault_items (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    domains TEXT NOT NULL DEFAULT '[]',
    username TEXT,
    brand TEXT,
    last4 TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    public_key TEXT,
    token_hash TEXT NOT NULL UNIQUE,
    secure_enclave INTEGER NOT NULL DEFAULT 0,
    revoked INTEGER NOT NULL DEFAULT 0,
    last_seen_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE pairings (
    secret_hash TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    agent_id TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    urgency TEXT NOT NULL DEFAULT 'normal',
    conversation_id TEXT,
    read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE activity (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    agent_id TEXT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    transport TEXT NOT NULL,
    command TEXT,
    args TEXT NOT NULL DEFAULT '[]',
    env_keys TEXT NOT NULL DEFAULT '[]',
    url TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  `,
  `
  ALTER TABLE memories ADD COLUMN embedding BLOB;
  ALTER TABLE memories ADD COLUMN embedding_model TEXT;
  `,
  `
  ALTER TABLE mcp_servers ADD COLUMN catalog_id TEXT;
  `,
  `
  ALTER TABLE conversations ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE ledger ADD COLUMN conversation_id TEXT;
  CREATE TABLE nonces (nonce TEXT PRIMARY KEY, expires_at TEXT NOT NULL);
  `,
  // Memory v2: provenance, temporal validity, people/place cards, episodes, real forgetting, frozen snapshots.
  `
  CREATE TABLE entities (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    aliases TEXT NOT NULL DEFAULT '[]',
    relation TEXT,
    card TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE memories ADD COLUMN subject_id TEXT;
  ALTER TABLE memories ADD COLUMN origin TEXT NOT NULL DEFAULT 'inferred';
  ALTER TABLE memories ADD COLUMN confidence REAL NOT NULL DEFAULT 0.5;
  ALTER TABLE memories ADD COLUMN evidence_count INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE memories ADD COLUMN useful_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE memories ADD COLUMN valid_from TEXT;
  ALTER TABLE memories ADD COLUMN valid_to TEXT;
  ALTER TABLE memories ADD COLUMN volatility TEXT NOT NULL DEFAULT 'stable';
  ALTER TABLE memories ADD COLUMN last_confirmed_at TEXT;
  ALTER TABLE memories ADD COLUMN superseded_by TEXT;
  ALTER TABLE memories ADD COLUMN sensitivity TEXT NOT NULL DEFAULT 'normal';
  ALTER TABLE memories ADD COLUMN source_message_id TEXT;
  ALTER TABLE memories ADD COLUMN evidence TEXT;
  UPDATE memories SET last_confirmed_at = updated_at, valid_from = created_at,
    origin = CASE WHEN source = 'user' THEN 'user_ui' WHEN source LIKE 'reflection:%' THEN 'inferred' ELSE 'stated' END,
    confidence = CASE WHEN source = 'user' THEN 1.0 WHEN source LIKE 'reflection:%' THEN 0.5 ELSE 0.8 END,
    sensitivity = CASE WHEN kind = 'health' THEN 'sensitive' ELSE 'normal' END,
    volatility = CASE WHEN content LIKE '%GB%' OR content LIKE '%espacio libre%' OR content LIKE '%precio%' THEN 'volatile' ELSE 'stable' END;
  CREATE INDEX memories_live ON memories(archived, superseded_by, valid_to);

  CREATE TABLE episodes (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    open_loops TEXT NOT NULL DEFAULT '[]',
    from_seq INTEGER NOT NULL,
    to_seq INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    embedding BLOB,
    embedding_model TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX episodes_conversation ON episodes(conversation_id, to_seq);
  CREATE VIRTUAL TABLE episodes_fts USING fts5(
    title, summary, content='episodes', content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER episodes_ai AFTER INSERT ON episodes BEGIN
    INSERT INTO episodes_fts(rowid, title, summary) VALUES (new.rowid, new.title, new.summary);
  END;
  CREATE TRIGGER episodes_ad AFTER DELETE ON episodes BEGIN
    INSERT INTO episodes_fts(episodes_fts, rowid, title, summary) VALUES ('delete', old.rowid, old.title, old.summary);
  END;
  CREATE TRIGGER episodes_au AFTER UPDATE OF title, summary ON episodes BEGIN
    INSERT INTO episodes_fts(episodes_fts, rowid, title, summary) VALUES ('delete', old.rowid, old.title, old.summary);
    INSERT INTO episodes_fts(rowid, title, summary) VALUES (new.rowid, new.title, new.summary);
  END;

  CREATE TABLE memory_tombstones (hash TEXT PRIMARY KEY, created_at TEXT NOT NULL);
  CREATE TABLE memory_spend (day TEXT PRIMARY KEY, usd REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0);

  ALTER TABLE conversations ADD COLUMN memory_snapshot TEXT NOT NULL DEFAULT '';
  ALTER TABLE conversations ADD COLUMN snapshot_at TEXT;
  ALTER TABLE conversations ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversations ADD COLUMN reflect_failures INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversations ADD COLUMN reflect_retry_at TEXT;
  ALTER TABLE messages ADD COLUMN recalled TEXT;
  `,
  // Hoy: the structured morning brief, proposals asked as questions, and which notices spend the alert budget.
  `
  CREATE TABLE briefs (
    id TEXT PRIMARY KEY,
    agent_id TEXT,
    date TEXT NOT NULL,
    headline TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX briefs_date ON briefs(date, created_at);
  ALTER TABLE tasks ADD COLUMN question TEXT;
  ALTER TABLE notifications ADD COLUMN kind TEXT NOT NULL DEFAULT 'notice';
  `,
  // Notices on every device: whether one alerted, what a lock screen may show, and when any device showed it.
  `
  ALTER TABLE notifications ADD COLUMN alert INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE notifications ADD COLUMN preview TEXT;
  ALTER TABLE notifications ADD COLUMN seen_at TEXT;
  CREATE INDEX notifications_unseen ON notifications(read, seen_at, created_at);
  `,
  // Forgetting survives rewording: the hashed key words of what was forgotten (never the words themselves).
  `ALTER TABLE memory_tombstones ADD COLUMN terms TEXT`,
  // Agents (docs/jueces/13), M0: who owns each memory, two-key sharing between agents, the broker's append-only
  // audit, per-agent skills, memory access and budget, and the capability a task scheduled for another agent keeps.
  `
  ALTER TABLE memories ADD COLUMN visibility TEXT;
  ALTER TABLE memories ADD COLUMN share_with TEXT NOT NULL DEFAULT '[]';
  UPDATE memories SET visibility = 'private' WHERE agent_id IS NOT NULL;
  CREATE INDEX memories_owner ON memories(agent_id, visibility);
  CREATE INDEX episodes_agent ON episodes(agent_id, ended_at);
  CREATE TABLE agent_grants (
    id TEXT PRIMARY KEY, owner_agent_id TEXT NOT NULL, peer_agent_id TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('ask','task','memory','board','*')),
    mode TEXT NOT NULL CHECK (mode IN ('none','read','write','readwrite')),
    tags TEXT NOT NULL DEFAULT '[]', include_unlabelled INTEGER NOT NULL DEFAULT 0,
    pair_id TEXT, expires_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX agent_grants_lookup ON agent_grants(owner_agent_id, peer_agent_id, scope);
  CREATE TABLE agent_audit (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL,
    from_agent_id TEXT, to_agent_id TEXT, task_id TEXT, chain TEXT NOT NULL DEFAULT '[]',
    allowed INTEGER NOT NULL, reason TEXT, revealed INTEGER NOT NULL DEFAULT 0,
    withheld INTEGER NOT NULL DEFAULT 0, sha256 TEXT, preview TEXT, created_at TEXT NOT NULL);
  CREATE TRIGGER agent_audit_append_only BEFORE UPDATE ON agent_audit
    BEGIN SELECT RAISE(ABORT, 'agent_audit solo admite inserciones'); END;
  ALTER TABLE agents ADD COLUMN skills TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE agents ADD COLUMN memory_access TEXT NOT NULL DEFAULT 'shared';
  ALTER TABLE agents ADD COLUMN daily_budget_usd REAL;
  ALTER TABLE tasks ADD COLUMN cap TEXT;
  `,
  // Agents, M1–M4: durable threads and tasks with A2A states, a typed mailbox, artifacts, boards, and the task
  // behind an approval, a thread's conversation and a handoff.
  `
  CREATE TABLE agent_threads (
    id TEXT PRIMARY KEY, requester_agent_id TEXT NOT NULL, worker_agent_id TEXT NOT NULL,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    paused INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE agent_tasks (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES agent_tasks(id) ON DELETE CASCADE, root_id TEXT NOT NULL,
    requester_agent_id TEXT NOT NULL, worker_agent_id TEXT NOT NULL,
    origin_conversation_id TEXT, origin_run_id TEXT, board_id TEXT,
    title TEXT NOT NULL, instructions TEXT NOT NULL, response_schema TEXT,
    state TEXT NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','working',
      'input-required','completed','failed','canceled','rejected')),
    outcome TEXT, mode TEXT NOT NULL DEFAULT 'await' CHECK (mode IN ('await','notify')),
    on_done TEXT NOT NULL DEFAULT 'resume' CHECK (on_done IN ('resume','inbox','person')),
    priority INTEGER NOT NULL DEFAULT 1, depth INTEGER NOT NULL DEFAULT 1,
    chain TEXT NOT NULL DEFAULT '[]', cap TEXT NOT NULL DEFAULT '[]',
    tainted INTEGER NOT NULL DEFAULT 0, effect_started INTEGER NOT NULL DEFAULT 0,
    budget_usd REAL NOT NULL, usage TEXT NOT NULL DEFAULT '{}',
    attempts INTEGER NOT NULL DEFAULT 0, dedupe_key TEXT NOT NULL, deadline_at TEXT,
    result TEXT, result_data TEXT, error TEXT, delivered_at TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT);
  CREATE INDEX agent_tasks_queue ON agent_tasks(state, priority DESC, created_at);
  CREATE INDEX agent_tasks_root ON agent_tasks(root_id);
  CREATE UNIQUE INDEX agent_tasks_open ON agent_tasks(dedupe_key)
    WHERE state IN ('submitted','working','input-required');
  CREATE TABLE agent_messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
    task_id TEXT REFERENCES agent_tasks(id) ON DELETE CASCADE,
    from_agent_id TEXT, to_agent_id TEXT,
    type TEXT NOT NULL CHECK (type IN ('request','reply','inform','progress',
      'input-request','input-reply','handoff','cancel','error')),
    body TEXT NOT NULL DEFAULT '', data TEXT, artifacts TEXT NOT NULL DEFAULT '[]',
    tainted INTEGER NOT NULL DEFAULT 0, delivered_at TEXT, created_at TEXT NOT NULL);
  CREATE INDEX agent_messages_inbox ON agent_messages(to_agent_id, delivered_at);
  CREATE INDEX agent_messages_task ON agent_messages(task_id, seq);
  CREATE TABLE agent_artifacts (
    id TEXT PRIMARY KEY, task_id TEXT REFERENCES agent_tasks(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL DEFAULT 'text/markdown',
    content TEXT, file TEXT, tainted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
  CREATE TABLE boards (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '',
    owner_agent_id TEXT, created_at TEXT NOT NULL, closed_at TEXT);
  CREATE TABLE board_members (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner','writer','reader')),
    read_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (board_id, agent_id));
  CREATE TABLE board_posts (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, agent_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('note','claim','result','question','decision')),
    body TEXT NOT NULL CHECK (length(body) <= 500), claim_key TEXT,
    tainted INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE UNIQUE INDEX board_claims ON board_posts(board_id, claim_key) WHERE kind = 'claim';
  ALTER TABLE approvals ADD COLUMN task_id TEXT;
  ALTER TABLE conversations ADD COLUMN thread_id TEXT;
  ALTER TABLE conversations ADD COLUMN handoff_from TEXT;
  `,
  // Every model call's cost: reserved before it is sent, settled after (services/budget.ts). Survives restarts.
  `
  CREATE TABLE model_spend (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    day TEXT NOT NULL,
    month TEXT NOT NULL,
    agent_id TEXT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'chat',
    state TEXT NOT NULL CHECK (state IN ('reserved','settled','kept')),
    reserved_usd REAL NOT NULL DEFAULT 0,
    cost_usd REAL,
    unknown INTEGER NOT NULL DEFAULT 0,
    price_source TEXT,
    input INTEGER NOT NULL DEFAULT 0,
    cached INTEGER NOT NULL DEFAULT 0,
    cache_write INTEGER NOT NULL DEFAULT 0,
    output INTEGER NOT NULL DEFAULT 0,
    settled_at TEXT
  );
  CREATE INDEX model_spend_day ON model_spend(day, agent_id);
  CREATE INDEX model_spend_month ON model_spend(month, agent_id);
  `,
  // Proactivity (docs/jueces/16, after DeepSeek's dsh-superagent): why each proactive task exists (its mandate),
  // and every judgment about one, with its reason. A decision goes with the conversation it quotes.
  `
  ALTER TABLE tasks ADD COLUMN mandate TEXT;
  CREATE TABLE proactive_decisions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    agent_id TEXT,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    task_id TEXT,
    outcome TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'observe',
    policy TEXT NOT NULL DEFAULT '',
    rules TEXT NOT NULL DEFAULT '[]',
    title TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '',
    due_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX proactive_decisions_at ON proactive_decisions(created_at);
  `,
  // Proactivity v2 (docs/proactividad-v2.md): the person's presence (her rhythm is learned from it), questions with
  // options, the checks an agent plans for itself, automation proposals she answered, and notices with a triage
  // level, a subject (one live notice per subject) and the digest that bundled them.
  `
  ALTER TABLE notifications ADD COLUMN nivel TEXT;
  ALTER TABLE notifications ADD COLUMN why TEXT;
  ALTER TABLE notifications ADD COLUMN thread TEXT;
  ALTER TABLE notifications ADD COLUMN replaced_by TEXT;
  ALTER TABLE notifications ADD COLUMN digest_id TEXT;
  ALTER TABLE notifications ADD COLUMN data TEXT;
  CREATE INDEX notifications_thread ON notifications(thread, created_at);
  CREATE TABLE presence (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    device TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT 'active'
  );
  CREATE INDEX presence_at ON presence(at);
  CREATE TABLE asks (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    conversation_id TEXT,
    origin_conversation_id TEXT,
    thread TEXT NOT NULL,
    question TEXT NOT NULL,
    why TEXT NOT NULL DEFAULT '',
    options TEXT NOT NULL DEFAULT '[]',
    nivel TEXT NOT NULL DEFAULT 'resumen',
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','expired','withdrawn')),
    answer TEXT,
    later_at TEXT,
    notification_id TEXT,
    routine TEXT,
    tainted INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX asks_status ON asks(status, created_at);
  CREATE INDEX asks_thread ON asks(thread, created_at);
  CREATE TABLE checks (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    conversation_id TEXT,
    due_at TEXT NOT NULL,
    reason TEXT NOT NULL,
    what TEXT NOT NULL,
    private INTEGER NOT NULL DEFAULT 1,
    tainted INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','skipped','failed')),
    result TEXT,
    ran_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX checks_due ON checks(status, due_at);
  CREATE TABLE automation_proposals (
    id TEXT PRIMARY KEY,
    signature TEXT NOT NULL,
    title TEXT NOT NULL,
    agent_id TEXT,
    ask_id TEXT,
    status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','declined','answered','expired','withdrawn')),
    created_at TEXT NOT NULL,
    answered_at TEXT
  );
  `,
  // Each agent's own passwords and cards (services/vault.ts): who may use each item of the Cofre. What was saved
  // before stays usable by the main agent and by every agent that already used it — signed in with it (activity),
  // was approved to (approvals) or paid with it (ledger) — so no agent loses an account it relied on, and the Cofre
  // says once that this changed (vault.grantsNotice).
  `
  CREATE TABLE vault_grants (
    item_id TEXT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (item_id, agent_id)
  );
  CREATE INDEX vault_grants_agent ON vault_grants(agent_id);
  INSERT OR IGNORE INTO vault_grants (item_id, agent_id, created_at)
    SELECT v.id, a.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM vault_items v JOIN agents a ON a.role = 'main' AND a.archived = 0;
  INSERT OR IGNORE INTO vault_grants (item_id, agent_id, created_at)
    SELECT DISTINCT v.id, l.agent_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM ledger l
    JOIN vault_items v ON v.id = l.vault_item JOIN agents a ON a.id = l.agent_id AND a.archived = 0;
  INSERT OR IGNORE INTO vault_grants (item_id, agent_id, created_at)
    SELECT DISTINCT v.id, x.agent_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM activity x
    JOIN vault_items v ON v.kind = 'login' AND x.kind = 'credentials' AND substr(x.title, 1, length('Usó la cuenta ' || v.label || ' en ')) = 'Usó la cuenta ' || v.label || ' en '
    JOIN agents a ON a.id = x.agent_id AND a.archived = 0
    WHERE EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(v.domains) THEN v.domains ELSE '[]' END) d
      WHERE substr(x.title, length('Usó la cuenta ' || v.label || ' en ') + 1) = d.value
         OR substr(x.title, length('Usó la cuenta ' || v.label || ' en ') + 1) LIKE '%.' || d.value);
  INSERT OR IGNORE INTO vault_grants (item_id, agent_id, created_at)
    SELECT DISTINCT v.id, p.agent_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM approvals p
    JOIN vault_items v ON v.kind = 'login' AND p.tool = 'browser_fill_login' AND p.status = 'approved'
      AND (CASE WHEN json_valid(p.details) THEN json_extract(p.details, '$.Cuenta') END) = v.label
    JOIN agents a ON a.id = p.agent_id AND a.archived = 0
    WHERE EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(v.domains) THEN v.domains ELSE '[]' END) d
      WHERE (CASE WHEN json_valid(p.details) THEN json_extract(p.details, '$.Sitio') END) = d.value
         OR (CASE WHEN json_valid(p.details) THEN json_extract(p.details, '$.Sitio') END) LIKE '%.' || d.value);
  INSERT OR REPLACE INTO settings (key, value)
    SELECT 'vault.grantsNotice', json_object('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'items', COUNT(*)) FROM vault_items HAVING COUNT(*) > 0;
  `,
  // Who knows each memory (memory/scope.ts): the agents one of hers is kept for (NULL = all of them), the agent that
  // learned it, the topic of a sensitive one, and the sensitive topics the person lets each agent know. Existing
  // memories are classified once at startup (migrateMemoryScopes); nothing is deleted.
  `
  ALTER TABLE memories ADD COLUMN audience TEXT;
  ALTER TABLE memories ADD COLUMN learned_by TEXT;
  ALTER TABLE memories ADD COLUMN sensitive_category TEXT;
  ALTER TABLE agents ADD COLUMN sensitive_ok TEXT NOT NULL DEFAULT '[]';
  `,
  // What waits in a conversation's queue survives a quit or a crash (agents/runtime.ts): her messages, results coming
  // back and approved steps, with what a turn had begun doing when it was cut (`acting`: the step running outside
  // Faro right now; `acted`: some step did). An approved step keeps what is needed to run it again (`step`) and how
  // far it got (`step_state`: asked · queued · running · done · dropped). Forgetting overwrites the search indexes too.
  `
  CREATE TABLE run_queue (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    input TEXT NOT NULL DEFAULT '{}',
    opts TEXT NOT NULL DEFAULT '{}',
    routine_id TEXT,
    approvals TEXT,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running')),
    acting TEXT,
    acted INTEGER NOT NULL DEFAULT 0,
    started_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX run_queue_order ON run_queue(created_at);
  ALTER TABLE approvals ADD COLUMN step TEXT;
  ALTER TABLE approvals ADD COLUMN step_state TEXT;
  INSERT INTO memories_fts(memories_fts, rank) VALUES ('secure-delete', 1);
  INSERT INTO episodes_fts(episodes_fts, rank) VALUES ('secure-delete', 1);
  INSERT INTO memories_fts(memories_fts) VALUES ('rebuild');
  INSERT INTO episodes_fts(episodes_fts) VALUES ('rebuild');
  `,
  // Paired devices (api/auth.ts): the tailnet node each one reaches the Mac from, how it paired, and why it stopped
  // being trusted; pairing codes keep their mode ('tailscale' codes are redeemed only through faro-tsnet). Phones
  // paired before keep their token and stay paired: how they connect (and their node) is learnt on first use.
  `
  ALTER TABLE devices ADD COLUMN tailnet_node TEXT;
  ALTER TABLE devices ADD COLUMN tailnet_user TEXT;
  ALTER TABLE devices ADD COLUMN paired_via TEXT;
  ALTER TABLE devices ADD COLUMN revoked_at TEXT;
  ALTER TABLE devices ADD COLUMN revoked_reason TEXT;
  ALTER TABLE devices ADD COLUMN replaces TEXT;
  ALTER TABLE pairings ADD COLUMN mode TEXT;
  `,
  // Habilidades (docs/hermes/04-diseno.md), after Hermes Agent's skills: each agent's own procedures (a SKILL.md
  // each), their supporting files, every change with its content before and after (Hermes' ledger), what the person
  // deleted (never learned again), and per conversation where the automatic review counts from, read up to, whether
  // a review is owed, where untrusted content began and where content carried from an incognito chat ends. Rows one
  // agent writes for another (tasks, routines, messages, board posts) remember whether they came from incognito.
  // Existing conversations start counting now: old history never triggers a review.
  `
  CREATE TABLE skills (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    category TEXT,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    content TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('review','turn','curator')),
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','stale','archived')),
    pinned INTEGER NOT NULL DEFAULT 0,
    sensitive_category TEXT,
    use_count INTEGER NOT NULL DEFAULT 0,
    view_count INTEGER NOT NULL DEFAULT 0,
    patch_count INTEGER NOT NULL DEFAULT 0,
    patch_generation INTEGER NOT NULL DEFAULT 0,
    last_reused_patch_generation INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    last_viewed_at TEXT,
    last_patched_at TEXT,
    routines TEXT NOT NULL DEFAULT '[]',
    absorbed_into TEXT,
    archived_by TEXT CHECK (archived_by IN ('curator','person','turn','system')),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX skills_live_name ON skills(agent_id, name) WHERE state != 'archived';
  CREATE INDEX skills_agent_state ON skills(agent_id, state);
  CREATE TABLE skill_files (
    skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (skill_id, path)
  );
  CREATE TABLE skill_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    skill_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    actor TEXT NOT NULL CHECK (actor IN ('review','turn','curator','person','system')),
    action TEXT NOT NULL,
    run_id TEXT,
    conversation_id TEXT,
    before TEXT,
    after TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX skill_events_skill ON skill_events(skill_id, seq);
  CREATE TABLE skill_tombstones (
    agent_id TEXT NOT NULL,
    name_hash TEXT NOT NULL,
    terms TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, name_hash)
  );
  ALTER TABLE conversations ADD COLUMN skill_nudge_seq INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversations ADD COLUMN skill_reviewed_until INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversations ADD COLUMN skill_review_due INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversations ADD COLUMN skill_blocked_seq INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversations ADD COLUMN tainted_from_seq INTEGER;
  ALTER TABLE agent_tasks ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agent_messages ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE board_posts ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0;
  UPDATE conversations SET
    skill_nudge_seq = COALESCE((SELECT MAX(seq) FROM messages m WHERE m.conversation_id = conversations.id), 0),
    skill_reviewed_until = COALESCE((SELECT MAX(seq) FROM messages m WHERE m.conversation_id = conversations.id), 0);
  UPDATE conversations SET tainted_from_seq = 0 WHERE tainted = 1;
  `,
  // Proactivity in depth (docs/profundidad/02-proactividad.md): a question remembers where it came from and why it
  // wanted to ring (so a held one rings later, or reaches the next digest), whether a device showed it or she wrote in
  // its chat (only then is an unanswered one «ignored»), and what came of her answer; a check may be bound to its
  // hour; every background pass leaves one row without content (what it cost and what it did) for Ajustes.
  `
  ALTER TABLE asks ADD COLUMN origin TEXT;
  ALTER TABLE asks ADD COLUMN why_now TEXT;
  ALTER TABLE asks ADD COLUMN night TEXT;
  ALTER TABLE asks ADD COLUMN seen_at TEXT;
  ALTER TABLE asks ADD COLUMN replied_at TEXT;
  ALTER TABLE asks ADD COLUMN outcome TEXT;
  ALTER TABLE checks ADD COLUMN strict INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE background_runs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    agent_id TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    status TEXT NOT NULL,
    steps INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL,
    notified INTEGER NOT NULL DEFAULT 0,
    asked INTEGER NOT NULL DEFAULT 0,
    planned INTEGER NOT NULL DEFAULT 0,
    refused INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX background_runs_started ON background_runs(started_at);
  `,
  // Memory scopes in depth (docs/profundidad/03-memoria-independencia.md): an episode follows the rule of the memories
  // behind it — its delicate topic, and which memories came from its stretch — so it reaches only the agents that may
  // know them and leaves when they are forgotten. A tombstone keeps the hashed delicate cues of what was forgotten, so
  // a reflection already running cannot write it back in other words. Existing episodes are labelled once at startup.
  `
  ALTER TABLE episodes ADD COLUMN sensitivity TEXT NOT NULL DEFAULT 'normal';
  ALTER TABLE episodes ADD COLUMN sensitive_category TEXT;
  ALTER TABLE episodes ADD COLUMN memory_ids TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE memory_tombstones ADD COLUMN cues TEXT;
  `,
  // Habilidades in depth (docs/profundidad/01-habilidades.md): what she taught (a review run because she asked, or a
  // correction of hers) is never archived by the curator (H6); the topic a writer declared for a skill (H2); its
  // size at the last consolidation, so one that only grows gets slimmed (H14); the run that last counted a use, so
  // loading it and its files in one turn is one use (H8). Existing skills start from their current size.
  `
  ALTER TABLE skills ADD COLUMN taught INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE skills ADD COLUMN declared_topic TEXT;
  ALTER TABLE skills ADD COLUMN base_size INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE skills ADD COLUMN last_use_run TEXT;
  UPDATE skills SET base_size = length(content) + COALESCE((SELECT SUM(length(f.content)) FROM skill_files f WHERE f.skill_id = skills.id), 0);
  `,
  // Custodia (docs/arquitectura/01-roadmap.md F1): a login can expire on its own, and the Cofre counts when each one
  // was last used so a stale permission shows. Both are bookkeeping: the password stays where it was (secrets).
  `
  ALTER TABLE vault_items ADD COLUMN expires_at TEXT;
  CREATE INDEX vault_items_expiry ON vault_items(expires_at);
  CREATE TABLE vault_use (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL,
    agent_id TEXT,
    reason TEXT,
    result TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX vault_use_item ON vault_use(item_id, created_at);
  `,
  // Following with a source, and the doctor of checks (docs/proactividad-v3.md §1, §3): what a check depends on and
  // the revision it already saw (a calendar event, a connector), what would end it in the agent's words, how many
  // times it ran and when it started, and how many of those runs told or asked the person something (the improductive
  // detector). background_runs needs no column: its status is free text and 'abandoned' is just a value.
  `
  ALTER TABLE checks ADD COLUMN source TEXT;
  ALTER TABLE checks ADD COLUMN done_when TEXT;
  ALTER TABLE checks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE checks ADD COLUMN last_attempt_at TEXT;
  ALTER TABLE checks ADD COLUMN notified INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE checks ADD COLUMN asked INTEGER NOT NULL DEFAULT 0;
  `,
  // Documents attached to a message in the chat (services/attachments.ts): [{ id, name, mime, size, kind, read,
  // chars }], like `images`. The files themselves are in media/ (fil_…), with the text read out of each (.txt).
  `
  ALTER TABLE messages ADD COLUMN files TEXT;
  `,
  // What a task that runs when something changes has seen so far (services/agenda.ts): hashes of the lines its
  // look showed, its failures in a row and how many times it woke the agent today.
  `
  ALTER TABLE tasks ADD COLUMN watch TEXT;
  `,
  // Work one agent hands another remembers whether what asked for it was her or something Faro did by itself (a
  // routine, a look): its turns are written in the ledger of unattended work only then (agents/runtime.ts).
  `
  ALTER TABLE agent_tasks ADD COLUMN unattended INTEGER NOT NULL DEFAULT 0;
  `,
  // A model call made for something Faro started by itself (agents/runtime.ts opts.alone): its daily cap counts these.
  `
  ALTER TABLE model_spend ADD COLUMN alone INTEGER NOT NULL DEFAULT 0;
  `,
  // A check whose pass failed waits for another try (services/vigia.ts): not before this moment.
  `
  ALTER TABLE checks ADD COLUMN retry_at TEXT;
  `,
  // Deleting or forgetting a chat looks for what other chats took from it (a recalled transcript, the continuity
  // lines in a message's context): only the messages that can hold that, not every row of a large history.
  `
  CREATE INDEX IF NOT EXISTS messages_with_context ON messages(seq) WHERE context != '';
  CREATE INDEX IF NOT EXISTS messages_recalled_chat ON messages(seq) WHERE tool_name = 'conversation_recall';
  `,
  // A check planned again from its own pass carries the looks of the rows before it (services/vigia.ts carryChain),
  // apart from its own attempts, which count its retries and its lease. A look is a pass that ended.
  `
  ALTER TABLE checks ADD COLUMN looks INTEGER NOT NULL DEFAULT 0;
  `,
  // Hoy and the hourly pass read these tables whole on every call: the newest notices, one chat's notices and
  // activity (the delete of an incognito chat), and the tasks due. Nothing is deleted; the reads are bounded.
  `
  CREATE INDEX IF NOT EXISTS notifications_created ON notifications(created_at);
  CREATE INDEX IF NOT EXISTS notifications_conversation ON notifications(conversation_id);
  CREATE INDEX IF NOT EXISTS tasks_due ON tasks(enabled, next_run_at);
  CREATE INDEX IF NOT EXISTS activity_conversation ON activity(json_extract(detail, '$.conversationId')) WHERE json_valid(detail);
  `,
  // A local stand-in is only for an unconditional reminder, never guessed from a task's words.
  `ALTER TABLE tasks ADD COLUMN reminder INTEGER NOT NULL DEFAULT 0;`,
  // The agents Faro proposes for a theme she keeps coming back to (services/agent-suggestions.ts), once per theme:
  // what it noticed and the agent its card shows, how she answered, and the hashes that keep «never again» after a
  // forget scrubs the words. Its question is an ask that points to it.
  `
  CREATE TABLE agent_suggestions (
    id TEXT PRIMARY KEY,
    signature TEXT NOT NULL,
    hashes TEXT NOT NULL DEFAULT '[]',
    theme TEXT NOT NULL,
    category TEXT,
    spec TEXT,
    token TEXT,
    evidence TEXT NOT NULL DEFAULT '{}',
    ask_id TEXT,
    agent_id TEXT,
    conversation_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted', 'declined', 'answered', 'expired', 'withdrawn', 'covered', 'forgotten', 'skipped')),
    reason TEXT,
    created_at TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX agent_suggestions_status ON agent_suggestions(status, created_at);
  ALTER TABLE asks ADD COLUMN agent_suggestion TEXT;
  `,
  // Who named a chat (agents/titles.ts): 'words' (her first words, cut, or «Bienvenida»: a name that stands until Faro
  // gives a short one), 'faro' (a short title Faro gave it) or 'person' (she renamed it: Faro never does again); NULL
  // for the rest (older chats, tasks). Where its last automatic title was given, and the one before it, so a title
  // follows the chat without going back and forth.
  `
  ALTER TABLE conversations ADD COLUMN title_by TEXT;
  ALTER TABLE conversations ADD COLUMN titled_seq INTEGER;
  ALTER TABLE conversations ADD COLUMN title_before TEXT NOT NULL DEFAULT '';
  `,
  // A task Faro set by itself, outside a turn of hers (services/basics.ts isHers): its notices never pass as her alarms.
  // Older tasks did not say where they were set: they stay as they were, hers unless they carry a mandate.
  `ALTER TABLE tasks ADD COLUMN own INTEGER NOT NULL DEFAULT 0;`,
  // A held question remembers whether she asked for it (services/attention.ts redeliverHeld): when it rings later it
  // keeps her bounds (taintedHersSince, urgency, not counted as Faro's own initiative).
  `ALTER TABLE asks ADD COLUMN hers INTEGER NOT NULL DEFAULT 0;`,
  // Her bank data follows what read it, not the agent (services/bank-context.ts): what a conversation, a task, a
  // message, a post, an artifact, a memory, a routine or a check carries of it (0 nothing, 1 balances, 2 movements).
  // The old label per agent (setting banking.exposure) is turned into these once at startup.
  `
  ALTER TABLE conversations ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agent_tasks ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agent_messages ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE board_posts ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agent_artifacts ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE memories ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE checks ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  `,
  // Persistent compact task progress per conversation (shared/task-progress.ts, agents/runtime.ts): survives
  // compaction and restarts so long multi-step turns keep done/pending/lastVerified/currentStep without prompt bloat.
  `ALTER TABLE conversations ADD COLUMN task_progress TEXT;`,
  // Her bank data by where it was written (services/bank-context.ts): a skill as the conversations it was written from,
  // each line of an agent's notebook as the one it was noted in (by a hash of the line: its words stay in the notebook
  // only), and a payment made from an incognito chat, which «según tus registros» never tells (services/own-activity.ts).
  // A payment already kept whose chat is gone may have been one: it is not told either.
  `
  ALTER TABLE skills ADD COLUMN bank INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN notes_bank TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE ledger ADD COLUMN incognito INTEGER NOT NULL DEFAULT 0;
  UPDATE ledger SET incognito = 1 WHERE conversation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = ledger.conversation_id AND c.incognito = 0);
  `,
  // A question whose wish to ring came with news of a conversation of hers (services/attention.ts deliverNotice): that
  // conversation, whose day's count judges the question when it rings later (redeliverHeld), and is spent by it.
  `ALTER TABLE asks ADD COLUMN news_by TEXT;`,
  // Find a routed send after a reconnect or restart before deciding its topic again.
  `CREATE INDEX IF NOT EXISTS messages_user_request ON messages(json_extract(meta, '$.requestId'))
   WHERE role='user' AND meta IS NOT NULL AND json_valid(meta) AND json_extract(meta, '$.requestId') IS NOT NULL;`,
  // Keep old transcripts and the origin of the request. Future runs get a dedicated room.
  `
  ALTER TABLE tasks ADD COLUMN origin_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;
  ALTER TABLE tasks ADD COLUMN notify_on_completion INTEGER NOT NULL DEFAULT 0;
  UPDATE tasks SET origin_conversation_id = conversation_id, notify_on_completion = 1,
    bank = MAX(bank, (SELECT bank FROM conversations WHERE id = tasks.conversation_id)),
    tainted = MAX(tainted, (SELECT tainted FROM conversations WHERE id = tasks.conversation_id)),
    incognito = MAX(incognito, (SELECT incognito FROM conversations WHERE id = tasks.conversation_id))
    WHERE EXISTS (SELECT 1 FROM conversations WHERE id = tasks.conversation_id AND kind = 'chat' AND agent_id = tasks.agent_id);
  -- A first run of the old version did not bind the room until completion.
  -- Recover its durable owner before allocating anything, including a watch awaiting retry.
  UPDATE tasks SET conversation_id = COALESCE(
    (SELECT c.id FROM run_queue q JOIN conversations c ON c.id = q.conversation_id
     WHERE q.routine_id = tasks.id AND q.kind = 'scheduled' AND c.kind = 'task' AND c.agent_id = tasks.agent_id
     ORDER BY q.created_at DESC LIMIT 1),
    (SELECT c.id FROM conversations c WHERE c.id = json_extract(CASE WHEN json_valid(tasks.watch) THEN tasks.watch END, '$.goOn.conversationId')
     AND c.kind = 'task' AND c.agent_id = tasks.agent_id))
    WHERE conversation_id IS NULL;
  -- Older versions could create an ordinary room for an incognito run. Protect its historical messages.
  UPDATE conversations SET incognito = 1 WHERE kind = 'task' AND incognito = 0 AND EXISTS (
    SELECT 1 FROM tasks t WHERE t.conversation_id = conversations.id AND t.agent_id = conversations.agent_id AND t.incognito = 1);
  CREATE TEMP TABLE routine_rooms AS
    SELECT id AS task_id, 'cnv_' || lower(hex(randomblob(12))) AS room FROM tasks
    WHERE enabled = 1 AND (origin_conversation_id IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM conversations c WHERE c.id = tasks.conversation_id AND c.kind = 'task' AND c.agent_id = tasks.agent_id AND c.incognito = tasks.incognito));
  INSERT INTO conversations (id, agent_id, kind, title, incognito, tainted, bank, created_at, updated_at)
    SELECT r.room, t.agent_id, 'task', t.title, t.incognito, t.tainted, t.bank, t.created_at, t.updated_at
    FROM routine_rooms r JOIN tasks t ON t.id = r.task_id;
  UPDATE tasks SET conversation_id = (SELECT room FROM routine_rooms WHERE task_id = tasks.id)
    WHERE id IN (SELECT task_id FROM routine_rooms);
  DROP TABLE routine_rooms;
  CREATE INDEX IF NOT EXISTS tasks_conversation_agent ON tasks(conversation_id, agent_id);
  CREATE INDEX IF NOT EXISTS messages_pending_task_input ON messages(conversation_id, seq)
    WHERE source = 'task-followup' AND json_valid(meta) AND json_extract(meta, '$.queued') = 1;
  `,
  // An explicit one-off assignment keeps its real output in its own room. A topic indexes that output by id.
  `ALTER TABLE tasks ADD COLUMN assignment_state TEXT;
   ALTER TABLE tasks ADD COLUMN result_branch_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;
   ALTER TABLE tasks ADD COLUMN result_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL;
   CREATE INDEX tasks_result_branch ON tasks(result_branch_id, result_message_id) WHERE result_branch_id IS NOT NULL;`,
  // A device retry cannot recreate an assignment whose original instruction she deliberately erased.
  `CREATE TABLE task_assignment_receipts (
     agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, key_digest TEXT NOT NULL,
     message_id TEXT REFERENCES messages(id) ON DELETE SET NULL, PRIMARY KEY(agent_id, key_digest)
   ) WITHOUT ROWID;`,
  // An unresolved choice contains no draft, titles, instructions or authority to run a task.
  `CREATE TABLE task_followup_choices (
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    request_digest TEXT NOT NULL, text_digest TEXT NOT NULL,
    origin_id TEXT REFERENCES conversations(id) ON DELETE SET NULL, origin_tainted INTEGER NOT NULL,
    offered_ids TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(agent_id, request_digest)
  ) WITHOUT ROWID;
  CREATE INDEX task_choices_age ON task_followup_choices(created_at);`,
  // NULL identifies older records: positive cached tokens are known, a stored zero had two meanings.
  `ALTER TABLE model_spend ADD COLUMN cache_read_reported INTEGER CHECK(cache_read_reported IN (0,1));`,
  `CREATE TABLE research_checkpoints (
    message_seq INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
    call_id TEXT NOT NULL, saved_at INTEGER NOT NULL,
    snapshot TEXT NOT NULL CHECK(json_valid(snapshot) AND length(CAST(snapshot AS BLOB)) <= 196608),
    PRIMARY KEY (message_seq, call_id)
  ) WITHOUT ROWID;
  CREATE INDEX research_checkpoints_age ON research_checkpoints(saved_at);
  CREATE VIEW private_research_rooms(room) AS
    SELECT id FROM conversations WHERE incognito <> 0 OR bank <> 0
    UNION ALL SELECT t.conversation_id FROM tasks t LEFT JOIN conversations origin ON origin.id = t.origin_conversation_id
      WHERE t.incognito <> 0 OR t.bank <> 0 OR origin.incognito <> 0 OR origin.bank <> 0
    UNION ALL SELECT h.conversation_id FROM agent_threads h JOIN agent_tasks t ON t.thread_id = h.id
      LEFT JOIN conversations origin ON origin.id = t.origin_conversation_id
      LEFT JOIN agent_tasks parent ON parent.id = t.parent_id LEFT JOIN agent_tasks root ON root.id = t.root_id
      LEFT JOIN conversations parent_origin ON parent_origin.id = parent.origin_conversation_id
      LEFT JOIN conversations root_origin ON root_origin.id = root.origin_conversation_id
      WHERE t.incognito <> 0 OR t.bank <> 0 OR origin.incognito <> 0 OR origin.bank <> 0
        OR parent.incognito <> 0 OR parent.bank <> 0 OR root.incognito <> 0 OR root.bank <> 0
        OR parent_origin.incognito <> 0 OR parent_origin.bank <> 0 OR root_origin.incognito <> 0 OR root_origin.bank <> 0;
  ${researchPrivacyTriggers}
  CREATE TRIGGER research_message_changed AFTER UPDATE OF conversation_id, tool_calls, role, source, hidden ON messages
    WHEN NEW.conversation_id IS NOT OLD.conversation_id OR NEW.tool_calls IS NOT OLD.tool_calls
      OR NEW.role IS NOT OLD.role OR NEW.source IS NOT OLD.source OR NEW.hidden IS NOT OLD.hidden
    BEGIN DELETE FROM research_checkpoints WHERE message_seq = OLD.seq; END;
  CREATE TRIGGER research_tool_answered AFTER INSERT ON messages
    WHEN NEW.role = 'tool' AND EXISTS (SELECT 1 FROM research_checkpoints WHERE call_id = NEW.tool_call_id)
    BEGIN
      DELETE FROM research_checkpoints WHERE call_id = NEW.tool_call_id AND message_seq = (
        SELECT m.seq FROM messages m WHERE m.conversation_id = NEW.conversation_id AND m.seq < NEW.seq AND m.role = 'assistant'
          AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(m.tool_calls) THEN m.tool_calls END) j
                      WHERE json_extract(CASE WHEN j.type = 'object' THEN j.value END, '$.id') = NEW.tool_call_id)
        ORDER BY m.seq DESC LIMIT 1);
    END;
  CREATE TRIGGER research_forgotten_insert AFTER INSERT ON memory_tombstones BEGIN DELETE FROM research_checkpoints; END;
  CREATE TRIGGER research_forgotten_update AFTER UPDATE ON memory_tombstones BEGIN DELETE FROM research_checkpoints; END;`,
  // A look Faro repeats by itself (services/vigia.ts repeatChecks): every how many minutes and from which first hour,
  // as JSON. And what its looks cost along its chain, with how many of them had a cost of their own (a look the vigía
  // took in has none): what the agent reads to pace itself. And the habit of hers a look took on (automations.ts
  // habitIn): its key words hashed, never her words.
  `
  ALTER TABLE checks ADD COLUMN repeat TEXT;
  ALTER TABLE checks ADD COLUMN cost_usd REAL NOT NULL DEFAULT 0;
  ALTER TABLE checks ADD COLUMN priced INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE checks ADD COLUMN habit TEXT;
  `,
  // The file search tool's new name (find_files): a rule kept for it still applies. Which lists of tools get its new
  // group is carried at start, which knows the host (FILES_FROM_MAC, App.seed).
  `
  UPDATE rules SET tool = 'find_files' WHERE tool = 'mac_find_files';
  `,
  // NULL is unread. A finished local review records skill IDs only, tied to the lifespan of the episode.
  `ALTER TABLE episodes ADD COLUMN skill_summary_source INTEGER CHECK(skill_summary_source IN (0, 1));
   ALTER TABLE episodes ADD COLUMN skill_summary_evidence TEXT CHECK(skill_summary_evidence IS NULL OR (json_valid(skill_summary_evidence) AND json_type(skill_summary_evidence) = 'array'));
   CREATE TRIGGER episode_skill_evidence_changed AFTER UPDATE OF title, summary, conversation_id, agent_id, from_seq, to_seq ON episodes
   WHEN OLD.title IS NOT NEW.title OR OLD.summary IS NOT NEW.summary OR OLD.conversation_id IS NOT NEW.conversation_id
     OR OLD.agent_id IS NOT NEW.agent_id OR OLD.from_seq IS NOT NEW.from_seq OR OLD.to_seq IS NOT NEW.to_seq
   BEGIN UPDATE episodes SET skill_summary_evidence = NULL, skill_summary_source = NULL WHERE id = NEW.id; END;
   CREATE TRIGGER episode_skill_source_erased AFTER DELETE ON messages BEGIN
     UPDATE episodes SET skill_summary_source = 0, skill_summary_evidence = '[]'
       WHERE conversation_id = OLD.conversation_id AND OLD.seq BETWEEN from_seq AND to_seq;
   END;
   CREATE TRIGGER episode_skill_source_changed AFTER UPDATE OF content, role, source, hidden, conversation_id, images, files, tool_calls, meta ON messages
     WHEN OLD.content IS NOT NEW.content OR OLD.role IS NOT NEW.role OR OLD.source IS NOT NEW.source
       OR OLD.hidden IS NOT NEW.hidden OR OLD.conversation_id IS NOT NEW.conversation_id OR OLD.images IS NOT NEW.images
       OR OLD.files IS NOT NEW.files OR OLD.tool_calls IS NOT NEW.tool_calls OR (OLD.meta IS NOT NEW.meta AND
         (CASE WHEN json_valid(OLD.meta) THEN COALESCE(json_extract(OLD.meta, '$.taintedOrder'), 0) ELSE OLD.meta IS NOT NULL END)
         IS NOT (CASE WHEN json_valid(NEW.meta) THEN COALESCE(json_extract(NEW.meta, '$.taintedOrder'), 0) ELSE NEW.meta IS NOT NULL END)) BEGIN
     UPDATE episodes SET skill_summary_source = 0, skill_summary_evidence = '[]'
       WHERE conversation_id = OLD.conversation_id AND OLD.seq BETWEEN from_seq AND to_seq;
   END;`,
  // What only the tree of conversations kept, retired in Dec 2026: the state of the jobs it took from her words, the
  // corrections it routed to a routine, the choices and receipts of those jobs, the links between topics, the setting
  // of the topic that was open, and each topic's parent, status and open loops. tasks.result_branch_id and
  // result_message_id stay, unread: SQLite does not drop a column that refers to another table. branch_meta is made
  // after the migrations (SIDE_TABLES): made here as it was first, a new base and an old one lose the same columns.
  `
  DROP INDEX IF EXISTS tasks_result_branch;
  ALTER TABLE tasks DROP COLUMN assignment_state;
  DROP INDEX IF EXISTS messages_pending_task_input;
  DROP TABLE IF EXISTS task_followup_choices;
  DROP TABLE IF EXISTS task_assignment_receipts;
  DROP TABLE IF EXISTS branch_bridges;
  DELETE FROM settings WHERE key LIKE 'tree.%';
  CREATE TABLE IF NOT EXISTS branch_meta (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'branch' CHECK(role IN ('trunk', 'branch')),
    parent_id TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'dormant', 'archived')),
    topic_summary TEXT NOT NULL DEFAULT '',
    entities_json TEXT NOT NULL DEFAULT '[]',
    open_loops_json TEXT NOT NULL DEFAULT '[]',
    turn_count INTEGER NOT NULL DEFAULT 0,
    embedding BLOB,
    embedding_model TEXT,
    last_routed_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  DROP TRIGGER IF EXISTS branch_removed;
  DROP INDEX IF EXISTS branch_meta_status;
  ALTER TABLE branch_meta DROP COLUMN parent_id;
  ALTER TABLE branch_meta DROP COLUMN status;
  ALTER TABLE branch_meta DROP COLUMN open_loops_json;
  `,
  // The work rhythm a conversation keeps, with its clock (agents/work-rhythm.ts): breaks, pauses at their hour and
  // the end of the day of a job that takes the day. On disk, so a restart loses neither the rhythm nor the count.
  `ALTER TABLE conversations ADD COLUMN work_rhythm TEXT;`,
  `ALTER TABLE tasks ADD COLUMN last_outcome TEXT;
   ALTER TABLE tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
   UPDATE tasks SET last_outcome = CASE
     WHEN last_result LIKE 'Falló: Detenido por tu persona%' THEN 'stopped'
     WHEN last_result LIKE 'Falló:%' THEN 'failed'
     WHEN last_result LIKE 'Se interrumpió:%' THEN 'uncertain'
     ELSE 'completed' END WHERE last_run_at IS NOT NULL;`,
  // Text retained by Faro on Screen belongs to the agent. Each live room and its
  // original messages are disposable, so neither identifier is a foreign key.
  `CREATE TABLE companion_history (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
     room TEXT NOT NULL,
     message_id TEXT NOT NULL UNIQUE,
     destination TEXT NOT NULL,
     role TEXT NOT NULL CHECK(role IN ('user','assistant')),
     text TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE INDEX companion_history_agent ON companion_history(agent_id, seq);`,
  // One recall over everything said (memory/recollect.ts) took the place of what was kept beside it: what each chat was
  // about (branch_meta), the dossier with its daily research, and the cards that offered to move a topic. Faro's own
  // conversation is a mark on its row; what she confirmed in the dossier with her own hand is a memory of hers; and
  // the words copied with a topic to another conversation have the date they were said on.
  `ALTER TABLE conversations ADD COLUMN is_main INTEGER NOT NULL DEFAULT 0;
   UPDATE conversations SET is_main = 1 WHERE id IN (
     SELECT (SELECT bm.conversation_id FROM branch_meta bm JOIN conversations t ON t.id = bm.conversation_id
       WHERE t.agent_id = a.id AND t.kind = 'chat' AND t.incognito = 0 AND bm.role = 'trunk' ORDER BY bm.created_at, t.id LIMIT 1)
     FROM agents a WHERE a.role = 'main');
   CREATE UNIQUE INDEX conversations_main ON conversations(agent_id) WHERE is_main = 1;
   INSERT OR IGNORE INTO settings (key, value)
     SELECT DISTINCT 'conversations.mainMade.' || c.agent_id, 'true' FROM branch_meta bm JOIN conversations c ON c.id = bm.conversation_id;
   DROP TRIGGER IF EXISTS branch_title_changed;
   DROP TABLE branch_meta;

   CREATE TABLE IF NOT EXISTS user_dossier_nodes (
     id TEXT, title TEXT, summary TEXT, origin TEXT, invalidated_at TEXT, sensitive INTEGER, sensitive_category TEXT, bank INTEGER, created_at TEXT, updated_at TEXT
   );
   INSERT INTO memories (id, agent_id, kind, content, importance, source, created_at, updated_at, origin, confidence, valid_from, last_confirmed_at, sensitivity, sensitive_category, bank)
     SELECT 'mem_' || lower(hex(randomblob(10))), NULL, 'fact', summary, 3, 'user', created_at, updated_at, 'user_ui', 1, created_at, updated_at,
       CASE WHEN sensitive THEN 'sensitive' ELSE 'normal' END, sensitive_category, bank
     FROM user_dossier_nodes n
     WHERE n.origin = 'user_ui' AND n.invalidated_at IS NULL AND NOT EXISTS (SELECT 1 FROM memories m WHERE m.archived = 0 AND m.content = n.summary);
   DROP TABLE IF EXISTS user_dossier_fts;
   DROP TABLE IF EXISTS user_dossier_edges;
   DROP TABLE user_dossier_nodes;
   DROP TABLE IF EXISTS user_research_runs;
   DELETE FROM settings WHERE key = 'dossier.lastResearchAt';

   UPDATE messages SET created_at = json_extract(meta, '$.carried.at')
     WHERE meta LIKE '%"carried":%' AND CASE WHEN json_valid(meta) THEN json_type(meta, '$.carried.at') = 'text' ELSE 0 END;
   UPDATE messages SET meta = CASE WHEN json_valid(meta) THEN json_remove(meta, '$.carried', '$.apart', '$.sessionOffer', '$.sessionStayed') ELSE meta END
     WHERE meta LIKE '%"carried":%' OR meta LIKE '%"apart":%' OR meta LIKE '%"sessionOffer":%' OR meta LIKE '%"sessionStayed":%';

   DROP TRIGGER IF EXISTS episodes_ai;
   DROP TRIGGER IF EXISTS episodes_ad;
   DROP TRIGGER IF EXISTS episodes_au;
   DROP TABLE IF EXISTS episodes_fts;

   DROP INDEX IF EXISTS messages_recalled_chat;
   CREATE INDEX messages_recalled_chat ON messages(seq) WHERE tool_name IN ('memory_search', 'memory_open', 'memory_about', 'conversation_recall', 'branch_open', 'branch_search', 'branch_list', 'dossier_inspect');`,
  // Faro works alone: the agents it used to propose, their questions' link and when it last looked for one.
  `DROP TABLE agent_suggestions;
   ALTER TABLE asks DROP COLUMN agent_suggestion;
   DELETE FROM settings WHERE key LIKE 'agentSuggest.%';`,
  // The summaries of each conversation: what was said is found where it was said (said_fts), and what is in hand is
  // kept as matters (memory/matters.ts), read the first time from the chats of the last days. Where a conversation was
  // told of another's summary the line goes, for nothing says any more which one it came from. And one mark, not two,
  // for the stretch of a chat that is not to be remembered.
  `UPDATE conversations SET skill_blocked_seq = MAX(skill_blocked_seq, (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'memory.continuity.skip:' || conversations.id))
     WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'memory.continuity.skip:' || conversations.id);
   DELETE FROM settings WHERE key LIKE 'memory.continuity.skip:%' OR key = 'skills.curator.pendingEpisodeReview';
   UPDATE messages SET context = (
     WITH cut(before, rest) AS (SELECT substr(context, 1, instr(context, 'Conversación relacionada (') - 1), substr(context, instr(context, 'Conversación relacionada (')))
     SELECT rtrim(before || CASE instr(rest, char(10)) WHEN 0 THEN '' ELSE substr(rest, instr(rest, char(10)) + 1) END, char(10)) FROM cut
   ) WHERE context LIKE 'Conversación relacionada (%' OR context LIKE '%' || char(10) || 'Conversación relacionada (%';
   UPDATE messages SET content = '(Era un resumen de otra conversación; ya no se guardan. memory_search busca en lo que se dijo.)'
     WHERE tool_name = 'memory_search' AND content LIKE '[%' AND content NOT LIKE '[mem%';
   UPDATE messages SET content = COALESCE(NULLIF(rtrim(substr(content, 1, instr(content, 'Conversaciones:' || char(10) || '- ') - 1), char(10)), ''), '(Sus conversaciones se buscan con memory_search.)')
     WHERE tool_name = 'memory_about' AND content LIKE '%Conversaciones:' || char(10) || '- %';
   DROP TRIGGER episode_skill_source_erased;
   DROP TRIGGER episode_skill_source_changed;
   DROP TABLE episodes;
   INSERT INTO settings (key, value) SELECT 'matters.unread', json_group_array(id) FROM (
     SELECT id FROM conversations WHERE kind = 'chat' AND incognito = 0 AND updated_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 days') ORDER BY updated_at DESC LIMIT 8
   ) HAVING COUNT(*) > 0;`,
  // The progress of an unfinished search: one that is cut is done again (its triggers, view and index go with it).
  `DROP TRIGGER research_privacy_conversation;
   DROP TRIGGER research_privacy_scheduled;
   DROP TRIGGER research_privacy_new_scheduled;
   DROP TRIGGER research_privacy_delegated;
   DROP TRIGGER research_privacy_new_delegated;
   DROP TRIGGER research_privacy_thread;
   DROP TRIGGER research_message_changed;
   DROP TRIGGER research_tool_answered;
   DROP TRIGGER research_forgotten_insert;
   DROP TRIGGER research_forgotten_update;
   DROP VIEW private_research_rooms;
   DROP TABLE research_checkpoints;`,
  // How far she has seen each conversation, on whichever of her devices. What was there until now is not news.
  `ALTER TABLE conversations ADD COLUMN seen_seq INTEGER NOT NULL DEFAULT 0;
   UPDATE conversations SET seen_seq = (SELECT COALESCE(MAX(seq), 0) FROM messages);`,
]

/**
 * A statement that may change or remove a stored message: any naming the table but a read or a new row, and a deleted
 * conversation or agent (their messages go with them).
 */
const EDITS_MESSAGES = /^(?!\s*(?:SELECT|INSERT\s+INTO\s+messages\s*\())[\s\S]*\bmessages\b|^\s*DELETE\s+FROM\s+(?:conversations|agents)\b/i

/**
 * An UPDATE that only sets the context, the recalled list or the replay meta of one message: bookkeeping that what
 * reads «what was said» (words, reasoning, calls, files, who wrote it, whether it was taken back) never looks at, so
 * it does not count as an edit (every turn begins by writing the first two).
 */
const BOOKKEEPING_ONLY = /^\s*UPDATE\s+messages\s+SET\s+(?:(?:context|recalled|meta)\s*=\s*(?:\?\d*|NULL|''|'[^']*')\s*,\s*)*(?:context|recalled|meta)\s*=\s*(?:\?\d*|NULL|''|'[^']*')\s+WHERE\b/i

/**
 * faro.db was written by a newer Faro (its schema is ahead of the migrations this build knows): an update was undone
 * (by hand with «Volver», or by the helper after a start that failed) and this older build was given data it does not
 * understand. It does not open it: the new tables are invisible to its forget, erase and export, and its inserts may
 * miss columns the new one expects. The data stays exactly as it was, ready for the newer Faro.
 */
export class NewerDatabase extends Error {
  readonly found: number
  readonly known: number
  constructor(found: number, known: number) {
    super(`los datos de Faro los guardó una versión más nueva (esquema ${found}; esta versión llega al ${known}): no los abro para no estropearlos, los dejo como están`)
    this.found = found
    this.known = known
  }
}

export class Db {
  readonly raw: DatabaseSync
  private depth = 0
  /** Set when faro.db was damaged at startup and was replaced (services/backups.ts); app.ts tells the person. */
  readonly recovered?: Recovery
  /** Migrations ran in this start: a fresh copy is taken once the app is up. */
  migrated = false
  /**
   * Called when a write fails because the disk is full or failing (after a short retry). app.ts turns it into one
   * calm notice; callers that keep the person's work (runtime, approvals) retry on their own.
   */
  onWriteFailure?: (e: Error) => void
  /**
   * Counts the writes that may change or remove a stored message (adding one does not: it comes with a higher seq),
   * and rolled-back transactions: what is derived from the messages can be kept until it moves (tools/provenance.ts).
   */
  messageEdits = 0

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true })
    const file = join(dataDir, 'faro.db')
    let raw: DatabaseSync | undefined
    // What a quit or a crash left half made (a copy's .tmp, a recovery's faro.db.restoring) goes before anything lists the copies.
    sweepLeftovers(dataDir)
    // A recovery that was cut before the copy took faro.db's place: finished now, never a blank database beside good copies.
    if (lostDatabase(dataDir)) this.recovered = recoverDatabase(dataDir, 'faltaba el archivo de datos')
    try {
      raw = Db.open(file)
    } catch (e: any) {
      // A damaged file (not one that is busy, full or unreadable) is set aside and the newest good copy restored.
      if (!isCorruption(e)) throw e
      try {
        raw?.close()
      } catch {}
      this.recovered = recoverDatabase(dataDir, String(e?.message ?? e).slice(0, 200))
      raw = Db.open(file)
    }
    this.raw = raw
    try {
      // A new installation can commit the whole schema at once. On upgrade, snapshots must
      // run outside a write transaction and completed migrations remain resumable.
      if (!this.recovered && !raw.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        this.tx(() => this.initialize(dataDir))
      } else {
        this.initialize(dataDir)
      }
    } catch (e) {
      // Release the handle even if setup fails after the numbered migrations.
      try {
        raw.close()
      } catch {}
      throw e
    }
  }

  private initialize(dataDir: string) {
    this.migrate(dataDir)
    // The first time, the index of what was said is made from the conversations there already are.
    const indexed = !!this.raw.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'said_fts'").get()
    this.tx(() => {
      this.raw.exec(SIDE_TABLES)
      if (!indexed) this.raw.exec("INSERT INTO said_fts(said_fts) VALUES ('rebuild')")
    })
    this.ensureStandingBank()
    // What a restored copy does not know (payments and model spend since it was made) comes back from the damaged file.
    if (this.recovered) {
      const damaged = damagedFileToRescue(dataDir, this.recovered.damagedAt)
      this.recovered.rescued = rescueSpending(this.raw, damaged)
      this.recovered.progress = rescueProgress(this.raw, damaged)
    }
    this.spanCalendar(dataDir)
  }

  /** Standing instructions carry the bank mark of their source chat even after that chat is deleted. */
  private ensureStandingBank() {
    const columns = (this.raw.prepare('PRAGMA table_info(standing_instructions)').all() as Row[]).map((c) => c.name)
    if (columns.includes('bank')) return
    this.tx(() => {
      this.raw.exec('ALTER TABLE standing_instructions ADD COLUMN bank INTEGER NOT NULL DEFAULT 0')
      this.raw.exec('UPDATE standing_instructions SET bank = COALESCE((SELECT bank FROM conversations WHERE id = standing_instructions.conversation_id), 0) WHERE conversation_id IS NOT NULL')
    })
  }

  /**
   * Each calendar record keeps the span its payload gives (start_ms, end_ms: calendarRecordSpan).
   * A calendar from before spans were kept (faro_calendar_records without those columns) gets them: added with the open
   * span as default (a record without its own is read for every range, never left out), in one transaction after a copy
   * of the database. Nothing is rewritten or removed.
   * And a build that does not know spans (an older Faro on the same data folder) rewrites a record's payload and leaves
   * the span it had: so on every start the records written since the last one spanned here (a higher revision: every
   * writer gives a record the next one) get the span of what they hold now. The index goes after the columns exist.
   */
  private spanCalendar(dataDir?: string) {
    const columns = (this.raw.prepare('PRAGMA table_info(faro_calendar_records)').all() as Row[]).map((c) => c.name)
    const missing = !columns.includes('start_ms') || !columns.includes('end_ms')
    if (missing) {
      const rows = Number((this.raw.prepare('SELECT COUNT(*) AS n FROM faro_calendar_records').get() as Row).n)
      if (rows && dataDir) snapshotSync(this.raw, dataDir, 'antes-calendario')
      if (rows) this.migrated = true
    }
    const mark = this.raw.prepare("SELECT value FROM faro_calendar_meta WHERE key = 'spannedRevision'").get() as Row | undefined
    const latest = Number((this.raw.prepare('SELECT COALESCE(MAX(revision), 0) AS n FROM faro_calendar_records').get() as Row).n)
    // Past the latest revision (records taken out and others written since, with lower ones): all of them again.
    const spanned = missing || !(Number(mark?.value) <= latest) ? 0 : Number(mark!.value)
    if (missing || latest !== spanned) {
      this.tx(() => {
        if (!columns.includes('start_ms')) this.raw.exec(`ALTER TABLE faro_calendar_records ADD COLUMN start_ms INTEGER NOT NULL DEFAULT ${OPEN_SPAN.start}`)
        if (!columns.includes('end_ms')) this.raw.exec(`ALTER TABLE faro_calendar_records ADD COLUMN end_ms INTEGER NOT NULL DEFAULT ${OPEN_SPAN.end}`)
        const set = this.raw.prepare('UPDATE faro_calendar_records SET start_ms = ?, end_ms = ? WHERE id = ?')
        for (const row of this.raw.prepare('SELECT id, payload, start_ms, end_ms FROM faro_calendar_records WHERE revision > ?').all(spanned) as Row[]) {
          // A payload that cannot be read gets the open span: it is read for every range, as before.
          let span = OPEN_SPAN
          try {
            span = calendarRecordSpan(JSON.parse(row.payload))
          } catch {}
          if (row.start_ms !== span.start || row.end_ms !== span.end) set.run(span.start, span.end, row.id)
        }
        this.raw.prepare("INSERT INTO faro_calendar_meta(key, value) VALUES ('spannedRevision', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(latest))
      })
    }
    this.raw.exec('CREATE INDEX IF NOT EXISTS faro_calendar_span ON faro_calendar_records(end_ms, start_ms)')
  }

  /** Opens faro.db and checks it (PRAGMA quick_check). */
  private static open(file: string): DatabaseSync {
    // Waits for a lock from the first statement on: turning WAL on is one.
    const raw = new DatabaseSync(file, { timeout: 5000 })
    try {
      // secure_delete: what is deleted (a forgotten memory, an erased chat) is overwritten in the file, not left in
      // free pages for anyone who copies faro.db later.
      // checkpoint_fullfsync: on macOS a plain fsync does not flush the drive's cache, so a power cut right after a
      // checkpoint could leave the file out of order (damaged). The checkpoint, which is rare, flushes for real.
      raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA checkpoint_fullfsync = ON; PRAGMA journal_size_limit = 67108864; PRAGMA cache_size = -16384;')
      assertHealthy(raw)
      // Text as one searches it: without accents nor case («José» is «jose», «Ñandú» is «nandu»).
      raw.function('fold', { deterministic: true }, (s) => (s == null ? s : foldText(String(s))))
      return raw
    } catch (e) {
      try {
        raw.close()
      } catch {}
      throw e
    }
  }

  private migrate(dataDir?: string) {
    this.raw.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
    const row = this.raw.prepare('SELECT version FROM schema_version').get() as Row | undefined
    let version = row ? Number(row.version) : 0
    // Written by a newer Faro: nothing is touched, not even a copy or a migration (checked before anything changes).
    if (version > MIGRATIONS.length) throw new NewerDatabase(version, MIGRATIONS.length)
    if (!row) this.raw.prepare('INSERT INTO schema_version (version) VALUES (0)').run()
    // Migrations change the only copy: one is taken first (an existing database only).
    if (version > 0 && version < MIGRATIONS.length) {
      if (dataDir) snapshotSync(this.raw, dataDir, `antes-v${version + 1}`)
      this.migrated = true
    }
    while (version < MIGRATIONS.length) {
      this.tx(() => {
        this.raw.exec(MIGRATIONS[version]!)
        this.raw.prepare('UPDATE schema_version SET version = ?').run(version + 1)
      })
      version++
    }
  }

  /**
   * After something was deleted on purpose (a forgotten memory, an erased chat): folds the WAL into faro.db and
   * empties it. secure_delete zeroes the rows, but in WAL mode that happens in the log first; until a checkpoint the
   * old text stays in faro.db and in the frames of faro.db-wal, for anyone who copies the folder.
   */
  shrinkWal() {
    if (this.depth > 0 || !this.raw.isOpen) return
    try {
      this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // A statement still open elsewhere: the next automatic checkpoint does it.
    }
  }

  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[]
  }

  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined
  }

  /**
   * A write. A full or failing disk is retried once right away (outside a transaction, where SQLite may already have
   * rolled back); if it still fails, onWriteFailure hears it and the error goes to the caller. It never waits: the
   * thread is the server's, the streams' and the screen's, and a full disk is when she most needs them to answer. The
   * callers that keep her work (the runtime, the approvals) retry on their own, later.
   */
  run(sql: string, ...params: SQLInputValue[]) {
    if (EDITS_MESSAGES.test(sql) && !BOOKKEEPING_ONLY.test(sql)) this.messageEdits++
    for (let attempt = 0; ; attempt++) {
      try {
        return this.raw.prepare(sql).run(...params)
      } catch (e: any) {
        if (!isTransientWrite(e)) throw e
        if (this.depth === 0 && attempt < 1) continue
        this.writeFailed(e)
        throw e
      }
    }
  }

  private writeFailed(e: Error) {
    try {
      this.onWriteFailure?.(e)
    } catch {}
  }

  /** Insert a row from a plain object; undefined values are skipped. */
  insert(table: string, values: Record<string, SQLInputValue | undefined>) {
    const entries = Object.entries(values).filter(([, v]) => v !== undefined) as [string, SQLInputValue][]
    const cols = entries.map(([k]) => k).join(', ')
    const marks = entries.map(() => '?').join(', ')
    return this.run(`INSERT INTO ${table} (${cols}) VALUES (${marks})`, ...entries.map(([, v]) => v))
  }

  update(table: string, id: string, values: Record<string, SQLInputValue | undefined>, key = 'id') {
    const entries = Object.entries(values).filter(([, v]) => v !== undefined) as [string, SQLInputValue][]
    if (!entries.length) return
    const sets = entries.map(([k]) => `${k} = ?`).join(', ')
    this.run(`UPDATE ${table} SET ${sets} WHERE ${key} = ?`, ...entries.map(([, v]) => v), id)
  }

  /** Nested-safe transaction: outermost uses BEGIN IMMEDIATE, nested uses SAVEPOINT so inner throws roll back cleanly. */
  tx<T>(work: () => T): T {
    if (this.depth > 0) {
      const sp = `faro_sp_${this.depth}`
      this.depth++
      this.raw.exec(`SAVEPOINT ${sp}`)
      try {
        const result = work()
        this.raw.exec(`RELEASE SAVEPOINT ${sp}`)
        return result
      } catch (error) {
        this.messageEdits++
        try {
          this.raw.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`)
        } catch {}
        throw error
      } finally {
        this.depth--
      }
    }
    this.depth++
    let begun = false
    try {
      this.raw.exec('BEGIN IMMEDIATE')
      begun = true
      const result = work()
      this.raw.exec('COMMIT')
      return result
    } catch (error) {
      // What it wrote is gone, a message added in it too.
      this.messageEdits++
      // SQLite may have rolled back already (a full disk): the transaction is over either way.
      try {
        if (begun) this.raw.exec('ROLLBACK')
      } catch {}
      if (isTransientWrite(error)) this.writeFailed(error as Error)
      throw error
    } finally {
      this.depth--
    }
  }

  setting<T>(key: string, fallback: T): T {
    const row = this.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)
    if (!row) return fallback
    try {
      return JSON.parse(row.value) as T
    } catch {
      return fallback
    }
  }

  setSetting(key: string, value: unknown) {
    this.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      JSON.stringify(value),
    )
  }

  /** File search out of Mac control's grant, in every list of tools that had it (FILES_FROM_MAC): the Mac app's, once. */
  carryFilesFromMac() {
    this.tx(() => this.raw.exec(FILES_FROM_MAC))
  }

  close() {
    this.raw.close()
  }
}

/** Text as one searches it: without accents nor case («José» → «jose»). Also the database's `fold()`. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}
