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

    def _state(self):
        state = _read(self.state_path, RESPONSE_LIMIT)
        if state is None:
            return dict(schema_version=1, client_token=str(uuid4()), entries={})
        try:
            if set(state) != {'schema_version','client_token','entries'}:
                raise ValueError()
            UUID(state['client_token'])
            if len(state['client_token']) > 512 or not isinstance(state['entries'], dict):
                raise ValueError()
            for entry in state['entries'].values():
                if not isinstance(entry, dict) or entry.get('state') not in {'pending','uncertain','published'}:
                    raise ValueError()
                if set(entry) != {'state','channel','window_key'}:
                    raise ValueError()
        except (ValueError, KeyError, TypeError, AttributeError):
            raise PublishError('Publishing ledger invalid; automatic writes blocked') from None
        return state

    @staticmethod
    def _item_key(ident, channel, window, item):
        content = item if channel == 'shop' else [item['crop_name'], float(item['price'])]
        canonical = json.dumps([ident['star_code'],channel,window,content],ensure_ascii=False,sort_keys=True)
        return hashlib.sha256(canonical.encode()).hexdigest()

    def _write_report(self, report, keys):
        old = _read(self.report_path, REPORT_LIMIT)
        result = merge_report(old, report, keys)
        encoded = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n'
        if len(encoded.encode('utf-8')) > REPORT_LIMIT:
            raise PublishError('Automatic report capacity reached; consume existing report first')
        write_json(self.report_path, result)
        return result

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
        for row in value:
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
        keys = windows(now)
        report = dict(schema_version=1, updated_at=(now or datetime.now(CST)).astimezone(CST).isoformat(),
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
        # Validate existing ledger/report before *any* network operation.
        try:
            with auto_report_lock(self.root):
                state = self._state()
                for name in ('vegetable_price','shop'):
                    channel = report[name]
                    values = channel.get('items',channel.get('item_names',[]))
                    observations = ([dict(item_name=item) for item in values] if name == 'shop' else values)
                    for index,(item,observation) in enumerate(zip(values,observations)):
                        prior = state['entries'].get(self._item_key(ident,name,keys[name],item))
                        observation['reason'] = ('already_published' if prior and prior['state']=='published' else
                            'publication_uncertain' if prior else 'not_published' if mode=='draft_only' or name=='shop' and index>=50
                            else 'publication_pending')
                        if prior and prior['state'] != 'published':
                            channel['uncertain_items'].append(dict(item_name=item,reason='pending_or_uncertain') if name=='shop'
                                else dict(crop_name=item['crop_name'],price=item['price'],reason='pending_or_uncertain'))
                    if name == 'shop': channel['items'] = observations
                self._write_report(report, keys)
                write_json(self.state_path, state)
            for name in ('vegetable_price', 'shop'):
                channel = report[name]
                if channel['status'] == 'skipped' or mode == 'draft_only':
                    continue
                values = channel.get('item_names',[]) if name=='shop' else channel['items']
                publish_values = values[:50] if name == 'shop' else values
                pending, reserved, duplicates = [], [], 0
                with auto_report_lock(self.root):
                    state = self._state()
                    for item in publish_values:
                        key = self._item_key(ident,name,keys[name],item)
                        prior = state['entries'].get(key)
                        if prior:
                            if prior['state'] == 'published':
                                duplicates += 1
                            else:
                                uncertain = (dict(item_name=item, reason='pending_or_uncertain') if name == 'shop'
                                    else dict(crop_name=item['crop_name'],price=item['price'],reason='pending_or_uncertain'))
                                if uncertain not in channel['uncertain_items']: channel['uncertain_items'].append(uncertain)
                        else:
                            pending.append(item); reserved.append(key)
                            state['entries'][key] = dict(state='pending', channel=name, window_key=keys[name])
                    write_json(self.state_path, state)
                    client_token = state['client_token']
                batches = [pending] if name == 'shop' and pending else [[item] for item in pending]
                offset, failed = 0, False
                for batch in batches:
                    batch_keys = reserved[offset:offset+len(batch)]; offset += len(batch)
                    if stopped():
                        # Unsent reservations are safe to remove; sent ones never are.
                        with auto_report_lock(self.root):
                            state = self._state()
                            for key in reserved[offset-len(batch):]: state['entries'].pop(key, None)
                            write_json(self.state_path, state)
                        raise PublishError('Collector cancelled before publication')
                    body = dict(starCode=ident['star_code'],authorName=ident['author_name'],authorClientToken=client_token)
                    if name == 'shop':
                        body.update(authorUid=ident['author_uid'],itemNames=batch)
                    else:
                        item = batch[0]
                        body.update(type='vegetable_price', title=item['crop_name']+'菜价', content='', gameUid=ident['author_uid'],
                                    additionalData=dict(cropName=item['crop_name'],price=item['price'],unit='碎钱'))
                    try:
                        records = self._records(self._post(name, body), name, batch, ident)
                    except PostError as error:
                        failed = True; channel['error'] = str(error)
                        channel['published'].extend(error.records)
                        confirmed = {record.get('item_name') for record in error.records} if name == 'shop' else set()
                        for observation in channel['items']:
                            item = observation.get('item_name') if name=='shop' else observation
                            if item in batch:
                                observation['reason'] = ('already_published' if name=='shop' and item in confirmed else
                                    'publication_uncertain' if error.uncertain else 'not_published')
                        if error.uncertain:
                            for item in batch:
                                if name == 'shop' and item in confirmed:
                                    continue
                                channel['uncertain_items'].append(dict(item_name=item,reason='unconfirmed_after_send') if name == 'shop'
                                    else dict(crop_name=item['crop_name'],price=item['price'],reason='unconfirmed_after_send'))
                        with auto_report_lock(self.root):
                            if error.records:
                                self._write_report(report, keys)
                            state = self._state()
                            for key,item in zip(batch_keys,batch):
                                if name == 'shop' and item in confirmed: state['entries'][key]['state'] = 'published'
                                elif error.uncertain: state['entries'][key]['state'] = 'uncertain'
                                else: state['entries'].pop(key, None)
                            write_json(self.state_path, state)
                        continue
                    channel['published'].extend(records)
                    for observation in channel['items']:
                        item = observation.get('item_name') if name=='shop' else observation
                        if item in batch: observation['reason'] = 'already_published'
                    with auto_report_lock(self.root):
                        # Preserve credentials first. If either write fails the durable
                        # reservation blocks re-send, even after process restart.
                        self._write_report(report, keys)
                        state = self._state()
                        for key in batch_keys: state['entries'][key]['state'] = 'published'
                        write_json(self.state_path, state)
                unresolved = bool(channel['low_confidence_items'] or channel['uncertain_items'] or failed or len(values) > len(publish_values))
                if channel['published']:
                    channel['status'] = 'partial' if unresolved else 'published'
                elif failed or channel['uncertain_items']:
                    channel['status'] = 'failed'
                elif duplicates and not pending and not channel['low_confidence_items']:
                    channel['status'] = 'partial' if unresolved else 'skipped_duplicate'
                else:
                    channel['status'] = 'draft'
            return self.save_report(report, now)
        except OSError:
            raise PublishError('Publishing persistence failed; pending entries require manual review') from None
