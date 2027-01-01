"""Shared bounded, local-only loading for #762 and #780 trial manifests."""
import argparse
import json
from pathlib import Path
import re

from analyze import compare, read, unique_fields


BUTTONS = {"pointerdown", "pointerup", "pointercancel", "down", "up", "click", "release-action"}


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


def records(manifest, dimensions, optional=None):
    required = set(dimensions) | {"run", "pet", "lower"}
    optional = optional or {}
    with manifest.open("rb") as stream:
        data = stream.read(65537)
    if len(data) > 65536:
        raise ValueError("manifest exceeds 64 KiB")
    rows = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_fields)
    if not isinstance(rows, list) or not 1 <= len(rows) <= 128:
        raise ValueError("expected 1 to 128 trials")

    directory = manifest.parent.resolve()
    seen = set()
    for index, row in enumerate(rows, 1):
        if (not isinstance(row, dict) or not required <= row.keys() <= required | {"native"} | optional.keys()
                or not isinstance(row["run"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", row["run"])
                or type(row["scale"]) is not int or any(row[k] not in v for k, v in dimensions.items())
                or any(k in row and row[k] not in v for k, v in optional.items())):
            raise ValueError(f"invalid metadata in row {index}")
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
        yield index, row, pet, lower, report


def run_cli(description, summarize):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    try:
        result = summarize(args.manifest)
    except (OSError, ValueError, RecursionError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))
