/*
 * Turns "I want these chemicals" into a factory: picks recipes from recipes.json, wires chambers to duct networks,
 * places everything on tiles and checks the finished layout by running it through engine.js.
 */
(function (root) {
const Engine = root.Engine || require('./engine.js').Engine;
const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]]; // south, east, north, west (y grows downwards)
const COST = { synth: 15, input: 5, chamber: 15, dose: 15, duct: 1, gate: 5, tank: 20, press: 20 };
const CAPS = { gate: 5, tank: 0, press: 3 };
const SINKS = { gate: ['gate'], tank: ['tank', 'gate'], press: ['press'] };
let RECIPES, SYNTH;
/*
 * One outlet for everything: the finished chemicals go into a mixing chamber, which hands them on in the asked ratio.
 * MIX = { groups: { mix1: { targets, o, press } }, doses }. A mixing chamber is a "recipe" that needs all chemicals of its group.
 * A gate only holds 5 kinds and a pill 3, so longer lists need more than one group.
 */
let MIX = null;
/* PORT = design a part of a bigger factory: its product ends in an open duct instead of an outlet. 'tank' = with a tank in between that catches leftovers */
let PORT = false, BLOCKS = {};
const isMix = id => MIX !== null && id in MIX.groups;
const kindsOf = sink => PORT === 'tank' ? ['tank', 'port'] : PORT ? ['port'] : MIX && sink === 'tank' ? ['tank', 'dose', 'gate'] : SINKS[sink];

function load(data, recipes) { Engine.load(data); RECIPES = recipes; CACHE = {}; BLOCKS = {}; SYNTH = new Set(data.synth); }
let SINK = 'gate', STRICT = true, QUICK = false, CACHE = {};
/* the same setting with the fewest catalysts, see plain() in optimize.js */
const plain = o => o.plain ? { ...o, ...o.plain, warm: o.plain.warm, plain: undefined } : o;
const extra = o => o.cat.filter(x => !o.buf.includes(x[0])).length;
/* feed = the chamber supplies other chambers, so it may never let anything else out. strict = buffers of the cheat sheet only. quick = catalysts just for speed are fine */
function options(id, feed) {
	if (isMix(id)) return [MIX.groups[id].o];
	feed = feed || PORT === 'duct' || !!MIX;
	const key = id + feed + STRICT + QUICK;
	if (key in CACHE) return CACHE[key];
	let list = RECIPES[id] ? RECIPES[id].options : [];
	const narrow = f => { const n = list.filter(f); if (n.length) list = n; };
	if (feed) narrow(o => o.tight);
	narrow(o => o.ok);
	narrow(o => o.robust);
	narrow(o => !o.fixed);
	// holding ingredients back is extra work for the player
	narrow(o => !o.warm || o.warm.length <= o.buf.length);
	if (STRICT) narrow(o => o.listed || !o.buf.length);
	if (!QUICK) { list = list.map(plain); const least = Math.min(...list.map(extra)); list = list.filter(o => extra(o) === least); }
	return CACHE[key] = list.length ? list : null;
}
const optionsOf = key => options(key.slice(2), key[0] === 'I');

function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/* ---------- plan: which chambers exist and which network feeds them ---------- */

function expand(targets, choice) {
	const chambers = [], seen = {};
	const add = (id, final) => {
		const key = (final ? 'T:' : 'I:') + id;
		if (seen[key]) return;
		const list = options(id, !final);
		const o = list[Math.min(choice[key] || 0, list.length - 1)];
		seen[key] = true;
		chambers.push({ key, id, o, final });
		for (const e of o.ext) if (options(e, true)) add(e, false);
	};
	for (const t of targets) add(t, true);
	return chambers;
}

function wire(chambers, merges) {
	const parent = {};
	const find = x => parent[x] === undefined || parent[x] === x ? x : (parent[x] = find(parent[x]));
	const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
	const users = id => chambers.filter(c => c.o.ext.includes(id));
	for (const c of chambers) if (!c.final) { const u = users(c.id); for (const x of u) union(u[0].key, x.key); }
	if (merges === 'grid') for (const c of chambers) union(chambers[0].key, c.key);
	else for (const [a, b] of merges) union(a, b);
	const plan = { chambers: [], synths: [], nets: [] };
	const made = new Set(chambers.filter(c => !c.final).map(c => c.id));
	const bySupply = {};
	for (const c of chambers) {
		const net = find(c.key);
		if (!plan.nets.includes(net)) plan.nets.push(net);
		plan.chambers.push({ id: c.id, final: c.final, o: c.o, in: net, out: c.final ? null : find(users(c.id)[0].key) });
		for (const [id] of [...c.o.req, ...c.o.cat]) {
			if (made.has(id) || bySupply[net + id]) continue;
			bySupply[net + id] = true;
			plan.synths.push({ id, out: net, manual: !SYNTH.has(id) });
		}
	}
	return plan;
}

function estimate(plan, sinkTiles) {
	let tiles = plan.synths.length;
	for (const c of plan.chambers) tiles += 1 + (c.final ? sinkTiles : 0);
	for (const net of plan.nets) {
		let p = 0, loops = 0;
		for (const s of plan.synths) p += s.out === net;
		for (const c of plan.chambers) { p += (c.in === net) + (c.out === net); loops += c.in === net && c.out === net; }
		tiles += p <= 2 ? 0 : Math.ceil((p - 2) / 2) + loops;
	}
	const rate = Math.min(...(MIX ? plan.chambers.filter(c => c.id in MIX.doses).map(c => c.o.rate / MIX.doses[c.id]) : plan.chambers.filter(c => c.final).map(c => c.o.rate)));
	return { tiles, rate };
}

const outlet = (net, id, kind) => isMix(id) ? { in: net, targets: MIX.groups[id].targets, cap: CAPS[kind], press: kind === 'press' ? MIX.groups[id].press : 0 } : { in: net, target: id, cap: CAPS[kind], only: !!PORT };

// fixed: a chamber in here needs the game's own order of competing reactions, so the reversed one proves nothing
const fixed = plan => plan.chambers.some(c => c.o.fixed);
function toFactory(plan) {
	return {
		fixed: fixed(plan),
		synths: plan.synths.map(s => ({ id: s.id, out: s.out, manual: s.manual })),
		chambers: plan.chambers.map((c, i) => ({ in: c.in, out: c.out || 'out' + i, req: c.o.req, cat: c.o.cat, temp: c.o.temp, warm: c.o.warm, target: c.id })),
		sinks: plan.chambers.map((c, i) => c.final ? outlet((PORT === 'tank' ? 'end' : 'out') + i, c.id, SINK) : null).filter(Boolean),
		tanks: PORT === 'tank' ? plan.chambers.map((c, i) => c.final ? { in: 'out' + i, out: 'end' + i, id: c.id } : null).filter(Boolean) : [],
	};
}

function judge(factory, targets, seconds, warmup, phase, flip) {
	const res = Engine.simulate(factory, seconds || 240, warmup || 100, phase, flip && !factory.fixed);
	const per = {};
	for (const s of res.sinks) {
		const p = per[s.target] = per[s.target] || { rate: 0, purity: 1, clean: 1, junk: {}, startJunk: 0 };
		p.rate += s.rate * 60;
		p.purity = Math.min(p.purity, s.purity); p.clean = Math.min(p.clean, s.clean);
		Object.assign(p.junk, s.junk);
		p.startJunk += Object.values(s.startJunk).reduce((a, b) => a + b, 0);
	}
	const hazards = Object.keys(res.hazards).filter(k => /^(overheat|impure|effect)/.test(k));
	const rates = Object.values(per).map(p => p.rate);
	// the first poor batch stays in a mixture for minutes, so short runs of one do not judge its purity
	const least = MIX && (seconds || 240) < 600 ? 0.8 : 0.985;
	return {
		res, per, hazards, rate: Math.min(...rates),
		purity: Math.min(...Object.values(per).map(p => p.purity)), clean: Math.min(...Object.values(per).map(p => p.clean)),
		ok: !hazards.length && res.tanks.every(t => t.growth * 60 < 2) && rates.every(r => r > 0.3) && Object.values(per).every(p => p.purity >= least && p.clean >= 0.985),
		// for the start-up test of a mixture: the first poor batch is used up slowly, that is no reason to turn a factory down
		runs: !hazards.length && rates.every(r => r > 0.3) && Object.values(per).every(p => p.purity >= 0.93 && p.clean >= 0.985),
	};
}

/* subsystems are not lined up the same way every round, so the worst of a few timings counts */
function judgeAll(factory, targets, seconds, warmup) {
	let worst = null;
	for (const [phase, flip] of [[2, false], [2, true], [0, false], [6, true]]) {
		const j = judge(factory, targets, seconds, warmup, phase, flip);
		if (!worst || (worst.ok && !j.ok) || (worst.ok === j.ok && j.rate < worst.rate)) worst = j;
		if (!j.ok) break;
	}
	return worst;
}

/* nobody wrenches every synthesizer down in the same second */
function recovers(factory, targets) {
	const sinks = factory.sinks.map(s => s.only ? { ...s, pause: 12 } : s), n = factory.synths.length;
	const starts = [3, 7].map(step => i => i * step % 61 + 1);
	// a block ends up in all kinds of factories: also try every single machine being late, and more orders
	if (PORT) { for (const step of [11, 17, 26, 43]) starts.push(i => i * step % 61 + 1); for (let late = 0; late < n; late++) starts.push(i => i === late ? 70 : 1); }
	return starts.every(at => [false, true].every(flip => judge({ ...factory, sinks, synths: factory.synths.map((s, i) => ({ ...s, delay: at(i) })) }, targets, PORT ? 400 : 560, PORT ? 220 : 360, 2, flip)[MIX ? 'runs' : 'ok']));
}

/* ---------- layout ---------- */

const K = (x, y) => (x + 64) * 128 + y + 64;

function placeOnce(plan, sinkKinds, rand) {
	const map = new Map(), items = [];
	let x0 = 0, x1 = 0, y0 = 0, y1 = 0, empty = true;
	const free = (x, y) => !map.has(K(x, y)) && Math.abs(x) < 40 && Math.abs(y) < 40;
	const grow = (...pts) => {
		let a = x0, b = x1, c = y0, d = y1;
		if (empty) { a = b = pts[0][0]; c = d = pts[0][1]; }
		for (const [x, y] of pts) { if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y; }
		return (b - a + 1) * (d - c + 1) - (empty ? 0 : (x1 - x0 + 1) * (y1 - y0 + 1)) + Math.abs((b - a) - (d - c)) * 0.15;
	};
	const put = (x, y, item) => {
		item.x = x; item.y = y; map.set(K(x, y), item); items.push(item);
		if (empty) { x0 = x1 = x; y0 = y1 = y; empty = false; }
		x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
	};
	const ducts = {};
	const duct = (x, y, net) => { put(x, y, { kind: 'duct', net }); (ducts[net] = ducts[net] || []).push([x, y]); };
	const supplies = {};
	plan.synths.forEach((s, i) => (supplies[s.out] = supplies[s.out] || []).push({ s, i }));
	const count = net => (supplies[net] || []).length + plan.chambers.reduce((a, c) => a + (c.in === net) + (c.out === net), 0);
	const direct = net => count(net) === 2 && (supplies[net] || []).length === 1;
	const left = plan.chambers.map((c, i) => ({ c, i }));
	for (let i = left.length - 1; i > 0; i--) { const j = rand() * (i + 1) | 0; [left[i], left[j]] = [left[j], left[i]]; }

	/* chamber at (x, y) with its output facing d */
	const chamberTiles = (x, y, d, c) => {
		const [dx, dy] = DIRS[d], pts = [[x, y]];
		if (c.final) sinkKinds.forEach((_, i) => pts.push([x + dx * (i + 1), y + dy * (i + 1)]));
		return pts;
	};
	const putChamber = (x, y, d, { c, i }) => {
		const pts = chamberTiles(x, y, d, c);
		put(x, y, { kind: 'chamber', index: i, id: c.id, dir: d });
		if (c.final) sinkKinds.forEach((kind, n) => kind === 'port' ? put(pts[n + 1][0], pts[n + 1][1], { kind: 'duct', net: 'mix', port: true }) : put(pts[n + 1][0], pts[n + 1][1], { kind, index: i, id: c.id, dir: kind === 'dose' ? d : kind === 'tank' ? (d + 3) % 4 : (d + 2) % 4, flow: d }));
	};
	const pathTo = (x, y, net) => {
		if (!free(x, y)) return null;
		const goal = new Set(ducts[net].map(([a, b]) => K(a, b)));
		const seen = new Map([[K(x, y), null]]);
		let ring = [[x, y]];
		for (let depth = 0; depth < 9 && ring.length; depth++) {
			const next = [];
			for (const p of ring) for (const [dx, dy] of DIRS) {
				const n = [p[0] + dx, p[1] + dy], k = K(n[0], n[1]);
				if (goal.has(k)) { const out = []; for (let q = p; q; q = seen.get(K(q[0], q[1]))) out.push(q); return out; }
				if (seen.has(k) || !free(n[0], n[1])) continue;
				seen.set(k, p); next.push(n);
			}
			ring = next;
		}
		return null;
	};

	while (left.length) {
		let at = left.findIndex(({ c }) => ducts[c.in] || (c.out && ducts[c.out]));
		if (at < 0) {
			// first chamber, or a part of the factory that is not connected to the rest
			at = left.findIndex(({ c }) => c.final);
			const entry = left.splice(at < 0 ? 0 : at, 1)[0], { c } = entry;
			let best = null;
			const spots = empty ? [[0, 0]] : [];
			if (!empty) for (let x = x0 - 3; x <= x1 + 3; x++) for (let y = y0 - 3; y <= y1 + 3; y++) spots.push([x, y]);
			for (const [x, y] of spots) for (let d = 0; d < 4; d++) {
				const pts = chamberTiles(x, y, d, c), [dx, dy] = DIRS[d];
				pts.push([x - dx, y - dy]);
				if (!pts.every(p => free(p[0], p[1]))) continue;
				const s = grow(...pts) + rand() * 1.5;
				if (!best || s < best.s) best = { s, x, y, d };
			}
			if (!best) return null;
			const { x, y, d } = best, [dx, dy] = DIRS[d];
			putChamber(x, y, d, entry);
			if (direct(c.in)) { const { s, i } = supplies[c.in].pop(); put(x - dx, y - dy, { kind: s.manual ? 'input' : 'synth', index: i, id: s.id, dir: d }); }
			else duct(x - dx, y - dy, c.in);
			continue;
		}
		const entry = left.splice(at, 1)[0], { c } = entry;
		let best = null;
		const ends = [];
		if (ducts[c.in]) ends.push([c.in, c.out, 1]);
		if (c.out && ducts[c.out] && c.in !== c.out) ends.push([c.out, c.in, -1]);
		for (const [near, far, sign] of ends) for (const [px, py] of ducts[near]) for (let d = 0; d < 4; d++) {
			const [dx, dy] = DIRS[d], x = px + dx, y = py + dy, ex = x + dx, ey = y + dy;
			if (!free(x, y)) continue;
			const dir = sign > 0 ? d : (d + 2) % 4;
			let pts = [[x, y]], path = [], cost = 0;
			if (!far) { pts = chamberTiles(x, y, dir, c); if (!pts.every(p => free(p[0], p[1]))) continue; }
			else if (!ducts[far]) { if (!free(ex, ey)) continue; pts.push([ex, ey]); }
			else {
				const e = map.get(K(ex, ey));
				if (!(e && e.kind === 'duct' && e.net === far)) {
					map.set(K(x, y), entry); path = pathTo(ex, ey, far); map.delete(K(x, y));
					if (!path) continue;
					pts.push(...path); cost = path.length * 0.8;
				}
			}
			const s = grow(...pts) + cost + rand() * 1.5;
			if (!best || s < best.s) best = { s, x, y, dir, far, path, ex, ey };
		}
		if (!best) return null;
		putChamber(best.x, best.y, best.dir, entry);
		if (best.far) {
			if (!ducts[best.far]) {
				if (direct(best.far) && best.far === c.in) { const { s, i } = supplies[best.far].pop(); put(best.ex, best.ey, { kind: s.manual ? 'input' : 'synth', index: i, id: s.id, dir: best.dir }); }
				else duct(best.ex, best.ey, best.far);
			} else for (const [x, y] of best.path) duct(x, y, best.far);
		}
	}

	const waiting = Object.keys(supplies).filter(n => supplies[n].length);
	while (waiting.length) {
		// the network with the least room goes first
		let pick = null;
		for (const net of waiting) {
			const spots = [], seen = new Set();
			for (const [x, y] of ducts[net]) for (let d = 0; d < 4; d++) {
				const [dx, dy] = DIRS[d], k = K(x + dx, y + dy);
				if (free(x + dx, y + dy)) { spots.push([x + dx, y + dy, (d + 2) % 4, seen.has(k)]); seen.add(k); }
			}
			const slack = seen.size - supplies[net].length;
			if (!pick || slack < pick.slack) pick = { net, spots, slack };
		}
		const { net, spots, slack } = pick;
		if (!spots.length) return null;
		let best = null;
		if (slack < 0) {
			for (const [x, y] of spots) {
				let open = 0, inside = 0;
				for (const [dx, dy] of DIRS) if (free(x + dx, y + dy) && !spots.some(p => p[0] === x + dx && p[1] === y + dy)) { open++; inside += x + dx >= x0 && x + dx <= x1 && y + dy >= y0 && y + dy <= y1; }
				if (open < 1) continue;
				const s = grow([x, y]) - open * 0.8 - inside * 0.7 + rand() * 2;
				if (!best || s < best.s) best = { s, x, y };
			}
			if (!best) return null;
			duct(best.x, best.y, net);
			continue;
		}
		for (const [x, y, d] of spots) { const s = grow([x, y]) + rand() * 0.8; if (!best || s < best.s) best = { s, x, y, d }; }
		const { s, i } = supplies[net].pop();
		put(best.x, best.y, { kind: s.manual ? 'input' : 'synth', index: i, id: s.id, dir: best.d });
		if (!supplies[net].length) waiting.splice(waiting.indexOf(net), 1);
	}

	const w = x1 - x0 + 1, h = y1 - y0 + 1;
	for (const it of items) { it.x -= x0; it.y -= y0; }
	if (!reachable(items, w, h)) return null;
	const nDucts = items.reduce((a, it) => a + (it.kind === 'duct'), 0);
	// outlets that belong together should be next to each other
	const ends = MIX ? items.filter(i => i.kind === 'gate' || i.kind === 'press') : [];
	const apart = ends.reduce((a, e) => a + Math.abs(e.x - ends[0].x) + Math.abs(e.y - ends[0].y), 0);
	return { items, w, h, area: w * h, tiles: items.length, ducts: nDucts, cost: w * h + items.length * 0.5 + Math.max(w, h) * 0.05 + apart * 1.5 };
}

/* people have to be able to walk up to the gates */
function reachable(items, w, h) {
	const map = new Map(items.map(i => [K(i.x, i.y), i])), reach = new Set([K(-1, -1)]), queue = [[-1, -1]];
	while (queue.length) {
		const [x, y] = queue.pop();
		for (const [dx, dy] of DIRS) {
			const nx = x + dx, ny = y + dy, k = K(nx, ny), item = map.get(k);
			if (nx < -1 || nx > w || ny < -1 || ny > h || reach.has(k) || (item && item.kind !== 'duct')) continue;
			reach.add(k); queue.push([nx, ny]);
		}
	}
	if (PORT) {
		// the open ends need a free way out for the pipe that will be connected later
		const out = new Set([K(-1, -1)]), todo = [[-1, -1]];
		while (todo.length) {
			const [x, y] = todo.pop();
			for (const [dx, dy] of DIRS) { const nx = x + dx, ny = y + dy, k = K(nx, ny); if (nx < -1 || nx > w || ny < -1 || ny > h || out.has(k) || map.has(k)) continue; out.add(k); todo.push([nx, ny]); }
		}
		if (items.some(it => it.port && !DIRS.some(([dx, dy]) => out.has(K(it.x + dx, it.y + dy))))) return false;
	}
	return !items.some(it => ['gate', 'press', 'input'].includes(it.kind) && !DIRS.some(([dx, dy]) => reach.has(K(it.x + dx, it.y + dy))));
}

/* parts of a plan that no duct connects */
function islands(plan) {
	const group = {};
	const find = x => group[x] === undefined ? x : find(group[x]);
	for (const c of plan.chambers) if (c.out && find(c.in) !== find(c.out)) group[find(c.in)] = find(c.out);
	const out = {};
	const at = net => out[find(net)] = out[find(net)] || { chambers: [], synths: [], nets: [] };
	for (const c of plan.chambers) at(c.in).chambers.push(c);
	for (const x of plan.synths) at(x.out).synths.push(x);
	return Object.values(out);
}

/* finished layouts next to each other, with a free lane in between only if people need it */
function pack(parts) {
	let best = null;
	for (const wide of [true, false]) for (const gap of [0, 1]) {
		const plan = { chambers: [], synths: [], nets: [] }, items = [];
		let offset = 0;
		parts.forEach((p, n) => {
			const c = plan.chambers.length, k = plan.synths.length, own = net => net && n + ':' + net;
			for (const i of p.layout.items) items.push({ ...i, x: i.x + (wide ? offset : 0), y: i.y + (wide ? 0 : offset), net: own(i.net), index: i.index === undefined ? undefined : i.index + (i.kind === 'synth' || i.kind === 'input' ? k : c) });
			offset += (wide ? p.layout.w : p.layout.h) + gap;
			plan.chambers.push(...p.plan.chambers.map(x => ({ ...x, in: own(x.in), out: own(x.out) })));
			plan.synths.push(...p.plan.synths.map(x => ({ ...x, out: own(x.out) })));
		});
		const w = Math.max(...items.map(i => i.x)) + 1, h = Math.max(...items.map(i => i.y)) + 1;
		if ((best && best.layout.area <= w * h) || !reachable(items, w, h)) continue;
		const l = { items, w, h, area: w * h, tiles: items.length, ducts: items.filter(i => i.kind === 'duct').length, cost: w * h + items.length * 0.5 + Math.max(w, h) * 0.05 };
		paint(l);
		if (items.some(i => i.kind === 'duct' && !i.color)) continue;
		best = { plan, layout: l };
	}
	return best;
}

function layout(plan, sink, ms, tries) {
	const rand = rng(7 + plan.synths.length * 31 + plan.chambers.length), end = Date.now() + ms;
	let best = null;
	for (let i = 0; i < tries && (i % 32 || Date.now() < end); i++) {
		const l = placeOnce(plan, kindsOf(sink), rand);
		if (l && (!best || l.cost < best.cost)) best = l;
	}
	if (best) paint(best);
	return best;
}

/* neighbouring networks need another pipe colour, otherwise their ducts would join */
const COLORS = ['green', 'blue', 'red', 'yellow', 'cyan', 'purple', 'orange'];
function paint(l) {
	const at = new Map(l.items.map(i => [K(i.x, i.y), i])), touch = {};
	for (const i of l.items) if (i.kind === 'duct') {
		touch[i.net] = touch[i.net] || new Set();
		for (const [dx, dy] of DIRS) { const o = at.get(K(i.x + dx, i.y + dy)); if (o && o.kind === 'duct' && o.net !== i.net) touch[i.net].add(o.net); }
	}
	const color = {};
	for (const net in touch) color[net] = COLORS.find(c => ![...touch[net]].some(o => color[o] === c));
	for (const i of l.items) if (i.kind === 'duct') i.color = color[i.net];
}

/* reads the networks back from the placed tiles by the rules of ducts.dm, without looking at the plan's network names */
function readBack(l, plan) {
	const at = new Map(l.items.map(i => [K(i.x, i.y), i]));
	const net = new Map();
	let n = 0;
	for (const i of l.items) if (i.kind === 'duct' && !net.has(i)) {
		const id = 'n' + n++, queue = [i];
		net.set(i, id);
		while (queue.length) {
			const c = queue.pop();
			for (const [dx, dy] of DIRS) { const o = at.get(K(c.x + dx, c.y + dy)); if (o && o.kind === 'duct' && o.color === c.color && !net.has(o)) { net.set(o, id); queue.push(o); } }
		}
	}
	// ports: [direction, supplies]. Facing: synthesizers and chambers push out of their front, gates pull through it, tanks pull from their right
	const ports = i => ({ synth: [[i.dir, 1]], input: [[i.dir, 1]], chamber: [[i.dir, 1], [(i.dir + 2) % 4, 0]], dose: [[i.dir, 1], [(i.dir + 2) % 4, 0]], gate: [[i.dir, 0]], press: [[i.dir, 0]], tank: [[(i.dir + 1) % 4, 1], [(i.dir + 3) % 4, 0]] })[i.kind] || [];
	const link = (i, want) => {
		const port = ports(i).find(p => p[1] === want);
		if (!port) return null;
		const [dx, dy] = DIRS[port[0]], o = at.get(K(i.x + dx, i.y + dy));
		if (!o) return null;
		if (o.kind === 'duct') return net.get(o);
		if (!ports(o).some(p => p[1] !== want && p[0] === (port[0] + 2) % 4)) return null;
		const pair = want ? [i, o] : [o, i];
		return 'd' + pair[0].x + ',' + pair[0].y;
	};
	const f = { fixed: fixed(plan), synths: [], chambers: [], sinks: [], tanks: [] };
	for (const i of l.items) {
		if (i.kind === 'synth' || i.kind === 'input') f.synths.push({ id: i.id, out: link(i, 1), manual: i.kind === 'input' });
		if (i.kind === 'chamber') { const o = plan.chambers[i.index].o; f.chambers.push({ in: link(i, 0), out: link(i, 1), req: o.req, cat: o.cat, temp: o.temp, warm: o.warm, target: i.id }); if (PORT === 'duct' && plan.chambers[i.index].final) f.sinks.push({ in: link(i, 1), target: i.id, only: true }); }
		if (i.kind === 'tank' && (PORT || (MIX && !isMix(i.id)))) { f.tanks.push({ in: link(i, 0), out: link(i, 1), id: i.id }); if (PORT) f.sinks.push({ in: link(i, 1), target: i.id, only: true }); continue; }
		if (i.kind === 'press' || i.kind === 'tank' || (i.kind === 'gate' && !l.items.some(t => t.kind === 'tank' && (!MIX || isMix(t.id))))) f.sinks.push(outlet(link(i, 0), i.id, i.kind));
		if ((i.kind === 'gate' || i.kind === 'dose') && !link(i, 0)) throw new Error('gate without a source');
	}
	if ([...f.synths.map(s => s.out), ...f.chambers.flatMap(c => [c.in, c.out]), ...f.sinks.map(s => s.in), ...f.tanks.flatMap(t => [t.in, t.out])].some(x => !x)) throw new Error('machine without a connection');
	return f;
}

/* ---------- search ---------- */

function search(targets, sink) {
	const rand = rng(11), sinkTiles = kindsOf(sink).length, pool = new Map();
	const visit = choice => {
		const chambers = expand(targets, choice);
		if (chambers.length > 26) return null;
		const key = chambers.map(c => c.key + '=' + optionsOf(c.key).indexOf(c.o)).sort().join('|');
		if (pool.has(key)) return pool.get(key);
		let best = null;
		const consider = merges => {
			const plan = wire(chambers, merges), e = estimate(plan, sinkTiles);
			if (!best || e.tiles < best.tiles) best = { plan, merges, ...e };
			return e;
		};
		consider([]); consider('grid');
		if (chambers.length > 1 && chambers.length < 12) {
			// share synthesizers between two networks when that saves tiles
			let merges = [], base = estimate(wire(chambers, merges), sinkTiles).tiles;
			for (let step = 0; step < 6; step++) {
				let win = null;
				for (let a = 0; a < chambers.length; a++) for (let b = a + 1; b < chambers.length; b++) {
					const m = [...merges, [chambers[a].key, chambers[b].key]], e = consider(m);
					if (e.tiles < base) { base = e.tiles; win = m; }
				}
				if (!win) break;
				merges = win;
			}
		}
		best.choice = { ...choice }; best.chambers = chambers;
		best.bad = chambers.filter(c => !c.o.ok).length;
		pool.set(key, best);
		return best;
	};
	const goals = [s => s.tiles * 100 - s.rate * 0.1, s => -s.rate / s.tiles * 1000, s => -s.rate * 10 + s.tiles].map(g => s => g(s) + s.bad * 1e4);
	for (const goal of goals) for (let start = 0; start < 5; start++) {
		let choice = {}, cur = visit(choice);
		if (start && cur) { for (const c of cur.chambers) choice[c.key] = rand() * optionsOf(c.key).length | 0; cur = visit(choice) || cur; }
		for (let round = 0; round < 4 && cur; round++) {
			let improved = false;
			for (const key of cur.chambers.map(c => c.key)) {
				const n = optionsOf(key).length;
				for (let i = 0; i < n; i++) {
					const next = visit({ ...cur.choice, [key]: i });
					if (next && goal(next) < goal(cur) - 1e-6) { cur = next; improved = true; }
				}
			}
			if (!improved) break;
		}
	}
	return { pool: [...pool.values()], goals };
}

function boost(plan, targets, first, end) {
	// add one machine at a time as long as it buys a real speed up
	let cur = plan, now = first;
	const steps = [plan];
	const limit = plan.synths.length + plan.chambers.length + 14;
	while (cur.synths.length + cur.chambers.length < limit && Date.now() < end) {
		let win = null;
		const moves = [];
		cur.synths.forEach((s, i) => { if (cur.synths.findIndex(o => o.id === s.id && o.out === s.out) === i) moves.push({ ...cur, synths: [...cur.synths, { ...s }] }); });
		cur.chambers.forEach((c, i) => { if (!isMix(c.id) && cur.chambers.findIndex(o => o.o === c.o && o.id === c.id) === i) moves.push({ ...cur, chambers: [...cur.chambers, { ...c }] }); });
		// or everything the slowest product is waiting for in one go
		let slow = Object.keys(now.per).sort((a, b) => now.per[a].rate - now.per[b].rate)[0];
		if (MIX) {
			const wait = Object.assign({}, ...now.res.chambers.filter((_, i) => isMix(cur.chambers[i].id)).map(c => c.wait));
			slow = Object.keys(wait).sort((a, b) => wait[b] - wait[a])[0] || slow;
		}
		const busy = cur.synths.filter((s, i) => cur.synths.findIndex(o => o.id === s.id && o.out === s.out) === i && now.res.synths.filter((_, n) => cur.synths[n].id === s.id && cur.synths[n].out === s.out).every(u => u.use > 2));
		const last = cur.chambers.find(c => (MIX || c.final) && c.id === slow), feeds = cur.chambers.filter((c, i) => !c.final && last.o.ext.includes(c.id) && cur.chambers.findIndex(o => o.id === c.id) === i);
		for (const c of [[], [last], feeds, [last, ...feeds]]) for (const s of [[], busy]) if (c.length + s.length > 1) moves.push({ ...cur, chambers: [...cur.chambers, ...c.map(x => ({ ...x }))], synths: [...cur.synths, ...s.map(x => ({ ...x }))] });
		const size = m => m.synths.length + m.chambers.length;
		for (const m of moves) {
			if (size(m) > limit) continue;
			const j = judgeAll(toFactory(m), targets, 160, 70);
			if (j.ok && j.rate >= now.rate * 1.06 && (!win || (j.rate - now.rate) / (size(m) - size(cur)) > (win.j.rate - now.rate) / (size(win.m) - size(cur)))) win = { m, j };
		}
		// some bottlenecks need two machines at once
		if (!win) {
			const by = moves.map(m => ({ m, j: judgeAll(toFactory(m), targets, 160, 70) })).filter(x => x.j.ok).sort((a, b) => b.j.rate - a.j.rate).slice(0, 4);
			for (let a = 0; a < by.length; a++) for (let b = a + 1; b < by.length; b++) {
				const extra = m => ({ s: m.synths.slice(cur.synths.length), c: m.chambers.slice(cur.chambers.length) });
				const x = extra(by[a].m), y = extra(by[b].m);
				const m = { ...cur, synths: [...cur.synths, ...x.s, ...y.s], chambers: [...cur.chambers, ...x.c, ...y.c] };
				const j = judgeAll(toFactory(m), targets, 160, 70);
				if (j.ok && j.rate >= now.rate * 1.15 && (!win || j.rate > win.j.rate)) win = { m, j };
			}
			if (!win) break;
		}
		cur = win.m; now = win.j;
		steps.push(cur);
	}
	return steps;
}

function finish(plan, targets, sink, ms) {
	const parts = islands(plan), lone = layout(plan, sink, parts.length > 1 ? ms / 2 : ms, 6000);
	let best = lone && { plan, layout: lone };
	if (parts.length > 1) {
		const done = parts.map(p => ({ plan: p, layout: layout(p, sink, ms / 2 / parts.length, 6000) }));
		const packed = done.every(p => p.layout) && pack(done);
		if (packed && (!best || packed.layout.cost < best.layout.cost)) best = packed;
	}
	return best && check(best.plan, best.layout, targets);
}

/* the slow checks: does it clog up later, does it recover from a messy start */
const lasts = (factory, targets) => judge(factory, targets, 3700, 3300).ok && recovers(factory, targets);

function check(plan, l, targets) {
	const factory = readBack(l, plan);
	const worst = judgeAll(factory, targets, 260, 120);
	const early = worst.purity;
	if (MIX) {
		const late = judge(factory, targets, 1800, 900, 2, true), end = judge(factory, targets, 3700, 3300);
		// rounding can shift the ratio inside a press bit by bit
		const exact = end.res.pills.every(pills => pills.filter(p => p.some(([id, v]) => Math.abs(v - MIX.doses[id]) > 0.08)).length <= pills.length * 0.04);
		worst.ok = worst.ok && late.ok && end.ok && exact && recovers(factory, targets);
		worst.purity = late.purity; worst.clean = late.clean;
		for (const id in worst.per) { worst.per[id].purity = late.per[id].purity; worst.per[id].clean = late.per[id].clean; }
	} else if (worst.ok && !lasts(factory, targets)) worst.ok = false;
	const matter = l.items.reduce((a, i) => a + COST[i.kind], 0);
	return { plan, layout: l, factory, mix: MIX, sink: SINK, early, ...worst, matter, perTile: worst.rate / l.area };
}

const BEST = {
	compact: c => c.layout.area * 1e6 - c.rate * 100 + c.layout.tiles,
	balanced: c => -c.perTile,
	fast: c => -c.rate * 100 + c.layout.area,
};

/* splits chemicals into groups of at most `most`, with sums as even as possible */
function divide(ids, dose, most) {
	const n = Math.ceil(ids.length / most), groups = Array.from({ length: n }, () => []), sum = g => g.reduce((a, id) => a + dose[id], 0);
	for (const id of ids.slice().sort((a, b) => dose[b] - dose[a])) groups.filter(g => g.length < most).sort((a, b) => sum(a) - sum(b) || a.length - b.length)[0].push(id);
	return groups;
}

/* doses: units of each chemical in one pill, or just the ratio when it goes to a gate */
function mixture(targets, doses, sink) {
	const dose = {}, press = sink === 'press', sum = g => g.reduce((a, id) => a + dose[id], 0);
	for (const id of targets) dose[id] = Math.min(50, Math.max(1, Math.round(doses && doses[id] || 10)));
	let groups = divide(targets, dose, press ? 3 : 5);
	const most = Math.max(...groups.map(sum));
	if (most > 50) for (const id of targets) dose[id] = Math.max(1, Math.floor(dose[id] * 50 / most));
	else if (!press) {
		const gcd = (a, b) => b ? gcd(b, a % b) : a, g = targets.map(id => dose[id]).reduce(gcd), m = Math.floor(50 / (most / g));
		for (const id of targets) dose[id] = dose[id] / g * m;
	}
	if (press && groups.some(g => sum(g) < 5)) return null;
	// full pills of the same size can come out of one press, one after the other
	const chain = press && groups.length > 1 && groups.every(g => g.length === 3 && sum(g) === sum(groups[0])) && sum(targets) <= 200;
	const pill = sum(groups[0]), set = groups.length;
	if (chain) groups = [groups.flat()];
	const out = { doses: dose, sets: chain ? set : 1, groups: {} };
	groups.forEach((g, i) => out.groups['mix' + (i + 1)] = {
		targets: g, press: press ? chain ? pill : sum(g) : 0,
		o: { inl: [], ext: g, req: g.map(id => [id, dose[id]]), cat: [], temp: 300, buf: [], rate: 1e3, purity: 1, clean: 1, ok: true, tight: true, robust: true, hazards: [] },
	});
	return out;
}

/*
 * Every catalyst is one more button for the player. Chambers ask for all catalysts at once and for the rest one after another, so
 * more catalysts are faster, but often a chamber waits for something else anyway. This swaps the settings of each chamber for the
 * ones with the fewest catalysts, as long as the factory still works. A saved button may cost `price` of the speed, and `floor` of it has to stay. The machines stay the same.
 */
function simplify(f, targets, [price, floor]) {
	const things = o => [...o.req, ...o.cat].map(x => x[0]).sort().join(), size = o => o.cat.length + (o.warm ? 0.5 : 0);
	const mix = MIX, sink = SINK;
	MIX = f.mix; SINK = f.sink;
	const all = MIX ? Object.keys(MIX.groups) : targets, chambers = f.plan.chambers;
	const alike = o => c => c.o === o, seen = [...new Set(chambers.map(c => c.o))], swaps = [];
	for (const o of seen) {
		const { id, final } = chambers.find(alike(o));
		if (isMix(id)) continue;
		const list = options(id, !final).flatMap(x => x.plain ? [x, plain(x)] : [x]).filter(x => things(x) === things(o) && size(x) < size(o));
		if (list.length) swaps.push({ from: o, list: list.sort((a, b) => size(a) - size(b) || b.rate - a.rate) });
	}
	const apply = done => ({ ...f.plan, chambers: chambers.map(c => { const s = done.find(x => x.from === c.o); return s ? { ...c, o: s.to } : c; }) });
	const full = done => { const x = check(apply(done), f.layout, all); return x.ok && x.rate >= f.rate * floor * 0.98 && x.purity >= Math.min(f.purity, 0.99) - 0.004 && x.clean >= f.clean - 0.003 ? { ...f, ...x } : null; };
	// the ones that save the most buttons go first
	const done = [];
	let now = f.rate, best = null;
	for (const { from, list } of swaps.sort((a, b) => size(b.from) - size(b.list[0]) - size(a.from) + size(a.list[0]))) for (const to of list.slice(0, 4)) {
		const s = { from, to }, j = judgeAll(readBack(f.layout, apply([...done, s])), all, 260, 120);
		if (j.ok && j.clean >= f.clean - 0.003 && j.rate >= Math.max(now * (1 - price * (size(from) - size(to))), f.rate * floor)) { done.push(s); now = Math.min(now, j.rate); break; }
	}
	while (done.length && !(best = full(done))) done.pop();
	MIX = mix; SINK = sink;
	return best || f;
}
// with catalysts for speed: the fast design keeps every one that helps, the others only those that are worth the click
const TRADE = { compact: [0.03, 0.7], balanced: [0.03, 0.7], fast: [0.005, 0.95] }, LEAST = [1, 0];

/* returns { compact, balanced, fast }, each a finished and simulated design. opts.quick = use catalysts to make chambers faster */
function design(targets, opts = {}) {
	QUICK = !!opts.quick;
	let d = draft(targets, opts);
	if (!QUICK && (d.error || !d.compact.ok)) {
		// it does not work with the simplest settings, so take the usual ones and remove what can go
		QUICK = true;
		const other = draft(targets, opts);
		if (!other.error && (d.error || other.compact.ok)) d = other;
	}
	if (d.error) return d;
	QUICK = true;
	for (const k in TRADE) if (d[k].ok) d[k] = simplify(d[k], targets, opts.quick ? TRADE[k] : LEAST);
	// other settings can turn the order around
	if (d.compact.ok) {
		if (d.compact.perTile >= d.balanced.perTile) d.balanced = d.compact;
		for (const f of [d.compact, d.balanced]) if (f.rate > d.fast.rate) d.fast = f;
	}
	return d;
}
function draft(targets, opts) {
	MIX = null;
	STRICT = opts.strict !== false;
	if (opts.single) return collected(targets, opts);
	const d = choose(targets, opts);
	// when no bigger factory works out, two of the same are the way to go faster
	if (d.fast && d.fast.ok && d.fast.rate < d.compact.rate * 1.3) {
		const two = pack([d.fast, d.fast]), f = two && check(two.plan, two.layout, targets);
		if (f && f.ok && f.rate > d.fast.rate * 1.3) d.fast = { ...f, twin: true };
	}
	return d;
}

/* the best small factories for one chemical, with an open end */
function blocks(id, ms) {
	const key = id + STRICT + QUICK;
	if (BLOCKS[key]) return BLOCKS[key];
	const mix = MIX;
	let found = [];
	MIX = null;
	for (const kind of ['duct', 'tank']) {
		if (found.some(f => f.ok)) break;
		PORT = kind;
		const d = together([id], { strict: STRICT, sink: 'tank', ms });
		if (!d.error && (d.compact.ok || !found.length)) found = [...new Set([d.compact, d.balanced, d.fast])];
	}
	PORT = false; MIX = mix;
	return BLOCKS[key] = found;
}

function turned(l) {
	const out = [];
	for (let k = 0; k < 8; k++) {
		let items = l.items.map(i => ({ ...i })), w = l.w, h = l.h;
		if (k > 3) items = items.map(i => { const d = (4 - i.dir) % 4; return { ...i, x: w - 1 - i.x, dir: i.dir === undefined ? undefined : i.kind === 'tank' ? (d + 2) % 4 : d }; });
		for (let t = 0; t < k % 4; t++) { items = items.map(i => ({ ...i, x: h - 1 - i.y, y: i.x, dir: i.dir === undefined ? undefined : (i.dir + 3) % 4 })); [w, h] = [h, w]; }
		out.push({ items, w, h });
	}
	return out;
}

/* puts finished blocks around the mixing chambers and pipes every open end to them */
function assemble(parts, rand) {
	const map = new Map(), items = [], bus = new Set();
	let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
	const put = i => { map.set(K(i.x, i.y), i); items.push(i); if (i.port) bus.add(K(i.x, i.y)); x0 = Math.min(x0, i.x); x1 = Math.max(x1, i.x); y0 = Math.min(y0, i.y); y1 = Math.max(y1, i.y); };
	const route = (from, taken) => {
		const seen = new Map([[K(from[0], from[1]), null]]);
		let ring = [from];
		for (let depth = 0; depth < 40 && ring.length; depth++) {
			const next = [];
			for (const p of ring) for (const [dx, dy] of DIRS) {
				const n = [p[0] + dx, p[1] + dy], k = K(n[0], n[1]);
				if (bus.has(k)) { const out = []; for (let q = p; q !== from; q = seen.get(K(q[0], q[1]))) out.push(q); return out; }
				if (seen.has(k) || map.has(k) || taken.has(k) || n[0] < x0 - 8 || n[0] > x1 + 8 || n[1] < y0 - 8 || n[1] > y1 + 8) continue;
				seen.set(k, p); next.push(n);
			}
			ring = next;
		}
		return null;
	};
	const [first, ...rest] = parts;
	for (const i of first.shapes[0].items) put({ ...i });
	for (let i = rest.length - 1; i > 0; i--) { const j = rand() * (i + 1) | 0; if (rest[i].mixer === rest[j].mixer) [rest[i], rest[j]] = [rest[j], rest[i]]; }
	for (const part of rest) {
		const spots = [];
		for (const s of part.shapes) for (let x = x0 - s.w - 1; x <= x1 + 2; x++) for (let y = y0 - s.h - 1; y <= y1 + 2; y++) {
			const w = Math.max(x1, x + s.w - 1) - Math.min(x0, x) + 1, h = Math.max(y1, y + s.h - 1) - Math.min(y0, y) + 1;
			const cost = w * h + Math.abs(w - h) * 0.6 + rand() * 6;
			if (spots.length > 11 && cost >= spots[11].cost) continue;
			if (s.items.some(i => map.has(K(i.x + x, i.y + y)))) continue;
			spots.push({ cost, s, x, y }); spots.sort((a, b) => a.cost - b.cost); spots.length = Math.min(spots.length, 12);
		}
		let best = null;
		for (const { cost, s, x, y } of spots) {
			const own = s.items.map(i => ({ ...i, x: i.x + x, y: i.y + y })), taken = new Set(own.map(i => K(i.x, i.y))), pipes = [];
			let good = true;
			for (const p of own) if (p.port && good) { const way = route([p.x, p.y], taken); if (!way) { good = false; break; } for (const [a, b] of way) if (!taken.has(K(a, b))) { taken.add(K(a, b)); pipes.push([a, b]); } }
			if (!good) continue;
			const xs = [x0, x1, ...own.map(i => i.x), ...pipes.map(p => p[0])], ys = [y0, y1, ...own.map(i => i.y), ...pipes.map(p => p[1])];
			const total = cost + (Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1) + pipes.length * 0.8;
			if (!best || total < best.total) best = { total, own, pipes };
		}
		if (!best) return null;
		for (const i of best.own) put(i);
		for (const [x, y] of best.pipes) put({ kind: 'duct', net: 'mix', port: true, x, y });
	}
	const w = x1 - x0 + 1, h = y1 - y0 + 1;
	for (const i of items) { i.x -= x0; i.y -= y0; }
	if (!reachable(items, w, h)) return null;
	const ends = items.filter(i => i.kind === 'gate' || i.kind === 'press'), apart = ends.reduce((a, e) => a + Math.abs(e.x - ends[0].x) + Math.abs(e.y - ends[0].y), 0);
	const l = { items, w, h, area: w * h, tiles: items.length, ducts: items.filter(i => i.kind === 'duct').length, cost: w * h + items.length * 0.5 + Math.max(w, h) * 0.05 + apart * 1.5 };
	paint(l);
	return items.some(i => i.kind === 'duct' && !i.color) ? null : l;
}

/* one block per chemical around the mixing chambers: bigger than sharing pipes, but it works for long lists */
function modular(targets, sink, ms) {
	const t0 = Date.now(), own = {};
	for (const t of targets) { own[t] = blocks(t, 1300); if (!own[t].length) return []; }
	const speed = b => b.rate / MIX.doses[b.plan.chambers.find(c => c.final).id];
	const levels = [0, ...targets.flatMap(t => own[t].map(speed))].sort((a, b) => a - b), top = Math.min(...targets.map(t => Math.max(...own[t].map(speed))));
	const sets = new Map();
	for (const level of levels) if (level <= top + 1e-9) {
		const pick = targets.map(t => own[t].filter(b => speed(b) >= level - 1e-9).sort((a, b) => a.layout.area - b.layout.area)[0]);
		sets.set(pick.map((b, i) => own[targets[i]].indexOf(b)).join(), pick);
	}
	// the slowest, the fastest and one in between are enough to choose from
	const all = [...sets.values()], some = [...new Set([all[0], all[all.length >> 1], all[all.length - 1]])], out = [];
	const until = Date.now() + Math.max(1500, ms - (Date.now() - t0));
	some.forEach((pick, n) => {
		const plan = { chambers: [], synths: [], nets: [] }, parts = [], kinds = kindsOf(sink);
		for (const id in MIX.groups) {
			const items = [{ kind: 'duct', net: 'mix', port: true, x: 0, y: 0 }, { kind: 'chamber', index: plan.chambers.length, id, dir: 0, x: 0, y: 1 }];
			kinds.forEach((kind, i) => items.push({ kind, index: plan.chambers.length, id, dir: kind === 'dose' ? 0 : kind === 'tank' ? 3 : 2, x: 0, y: i + 2 }));
			plan.chambers.push({ id, final: true, o: MIX.groups[id].o, in: 'mix', out: null });
			parts.push({ mixer: true, shapes: turned({ items, w: 1, h: items.length }) });
		}
		pick.forEach((b, i) => {
			const c = plan.chambers.length, k = plan.synths.length, net = x => x && (x === 'mix' ? x : i + ':' + x);
			plan.chambers.push(...b.plan.chambers.map(x => ({ ...x, final: false, in: net(x.in), out: x.final ? 'mix' : net(x.out) })));
			plan.synths.push(...b.plan.synths.map(x => ({ ...x, out: net(x.out) })));
			parts.push({ mixer: false, shapes: turned({ ...b.layout, items: b.layout.items.map(x => ({ ...x, net: net(x.net), color: undefined, index: x.index === undefined ? undefined : x.index + (x.kind === 'synth' || x.kind === 'input' ? k : c) })) }) });
		});
		const rand = rng(5 + n), end = Date.now() + (until - Date.now()) / (some.length - n);
		let best = null;
		while (Date.now() < end) { const l = assemble(parts, rand); if (l && (!best || l.cost < best.cost)) best = l; }
		if (best) out.push(check(plan, best, targets));
	});
	return out;
}

function collected(targets, opts) {
	const missing = targets.filter(t => !options(t));
	if (missing.length) return { error: 'no recipe', missing };
	const mix = mixture(targets, opts.doses, opts.sink), found = [], one = targets.length === 1, ms = opts.ms || 6000;
	if (!mix) return { error: 'small pill' };
	const outlets = f => f.layout.items.filter(i => i.kind === 'gate' || i.kind === 'press').length;
	// a lone chemical only needs the mixing chamber once several chambers make it
	if (one) found.push(together(targets, { ...opts, ms: ms / 2 }));
	MIX = mix;
	if (targets.length < 7) found.push(together(Object.keys(mix.groups), { ...opts, ms: ms / 2 }));
	found.push(...modular(targets, opts.sink || 'gate', ms / 2).map(f => ({ compact: f })));
	MIX = null;
	const all = found.flatMap(d => [d.compact, d.balanced, d.fast]).filter(f => f && (!one || outlets(f) === 1)), ok = all.filter(f => f.ok);
	if (!all.length) return { error: (found.find(d => d.error) || {}).error || 'nothing works' };
	const out = { pure: ok.length > 0, ms: found.reduce((a, d) => a + (d.ms || 0), 0) };
	for (const k in BEST) out[k] = (ok.length ? ok : all).slice().sort((a, b) => BEST[k](a) - BEST[k](b))[0];
	return out;
}

function choose(targets, opts) {
	const ms = opts.ms || 6000;
	if (targets.length < 2) return together(targets, opts);
	const whole = together(targets, { ...opts, ms: ms * 0.6 });
	if (whole.missing) return whole;
	// the other way: every chemical gets a factory of its own
	const t0 = Date.now(), own = targets.map(t => together([t], { ...opts, ms: ms * 0.4 / targets.length }));
	const split = {};
	if (!own.some(o => o.error)) for (const k in BEST) {
		const packed = pack(own.map(o => o[k]));
		if (packed) split[k] = { ...check(packed.plan, packed.layout, targets), split: true };
	}
	if (!split.compact) return whole;
	const all = [...['compact', 'balanced', 'fast'].map(k => whole[k]), ...Object.values(split)].filter(Boolean), ok = all.filter(d => d.ok);
	const out = { pure: ok.length > 0, ms: (whole.ms || 0) + Date.now() - t0 };
	for (const k in BEST) out[k] = (ok.length ? ok : all).slice().sort((a, b) => BEST[k](a) - BEST[k](b))[0];
	return out;
}

function together(targets, opts) {
	STRICT = opts.strict !== false;
	const sink = SINK = opts.sink || 'gate', budget = opts.ms || 6000, t0 = Date.now();
	const missing = targets.filter(t => !options(t));
	if (missing.length) return { error: 'no recipe', missing };
	const { pool, goals } = search(targets, sink);
	if (!pool.length) return { error: 'too big' };
	const picked = new Set();
	for (const goal of goals) pool.slice().sort((a, b) => goal(a) - goal(b)).slice(0, 14).forEach(x => picked.add(x));
	const tested = [];
	for (const x of picked) {
		if (Date.now() - t0 > budget * 0.45 && tested.some(y => y.j.ok)) break;
		const plans = [x.plan];
		if (x.chambers.length > 1) plans.push(wire(x.chambers, 'grid'), wire(x.chambers, []));
		for (const plan of plans) { const j = judgeAll(toFactory(plan), targets, 200, 90); if (j.ok && !recovers(toFactory(plan), targets)) j.ok = false; tested.push({ plan, j, tiles: estimate(plan, kindsOf(sink).length).tiles }); if (j.ok && plan === x.plan) break; }
	}
	let good = tested.filter(x => x.j.ok);
	const pure = good.length > 0;
	if (!pure) good = tested.filter(x => x.j.rate > 0.3).sort((a, b) => a.j.hazards.length - b.j.hazards.length || b.j.purity * b.j.clean - a.j.purity * a.j.clean).slice(0, 3);
	if (!good.length) return { error: 'nothing works' };
	const smallest = good.slice().sort((a, b) => a.tiles - b.tiles || b.j.rate - a.j.rate);
	const fastest = good.slice().sort((a, b) => b.j.rate - a.j.rate || a.tiles - b.tiles);
	const cand = [];
	const push = (plan, ms) => { const f = finish(plan, targets, sink, ms); if (f) cand.push(f); return f; };
	const slice = budget * 0.06;
	for (const x of new Set([...smallest.slice(0, 3), ...good.slice().sort((a, b) => b.j.rate / b.tiles - a.j.rate / a.tiles).slice(0, 2), fastest[0]])) push(x.plan, slice);
	// scale up from the fastest, the densest and the cleanest starting points
	const dense = l => l.slice().sort((a, b) => b.j.rate / b.tiles - a.j.rate / a.tiles), spotless = good.filter(x => x.j.clean > 0.998 && x.j.purity > 0.995);
	const starts = pure ? [...new Set([dense(spotless)[0], fastest[0], dense(good)[0], spotless.sort((a, b) => b.j.rate - a.j.rate)[0]].filter(Boolean))] : [];
	const from = Date.now();
	for (const [n, x] of starts.entries()) {
		// the biggest step that also survives the long checks
		const steps = boost(x.plan, targets, x.j, from + (t0 + budget * 0.85 - from) * (n + 1) / starts.length);
		let i = steps.length - 1;
		while (i > 0 && !lasts(toFactory(steps[i]), targets)) i--;
		if (i > 0) push(steps[i], slice * 1.5);
	}
	// all of them failed the long checks: keep trying the others
	for (const x of smallest) { if (cand.some(c => c.ok) || Date.now() - t0 > budget) break; push(x.plan, slice); }
	const done = cand.filter(c => c.ok).length ? cand.filter(c => c.ok) : cand;
	if (!done.length) return { error: 'no layout' };
	const by = f => done.slice().sort((a, b) => f(a) - f(b))[0];
	return {
		pure, ms: Date.now() - t0,
		compact: by(BEST.compact), balanced: by(BEST.balanced), fast: by(BEST.fast),
	};
}

root.Solver = { load, design, blocks, options, DIRS, COST, SINKS, readBack };
})(typeof module !== 'undefined' ? module.exports : self);
