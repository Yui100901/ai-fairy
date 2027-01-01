"""Compare #780 and #759 drag trials using independently observed displacement."""
from collections import Counter

from analyze import DRAG_ROUTES
from trials import observation, records, run_cli


DIMENSIONS = {
    "input": ("physical", "automation"),
    "case": ("fast", "held", "free"),
    "side": ("left", "right", "free"),
    "scale": (100, 150),
    "movement": ("moved", "stationary", "unknown"),
}


def intervals(events, page):
    # Only the page clock is relevant. In particular do not substitute a
    # lower-window up or a native movement when a page callback is missing.
    down = next(e for e in events if e["kind"] == "pointerdown")
    later = events[down["seq"]:]

    def elapsed(*kinds):
        return next((e["ms"] - down["ms"] for e in later if e["kind"] in kinds), None)

    return dict(request=elapsed(*DRAG_ROUTES), pointerUp=elapsed("pointerup"),
                firstMove=None if page["counts"]["move-unavailable"] else elapsed("move"),
                lost=elapsed("lost") if page["captureLoss"] is not None else None)


def summarize(manifest):
    trials, groups, excluded = [], {}, []
    optional = {"delivery": ("sent", "refused", "unknown")}
    for index, row, pet, lower, report in records(manifest, DIMENSIONS, optional):
        page = report["pet"]
        counts = page["counts"]
        refused = row.get("delivery") == "refused"
        if ((row["case"] == "free" and row["side"] != "free")
                or (refused and row["input"] != "automation")):
            raise ValueError(f"invalid drag metadata in row {index}")
        if refused or not counts["pointerdown"]:
            if refused:
                reason = "refused" if observation(pet) == observation(lower) == "empty" else "conflict"
            else:
                reason = "unmatched-down" if counts["down"] or report["lower"]["counts"]["down"] else "no-down"
            excluded.append(dict(run=row["run"], input=row["input"], reason=reason,
                                 delivery=row.get("delivery", "unknown"), lower=observation(lower)))
            continue
        if (counts["pointerdown"] != 1 or counts["pointerup"] > 1
                or sum(counts[kind] for kind in DRAG_ROUTES) != 1 or counts["pointercancel"]
                or counts["edge-restore"] or counts["contextmenu"]):
            raise ValueError(f"expected one uncancelled drag in row {index}")
        timing = intervals(pet["events"], page)
        if timing["request"] is None or (counts["pointerup"] and timing["pointerUp"] is None):
            raise ValueError(f"invalid drag order in row {index}")

        dimensions = {key: row[key] for key in DIMENSIONS}
        route = next(value for kind, value in DRAG_ROUTES.items() if counts[kind])
        dimensions.update(mode=report["mode"], route=route,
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
    return dict(trials=trials, groups=list(groups.values()), excluded=excluded)


if __name__ == "__main__":
    run_cli(__doc__, summarize)
