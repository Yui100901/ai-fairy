"""Test-only VP9 color blocks, 88x88, 12 fps. Never copied into shipping assets."""
import hashlib
import struct


# Independent lossless keyframes. `python -B fixture.py` checks the assembled
# WebM against the original YUVA planes via libvpx. No codec needed at runtime.
BLUE = bytes.fromhex(
    '8249834200057005760038241c18000000707d8c1a075ed00078ad0e8018a109965bf661d3a0a180')
RIGHT = bytes.fromhex(
    '8249834200057005760038241c18000000b07d89ddaf270a419340000078b9c70fa000562c97f20c'
    'cb4f796273c1c95c10a7c8573aed57622312b95d873f9ddf8b99ba3a77e90d2dcb09ee88c1d203c7'
    '28735d3fefea99969a8adeb268fbffb5b009012b6454b0486d24895cd800')
BLANK = bytes.fromhex(
    '8249834200057005760038241c18000000507d8c00000078b670fa00056273418a9a80')
CASES = {'movie': 24, 'timeout': 24, 'interrupted': 12, 'blank': 0}


def integer(n):
    return n.to_bytes(max(1, (n.bit_length() + 7) // 8), 'big')


def element(tag, body):
    if type(body) is int:
        body = integer(body)
    n = len(body)
    size = next(k for k in range(1, 5) if n < (1 << (7 * k)) - 1)
    return integer(tag) + ((1 << (7 * size)) | n).to_bytes(size, 'big') + body


def webm(case):
    e = element
    header = e(0x1A45DFA3, e(0x4286, 1) + e(0x42F7, 1) + e(0x42F2, 4) +
               e(0x42F3, 8) + e(0x4282, b'webm') + e(0x4287, 4) + e(0x4285, 2))
    info = e(0x1549A966, e(0x2AD7B1, 1_000_000) + e(0x4489, struct.pack('>d', 2000.0)) +
             e(0x4D80, b'qa') + e(0x5741, b'qa'))
    video = e(0xE0, e(0xB0, 88) + e(0xBA, 88) + e(0x53C0, 1))
    tracks = e(0x1654AE6B, e(0xAE, e(0xD7, 1) + e(0x73C5, 1) + e(0x83, 1) +
               e(0x9C, 0) + e(0x86, b'V_VP9') + e(0x23E383, 83_333_333) + video))
    cluster = e(0xE7, 0)
    for i in range(24):
        block = e(0xA1, struct.pack('>BhB', 0x81, round(i * 1000 / 12), 0) + BLUE)
        alpha = e(0x75A1, e(0xA6, e(0xEE, 1) + e(0xA5, RIGHT if i < CASES[case] else BLANK)))
        cluster += e(0xA0, block + alpha)
    return header + e(0x18538067, info + tracks + e(0x1F43B675, cluster))


def verify():
    import subprocess as sp
    area = 88 * 88
    uv = area // 4
    color = bytes([88]) * area + bytes([198]) * uv + bytes([86]) * uv
    right = bytes(255 if 55 <= x < 77 and 15 <= y < 73 else 0
                  for y in range(88) for x in range(88))
    blank = bytes(area)
    # Reference generation. The encoded packets may change between libvpx
    # versions, so compare decoded planes, not encoder output.
    cmd = ('ffmpeg -v error -nostdin -f rawvideo -pix_fmt yuv420p -s 88x88 -r 12 -i - '
           '-frames:v 1 -threads:v 1 -c:v libvpx-vp9 -lossless 1 -crf 0 -b:v 0 '
           '-auto-alt-ref 0 -lag-in-frames 0 -g 1 -f ivf -').split()
    for packet, planes in [(BLUE, color), (RIGHT, right + bytes([128]) * 2 * uv),
                           (BLANK, blank + bytes([128]) * 2 * uv)]:
        raw = sp.check_output(cmd, input=planes)
        assert raw[8:12] == b'VP90' and int.from_bytes(raw[32:36], 'little') == len(raw) - 44
        print('reference VP9 packet identical', raw[44:] == packet)
    for case, visible in CASES.items():
        data = webm(case)
        decode = ('ffmpeg -v error -nostdin -threads 1 -c:v libvpx-vp9 -i - '
                  '-pix_fmt yuva420p -threads 1 -f rawvideo -').split()
        decoded = sp.check_output(decode, input=data)
        assert decoded == (color + right) * visible + (color + blank) * (24 - visible)
        print(case, len(data), hashlib.sha256(data).hexdigest(), '24 YUVA frames ok')


if __name__ == '__main__':
    verify()
