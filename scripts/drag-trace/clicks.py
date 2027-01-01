"""Summarize local #762 click trials without merging clocks or inferring delivery."""
from collections import Counter

from trials import observation, records, run_cli


DIMENSIONS = {
    "input": ("physical", "automation"),
    "path": ("direct", "hover", "calibration"),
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


def summarize(manifest):
    trials, groups = [], {}
    for index, row, pet, lower, report in records(manifest, DIMENSIONS):
        if row["delivery"] == "refused" and row["input"] != "automation":
            raise ValueError(f"invalid click metadata in row {index}")
        if {"drag", "grip", "edge-restore", "contextmenu"}.intersection(report["pet"]["counts"]):
            raise ValueError(f"expected a click trial in row {index}")

        upper, bottom = observation(pet), observation(lower)
        outcome = classify(row["delivery"], upper, bottom)
        dimensions = {key: row[key] for key in DIMENSIONS}
        dimensions.update(mode=report["mode"], native="native" in report)
        trials.append(dict(dimensions, run=row["run"], pet=upper, lower=bottom, outcome=outcome))
        key = tuple(dimensions.items())
        groups.setdefault(key, Counter())[outcome] += 1

    return dict(trials=trials, groups=[
        dict(key, total=sum(counts.values()), outcomes=counts) for key, counts in groups.items()
    ])


if __name__ == "__main__":
    run_cli(__doc__, summarize)
