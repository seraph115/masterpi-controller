from __future__ import annotations

import asyncio
import socket
import struct
import time
from collections import deque
from typing import AsyncGenerator

SOI = b"\xff\xd8"
EOI = b"\xff\xd9"


def parse_jpeg_dimensions(data: bytes) -> tuple[int | None, int | None]:
    """Parse (width, height) from a JPEG byte buffer without external image libs."""
    if len(data) < 4 or data[:2] != SOI:
        return None, None
    i = 2
    n = len(data)
    while i + 4 < n:
        if data[i] != 0xFF:
            i += 1
            continue
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            break
        marker = data[i]
        i += 1
        if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
            continue
        if i + 2 > n:
            break
        seg_len = struct.unpack(">H", data[i : i + 2])[0]
        if seg_len < 2 or i + seg_len > n:
            break
        # SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            if i + 7 <= n:
                height, width = struct.unpack(">HH", data[i + 3 : i + 7])
                return width, height
            break
        i += seg_len
    return None, None


class VideoHub:
    """
    Single-connection shared live video distributor for MasterPi's :8080 MJPEG server.

    - Maintains ONE raw asyncio TCP connection to MasterPi (avoiding HTTP/1.1 parser
      stalls against mjpg_server.py's quirky HTTP/1.0 multipart format).
    - Broadcasts complete JPEG frames to unlimited HTTP MJPEG and WebSocket clients.
    - Tracks real-time FPS, bitrate (KB/s), resolution, and auto-reconnects on drop.
    """

    def __init__(self, host: str, port: int = 8080) -> None:
        self._host = host
        self._port = port
        self._task: asyncio.Task[None] | None = None
        self._reconnect_event = asyncio.Event()
        self._frame_cond = asyncio.Condition()
        self._stop = False

        self.latest_frame: bytes | None = None
        self.frame_seq: int = 0
        self.last_frame_ts: float = 0.0
        self.width: int | None = None
        self.height: int | None = None
        self.status: str = "connecting"
        self.last_error: str | None = None
        self.clients: int = 0

        # Sliding 2.5s window of (monotonic_ts, byte_len)
        self._window: deque[tuple[float, int]] = deque()

    @property
    def host(self) -> str:
        return self._host

    async def start(self) -> None:
        self._stop = False
        self._task = asyncio.create_task(self._upstream_loop())

    async def close(self) -> None:
        self._stop = True
        self._reconnect_event.set()
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    def set_host(self, host: str) -> None:
        cleaned = host.strip()
        if cleaned and cleaned != self._host:
            self._host = cleaned
            self.status = "reconnecting"
            self.last_error = None
            self._reconnect_event.set()

    def trigger_reconnect(self) -> None:
        self.status = "reconnecting"
        self._reconnect_event.set()

    def get_stats(self) -> dict:
        now = time.monotonic()
        cutoff = now - 2.5
        while self._window and self._window[0][0] < cutoff:
            self._window.popleft()

        fps = 0.0
        kbps = 0.0
        if len(self._window) >= 2:
            span = max(0.25, self._window[-1][0] - self._window[0][0])
            fps = round((len(self._window) - 1) / span, 1)
            total_bytes = sum(sz for _, sz in self._window)
            kbps = round((total_bytes / 1024.0) / span, 1)
        elif len(self._window) == 1:
            fps = 0.5
            kbps = round(self._window[0][1] / 1024.0, 1)

        age_s = round(now - self.last_frame_ts, 2) if self.last_frame_ts else None
        live_status = self.status
        if live_status == "live" and age_s is not None and age_s > 3.5:
            live_status = "stalled"

        return {
            "status": live_status,
            "host": self._host,
            "port": self._port,
            "fps": fps,
            "kbps": kbps,
            "width": self.width,
            "height": self.height,
            "frame_seq": self.frame_seq,
            "clients": self.clients,
            "age_s": age_s,
            "error": self.last_error,
        }

    async def subscribe_frames(
        self, stop_event: asyncio.Event | None = None
    ) -> AsyncGenerator[tuple[int, bytes], None]:
        """Yield (frame_seq, jpeg_bytes) for each incoming frame."""
        self.clients += 1
        last_seq = -1
        try:
            # Immediately deliver cached fresh frame if available (< 3s old)
            if self.latest_frame is not None and (time.monotonic() - self.last_frame_ts) < 3.0:
                last_seq = self.frame_seq
                yield last_seq, self.latest_frame

            while not self._stop and not (stop_event and stop_event.is_set()):
                async with self._frame_cond:
                    try:
                        await asyncio.wait_for(
                            self._frame_cond.wait_for(
                                lambda: self.frame_seq != last_seq
                                or self._stop
                                or (stop_event is not None and stop_event.is_set())
                            ),
                            timeout=1.5,
                        )
                    except asyncio.TimeoutError:
                        continue
                    if self._stop or (stop_event and stop_event.is_set()) or self.latest_frame is None:
                        continue
                    last_seq = self.frame_seq
                    frame = self.latest_frame
                yield last_seq, frame
        finally:
            self.clients = max(0, self.clients - 1)

    async def _publish_frame(self, frame: bytes) -> None:
        now = time.monotonic()
        if self.width is None or self.frame_seq % 60 == 0:
            w, h = parse_jpeg_dimensions(frame)
            if w and h:
                self.width, self.height = w, h

        self.latest_frame = frame
        self.frame_seq += 1
        self.last_frame_ts = now
        self.status = "live"
        self.last_error = None
        self._window.append((now, len(frame)))
        cutoff = now - 2.5
        while self._window and self._window[0][0] < cutoff:
            self._window.popleft()

        async with self._frame_cond:
            self._frame_cond.notify_all()

    async def _upstream_loop(self) -> None:
        backoff = 1.0
        while not self._stop:
            self._reconnect_event.clear()
            writer: asyncio.StreamWriter | None = None
            try:
                self.status = "connecting" if self.frame_seq == 0 else "reconnecting"
                # Resolve host cleanly first so failed mDNS lookups don't leave orphaned futures
                loop = asyncio.get_running_loop()
                infos = await asyncio.wait_for(
                    loop.getaddrinfo(self._host, self._port, family=socket.AF_INET, type=socket.SOCK_STREAM),
                    timeout=2.5,
                )
                target_ip = infos[0][4][0]
                reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(target_ip, self._port),
                    timeout=3.0,
                )
                req = (
                    f"GET / HTTP/1.0\r\n"
                    f"Host: {self._host}:{self._port}\r\n"
                    f"User-Agent: MasterPi-VideoHub/2.0\r\n"
                    f"Connection: close\r\n\r\n"
                ).encode("ascii")
                writer.write(req)
                await writer.drain()

                buf = bytearray()
                backoff = 1.0

                while not self._stop and not self._reconnect_event.is_set():
                    chunk = await asyncio.wait_for(reader.read(16384), timeout=4.5)
                    if not chunk:
                        break
                    buf.extend(chunk)
                    if len(buf) > 2 * 1024 * 1024:
                        del buf[:-262144]

                    while True:
                        start = buf.find(SOI)
                        if start == -1:
                            if len(buf) > 2:
                                del buf[:-2]
                            break
                        end = buf.find(EOI, start + 2)
                        if end == -1:
                            if start > 0:
                                del buf[:start]
                            break
                        frame = bytes(buf[start : end + 2])
                        del buf[: end + 2]
                        if len(frame) >= 200:
                            await self._publish_frame(frame)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.status = "offline"
                self.last_error = str(exc) or exc.__class__.__name__
            finally:
                if writer is not None:
                    try:
                        writer.close()
                        await writer.wait_closed()
                    except Exception:
                        pass

            if self._stop:
                break
            if not self._reconnect_event.is_set():
                try:
                    await asyncio.wait_for(self._reconnect_event.wait(), timeout=backoff)
                except asyncio.TimeoutError:
                    pass
                backoff = min(3.0, backoff + 0.5)
