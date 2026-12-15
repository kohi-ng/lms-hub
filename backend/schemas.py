"""Pydantic request and student-safe response schemas (strict whitelist for anti-leak)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class StudentOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    text: str


class StudentQuestion(BaseModel):
    """Strict student-facing question whitelist. Never includes answers, rubric, or explanations."""

    model_config = ConfigDict(extra="forbid")

    qid: str
    type: Literal["mcq", "constructed", "lab"]
    points: float
    prompt_md: str
    options: list[StudentOption] = Field(default_factory=list)
    answer_modes: list[str] = Field(default_factory=list)
    template_md: str | None = None
    background_asset: str | None = None
    background_asset_url: str | None = None


class StudentResource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: int
    scope: Literal["global", "subject", "lesson"]
    kind: Literal["markdown", "pdf", "image", "other"]
    title: str
    rel_path: str
    url: str
    is_default: bool = False
    has_toc: bool = False
    toc_items_count: int = 0


class LessonProgressSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["not_started", "in_progress", "completed"]
    best_score: float | None = None
    max_score: float = 0.0
    attempts_count: int = 0
    last_attempt_at: str | None = None


class ActiveAttemptRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: int
    attempt_no: int
    status: Literal["in_progress", "awaiting_review", "graded"]
    mode: Literal["practice", "exam"]


class StudentLessonResponse(BaseModel):
    """Strict student-facing lesson response whitelist."""

    model_config = ConfigDict(extra="forbid")

    lesson_key: str
    subject_id: str
    subject_title: str
    code: str
    title: str
    summary: str = ""
    sort_order: int = 0
    lecture_md: str | None = None
    lecture_toc: dict[str, Any] | None = None
    lecture_toc_rel_path: str | None = None
    resources: list[StudentResource] = Field(default_factory=list)
    questions: list[StudentQuestion] = Field(default_factory=list)
    progress: LessonProgressSummary
    active_attempt: ActiveAttemptRef | None = None


class CreateAttemptRequest(BaseModel):
    lesson_key: str = Field(..., min_length=3)
    mode: Literal["practice", "exam"] = "practice"
    time_limit_sec: int | None = Field(default=None, ge=60, le=86400)
    force_new: bool = False


class SaveAnswerRequest(BaseModel):
    choice_key: str | None = None
    text_answer: str | None = None
    elapsed_sec: int | None = Field(default=None, ge=0)


class CheckAnswerRequest(BaseModel):
    choice_key: str | None = None


class SubmitAttemptRequest(BaseModel):
    elapsed_sec: int | None = Field(default=None, ge=0)


class ManualGradeItem(BaseModel):
    qid: str = Field(..., min_length=1)
    score: float
    feedback: str = ""


class ReviewAttemptRequest(BaseModel):
    raw_text: str = ""
    mode: Literal["json", "manual"] = "json"
    manual: list[ManualGradeItem] | None = None


class CreateLibraryNoteRequest(BaseModel):
    scope: Literal["global", "subject", "lesson"]
    subject_id: str | None = None
    lesson_code: str | None = None
    title: str = Field(..., min_length=1, max_length=200)
    content_md: str = ""


class PatchLibraryRequest(BaseModel):
    display_title: str | None = None
    is_default: bool | None = None


class PutBoardRequest(BaseModel):
    base_rev: int = Field(..., ge=0)
    doc: dict[str, Any]


class PutTocRequest(BaseModel):
    toc: dict[str, Any] | None = None
    raw_json: str | None = None


class GenericPayload(BaseModel):
    model_config = ConfigDict(extra="allow")

    data: dict[str, Any] = Field(default_factory=dict)
