"""Read-only Windows MaaPetit soak sampler. Attach to a fresh, isolated desktop run.

uv run --no-project --with psutil --with pywin32 python scripts/island_soak.py --pid PID --out .build/soak-1
Add --timeline DIR/island-timeline.jsonl only for a dedicated opt-in trace.
"""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import ExitStack
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import time
from typing import Any, BinaryIO

from island_baseline import Gpu, sample_tree, summarize


def drivers() -> list[dict[str, str]] | None:
    try:
        output = subprocess.check_output([
            "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8; "
            "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress",
        ], stderr=subprocess.DEVNULL, timeout=15)
        value = json.loads(output.decode("utf-8-sig"))
        return [{"Name": item["Name"], "DriverVersion": item["DriverVersion"]} for item in
                (value if isinstance(value, list) else [value])]
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return None


def shared_reader(path: Path) -> BinaryIO:
    if os.name != "nt":
        return path.open("rb")
    # A normal Python file handle can block the producer's rename during rotation.
    import ctypes
    from ctypes import wintypes
    import msvcrt

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    # GENERIC_READ, FILE_SHARE_READ | WRITE | DELETE, OPEN_EXISTING.
    handle = create(str(path), 0x80000000, 7, None, 3, 0, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        kernel.CloseHandle(wintypes.HANDLE(handle))
        raise
    return os.fdopen(fd, "rb")


class Timeline:
    """Follow the currently open file across renames. Keep only allowlisted fields for pairing."""

    def __init__(self, path: Path, scratch: Path):
        self.path = path
        self.spool = scratch / "filtered.jsonl"
        self.spool.touch()
        self.reader = shared_reader(path)
        self.reader.seek(0, 2)
        self.sessions: dict[str, int] = {}
        self.counts: Counter[str] = Counter()
        self.rotations = self.gaps = self.invalid = self.errors = 0

    def close(self):
        self.reader.close()

    def filter_row(self, line: bytes) -> dict[str, Any]:
        row = json.loads(line)
        who, stage = row["source"], row["stage"]
        if who not in ("host", "island", "resident", "stats", "debug") or stage not in (
            "receive", "duplicate", "gap", "read", "coalesced", "unchanged", "recovery", "timeout",
            "commit", "frame", "scene", "create", "destroy", "fish", "insect", "shore", "show", "hide", "shutdown",
        ):
            raise ValueError
        safe = {"source": who, "stage": stage}
        for key in ("at_us", "revision", "dropped"):
            if type(row[key]) is not int or not 0 <= row[key] < 2**64:
                raise ValueError
            safe[key] = row[key]
        if isinstance(row.get("session"), str) and row["session"]:
            safe["session"] = self.sessions.setdefault(row["session"], len(self.sessions) + 1)
        timing = row.get("timing") or {}
        safe["timing"] = {key: timing[key] for key in ("recognition_us", "confirmed_us", "written_us", "sent_us")
                          if type(timing.get(key)) is int and 0 <= timing[key] < 2**64}
        self.counts[f"{who}.{stage}"] += 1
        return safe

    def drain(self):
        with self.spool.open("a", encoding="utf-8") as output:
            while True:
                pos = self.reader.tell()
                line = self.reader.readline()
                if not line.endswith(b"\n"):
                    self.reader.seek(pos)
                    return
                try:
                    output.write(json.dumps(self.filter_row(line)) + "\n")
                except (ValueError, KeyError, TypeError, AttributeError):
                    self.invalid += 1

    def poll(self):
        try:
            self.drain()
            original = os.fstat(self.reader.fileno())
            current = self.path.stat()
            if not os.path.samestat(original, current) or current.st_size < self.reader.tell():
                self.drain()
                previous = self.path.with_suffix(".previous.jsonl")
                if not previous.exists() or not os.path.samestat(original, previous.stat()):
                    self.gaps += 1
                replacement = shared_reader(self.path)
                self.reader.close()
                self.reader = replacement
                self.rotations += 1
                self.drain()
            return dict(self.counts)
        except OSError:
            self.errors += 1
            return None

    def report(self):
        pool: dict[str, list[float]] = {}
        report = summarize(self.spool, pool=pool)
        delays = pool["confirmed_to_frame"]
        report["confirmed_to_frame_ms"] = ({"start": delays[0], "peak": max(delays), "end": delays[-1]}
                                           if delays else None)
        return {**report, "rotations": self.rotations, "rotation_gaps": self.gaps,
                "read_errors": self.errors, "invalid_lines": self.invalid,
                "partial_tail": bool(self.reader.read(1))}


class Group:
    """Present a flat process group to sample_tree without double-counting descendants."""

    def __init__(self, members):
        self.members = members

    def children(self, recursive):
        return self.members[1:]

    def __getattr__(self, key):
        return getattr(self.members[0], key)


def windows() -> Counter[int] | None:
    import win32gui  # ty: ignore[import-not-found]
    import win32process  # ty: ignore[import-not-found]

    result: Counter[int] = Counter()

    def visit(hwnd, _):
        result[win32process.GetWindowThreadProcessId(hwnd)[1]] += 1
        return True

    try:
        win32gui.EnumWindows(visit, None)
        return result
    except win32gui.error:
        return None


def metrics(row, prev, hwnd):
    valid = not row["failed"]
    stable = valid and prev and not prev["failed"] and row["pids"] == prev["pids"]
    cpu = None
    if stable and row["at"] > prev["at"] and row["cpu_seconds"] >= prev["cpu_seconds"]:
        cpu = round(100 * (row["cpu_seconds"] - prev["cpu_seconds"]) / (row["at"] - prev["at"]), 3)
    return {**{k: row[k] for k in ("processes", "failed", "private_mib", "handles", "gpu_engine_sum_pct",
                                    "dedicated_mib", "shared_mib")},
            "cpu_core_pct": cpu,
            "top_level_windows": sum(hwnd[pid] for pid in row["pids"]) if valid and hwnd is not None else None}


def summary(rows):
    result = {}
    for group in ("host", "webview2"):
        result[group] = {}
        for key in rows[0][group]:
            values = [row[group][key] for row in rows]
            observed = [v for v in values if v is not None]
            result[group][key] = {"start": observed[0] if key == "cpu_core_pct" and observed else values[0], "peak": max(observed, default=None),
                                  "end": values[-1], "missing": len(values) - len(observed)}
    return result


def monitor(root, seconds, interval, out, timeline):
    import psutil  # ty: ignore[import-not-found]

    out.mkdir(parents=True, exist_ok=False)
    report = {"windows": platform.version(), "gpu_drivers": drivers(), "target_s": seconds,
              "interval_s": interval, "timer_count": None, "draw_count": None, "scene_switch_ms": None,
              "limitations": "No timer, draw or scene-switch instrumentation. Frame is a UI callback, not scanout. "
                             "Window counts include hidden top-level windows. CPU uses one core as 100%, starting at first valid interval."}
    rows = []
    previous = {}
    with ExitStack() as stack:
        stream = stack.enter_context((out / "samples.jsonl").open("x", encoding="utf-8"))
        gpu = {}
        for name in ("host", "webview2"):
            gpu[name] = Gpu()
            stack.callback(gpu[name].pdh.CloseQuery, gpu[name].query)
        trace = None
        if timeline:
            scratch = stack.enter_context(tempfile.TemporaryDirectory())
            trace = Timeline(timeline, Path(scratch))
            stack.callback(trace.close)
        start = time.monotonic()
        status = "interrupted"
        try:
            while True:
                if not root.is_running():
                    status = "host_exited"
                    break
                children = root.children(recursive=True)
                views = []
                failed = 0
                for proc in children:
                    try:
                        if proc.name().lower() == "msedgewebview2.exe":
                            views.append(proc)
                    except psutil.Error:
                        failed += 1
                hwnd = windows()
                elapsed = time.monotonic() - start
                sample: dict[str, Any] = {"elapsed_s": round(elapsed, 3)}
                for name, members in (("host", [root]), ("webview2", views)):
                    row: dict[str, Any]
                    if members:
                        row = sample_tree(Group(members), gpu[name])
                    else:
                        row = dict(processes=0, failed=0, pids=set(), at=time.monotonic(),
                                   cpu_seconds=0, private_mib=0, handles=0, **gpu[name].sample(set()))
                    if name == "webview2" and failed:
                        row["failed"] += failed
                        for key in ("private_mib", "handles", "gpu_engine_sum_pct", "dedicated_mib", "shared_mib"):
                            row[key] = None
                    sample[name] = metrics(row, previous.get(name), hwnd)
                    previous[name] = row
                sample["events"] = trace.poll() if trace else None
                rows.append(sample)
                stream.write(json.dumps(sample) + "\n")
                stream.flush()
                if elapsed >= seconds:
                    status = "duration_reached"
                    break
                time.sleep(min(interval, seconds - elapsed))
        except psutil.Error:
            status = "process_unavailable"
        except KeyboardInterrupt:
            pass
        if trace:
            trace.poll()
        report.update(status=status, samples=len(rows), elapsed_s=rows[-1]["elapsed_s"] if rows else 0,
                      resources=summary(rows) if rows else None, timeline=trace.report() if trace else None)
        (out / "summary.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pid", required=True, type=int)
    parser.add_argument("--out", required=True, type=Path, help="new output directory")
    parser.add_argument("--seconds", type=int, default=28800)
    parser.add_argument("--interval", type=int, default=10)
    parser.add_argument("--timeline", type=Path, help="existing opt-in island-timeline.jsonl (new events only)")
    args = parser.parse_args()
    if os.name != "nt" or not 1 <= args.interval <= args.seconds or args.pid <= 0:
        parser.error("requires Windows, a positive PID and 1 <= interval <= seconds")
    import psutil  # ty: ignore[import-not-found]

    try:
        root = psutil.Process(args.pid)
        if root.name().lower() != "maapetit.exe":
            parser.error("expected MaaPetit.exe")
        if args.timeline and args.timeline.name != "island-timeline.jsonl":
            parser.error("expected island-timeline.jsonl")
        status = monitor(root, args.seconds, args.interval, args.out, args.timeline)
    except (OSError, psutil.Error) as error:
        parser.error(type(error).__name__)
    if status != "duration_reached":
        raise SystemExit(status)


if __name__ == "__main__":
    main()
