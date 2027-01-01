"""Summarize local #762 click trials without merging clocks or inferring delivery."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re

from analyze import compare, read


DIMENSIONS = {
    "input": ("physical", "automation"),
    "path": ("direct", "hover", "calibration"),
    "delivery": ("sent", "refused", "unknown"),
    "target": ("visible", "transparent"),
    "model": ("2d", "3d"),
    "side": ("left", "right"),
    "scale": (100, 150),
}
REQUIRED = set(DIMENSIONS) | {"run", "pet", "lower"}
BUTTONS = {"pointerdown", "pointerup", "pointercancel", "down", "up", "click", "release-action"}


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate manifest field")
    return fields


def load(directory, row, source):
    name = row[source]
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}\.json", name):
        raise ValueError("use local trace filenames")
    path = directory / name
    if path.is_symlink() or not path.is_file() or path.resolve().parent != directory:
        raise ValueError("expected a regular trace beside the manifest")
    return read(path, source)


def observation(log):
    # Retain source-local order even when several events have the same timestamp.
    keys = [e["kind"] for e in log["events"] if e["kind"] in BUTTONS]
    if not keys:
        return "empty"
    if keys in (["down", "up", "click"], ["pointerdown", "down", "pointerup", "up", "click"]):
        return "click"
    if keys == ["down", "up", "release-action"]:
        return "release"
    if keys in (["up"], ["up", "release-action"]):
        return "up-only"
    return "incomplete"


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
    with manifest.open("rb") as stream:
        data = stream.read(65537)
    if len(data) > 65536:
        raise ValueError("manifest exceeds 64 KiB")
    rows = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_fields)
    if not isinstance(rows, list) or not 1 <= len(rows) <= 128:
        raise ValueError("expected 1 to 128 trials")

    directory = manifest.parent.resolve()
    seen, trials, groups = set(), [], {}
    for index, row in enumerate(rows, 1):
        if (not isinstance(row, dict) or row.keys() not in (REQUIRED, REQUIRED | {"native"})
                or not isinstance(row["run"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", row["run"])
                or type(row["scale"]) is not int or any(row[k] not in v for k, v in DIMENSIONS.items())
                or (row["delivery"] == "refused" and row["input"] != "automation")):
            raise ValueError(f"invalid click metadata in row {index}")
        run = row["run"]
        if run in seen:
            raise ValueError(f"duplicate run in row {index}")
        seen.add(run)
        pet = load(directory, row, "pet")
        lower = load(directory, row, "lower")
        native = load(directory, row, "native") if "native" in row else None
        report = compare(pet, lower, native)
        if report["run"] != run:
            raise ValueError(f"wrong trace ID in row {index}")
        if {"drag", "grip", "edge-restore", "contextmenu"}.intersection(report["pet"]["counts"]):
            raise ValueError(f"expected a click trial in row {index}")

        upper, bottom = observation(pet), observation(lower)
        outcome = classify(row["delivery"], upper, bottom)
        dimensions = {key: row[key] for key in DIMENSIONS}
        dimensions.update(mode=report["mode"], native=native is not None)
        trials.append(dict(dimensions, run=run, pet=upper, lower=bottom, outcome=outcome))
        key = tuple(dimensions.items())
        groups.setdefault(key, Counter())[outcome] += 1

    return dict(trials=trials, groups=[
        dict(key, total=sum(counts.values()), outcomes=counts) for key, counts in groups.items()
    ])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    try:
        result = summarize(args.manifest)
    except (OSError, ValueError, RecursionError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
