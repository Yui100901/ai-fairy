import unittest

from review import EXPECTED, review


def sample(phase, ms, held):
    clear = [0] * 4
    pending = phase == 'pending'
    video = phase == 'video'
    pixels = [clear if video else [255, 0, 0, 255], clear, [17, 91, 225, 255] if video else clear]
    solid = [not pending and not video, False, video]
    return dict(motion=dict(native=False, simulation=False, opened=False, unchanged=True),
                elapsed=ms, revisionBefore=ms, reads=1, delivered=int(not held), held=held, hidden=False,
                generation=ms if video else 1, expired=False, bytes=4187, dpr=1,
                width=176, height=192, placeholder=pending, fallback=not video,
                phase=phase, changed=ms, projected=ms, projection=solid,
                points=[dict(x=x, y=96, rgba=rgba, hit='body' if ok else None)
                        for x, rgba, ok in zip([44, 88, 132], pixels, solid)],
                mask=dict(solid=solid, height=192, endpoints=0 if pending else 232,
                          interacting=False, through=False, revision=ms))


def samples(case):
    timeline = []
    for phase in EXPECTED[case]:
        start = 50 if phase == 'pending' else 5100 if case == 'timeout' else (
            1750 if case == 'interrupted' and phase == 'still' else 620)
        timeline.append([phase, start])
        for tick in range(9):
            ms = start + tick * 100
            if phase == 'pending' and ms > 440:
                break
            row = sample(phase, ms, phase == 'pending' or (case == 'timeout' and ms < 5700))
            row['timeline'] = list(timeline)
            yield row


class Tests(unittest.TestCase):
    def test_separate_phases(self):
        for case in EXPECTED:
            rows = list(samples(case))
            self.assertEqual(review(case, rows)['errors'], {})
            self.assertTrue(review(case, [])['errors'])

    def test_temporary_poster_is_display_only(self):
        for value in (dict(endpoints=4), dict(height=0), dict(solid=[True, False, False]),
                      dict(through=True), dict(interacting=True)):
            rows = list(samples('movie'))
            rows[0]['mask'].update(value)
            self.assertTrue(review('movie', rows)['errors'])
        rows = list(samples('movie'))
        rows[0]['points'][0]['hit'] = 'body'
        self.assertEqual(review('movie', rows)['errors'], {'gesture': 1})

    def test_reject_replayed_response_missing_video_and_early_timeout(self):
        rows = list(samples('timeout'))
        rows.append(sample('video', 6750, False))
        self.assertIn('unexpected-sequence', review('timeout', rows)['errors'])
        rows = list(samples('blank'))
        self.assertIn('timeout-not-observed', review('timeout', rows)['errors'])
        self.assertIn('unexpected-sequence', review('interrupted', rows)['errors'])
        rows = list(samples('movie'))
        for row in rows:
            row['generation'] = 2
        self.assertIn('no-advancing-video', review('movie', rows)['errors'])

    def test_only_one_proven_pre_projection_sample_can_be_separated(self):
        rows = list(samples('movie'))
        a, b, c = rows[3:6]
        b.update(mask=a['mask'], projection=a['projection'], revisionBefore=a['revisionBefore'],
                 projected=a['projected'], changed=b['elapsed'] - 4)
        c.update(changed=b['changed'], projected=b['elapsed'] + 5)
        report = review('movie', rows)
        self.assertEqual(report['errors'], {})
        self.assertEqual(len(report['handoff']), 1)
        c.update(projected=b['elapsed'] - 2)
        self.assertIn('different-mask-video', review('movie', rows)['errors'])
        c.update(projected=b['elapsed'] + 5, mask=a['mask'], projection=a['projection'])
        self.assertIn('different-mask-video', review('movie', rows)['errors'])
        rows = list(samples('interrupted'))
        old, new = rows[12:14]
        new.update(mask=old['mask'], projection=old['projection'], projected=old['projected'])
        self.assertIn('different-mask-still', review('interrupted', rows)['errors'])

    def test_reduced_motion_is_observed_before_any_override(self):
        controls = [sample('still', t, False) for t in range(100, 700, 100)]
        for row in controls:
            row.update(reads=0, delivered=0, control=True)
            row['motion']['native'] = True
        dynamic = list(samples('movie'))
        for row in dynamic:
            row['motion'].update(native=True, opened=True)
        self.assertEqual(review('movie', controls+dynamic)['errors'], {})
        self.assertIn('reduced-control', review('movie', dynamic)['errors'])
        controls[-1]['reads'] = 1
        self.assertIn('reduced-control', review('movie', controls+dynamic)['errors'])
        dynamic[-1]['motion']['unchanged'] = False
        self.assertIn('preference', review('movie', controls+dynamic)['errors'])

    def test_bad_alpha_and_repeated_requests_are_not_success(self):
        rows = list(samples('movie'))
        rows[-1]['points'][1]['rgba'] = [1, 1, 1, 255]
        rows[0]['reads'] = 2
        errors = review('movie', rows)['errors']
        self.assertIn('unclassified-frame', errors)
        self.assertIn('environment', errors)
