"""Bounded physical samples from one synthetic foreground test pair."""
from statistics import median_low
import time
from desktop import belongs
from guard import Blocked, need


def shade(rgb):
    red, green, blue = rgb
    if red > 125 and red - max(blue, green) > 70:
        return 'red'
    if blue > 125 and blue - max(red, green) > 70:
        return 'blue'
    return 'other'


def midpoint(values):
    return tuple(median_low([p[i] for p in values]) for i in (0, 1))


def targets(desktop, backdrop):
    """Identify opposite colors on the current composite, with nearby clear points."""
    desktop.eligible()
    rect = desktop.rect('pet')
    l, t, r, b = rect
    need(130 <= r-l <= 300 and 150 <= b-t <= 340, 'unexpected-pet-bounds')
    step = max(7, (r-l) // 18)
    clusters = {'red': [], 'blue': []}
    for y in range(t+step, b-step, step):
        for x in range(l+step, r-step, step):
            tone = shade(desktop.color((x, y)))
            if tone in clusters:
                clusters[tone].append((x, y))
    need(all(len(v) >= 4 for v in clusters.values()), 'missing-red-blue-controls')
    ears = sorted((midpoint(v), k) for k, v in clusters.items())
    need(ears[1][0][0] - ears[0][0][0] > 20, 'overlapping-targets')
    output = {}
    for ((p, tone), side, direction) in zip(ears, ('left', 'right'), (-1, 1)):
        x, y = p
        need(shade(desktop.color(p)) == tone, 'unstable-color')
        # Walk from the solid interior towards the outer border, and require a
        # measured extent of empty background beyond it. Never extrapolate a click.
        last = x
        for nx in range(x, l if direction < 0 else r, direction):
            if shade(desktop.color((nx, y))) == tone:
                last = nx
            if abs(nx-last) >= 4:
                break
        gap = (last + direction * 5, y)
        need(belongs(gap, rect, 1) and desktop.color(gap) == backdrop, 'no-clear-gap')
        output[side] = p, tone, gap
    need(rect == desktop.rect('pet'), 'pet-moved-during-sample')
    return output


def wait_position(desktop, point):
    end = time.perf_counter() + .12
    while desktop.position() != point:
        need(time.perf_counter() < end, 'physical-calibration-failed')
        time.sleep(.002)


def wait_until(start, seconds):
    remaining = start + seconds - time.perf_counter()
    if remaining > 0:
        time.sleep(remaining)


def perform(d, trial, out, backdrop, lower_point):
    """One attempted action. A partially observed trial stays in the log."""
    began = time.monotonic()
    calibration = trial['path'] == 'calibration'
    drag = 'case' in trial
    solid = trial['target'] == 'visible'
    target = lower_point
    tone = 'other'
    if not calibration:
        end = time.monotonic()+7
        while True:
            try:
                pair = targets(d, backdrop)
                break
            except Blocked as e:
                if str(e) not in ('missing-red-blue-controls', 'no-clear-gap',
                                  'unstable-color') or time.monotonic() > end:
                    raise
                time.sleep(.2)
        side = trial['side']
        point, tone, gap = pair[side]
        target = point if solid else gap
        if trial['path'] == 'switch':
            initial, initial_tone, _ = pair['right' if side == 'left' else 'left']
        elif trial['path'] == 'hover' or drag:
            initial, initial_tone = target, tone
        else:
            initial, initial_tone = (gap, 'other') if solid else (point, tone)
        d.move(initial)
        wait_position(d, initial)
        time.sleep(.4)
        expected = 'lower' if initial_tone == 'other' else 'pet'
        need(d.owner(initial) == expected, 'initial-route-unsettled')
        need(d.color(initial) == backdrop if initial_tone == 'other'
             else shade(d.color(initial)) == initial_tone, 'wrong-start-pixel')
        out.update(origin=expected, color=tone)
        before = d.rect('pet')
    else:
        d.move(target)
        wait_position(d, target)
        time.sleep(.15)
    def pixel():
        actual = d.color(target)
        return shade(actual) == tone if solid else actual == backdrop

    need(pixel(), 'unverified-before-press')
    if drag:
        goal = (target[0]+96, target[1])
        need(d.owner(goal) in ('lower', 'pet'), 'non-test-destination')
    out['_point'] = target
    out['targetMs'] = round((time.monotonic()-began)*1000)
    start = time.perf_counter()
    try:
        out['before'] = d.move(target, press=True, record=out)
        out['delivery'] = 'sent'
        wait_position(d, target)
        while d.key(1) >= 0 and time.perf_counter() - start < .015:
            time.sleep(.001)
        d.eligible()
        out['during'] = d.owner(target)
        out['heldForeground'] = out.get('lastForeground')
        # A single DWM read took 32-78 ms on the hosted desktop. Keep
        # the held color for click classification only. On a drag it could
        # outlast all three scheduled moves before the first was sent.
        if not drag:
            out['heldPixel'] = pixel()
        out['pressReadMs'] = round((time.perf_counter()-start)*1000, 2)
        if drag:
            fast = trial['case'] == 'fast'
            out['movesMs'] = []
            for offset, due in [(18, .005), (54, .012), (96, .019)]:
                wait_until(start, due if fast else due * 19)
                d.move((target[0]+offset, target[1]))
                out['movesMs'].append(round((time.perf_counter()-start)*1000, 2))
            wait_position(d, goal)
            wait_until(start, .033 if fast else .53)
            during = d.rect('pet')
        else:
            wait_until(start, .029)
        d.eligible()
        d.owner(d.position())
    finally:
        d.release()
        out['sendToUpMs'] = round((time.perf_counter()-start)*1000, 2)
    if drag:
        positions = [during]
        for delay in (.08, .47, 1.25):
            wait_until(start, out['sendToUpMs']/1000+delay)
            positions.append(d.rect('pet'))
        delta = [[r[0]-before[0], r[1]-before[1]] for r in positions]
        out['displacement'] = delta
        if positions[-1] == positions[-2]:
            out['movement'] = 'stationary' if positions[-1] == before else 'moved'
        else:
            out['movement'] = 'unknown'
        # No second press. Check whether this same window follows an unheld move.
        tail = (goal[0]-30, goal[1]+25)
        d.move(tail)
        wait_position(d, tail)
        time.sleep(.35)
        out['movedAfterRelease'] = d.rect('pet') != positions[-1]
    else:
        out['after'] = d.owner(target)
        out['afterPixel'] = pixel()
        same = calibration or d.rect('pet') == before
        if same and out['heldPixel'] and out['afterPixel'] and d.position() == target:
            out['verified'] = trial['target']
        time.sleep(.35)
