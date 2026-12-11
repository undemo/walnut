"""Summarize CLOCK_MONOTONIC traces emitted by leaf-bench, in milliseconds."""
import json
import statistics
import sys


def stages(trace):
    events = {event[0]: event for event in trace}
    located, restored = events["leaf-rollback"][1:3]
    start = events["received"][1]
    renders = [event for event in trace if event[0] == "leaf-render"]
    shipouts = [event for event in trace if event[0] == "leaf-shipout"]
    for path in ("visible", "frame"):
        if path not in events:
            continue
        end = events[path][1]
        work = [event for event in renders if event[5] <= end]
        if path == "visible" and "leaf-pixels" in events:
            work = [events["leaf-pixels"]]
        draw = [sum(e[i + 1] - e[i] for e in work) for i in (2, 3, 4)]
        dispatch = 0
        if path == "visible" and work:
            last = work[-1]
            drawing = last[2]
            ready = next((e[2] for e in reversed(shipouts)
                          if e[1] == last[1] and e[2] <= drawing), drawing)
            dispatch = drawing - ready
            until = ready
        elif path == "visible":
            until = max((e[2] for e in shipouts if e[2] <= end), default=end)
        else:
            until = events["leaf-terminated"][1]
        # Rendering can interrupt forward typesetting before the terminal event.
        advance = until - restored - sum(e[5] - e[2] for e in work if e[5] <= until)
        spent = [located - start, restored - located, advance, dispatch, *draw]
        spent.append(end - start - sum(spent))
        yield path, [x / 1e6 for x in spent]


def main(paths):
    samples = {"visible": [], "frame": []}
    for path in paths:
        with open(path, encoding="utf-8") as stream:
            for line in stream:
                if line.startswith("trace="):
                    trace = json.loads(line[6:])
                    if any(e[0] == "leaf-rollback" for e in trace):
                        for name, values in stages(trace):
                            samples[name].append(values)
    names = ["locate", "rollback", "advance", "dispatch", "list", "raster", "encode", "delivery"]
    for path, values in samples.items():
        if values:
            means = list(map(statistics.mean, zip(*values)))
            for name, mean in zip(names, means):
                print(f"{path},{name},{len(values)},{mean:.3f},{100*mean/sum(means):.1f}")


if __name__ == "__main__":
    main(sys.argv[1:])
