"""Controlled community writes and a durable, cross-process UI handoff.

Pending reservations are intentionally never automatically expired: after a
crash only a human can establish whether the remote POST took effect. Owner
credentials live only in the unconsumed report, never in the deduplication log.
"""
from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime
import errno
import hashlib
from http.client import HTTPException
import json
from math import isfinite
import os
from pathlib import Path
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import UUID, uuid4

from file_io import write_json
from glen_shop_vision import CST, crop_observations, identity, load_catalog, normalize_star_code, shop_observations, windows

ORIGIN = 'https://xbgd.sanha2333.cn'
ROOT = Path(__file__).resolve().parents[1]
REPORT_LIMIT = 512 * 1024
RESPONSE_LIMIT = 1024 * 1024
_U64_MAX = (1 << 64) - 1
_I64_MIN = -(1 << 63)


def app_data_dir():
    return Path(os.environ.get('MAAPETIT_DEV_HOME') or ROOT)


class PublishError(RuntimeError):
    """Only fixed, non-sensitive messages may cross the action boundary."""


class PostError(PublishError):
    def __init__(self, reason, uncertain=True, records=None):
        super().__init__(reason)
        self.uncertain = uncertain
        self.records = records or []


@contextmanager
def auto_report_lock(root, timeout=5.0):
    """Fixed inode, first byte on Windows, flock on POSIX; bounded acquisition."""
    directory = Path(root) / 'config'
    directory.mkdir(parents=True, exist_ok=True)
    try:
        stream = (directory / 'aggregator_auto_report.lock').open('a+b')
    except OSError:
        raise PublishError('Cannot open automatic report lock') from None
    acquired = False
    deadline = time.monotonic() + timeout
    try:
        while True:
            try:
                stream.seek(0)
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
                break
            except OSError as error:
                if error.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                    raise PublishError('Automatic report lock failed') from None
                if time.monotonic() >= deadline:
                    raise PublishError('Automatic report lock timed out') from None
                time.sleep(.02)
        yield
    finally:
        if acquired:
            stream.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
        stream.close()


def _read(path, maximum):
    try:
        with path.open('rb') as stream:
            raw = stream.read(maximum + 1)
        if len(raw) > maximum:
            raise ValueError()
        value = json.loads(raw)
        if not isinstance(value, dict) or type(value.get('schema_version')) is not int or value['schema_version'] != 1:
            raise ValueError()
        return value
    except FileNotFoundError:
        return None
    except (OSError, ValueError, TypeError):
        raise PublishError('Existing automatic publishing data is unreadable; manual review required') from None


def _channel(window, shop=False, status='skipped'):
    return dict(window_key=window, **({'item_names': []} if shop else {'items': []}),
                low_confidence_items=[], uncertain_items=[], published=[], status=status, error=None)


def merge_report(old, new, current_windows):
    result = deepcopy(new)
    if old and old.get('consumed_by_ui_report_id') != old.get('report_id'):
        old_identity, new_identity = old.get('identity', {}), result['identity']
        a, b = old_identity.get('star_code'), new_identity.get('star_code')
        cross_account = bool(a and b and normalize_star_code(a) != normalize_star_code(b))
        if not cross_account:
            result['identity'] = {key: new_identity.get(key) or old_identity.get(key, '')
                                  for key in ('star_code', 'author_name', 'author_uid')}
        for name in ('vegetable_price', 'shop'):
            previous, channel = old.get(name, {}), result[name]
            if previous.get('window_key') != current_windows[name]:
                continue
            retained = []
            for item in previous.get('published', []):
                if item.get('owner_token'):
                    entry = deepcopy(item)
                    if not entry.get('star_code'):
                        entry['star_code'] = a or None
                    retained.append(entry)
            if channel['status'] == 'skipped' and not cross_account:
                result[name] = channel = deepcopy(previous)
            merged = {item['id']: item for item in retained}
            for item in channel.get('published', []):
                merged[item['id']] = item
            channel['published'] = list(merged.values())
    result['report_id'] = str(uuid4())
    result['consumed_by_ui_report_id'] = None
    return result


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _validate_recovery_journal(journal):
    """Keep in sync with validate_recovery_journal in the Rust disk bridge.

    Validate the entire transaction before its first write, including the
    serde disk-report shape (unknown nested report fields stay compatible).
    """
    # serde_json rejects non-JSON numeric constants and unpaired surrogates
    # even in unknown nested fields. Reject them before the ledger is touched.
    json.dumps(journal, ensure_ascii=False, allow_nan=False).encode('utf-8')

    def finite_number(value):
        if type(value) not in (int, float):
            return False
        try:
            return isfinite(value)
        except OverflowError:
            return False

    def serde_json_integer(value):
        # serde_json 1.0.149 first parses i64/u64, then keeps at most a u64
        # significand and multiplies it by 10**remaining_digits as f64. Match
        # that fallback (including its rounding overflow boundary), rather
        # than merely asking whether Python can round the whole integer to a
        # finite float.
        if _I64_MIN <= value < 0 or 0 <= value <= _U64_MAX:
            return True
        magnitude = abs(value)
        digits = (magnitude.bit_length() - 1) * 1233 // 4096 + 1
        while magnitude >= 10**digits:
            digits += 1
        while magnitude < 10 ** (digits - 1):
            digits -= 1
        if digits > 20:
            significand = magnitude // 10 ** (digits - 20)
            if significand > _U64_MAX:
                significand //= 10
                exponent = digits - 19
            else:
                exponent = digits - 20
        else:
            significand, exponent = magnitude, 0
        if exponent > 308:
            return False
        return isfinite(float(significand) * float(10**exponent))

    # Python JSON integers have arbitrary precision; serde_json falls back to
    # finite f64 outside i64/u64. Check every value, including retained unknown
    # objects/arrays, without converting numbers or dropping extension fields.
    pending = [journal]
    while pending:
        value = pending.pop()
        if isinstance(value, dict):
            pending.extend(value.values())
        elif isinstance(value, list):
            pending.extend(value)
        elif type(value) is int and not serde_json_integer(value):
            raise ValueError()
        elif type(value) is float and not finite_number(value):
            raise ValueError()

    def text(value, minimum=0, maximum=None):
        return (isinstance(value, str) and len(value) >= minimum
                and (maximum is None or len(value) <= maximum))

    def optional(value, kind):
        if value is None:
            return True
        if kind == 'text':
            return text(value)
        return finite_number(value)

    def observation(value, published=False):
        if not isinstance(value, dict):
            return False
        strings = ('owner_token','star_code','crop_name','item_name') if published else (
            'crop_name','trend','raw_text','candidate','item_name','reason')
        numbers = ('price',) if published else ('price','confidence')
        return ((not published or text(value.get('id')))
                and all(optional(value.get(k), 'text') for k in strings)
                and all(optional(value.get(k), 'number') for k in numbers))

    def channel(value):
        if not isinstance(value, dict) or not all(text(value.get(k)) for k in ('window_key','status')):
            return False
        if not optional(value.get('error'), 'text'):
            return False
        for key in ('items','item_names','low_confidence_items','uncertain_items','published'):
            rows = value.get(key, [])
            if not isinstance(rows, list):
                return False
            if not all(text(row) if key == 'item_names' else observation(row, key == 'published') for row in rows):
                return False
        return True

    if (not isinstance(journal, dict) or set(journal) != {'schema_version','report','windows','updates','reservation_id'}
            or type(journal['schema_version']) is not int or journal['schema_version'] != 1):
        raise ValueError()
    reservation = journal['reservation_id']
    if not isinstance(reservation, str) or not re.fullmatch(
            r'[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}', reservation):
        raise ValueError()
    keys, updates, report = (journal[k] for k in ('windows','updates','report'))
    if (not isinstance(keys, dict) or set(keys) != {'shop','vegetable_price'}
            or not all(text(v, 1, 64) for v in keys.values()) or not isinstance(updates, dict)):
        raise ValueError()
    for key, entry in updates.items():
        if not text(key, 1, 128):
            raise ValueError()
        if entry is None:
            continue
        if (not isinstance(entry, dict) or not {'state','channel','window_key'} <= set(entry)
                or set(entry) - {'state','channel','window_key','reservation_id','reason'}
                or entry['state'] not in ('pending','uncertain','published')
                or entry['channel'] not in ('shop','vegetable_price') or not text(entry['window_key'], 1, 64)
                or 'reservation_id' in entry and entry['reservation_id'] != reservation
                or 'reason' in entry and entry['reason'] != 'window_rollover'):
            raise ValueError()
    if (not isinstance(report, dict) or type(report.get('schema_version')) is not int or report['schema_version'] != 1
            or not all(text(report.get(k)) for k in ('updated_at','report_id','mode'))
            or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', report['report_id'])
            or not optional(report.get('consumed_by_ui_report_id'), 'text')):
        raise ValueError()
    ident = report.get('identity')
    if (not isinstance(ident, dict) or not text(ident.get('star_code'))
            or not all(text(ident.get(k, '')) for k in ('author_name','author_uid'))
            or not all(channel(report.get(k)) for k in ('shop','vegetable_price'))):
        raise ValueError()


class Publisher:
    def __init__(self, root=None, *, test_origin=None, timeout=20):
        self.root = Path(root) if root is not None else app_data_dir()
        self.origin = ORIGIN
        if test_origin is not None:
            try:
                parsed = urlsplit(test_origin)
                if (not re.fullmatch(r'http://127\.0\.0\.1:[0-9]{1,5}', test_origin)
                        or parsed.username or not parsed.port or not 1 <= parsed.port <= 65535):
                    raise ValueError()
            except (ValueError, TypeError):
                raise ValueError('Only explicit loopback test ports are supported') from None
            self.origin = test_origin
        if type(timeout) not in (int,float) or not 0 < timeout <= 20:
            raise ValueError('Invalid publishing timeout')
        self.timeout = timeout
        # No environment proxy can redirect private payloads to a different host.
        self.http = build_opener(ProxyHandler({}), NoRedirect())
        self.state_path = self.root / 'config/aggregator_publish_state.json'
        self.report_path = self.root / 'config/aggregator_auto_report.json'
        # A response is durably staged here before replacing the UI snapshot.
        # This is a private report journal, never the token-free dedup ledger.
        self.recovery_path = self.root / 'config/aggregator_auto_report_recovery.json'

    def _state(self):
        state = _read(self.state_path, RESPONSE_LIMIT)
        if state is None:
            return dict(schema_version=1, client_token=str(uuid4()), entries={}, reservations={})
        try:
            if set(state) not in ({'schema_version','client_token','entries'},
                                  {'schema_version','client_token','entries','reservations'}):
                raise ValueError()
            state.setdefault('reservations', {})
            UUID(state['client_token'])
            if len(state['client_token']) > 512 or not isinstance(state['entries'], dict):
                raise ValueError()
            for entry in state['entries'].values():
                if not isinstance(entry, dict) or entry.get('state') not in {'pending','uncertain','published'}:
                    raise ValueError()
                if (not {'state','channel','window_key'} <= set(entry)
                        or set(entry) - {'state','channel','window_key','reservation_id','reason'}
                        or 'reason' in entry and entry['reason'] != 'window_rollover'):
                    raise ValueError()
                if (entry['channel'] not in {'shop','vegetable_price'}
                        or not isinstance(entry['window_key'],str) or not 1 <= len(entry['window_key']) <= 64):
                    raise ValueError()
                if 'reservation_id' in entry and entry['reservation_id'] not in state['reservations']:
                    raise ValueError()
            for key, reservation in state['reservations'].items():
                UUID(key)
                if (set(reservation) != {'reserved_bytes'} or type(reservation['reserved_bytes']) is not int
                        or not 0 < reservation['reserved_bytes'] <= REPORT_LIMIT):
                    raise ValueError()
        except (ValueError, KeyError, TypeError, AttributeError):
            raise PublishError('Publishing ledger invalid; automatic writes blocked') from None
        return state

    @staticmethod
    def _item_key(ident, channel, window, item):
        content = item if channel == 'shop' else [item['crop_name'], float(item['price'])]
        canonical = json.dumps([ident['star_code'],channel,window,content],ensure_ascii=False,sort_keys=True)
        return hashlib.sha256(canonical.encode()).hexdigest()

    def _prior(self, state, ident, channel, window, item, reservation_id=None):
        prior = state['entries'].get(self._item_key(ident,channel,window,item))
        if prior:
            return prior
        # A request issued in the previous window can still be in flight. A
        # second process must not resend it before the first response arrives.
        pending_windows = {e['window_key'] for e in state['entries'].values()
                           if e['channel']==channel and e['state']=='pending'
                           and (reservation_id is None or e.get('reservation_id') != reservation_id)}
        for previous in pending_windows:
            prior = state['entries'].get(self._item_key(ident,channel,previous,item))
            if prior and prior['state']=='pending':
                return dict(prior,reason='window_rollover')
        return None

    @staticmethod
    def _size(value):
        text = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n'
        # file_io.write_json uses text-mode newline translation on Windows.
        return len(text.replace('\n', os.linesep).encode('utf-8'))

    def _reserved(self, state, excluding=None):
        total = sum(r['reserved_bytes'] for key, r in state['reservations'].items() if key != excluding)
        # Pre-patch pending entries have no explicit allocation. Never silently
        # assume a possibly running legacy writer needs zero response space.
        total += sum(4096 for e in state['entries'].values() if e['state']=='pending' and 'reservation_id' not in e)
        return total

    def _reservation_bytes(self, report, plans):
        future = deepcopy(report)
        for channel in (future['shop'], future['vegetable_price']):
            channel['published'] = []
            channel['status'] = 'skipped_duplicate'
            channel['error'] = 'Publication crossed a reset; check whether items were published'
        for index, (name, item, _) in enumerate(plans):
            channel = future[name]
            fields = dict(item_name=item) if name=='shop' else {k:item[k] for k in ('crop_name','price')}
            channel['published'].append(dict(id=f'{index:064d}', owner_token='\0'*512,
                                              star_code=report['identity']['star_code'], **fields))
            channel['uncertain_items'].append(dict(reason='publication_uncertain', **fields))
        # Reserve the complete producer fragment, not only credential deltas:
        # another writer can replace its drafts while this request is in flight.
        # NUL is the worst legal JSON escaping (6 bytes per token character).
        return self._size(future)

    def _store_report(self, report, keys, reservation_id=None, *, preserve_id=False):
        old = _read(self.report_path, REPORT_LIMIT)
        result = merge_report(old, report, keys)
        if preserve_id:
            result['report_id'] = report['report_id']
        for name in ('shop','vegetable_price'):
            channel = result[name]
            if channel['status']=='failed' and channel['published']:
                channel['status']='partial'
        if self._size(result) + self._reserved(self._state(), reservation_id) > REPORT_LIMIT:
            raise PublishError('Automatic report capacity reached; consume existing report first')
        write_json(self.report_path, result)
        return result

    def _release_reservation(self, state, reservation_id):
        state['reservations'].pop(reservation_id, None)
        for entry in state['entries'].values():
            if entry.get('reservation_id') == reservation_id:
                entry.pop('reservation_id')
                if entry['state']=='pending': entry['state']='uncertain'

    def _recover(self):
        journal = _read(self.recovery_path, REPORT_LIMIT)
        if journal is None:
            return
        try:
            _validate_recovery_journal(journal)
            report, keys, updates, reservation_id = (journal[k] for k in ('report','windows','updates','reservation_id'))
            state = self._state()
            for key, value in updates.items():
                if value is None: state['entries'].pop(key, None)
                else:
                    state['entries'][key] = deepcopy(value)
                    if reservation_id not in state['reservations']:
                        state['entries'][key].pop('reservation_id', None)
            # Always close the token-free ledger first, even when the UI has
            # already consumed the response or deletion previously failed.
            write_json(self.state_path, state)
            current = _read(self.report_path, REPORT_LIMIT)
            report_id = report['report_id']
            consumed = (report.get('consumed_by_ui_report_id') == report_id
                        or current and current.get('consumed_by_ui_report_id') == report_id)
            if not consumed and (not current or current.get('report_id') != report_id):
                fresh = deepcopy(report)
                has_data = False
                for name in ('shop','vegetable_price'):
                    channel = fresh[name]
                    all_published = channel.get('published', [])
                    # Case B ack has nulled only consumed IDs. Do not restore
                    # those records; their observation metadata still prevents
                    # treating confirmed publications as new editable drafts.
                    channel['published'] = [p for p in all_published if p.get('owner_token')]
                    has_draft = (channel.get('low_confidence_items') or channel.get('uncertain_items')
                                 or any(o.get('reason') != 'already_published' for o in channel.get('items', [])))
                    if name == 'shop':
                        known_names = {p.get('item_name') for p in all_published}
                        has_draft = has_draft or any(n not in known_names for n in channel.get('item_names', []))
                    has_data = has_data or bool(channel['published'] or has_draft)
                if has_data:
                    self._store_report(fresh, keys, reservation_id, preserve_id=True)
            # Keep the capacity allocation until credentials are committed or
            # acknowledged. A failed report replay must not free their space.
            self._release_reservation(state, reservation_id)
            write_json(self.state_path, state)
            self.recovery_path.unlink()
        except (KeyError, TypeError, ValueError, AttributeError):
            raise PublishError('Automatic report recovery data invalid; manual review required') from None

    def _write_report(self, report, keys, reservation_id=None):
        self._recover()
        return self._store_report(report, keys, reservation_id)

    def _persist_response(self, report, keys, updates, reservation_id):
        # Caller holds the shared lock. On a failed snapshot replacement the
        # old report is intact and the new credentials remain in this journal.
        self._recover()
        snapshot = deepcopy(report)
        # The durable recovery fragment and its main snapshot share one ID.
        # Rust ack can now mark both copies in the same lock transaction.
        snapshot['report_id'] = str(uuid4())
        journal = dict(schema_version=1, report=snapshot, windows=keys, updates=updates, reservation_id=reservation_id)
        if self._size(journal) > REPORT_LIMIT:
            raise PublishError('Automatic response recovery capacity reached')
        write_json(self.recovery_path, journal)
        self._store_report(snapshot, keys, reservation_id, preserve_id=True)
        state = self._state()
        for key, value in updates.items():
            if value is None: state['entries'].pop(key, None)
            else: state['entries'][key] = value
        write_json(self.state_path, state)
        self.recovery_path.unlink()

    def save_report(self, report, now=None):
        try:
            with auto_report_lock(self.root):
                return self._write_report(report, windows(now))
        except OSError:
            raise PublishError('Automatic report could not be saved') from None

    def _post(self, channel, body):
        path = '/api/tickets' if channel == 'vegetable_price' else '/api/shop/shop/items/batch'
        request = Request(self.origin + path, json.dumps(body, ensure_ascii=False, allow_nan=False).encode(),
                          {'Content-Type':'application/json','Accept':'application/json'}, method='POST')
        try:
            with self.http.open(request, timeout=self.timeout) as response:
                raw = response.read(RESPONSE_LIMIT + 1)
                if not 200 <= response.status < 300 or len(raw) > RESPONSE_LIMIT:
                    raise PostError('Unconfirmed upstream response')
                value = json.loads(raw)
                if isinstance(value, dict) and (value.get('success') is False or value.get('ok') is False):
                    raise PostError('Upstream rejected publication', uncertain=False)
                return value
        except HTTPError as error:
            # Never include exception/URL/body/Location; no retry at this layer.
            raise PostError('Upstream HTTP failure', uncertain=not 400 <= error.code < 500) from None
        except (URLError, TimeoutError, OSError, ValueError, HTTPException):
            raise PostError('Unconfirmed upstream response') from None

    def _records(self, value, channel, items, ident):
        top_token = value.get('ownerToken') if isinstance(value, dict) else None
        if isinstance(value, dict):
            value = value.get('data', value)
        if isinstance(value, dict):
            top_token = value.get('ownerToken', top_token)
            for wrapper in ('items','created','item','ticket'):
                if wrapper in value:
                    value = value[wrapper]
                    break
        if isinstance(value, dict):
            value = [value]
        if not isinstance(value, list):
            raise PostError('Unconfirmed upstream records')
        records, ids, invalid = [], set(), len(value) != len(items)
        remaining = list(items)
        for row in value[:len(items)]:
            if not isinstance(row, dict):
                invalid = True
                continue
            post_id, token = row.get('id'), row.get('ownerToken', top_token)
            if (not isinstance(post_id, (str,int)) or isinstance(post_id, bool)
                    or not re.fullmatch(r'[A-Za-z0-9_-]{1,64}',str(post_id)) or str(post_id) in ids
                    or not isinstance(token, str) or not 1 <= len(token) <= 512):
                invalid = True
                continue
            ids.add(str(post_id))
            if channel == 'shop':
                name = row.get('itemName')
                if name is None and len(items) == 1:
                    name = items[0]
                if name not in remaining:
                    invalid = True
                    # The credential is useful even when the server omitted
                    # the association. Retain it without guessing an item name;
                    # every ambiguous item remains uncertain and cannot resend.
                    records.append(dict(id=str(post_id), owner_token=token,
                                        star_code=ident['star_code'], item_name=None))
                    continue
                remaining.remove(name)
                fields = dict(item_name=name)
            else:
                fields = {key:items[0][key] for key in ('crop_name','price')}
            records.append(dict(id=str(post_id), owner_token=token, star_code=ident['star_code'], **fields))
        if invalid or len(records) != len(items):
            raise PostError('Unconfirmed upstream records', records=records)
        return records

    def publish(self, ident, *, crops=None, shop=None, scope='all', mode='auto_publish', now=None, stopped=lambda: False):
        ident = identity(**ident)
        if scope not in {'all','vegetable_only','shop_only'} or mode not in {'auto_publish','draft_only'}:
            raise PublishError('Invalid collector options')
        clock = lambda: now or datetime.now(CST)
        keys = windows(clock())
        report = dict(schema_version=1, updated_at=clock().astimezone(CST).isoformat(),
                      report_id=str(uuid4()), consumed_by_ui_report_id=None, mode=mode, identity=ident,
                      vegetable_price=_channel(keys['vegetable_price']), shop=_channel(keys['shop'], True))
        if scope != 'shop_only' and crops is not None:
            items, low = crop_observations(crops)
            report['vegetable_price'].update(items=items, low_confidence_items=low, status='draft')
        if scope != 'vegetable_only' and shop is not None:
            names, low = shop_observations(shop, load_catalog())
            report['shop'].update(item_names=names, low_confidence_items=low, status='draft')
            if len(names) > 50:
                report['shop']['error'] = 'Only first 50 items submitted; remainder retained for review'
        reservation_id = str(uuid4())
        plans = []

        def observation(name, item):
            return next(o for o in report[name]['items'] if o.get('item_name')==item) if name=='shop' else item

        def uncertain(name, item, reason):
            fields = dict(item_name=item) if name=='shop' else {k:item[k] for k in ('crop_name','price')}
            record = dict(reason=reason, **fields)
            if record not in report[name]['uncertain_items']:
                report[name]['uncertain_items'].append(record)
            observation(name, item)['reason'] = 'publication_uncertain'

        def entry(name, window, outcome, reason=None):
            value = dict(state=outcome, channel=name, window_key=window, reservation_id=reservation_id)
            if reason: value['reason'] = reason
            return value

        try:
            with auto_report_lock(self.root):
                self._recover()
                state = self._state()
                for name in ('vegetable_price','shop'):
                    channel = report[name]
                    values = channel['item_names'] if name=='shop' else channel['items']
                    if name=='shop': channel['items'] = [dict(item_name=item) for item in values]
                    for index, item in enumerate(values):
                        key = self._item_key(ident, name, keys[name], item)
                        prior = self._prior(state,ident,name,keys[name],item)
                        obs = observation(name, item)
                        if prior:
                            obs['reason'] = 'already_published' if prior['state']=='published' else 'publication_uncertain'
                            if prior['state']!='published': uncertain(name, item, prior.get('reason','pending_or_uncertain'))
                        elif mode=='draft_only' or name=='shop' and index>=50:
                            obs['reason'] = 'not_published'
                        else:
                            obs['reason'] = 'publication_pending'
                            plans.append((name,item,key))
                candidate = merge_report(_read(self.report_path, REPORT_LIMIT), report, keys)
                reserve = self._reservation_bytes(candidate, plans) if plans else 0
                if self._size(candidate) + self._reserved(state) + reserve > REPORT_LIMIT:
                    raise PublishError('Automatic report capacity reached; consume existing report first')
                # Allocation and every pending marker are durable before the
                # lock is released. Capacity refusal changes neither file.
                if plans:
                    state['reservations'][reservation_id] = dict(reserved_bytes=reserve)
                    for name,item,key in plans:
                        state['entries'][key] = entry(name, keys[name], 'pending')
                write_json(self.state_path, state)
                self._store_report(report, keys, reservation_id)
                client_token = state['client_token']

            for name in ('vegetable_price','shop'):
                channel = report[name]
                selected = [(item,key) for kind,item,key in plans if kind==name]
                batches = [selected] if name=='shop' and selected else [[item] for item in selected]
                failed = False
                for batch in batches:
                    if stopped():
                        # No sent pending/uncertain marker is ever expired.
                        # Known-unsent entries are also conservatively blocked.
                        raise PublishError('Collector cancelled before publication')
                    with auto_report_lock(self.root):
                        self._recover()
                        state = self._state()
                        pre_keys = windows(clock())
                        pre_window = pre_keys[name]
                        if channel['window_key'] != pre_window:
                            channel['window_key'] = pre_window
                            channel['published'] = []  # confirmed earlier-window posts have expired
                        pending, batch_keys = [], []
                        for item, initial_key in batch:
                            key = self._item_key(ident, name, pre_window, item)
                            if key != initial_key:
                                initial = state['entries'].get(initial_key)
                                if initial and initial.get('reservation_id')==reservation_id and initial['state']=='pending':
                                    initial['state'] = 'uncertain'  # retain old-window suppression too
                            prior = self._prior(state,ident,name,pre_window,item,reservation_id)
                            if prior and prior.get('reservation_id') != reservation_id:
                                if prior['state']=='published': observation(name,item)['reason']='already_published'
                                else: uncertain(name,item,prior.get('reason','pending_or_uncertain'))
                                continue
                            state['entries'][key] = entry(name, pre_window, 'pending')
                            pending.append(item); batch_keys.append(key)
                        write_json(self.state_path, state)
                        self._store_report(report, pre_keys, reservation_id)
                    if not pending:
                        continue
                    body = dict(starCode=ident['star_code'], authorName=ident['author_name'], authorClientToken=client_token)
                    if name=='shop': body.update(authorUid=ident['author_uid'], itemNames=pending)
                    else:
                        item = pending[0]
                        body.update(type='vegetable_price', title=item['crop_name']+'菜价', content='', gameUid=ident['author_uid'],
                                    additionalData=dict(cropName=item['crop_name'],price=item['price'],unit='碎钱'))
                    error = None
                    try:
                        records = self._records(self._post(name, body), name, pending, ident)
                    except PostError as cause:
                        error, records = cause, cause.records
                    post_keys = windows(clock())
                    post_window = post_keys[name]
                    crossed = pre_window != post_window
                    if crossed:
                        channel['window_key'] = post_window
                        channel['published'] = []
                        channel['error'] = 'Publication crossed a reset; check whether items were published'
                    elif error:
                        channel['error'] = str(error)
                    channel['published'].extend(records)
                    if crossed:
                        channel['status'] = 'partial' if channel['published'] else 'failed'
                    confirmed = {record.get('item_name') for record in records} if name=='shop' else set()
                    updates = {}
                    for item,key in zip(pending,batch_keys):
                        known = (item in confirmed) if name=='shop' else bool(records)
                        outcome = 'uncertain' if crossed or error and error.uncertain and not known else 'published' if known else 'uncertain'
                        if error and not error.uncertain and not known and not crossed:
                            observation(name,item)['reason']='not_published'
                            updates[key] = None
                        else:
                            updates[key] = entry(name,pre_window,outcome,'window_rollover' if crossed else None)
                            if outcome=='uncertain': uncertain(name,item,'window_rollover' if crossed else 'unconfirmed_after_send')
                            else: observation(name,item)['reason']='already_published'
                        if crossed:
                            updates[self._item_key(ident,name,post_window,item)] = entry(name,post_window,'uncertain','window_rollover')
                    failed = failed or bool(error) or crossed
                    with auto_report_lock(self.root):
                        self._persist_response(report,post_keys,updates,reservation_id)
                if channel['status']=='skipped':
                    continue
                if mode=='draft_only':
                    continue
                unresolved = bool(channel['low_confidence_items'] or channel['uncertain_items'] or failed
                                  or name=='shop' and len(channel['item_names'])>50)
                if channel['published']: channel['status']='partial' if unresolved else 'published'
                elif channel['uncertain_items'] or failed: channel['status']='failed'
                elif channel['items'] and all(i.get('reason')=='already_published' for i in channel['items']):
                    channel['status']='partial' if unresolved else 'skipped_duplicate'
                else: channel['status']='partial' if name=='shop' and len(channel['item_names'])>50 else 'draft'
            with auto_report_lock(self.root):
                result = self._write_report(report, windows(clock()), reservation_id)
                state = self._state()
                self._release_reservation(state,reservation_id)
                write_json(self.state_path,state)
                return result
        except OSError:
            raise PublishError('Publishing persistence failed; response journal and pending entries require recovery') from None
