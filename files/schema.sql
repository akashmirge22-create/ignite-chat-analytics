-- Run once: npx wrangler d1 execute ignite-chat-analytics --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS chats (
  customer_id      TEXT PRIMARY KEY,   -- DoubleTick customer id (no phone numbers stored)
  name             TEXT,
  agent            TEXT,
  last_customer_at TEXT,               -- ISO time of customer's latest message
  last_agent_at    TEXT,               -- ISO time of our latest sent message
  closed           INTEGER NOT NULL DEFAULT 0,
  closed_at        TEXT,
  first_seen_at    TEXT,
  updated_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_chats_open ON chats (closed, last_customer_at);

-- Salted hash of phone -> customer id, so "message sent" events can be matched to a chat
CREATE TABLE IF NOT EXISTS phones (
  hash        TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL
);

-- Per-day totals in IST
CREATE TABLE IF NOT EXISTS daily (
  day      TEXT PRIMARY KEY,           -- YYYY-MM-DD (IST)
  inbound  INTEGER NOT NULL DEFAULT 0,
  outbound INTEGER NOT NULL DEFAULT 0
);

-- Dedupe for webhook retries
CREATE TABLE IF NOT EXISTS seen (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- Only filled when DEBUG=1 (phone-like numbers are masked)
CREATE TABLE IF NOT EXISTS debug (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  at    TEXT,
  event TEXT,
  body  TEXT
);
