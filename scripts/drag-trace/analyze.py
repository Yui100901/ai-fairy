"""Compare one #754, #759, #762 or #780 trial. Never interleave events from separate clocks."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re


PASS = {"pass-on", "pass-off", "pass-error"}
ROUTE = {"route-sample", "route-held", "route-stale"}
ORIGINS = {"observer", "poll", "web", "apply", "through", "interaction", "empty"}
REPLIES = {"confirm-yes", "confirm-no", "confirm-unknown"}
DRAG_ROUTES = {"drag": "system", "grip": "grip", "x11": "x11"}
KINDS = {
    "pet": {"pointerdown", "pointerup", "pointercancel", "capture", "lost",
            "down", "up", "click", "contextmenu", "move", "focus", "blur",
            "confirm", "lock", "unlock", "edge-restore", "move-unavailable",
            "lock-ok", "lock-error", "drag-ok", "drag-error"} | REPLIES | DRAG_ROUTES.keys(),
    "lower": {"down", "up", "click", "release-action", "move", "focus", "blur", "enter", "leave"},
    "native": {"lock", "unlock", "move", "drag"} | PASS | ROUTE,
}


def number(value):
    return type(value) is int and 0 <= value < 2**53


def valid_event(event, source, allowed):
    if not isinstance(event, dict):
        return False
    kind = event.get("kind")
    if not isinstance(kind, str) or kind not in allowed:
        return False
    base = {"seq", "kind", "ms"}
    if event.keys() == base:
        return kind not in ROUTE  # Legacy pass events have no routing details.
    return (source == "native" and kind in PASS | ROUTE
            and event.keys() == base | {"origin", "revision", "hit"}
            and type(event["revision"]) is int and 0 <= event["revision"] < 2**64
            and isinstance(event["origin"], str) and event["origin"] in ORIGINS
            and event["hit"] in ("solid", "hole", "unknown"))


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate JSON field")
    return fields


def read(path, source):
    # Bound the read even if the file changes size. Accept Windows UTF-8 BOM.
    with path.open("rb") as stream:
        data = stream.read(512 * 1024 + 1)
    if len(data) > 512 * 1024:
        raise ValueError("trace too large")
    log = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_fields)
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
        if (not valid_event(event, source, allowed)
                or not number(event["seq"]) or event["seq"] != seq
                or not number(event["ms"]) or event["ms"] < previous):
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


def capture_loss(events, counts):
    # Loss normally follows pointerup. Missing up is an observation, not proof
    # of a release or a failed drag. Do not join separate gestures.
    if (counts["pointerdown"] == counts["capture"] == counts["lost"] == 1
            and counts["pointerup"] <= 1 and not counts["pointercancel"]):
        seq = {e["kind"]: e["seq"] for e in events}
        if seq["pointerdown"] < seq["capture"] < seq["lost"]:
            if not counts["pointerup"]:
                return "without-up"
            if seq["pointerup"] > seq["capture"]:
                return "before-up" if seq["lost"] < seq["pointerup"] else "after-up"
    return None


def confirmation(events, counts):
    replies = [e for e in events if e["kind"] in REPLIES]
    if (len(replies) == 1 and counts["confirm"] == 1 and sum(counts[kind] for kind in DRAG_ROUTES) == 1
            and counts["lock"] <= 1 and counts["unlock"] <= 1):
        seq = {e["kind"]: e["seq"] for e in events}
        request = next(seq[kind] for kind in DRAG_ROUTES if kind in seq)
        if (request < seq["confirm"] < replies[0]["seq"]
                and replies[0]["seq"] < seq.get("unlock", len(events) + 1)):
            return replies[0]["kind"]
    return None


def routing(events):
    # The native stream covers the whole window lifetime. Keep every lock
    # separate, in callback order even when timestamps tie. No cross-clock join.
    locks = []
    previous = pending = first_solid = None
    for event in events:
        kind = event["kind"]
        if kind == "lock":
            pending = dict(seq=event["seq"], ms=event["ms"], before=previous, after=None)
            locks.append(pending)
        elif kind in PASS:
            if pending is not None:
                pending["after"] = event
                pending = None
            previous = event
        elif kind == "route-sample" and event["hit"] == "solid" and first_solid is None:
            first_solid = event
    return dict(locks=locks, firstSolid=first_solid)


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
        if source == "native":
            report.update(routing(events))
        if source == "lower":
            buttons = [e["kind"] for e in events if e["kind"] in {"down", "up", "click", "release-action"}]
            report["onlyUp"] = buttons in (["up"], ["up", "release-action"])
        if source == "pet":
            report["captureLoss"] = capture_loss(events, counts)
            report["confirmation"] = confirmation(events, counts)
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
    parser.add_argument("--case", required=True, choices=("fast", "held", "free", "restore", "transparent", "direct", "hover", "switch", "calibration"))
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
