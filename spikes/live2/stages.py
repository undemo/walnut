"""Summarize monotonic driver traces emitted by leaf-bench (stage means in ms)."""
import json
import statistics
import sys

def stages(trace):
    events = {entry[0]: entry for entry in trace}
    located, restored = events["leaf-rollback"][1:3]
    start = events["received"][1]
    visible = events.get("visible")
    renders = [e for e in trace if e[0] == "leaf-render"]
    for path in ("visible", "frame"):
        if path == "visible" and not visible:
            continue
        end = events[path][1]
        work = [e for e in renders if e[2] < end]
        draw = [sum(e[i + 1] - e[i] for e in work) for i in (2, 3, 4)]
        entered = events.get("leaf-terminated", [None, end])[1]
        # During progressive export, drawing is interleaved with engine advance.
        advance = min(entered, end) - restored
        advance -= sum(e[5] - e[2] for e in work if e[2] < entered)
        spent = [located - start, restored - located, advance, *draw]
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
    names = ["locate", "rollback", "advance_and_dispatch", "list", "raster", "encode", "delivery"]
    for path, values in samples.items():
        if values:
            means = list(map(statistics.mean, zip(*values)))
            for name, mean in zip(names, means):
                print(f"{path},{name},{len(values)},{mean:.3f},{100*mean/sum(means):.1f}")

if __name__ == "__main__":
    main(sys.argv[1:])
