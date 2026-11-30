"""Settings, read from the environment. Nothing here has a default that holds a credential."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass


class ConfigError(RuntimeError):
    """The environment does not say how to reach the database or the broker."""


@dataclass(frozen=True)
class Settings:
    database_url: str
    amqp_url: str
    # ingest.md section 4.2: the fast-path publish is a hard 50ms, not a retry.
    publish_timeout: float = 0.05
    # ingest.md section 4.2: statement timeout on the request path's queries.
    statement_timeout_ms: int = 100
    # ingest.md section 4.1 step 4: every 1s, rows older than 2s, at most 100 at a time.
    sweep_interval: float = 1.0
    sweep_min_age: float = 2.0
    sweep_batch_size: int = 100
    # The publisher's background reconnect backoff. Capped at 1s so that a broker that comes back
    # is found within a second, leaving the sweep room to finish inside the 5s end-to-end budget.
    reconnect_initial: float = 0.25
    reconnect_max: float = 1.0
    pool_max_size: int = 10
    # How long the request path waits for a pooled connection before failing: the ack budget
    # (ingest.md section 4.2) cannot absorb the pool library's 30s default.
    pool_timeout: float = 0.1
    # Opening a new connection is not on the request path, so it may take longer.
    connect_timeout: float = 2.0

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> Settings:
        env = os.environ if environ is None else environ
        missing = [k for k in ("GRIDLOCK_DATABASE_URL", "GRIDLOCK_AMQP_URL") if not env.get(k)]
        if missing:
            raise ConfigError(
                f"{', '.join(missing)} must be set: ingest-api has no default for how to reach "
                "its database or its broker."
            )
        defaults = cls(database_url="", amqp_url="")

        def tunable[T: (int, float)](name: str, default: T) -> T:
            raw = env.get(f"GRIDLOCK_{name.upper()}")
            if raw is None:
                return default
            try:
                return type(default)(raw)
            except ValueError:
                raise ConfigError(f"GRIDLOCK_{name.upper()}={raw!r} is not a number") from None

        return cls(
            database_url=env["GRIDLOCK_DATABASE_URL"],
            amqp_url=env["GRIDLOCK_AMQP_URL"],
            publish_timeout=tunable("publish_timeout", defaults.publish_timeout),
            statement_timeout_ms=tunable("statement_timeout_ms", defaults.statement_timeout_ms),
            sweep_interval=tunable("sweep_interval", defaults.sweep_interval),
            sweep_min_age=tunable("sweep_min_age", defaults.sweep_min_age),
            sweep_batch_size=tunable("sweep_batch_size", defaults.sweep_batch_size),
            reconnect_initial=tunable("reconnect_initial", defaults.reconnect_initial),
            reconnect_max=tunable("reconnect_max", defaults.reconnect_max),
            pool_max_size=tunable("pool_max_size", defaults.pool_max_size),
            pool_timeout=tunable("pool_timeout", defaults.pool_timeout),
            connect_timeout=tunable("connect_timeout", defaults.connect_timeout),
        )
