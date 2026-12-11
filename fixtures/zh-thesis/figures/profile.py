"""Draw the synthetic channel profile used in the measurement paper."""
import math
import struct
import zlib
from pathlib import Path

width, height = 540, 165
pixels = bytearray([255]) * (width * height * 3)
for x in range(20, width - 20):
    water = 65 + round(11 * math.sin(x / 60) + 3 * math.cos(x / 13))
    bed = 85 + round(60 * math.sin(math.pi * (x - 20) / (width - 40)))
    for y in range(water, bed + 2):
        pos = 3 * (y * width + x)
        pixels[pos:pos + 3] = (b"\x25\x60\x76" if y == water or y >= bed
                               else b"\xb7\xdf\xec")


def chunk(kind, data):
    return (struct.pack(">I", len(data)) + kind + data
            + struct.pack(">I", zlib.crc32(kind + data)))


scanlines = b"".join(b"\0" + pixels[row:row + 3 * width]
                     for row in range(0, len(pixels), 3 * width))
header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
Path(__file__).with_suffix(".png").write_bytes(
    b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
    + chunk(b"IDAT", zlib.compress(scanlines)) + chunk(b"IEND", b""))
