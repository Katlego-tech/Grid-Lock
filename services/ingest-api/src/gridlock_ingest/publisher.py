"""One long-lived AMQP connection and channel with publisher confirms.

A background task owns the connection: it connects, and when the connection is lost it
reconnects with backoff. The request path never connects or reconnects -- if the channel is
not open, `publish` fails at once (ingest.md section 4.1, step 3). The exchange topology
belongs to infra/rabbitmq/definitions.json: this module looks the exchange up, it declares
nothing.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging

import aio_pika
from aio_pika.abc import (
    AbstractChannel,
    AbstractConnection,
    AbstractExchange,
)
from aiormq.abc import DeliveredMessage

from gridlock_contracts.messages import EXCHANGE
from gridlock_ingest.config import Settings

log = logging.getLogger(__name__)


class PublisherUnavailable(RuntimeError):
    """The channel is not open; nothing was sent."""


class PublishFailed(RuntimeError):
    """The broker did not confirm the message in time, refused it, or the channel broke."""


class Publisher:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._connection: AbstractConnection | None = None
        self._channel: AbstractChannel | None = None
        self._exchange: AbstractExchange | None = None
        self._connected = asyncio.Event()
        self._task: asyncio.Task[None] | None = None

    @property
    def is_open(self) -> bool:
        return (
            self._exchange is not None and self._channel is not None and not self._channel.is_closed
        )

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="publisher-connection")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def wait_connected(self, timeout: float) -> None:
        async with asyncio.timeout(timeout):
            await self._connected.wait()

    async def publish(self, routing_key: str, body: bytes, *, message_id: str) -> None:
        exchange, channel = self._exchange, self._channel
        if exchange is None or channel is None or channel.is_closed:
            raise PublisherUnavailable("the broker channel is not open")
        message = aio_pika.Message(
            body,
            content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            message_id=message_id,
        )
        try:
            async with asyncio.timeout(self._settings.publish_timeout):
                # mandatory: a message no queue is bound for is returned, not silently dropped.
                confirmation = await exchange.publish(message, routing_key, mandatory=True)
        except TimeoutError:
            raise PublishFailed(
                f"no broker confirm within {self._settings.publish_timeout}s"
            ) from None
        except Exception as exc:
            raise PublishFailed(f"{type(exc).__name__}: {exc}") from exc
        if isinstance(confirmation, DeliveredMessage):
            # A basic.return: the broker took the message and handed it back unrouted.
            raise PublishFailed("the broker returned the message: no queue is bound for it")

    async def _run(self) -> None:
        delay = self._settings.reconnect_initial
        while True:
            lost = asyncio.Event()

            def on_lost(*_: object, event: asyncio.Event = lost) -> None:
                event.set()

            try:
                connection = await aio_pika.connect(self._settings.amqp_url, timeout=5)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log.warning("broker unreachable (%s); retrying in %.1fs", exc, delay)
            else:
                try:
                    connection.close_callbacks.add(on_lost)
                    channel = await connection.channel(
                        publisher_confirms=True, on_return_raises=True
                    )
                    channel.close_callbacks.add(on_lost)
                    exchange = await channel.get_exchange(EXCHANGE, ensure=True)
                    self._connection, self._channel, self._exchange = connection, channel, exchange
                    self._connected.set()
                    delay = self._settings.reconnect_initial
                    log.info("publisher connected to the broker")
                    await lost.wait()
                    log.warning("broker connection lost")
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    log.warning("publisher setup failed (%s); retrying in %.1fs", exc, delay)
                finally:
                    self._exchange = self._channel = self._connection = None
                    self._connected.clear()
                    with contextlib.suppress(Exception):
                        await asyncio.shield(connection.close())
            await asyncio.sleep(delay)
            delay = min(delay * 2, self._settings.reconnect_max)
