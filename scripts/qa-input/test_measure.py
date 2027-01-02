"""No operating-system input, window access or runner secrets in these tests."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from desktop import Desktop, belongs, normalize
from guard import Blocked, allowed
from measure import perform, targets
from report import near, plan, result, summary
from run import child_status, detail

HOST = dict(GITHUB_ACTIONS='true', CI='true', GITHUB_EVENT_NAME='workflow_dispatch',
            GITHUB_REPOSITORY='Yui100901/ai-fairy', RUNNER_ENVIRONMENT='github-hosted',
            RUNNER_OS='Windows', RUNNER_ARCH='X64', GITHUB_RUN_ID='123', RUNNER_TEMP='fixture')


class Pair:
    color_lower = (220, 220, 220)

    def __init__(self, forbidden=False, stale=False, foreign=False):
        self.moves = []
        self.down = False
        self.forbidden, self.stale, self.foreign = forbidden, stale, foreign

    def eligible(self):
        if self.forbidden:
            raise Blocked('foreign-foreground')

    def rect(self, role):
        return 10, 10, 186, 210

    def color(self, pt):
        if self.down and self.stale:
            return self.color_lower
        x, y = pt
        if 40 <= y < 95:
            if 31 <= x <= 65:
                return 255, 0, 0
            if 124 <= x <= 161:
                return 0, 0, 255
        return self.color_lower

    def owner(self, pt):
        if self.foreign and self.down:
            raise Blocked('foreign')
        return 'lower' if self.color(pt) == self.color_lower else 'pet'

    def move(self, pt, press=False, record=None):
        self.eligible()
        receiver = self.owner(pt)
        self.down = self.down or press
        self.moves.append((pt, press))
        return receiver

    def key(self, k):
        return -1 if k == 1 and self.down else 0

    def release(self):
        self.down = False

    def position(self):
        return self.moves[-1][0]


class Checks(unittest.TestCase):
    def test_runner_gates(self):
        allowed(HOST, 'win32', 20348, True)
        for key in HOST:
            with self.assertRaises(Blocked, msg=key):
                allowed({k: v for k, v in HOST.items() if k != key}, 'win32', 20348, True)
        for key, value in [('RUNNER_ENVIRONMENT', 'self-hosted'), ('GITHUB_EVENT_NAME', 'push'),
                           ('GITHUB_EVENT_NAME', 'pull_request'), ('GITHUB_REPOSITORY', 'other')]:
            with self.assertRaises(Blocked):
                allowed(dict(HOST, **{key: value}), 'win32', 20348, True)
        for args in [('linux', 20348, True), ('win32', 26100, True), ('win32', 20348, False)]:
            with self.assertRaises(Blocked):
                allowed(HOST, *args)

    def test_physical_roundtrip(self):
        for extent in (800, 1024, 1080, 1366, 2160):
            for x in range(extent):
                self.assertEqual(normalize(x, extent) * extent // 65536, x)
            with self.assertRaises(Blocked):
                normalize(extent, extent)
        self.assertFalse(belongs((2, 10), (0, 0, 45, 50)))

    def test_all_cases(self):
        cases = list(plan())
        self.assertEqual(len(cases), 30)
        pair = targets(Pair(), Pair.color_lower)
        self.assertEqual(pair['left'][2][0], 26)
        self.assertEqual(pair['right'][2][0], 166)
        for trial in cases:
            desktop = Pair()
            row = {}
            with patch('measure.time.sleep'):
                perform(desktop, trial, row, desktop.color_lower, (85, 45))
            self.assertEqual(sum(int(pressed) for _, pressed in desktop.moves), 1)
            self.assertFalse(desktop.down)
            if trial['path'] == 'drag':
                self.assertEqual(row['movement'], 'stationary')
                self.assertEqual(len(row['movesMs']), 3)
                self.assertNotIn('heldPixel', row)
            else:
                self.assertEqual(row['verified'], trial['target'])

    def test_rejection_no_replay_and_balanced_release(self):
        trial = next(x for x in plan() if x['path']=='direct' and x['target']=='visible')
        for options in [dict(forbidden=True), dict(foreign=True), dict(stale=True)]:
            pair = Pair(**options)
            row = {}
            with patch('measure.time.sleep'):
                if 'stale' in options:
                    perform(pair, trial, row, pair.color_lower, None)
                    self.assertNotIn('verified', row)
                else:
                    with self.assertRaises(Blocked):
                        perform(pair, trial, row, pair.color_lower, None)
            self.assertFalse(pair.down)
            self.assertEqual(sum(int(p) for x,p in pair.moves), 0 if pair.forbidden else 1)

    def test_foreground_change_never_authorizes_a_followup_action(self):
        def desktop(sequence):
            item = Desktop.__new__(Desktop)
            item.active = lambda: None
            item.width, item.height = 1024, 768
            item.metric = {0:1024, 1:768, 80:1}.get
            item.children = dict(lower=11, pet=22)
            item._validate = lambda role, full: item.children[role]
            item.foreground = iter(sequence).__next__
            item.key = lambda vk: -1 if vk == 1 else 0
            item.position = lambda: (45, 50)
            item.owner = lambda _: 'lower'
            item.audit, item.held, item.calls = {}, True, []
            item._send = lambda count, *_: item.calls.append(item.audit['lastForeground']) or count
            return item

        for hwnd, label in [(None, 'foreground-transition'), (99, 'foreign-foreground')]:
            item = desktop([hwnd, 11])
            with patch('desktop.time.sleep'), self.assertRaisesRegex(Blocked, label):
                item.release()
            item.release()
            self.assertEqual(item.calls, ['lower'])
            self.assertTrue(item.audit['loss']['held'])
            item = desktop([hwnd])
            with patch('desktop.time.perf_counter', side_effect=[1, 2]), self.assertRaisesRegex(
                    Blocked, 'release-not-authorized'):
                item.release()
            item.release()
            self.assertFalse(item.calls)
            self.assertEqual(item.audit['balanceReason'], label)
        item = desktop([11])
        item.owner = lambda _: (_ for _ in ()).throw(Blocked('foreign-or-occluded-target'))
        with self.assertRaisesRegex(Blocked, 'release-not-authorized'):
            item.release()
        self.assertFalse(item.calls)

    def test_failed_child_retains_earlier_reason_and_never_leaks_details(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            state = folder / 'pet-status.json'
            processes = [SimpleNamespace(returncode=0), SimpleNamespace(returncode=101)]
            row = dict(run='test')
            child_status(folder, processes, row)
            self.assertEqual(row['reason'], 'test-child-failed')
            self.assertEqual(row['petExit'], 101)
            state.write_text(json.dumps(dict(run='test', observation='non-public-details')))
            row['reason'] = 'foreground-transition'
            child_status(folder, processes, row)
            self.assertEqual(row['receipt'], 'other-error')
            self.assertEqual(row['reason'], 'foreground-transition')
            self.assertEqual(detail(ValueError('invalid pet event at sequence 2')), 'invalid pet event')
            self.assertEqual(detail(FileNotFoundError('a local path')), 'FileNotFoundError')

    def test_original_analyzers_exclude_missing_and_conflicting_receipts(self):
        def write(folder, source, events):
            name = 'fairy-drag-test.json' if source=='native' else source+'.json'
            body = dict(source=source, run='test', schema=1, startedAt=1, dropped=0,
                        events=[dict(seq=i+1, ms=i, kind=k) for i,k in enumerate(events)])
            if source=='lower':
                body['mode'] = 'button'
            (folder / name).write_text(json.dumps(body))

        def classify(folder, where, points, stopped=False):
            request = dict(path='direct',side='left',target='visible',model='3d',mode='button')
            row = dict(run='test', scale=100, delivery='sent', verified='visible',
                       _point=(55,66), **request)
            up = where in ('pet', 'both')
            down = where in ('lower','both')
            write(folder,'pet',['pointerdown','down','pointerup','up','click'] if up else [])
            write(folder,'lower',['down','up','click'] if down else [])
            write(folder,'native',[])
            observed = dict(untrusted=False, down=int(up), click=int(up),
                            landed=False, points=[[55,66]]*3 if up else [])
            (folder/'observed.json').write_text(json.dumps(observed))
            (folder/'points.json').write_text(json.dumps(points))
            if stopped:
                row['reason'] = 'foreground-transition'
            result(folder,request,row)
            return row

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            rows = [classify(root, 'lower', [[55,66]]*2), classify(root, 'pet', []),
                    classify(root, 'both', [[55,66]]*2), classify(root, 'lower', [[1,1]]*2),
                    classify(root,'empty',[])]
            self.assertEqual([r['evidence'] for r in rows],
                             ['lower', 'upper', 'inconclusive', 'inconclusive', 'no-down'])
            self.assertEqual(summary(rows)['lowerRate'], .5)
            self.assertIsNone(summary(rows[2:])['lowerRate'])
            interrupted = classify(root, 'lower', [[55,66]]*2, True)
            self.assertEqual(interrupted['lower'], 'click')
            self.assertEqual(interrupted['excluded'], 'foreground-transition')
            self.assertNotIn('evidence', interrupted)
            self.assertEqual(summary([interrupted])['eligible'], 0)
            # A lossy ExecuteScript round-trip must not be fixed by accepting
            # floating timestamps. Only the source JSON is admissible.
            source = root / 'pet.json'
            body = json.loads(source.read_text())
            body['startedAt'] = 1777777777777.0
            source.write_text(json.dumps(body))
            row = dict(run='test', scale=100, delivery='sent', verified='visible')
            with self.assertRaisesRegex(ValueError, 'invalid pet trace'):
                result(root, dict(path='direct', mode='button'), row)
            self.assertEqual(row['petTypes']['startedAt'], 'float')
            self.assertNotIn('evidence', row)
            body['startedAt'] = 1777777777777
            source.write_text(json.dumps(body))
            row.update(_point=(55,66))
            result(root, dict(path='direct', mode='button', model='2d',
                              side='left', target='visible'), row)
            self.assertEqual(row['evidence'], 'lower')
        self.assertFalse(near([], (5,5), 2))


if __name__ == '__main__':
    unittest.main()
