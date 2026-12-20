"""Offline soak sampler checks. No running game or desktop required."""
from collections import Counter
import json

from island_soak import Group, Timeline, metrics, summary


def test_group_metrics_and_unavailable_intervals():
    row = dict(processes=2, failed=0, pids={1, 2}, at=4, cpu_seconds=10, handles=110,
               private_mib=42, gpu_engine_sum_pct=None, dedicated_mib=3, shared_mib=7)
    prev = dict(row, at=2, cpu_seconds=9)
    hwnd = Counter({1: 2, 2: 1, 3: 5})
    assert Group([1, 2, 3]).children(True) == [2, 3]
    valid = metrics(row, prev, hwnd)
    assert valid["cpu_core_pct"] == 50
    assert valid["top_level_windows"] == 3
    assert "pids" not in valid
    assert metrics(row, dict(prev, pids={1}), hwnd)["cpu_core_pct"] is None
    assert metrics(row, dict(prev, failed=1), hwnd)["cpu_core_pct"] is None
    assert metrics(row, dict(prev, cpu_seconds=11), hwnd)["cpu_core_pct"] is None
    first = metrics(prev, None, None)
    assert first["top_level_windows"] is None
    rows = [{"host": m, "webview2": first} for m in (first, valid, dict(valid, handles=90))]
    report = summary(rows)
    assert report["host"]["handles"] == dict(start=110, peak=110, end=90, missing=0)
    assert report["host"]["cpu_core_pct"] == dict(start=50, peak=50, end=50, missing=1)
    assert report["webview2"]["gpu_engine_sum_pct"]["missing"] == 3


def test_live_trace_rotation_partial_lines_and_privacy(tmp_path):
    def event(who, stage, at):
        return json.dumps(dict(source=who, stage=stage, at_us=at, session="private-session",
                               revision=1, timing=dict(confirmed_us=1000, secret="private"),
                               dropped=0, uid="private-uid", path="private-path")) + "\n"

    path = tmp_path / "island-timeline.jsonl"
    path.write_text(event("host", "duplicate", 1))
    trace = Timeline(path, tmp_path)
    try:
        assert trace.poll() == {}
        line = event("host", "receive", 2000)
        with path.open("a") as stream:
            stream.write(line[:12])
        assert trace.poll() == {}
        with path.open("a") as stream:
            stream.write(line[12:] + event("island", "commit", 5000))
        path.rename(path.with_suffix(".previous.jsonl"))
        path.write_text(event("island", "frame", 8000) + event("private", "frame", 9000) + "bad\n")
        assert trace.poll() == {"host.receive": 1, "island.commit": 1, "island.frame": 1}
        trace.poll()
        report = trace.report()
        assert report["timings_ms"]["confirmed_to_frame"]["p95"] == 7
        assert report["confirmed_to_frame_ms"] == dict(start=7, peak=7, end=7)
        assert report["rotations"] == 1 and not report["rotation_gaps"]
        assert report["invalid_lines"] == 2
        assert "private" not in trace.spool.read_text() + json.dumps(report)
    finally:
        trace.close()


def test_trace_flags_missed_rotation(tmp_path):
    path = tmp_path / "island-timeline.jsonl"
    path.touch()
    trace = Timeline(path, tmp_path)
    try:
        path.rename(tmp_path / "old")
        path.with_suffix(".previous.jsonl").touch()
        path.touch()
        trace.poll()
        assert trace.report()["rotation_gaps"] == 1
    finally:
        trace.close()
