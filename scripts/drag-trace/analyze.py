"""Compare one #754 trial. Never interleave events from separate clocks."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re


KINDS = {
    "pet": {"pointerdown", "pointerup", "pointercancel", "capture", "lost",
            "down", "up", "click", "contextmenu", "move", "focus", "blur",
            "drag", "grip", "confirm", "lock", "unlock", "edge-restore", "move-unavailable"},
    "lower": {"down", "up", "click", "release-action", "move", "focus", "blur", "enter", "leave"},
    "native": {"pass-on", "pass-off", "pass-error", "lock", "unlock", "move", "drag"},
}


def number(value):
    return type(value) is int and 0 <= value < 2**53


def read(path, source):
    # Bound the read even if the file changes size. Accept Windows UTF-8 BOM.
    with path.open("rb") as stream:
        data = stream.read(512 * 1024 + 1)
    if len(data) > 512 * 1024:
        raise ValueError("trace too large")
    log = json.loads(data.decode("utf-8-sig"))
    fields = {"schema", "source", "run", "startedAt", "events", "dropped"}
    if source == "lower":
        fields.add("mode")
    if (not isinstance(log, dict) or log.keys() != fields
            or log["source"] != source or not number(log["schema"]) or log["schema"] != 1
            or not isinstance(log["run"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", log["run"])
            or not number(log["startedAt"]) or not number(log["dropped"])
            or not isinstance(log["events"], list) or len(log["events"]) > 2048):
        raise ValueError(f"invalid {source} trace")
    if log["dropped"]:
        raise ValueError(f"incomplete {source} trace, repeat with a shorter run")
    allowed = KINDS[source]
    if source == "lower":
        if log["mode"] not in ("button", "release"):
            raise ValueError("invalid control")
        allowed = allowed - {"click" if log["mode"] == "release" else "release-action"}
    previous = 0
    for seq, event in enumerate(log["events"], 1):
        if (not isinstance(event, dict) or event.keys() != {"seq", "kind", "ms"}
                or not number(event["seq"]) or event["seq"] != seq
                or not number(event["ms"]) or event["ms"] < previous
                or not isinstance(event["kind"], str) or event["kind"] not in allowed):
            raise ValueError(f"invalid {source} event at sequence {seq}")
        previous = event["ms"]
    return log


def mouse(events):
    # Pair only the local mouse stream. A pointerup is not a second mouseup.
    held = None
    pairs, unpaired_down, unpaired_up = [], [], []
    for event in events:
        if event["kind"] == "down":
            if held:
                unpaired_down.append(held["seq"])
            held = event
        elif event["kind"] == "up":
            if held:
                pairs.append(dict(down=held["seq"], up=event["seq"], ms=event["ms"] - held["ms"]))
                held = None
            else:
                unpaired_up.append(event["seq"])
    if held:
        unpaired_down.append(held["seq"])
    return dict(pairs=pairs, unpairedDown=unpaired_down, unpairedUp=unpaired_up)


def compare(pet, lower, native=None):
    reports = {"run": pet["run"], "mode": lower["mode"]}
    for log in (pet, lower, native):
        if log is None:
            continue
        if log["run"] != pet["run"]:
            raise ValueError("different trial IDs")
        events = log["events"]
        source = log["source"]
        counts = Counter(e["kind"] for e in events)
        report = {"counts": counts}
        if source != "native":
            report["mouse"] = mouse(events)
        if source == "pet":
            # Use only the WebView's own callbacks for an unambiguous gesture.
            report["dragAfterPointerUp"] = report["firstMoveAfterPointerUp"] = None
            if counts["pointerup"] == counts["pointerdown"] == 1 and not counts["pointercancel"]:
                seq = {e["kind"]: e["seq"] for e in events}
                start, end = seq["pointerdown"], seq["pointerup"]
                if start < end:
                    if counts["drag"] == 1 and seq["drag"] > start:
                        report["dragAfterPointerUp"] = seq["drag"] > end
                    move = next((e["seq"] for e in events if e["kind"] == "move" and e["seq"] > start), None)
                    if move and not counts["move-unavailable"]:
                        report["firstMoveAfterPointerUp"] = move > end
        reports[source] = report
    return reports


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, choices=("physical", "automation"))
    parser.add_argument("--case", required=True, choices=("fast", "held", "free", "restore", "transparent"))
    parser.add_argument("pet", type=Path)
    parser.add_argument("lower", type=Path)
    parser.add_argument("native", type=Path, nargs="?")
    args = parser.parse_args()
    try:
        result = compare(read(args.pet, "pet"), read(args.lower, "lower"),
                         read(args.native, "native") if args.native else None)
    except (OSError, ValueError, RecursionError) as error:
        parser.error(str(error))
    print(json.dumps(dict(input=args.input, case=args.case, **result), indent=2))


if __name__ == "__main__":
    main()
