"""Classify native snapshots, gesture picks and decoded pixels independently."""
from collections import Counter
from itertools import groupby

EXPECTED = {
    'movie': ['pending', 'video'],
    'timeout': ['pending', 'still'],
    'interrupted': ['pending', 'video', 'still'],
    'blank': ['pending', 'still'],
}
SOLID = {'pending': [False] * 3, 'video': [False, False, True], 'still': [True, False, False]}


def phase(row):
    if 'points' not in row:
        return 'unobserved'
    left, center, right = [p['rgba'] for p in row['points']]
    if center[3] >= 24:
        return 'opaque-center'
    if left[0] >= 200 and max(left[1:3]) < 60 and left[3] >= 220 and right[3] < 24:
        return 'pending' if row['placeholder'] else 'still'
    if right[2] >= 160 and right[0] < 70 and right[3] >= 220 and left[3] < 24:
        return 'video' if not row['placeholder'] else 'wrong-placeholder'
    return 'unknown-color'


def slim(row):
    return dict(dpr=row['dpr'], reads=row['reads'], bytes=row['bytes'], ms=row['elapsed'], held=row['held'],
                revisionBefore=row['revisionBefore'], delivered=row['delivered'],
                placeholder=row.get('placeholder'), fallback=row.get('fallback'),
                projection=row.get('projection'), notice=row.get('notice'),
                rgba=[p['rgba'] for p in row.get('points', [])],
                pick=[p['hit'] for p in row.get('points', [])], mask=row.get('mask'))


def aligned(name, row):
    mask = row.get('mask')
    return bool(mask and name in SOLID and row['projection'] == mask['solid'] == SOLID[name]
                and (mask['endpoints'] == 0) == (name == 'pending'))


def handoff(trace, index):
    # Only accept evidence of one unprojected sample immediately AFTER
    # a confirmed blank mask. Never excuse a stale positive hit, a pending
    # poster intercept, or a missing/wrong region after projection.
    if not 0 < index < len(trace) - 1:
        return
    before, prev = trace[index - 1]
    name, row = trace[index]
    after, following = trace[index + 1]
    if not (before == 'pending' and name in ('still', 'video') and name == after
            and aligned(before, prev) and aligned(after, following)
            and aligned('pending', row)
            and row['mask']['revision'] == prev['mask']['revision'] < following['mask']['revision']
            and row['changed'] == following['changed']
            and row['projected'] < row['changed'] <= row['elapsed'] <= following['projected']):
        return
    return dict(phase=name, changedMs=row['changed'], observedMs=row['elapsed'],
                projectedMs=following['projected'], nextObservedMs=following['elapsed'],
                before=row['mask']['revision'], after=following['mask']['revision'])


def review(case, rows):
    faults = Counter()
    initial = rows[0]['motion'] if rows else {}
    test_switch = initial.get('native') or initial.get('simulation')
    controls = [r for r in rows if r.get('control')]
    rows = [r for r in rows if not r.get('control')]
    baseline = dict(initial=initial, count=len(controls),
                    final=slim(controls[-1]) if controls else None)
    if test_switch:
        def natural(r):
            return (not r['reads'] and not r['delivered'] and not r['hidden']
                    and r['motion'] == initial and not initial['opened'] and initial['unchanged']
                    and phase(r) == 'still' and aligned('still', r)
                    and r['mask']['height'] == r['height'] and not r['mask']['through']
                    and not r['mask']['interacting'] and r['mask']['revision'] == r['revisionBefore']
                    and [p['hit'] for p in r['points']] == ['body', None, None])
        if len(controls) != 6 or not all(natural(r) for r in controls[-4:]):
            faults['reduced-control'] += 1
    elif controls:
        faults['unexpected-control'] += 1
    evidence = {}
    trace, last = [], -1
    rev = 0
    for row in rows:
        name = phase(row)
        elapsed = row['elapsed']
        motion = row['motion']
        if (not motion['unchanged'] or motion['native'] != initial['native']
                or motion['simulation'] != initial['simulation'] or motion['opened'] != test_switch):
            faults['preference'] += 1
        if elapsed < last:
            faults['backwards-clock'] += 1
        last = elapsed
        if (row['hidden'] or row['expired'] or row['reads'] != 1 or row['dpr'] != 1):
            faults['environment'] += 1
        if not row['held'] and not row['delivered']:
            continue  # real IPC request still pending
        if (row['held'], row['delivered']) not in ((True, 0), (False, 1)) or row['bytes'] <= 0:
            faults['delivery'] += 1
        trace.append((name, row))
        evidence.setdefault(name, slim(row))
        if name not in SOLID:
            faults['unclassified-frame'] += 1
            continue
        solid = SOLID[name]
        if [p['hit'] for p in row['points']] != ['body' if bit else None for bit in solid]:
            faults['gesture'] += 1
        if row['phase'] != name or row['fallback'] != (name != 'video'):
            faults['wrong-media'] += 1
        if row['held'] and name != 'pending' and not (
                case == 'timeout' and name == 'still' and elapsed >= 4600):
            faults['early-transition'] += 1
        if any(not (0 <= p['x'] < row['width'] and 0 <= p['y'] < row['height'])
               for p in row['points']):
            faults['offscreen'] += 1
        mask = row['mask']
        if (mask['through'] or mask['interacting'] or mask['height'] != row['height']
                or not mask['revision'] or not rev <= row['revisionBefore'] <= mask['revision']):
            faults['invalid-mask'] += 1
        rev = mask['revision']
    stages, transitions = [], []
    for index, (name, row) in enumerate(trace):
        if name not in SOLID or aligned(name, row):
            continue
        pending = handoff(trace, index)
        if pending:
            transitions.append(pending)
        else:
            faults['different-mask-' + name] += 1
    for name, group in groupby(trace, key=lambda pair: pair[0]):
        part = [row for _, row in group]
        first, final = part[0], part[-1]
        paints = len({row.get('generation') for row in part if row.get('generation') is not None})
        stable = [row for row in part if aligned(name, row)
                  and row['revisionBefore'] == row['mask']['revision']]
        stages.append(dict(phase=name, count=len(part), stable=len(stable), firstMs=first['elapsed'],
                           lastMs=final['elapsed'], paints=paints,
                           verifiedMask=stable[0]['mask'] if stable else None))
        if len(stable) < 3 or stable[-1]['elapsed'] - stable[0]['elapsed'] < 150:
            faults['too-few-samples'] += 1
        if name == 'video' and paints < 2:
            faults['no-advancing-video'] += 1
    if [s['phase'] for s in stages] != EXPECTED[case]:
        faults['unexpected-sequence'] += 1
    if sum(name == 'pending' and row['held'] for name, row in trace) < 3:
        faults['missing-pending'] += 1
    if case == 'timeout' and not any(name == 'still' and row['held'] for name, row in trace):
        faults['timeout-not-observed'] += 1
    if not rows or rows[-1]['delivered'] != 1:
        faults['no-response'] += 1
    timeline = rows[-1].get('timeline', []) if rows else []
    phases = [name for name, _ in timeline if name != 'projection']
    if phases != EXPECTED[case]:
        faults['unexpected-publish-events'] += 1
    if len(timeline) >= 16:
        faults['truncated-timeline'] += 1
    if rows and not trace:
        baseline['unavailable'] = slim(rows[-1])
    return dict(samples=len(rows), preference=baseline, stages=stages, errors=dict(faults), first=evidence,
                handoff=transitions, timeline=timeline)
