import pytest

from island_acceptance import summarize_observations


def event(start=1, shown=100001, applications=1, kind="harvest"):
    return {"kind": kind, "start_us": start, "shown_us": shown, "applications": applications}


def test_evidence_distinguishes_misses_duplicates_and_unknown():
    report = summarize_observations([event()] * 19 + [
        event(shown=200000, applications=2), event(None, None, 0), event(1, None, 0),
        event(1, None, None), event(1, 150002, 1, "scene"), event(1, None, 0, "scene"),
    ])
    assert report["counts"] == dict(recognition_miss=1, transport_miss=1, duplicate=1,
                                    unverified=1, matched=21, scene_timeout=1)
    assert report["harvest"]["p95_ms"] == 100
    assert report["harvest"]["within_limit"] is True
    assert report["scene"]["within_limit"] is False
    assert summarize_observations([])["harvest"]["within_limit"] is None


@pytest.mark.parametrize("bad", [event(2, 1), event(None, 1), event(1, 2, 0),
                                 event(1, 2, True), dict(event(), uid="private")])
def test_rejects_inconsistent_or_identifying_fields(bad):
    with pytest.raises(ValueError):
        summarize_observations([bad])
