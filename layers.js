/*
 * Places a factory on tiles with the five duct layers of the game. The rules, from ducting_layer_check() and the plumbing components:
 *  - two machines never share a tile, but a duct may lie under a machine as long as the machine does not use the duct's layer
 *  - ducts of different layers share a tile and never connect
 *  - all connections of a machine are on one layer, so everything that hangs together through chambers has the same layer
 *  - a reaction chamber also uses layer 2 and 4, for the acid port on its right and the base port on its left
 *  - a layer manifold passes whatever reaches its back, on any layer, to all layers in front of it
 * The search builds a layout piece by piece, then keeps tearing a part of it down and building it up again. After that it picks smaller
 * rectangles and tries to get everything into one of them the same way, with many short attempts.
 */
(function (root) {
const W = 72, HALF = W / 2, SIZE = W * W, ALL = 31;
const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]], STEP = [W, 1, -W, -1]; // south, east, north, west
const ORDER = [2, 0, 4, 1, 3]; // layer 3 is the game's default, 2 and 4 cannot pass under chambers
const X = t => t % W - HALF, Y = t => (t / W | 0) - HALF;

/* the machines that stand in one straight line, and which networks belong together */
function read(plan, sinkKinds) {
	const nets = [], index = {}, net = n => { if (!(n in index)) { index[n] = nets.length; nets.push({ name: n, ports: 0, synths: [] }); } return index[n]; };
	for (const c of plan.chambers) { nets[net(c.in)].ports++; if (c.out) nets[net(c.out)].ports++; }
	plan.synths.forEach((s, i) => { const n = nets[net(s.out)]; n.ports++; n.synths.push({ s, i }); });
	const bridges = (plan.bridges || []).map((b, i) => ({ ...b, index: i }));
	for (const b of bridges) { nets[net(b.in)].ports++; nets[net(b.out)].ports++; }
	const group = nets.map((_, i) => i), find = i => group[i] === i ? i : (group[i] = find(group[i]));
	for (const c of plan.chambers) if (c.out) group[find(net(c.in))] = find(net(c.out));
	const lines = [], used = new Set();
	const piece = (kind, more) => ({ kind, ...more });
	plan.chambers.forEach((c, i) => {
		const parts = [piece('chamber', { index: i, id: c.id, open: !!c.o.warm })], line = { parts, in: net(c.in), out: -1 };
		for (const kind of c.final ? sinkKinds : c.tail || []) parts.push(piece(kind, { index: i, id: c.id }));
		if (c.out) {
			line.out = net(c.out);
			const b = bridges.find(b => b.in === c.out);
			if (b && nets[line.out].ports === 2) { parts.push(piece('bridge', { index: b.index, id: b.id })); line.out = net(b.out); used.add(b); }
		}
		lines.push(line);
	});
	for (const b of bridges) if (!used.has(b)) lines.push({ parts: [piece('bridge', { index: b.index, id: b.id })], in: net(b.in), out: net(b.out) });
	for (const line of lines) {
		const n = nets[line.in];
		if (n.ports !== 2 || n.synths.length !== 1) continue;
		// a lone synthesizer stands right behind its chamber
		const { s, i } = n.synths.pop();
		line.parts.unshift(piece(s.manual ? 'input' : 'synth', { index: i, id: s.id, net: line.in }));
		line.only = line.in; line.in = -1;
	}
	const roots = [...new Set(nets.map((_, i) => find(i)))];
	nets.forEach((n, i) => n.strand = roots.indexOf(find(i)));
	const synths = nets.flatMap((n, i) => n.synths.map(({ s, i: k }) => ({ parts: [piece(s.manual ? 'input' : 'synth', { index: k, id: s.id })], in: -1, out: i, synth: true })));
	[...lines, ...synths].forEach((l, i) => l.n = i);
	return { nets, lines, synths, strands: roots.length, machines: [...lines, ...synths].reduce((a, l) => a + l.parts.length, 0) };
}

/* direction a machine is turned to, when what it handles flows towards d */
const facing = (kind, d) => kind === 'tank' ? (d + 3) % 4 : kind === 'gate' || kind === 'press' ? (d + 2) % 4 : d;

class Board {
	constructor(model, layerOf) {
		this.model = model;
		this.layer = model.nets.map(n => layerOf[n.strand]);
		this.machine = new Uint8Array(SIZE); this.ducts = new Uint8Array(SIZE); this.ban = new Uint8Array(SIZE);
		this.net = new Int16Array(SIZE * 5);
		this.dist = [new Int16Array(SIZE), new Int16Array(SIZE)]; this.from = [new Int16Array(SIZE), new Int16Array(SIZE)]; this.seen = [[], []];
		this.dist[0].fill(-1); this.dist[1].fill(-1);
		// the duct layers that every machine blocks on its tile
		this.bits = [...model.lines, ...model.synths].map(line => {
			const l = this.layer[line.in >= 0 ? line.in : line.only !== undefined ? line.only : line.out];
			return line.parts.map(p => p.kind === 'bridge' ? ALL : 1 << l | (p.kind === 'chamber' || p.kind === 'dose' ? 10 : 0));
		});
		this.missing = 0; this.lack = [];
		this.placed = []; this.pipes = model.nets.map(() => []);
		this.limit(0, 0); this.clear();
	}
	clear() { this.machine.fill(0); this.ducts.fill(0); this.ban.fill(0); this.x0 = this.y0 = 99; this.x1 = this.y1 = -99; }
	grow(t) { const x = X(t), y = Y(t); if (x < this.x0) this.x0 = x; if (x > this.x1) this.x1 = x; if (y < this.y0) this.y0 = y; if (y > this.y1) this.y1 = y; }
	/* the tiles that may be used: a box in the middle, or nearly the whole board */
	limit(w, h) {
		const a = w ? -(w >> 1) : 3 - HALF, c = h ? -(h >> 1) : 3 - HALF, b = w ? a + w - 1 : HALF - 4, d = h ? c + h - 1 : HALF - 4;
		this.box = [a, b, c, d]; this.room = new Uint8Array(SIZE);
		for (let y = c; y <= d; y++) this.room.fill(1, (y + HALF) * W + a + HALF, (y + HALF) * W + b + HALF + 1);
	}
	inside(t) { return this.room[t] === 1; }
	ductFits(t, l) { return !((this.ducts[t] | this.ban[t]) >> l & 1) && this.inside(t); }
	partFits(t, line, j, d) {
		if (this.machine[t] || this.ducts[t] & this.bits[line.n][j] || !this.inside(t)) return false;
		const p = line.parts[j];
		return p.kind !== 'chamber' && p.kind !== 'dose' || !(this.ducts[t + STEP[(d + 3) % 4]] & 2 || this.ducts[t + STEP[(d + 1) % 4]] & 8);
	}
	/* the ends of a manifold are closed only after its own ducts are in */
	mark(line, t, d, open) {
		line.parts.forEach((p, j) => {
			this.machine[t] = 1; this.ban[t] |= this.bits[line.n][j]; this.grow(t);
			if (p.kind === 'chamber' || p.kind === 'dose') { this.ban[t + STEP[(d + 3) % 4]] |= 2; this.ban[t + STEP[(d + 1) % 4]] |= 8; }
			if (p.kind === 'bridge' && !open) this.ban[t + STEP[d]] = this.ban[t - STEP[d]] = ALL;
			t += STEP[d];
		});
	}
	/* a manifold connects to every layer, so nothing else may touch its ends */
	clean({ line, t, d }) {
		return line.parts.every((p, j) => {
			if (p.kind !== 'bridge') return true;
			const at = t + j * STEP[d];
			return !(this.ducts[at - STEP[d]] & ~(j ? 0 : 1 << this.layer[line.in]) || this.ducts[at + STEP[d]] & ~(1 << this.layer[line.out]));
		});
	}
	pipe(t, n) { const l = this.layer[n]; this.ducts[t] |= 1 << l; this.net[t * 5 + l] = n; this.grow(t); }
	duct(t, n) { this.pipe(t, n); this.pipes[n].push(t); }
	rebuild() {
		this.clear();
		for (const { line, t, d } of this.placed) this.mark(line, t, d);
		this.pipes.forEach((list, n) => { for (const t of list) this.pipe(t, n); });
	}
	area(x0, x1, y0, y1) { return (x1 - x0 + 1) * (y1 - y0 + 1) + Math.abs(x1 - x0 - y1 + y0) * 0.15; }
	/* every tile a duct of this network could be extended to */
	reach(n, k) {
		const dist = this.dist[k], from = this.from[k], l = this.layer[n], { x0, x1, y0, y1 } = this;
		for (const t of this.seen[k]) dist[t] = -1;
		const queue = this.pipes[n].slice();
		for (const t of queue) dist[t] = 0;
		for (let i = 0; i < queue.length; i++) {
			const t = queue[i];
			if (dist[t] > 11) break;
			for (let d = 0; d < 4; d++) {
				const o = t + STEP[d];
				if (dist[o] >= 0 || !this.ductFits(o, l)) continue;
				const x = X(o), y = Y(o);
				if (x < x0 - 1 || x > x1 + 1 || y < y0 - 1 || y > y1 + 1) continue;
				dist[o] = dist[t] + 1; from[o] = t; queue.push(o);
			}
		}
		this.seen[k] = queue;
		return queue;
	}
	path(t, k) { const out = []; while (this.dist[k][t] > 0) { out.push(t); t = this.from[k][t]; } return out; }

	/* puts one line of machines next to what is already there */
	add(line, rand, loose) {
		const { parts } = line, n = parts.length, hasIn = line.in >= 0, hasOut = line.out >= 0, best = [];
		const inOn = hasIn && this.pipes[line.in].length > 0, outOn = hasOut && this.pipes[line.out].length > 0;
		const inAt = inOn && this.reach(line.in, 0), outAt = outOn && this.reach(line.out, 1);
		const li = hasIn ? this.layer[line.in] : 0, lo = hasOut ? this.layer[line.out] : 0, empty = this.x0 > this.x1, before = empty ? 0 : this.area(this.x0, this.x1, this.y0, this.y1);
		const test = (start, d, k) => {
			const step = STEP[d];
			for (let j = 0, t = start; j < n; j++, t += step) if (!this.partFits(t, line, j, d)) return;
			const back = start - step, front = start + n * step;
			let pipes = k, x0 = this.x0, x1 = this.x1, y0 = this.y0, y1 = this.y1;
			if (hasIn) { if (inOn) { if (this.dist[0][back] < 0) return; pipes += this.dist[0][back]; } else if (!this.ductFits(back, li)) return; }
			if (hasOut) { if (outOn) { if (this.dist[1][front] < 0) return; pipes += this.dist[1][front]; } else if (!this.ductFits(front, lo)) return; }
			const a = hasIn ? back : start, b = hasOut ? front : front - step, ax = X(a), ay = Y(a), bx = X(b), by = Y(b);
			x0 = Math.min(x0, ax, bx); x1 = Math.max(x1, ax, bx); y0 = Math.min(y0, ay, by); y1 = Math.max(y1, ay, by);
			const s = this.area(x0, x1, y0, y1) - before + pipes * 0.3 + rand() * loose;
			if (best.length > 5 && s >= best[5].s) return;
			let i = best.length;
			while (i && best[i - 1].s > s) i--;
			best.splice(i, 0, { s, start, d }); if (best.length > 6) best.pop();
		};
		if (inOn) { for (const p of inAt) for (let d = 0; d < 4; d++) test(p + STEP[d], d, 0); }
		else if (outOn) { for (const p of outAt) for (let d = 0; d < 4; d++) test(p - n * STEP[d], d, 0); }
		else if (empty) { const [a, b, c, e] = this.box, x = a + rand() * (b - a + 1) | 0, y = c + rand() * (e - c + 1) | 0; for (let d = 0; d < 4; d++) test((y + HALF) * W + x + HALF, d, 0); }
		else for (let y = this.y0 - 3; y <= this.y1 + 3; y++) for (let x = this.x0 - 3; x <= this.x1 + 3; x++) for (let d = 0; d < 4; d++) test((y + HALF) * W + x + HALF, d, 0);
		for (const { start, d } of best) if (this.commit(line, start, d, inOn, outOn)) return true;
		return false;
	}
	commit(line, start, d, inOn, outOn) {
		const back = start - STEP[d], front = start + line.parts.length * STEP[d], added = [];
		const wanted = [];
		if (line.in >= 0) for (const t of inOn ? this.path(back, 0) : [back]) wanted.push([t, line.in]);
		if (line.out >= 0) for (const t of outOn ? this.path(front, 1) : [front]) wanted.push([t, line.out]);
		const piece = { line, t: start, d };
		let good = true;
		this.mark(line, start, d, true);
		for (const [t, n] of wanted) {
			const l = this.layer[n];
			if (this.ducts[t] >> l & 1 && this.net[t * 5 + l] === n) continue;
			if (!this.ductFits(t, l)) { good = false; break; }
			this.duct(t, n); added.push(n);
		}
		if (good && this.clean(piece)) { this.placed.push(piece); this.mark(line, start, d); return true; }
		for (const n of added.reverse()) this.pipes[n].pop();
		this.rebuild();
		return false;
	}

	/*
	 * Builds everything that is still missing. What has no room is left out and counted, the next rounds make room for it.
	 * Gives up and returns false once the layout covers more than limit or more than lost parts have no room.
	 */
	complete(rand, loose, limit = 1e9, lost = 1e9) {
		this.missing = 0; this.lack = [];
		const over = () => (this.x1 - this.x0 + 1) * (this.y1 - this.y0 + 1) > limit || this.missing > lost;
		const done = new Set(this.placed.map(p => p.line)), left = this.model.lines.filter(l => !done.has(l));
		for (let i = left.length - 1; i > 0; i--) { const j = rand() * (i + 1) | 0; [left[i], left[j]] = [left[j], left[i]]; }
		while (left.length) {
			let at = left.findIndex(l => (l.in >= 0 && this.pipes[l.in].length) || (l.out >= 0 && this.pipes[l.out].length));
			if (at < 0) at = Math.max(0, left.findIndex(l => l.out < 0));
			const line = left.splice(at, 1)[0];
			if (!this.add(line, rand, loose)) { this.missing += line.parts.length; this.lack.push(line); }
			if (over()) return false;
		}
		const waiting = new Map();
		for (const s of this.model.synths) if (!done.has(s)) {
			if (!this.pipes[s.out].length) { this.missing++; this.lack.push(s); continue; }
			if (!waiting.has(s.out)) waiting.set(s.out, []);
			waiting.get(s.out).push(s);
		}
		while (waiting.size) {
			// the network with the least room goes first
			let pick = -1, least = 1e9;
			for (const [n, list] of waiting) {
				const spots = new Set(), bit = 1 << this.layer[n];
				for (const t of this.pipes[n]) for (const s of STEP) if (!this.machine[t + s] && !(this.ducts[t + s] & bit)) spots.add(t + s);
				const room = spots.size - list.length + rand();
				if (room < least) { least = room; pick = n; }
			}
			const list = waiting.get(pick);
			const line = list.pop();
			if (!this.add(line, rand, loose * 0.6)) { this.missing += 1 + list.length; this.lack.push(line); list.length = 0; }
			if (!list.length) waiting.delete(pick);
			if (over()) return false;
		}
		return true;
	}

	/* ducts that lead nowhere */
	prune() {
		const ports = new Set();
		for (const { line, t, d } of this.placed) {
			if (line.in >= 0) ports.add((t - STEP[d]) * 5 + this.layer[line.in]);
			if (line.out >= 0) ports.add((t + line.parts.length * STEP[d]) * 5 + this.layer[line.out]);
		}
		this.pipes.forEach((list, n) => {
			const l = this.layer[n], own = t => (this.ducts[t] >> l & 1) && this.net[t * 5 + l] === n;
			for (let again = true; again;) {
				again = false;
				for (let i = list.length - 1; i >= 0; i--) {
					const t = list[i];
					if (ports.has(t * 5 + l) || this.stays(t, own)) continue;
					this.ducts[t] &= ~(1 << l); list.splice(i, 1); again = true;
				}
			}
		});
	}
	/* does this duct hold its network together? */
	stays(t, own) {
		const next = STEP.map(s => own(t + s)), count = next.filter(Boolean).length;
		if (count < 2) return false;
		// neighbours that also meet around a corner do not need it
		let joints = 0;
		for (let d = 0; d < 4; d++) if (next[d] && next[(d + 1) % 4] && own(t + STEP[d] + STEP[(d + 1) % 4])) joints++;
		return joints < count - 1;
	}

	/* takes down what stands around one spot, or along one edge */
	ruin(rand) {
		const { x0, x1, y0, y1 } = this, w = x1 - x0 + 1, h = y1 - y0 + 1;
		let hit;
		const kind = rand();
		if (kind < (this.box[1] - this.box[0] > 50 ? 0.35 : 0.1)) {
			const n = this.edges(), least = Math.min(...n), side = rand() < 0.5 ? n.indexOf(least) : rand() * 4 | 0;
			hit = (x, y) => side === 0 ? x === x0 : side === 1 ? x === x1 : side === 2 ? y === y0 : y === y1;
		} else {
			let cx = x0 + rand() * w, cy = y0 + rand() * h;
			// something found no room last time: look around the ducts it belongs to
			if (this.lack.length && rand() < 0.2) {
				const line = this.lack[rand() * this.lack.length | 0], pipes = this.pipes[line.out >= 0 && (line.in < 0 || rand() < 0.5) ? line.out : line.in] || [];
				if (pipes.length) { const t = pipes[rand() * pipes.length | 0]; cx = X(t) + rand(); cy = Y(t) + rand(); }
			}
			const r = 2 + rand() * Math.min(3, Math.max(w, h) / 2.5);
			hit = (x, y) => (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 < r * r;
		}
		const also = rand() * 0.25;
		this.placed = this.placed.filter(({ line, t, d }) => {
			for (let j = 0; j < line.parts.length; j++, t += STEP[d]) if (hit(X(t), Y(t))) return false;
			return !line.synth || rand() > also;
		});
		this.prune();
		this.rebuild();
	}
	/* people have to get to the outlets, to the input gates and to chambers that get the rest of their settings later */
	blocked() {
		const { x0, x1, y0, y1 } = this, w = x1 - x0 + 3, reach = new Uint8Array(w * (y1 - y0 + 3)), queue = [[x0 - 1, y0 - 1]];
		const id = (x, y) => (y - y0 + 1) * w + x - x0 + 1, solid = new Set();
		for (const { line, t, d } of this.placed) line.parts.forEach((p, j) => { if (p.kind !== 'bridge') solid.add(t + j * STEP[d]); });
		reach[0] = 1;
		while (queue.length) {
			const [x, y] = queue.pop();
			for (const [dx, dy] of DIRS) {
				const nx = x + dx, ny = y + dy;
				if (nx < x0 - 1 || nx > x1 + 1 || ny < y0 - 1 || ny > y1 + 1 || reach[id(nx, ny)] || solid.has((ny + HALF) * W + nx + HALF)) continue;
				reach[id(nx, ny)] = 1; queue.push([nx, ny]);
			}
		}
		let bad = 0;
		for (const { line, t, d } of this.placed) line.parts.forEach((p, j) => {
			if (p.kind !== 'gate' && p.kind !== 'press' && p.kind !== 'input' && !p.open) return;
			const x = X(t + j * STEP[d]), y = Y(t + j * STEP[d]);
			if (!DIRS.some(([dx, dy]) => reach[id(x + dx, y + dy)])) bad++;
		});
		return bad;
	}
	/* what stands along each edge, 0 = first column, 1 = last column, 2 = first row, 3 = last row */
	edges() {
		const { x0, x1, y0, y1 } = this, n = [0, 0, 0, 0];
		for (let y = y0; y <= y1; y++) { const a = (y + HALF) * W + HALF; n[0] += this.machine[a + x0]; n[1] += this.machine[a + x1]; }
		for (let x = x0; x <= x1; x++) { n[2] += this.machine[(y0 + HALF) * W + x + HALF]; n[3] += this.machine[(y1 + HALF) * W + x + HALF]; }
		return n;
	}
	/* outlets that belong together should be next to each other */
	apart() {
		const ends = this.placed.flatMap(({ line, t, d }) => line.parts.flatMap((p, j) => p.kind === 'gate' || p.kind === 'press' ? [t + j * STEP[d]] : []));
		return ends.reduce((a, e) => a + Math.abs(X(e) - X(ends[0])) + Math.abs(Y(e) - Y(ends[0])), 0);
	}
	cost(together) {
		const w = this.x1 - this.x0 + 1, h = this.y1 - this.y0 + 1;
		return w * h + Math.min(...this.edges()) * 0.5 + Math.max(w, h) * 0.05 + this.pipes.reduce((a, l) => a + l.length, 0) * 0.04 + (together ? this.apart() * 1.5 : 0) + this.blocked() * 8 + this.missing * 12;
	}
	save() { return { placed: this.placed.slice(), pipes: this.pipes.map(l => l.slice()), missing: this.missing, lack: this.lack }; }
	restore(s) { this.placed = s.placed.slice(); this.pipes = s.pipes.map(l => l.slice()); this.missing = s.missing; this.lack = s.lack; this.rebuild(); }

	/* the same layout, checked with other layers. Fewer layers are less work for the player */
	fits(layerOf) {
		const b = new Board(this.model, layerOf);
		for (const { line, t, d } of this.placed) b.mark(line, t, d, true);
		for (let n = 0; n < this.pipes.length; n++) for (const t of this.pipes[n]) { if (!b.ductFits(t, b.layer[n])) return null; b.duct(t, n); }
		if (!this.placed.every(p => b.clean(p))) return null;
		b.placed = this.placed.slice();
		return b;
	}
	result() {
		const { x0, x1, y0, y1 } = this, items = [];
		for (const { line, t, d } of this.placed) line.parts.forEach((p, j) => {
			const at = t + j * STEP[d], n = p.net !== undefined ? p.net : line.in >= 0 ? line.in : line.only !== undefined ? line.only : line.out;
			items.push({ kind: p.kind, index: p.index, id: p.id, dir: facing(p.kind, d), x: X(at) - x0, y: Y(at) - y0, ...(p.kind === 'bridge' ? {} : { layer: this.layer[n] + 1 }) });
		});
		this.pipes.forEach((list, n) => { for (const t of list) items.push({ kind: 'duct', net: this.model.nets[n].name, layer: this.layer[n] + 1, x: X(t) - x0, y: Y(t) - y0 }); });
		const w = x1 - x0 + 1, h = y1 - y0 + 1;
		return { items, w, h, area: w * h, tiles: items.length, ducts: items.filter(i => i.kind === 'duct').length };
	}
}

/* one short attempt to get everything into a w x h rectangle. Returns the finished board or null */
function fit(model, w, h, layers, rand, until, together, good) {
	const score = b => b.missing + b.blocked() + (together ? b.apart() * 0.3 : 0) + b.pipes.reduce((a, l) => a + l.length, 0) * 0.01;
	let b = null, now = 1e9;
	for (let i = 0; i < 8; i++) {
		const x = new Board(model, layers());
		x.limit(w, h); x.complete(rand, 1.5); x.prune(); x.rebuild();
		const c = score(x);
		if (c < now) { now = c; b = x; }
	}
	let state = b.save();
	const rounds = model.machines * 60;
	for (let i = 0; ; i++) {
		if (!b.missing && !b.blocked() && good(b)) return b;
		if (i > rounds || Date.now() >= until) return null;
		b.ruin(rand);
		const most = now + (1 - i / rounds) * rand();
		if (b.complete(rand, 3, 1e9, most)) {
			b.prune(); b.rebuild();
			const c = score(b);
			if (c <= most) { now = c; state = b.save(); continue; }
		}
		b.restore(state);
	}
}

/* returns the best layout found within ms, or null. together = keep the outlets next to each other, below = only look for ones that cover less than that */
function place(plan, sinkKinds, ms, rand, together, below) {
	const model = read(plan, sinkKinds), start = Date.now(), end = start + ms;
	// one layer per part that hangs together, as long as there are enough of them
	const layers = () => { const n = Math.max(3, Math.min(5, model.strands)); return Array.from({ length: model.strands }, (_, i) => i < 5 ? ORDER[i % n] : ORDER[rand() * 3 | 0]); };
	let best = null;
	const keep = (b, cost) => { if (!best || cost < best.cost) best = { cost, area: (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1), state: b.save(), board: b, open: !b.missing && !b.blocked() }; };

	// a few fresh starts, then the best of them are improved
	const starts = [], first = start + ms * 0.25;
	for (let i = 0; i < 60 && !below && (i < 4 || Date.now() < start + ms * 0.1); i++) {
		const b = new Board(model, layers());
		b.complete(rand, 1.5); b.prune(); b.rebuild();
		const cost = b.cost(together);
		starts.push({ cost, b }); keep(b, cost);
	}
	starts.sort((a, b) => a.cost - b.cost);
	starts.slice(0, 3).forEach(({ b, cost }, n, runs) => {
		const from = Date.now(), until = from + (first - from) / (runs.length - n);
		let now = cost, state = b.save();
		// goes on for longer when there is no complete layout yet
		for (let time = from; time < until || (n === runs.length - 1 && !best.open && time < end); time = Date.now()) {
			b.ruin(rand);
			const most = now + 1.2 * Math.max(0, 1 - (time - from) / (until - from)) * rand();
			// a layout that is already too big is not worth finishing
			if (b.complete(rand, 1.2, most)) {
				b.prune(); b.rebuild();
				const c = b.cost(together);
				if (c <= most) { now = c; state = b.save(); keep(b, c); continue; }
			}
			b.restore(state);
		}
	});
	if (best && !best.open) return null;

	const tried = {};
	while (Date.now() < end) {
		const boxes = [], area = best ? best.area : below;
		for (let w = 2; w * w <= area; w++) for (let h = w; w * h < area && h <= w * 4; h++) if (w * h >= model.machines) boxes.push({ w, h, turn: (tried[w + 'x' + h] || 0) + (1 - w * h / area) * 10 });
		if (!boxes.length) break;
		// all of them in turn, the ones that are only a little smaller first
		const { w, h } = boxes.sort((a, b) => a.turn - b.turn)[0];
		tried[w + 'x' + h] = (tried[w + 'x' + h] || 0) + 1;
		const b = fit(model, w, h, layers, rand, end, together, b => !best || b.cost(together) < best.cost);
		if (b) keep(b, b.cost(together));
	}

	if (!best) return null;
	const { board, state, cost } = best;
	board.restore(state);
	let used = Array(model.strands), final = board;
	model.nets.forEach((n, i) => used[n.strand] = board.layer[i]);
	for (let s = 0; s < used.length; s++) for (const l of ORDER) {
		if (l === used[s]) break;
		const other = used.map((x, i) => i === s ? l : x), b = final.fits(other);
		if (b) { used = other; final = b; break; }
	}
	return { ...final.result(), cost };
}

/* which networks have to share a layer */
function strands(plan) { const { nets } = read(plan, []); return Object.fromEntries(nets.map(n => [n.name, n.strand])); }

root.Layers = { place, strands };
})(typeof module !== 'undefined' ? module.exports : self);
