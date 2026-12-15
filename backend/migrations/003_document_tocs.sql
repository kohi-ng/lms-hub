-- lms-hub v3.1 migration: custom JSON Table of Contents for resources and lesson lectures (003_document_tocs)

ALTER TABLE resources ADD COLUMN toc_json TEXT;
ALTER TABLE resources ADD COLUMN toc_rel_path TEXT;
ALTER TABLE lessons ADD COLUMN lecture_toc_json TEXT;
ALTER TABLE lessons ADD COLUMN lecture_toc_rel_path TEXT;
