-- lms-hub v2.1 migration: manageable library metadata/trash and A5 Writeboard storage (002_library_boards)

ALTER TABLE resources ADD COLUMN display_title TEXT;
ALTER TABLE resources ADD COLUMN origin TEXT NOT NULL DEFAULT 'scan' CHECK (origin IN ('scan', 'upload', 'note'));
ALTER TABLE resources ADD COLUMN size_bytes INTEGER;
ALTER TABLE resources ADD COLUMN file_mtime TEXT;
ALTER TABLE resources ADD COLUMN trashed_at TEXT;
ALTER TABLE resources ADD COLUMN trash_rel_path TEXT;

ALTER TABLE attachments ADD COLUMN source TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'board'));
ALTER TABLE attachments ADD COLUMN page_no INTEGER;

CREATE TABLE IF NOT EXISTS boards (
  id INTEGER PRIMARY KEY,
  answer_id INTEGER NOT NULL UNIQUE REFERENCES answers(id) ON DELETE CASCADE,
  doc_json TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  images_rev INTEGER NOT NULL DEFAULT 0,
  pages INTEGER NOT NULL DEFAULT 1,
  items_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_boards_answer_id ON boards(answer_id);
CREATE INDEX IF NOT EXISTS idx_resources_trashed_at ON resources(trashed_at);
