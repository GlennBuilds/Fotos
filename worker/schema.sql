CREATE TABLE IF NOT EXISTS likes (
  photo   TEXT NOT NULL,
  album   TEXT NOT NULL,
  client  TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (photo, client)
);
CREATE INDEX IF NOT EXISTS likes_album ON likes (album);
CREATE INDEX IF NOT EXISTS likes_created ON likes (created);

CREATE TABLE IF NOT EXISTS comments (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  photo   TEXT NOT NULL,
  album   TEXT NOT NULL,
  name    TEXT NOT NULL,
  text    TEXT NOT NULL,
  client  TEXT NOT NULL,
  created INTEGER NOT NULL,
  hidden  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS comments_photo ON comments (photo, created);
CREATE INDEX IF NOT EXISTS comments_album ON comments (album);
CREATE INDEX IF NOT EXISTS comments_client ON comments (client, created);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS clients (
  client  TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  updated INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS owners (
  token_hash TEXT PRIMARY KEY,
  label      TEXT,
  created    INTEGER NOT NULL
);

-- downloads (alleen gebruikt als DOWNLOADS = "on", bv. familiesite)
CREATE TABLE IF NOT EXISTS downloads (
  photo   TEXT NOT NULL,
  album   TEXT NOT NULL,
  client  TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS downloads_created ON downloads (created);

CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  p256dh   TEXT NOT NULL,
  auth     TEXT NOT NULL,
  created  INTEGER NOT NULL
);
