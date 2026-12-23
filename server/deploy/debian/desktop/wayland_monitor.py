# SPDX-License-Identifier: AGPL-3.0-only
"""Read a selected KDE monitor and confirm its pointer before pressing a button."""
import socket
import subprocess
import threading
import time
from pathlib import Path

from PIL import Image
from desktop_session import Refused, require


class PortalMonitor:
    def __init__(self, fd, node):
        self.channel, peer = socket.socketpair()
        self.channel.settimeout(1.5)
        try:
            helper = Path(__file__).with_name("faro-wayland-monitor")
            self.child = subprocess.Popen([helper, str(fd), str(node), str(peer.fileno())],
                                          pass_fds=(fd, peer.fileno()), stdin=subprocess.DEVNULL,
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            self.channel.close()
            raise
        finally:
            peer.close()
        self.buffer = bytearray()
        self.late = False
        self.lock = threading.Lock()
        self.size = None

    def receive(self, count):
        while len(self.buffer) < count:
            part = self.channel.recv(1 << 20)
            require(part, "guest_unavailable")
            self.buffer += part

    def answer(self):
        """The next answer of the helper, once it is whole: what arrived before a timeout waits in the buffer."""
        while not self.buffer.count(b"\n", 0, 128):
            require(len(self.buffer) < 128, "guest_unavailable")
            self.receive(len(self.buffer) + 1)
        start = self.buffer.index(b"\n") + 1
        fields = self.buffer[:start].split()
        require(len(fields) == 6, "guest_unavailable")
        kind = fields[0]
        w, h, x, y, sequence = map(int, fields[1:])
        require(kind == b"N" or 0 < w <= 16384 and 0 < h <= 16384 and w * h <= 40 * 1024 * 1024, "guest_unavailable")
        end = start + (w * h * 4 if kind == b"F" else 0)
        self.receive(end)
        pixels = self.buffer[start:end]
        del self.buffer[:end]
        return kind, w, h, x, y, sequence, pixels

    def read(self, op):
        with self.lock:
            try:
                if self.late:
                    # What the last question got too late is not the answer to this one.
                    self.answer()
                    self.late = False
                self.channel.sendall(op)
                self.late = True
                kind, w, h, x, y, sequence, pixels = self.answer()
                self.late = False
            except (OSError, ValueError) as error:
                raise Refused("guest_unavailable") from error
        require(kind != b"N", "observe_again")
        if op == b"P":
            return w, h, x, y, sequence
        image = Image.frombytes("RGB", (w, h), pixels, "raw", "BGRX")
        image.thumbnail((1920, 1080), Image.Resampling.BILINEAR)
        self.size = image.size
        return image

    def position_pointer(self, portal, node, target, size, logical, check):
        x, y = target
        w, h = size
        def move(px, py):
            check()
            portal.input("NotifyPointerMotionAbsolute", "udd", node, px * logical[0] / w, py * logical[1] / h)
        _, _, _, _, before = self.read(b"P")
        neighbor = x - 2 if x >= w / 2 else x + 2
        move(max(.5, min(w - .5, neighbor + .5)), y + .5)
        move(x + .5, y + .5)
        until = time.monotonic() + 1.1
        next_motion = time.monotonic() + .06
        while time.monotonic() < until:
            check()
            raw_w, raw_h, actual_x, actual_y, sequence = self.read(b"P")
            if sequence > before and actual_x >= 0 and actual_y >= 0:
                if abs(actual_x - (x + .5) * raw_w / w) <= 1.5 and abs(actual_y - (y + .5) * raw_h / h) <= 1.5:
                    return
            now = time.monotonic()
            if now >= next_motion:
                # Plasma can shorten the first absolute motion at an output edge.
                if actual_x < 0 or actual_y < 0:
                    move(w / 2, h / 2)
                move(x + .5, y + .5)
                next_motion = now + .06
            time.sleep(.012)
        raise Refused("observe_again")

    def close(self):
        self.channel.close()
        try:
            self.child.wait(timeout=.4)
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait()
