"""Summarize local #762 and #783 click trials without merging clocks or inferring delivery."""
from collections import Counter

from analyze import DRAG_ROUTES
from trials import observation, records, run_cli


DIMENSIONS = {
    "input": ("physical", "automation"),
    "path": ("direct", "hover", "switch", "calibration"),
    "delivery": ("sent", "refused", "unknown"),
    "target": ("visible", "transparent"),
    "model": ("2d", "3d"),
    "side": ("left", "right"),
    "scale": (100, 150),
}


def classify(delivery, pet, lower):
    if delivery == "refused":
        return "refused" if pet == lower == "empty" else "conflict"
    if pet != "empty" and lower != "empty":
        return "both"
    if pet == lower == "empty":
        return "empty"
    if lower in ("click", "release", "up-only"):
        return "lower-" + lower
    return "pet-click" if pet == "click" else "incomplete"


def evidence(row, report, outcome):
    if outcome == "refused":
        return "refused"
    if outcome == "conflict":
        return "inconclusive"
    page = report["pet"]["counts"]
    if not (page["pointerdown"] or page["down"] or report["lower"]["counts"]["down"]):
        return "no-down"
    # A planned target or a sample taken before the press is not evidence
    # of the actual frame. Require an independent check of the target.
    if row["delivery"] != "sent" or row.get("verified") != row["target"] or report["mode"] != "button":
        return "inconclusive"
    if row["target"] == "transparent":
        return "transparent" if outcome == "lower-click" else "inconclusive"
    if row["path"] == "calibration":
        return "inconclusive"
    return {"pet-click": "upper", "lower-click": "lower"}.get(outcome, "inconclusive")


def summarize(manifest):
    trials, groups, review = [], {}, {}
    optional = {"verified": ("visible", "transparent", "unknown")}
    for index, row, pet, lower, report in records(manifest, DIMENSIONS, optional):
        if row["delivery"] == "refused" and row["input"] != "automation":
            raise ValueError(f"invalid click metadata in row {index}")
        if {*DRAG_ROUTES, "edge-restore", "contextmenu"}.intersection(report["pet"]["counts"]):
            raise ValueError(f"expected a click trial in row {index}")

        upper, bottom = observation(pet), observation(lower)
        outcome = classify(row["delivery"], upper, bottom)
        dimensions = {key: row[key] for key in DIMENSIONS}
        dimensions.update(mode=report["mode"], native="native" in report)
        result = evidence(row, report, outcome)
        trials.append(dict(dimensions, run=row["run"], pet=upper, lower=bottom, outcome=outcome,
                           verified=row.get("verified", "unknown"), evidence=result))
        condition = tuple((k, v) for k, v in dimensions.items() if k != "delivery")
        review.setdefault(condition, Counter())[result] += 1
        key = tuple(dimensions.items())
        groups.setdefault(key, Counter())[outcome] += 1

    rates = []
    for key, counts in review.items():
        eligible = counts["upper"] + counts["lower"]
        rates.append(dict(key, counts=counts, eligible=eligible,
                          lowerRate=counts["lower"] / eligible if eligible else None))
    return dict(trials=trials, review=rates, groups=[
        dict(key, total=sum(counts.values()), outcomes=counts) for key, counts in groups.items()
    ])


if __name__ == "__main__":
    run_cli(__doc__, summarize)
