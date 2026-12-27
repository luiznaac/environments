"""Declarative base for ORM entities.

No tables yet. Add an entity here and a matching Alembic revision under
`migrations/versions/` when the first table-backed feature lands.
"""

from __future__ import annotations

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    pass
