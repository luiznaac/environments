"""Baseline schema.

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-27

The scaffold starts with no tables, so the baseline is empty. New tables land in
their own revision generated from `Base.metadata` (see `uv run poe migrate:generate`).
"""

from __future__ import annotations

from collections.abc import Sequence

revision: str = "0001_baseline"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    pass


def downgrade() -> None:
    """Downgrade schema."""
    pass
