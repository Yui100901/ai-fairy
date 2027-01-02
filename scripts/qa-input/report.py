"""Keep whole-gesture evidence and trace source clocks independent."""
from collections import Counter
import json
from pathlib import Path
import sys
from guard import need

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'drag-trace'))
from analyze import read, compare
from trials import observation
import clicks
import drags


def plan():
    for mode in ('button', 'release'):
        yield dict(mode=mode, path='calibration', target='transparent')
    for model in ('2d', '3d'):
        for path, target in [('direct', 'transparent'), ('hover', 'visible'),
                             ('direct', 'visible'), ('switch', 'visible')]:
            for side in ('left', 'right'):
                yield dict(mode='button', model=model, side=side, path=path, target=target)
        for mode in ('button', 'release'):
            for case in ('held', 'fast', 'fast'):
                yield dict(mode=mode, model=model, side='left', path='drag',
                           case=case, target='visible')


def near(points, target, count):
    return (target is not None and len(points) == count
            and all(abs(x-target[0]) <= 2 and abs(y-target[1]) <= 2 for x, y in points))


def result(folder, trial, row):
    row['traceStage'] = 'lower'
    lower = read(folder / 'lower.json', 'lower')
    need(lower['run'] == row['run'] and lower['mode'] == trial['mode'], 'lower-not-owned')
    row['lower'] = observation(lower)
    row['lowerButtons'] = [e['kind'] for e in lower['events']
                           if e['kind'] in ('down', 'up', 'click', 'release-action')]
    row['traceStage'] = 'coordinates'
    pts = json.loads((folder / 'points.json').read_text())
    if trial['path'] == 'calibration':
        need(near(pts, row.get('_point'), 2), 'control-coordinate-mismatch')
        expected = 'click' if trial['mode'] == 'button' else 'release'
        need(row['delivery'] == 'sent' and row['lower'] == expected
             and row['during'] == 'lower', 'control-did-not-calibrate')
        row.pop('traceStage')
        return
    native_file = 'fairy-drag-' + row['run'] + '.json'
    row['traceStage'] = 'pet'
    try:
        pet = read(folder / 'pet.json', 'pet')
    except ValueError:
        # Only type metadata, no timestamps or arbitrary keys. In particular
        # never coerce a float into an integer to qualify a failing trace.
        path = folder / 'pet.json'
        if path.stat().st_size < 512 * 1024:
            data = json.loads(path.read_bytes())
            if isinstance(data, dict):
                row['petTypes'] = {key:type(data.get(key)).__name__
                                   for key in ('schema','startedAt','events','dropped')}
        raise
    row['pet'] = observation(pet)
    row['pageEvents'] = [[e['kind'], e['ms']] for e in pet['events'][:36]]
    row['traceStage'] = 'native'
    native = read(folder / native_file, 'native')
    row['traceStage'] = 'compare'
    report = compare(pet, lower, native)
    row['traceStage'] = 'page'
    facts = json.loads((folder / 'observed.json').read_text(encoding='utf-8'))
    need(not facts['untrusted'] and facts['down'] == report['pet']['counts']['pointerdown']
         and facts['click'] == report['pet']['counts']['click'], 'inconsistent-page-trace')
    if trial['path'] != 'drag':
        received = (near(facts['points'], row.get('_point'), 3) and not pts
                    or near(pts, row.get('_point'), 2) and not facts['points'])
        row['coordinatesMatch'] = received
        if not received:
            row['verified'] = 'unknown'
    row['landed'] = facts['landed']
    entries = native['events']
    row['nativeTail'] = [[e['kind'], e['ms'], e.get('origin'), e.get('revision'),
                          e.get('hit')] for e in entries[-24:]]
    row['nativeCount'] = len(entries)
    row.pop('traceStage')
    if 'reason' in row:
        row['excluded'] = row['reason']
        return
    # Only the original bounded analyzers decide eligibility. No reclassification
    # from motor timing, raw SendInput counts, window styles or native hints.
    item = dict(run=row['run'], input='automation', scale=row['scale'],
                delivery=row['delivery'], pet='pet.json', lower='lower.json', native=native_file)
    if trial['path'] == 'drag':
        item.update(case=trial['case'], side='free', movement=row.get('movement', 'unknown'))
    else:
        item.update(path=trial['path'], model=trial['model'], target=trial['target'],
                    verified=row.get('verified', 'unknown'), side=trial['side'])
    row['traceStage'] = 'analyzer'
    path = folder / 'trial.json'
    path.write_text(json.dumps([item]), encoding='utf-8')
    if trial['path'] == 'drag':
        group = drags.summarize(path)
        if group['excluded']:
            row['excluded'] = group['excluded'][0]['reason']
        else:
            data = group['trials'][0]
            row['drag'] = {k: data[k] for k in ('route', 'captureLoss', 'confirmation',
                           'fromDownMs', 'nativeLocks', 'beforeLastLock', 'releaseActions')}
    else:
        info = clicks.summarize(path)['trials'][0]
        row.update(outcome=info['outcome'], evidence=info['evidence'])
    row.pop('traceStage')


def summary(rows):
    seen = Counter(r.get('evidence', 'inconclusive') for r in rows
                   if r['path'] not in ('drag', 'calibration'))
    eligible = seen['upper'] + seen['lower']
    groups = {}
    for entry in rows:
        if entry['path'] in ('drag', 'calibration'):
            continue
        key = (entry['model'], entry.get('scale'), entry['path'], entry['side'], entry['target'])
        groups.setdefault(key, Counter())[entry.get('evidence', 'inconclusive')] += 1
    rates = []
    for key, counts in groups.items():
        authorized = counts['upper'] + counts['lower']
        rates.append(dict(model=key[0], scale=key[1], path=key[2], side=key[3], target=key[4],
                          counts=counts, eligible=authorized,
                          lowerRate=counts['lower']/authorized if authorized else None))
    moving = Counter((r['model'], r['case'], r.get('movement', 'unknown'), r['mode'],
                      r.get('lower', 'unknown'))
                     for r in rows if r.get('drag'))
    return dict(attempts=len(rows), controls=sum(r['path']=='calibration' for r in rows),
                sent=sum(r['delivery']=='sent' for r in rows),
                refused=sum(r['delivery']=='refused' for r in rows),
                unknown=sum(r['delivery']=='unknown' for r in rows),
                incomplete=sum('reason' in r for r in rows),
                observedClicks=dict(seen), eligible=eligible, review=rates,
                lowerRate=seen['lower']/eligible if eligible else None,
                dragCounts=[[*k, n] for k, n in sorted(moving.items())])
