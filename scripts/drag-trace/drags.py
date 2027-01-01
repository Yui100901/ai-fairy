"""Compare #780 and #759 drag trials using independently observed displacement."""
from collections import Counter

from trials import observation, records, run_cli


DIMENSIONS = {
    "input": ("physical", "automation"),
    "case": ("fast", "held", "free"),
    "side": ("left", "right", "free"),
    "scale": (100, 150),
    "movement": ("moved", "stationary", "unknown"),
}


def intervals(events, counts):
    # Only the page clock is relevant. In particular do not substitute a
    # lower-window up or a native movement when a page callback is missing.
    down = next(e for e in events if e["kind"] == "pointerdown")
    later = events[down["seq"]:]

    def elapsed(*kinds):
        return next((e["ms"] - down["ms"] for e in later if e["kind"] in kinds), None)

    return dict(request=elapsed("drag", "grip"), pointerUp=elapsed("pointerup"),
                firstMove=None if counts["move-unavailable"] else elapsed("move"))


def summarize(manifest):
    trials, groups = [], {}
    for index, row, pet, lower, report in records(manifest, DIMENSIONS):
        page = report["pet"]
        counts = page["counts"]
        if ((row["case"] == "free") != (row["side"] == "free")
                or counts["pointerdown"] != 1 or counts["pointerup"] > 1
                or counts["drag"] + counts["grip"] != 1 or counts["pointercancel"]
                or counts["edge-restore"] or counts["contextmenu"]):
            raise ValueError(f"expected one uncancelled drag in row {index}")
        timing = intervals(pet["events"], counts)
        if timing["request"] is None or (counts["pointerup"] and timing["pointerUp"] is None):
            raise ValueError(f"invalid drag order in row {index}")

        dimensions = {key: row[key] for key in DIMENSIONS}
        dimensions.update(mode=report["mode"], route="system" if counts["drag"] else "grip",
                          native="native" in report)
        locks = report.get("native", {}).get("locks", [])
        actions = report["lower"]["counts"]["release-action"]
        outcome = observation(lower)
        trials.append(dict(dimensions, run=row["run"], lower=outcome, releaseActions=actions,
                           captureLoss=page["captureLoss"], confirmation=page["confirmation"],
                           fromDownMs=timing, firstMoveAfterPointerUp=page["firstMoveAfterPointerUp"],
                           nativeLocks=len(locks) if "native" in report else None,
                           beforeLastLock=locks[-1]["before"] if locks else None))

        key = tuple(dimensions.items())
        group = groups.setdefault(key, dict(dimensions, total=0, lower=Counter(), releaseActions=0,
                                            upOnlyActions=0))
        group["total"] += 1
        group["lower"][outcome] += 1
        group["releaseActions"] += actions
        if outcome == "up-only":
            group["upOnlyActions"] += actions
    return dict(trials=trials, groups=list(groups.values()))


if __name__ == "__main__":
    run_cli(__doc__, summarize)
