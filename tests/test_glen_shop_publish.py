"""Offline KFXZ-9 fixtures. No game, system clipboard or public writes."""
from __future__ import annotations

import importlib
import json
from pathlib import Path
import unittest
import tempfile
from datetime import datetime, timedelta, timezone
from threading import Thread, Event
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from types import SimpleNamespace
from unittest.mock import Mock

from _support import ROOT, ensure_runtime_stubs

ensure_runtime_stubs()


class VisionTests(unittest.TestCase):
    def vision(self):
        self.assertTrue((ROOT / 'agent/glen_shop_vision.py').is_file(),
                        'KFXZ-9 vision module is not implemented')
        return importlib.import_module('glen_shop_vision')

    def test_crop_ranges_and_confidence(self):
        v = self.vision()
        self.assertEqual(14, len(v.CROP_RANGES))
        for name, (lo, hi) in v.CROP_RANGES.items():
            for price in (lo, hi, (lo + hi) / 2):
                self.assertTrue(v.valid_crop(name, price, .8, .8))
            for price in (lo - 1, hi + 1, None, True, float('nan'), float('inf'), '18'):
                self.assertFalse(v.valid_crop(name, price, 1, 1))
            self.assertFalse(v.valid_crop(name, lo, .7999, 1))
            self.assertFalse(v.valid_crop(name, lo, 1, .7999))

    def test_catalog_and_controlled_correction(self):
        v = self.vision()
        names = v.load_catalog()
        wiki = json.loads((ROOT / 'client/src/data/aggregatorWikiIcons.json').read_text(encoding='utf-8'))
        self.assertEqual(sorted(wiki), list(names))
        self.assertEqual(3650, len(names))
        for name in names:
            self.assertEqual(name, v.match_shop_name(name, .8, names))
            self.assertIsNone(v.match_shop_name(name, .79, names))
        self.assertEqual('旋律音响桌', v.match_shop_name('旋律?响桌', .9, names))
        self.assertIsNone(v.match_shop_name('小?', .9, ['小麦']))
        self.assertIsNone(v.match_shop_name('甲乙丙?', .9, ['甲乙丙丁', '甲乙丙戊']))
        for raw in ('旋律音桌','旋律音响?桌'):
            self.assertEqual('旋律音响桌',v.match_shop_name(raw,.9,names))
        short=[n for n in names if len(n)<4]
        self.assertEqual(382,len(short))
        for name in short:
            self.assertIsNone(v.match_shop_name(name+'?',.9,short))

    def test_identity_not_truncated_or_numeric(self):
        v = self.vision()
        self.assertEqual('SYNTHA01', v.normalize_star_code('syntha01'))
        for value in ('12345678', 'prefix SYNTHA01', 'SYNTHA010', '', None):
            self.assertEqual('', v.normalize_star_code(value))


class PublisherTests(unittest.TestCase):
    def test_integration_reports_pending_history_and_explicit_failure(self):
        rows=[dict(crop_name=n,price=18,icon_confidence=.9,ocr_confidence=.9) for n in ('小麦','水稻')]
        self.publish(crops=rows[:1])
        during=[];post=self.publisher._post
        def inspect(*args):
            during.append(json.loads(self.publisher.report_path.read_text(encoding='utf-8')))
            return post(*args)
        self.status=400
        with patch.object(self.publisher,'_post',side_effect=inspect):result=self.publish(crops=rows)
        self.assertEqual('already_published',during[0]['vegetable_price']['items'][0]['reason'])
        self.assertEqual('publication_pending',during[0]['vegetable_price']['items'][1]['reason'])
        self.assertEqual('not_published',result['vegetable_price']['items'][1]['reason'])

    def setUp(self):
        self.assertTrue((ROOT / 'agent/aggregator_publisher.py').is_file(), 'Publisher not implemented')
        self.p = importlib.import_module('aggregator_publisher')
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.calls = []
        self.status, self.body = 200, None
        self.statuses=[]
        owner = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def do_GET(self):
                owner.calls.append((self.path,{'unexpected_get':True}))
                self.send_response(200);self.end_headers();self.wfile.write(b'{}')
            def do_POST(self):
                data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                owner.calls.append((self.path, data))
                response = owner.body
                if response is None:
                    names = data.get('itemNames')
                    response = {'data': [{'id': 's'+str(i), 'itemName': n, 'ownerToken': 'fixture-owner'} for i,n in enumerate(names)]} if names else {'data': {'id': 'v'+str(len(owner.calls)), 'ownerToken': 'fixture-owner'}}
                status=owner.statuses.pop(0) if owner.statuses else owner.status
                self.send_response(status)
                if status in (301,302,303,307,308):
                    self.send_header('Location', f'http://127.0.0.1:{self.server.server_port}/redirected')
                self.end_headers()
                self.wfile.write(response if isinstance(response, bytes) else json.dumps(response).encode())
        self.server = ThreadingHTTPServer(('127.0.0.1',0), Handler)
        self.worker = Thread(target=self.server.serve_forever, daemon=True); self.worker.start()
        self.addCleanup(self.server.server_close); self.addCleanup(self.server.shutdown)
        self.publisher = self.p.Publisher(self.home, test_origin=f'http://127.0.0.1:{self.server.server_port}')
        self.ident = {'star_code':'SYNTHA01','author_name':'','author_uid':''}

    def publish(self, **kw):
        return self.publisher.publish(self.ident, **kw)

    def test_publish_and_per_item_dedup(self):
        rows = [{'crop_name':n,'price':18,'icon_confidence':.9,'ocr_confidence':.95} for n in ['小麦','水稻','辣椒']]
        report = self.publish(crops=rows)
        self.assertEqual('published',report['vegetable_price']['status'])
        self.assertEqual(3,len(self.calls))
        self.assertEqual('碎钱',self.calls[0][1]['additionalData']['unit'])
        self.assertEqual({'type','title','content','authorName','starCode','gameUid','additionalData','authorClientToken'},set(self.calls[0][1]))
        self.assertEqual('skipped_duplicate',self.publish(crops=rows)['vegetable_price']['status'])
        self.publish(crops=[dict(row,price=float(row['price'])) for row in rows])
        self.assertEqual(3,len(self.calls))
        disk = json.loads((self.home/'config/aggregator_auto_report.json').read_text(encoding='utf-8'))
        self.assertEqual(3,len(disk['vegetable_price']['published']))
        self.assertNotIn('owner_token',(self.home/'config/aggregator_publish_state.json').read_text(encoding='utf-8'))

    def test_uncertain_response_never_resent(self):
        self.body = b'not json'
        rows = [{'raw_text':'旋律音响桌','confidence':.9}]
        report = self.publish(shop=rows)
        self.assertEqual('failed',report['shop']['status'])
        self.assertEqual(1,len(report['shop']['uncertain_items']))
        self.publish(shop=rows)
        self.assertEqual(1,len(self.calls))
        draft=self.publish(shop=rows,mode='draft_only')
        self.assertEqual(1,len(draft['shop']['uncertain_items']))

    def test_redirects_are_not_followed_or_retried(self):
        for code in (301,302,303,307,308):
            with self.subTest(code=code):
                self.status=code
                self.publish(shop=[{'raw_text':'旋律音响桌','confidence':.9}], now=datetime(2026,1,code-300,tzinfo=timezone.utc))
        self.assertEqual(5,len(self.calls))
        self.assertTrue(all(p == '/api/shop/shop/items/batch' for p,_ in self.calls))

    def test_overflow_first_50_remainder_is_draft_partial(self):
        v=importlib.import_module('glen_shop_vision')
        names=list(v.load_catalog())[:51]
        r=self.publish(shop=[{'raw_text':n,'confidence':.9} for n in names])
        self.assertEqual(names[:50],self.calls[0][1]['itemNames'])
        self.assertEqual('partial',r['shop']['status'])
        self.assertEqual(names,r['shop']['item_names'])
        self.assertIn('50',r['shop']['error'])

    def test_corrupt_ledger_blocks_network(self):
        p=self.home/'config/aggregator_publish_state.json'; p.parent.mkdir(exist_ok=True); p.write_text('{')
        with self.assertRaises(self.p.PublishError): self.publish(shop=[{'raw_text':'旋律音响桌','confidence':.9}])
        self.assertEqual([],self.calls)

    def test_cross_account_merge_preserves_tokens_not_drafts(self):
        old=self.publish(shop=[{'raw_text':'旋律音响桌','confidence':.9}])
        b=dict(self.ident,star_code='SYNTHB02')
        new=self.publisher.publish(b,crops=[],scope='vegetable_only',mode='draft_only')
        self.assertNotEqual(old['report_id'],new['report_id'])
        self.assertEqual('SYNTHB02',new['identity']['star_code'])
        self.assertEqual('SYNTHA01',new['shop']['published'][0]['star_code'])
        self.assertEqual([],new['shop']['item_names'])
        self.assertEqual('skipped',new['shop']['status'])

    def test_url_allowlist(self):
        for origin in ('http://localhost:1234','https://127.0.0.1:1234','http://127.0.0.1','http://user@127.0.0.1:3','https://evil.example'):
            with self.assertRaises(ValueError): self.p.Publisher(self.home,test_origin=origin)

    def test_draft_scope_and_all_confidence_failures_send_nothing(self):
        for scope in ('all','shop_only','vegetable_only'):
            for mode in ('auto_publish','draft_only'):
                report=self.publish(scope=scope,mode=mode,crops=[dict(crop_name='小麦',price=18,icon_confidence=.1,ocr_confidence=1)],shop=[dict(raw_text='旋律音响桌',confidence=.1)])
                # Same-account skipped channels retain the earlier unconsumed draft.
                self.assertEqual('draft',report['vegetable_price']['status'])
        self.assertEqual([],self.calls)

    def test_malformed_and_oversized_credentials_are_uncertain(self):
        for index,body in enumerate([{'id':'x','ownerToken':''},{'id':'x'*65,'ownerToken':'ok'}, {'id':True,'ownerToken':'ok'}, {'id':'x','ownerToken':'x'*513}, b'x'*(1024*1024+1)]):
            self.body=body
            r=self.publish(shop=[dict(raw_text='旋律音响桌',confidence=.9)],now=datetime(2026,2,index+1,tzinfo=timezone.utc))
            self.assertEqual('failed',r['shop']['status'])
            self.assertEqual(1,len(r['shop']['uncertain_items']))

    def test_http_errors_no_automatic_retry(self):
        for index,status in enumerate((400,401,403,409,422,429,500,503)):
            self.status=status
            self.publish(shop=[dict(raw_text='旋律音响桌',confidence=.9)],now=datetime(2026,3,index+1,tzinfo=timezone.utc))
        self.assertEqual(8,len(self.calls))

    def test_network_does_not_hold_file_lock_and_concurrent_publish_reserves(self):
        entered,finish=Event(),Event();original=self.publisher._post
        def slow(*args):
            entered.set();self.assertTrue(finish.wait(3));return original(*args)
        errors=[]
        def first():
            try:
                with patch.object(self.publisher,'_post',slow): self.publish(shop=[dict(raw_text='旋律音响桌',confidence=.9)])
            except Exception as e: errors.append(e)
        t=Thread(target=first);t.start();self.assertTrue(entered.wait(3))
        try:
            with self.p.auto_report_lock(self.home,timeout=.2): pass
            other=self.p.Publisher(self.home,test_origin=f'http://127.0.0.1:{self.server.server_port}')
            result=other.publish(self.ident,shop=[dict(raw_text='旋律音响桌',confidence=.9)])
            self.assertEqual('failed',result['shop']['status'])
        finally: finish.set();t.join(4)
        self.assertEqual([],errors);self.assertEqual(1,len(self.calls))

    def test_atomic_report_failure_preserves_old_data_and_reservations(self):
        r=self.publish(shop=[dict(raw_text='旋律音响桌',confidence=.9)])
        raw=(self.home/'config/aggregator_auto_report.json').read_bytes()
        with patch('aggregator_publisher.write_json',side_effect=PermissionError):
            with self.assertRaises(self.p.PublishError): self.publish(mode='draft_only',shop=[])
        self.assertEqual(raw,(self.home/'config/aggregator_auto_report.json').read_bytes())

    def test_partial_batch_keeps_valid_credentials_and_blocks_unknown_replay(self):
        from glen_shop_vision import load_catalog
        names=list(load_catalog())[:2]
        self.body={'ownerToken':'synthetic-batch-owner','data':{'items':[
            {'id':'known','itemName':names[0]}, {'itemName':names[1]}]}}
        report=self.publish(shop=[dict(raw_text=n,confidence=.9) for n in names])
        self.assertEqual('partial',report['shop']['status'])
        self.assertEqual('known',report['shop']['published'][0]['id'])
        self.assertEqual(names[1],report['shop']['uncertain_items'][0]['item_name'])
        self.publish(shop=[dict(raw_text=n,confidence=.9) for n in names])
        self.assertEqual(1,len(self.calls))

    def test_state_write_failure_after_success_keeps_report_and_pending_marker(self):
        original=self.p.write_json;writes=0
        def write(path,value):
            nonlocal writes
            if path==self.publisher.state_path:
                writes+=1
                if writes==3: raise PermissionError('synthetic disk failure')
            return original(path,value)
        with patch.object(self.p,'write_json',side_effect=write):
            with self.assertRaises(self.p.PublishError):self.publish(shop=[dict(raw_text='旋律音响桌',confidence=.9)])
        self.assertEqual(1,len(self.calls))
        disk=json.loads(self.publisher.report_path.read_text(encoding='utf-8'))
        self.assertEqual('fixture-owner',disk['shop']['published'][0]['owner_token'])
        self.publish(shop=[dict(raw_text='旋律音响桌',confidence=.9)])
        self.assertEqual(1,len(self.calls))

    def test_partial_crop_success_replays_only_explicitly_failed_item(self):
        self.statuses=[200,200,400]
        rows=[dict(crop_name=n,price=18,icon_confidence=.9,ocr_confidence=.9) for n in ('小麦','水稻','辣椒')]
        first=self.publish(crops=rows)
        self.assertEqual('partial',first['vegetable_price']['status'])
        self.assertEqual(2,len(first['vegetable_price']['published']))
        second=self.publish(crops=list(reversed(rows)))
        self.assertEqual(4,len(self.calls))
        self.assertEqual('辣椒',self.calls[-1][1]['additionalData']['cropName'])
        self.assertEqual(3,len(second['vegetable_price']['published']))

    def test_shop_reordering_and_new_item_only(self):
        from glen_shop_vision import load_catalog
        names=list(load_catalog())[:3]
        self.publish(shop=[dict(raw_text=n,confidence=.9) for n in names[:2]])
        self.publish(shop=[dict(raw_text=n,confidence=.9) for n in reversed(names[:2])])
        self.assertEqual(1,len(self.calls))
        self.publish(shop=[dict(raw_text=n,confidence=.9) for n in names])
        self.assertEqual([names[2]],self.calls[-1][1]['itemNames'])
        self.assertEqual(2,len(self.calls))

    def test_report_expiry_consumption_and_same_identity_normalization(self):
        from glen_shop_vision import windows
        from copy import deepcopy
        now=datetime(2026,5,2,10,tzinfo=timezone.utc)
        report=self.publish(shop=[dict(raw_text='旋律音响桌',confidence=.9)],now=now)
        old=deepcopy(report);new=deepcopy(report)
        old['identity']['star_code']='syntha01'
        new['shop'].update(published=[],item_names=[],status='skipped')
        merged=self.p.merge_report(old,new,windows(now))
        self.assertEqual(['旋律音响桌'],merged['shop']['item_names'])
        old['consumed_by_ui_report_id']=old['report_id']
        self.assertEqual([],self.p.merge_report(old,new,windows(now))['shop']['published'])
        old['consumed_by_ui_report_id']=None;old['shop']['window_key']='2026-01-01'
        self.assertEqual([],self.p.merge_report(old,new,windows(now))['shop']['published'])


class PublisherReviewRegressionTests(unittest.TestCase):
    """FQ9-F01/F03: synthetic responses and a controllable UTC+8 clock only."""
    def setUp(self):
        self.p = importlib.import_module('aggregator_publisher')
        self.v = importlib.import_module('glen_shop_vision')
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.publisher = self.p.Publisher(Path(self.tmp.name))
        self.ident = dict(star_code='SYNTHA01', author_name='', author_uid='')
        self.now = datetime(2026, 12, 9, 13, tzinfo=timezone(timedelta(hours=8)))
        self.names = list(self.v.load_catalog())[:50]
        self.calls = []
        self.publisher._post = self.post

    def post(self, channel, body):
        self.calls.append(body)
        names = body.get('itemNames')
        return {'data': [dict(id=f'new-{i:060d}', itemName=n, ownerToken='\0'*512)
                         for i, n in enumerate(names)]} if names else dict(id=f'crop-{len(self.calls)}', ownerToken='synthetic-owner')

    def old_report(self, count):
        keys = self.v.windows(self.now)
        old = dict(schema_version=1, updated_at=self.now.isoformat(), report_id='old-synthetic',
                   mode='auto_publish', identity=self.ident, consumed_by_ui_report_id=None,
                   shop=self.p._channel(keys['shop'], True), vegetable_price=self.p._channel(keys['vegetable_price']))
        old['shop']['published'] = [dict(id=f'old-{i}', owner_token='x'*512, star_code='SYNTHB02', item_name='Synthetic') for i in range(count)]
        self.publisher.save_report(old, self.now)
        return self.publisher.report_path.read_bytes()

    def shop(self):
        return [dict(raw_text=n, confidence=.95) for n in self.names]

    def crop(self, name='小麦'):
        return dict(crop_name=name, price=18, icon_confidence=.95, ocr_confidence=.95)

    def failed_ledger_response(self):
        original = self.p.write_json
        def write(path, data):
            if path == self.publisher.state_path and self.calls:
                raise PermissionError('synthetic ledger replacement failure')
            return original(path, data)
        with patch.object(self.p, 'write_json', side_effect=write):
            with self.assertRaises(self.p.PublishError):
                self.publisher.publish(self.ident, shop=self.shop(), now=self.now)
        return (json.loads(self.publisher.report_path.read_bytes()),
                json.loads(self.publisher.recovery_path.read_bytes()))

    def test_f04_response_and_main_share_the_same_consumable_report_id(self):
        main, journal = self.failed_ledger_response()
        self.assertEqual(main['report_id'], journal['report']['report_id'])

    def test_f04_r3_semantic_damage_never_changes_ledger_or_reports(self):
        from copy import deepcopy
        _, journal = self.failed_ledger_response()
        entry = dict(state='published', channel='shop', window_key='2026-12-09')
        damaged = []
        def case(name, path, value):
            altered = deepcopy(journal)
            target = altered
            for part in path[:-1]: target = target[part]
            target[path[-1]] = value
            damaged.append((name, altered))
        for value in ('not-a-uuid', '0'*32, '{00000000-0000-4000-8000-000000000001}', 7, None):
            case('reservation', ['reservation_id'], value)
        for key in journal:
            altered = deepcopy(journal);del altered[key]
            damaged.append(('missing-'+key, altered))
        case('extra-top', ['extra'], True)
        for value in (True, 1.0, '1', 2): case('schema', ['schema_version'], value)
        for value in (None, [], {}, {'shop':'x'}, {'shop':'x','vegetable_price':'y','extra':'z'},
                      {'shop':'','vegetable_price':'y'}, {'shop':'x'*65,'vegetable_price':'y'},
                      {'shop':True,'vegetable_price':'y'}): case('windows', ['windows'], value)
        for value in ([], None, {'':None}, {'x'*129:None}, {'bad':False}, {'bad':[]}, {'bad':{}},
                      {'bad':dict(entry, state='invalid')}, {'bad':dict(entry, channel='invalid')},
                      {'bad':dict(entry, window_key='')}, {'bad':dict(entry, window_key='x'*65)},
                      {'bad':dict(entry, window_key=1)}, {'bad':dict(entry, extra=True)},
                      {'bad':dict(entry, reservation_id='00000000-0000-4000-8000-000000000001')},
                      {'bad':dict(entry, reason='invalid')}): case('updates', ['updates'], value)
        for value in (None, [], True): case('report', ['report'], value)
        case('report-id', ['report','report_id'], '')
        case('report-schema', ['report','schema_version'], True)
        case('report-identity', ['report','identity','star_code'], 7)
        case('report-channel', ['report','shop','published'], 'invalid')
        for name, altered in damaged:
            with self.subTest(name=name):
                self.p.write_json(self.publisher.recovery_path, altered)
                before = {path:path.read_bytes() for path in (self.publisher.state_path,self.publisher.report_path,self.publisher.recovery_path)}
                with self.assertRaises(self.p.PublishError):
                    with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
                self.assertEqual(before, {path:path.read_bytes() for path in before})

    def test_f04_r4_unknown_nested_numbers_rejected_before_any_write(self):
        from copy import deepcopy
        main, journal = self.failed_ledger_response()
        self.assertEqual(main['report_id'], journal['report']['report_id'])
        self.assertTrue(self.publisher._state()['reservations'])
        paths = (self.publisher.state_path, self.publisher.report_path, self.publisher.recovery_path)
        initial = {path: path.read_bytes() for path in paths}
        for location in ((), ('identity',), ('shop',), ('shop','published',0), ('vegetable_price',)):
            for number in (10**309, -(10**309)):
                with self.subTest(location=location, number=number):
                    for path, raw in initial.items(): path.write_bytes(raw)
                    altered = deepcopy(journal)
                    target = altered['report']
                    for key in location: target = target[key]
                    target['synthetic_extension'] = {'nested': [True, None, {'value': number}]}
                    self.p.write_json(self.publisher.recovery_path, altered)
                    before = {path: path.read_bytes() for path in paths}
                    with patch.object(self.p, 'write_json', wraps=self.p.write_json) as writes:
                        with self.assertRaises(self.p.PublishError):
                            with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
                        writes.assert_not_called()
                    self.assertEqual(before, {path: path.read_bytes() for path in paths})

    def test_f04_r4_finite_unknown_numbers_survive_recovery(self):
        main, journal = self.failed_ledger_response()
        numbers = [1, 2**64, -(2**63)-1, 10**308, -(10**308),
                   2**1024-3*2**970, .5, 1e-308]
        extension = {'nested': [True, None, {'values': numbers}]}
        journal['report']['synthetic_extension'] = extension
        main['report_id'] = 'older-synthetic'
        self.p.write_json(self.publisher.report_path, main)
        self.p.write_json(self.publisher.recovery_path, journal)
        with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        recovered = json.loads(self.publisher.report_path.read_bytes())
        self.assertEqual(extension, recovered['synthetic_extension'])
        self.assertEqual(journal['report']['report_id'], recovered['report_id'])
        self.assertFalse(self.publisher.recovery_path.exists())
        state = self.publisher._state()
        self.assertEqual({}, state['reservations'])
        self.assertTrue(all(e['state']=='published' for e in state['entries'].values()))
        self.publisher.publish(self.ident, shop=self.shop(), now=self.now)
        self.assertEqual(1, len(self.calls))

    def test_f04_r4_serde_f64_rounding_overflow_is_rejected(self):
        main, journal = self.failed_ledger_response()
        journal['report']['synthetic_extension'] = {'value': 2**1024-1}
        self.p.write_json(self.publisher.recovery_path, journal)
        paths = (self.publisher.state_path, self.publisher.report_path, self.publisher.recovery_path)
        before = {path: path.read_bytes() for path in paths}
        with self.assertRaises(self.p.PublishError):
            with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        self.assertEqual(before, {path: path.read_bytes() for path in paths})

    def test_f04_consumed_journal_replays_ledger_without_reviving_main(self):
        main, journal = self.failed_ledger_response()
        report_id = main['report_id']
        # The real Rust ack implements this same-lock transition separately.
        journal['report']['report_id'] = report_id
        for report in (main, journal['report']):
            report['consumed_by_ui_report_id'] = report_id
            for name in ('shop', 'vegetable_price'):
                for item in report[name]['published']: item['owner_token'] = None
        self.p.write_json(self.publisher.report_path, main)
        self.p.write_json(self.publisher.recovery_path, journal)
        before = self.publisher.report_path.read_bytes()
        with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        self.assertEqual(before, self.publisher.report_path.read_bytes())
        self.assertFalse(self.publisher.recovery_path.exists())
        self.assertTrue(all(e['state']=='published' for e in self.publisher._state()['entries'].values()))
        self.publisher.publish(self.ident, shop=self.shop(), now=self.now)
        self.assertEqual(1, len(self.calls))

    def test_f04_partial_ack_keeps_only_new_credentials_and_unconsumed_draft(self):
        main, journal = self.failed_ledger_response()
        main['consumed_by_ui_report_id'] = main['report_id']
        for item in main['shop']['published']: item['owner_token'] = None
        self.p.write_json(self.publisher.report_path, main)
        journal['report']['report_id'] = 'new-recovery-report'
        for item in journal['report']['shop']['published'][:-1]: item['owner_token'] = None
        self.p.write_json(self.publisher.recovery_path, journal)
        with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        result = json.loads(self.publisher.report_path.read_bytes())
        self.assertEqual(1, len(result['shop']['published']))
        self.assertEqual(journal['report']['shop']['published'][-1], result['shop']['published'][0])
        self.assertNotEqual(result['report_id'], result['consumed_by_ui_report_id'])
        self.assertFalse(self.publisher.recovery_path.exists())

    def test_f04_delete_failure_and_repeated_recovery_are_idempotent(self):
        self.failed_ledger_response()
        original = Path.unlink
        def unlink(path, *args, **kwargs):
            if path == self.publisher.recovery_path: raise PermissionError('synthetic deletion failure')
            return original(path, *args, **kwargs)
        with patch.object(Path, 'unlink', unlink):
            with self.assertRaises(PermissionError):
                with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        before = self.publisher.report_path.read_bytes()
        with self.p.auto_report_lock(self.publisher.root):
            self.publisher._recover()
            self.publisher._recover()
        self.assertEqual(before, self.publisher.report_path.read_bytes())
        self.assertFalse(self.publisher.recovery_path.exists())
        self.assertEqual(1, len(self.calls))

    def test_f04_main_consumption_marker_alone_blocks_legacy_journal_revival(self):
        main, journal = self.failed_ledger_response()
        journal['report']['report_id'] = main['report_id']
        self.p.write_json(self.publisher.recovery_path, journal)
        main['consumed_by_ui_report_id'] = main['report_id']
        for item in main['shop']['published']: item['owner_token'] = None
        self.p.write_json(self.publisher.report_path, main)
        before = self.publisher.report_path.read_bytes()
        with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        self.assertEqual(before, self.publisher.report_path.read_bytes())
        self.assertFalse(self.publisher.recovery_path.exists())

    def test_f04_replay_failure_keeps_capacity_reserved_until_snapshot_commits(self):
        self.failed_ledger_response()
        self.publisher.report_path.unlink()
        original = self.p.write_json
        def write(path, value):
            if path == self.publisher.report_path: raise PermissionError('synthetic snapshot failure')
            return original(path, value)
        with patch.object(self.p, 'write_json', side_effect=write):
            with self.assertRaises(PermissionError):
                with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        self.assertTrue(self.publisher._state()['reservations'])
        self.assertTrue(self.publisher.recovery_path.exists())
        with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        self.assertEqual({}, self.publisher._state()['reservations'])
        self.assertEqual(50, len(json.loads(self.publisher.report_path.read_bytes())['shop']['published']))

    def test_f04_unconsumed_draft_survives_partial_credential_scrub(self):
        main, journal = self.failed_ledger_response()
        main['consumed_by_ui_report_id'] = main['report_id']
        for item in main['shop']['published']: item['owner_token'] = None
        self.p.write_json(self.publisher.report_path, main)
        journal['report']['report_id'] = 'new-draft-report'
        for item in journal['report']['shop']['published']: item['owner_token'] = None
        journal['report']['shop']['low_confidence_items'] = [dict(raw_text='Synthetic review', confidence=.3)]
        self.p.write_json(self.publisher.recovery_path, journal)
        with self.p.auto_report_lock(self.publisher.root): self.publisher._recover()
        result = json.loads(self.publisher.report_path.read_bytes())
        self.assertEqual('new-draft-report', result['report_id'])
        self.assertEqual([], result['shop']['published'])
        self.assertEqual('Synthetic review', result['shop']['low_confidence_items'][0]['raw_text'])

    def test_f01_capacity_shortage_is_zero_posts_and_preserves_exact_old_report(self):
        old = self.old_report(765)
        with self.assertRaises(self.p.PublishError):
            self.publisher.publish(self.ident, shop=self.shop(), now=self.now)
        self.assertEqual([], self.calls)
        self.assertEqual(old, self.publisher.report_path.read_bytes())
        state = self.publisher._state()
        self.assertFalse(any(e['state']=='pending' for e in state['entries'].values()))

    def test_f01_successful_response_report_failure_has_durable_recovery(self):
        original = self.p.write_json
        old = []
        def write(path, data):
            if path == self.publisher.report_path and self.calls:
                old.append(path.read_bytes())
                raise PermissionError('synthetic replace failure')
            return original(path, data)
        with patch.object(self.p, 'write_json', side_effect=write):
            with self.assertRaises(self.p.PublishError):
                self.publisher.publish(self.ident, shop=self.shop(), now=self.now)
        self.assertEqual(1, len(self.calls))
        self.assertEqual(old[-1], self.publisher.report_path.read_bytes())
        self.assertTrue(self.publisher.recovery_path.exists())
        report = self.publisher.publish(self.ident, shop=self.shop(), now=self.now)
        self.assertEqual(1, len(self.calls))
        self.assertEqual(50, len(report['shop']['published']))
        self.assertTrue(all(e['owner_token']=='\0'*512 for e in report['shop']['published']))
        self.assertFalse(self.publisher.recovery_path.exists())

    def test_f01_last_fitting_capacity_saves_all_fifty_maximum_escaped_tokens(self):
        # Binary search the actual 512 KiB admission boundary, then verify both
        # adjacent inputs; no test-specific product size constants are used.
        low, high, successes = 0, 765, []
        while low <= high:
            count = (low+high)//2
            with tempfile.TemporaryDirectory() as home:
                self.publisher = self.p.Publisher(Path(home))
                self.publisher._post = self.post
                self.calls = []
                self.old_report(count)
                try:
                    result = self.publisher.publish(self.ident,shop=self.shop(),now=self.now)
                except self.p.PublishError:
                    self.assertEqual([],self.calls)
                    high = count-1
                else:
                    added = [e for e in result['shop']['published'] if e['id'].startswith('new-')]
                    self.assertEqual(50,len(added))
                    self.assertTrue(all(e['owner_token']=='\0'*512 for e in added))
                    self.assertLessEqual(self.publisher.report_path.stat().st_size,self.p.REPORT_LIMIT)
                    self.assertEqual({},self.publisher._state()['reservations'])
                    successes.append(count)
                    low = count+1
        self.assertTrue(successes)
        self.assertEqual(high,max(successes))

    def test_f01_capacity_measurement_matches_actual_atomic_json_bytes(self):
        data=dict(schema_version=1,rows=[dict(token='\0'*512,name='百香果')])
        path=self.publisher.root/'synthetic.json'
        self.p.write_json(path,data)
        self.assertEqual(path.stat().st_size,self.publisher._size(data))

    def test_f01_two_writers_compete_for_one_remaining_capacity_reservation(self):
        self.old_report(450)
        entered, release = Event(), Event()
        errors = []
        def slow(channel,body):
            entered.set()
            if not release.wait(5):raise AssertionError('missing release')
            return self.post(channel,body)
        self.publisher._post=slow
        def first():
            try:self.publisher.publish(self.ident,shop=self.shop(),now=self.now)
            except Exception as error:errors.append(error)
        thread=Thread(target=first);thread.start()
        self.assertTrue(entered.wait(3))
        try:
            state=self.publisher._state()
            self.assertTrue(sum(r['reserved_bytes'] for r in state['reservations'].values())>0)
            other=self.p.Publisher(self.publisher.root)
            other._post=Mock(side_effect=AssertionError('second writer must not POST'))
            names=list(self.v.load_catalog())[50:100]
            with self.assertRaises(self.p.PublishError):
                other.publish(self.ident,shop=[dict(raw_text=n,confidence=.95) for n in names],now=self.now)
            other._post.assert_not_called()
            self.assertEqual(50,sum(e['state']=='pending' for e in self.publisher._state()['entries'].values()))
        finally:
            release.set();thread.join(6)
        self.assertEqual([],errors)
        self.assertEqual(1,len(self.calls))
        self.assertEqual(500,len(json.loads(self.publisher.report_path.read_text(encoding='utf-8'))['shop']['published']))

    def test_f01_disjoint_concurrent_writers_merge_credentials_and_release_only_their_own_allocation(self):
        entered, release = Event(), Event()
        errors=[]
        def slow(channel,body):
            entered.set();self.assertTrue(release.wait(5))
            return dict(id='writer-a',ownerToken='synthetic-a')
        self.publisher._post=slow
        def first():
            try:self.publisher.publish(self.ident,shop=[dict(raw_text=self.names[0],confidence=.95)],now=self.now)
            except Exception as error:errors.append(error)
        thread=Thread(target=first);thread.start();self.assertTrue(entered.wait(3))
        try:
            other=self.p.Publisher(self.publisher.root)
            other._post=lambda *_:dict(id='writer-b',ownerToken='synthetic-b')
            other.publish(dict(self.ident,star_code='SYNTHB02'),shop=[dict(raw_text=self.names[1],confidence=.95)],now=self.now)
            self.assertEqual(1,len(other._state()['reservations']))
        finally:release.set();thread.join(6)
        self.assertEqual([],errors)
        disk=json.loads(self.publisher.report_path.read_text(encoding='utf-8'))
        self.assertEqual({'writer-a','writer-b'},{i['id'] for i in disk['shop']['published']})
        self.assertEqual({},self.publisher._state()['reservations'])

    def test_f03_inflight_rollover_at_all_three_resets_blocks_repost_and_keeps_credential(self):
        from copy import deepcopy
        for hour, channel in [(6, 'shop'), (12, 'vegetable_price'), (20, 'vegetable_price')]:
            with self.subTest(hour=hour), tempfile.TemporaryDirectory() as home:
                publisher = self.p.Publisher(Path(home))
                before = self.now.replace(hour=hour-1, minute=59, second=59)
                after = self.now.replace(hour=hour, minute=0, second=1)
                clock = [before]
                class Clock:
                    @staticmethod
                    def now(tz=None): return clock[0]
                calls=[]
                def post(kind, body):
                    calls.append(kind); clock[0]=after
                    return dict(id='rollover', ownerToken='synthetic-owner')
                publisher._post=post
                args = dict(shop=[dict(raw_text='旋律音响桌',confidence=.95)]) if channel=='shop' else dict(crops=[self.crop()])
                with patch.object(self.p,'datetime',Clock), patch.object(self.v,'datetime',Clock):
                    first=publisher.publish(self.ident,**args)
                    second=publisher.publish(self.ident,**deepcopy(args))
                result=first[channel]
                self.assertEqual(self.v.windows(after)[channel],result['window_key'])
                self.assertEqual('partial',result['status'])
                self.assertEqual('synthetic-owner',result['published'][0]['owner_token'])
                self.assertEqual(1,len(result['uncertain_items']))
                self.assertEqual(1,len(calls))
                self.assertEqual(1,len(second[channel]['uncertain_items']))
                self.assertEqual('window_rollover',second[channel]['uncertain_items'][0]['reason'])
                self.assertEqual('partial',second[channel]['status'])

    def test_f03_sequential_requests_use_new_window_before_the_next_send(self):
        before=self.now.replace(hour=11,minute=59,second=59)
        after=self.now.replace(hour=12,minute=0,second=1)
        clock=[before]
        class Clock:
            @staticmethod
            def now(tz=None):return clock[0]
        batch=[0]
        def stopped():
            batch[0]+=1
            if batch[0]==2:clock[0]=after
            return False
        with patch.object(self.p,'datetime',Clock),patch.object(self.v,'datetime',Clock):
            result=self.publisher.publish(self.ident,crops=[self.crop('小麦'),self.crop('水稻')],stopped=stopped)
            self.assertEqual(2,len(self.calls))
            self.assertEqual('2026-12-09#12',result['vegetable_price']['window_key'])
            self.assertEqual(['水稻'],[r['crop_name'] for r in result['vegetable_price']['published']])
            self.assertFalse(result['vegetable_price']['uncertain_items'])
            self.publisher.publish(self.ident,crops=[self.crop('水稻')])
            self.assertEqual(2,len(self.calls))
        states=self.publisher._state()['entries'].values()
        self.assertEqual({'2026-12-08#20','2026-12-09#12'},{e['window_key'] for e in states})

    def test_f03_crossed_unknown_response_blocks_both_windows_without_credentials(self):
        clock=[self.now.replace(hour=19,minute=59,second=59)]
        class Clock:
            @staticmethod
            def now(tz=None):return clock[0]
        def post(channel,body):
            self.calls.append(body);clock[0]=self.now.replace(hour=20,minute=0,second=1)
            raise self.p.PostError('Synthetic unknown response')
        self.publisher._post=post
        with patch.object(self.p,'datetime',Clock),patch.object(self.v,'datetime',Clock):
            first=self.publisher.publish(self.ident,crops=[self.crop()])
            self.publisher.publish(self.ident,crops=[self.crop()])
        self.assertEqual('failed',first['vegetable_price']['status'])
        self.assertFalse(first['vegetable_price']['published'])
        self.assertEqual('window_rollover',first['vegetable_price']['uncertain_items'][0]['reason'])
        self.assertEqual(1,len(self.calls))
        self.assertEqual({'uncertain'},{e['state'] for e in self.publisher._state()['entries'].values()})

    def test_f03_new_window_writer_cannot_race_old_window_inflight_request(self):
        clock=[self.now.replace(hour=11,minute=59,second=59)]
        class Clock:
            @staticmethod
            def now(tz=None):return clock[0]
        entered,release=Event(),Event()
        errors=[]
        def post(channel,body):
            self.calls.append(body);entered.set();self.assertTrue(release.wait(5))
            return dict(id='inflight',ownerToken='synthetic-owner')
        self.publisher._post=post
        def first():
            try:self.publisher.publish(self.ident,crops=[self.crop()])
            except Exception as error:errors.append(error)
        with patch.object(self.p,'datetime',Clock),patch.object(self.v,'datetime',Clock):
            thread=Thread(target=first);thread.start();self.assertTrue(entered.wait(3))
            try:
                clock[0]=self.now.replace(hour=12,minute=0,second=1)
                other=self.p.Publisher(self.publisher.root)
                other._post=Mock(side_effect=AssertionError('old-window request is still in flight'))
                result=other.publish(self.ident,crops=[self.crop()])
                other._post.assert_not_called()
                self.assertEqual('window_rollover',result['vegetable_price']['uncertain_items'][0]['reason'])
            finally:release.set();thread.join(6)
        self.assertEqual([],errors)
        self.assertEqual(1,len(self.calls))


class SafetyTests(unittest.TestCase):
    def action(self):
        return importlib.import_module('action.glen_shop_publish')

    def test_permission_on_off_unknown_conflicting_and_no(self):
        from glen_shop_vision import permission_state
        a=self.action()
        self.assertEqual('unknown',permission_state(['始终开启','关闭']))
        self.assertEqual('unknown',permission_state(['始终开启'],'off'))
        for state in ('on','unknown','off'):
            click=Mock(return_value=True)
            result=a.ensure_permission(lambda:state,click,False)
            click.assert_not_called()
        for initial,count in [('on',0),('unknown',0),('off',1)]:
            sequence=iter([initial,'on']);click=Mock(return_value=True)
            a.ensure_permission(lambda:next(sequence),click,True)
            self.assertEqual(count,click.call_count)
        states=iter(['off','unknown']);click=Mock(return_value=True)
        self.assertFalse(a.ensure_permission(lambda:next(states),click,True));self.assertEqual(1,click.call_count)

    def test_fresh_entry_once_and_no_purchase_or_rebound_interaction(self):
        from daily.runtime import OCRHit
        from game_keys import Binding
        a=self.action();r=a.CollectorRuntime.__new__(a.CollectorRuntime)
        r.context=SimpleNamespace(tasker=SimpleNamespace(stopping=False));r._foreground_guard=Mock()
        r.game_keys=SimpleNamespace(get=lambda _:Binding('key',70));r.controller=Mock()
        r.controller.post_click_key.return_value.wait.return_value.succeeded=True
        r.capture=Mock(return_value='fresh-frame');r.sleep=Mock()
        hit=OCRHit('进入格连商店',(0,0,10,10),.9)
        for texts in ([hit,OCRHit('购买',(0,0,1,1),.9)],[OCRHit('格连',(0,0,1,1),.9)]):
            r.ocr=Mock(return_value=texts);self.assertFalse(r.enter_shop())
        r.ocr=Mock(return_value=[hit]);self.assertTrue(r.enter_shop());self.assertFalse(r.enter_shop())
        self.assertEqual(1,r.controller.post_click_key.call_count)
        for key in ('interact','skip','F',70,'forward'):
            with self.assertRaises(a.PublishError):r.press_key(key)
        with self.assertRaises(a.PublishError): r.hold_key('forward',.2)
        r.indoor=False;r.controller.reset_mock()
        with patch.object(a.time,'monotonic',side_effect=[10.,12.]):self.assertFalse(r.enter_shop())
        r.controller.post_click_key.assert_not_called()

    def test_private_evidence_cleared_on_exception_and_restored(self):
        from diagnostics import FailureEvidence
        from glen_shop_privacy import private_panel,sensitive_active,redact
        import numpy as np
        evidence=FailureEvidence();frame=np.zeros((10,10,3),dtype=np.uint8)
        r=SimpleNamespace(_evidence=evidence,_last_frame=frame)
        with self.assertRaises(RuntimeError):
            with private_panel(r):
                evidence.remember_frame(frame,1)
                evidence.observe('synthetic',code='SYNTHA01')
                self.assertIsNone(evidence.frame)
                self.assertEqual('privacy_suppressed',evidence.save('synthetic','SYNTHA01',image=frame)['image_status'])
                self.assertNotIn('SYNTHA01',redact('SYNTHA01'))
                raise RuntimeError('synthetic failure')
        self.assertFalse(sensitive_active());self.assertIsNone(r._last_frame)
        evidence.remember_frame(frame,2);self.assertIs(frame,evidence.frame)

    def test_unconfirmed_private_panel_exit_cannot_continue_collection(self):
        a=self.action()
        from daily.runtime import OCRHit
        runtime=SimpleNamespace(stopped=False,_evidence=None,native_privacy=Mock(),
            capture=Mock(return_value='synthetic-frame'),find_text=Mock(return_value=True),
            click_text=Mock(return_value=True),press_key=Mock(),
            ocr=Mock(return_value=[OCRHit('我的星空码',(300,200,100,20),.95)]))
        cells=[(200+i*50,300,40,50) for i in range(8)]
        with patch('glen_shop_ocr.PrivateOCR'),patch.object(a,'_code_cells',return_value=cells),\
             patch.object(a,'_copy_box',return_value=None),patch.object(a,'copy_star_code',return_value='SYNTHA01'):
            with self.assertRaisesRegex(a.PublishError,'closure not confirmed'):
                a.collect_identity(runtime,{'auto_enable_star_code':False},Mock())
        runtime.native_privacy.assert_called_once_with(True)
        self.assertIsNone(runtime._last_frame)

    def test_native_privacy_requires_successful_task_status(self):
        a=self.action();runtime=a.CollectorRuntime.__new__(a.CollectorRuntime)
        runtime.context=SimpleNamespace(run_task=Mock(return_value=SimpleNamespace(status=SimpleNamespace(succeeded=False))))
        with self.assertRaises(a.PublishError):runtime.native_privacy(True)
        runtime.context.run_task.return_value=SimpleNamespace(status=SimpleNamespace(succeeded=True))
        runtime.native_privacy(True)

    def test_clipboard_sequence_ownership_and_non_text(self):
        from glen_shop_clipboard import copy_star_code
        class Clip:
            before=(1,'old');current=(2,'SYNTHA01');restored=False
            def backup(self):return self.before
            def copied(self,seq):return self.current if seq!=self.current[0] else None
            def restore(self,owned,previous):
                if self.current==owned:self.current=previous;self.restored=True;return True
                return False
        clipboard=Clip();click=Mock(return_value=True)
        self.assertEqual('SYNTHA01',copy_star_code(clipboard,click,lambda:''));self.assertTrue(clipboard.restored)
        clipboard=Clip();clipboard.before=None;click=Mock()
        self.assertEqual('SYNTHB02',copy_star_code(clipboard,click,lambda:'SYNTHB02'));click.assert_not_called()
        clipboard=Clip();clipboard.current=(1,'SYNTHA01');click=Mock(return_value=True)
        self.assertEqual('',copy_star_code(clipboard,click,lambda:''));self.assertFalse(clipboard.restored)

    def test_zero_ocr_score_is_not_promoted(self):
        from daily.runtime import _extract_ocr_hits
        detail=SimpleNamespace(filtered_results=[dict(text='小麦',box=[1,1,2,2],score=0)])
        self.assertEqual(0,_extract_ocr_hits(detail)[0].score)

    def test_indoor_survey_emits_movement_only(self):
        from daily.runtime import OCRHit
        a=self.action()
        r=SimpleNamespace(stopped=False,capture=Mock(return_value='frame'),
            ocr=Mock(return_value=[OCRHit('旋律音响桌',(900,250,100,20),.9),OCRHit('购买',(900,300,100,20),.9)]),
            hold_key=Mock(),click=Mock(side_effect=AssertionError('no clicks')),press_key=Mock(side_effect=AssertionError('no interactions')))
        rows=a.inspect_shop(r)
        self.assertTrue(rows)
        self.assertEqual({'forward','left','right','backward'},{call.args[0] for call in r.hold_key.call_args_list})
        r.click.assert_not_called();r.press_key.assert_not_called()

    def test_cancelled_action_releases_inputs_and_never_publishes(self):
        a=self.action();publisher=Mock()
        runtime=SimpleNamespace(stopped=True,_input=Mock(),validate_inputs=Mock())
        with patch.object(a,'collect_identity',side_effect=a.TaskStopped('synthetic stop')):
            with self.assertRaises(a.TaskStopped):a.run_collection(runtime,{'native_privacy_guard':True},publisher)
        runtime._input.release.assert_called_once();publisher.publish.assert_not_called()

    def test_offline_orchestration_preserves_phase_order_and_releases_inputs(self):
        a=self.action();events=[];publisher=Mock();publisher.publish.return_value={'shop':{'status':'draft'}}
        runtime=SimpleNamespace(stopped=False,_input=Mock(),validate_inputs=Mock(),enter_shop=Mock(side_effect=lambda:events.append('enter') or True),log=Mock())
        def phase(name,result):
            def call(*_,**__):events.append(name);return result
            return call
        with patch.object(a,'collect_identity',side_effect=phase('identity',{'star_code':'SYNTHA01','author_name':'','author_uid':''})),\
             patch.object(a,'start_map_tracking',side_effect=phase('track',True)),\
             patch.object(a,'BeaconNavigator') as nav,patch.object(a,'cancel_map_tracking',side_effect=phase('cancel',True)),\
             patch.object(a,'observe_prices',side_effect=phase('prices',[])),patch.object(a,'inspect_shop',side_effect=phase('survey',[])):
            nav.return_value.navigate_to.side_effect=phase('navigate',True)
            a.run_collection(runtime,{'native_privacy_guard':True},publisher)
        self.assertEqual(['identity','track','navigate','cancel','prices','enter','survey'],events)
        publisher.publish.assert_called_once();runtime._input.release.assert_called_once()

    def test_map_portrait_scan_requires_exact_selected_name_all_slots(self):
        from navigation import beacon_nav as nav
        for index in range(9):
            selected=[]
            def click(x,y,**_): selected.append(x)
            def find(name,**kwargs):
                self.assertTrue(kwargs.get('exact'))
                return object() if selected and selected[-1]==nav.MAP_PORTRAIT_XS[index] else None
            r=SimpleNamespace(stopped=False,capture=lambda:'frame',click=click,find_text=find)
            with patch.object(nav,'_load_bgr',return_value=None),patch.object(nav,'_match_template',return_value=None),patch.object(nav,'_slot_has_portrait',return_value=True):
                self.assertTrue(nav._select_map_target(r,'格连'))
            self.assertEqual(index+1,len(selected))

    def test_clipboard_user_same_text_new_sequence_is_not_overwritten(self):
        from glen_shop_clipboard import copy_star_code
        clipboard=Mock();clipboard.backup.return_value=(1,'old');clipboard.copied.return_value=(2,'SYNTHA01')
        clipboard.restore.return_value=False
        self.assertEqual('SYNTHA01',copy_star_code(clipboard,lambda:True,lambda:''))
        clipboard.restore.assert_called_once_with((2,'SYNTHA01'),(1,'old'))

    def test_windows_clipboard_restoration_checks_and_writes_under_one_open(self):
        import ctypes
        from glen_shop_clipboard import WindowsClipboard
        events=[];opened=False;buffer=ctypes.create_string_buffer(128)
        class User:
            def OpenClipboard(self,_):
                nonlocal opened
                opened=True;events.append('open');return True
            def CloseClipboard(self):
                nonlocal opened
                self.assert_open();opened=False;events.append('close')
            def assert_open(self):
                if not opened:raise AssertionError('clipboard operation outside critical section')
            def GetClipboardSequenceNumber(self):self.assert_open();events.append('sequence');return 2
            def EmptyClipboard(self):self.assert_open();events.append('empty');return True
            def SetClipboardData(self,*_):self.assert_open();events.append('write');return 1
        clipboard=WindowsClipboard.__new__(WindowsClipboard);clipboard.user=User();clipboard.owner=1
        clipboard.kernel=SimpleNamespace(GlobalAlloc=lambda *_:1,GlobalLock=lambda _:ctypes.addressof(buffer),GlobalUnlock=lambda _:None,GlobalFree=lambda _:None)
        def read():clipboard.user.assert_open();events.append('read');return 'SYNTHA01'
        clipboard.read=read
        self.assertTrue(clipboard.restore((2,'SYNTHA01'),(1,'prior')))
        self.assertEqual(['open','sequence','read','empty','write','close'],events)
        events.clear();self.assertFalse(clipboard.restore((1,'SYNTHA01'),(0,'prior')))
        self.assertEqual(['open','sequence','close'],events)
        clipboard.owner=None

    def test_real_private_ocr_synthetic_when_native_runtime_is_available(self):
        import cv2
        if not hasattr(cv2,'putText'):
            self.skipTest('Real OpenCV unavailable; bundled-model smoke proof is collected separately')
        from ort_ctypes import find_onnxruntime_dll
        if not find_onnxruntime_dll(): self.skipTest('Bundled ONNX Runtime unavailable')
        import numpy as np
        from glen_shop_ocr import PrivateOCR
        ocr=PrivateOCR();image=np.full((80,320,3),255,dtype=np.uint8)
        cv2.putText(image,'SYNTHA01',(10,55),cv2.FONT_HERSHEY_SIMPLEX,1.3,(0,0,0),2)
        text,score=ocr.recognize(image)
        self.assertEqual('SYNTHA01',text);self.assertGreaterEqual(score,.8)
        # Detection also runs the real locked model, without Maa RPCs or logs.
        hits=ocr.hits(image,(0,0,320,80));self.assertTrue(hits)

    def test_windows_and_identity_boundaries(self):
        from glen_shop_vision import windows,identity
        from datetime import timedelta
        cst=timezone(timedelta(hours=8))
        for hour,minute,shop,crop in [(5,59,'2026-04-01','2026-04-01#20'),(6,0,'2026-04-02','2026-04-01#20'),(11,59,'2026-04-02','2026-04-01#20'),(12,0,'2026-04-02','2026-04-02#12'),(19,59,'2026-04-02','2026-04-02#12'),(20,0,'2026-04-02','2026-04-02#20')]:
            dt=datetime(2026,4,2,hour,minute,tzinfo=cst)
            self.assertEqual(dict(shop=shop,vegetable_price=crop),windows(dt))
            self.assertEqual(windows(dt),windows(dt.astimezone(timezone.utc)))
        for name,uid in [('x'*16,''),('','12345678'),('','1234567890'),('',True)]:
            with self.assertRaises(ValueError):identity('SYNTHA01',name,uid)
        self.assertEqual('x'*15,identity('SYNTHA01','x'*15,'123456789')['author_name'])

    def test_registry_pipeline_i18n_and_no_runtime_client_dependency(self):
        routine=json.loads((ROOT/'tasks/Routine.json').read_text(encoding='utf-8'))
        task=next(t for t in routine['task'] if t['name']=='glen_shop_publish')
        self.assertFalse(task['default_check']);self.assertEqual(['routine'],task['group']);self.assertEqual(4,len(task['option']))
        pipeline=json.loads((ROOT/'resource/pipeline/common.json').read_text(encoding='utf-8'))['MaaPetit_GlenShopPublish']
        self.assertEqual(300000,pipeline['timeout'])
        zh=json.loads((ROOT/'resource/i18n/zh_cn.json').read_text(encoding='utf-8'))
        en=json.loads((ROOT/'resource/i18n/en_us.json').read_text(encoding='utf-8'))
        self.assertEqual(set(zh),set(en))
        self.assertFalse(any(__import__('re').search('[\u4e00-\u9fff]',v) for v in en.values()))
        self.assertTrue(any('\u4e00'<=c<='\u9fff' for c in zh['task.glen_shop_publish.label']))
        self.assertNotIn('client/src',(ROOT/'agent/glen_shop_vision.py').read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()
