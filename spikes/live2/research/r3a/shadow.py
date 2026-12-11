"""Evaluate the previous run's read dependencies, then check hypothetical suffix reuse."""
from collections import Counter
from pathlib import Path
import struct


def mutable_files(path):
    data = memoryview(path.read_bytes())
    pos = 0
    result = {}
    while pos < len(data):
        name_len, size = struct.unpack_from("=QQ", data, pos)
        pos += 16
        name = bytes(data[pos:pos + name_len]).decode()
        pos += name_len
        if name in result or size > len(data) - pos:
            raise ValueError("invalid mutable input record")
        result[name] = data[pos:pos + size]
        pos += size
    return result


def input_at_shipout(front, page, old_reads, edited_path, offset, before, after):
    old = mutable_files(front / f"O-{page}-inputs")
    new = mutable_files(front / f"N-{page}-inputs")
    changed_paths = set()
    overlaps = 0
    for side, shipout, _, pos, size, _, path in old_reads:
        if side != "O" or shipout < page or size in (-2, -3, 0):
            continue
        if size == -1:
            if (path in old) != (path in new):
                changed_paths.add(path)
            continue
        if path == edited_path or path.endswith("/" + edited_path):
            # Positions are unchanged only for equal-length edits.
            if size > 0:
                lo, hi = max(0, pos - offset), min(len(before), pos + size - offset)
                if lo < hi and before[lo:hi] != after[lo:hi]:
                    overlaps += 1
        elif old.get(path) != new.get(path):
            changed_paths.add(path)
    return overlaps, sorted(changed_paths)


def evaluate(row, front, reads, edit, offset, old_pixels, new_pixels):
    page = row["page"]
    before, after = (edit[key].encode() for key in ("before", "after"))
    overlap, mutable = input_at_shipout(front, page, reads, edit["path"], offset, before, after)
    row["old_read_overlaps_edit"] = overlap
    row["different_future_input_files"] = "|".join(mutable)
    tid_only = row["tid_at_named_slot"] and row["different_after_exclusions"] == row["tid_differing_bytes"]
    row["only_named_tid_differs"] = int(tid_only)
    gates = ("maps_equal", "same_root", "sp_equal", "saved_registers_equal", "channel_bijection",
             "append_logs_equal", "frontend_table_equal", "frontend_fences_equal", "frontend_trace_equal",
             "observed_positions_equal")
    idle = all(row[key] == 0 for key in ("old_unread", "new_unread", "old_unsent", "new_unsent",
                                          "old_front_queue", "new_front_queue"))
    single = all(row[key] == 1 for key in ("old_threads", "new_threads", "keeper_threads"))
    suffix = page < len(old_pixels)
    candidate = bool(suffix and len(before) == len(after) and tid_only and idle and single
                     and all(row[key] for key in gates))
    row["memory_shadow"] = int(candidate)
    accepted = bool(candidate and not overlap and not mutable
                    and row.get("online_inputs_equal", 0) and row.get("producer_ranges_equal", 0)
                    and row.get("producer_different_bytes", -1) == 0
                    and row.get("old_future_clock_reads", -1) == 0
                    and row.get("old_future_numeric_tid_reads", -1) == 0)
    row["input_shadow"] = int(accepted)
    row["shadow_suffix_pages"] = max(len(old_pixels), len(new_pixels)) - page if candidate else 0
    row["shadow_pixel_mismatches"] = int(candidate and old_pixels[page:] != new_pixels[page:])
    if accepted and row["shadow_pixel_mismatches"]:
        raise RuntimeError(f"predicted suffix differs on boundary {page}")


def inaccessible(image):
    result = Counter()
    for m in image.maps:
        if m.flags[0] == "-" or m.name.startswith("[vvar"):
            result[(m.flags, Path(m.name).name)] += (m.hi - m.lo) * 4096
    return dict((f"{flags}:{name}", size) for (flags, name), size in sorted(result.items()))
