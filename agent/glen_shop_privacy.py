"""A task-local privacy boundary; secret observations never enter diagnostics."""
from contextlib import contextmanager
from contextvars import ContextVar

_PRIVATE = ContextVar('glen_private_observation', default=False)


def sensitive_active():
    return _PRIVATE.get()


def redact(value):
    import re
    if not isinstance(value, str):
        return value
    if sensitive_active():
        return '[private observation suppressed]'
    value = re.sub(r'(?<![A-Za-z0-9])[A-Za-z0-9]{8}(?![A-Za-z0-9])',
                   lambda m: '<redacted>' if any(c.isdigit() for c in m[0]) and any(c.isalpha() for c in m[0]) else m[0], value)
    return re.sub(r'(?<!\d)\d{9}(?!\d)', '<redacted>', value)


@contextmanager
def private_panel(runtime):
    evidence = getattr(runtime, '_evidence', None)
    if evidence: evidence.release_frame()
    runtime._last_frame = None
    token = _PRIVATE.set(True)
    try:
        yield
    finally:
        runtime._last_frame = None
        if evidence:
            evidence.release_frame()
            evidence.observations.clear()
        _PRIVATE.reset(token)
