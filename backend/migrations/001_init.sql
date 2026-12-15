-- lms-hub v2 normalized SQLite schema (001_init)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subjects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#477de8',
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  source_dir TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES subjects(id),
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  lecture_md TEXT,
  source_dir TEXT,
  content_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (subject_id, code)
);

CREATE TABLE IF NOT EXISTS resources (
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'subject', 'lesson')),
  subject_id TEXT REFERENCES subjects(id),
  lesson_id INTEGER REFERENCES lessons(id),
  kind TEXT NOT NULL CHECK (kind IN ('markdown', 'pdf', 'image', 'other')),
  title TEXT NOT NULL,
  rel_path TEXT NOT NULL UNIQUE,
  is_default INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  lesson_id INTEGER NOT NULL REFERENCES lessons(id),
  qid TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('mcq', 'constructed', 'lab')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  points REAL NOT NULL CHECK (points > 0),
  prompt_md TEXT NOT NULL,
  answer_modes TEXT NOT NULL DEFAULT '["text"]',
  background_asset TEXT,
  template_md TEXT,
  explanation_md TEXT,
  reference_solution TEXT,
  content_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (lesson_id, qid)
);

CREATE TABLE IF NOT EXISTS mcq_options (
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  is_correct INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (question_id, key)
);

CREATE TABLE IF NOT EXISTS rubric_criteria (
  id INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  criterion TEXT NOT NULL,
  points REAL NOT NULL CHECK (points > 0),
  UNIQUE (question_id, sort_order)
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY,
  lesson_id INTEGER NOT NULL REFERENCES lessons(id),
  attempt_no INTEGER NOT NULL,
  mode TEXT NOT NULL DEFAULT 'practice' CHECK (mode IN ('practice', 'exam')),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'awaiting_review', 'graded')),
  time_limit_sec INTEGER,
  elapsed_sec INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  submitted_at TEXT,
  graded_at TEXT,
  total_score REAL,
  max_score REAL,
  export_path TEXT,
  UNIQUE (lesson_id, attempt_no)
);

CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  choice_key TEXT,
  text_answer TEXT NOT NULL DEFAULT '',
  grade_status TEXT NOT NULL DEFAULT 'unanswered'
    CHECK (grade_status IN ('unanswered', 'answered', 'awaiting_review', 'graded')),
  score REAL,
  max_score REAL,
  ocr_transcript TEXT,
  overall_feedback TEXT,
  next_hint TEXT,
  graded_at TEXT,
  UNIQUE (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS answer_criteria (
  id INTEGER PRIMARY KEY,
  answer_id INTEGER NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  criterion TEXT NOT NULL,
  score REAL NOT NULL,
  max_score REAL NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  UNIQUE (answer_id, sort_order)
);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  answer_id INTEGER NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('paste', 'drive_file', 'manual')),
  raw_text TEXT NOT NULL,
  accepted_json TEXT,
  rejected_json TEXT,
  review_path TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exports (
  id INTEGER PRIMARY KEY,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  rel_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_logs (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  level TEXT NOT NULL CHECK (level IN ('error', 'warning', 'info')),
  detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_lessons_subject_id ON lessons(subject_id);
CREATE INDEX IF NOT EXISTS idx_questions_lesson_id ON questions(lesson_id);
CREATE INDEX IF NOT EXISTS idx_attempts_lesson_id ON attempts(lesson_id);
CREATE INDEX IF NOT EXISTS idx_answers_attempt_id ON answers(attempt_id);
CREATE INDEX IF NOT EXISTS idx_resources_subject_lesson ON resources(subject_id, lesson_id);
CREATE INDEX IF NOT EXISTS idx_attachments_answer_id ON attachments(answer_id);
CREATE INDEX IF NOT EXISTS idx_reviews_attempt_id ON reviews(attempt_id);
CREATE INDEX IF NOT EXISTS idx_exports_attempt_id ON exports(attempt_id);

DROP VIEW IF EXISTS v_subject_stats;
DROP VIEW IF EXISTS v_lesson_progress;

CREATE VIEW v_lesson_progress AS
SELECT
  l.id AS lesson_id,
  CASE
    WHEN SUM(CASE WHEN a.status = 'graded' THEN 1 ELSE 0 END) > 0 THEN 'completed'
    WHEN COUNT(a.id) > 0 THEN 'in_progress'
    ELSE 'not_started'
  END AS status,
  CASE
    WHEN SUM(CASE WHEN a.status = 'graded' THEN 1 ELSE 0 END) > 0
      THEN ROUND(MAX(CASE WHEN a.status = 'graded' THEN COALESCE(a.total_score, 0.0) END), 2)
    ELSE NULL
  END AS best_score,
  COALESCE(
    (
      SELECT a2.max_score
      FROM attempts a2
      WHERE a2.lesson_id = l.id AND a2.status = 'graded' AND a2.max_score IS NOT NULL
      ORDER BY COALESCE(a2.total_score, 0.0) DESC, a2.attempt_no DESC
      LIMIT 1
    ),
    (
      SELECT SUM(q.points)
      FROM questions q
      WHERE q.lesson_id = l.id AND q.active = 1
    ),
    0.0
  ) AS max_score,
  COUNT(a.id) AS attempts_count,
  MAX(COALESCE(a.graded_at, a.submitted_at, a.started_at)) AS last_attempt_at
FROM lessons l
LEFT JOIN attempts a ON a.lesson_id = l.id
GROUP BY l.id;

CREATE VIEW v_subject_stats AS
SELECT
  s.id AS subject_id,
  COUNT(l.id) AS total_lessons,
  COALESCE(SUM(CASE WHEN lp.status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_lessons,
  CASE
    WHEN COALESCE(SUM(CASE WHEN lp.status = 'completed' THEN 1 ELSE 0 END), 0) > 0
      THEN ROUND(
        AVG(
          CASE
            WHEN lp.status = 'completed' AND lp.max_score > 0
              THEN (lp.best_score * 100.0) / lp.max_score
            WHEN lp.status = 'completed'
              THEN 0.0
          END
        ),
        2
      )
    ELSE 0.0
  END AS avg_score_pct
FROM subjects s
LEFT JOIN lessons l ON l.subject_id = s.id AND l.active = 1
LEFT JOIN v_lesson_progress lp ON lp.lesson_id = l.id
GROUP BY s.id;
