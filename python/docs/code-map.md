# Code map

Module → key files → seam index, plus the app entry points; seeded from the scaffold — re-author it with the `code-map` skill as the project's modules grow.

The layers are one package, `src/template/`, with one sub-package each; `import-linter` enforces that dependencies point inward (`application → httpapi/persistence/gateway → usecase`).

## Modules

### `usecase/` — domain models, ports and services
**Purpose**: the pure core. Owns the health-check ports (`IHealthChecker`, `IHealthGateway`), the `HealthCheckResult` model, the transaction port and the cross-cutting helpers. Imports no framework — `import-linter` forbids `fastapi`, `sqlalchemy`, `httpx`, `uvicorn` and `pydantic` here.
**Files**: `src/template/usecase/health/{checker,gateway,telemetry}.py`; `src/template/usecase/configuration/transaction.py`; `src/template/usecase/commons/{time,logging,request_context,asyncx,exceptions}.py`
**Seam(s)**:
- **`IHealthChecker`** (`health/checker.py`) — the inbound port (`async get_health_status() -> HealthCheckResult`); `HealthController` takes a `Sequence[IHealthChecker]` and every adapter satisfies it structurally.
- **`IHealthGateway`** (`health/gateway.py`) — the outbound port (`async is_healthy() -> bool`), implemented by `gateway`'s `AppHealthGateway` and consumed by `HttpClientHealthCheck`.
- **`HealthTelemetry`** (`health/telemetry.py`) — records the last result per component into `health.check.status`, increments `health.check.failures`, and logs only WARN/INFO transitions; `HealthController` calls `record(...)`.
- **`request_context`** (`commons/request_context.py`) — the `ContextVar` carrier for `request.id` / `job.id`; the edge binds it and the outbound client propagates it.
- **Log bridge** (`commons/logging.py`) — structlog stays the API, stdlib is the chokepoint; the terminal processor splits event/attributes, and the redaction filter stamps `event.name` on plain framework logs.
- **`ITransactionTemplate`** (`configuration/transaction.py`) — lets a service compose several repository writes atomically without importing SQLAlchemy; implemented in `persistence`.
- **`IClock`** (`commons/time.py`) — the time seam; logic reads time from the injected clock, never `datetime.now()`, so tests can fix it.
- Domain models are frozen, slotted dataclasses (see `CODING_STANDARDS.md`); Pydantic belongs only to `httpapi/schema.py` and `application/settings.py`.

### `persistence/` — SQLAlchemy 2 async adapters
**Purpose**: implements the `usecase` ports against MySQL and owns the transaction template and the declarative base.
**Files**: `src/template/persistence/configuration/{base,database,transaction}.py`; `src/template/persistence/health/mysql_health_check.py`
**Seam(s)**:
- **Adapter seam** — `MySqlConnectionHealthCheck` is the worked example of a class satisfying `IHealthChecker`; a repository implements its `usecase` port the same way.
- **Transaction seam** — `SqlAlchemyTransactionTemplate` implements `ITransactionTemplate`; repositories call `current_session()` to get the session bound to the running transaction, and nested `execute(...)` calls join it.
- **Entity seam** — `configuration/base.py`'s `Base` is the declarative base; the first table-backed feature adds an entity under `persistence/`, imports it in `migrations/env.py`, and generates an Alembic revision under `migrations/versions/`.

### `gateway/` — outbound HTTP
**Purpose**: adapters for external systems, over one shared `httpx.AsyncClient`.
**Files**: `src/template/gateway/configuration/http_client.py`; `src/template/gateway/health/{app_health_gateway,http_client_health_check}.py`
**Seam(s)**:
- **Client seam** — `configuration/http_client.py`'s `build_http_client()` produces the single `AsyncClient` the composition root injects everywhere, closes on shutdown, and adds an outbound `X-Request-ID` request hook.
- **Gateway seam** — `AppHealthGateway` implements `IHealthGateway` by calling the service's own `/health/internal`; `HttpClientHealthCheck` implements `IHealthChecker` on top of that port. A new integration adds the port in `usecase` and its adapter here. `HTTPXClientInstrumentor` supplies `http.client.request.duration` on this shared client.

### `httpapi/` — FastAPI edge
**Purpose**: the HTTP surface — controllers, the edge DTOs and the domain-exception handlers.
**Files**: `src/template/httpapi/configuration/{server,telemetry}.py`; `src/template/httpapi/controller/{base,health_controller}.py`; `src/template/httpapi/schema.py`
**Seam(s)**:
- **Route seam** — `IController.router()` returns an `APIRouter`; `server.build_app` mounts every controller the composition root passes in, so adding an endpoint never edits the server wiring.
- **Request seam** — `server.RequestContextMiddleware` is added last (outermost): it validates/generates `X-Request-ID`, binds the `ContextVar`, echoes the response header, and owns the single 4xx WARN / 5xx ERROR boundary record. `configuration/telemetry.py` installs the FastAPI/ASGI instrumentation.
- **DTO seam** — Pydantic models in `schema.py` are the edge shape; in a generated project that also ships a frontend, a DTO change updates its `frontend/src/api/types.ts` in the same commit.
- **Error seam** — `server._install_exception_handlers` maps domain exceptions to the `{"code","detail"}` body and stamps `request.state.error_type`; a new domain exception is one handler branch there.

### `application/` — composition root
**Purpose**: the one place that knows every concrete class — builds the object graph, telemetry, the FastAPI app and the settings.
**Files**: `src/template/application/{settings,telemetry,container,boot}.py`
**Seam(s)**:
- **Telemetry seam** — `telemetry.build_telemetry(settings)` builds the resource, providers, views and exporters (or in-memory ones for `APP_ENV=test`), then `Telemetry.instrument_*` installs runtime/engine/client/app instrumentation and the pool series. `Telemetry.shutdown()` flushes on `Container.aclose()`.
- **Composition seam** — `Container.__init__` builds telemetry first, injects `HealthTelemetry`/`Meter`, then the engine, HTTP client, checkers and controllers; adding a checker or endpoint is writing the class and adding one line there.
- **Config seam** — `Settings` (pydantic-settings) reads `APP_ENV`, `HTTP_PORT`, `MYSQL__*`, `GATEWAYS__APP__HOST` and the three `telemetry.*` keys from the standard `OTEL_*` / `TELEMETRY_CONSOLE` names; nested env vars use `__` as the delimiter. `Settings.app_host` derives the self-health base URL from `HTTP_PORT` unless `GATEWAYS__APP__HOST` is set explicitly.
- **Entry seam** — `boot.py` exposes `app` (the uvicorn import target) and `main()`, which serves on `HTTP_PORT` with reload only in `dev` and `--no-access-log`; tests build their own `Container` with fakes and a `FixedClock`.

### `migrations/` — Alembic schema history
**Purpose**: versioned database schema, owned by the app and applied before it serves.
**Files**: `alembic.ini`; `migrations/{env.py,script.py.mako}`; `migrations/versions/0001_baseline.py`
**Seam(s)**:
- **Config seam** — `migrations/env.py` builds the connection URL from `template.application.settings.Settings` (`MYSQL__*`), never a hardcoded URL; it reads `Base.metadata` as target metadata, so a new entity module is imported there for `alembic revision --autogenerate`.
- **Revision seam** — `0001_baseline.py` is empty because the scaffold ships no tables; the first table-backed feature generates the next revision from `Base.metadata`. `poe migrate` applies `alembic upgrade head`; `poe migrate:generate` and `poe revision` are the revision helpers.
- **Boot seam** — the manifest's `instantiate.runtime.migrate` (`.venv/bin/alembic upgrade head`) is injected into the composed project's root `deploy/entrypoint.sh` as `MIGRATE_CMD` and runs before `APP_CMD` under `set -e`; the app never migrates itself on startup.

### `tests/` — the two test lanes
**Purpose**: unit specs (no Docker) and integration specs that boot the real app against a real MySQL.
**Files**: `tests/conftest.py`; `tests/unit/{test_app_health_gateway,test_app_host,test_boot,test_telemetry,test_logging_bridge,test_health_telemetry,test_telemetry_http}.py`; `tests/integration/conftest.py`; `tests/integration/{test_health,test_telemetry_db}.py`
**Seam(s)**: `tests/integration/conftest.py` starts MySQL through Testcontainers and drives the real app in-process over ASGI; unit specs construct fakes directly. The self-health base-URL derivation is pinned in `tests/unit/test_app_host.py`, and the module entrypoint's configured port and dev-only reload in `tests/unit/test_boot.py`. The telemetry contract is split by clause: `test_telemetry.py` (resource/config/runtime/pool), `test_logging_bridge.py` (record shape/correlation/redaction), `test_health_telemetry.py` (gauge/counter/transitions), and `test_telemetry_http.py` (ASGI boundary/catalog/buckets with a stub checker). `tests/integration/test_telemetry_db.py` is DB-backed extra evidence. Put a shared builder next to `tests/conftest.py` rather than copying fixtures per spec. `uv run poe check` is the Docker-free fast gate; the integration lane runs against a real MySQL.

### Repo root — packaging, deploy, CI
**Purpose**: the toolchain, configuration and container story around the package.
**Files**: `pyproject.toml`; `alembic.ini`, `migrations/`; `Dockerfile`, `docker-compose.yml`, `.env.example`; `.pre-commit-config.yaml`; `.github/workflows/ci.yml` (the publish workflow and root image live at the project root, composed by creation, not in the lane)
**Seam(s)**: `pyproject.toml` carries every tool's config and the `poe` task graph — `poe check` (lint, format-check, typecheck, contracts, unit tests) is the verification ladder's fast rung, its `import-linter` contracts are the layer gate, and `poe migrate` / `poe migrate:generate` / `poe revision` own schema changes. `docker-compose.yml` provides only the MySQL dependency; the schema comes from `poe migrate`, not a mounted init script. `Dockerfile` is the creation-only backend build-stage fragment (uv resolves the venv) that a project's root image composes and creation keeps out of the lane; the manifest's runtime copies `alembic.ini` and `migrations/` into that image and declares the boot migrate command. `.pre-commit-config.yaml` runs the branch guard plus the unit lane.

## Entry points

- `src/template/application/boot.py` — the process: `app` is what uvicorn imports, `main()` runs uvicorn on `HTTP_PORT`; both build the `Container`.
- `src/template/httpapi/configuration/server.py` — `build_app` mounts the controllers and installs the exception handlers.
- `tests/integration/conftest.py` — the integration lane's entry: Testcontainers MySQL plus the real app over ASGI.
- `Dockerfile` + `docker-compose.yml` — the container story: the `Dockerfile` is the creation-only backend build-stage fragment (the resolved venv) that a project's root image composes, and `docker-compose.yml` provides the MySQL sidecar for local runs. The composed project's `deploy/entrypoint.sh` applies the manifest's `MIGRATE_CMD` before `APP_CMD` at boot.
- `migrations/env.py` — the migration entry: Alembic loads it with the lane's `Settings` and `Base.metadata`, and `alembic upgrade head` applies pending revisions.
