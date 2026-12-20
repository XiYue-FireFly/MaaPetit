"""Summarize anonymous manual/ETW observations. No identifiers or free-form text."""
from __future__ import annotations

import argparse
import json
from math import ceil
from pathlib import Path
from typing import Any


def summarize_observations(rows: list[dict[str, Any]]) -> dict[str, Any]:
    # Each row represents one verified game result or requested transition.
    # Missing display evidence is distinct from a verified delivery miss.
    counts = {name: 0 for name in (
        "recognition_miss", "transport_miss", "duplicate", "unverified", "matched", "scene_timeout"
    )}
    times: dict[str, list[int]] = {"harvest": [], "scene": []}
    for i, row in enumerate(rows, 1):
        if not isinstance(row, dict) or set(row) != {"kind", "start_us", "shown_us", "applications"}:
            raise ValueError(f"invalid fields at observation {i}")
        kind, start, shown, applications = (row[k] for k in ("kind", "start_us", "shown_us", "applications"))
        if kind not in ("harvest", "scene") or any(
            n is not None and (type(n) is not int or not 0 <= n < 2**63)
            for n in (start, shown, applications)
        ):
            raise ValueError(f"invalid observation {i}")
        if start is None:
            if kind != "harvest" or shown is not None or applications != 0:
                raise ValueError(f"missing start at observation {i}")
            counts["recognition_miss"] += 1
            continue
        if applications is None:
            if shown is not None:
                raise ValueError(f"unverified display at observation {i}")
            counts["unverified"] += 1
            continue
        if applications == 0:
            if shown is not None:
                raise ValueError(f"unexpected display at observation {i}")
            counts["transport_miss" if kind == "harvest" else "scene_timeout"] += 1
            continue
        counts["duplicate"] += applications - 1
        if shown is None:
            counts["unverified"] += 1
        elif shown < start:
            raise ValueError(f"inconsistent clocks at observation {i}")
        else:
            counts["matched"] += 1
            times[kind].append(shown - start)

    report: dict[str, Any] = {"counts": counts}
    for kind, threshold in (("harvest", 100), ("scene", 150)):
        samples = sorted(times[kind])
        p95 = samples[ceil(len(samples) * .95) - 1] / 1000 if samples else None
        report[kind] = {"samples": len(samples), "p95_ms": p95, "limit_ms": threshold,
                        "within_limit": p95 <= threshold if p95 is not None else None}
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("observations", type=Path)
    args = parser.parse_args()
    data = json.loads(args.observations.read_text(encoding="utf-8-sig"))
    if not isinstance(data, list):
        parser.error("expected an array")
    print(json.dumps(summarize_observations(data), indent=2))
