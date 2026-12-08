"""Conservative, side-effect free observations for the Glen collector."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import math
from pathlib import Path
import re
import unicodedata

from daily.catalog import CROP_MARKET_CROPS

RESOURCE = Path(__file__).resolve().parents[1] / 'resource'
CROP_RANGES = {name: ((6, 24) if name in {'小麦', '辣椒', '水稻'} else
                      (0, 48) if name == '百香果' else (12, 48))
               for name in CROP_MARKET_CROPS}
CST = timezone(timedelta(hours=8))


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def confidence(value):
    return finite(value) and 0 <= value <= 1


def normalize_star_code(value):
    if not isinstance(value, str):
        return ''
    value = unicodedata.normalize('NFKC', value).strip().upper()
    return value if re.fullmatch(r'[A-Z0-9]{8}', value) and re.search('[A-Z]', value) else ''


def identity(star_code, author_name='', author_uid=''):
    code = normalize_star_code(star_code)
    if not code or not isinstance(author_name, str) or not isinstance(author_uid, str):
        raise ValueError('Invalid collector identity')
    name, uid = author_name.strip(), author_uid.strip()
    if len(name) > 15 or (uid and not re.fullmatch('[0-9]{9}', uid)):
        raise ValueError('Invalid collector identity')
    return dict(star_code=code, author_name=name, author_uid=uid)


def windows(now=None):
    now = now or datetime.now(CST)
    if now.tzinfo is None:
        raise ValueError('An aware time is required')
    now = now.astimezone(CST)
    shop = (now - timedelta(days=now.hour < 6)).date().isoformat()
    date = (now - timedelta(days=now.hour < 12)).date().isoformat()
    return dict(shop=shop, vegetable_price=date + ('#12' if 12 <= now.hour < 20 else '#20'))


def valid_crop(name, price, icon_confidence, ocr_confidence, threshold=.80):
    return (name in CROP_RANGES and finite(price)
            and CROP_RANGES[name][0] <= price <= CROP_RANGES[name][1]
            and confidence(icon_confidence) and confidence(ocr_confidence)
            and min(icon_confidence, ocr_confidence) >= threshold)


def load_catalog(resource=RESOURCE):
    try:
        names = json.loads((Path(resource) / 'data/aggregator_shop_catalog.json').read_text(encoding='utf-8'))
        if (not isinstance(names, list) or not names
                or not all(isinstance(n, str) and 1 <= len(n) <= 15 for n in names)
                or names != sorted(set(names))):
            raise ValueError()
        return tuple(names)
    except (OSError, ValueError, TypeError):
        raise ValueError('Shop catalog unavailable; automatic publishing disabled') from None


def edit_distance(a, b):
    if abs(len(a) - len(b)) > 1:
        return 2
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(current[-1]+1, previous[j]+1, previous[j-1]+(ca != cb)))
        previous = current
    return previous[-1]


def match_shop_name(raw, score, catalog):
    if not isinstance(raw, str) or not confidence(score) or score < .80:
        return None
    name = raw.strip()
    if not 1 <= len(name) <= 15:
        return None
    if name in catalog:
        return name
    name = unicodedata.normalize('NFKC', name)
    if name in catalog:
        return name
    if len(name) < 4:
        return None
    candidates = []
    for candidate in catalog:
        if len(candidate) < 4:
            continue
        distance = edit_distance(name, candidate)
        similarity = 1 - distance / max(len(name), len(candidate))
        if distance <= 1 and similarity >= .75:
            candidates.append((similarity, candidate))
    candidates.sort(reverse=True)
    if not candidates or (len(candidates) > 1 and candidates[0][0] == candidates[1][0]):
        return None
    return candidates[0][1]


def crop_observations(rows):
    items, low, seen = [], [], set()
    for row in rows:
        name, price = row.get('crop_name'), row.get('price')
        icon, digit = row.get('icon_confidence'), row.get('ocr_confidence')
        score = min(icon, digit) if confidence(icon) and confidence(digit) else 0
        item = dict(crop_name=name if isinstance(name, str) else '',
                    price=price if finite(price) else None, confidence=score,
                    trend=row.get('trend') if row.get('trend') in {'up','down','flat'} else 'unknown')
        if not valid_crop(name, price, icon, digit):
            low.append(item)
        elif (name, price) not in seen:
            seen.add((name, price)); items.append(item)
    return items, low


def shop_observations(rows, catalog):
    names, low, seen = [], [], set()
    for row in rows:
        raw, score = row.get('raw_text', ''), row.get('confidence', 0)
        name = match_shop_name(raw, score, catalog)
        if name is None:
            low.append(dict(raw_text=str(raw)[:80], candidate=None,
                            confidence=score if confidence(score) else 0))
        elif name not in seen:
            seen.add(name); names.append(name)
    return names, low


def permission_state(texts, slider=None):
    """A positive label plus a contradictory slider is UNKNOWN, never a toggle."""
    texts = {re.sub(r'\s+', '', text) for text in texts}
    on = bool(texts & {'始终开启', '权限:始终开启', '权限：始终开启'})
    off = bool(texts & {'已关闭', '关闭', '权限:关闭', '权限：关闭'})
    if on == off or (on and slider == 'off') or (off and slider == 'on'):
        return 'unknown'
    return 'on' if on else 'off'
