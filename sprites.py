"""Cuts the few plumbing sprites the page needs out of the game's own icons.  python sprites.py path/to/game"""
import base64, json, os, struct, sys, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ICONS = os.path.join(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', '..'), 'icons', 'obj', 'pipes_n_cables', 'hydrochem')
WANTED = {
	'plumbers.dmi': ['synthesizer', 'synthesizer_overlay', 'reaction_chamber', 'pipe_input', 'pipe_output', 'tank', 'pill_press', 'manifold'],
	'fluid_ducts.dmi': None,
}


def read_dmi(path):
	raw = open(path, 'rb').read()
	pos, idat, meta = 8, b'', ''
	while pos < len(raw):
		size, = struct.unpack('>I', raw[pos:pos + 4])
		kind, body = raw[pos + 4:pos + 8], raw[pos + 8:pos + 8 + size]
		pos += 12 + size
		if kind == b'IHDR':
			width, height, depth, color = struct.unpack('>IIBB', body[:10])
		elif kind == b'PLTE':
			palette = [body[i:i + 3] for i in range(0, len(body), 3)]
		elif kind == b'tRNS':
			alpha = body
		elif kind == b'zTXt':
			meta = zlib.decompress(body.split(b'\0', 1)[1][1:]).decode()
		elif kind == b'IDAT':
			idat += body
	channels = {6: 4, 2: 3, 3: 1}[color]
	stride, bpp = (width * channels * depth + 7) // 8, max(1, channels * depth // 8)
	data, rows, last = zlib.decompress(idat), [], bytearray(stride)
	for y in range(height):
		mode, line = data[y * (stride + 1)], bytearray(data[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
		for i in range(stride):
			a = line[i - bpp] if i >= bpp else 0
			b = last[i]
			c = last[i - bpp] if i >= bpp else 0
			if mode == 1: line[i] = (line[i] + a) & 255
			elif mode == 2: line[i] = (line[i] + b) & 255
			elif mode == 3: line[i] = (line[i] + (a + b) // 2) & 255
			elif mode == 4:
				p = a + b - c
				pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
				line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
		last = line
		if color == 6: rows.append(bytes(line))
		else:
			out = bytearray()
			for x in range(width):
				i = (line[x * depth // 8] >> (8 - depth - x * depth % 8)) & ((1 << depth) - 1)
				out += palette[i] + bytes([alpha[i] if i < len(alpha) else 255])
			rows.append(bytes(out))
	states, index = {}, 0
	for part in meta.split('state = "')[1:]:
		info = dict(l.strip().split(' = ') for l in part.split('\n')[1:] if ' = ' in l)
		states.setdefault(part.split('"')[0], index)
		index += int(info.get('dirs', 1)) * int(info.get('frames', 1))
	return width // 32, rows, states


def png(rows):
	def chunk(kind, body):
		return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))
	return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 32, 32, 8, 6, 0, 0, 0)) \
		+ chunk(b'IDAT', zlib.compress(b''.join(b'\0' + r for r in rows), 9)) + chunk(b'IEND', b'')


out = {}
for name, wanted in WANTED.items():
	columns, rows, states = read_dmi(os.path.join(ICONS, name))
	for state in wanted or [s for s in states if s.startswith('nduct')]:
		# the manifold is the only one of these machines with a picture for every direction
		for step, suffix in enumerate(['_s', '_n', '_e', '_w'] if state == 'manifold' else ['']):
			index = states[state] + step
			x, y = index % columns * 128, index // columns * 32
			out[state + suffix] = 'data:image/png;base64,' + base64.b64encode(png([r[x:x + 128] for r in rows[y:y + 32]])).decode()
json.dump(out, open(os.path.join(HERE, 'sprites.json'), 'w', newline='\n'), indent='\t')
print(len(out), 'sprites')
