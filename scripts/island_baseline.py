"""Isolated Windows WebView2 replay and offline, redacted timeline analysis (#1105).

For the synthetic Win32 session KPI arm, pass --compare --include-rust --without-trace.
The result measures an isolated prototype, not feature parity with the live overlay.
"""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import redirect_stdout
import io
import json
import math
import os
from pathlib import Path
import platform
import subprocess
from threading import Timer
import tempfile
import time
from typing import Any


def distribution(values: list[float]) -> dict[str, float | int] | None:
    if not values:
        return None
    ordered = sorted(values)
    return {"n": len(values), "p50": round(ordered[math.ceil(len(values) * .5) - 1], 3),
            "p95": round(ordered[math.ceil(len(values) * .95) - 1], 3), "max": round(ordered[-1], 3)}


PAIRS = [("recognition", "confirmed"), ("confirmed", "written"), ("written", "sent"),
         ("sent", "receive"), ("receive", "commit"), ("commit", "frame"),
         ("confirmed", "commit"), ("confirmed", "frame")]


def summarize(path: Path, source: str = "island", *, pool: dict[str, list[float]] | None = None) -> dict[str, Any]:
    """Pair one notification to the first commit of its version in the same window.

    The complete UI population also includes initial and recovered snapshots. Each
    frame belongs only to the most recent matching commit in that lifecycle.
    """
    counts: Counter[str] = Counter()
    notifications: dict[tuple[int, str, int], dict[str, int]] = {}
    commits: list[dict[str, int]] = []
    latest: dict[tuple[int, str, int], dict[str, int]] = {}
    first: dict[tuple[int, str, int], dict[str, int]] = {}
    dropped = invalid = window = 0
    ended = False
    sources = {"island", "stats", "resident", "host", "debug"}
    stages = {"receive", "duplicate", "gap", "read", "coalesced", "unchanged", "recovery", "timeout",
              "commit", "frame", "create", "destroy", "fish", "insect", "shore", "show", "hide", "shutdown"}
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            ended = False
            try:
                row = json.loads(line)
                who, stage = row["source"], row["stage"]
                if who not in sources or stage not in stages:
                    raise ValueError
                dropped = max(dropped, int(row["dropped"]))
                counts[f"{who}.{stage}"] += 1
                ended = who == "host" and stage == "shutdown"
                if who == source and stage in ("create", "destroy"):
                    window += 1
                if not row.get("session"):
                    continue
                key = (window, row["session"], int(row["revision"]))
                at = int(row["at_us"])
                if who == source and stage == "commit":
                    commit = {"commit": at}
                    commits.append(commit)
                    first.setdefault(key, commit)
                    latest[key] = commit
                elif who == source and stage == "frame" and key in latest:
                    latest.pop(key)["frame"] = at
                elif who == "host" and stage == "receive":
                    event = notifications.setdefault(key, {"receive": at})
                    for name in ("recognition", "confirmed", "written", "sent"):
                        value = (row.get("timing") or {}).get(name + "_us")
                        if type(value) is int:
                            event[name] = value
            except (ValueError, KeyError, TypeError, AttributeError):
                invalid += 1
    for key, point in notifications.items():
        point.update(first.get(key, {}))
    timings = {}
    for start, end in PAIRS:
        values = []
        for point in notifications.values():
            if start not in point or end not in point:
                continue
            elapsed = point[end] - point[start]
            if elapsed < 0:
                invalid += 1
                continue
            values.append(elapsed / 1000)
        name = f"{start}_to_{end}"
        timings[name] = distribution(values)
        if pool is not None:
            pool.setdefault(name, []).extend(values)
    frames = [(c['frame'] - c['commit']) / 1000 for c in commits if c.get('frame', -1) >= c['commit']]
    if pool is not None:
        pool.setdefault('all_commits_to_frame', []).extend(frames)
    return {"source": source, "counts": dict(counts), "timings_ms": timings,
            "all_commits_to_frame_ms": distribution(frames), "commits_without_frame": len(commits) - len(frames),
            "received_without_commit": sum("commit" not in p for p in notifications.values()),
            "clean_shutdown": ended, "dropped": dropped, "invalid_rows_or_deltas": invalid}


def aggregate(paths: list[Path], source: str = 'island') -> dict[str, Any]:
    pool: dict[str, list[float]] = {}
    runs = [summarize(path, source, pool=pool) for path in paths]
    return {'runs': runs, 'pooled_ms': {k: distribution(v) for k, v in pool.items()}}


def validate_replay(rows: list[dict[str, Any]], report: dict[str, Any], seconds: int) -> list[list[int]]:
    windows: list[list[int]] = []
    opened = False
    for row in rows:
        if row['source'] != 'island':
            continue
        if row['stage'] == 'create':
            windows.append([])
            opened = True
        elif row['stage'] == 'destroy':
            opened = False
        elif row['stage'] == 'commit':
            if not opened:
                raise RuntimeError('commit outside a live window')
            windows[-1].append(row['revision'])
    # A show reloads revision 100 after the hidden component invalidates its loader.
    counts = report['counts']
    required = {'host.duplicate': 2, 'host.gap': 3, 'host.receive': seconds + 3,
                'island.create': 2, 'island.destroy': 2, 'island.hide': 1, 'island.show': 1}
    if (windows != [[100, 100, 101, 102, 104, 105], list(range(105, 106 + seconds))]
            or any(counts.get(k) != v for k, v in required.items())
            or not report['clean_shutdown'] or report['dropped'] or report['received_without_commit']
            or report['invalid_rows_or_deltas'] or any(
                not metric or metric['n'] != seconds + 3
                for key, metric in report['timings_ms'].items() if not key.startswith('recognition_'))):
        raise RuntimeError(f'incomplete replay, inspect timeline: {windows}, {counts}')
    return windows


class Gpu:
    """PDH English counter names work on localized Windows. Missing counters are null."""
    def __init__(self):
        import win32pdh as pdh  # ty: ignore[import-not-found]
        self.pdh = pdh
        self.query = pdh.OpenQuery()
        self.counters = {}
        for metric, path in {
            "gpu_engine_sum_pct": r"\GPU Engine(*)\Utilization Percentage",
            "dedicated_mib": r"\GPU Process Memory(*)\Dedicated Usage",
            "shared_mib": r"\GPU Process Memory(*)\Shared Usage",
        }.items():
            try:
                self.counters[metric] = pdh.AddEnglishCounter(self.query, path)
            except pdh.error:
                self.counters[metric] = None

    def sample(self, pids: set[int]) -> dict[str, float | None]:
        pdh = self.pdh
        result: dict[str, float | None] = {key: None for key in self.counters}
        try:
            pdh.CollectQueryData(self.query)
        except pdh.error:
            return result
        for metric, counter in self.counters.items():
            if counter is None:
                continue
            try:
                readings = pdh.GetFormattedCounterArray(counter, pdh.PDH_FMT_DOUBLE)
                values = [v for k, v in readings.items() if k.startswith('pid_') and int(k.split('_')[1]) in pids]
                if values:
                    result[metric] = round(sum(values) / (1 if metric.endswith('pct') else 1048576), 3)
            except (pdh.error, ValueError):
                continue
        return result


def sample_tree(root: Any, gpu: Gpu) -> dict[str, Any]:
    import psutil  # ty: ignore[import-not-found]
    pids = set()
    cpu = private = handles = switches = 0
    processes = [root, *root.children(recursive=True)]
    for proc in processes:
        try:
            with proc.oneshot():
                memory = proc.memory_info().private
                times = proc.cpu_times()
                count = proc.num_handles()
                context = proc.num_ctx_switches()
            pids.add(proc.pid)
            cpu += times.user + times.system
            private += memory
            handles += count
            switches += context.voluntary + context.involuntary
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    failed = len(processes) - len(pids)
    metrics = gpu.sample(pids)
    return {"processes": len(processes), "sampled": len(pids), "failed": failed,
            "private_mib": None if failed else round(private / 1048576, 3), "handles": None if failed else handles,
            "cpu_seconds": cpu, "switches": switches, "at": time.monotonic(), "pids": pids,
            **{k: None if failed else v for k, v in metrics.items()}}


def check_state(state: dict[str, Any], expected: dict[str, Any], arm: str) -> bool:
    react = dict(state)
    painted = react.pop('nativePaint', False)
    if react != expected:
        return False
    if not expected['visible'] and arm == 'native':
        return state.get('nativePaint') is False
    if expected['visible'] and painted is not (arm == 'native'):
        raise RuntimeError(f'{arm} renderer mismatch or fallback, refusing sample')
    return True


def run(exe: Path, directory: Path, seconds: int, diagnostics: bool, arm: str = 'webview',
        *, compare: bool = False, compare_values: bool = False) -> dict[str, Any]:
    import psutil  # ty: ignore[import-not-found]
    from maapetit.agent import client_events, fishing_stats

    directory.mkdir(parents=True, exist_ok=False)
    samples = []
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as scratch:
        root = Path(scratch)
        (root / '.island-replay').touch()
        # Advance the active clock only at catches so each arm has identical
        # rate inputs, independent of host startup and IPC delays.
        active_seconds = 0.0
        tracker = fishing_stats.FishingSessionTracker(
            'coastal', root=root, meta={'maa_task_id': 1},
            clock=(lambda: active_seconds) if compare_values else None,
        )
        tracker.session_id = 'coastal-0123456789'
        # Seed one real committed ledger at 100. The first visible revision is 101.
        with redirect_stdout(io.StringIO()):
            for _ in range(100):
                active_seconds += 36
                tracker.record_catch('蓝带荷包鱼', casts=tracker.catches + 1)
        env = dict(os.environ, MAAPETIT_ISLAND_DIAGNOSTICS='1' if diagnostics else '0')
        env.pop('MAAPETIT_CAPSULE_FAULT', None)
        env.pop('MAAPETIT_NATIVE_CAPSULE', None)
        if arm == 'native':
            env['MAAPETIT_NATIVE_CAPSULE'] = '1'
        overlay = arm != 'off'
        timings: dict[str, float | None] = {'host_ready_ms': None, 'cold_open_ms': None,
                                          'show_recovery_ms': None, 'reopen_ms': None}

        def elapsed_ms(start: float) -> float:
            return round((time.monotonic() - start) * 1000, 3)

        gpu = Gpu()
        launched = time.monotonic()
        command_line = [str(exe)]
        if compare_values and arm == 'native':
            command_line.append('--compare-values')
        if arm in ('ledger', 'rust'):
            command_line.append('--ledger-only' if arm == 'ledger' else '--rust-window')
        host = subprocess.Popen(command_line, cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                text=True, encoding='utf-8', env=env)
        assert host.stdin and host.stdout
        process = psutil.Process(host.pid)

        def send(line: str):
            assert host.stdin
            host.stdin.write(line.rstrip() + '\n')
            host.stdin.flush()

        def reply() -> str:
            assert host.stdout
            watchdog = Timer(15, host.kill)
            watchdog.start()
            try:
                response = host.stdout.readline().strip()
                if not response:
                    raise RuntimeError(f'benchmark host closed or timed out ({host.poll()})')
                return response
            finally:
                watchdog.cancel()

        def command(name: str):
            if not overlay:
                return
            send(name)
            if reply() != 'ok':
                raise RuntimeError(f'benchmark command failed: {name}')

        checks = []

        def check(revision: int, seq: int = 1):
            if not overlay:
                return
            expected = {'visible': seq != 2, 'active': seq != 4, 'revision': revision, 'seq': seq}
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                send('check')
                state = json.loads(reply())
                if arm in ('ledger', 'rust'):
                    # This synthetic scenario writes exactly one successful catch per cast.
                    target = dict(expected, catches=revision, casts=revision)
                    if {key: state.get(key) for key in target} != target:
                        raise RuntimeError(f'Rust ledger did not match fixture at revision {revision}')
                    if arm == 'rust' and state.get('nativePaint') is not expected['visible']:
                        raise RuntimeError('native surface visibility mismatch')
                    checks.append(state)
                    return
                observe_frame = compare_values and arm == 'native'
                values = state.pop('values', None) if observe_frame else None
                if check_state(state, expected, arm):
                    if observe_frame and expected['visible']:
                        # React may acknowledge a revision before the asynchronous paint.
                        if not isinstance(values, list) or not values or values[0] != f'{revision:,}条':
                            time.sleep(.1)
                            continue
                        state['values'] = values
                    checks.append(state)
                    return
                time.sleep(.1)
            raise RuntimeError(f'production React state not confirmed: {expected}')

        def capture() -> str:
            nonlocal active_seconds
            active_seconds += 24
            with redirect_stdout(io.StringIO()) as pipe:
                tracker.record_catch('蓝带荷包鱼', casts=tracker.catches + 1)
            value = pipe.getvalue()
            if not value.startswith(client_events.HARVEST_SESSION_EVENT_PREFIX):
                raise RuntimeError('no commit from replay agent')
            return value

        def phase(name: str, active: bool = False):
            print(directory.name, name, flush=True)
            prev = sample_tree(process, gpu)
            for _ in range(seconds):
                if active:
                    send(capture())
                time.sleep(1)
                row = sample_tree(process, gpu)
                elapsed = row['at'] - prev['at']
                row['elapsed_s'] = round(elapsed, 6)
                stable = not (row['failed'] or prev['failed']) and row['pids'] == prev['pids']
                for metric, field, scale in [('cpu_core_pct', 'cpu_seconds', 100), ('switches_per_s', 'switches', 1)]:
                    delta = row[field] - prev[field]
                    row[metric] = round(scale * delta / elapsed, 3) if stable and delta >= 0 else None
                samples.append({'phase': name, **{k: v for k, v in row.items() if k not in ('at', 'pids', 'cpu_seconds', 'switches')}})
                prev = row

        try:
            if reply() != 'host-ready':
                raise RuntimeError('benchmark host startup failed')
            timings['host_ready_ms'] = elapsed_ms(launched)
            if not compare:
                phase('off')
            started = time.monotonic()
            command('open')
            time.sleep(.5 if compare else 3)
            check(100)
            if compare:
                if overlay:
                    timings['cold_open_ms'] = elapsed_ms(started)
                time.sleep(2)
            phase('idle')
            check(100)
            # Same active task, animation configuration and ledger on both sides.
            command('hide')
            check(0, 2)
            phase('hidden')
            check(0, 2)
            started = time.monotonic()
            command('show')
            check(100, 3)
            if overlay:
                timings['show_recovery_ms'] = elapsed_ms(started)
            time.sleep(.5)
            send(capture())  # 101
            check(101, 3)
            second = capture()
            send(second)
            send(second)
            check(102, 3)
            late = capture()
            send(capture())  # 104
            send(late)
            check(104, 3)
            capture()  # 105: deliberately withhold the notification
            command('stop')
            check(105, 4)
            time.sleep(1)
            command('close')
            time.sleep(1)
            started = time.monotonic()
            command('open')
            time.sleep(.5 if compare else 2)
            check(105)
            if compare:
                if overlay:
                    timings['reopen_ms'] = elapsed_ms(started)
                time.sleep(1.5)
            phase('active', True)
            check(105 + seconds)
            command('close')
            time.sleep(.5)
            if compare:
                phase('closed')
            send('quit')
            if host.wait(timeout=15) != 0:
                raise RuntimeError('benchmark host exited abnormally')
        finally:
            if host.poll() is None:
                host.kill()
                host.wait()
            gpu.pdh.CloseQuery(gpu.query)
        report: dict[str, Any] = {'windows': platform.version(), 'diagnostics': diagnostics, 'samples': samples, 'react_checks': checks}
        if compare:
            report.update(arm=arm, timings=timings, idle_wakeups_per_s=None,
                          phases=summarize_samples([report]))
        if arm in ('ledger', 'rust'):
            report['ledger_checks'] = report.pop('react_checks')
            if any(row["processes"] != 1 or row["failed"] for row in samples):
                raise RuntimeError('Rust replay requires one fully sampled process')
            if arm == 'rust':
                validate_draws(checks, seconds)
            # Recovery reads are allowed for open, show, stop and reopen only.
            if checks[-1]['reads'] != 7 + seconds:
                raise RuntimeError('unexpected duplicate or omitted ledger read')
        elif overlay and any(r['sampled'] < 2 for r in samples if r['phase'] in ('idle', 'hidden', 'active')):
            raise RuntimeError('WebView2 process tree missing')
        if diagnostics:
            timeline = directory / 'island-timeline.jsonl'
            timeline.write_bytes((root / timeline.name).read_bytes())
            report['trace'] = summarize(timeline)
            rows = [json.loads(line) for line in timeline.read_text(encoding='utf-8').splitlines()]
            if overlay:
                report['replay_commits'] = validate_replay(rows, report['trace'], seconds)
            elif any(row['source'] == 'island' for row in rows) or not report['trace']['clean_shutdown']:
                raise RuntimeError('unexpected overlay activity or incomplete off replay')
        elif (root / 'island-timeline.jsonl').exists():
            raise RuntimeError('unexpected trace with diagnostics disabled')
        (directory / 'samples.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
        return report


def summarize_samples(reports: list[dict[str, Any]]) -> dict[str, Any]:
    samples = [row for report in reports for row in report['samples']]
    summary = {}
    for phase in dict.fromkeys(row['phase'] for row in samples):
        rows = [row for row in samples if row['phase'] == phase]
        summary[phase] = {metric: distribution([r[metric] for r in rows if r[metric] is not None])
                          for metric in rows[0] if metric != 'phase'}
    return summary


def validate_values(reference: list[dict[str, Any]], candidate: list[dict[str, Any]]) -> None:
    if not reference or len(reference) != len(candidate):
        raise RuntimeError('missing replay checkpoints')
    for i, (left, right) in enumerate(zip(reference, candidate, strict=True)):
        for key in ('visible', 'active', 'revision', 'seq'):
            if left[key] != right[key]:
                raise RuntimeError(f'replay state mismatch at checkpoint {i}')
        if left['visible']:
            values = left.get('values')
            if not isinstance(values, list) or len(values) != 4 or values != right.get('values'):
                raise RuntimeError(f'capsule KPI mismatch at checkpoint {i}')


def validate_draws(checks: list[dict[str, Any]], seconds: int) -> None:
    # open, idle, hide, hidden, show, 101, 102, 104, stop, reopen, sustained catches
    actual = [item.get('draws') for item in checks]
    expected = [1, 1, 1, 1, 2, 3, 4, 5, 6, 7, 7 + seconds]
    if actual != expected:
        raise RuntimeError(f'unexpected native submissions: {actual}')


def compare_arms(exe: Path, out: Path, seconds: int, repeat: int, diagnostics: bool, *, rust: bool = False) -> dict[str, Any]:
    arms = ['off', 'webview', 'native']
    if rust:
        arms.append('rust')
    groups: dict[str, list[dict[str, Any]]] = {arm: [] for arm in arms}
    for index in range(repeat):
        # Rotate first launch to distribute warm-cache and order effects.
        start = index % len(arms)
        for arm in arms[start:] + arms[:start]:
            directory = out / arm / f'run-{index + 1}'
            groups[arm].append(run(exe, directory, seconds, diagnostics, arm, compare=True, compare_values=rust))
    summary: dict[str, Any] = {
        'repeat': repeat, 'seconds': seconds, 'diagnostics': diagnostics,
        'native_renderer': 'hybrid native capsule with WebView subscription and interaction',
        'idle_wakeups_per_s': None,
        'wakeups_note': 'Unavailable. Context switches are reported separately as switches_per_s.',
        'timing_note': 'Open to confirmed state, including IPC and a 500 ms initial wait. Not display scanout.',
    }
    if rust:
        for native, standalone in zip(groups['native'], groups['rust'], strict=True):
            validate_values(native['react_checks'], standalone['ledger_checks'])
        summary['rust_renderer'] = 'Win32 + Direct2D, single-species default session KPIs, no WebView2'
        summary['matched_visible_frames'] = [sum(c['visible'] for c in r['ledger_checks']) for r in groups['rust']]
        summary['draws'] = [report['ledger_checks'][-1]['draws'] for report in groups['rust']]
    for arm, reports in groups.items():
        summary[arm] = {
            'phases': summarize_samples(reports),
            'timings': {name: distribution([r['timings'][name] for r in reports if r['timings'][name] is not None])
                        for name in reports[0]['timings']},
        }
        if diagnostics and arm != 'off':
            summary[arm]['timeline'] = aggregate([out / arm / f'run-{i + 1}' / 'island-timeline.jsonl'
                                                  for i in range(repeat)])
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--timeline', type=Path, nargs='+', help='analyze one or more existing desktop timelines')
    parser.add_argument('--source', choices=['stats', 'island'], default='island')
    parser.add_argument('--exe', type=Path)
    parser.add_argument('--out', type=Path, default=Path('.build/island-baseline'))
    parser.add_argument('--seconds', type=int, default=10)
    parser.add_argument('--repeat', type=int, default=3)
    parser.add_argument('--ledger-only', action='store_true', help='verify Rust ledger replay without a UI')
    parser.add_argument('--include-rust', action='store_true', help='add standalone Windows capsule to untraced comparison')
    parser.add_argument('--compare', action='store_true', help='rotate off, WebView and hybrid native runs')
    parser.add_argument('--without-trace', action='store_true')
    args = parser.parse_args()
    if args.timeline:
        result = summarize(args.timeline[0], args.source) if len(args.timeline) == 1 else aggregate(args.timeline, args.source)
        print(json.dumps(result, indent=2))
        return
    if os.name != 'nt' or not args.exe or args.exe.name != 'island_baseline.exe' or args.seconds < 1 or args.repeat < 1:
        parser.error('specify the Windows island_baseline.exe and positive durations/counts')
    os.environ.update(PI_MAAPETIT_RUN_PLAN=json.dumps({'schema_version': 1, 'id': 'island-replay'}),
                      PI_MAAPETIT_ACCOUNT_REF_KEY='synthetic-only', PI_MAAPETIT_FISHING_STATS='1',
                      PI_MAAPETIT_ISLAND_TIMING='0' if args.without_trace or args.ledger_only else '1')
    if args.include_rust and not (args.compare and args.without_trace):
        parser.error('--include-rust requires --compare --without-trace')
    if args.ledger_only:
        if args.compare:
            parser.error('--ledger-only and --compare are mutually exclusive')
        reports = [run(args.exe.resolve(), args.out / f'run-{i + 1}', args.seconds, False, 'ledger')
                   for i in range(args.repeat)]
        summary = {'renderer': 'none', 'ledger_checks': [r['ledger_checks'] for r in reports]}
    elif args.compare:
        summary = compare_arms(args.exe.resolve(), args.out, args.seconds, args.repeat, not args.without_trace, rust=args.include_rust)
    else:
        reports = [run(args.exe.resolve(), args.out / f'run-{i + 1}', args.seconds, not args.without_trace)
                   for i in range(args.repeat)]
        summary = summarize_samples(reports)
        if not args.without_trace:
            summary['timeline'] = aggregate([args.out / f'run-{i + 1}' / 'island-timeline.jsonl'
                                             for i in range(args.repeat)])
    (args.out / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
