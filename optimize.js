/*
 * Offline search for the best reaction chamber settings of every chemical.  node optimize.js [name filter]
 * For each chemical it tries which sub chemicals to mix in the same chamber, the buffer, batch size, temperature
 * and which reagents to keep as catalysts, and runs every idea through engine.js. Results go to recipes.json.
 */
const fs = require('fs'), path = require('path'), os = require('os'), { fork } = require('child_process');
const { Engine } = require('./engine.js');
const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data.json')));
const sheet = JSON.parse(fs.readFileSync(path.join(__dirname, 'sheet.json')));
Engine.load(data);
const R = data.reagents, SYNTH = new Set(data.synth);
const byName = {};
for (const id in R) byName[R[id].name] = byName[R[id].name] || id;

const EXCLUDED = /^(mix_virus|food|drink|glitter_pigmentation|pair_|feed_|reagent_explosion|maint_tar2)|competitive|_oxygen$|salbutamol_to|albuterol_to|\/alt$|spraytan2|glucose|mine_salve2|carpet/;
const usable = data.reactions.filter(r => !/^(drinks_|food)/.test(r.file) && Object.keys(r.out).length && !EXCLUDED.test(r.id));
// easier to bring along than to make
const NATURAL = new Set(['toxin/plasma', 'water/holywater']);
const makers = {};
for (const r of usable) for (const o in r.out) if (!r.in[o] && !r.cat[o] && !SYNTH.has(o) && !NATURAL.has(o)) (makers[o] = makers[o] || []).push(r);
// blood turns unstable mutagen into more blood. The chamber keeps this much for itself, it only has to be poured in once
const SEED = 5;
makers.blood = data.reactions.filter(r => r.id === 'mix_virus/mix_virus_2');

function leaves(id, seen = []) {
	if (SYNTH.has(id)) return 0;
	if (!makers[id] || seen.includes(id)) return 20;
	return Math.min(...makers[id].map(r => cost(r, [...seen, id])));
}
function cost(r, seen) { return 1 + Object.keys({ ...r.in, ...r.cat }).reduce((a, k) => a + leaves(k, seen) + 0.1, 0); }
const best = {};
for (const id in makers) best[id] = makers[id].slice().sort((a, b) => cost(a, [id]) - cost(b, [id]))[0];
const cyclic = (id, seen = []) => seen.includes(id) || (best[id] ? Object.keys(best[id].in).some(k => cyclic(k, [...seen, id])) : false);

/* every way to pick sub chemicals that are mixed in the same chamber */
function inlineSets(target) {
	const sets = new Map();
	const grow = inl => {
		const key = [...inl].sort().join();
		if (sets.has(key) || sets.size > 40) return;
		sets.set(key, inl);
		for (const id of [target, ...inl]) for (const k of Object.keys(best[id].in)) {
			if (!SYNTH.has(k) && best[k] && !inl.includes(k) && k !== target) grow([...inl, k]);
		}
	};
	grow([]);
	const all = [...sets.values()].sort((a, b) => b.length - a.length);
	if (all.length <= 12) return all;
	return [...all.slice(0, 7), ...all.slice(-5)];
}

/* reagents that go into the chamber for one run of the target reaction */
function inputs(target, inl) {
	const need = {}, cat = {};
	const add = (id, amount) => {
		if (id === target || inl.includes(id)) {
			const r = best[id], runs = amount / r.out[id];
			for (const k in r.cat) cat[k] = Math.max(cat[k] || 0, k === id ? SEED : r.cat[k]);
			for (const k in r.in) add(k, runs * r.in[k]);
		} else need[id] = (need[id] || 0) + amount;
	};
	add(target, best[target].out[target]);
	for (const k in cat) if (inl.includes(k)) return null;
	return { need, cat };
}

const nice = v => Math.abs(v - Math.round(v)) < 1e-6;
function build(target, mix, c) {
	const req = [], cat = {};
	for (const k in mix.cat) cat[k] = k === target ? SEED : 1;
	for (const [k, v] of c.buf) cat[k] = (cat[k] || 0) + v;
	for (const k in mix.need) {
		const v = mix.need[k] * c.scale;
		if (c.mode === 'all' || (c.mode !== 'none' && c.mode !== k) || cat[k]) cat[k] = Math.max(1, Math.ceil(v - 1e-6)) + Math.round(cat[k] || 0);
		else { if (!nice(v) || v < 1) return null; req.push([k, Math.round(v)]); }
	}
	const cats = Object.entries(cat).map(([k, v]) => [k, Math.max(1, Math.round(v))]);
	if ([...cats, ...req].reduce((a, x) => a + x[1], 0) > 196 || [...cats, ...req].some(x => x[1] > 100)) return null;
	if (c.lead) req.sort((a, b) => (b[0] === c.lead) - (a[0] === c.lead));
	return { in: 'g', out: 'o', req, cat: cats, temp: c.temp, target, warm: c.buf.length && c.temp !== 300 ? c.buf.map(b => b[0]) : undefined };
}
/* hard = what happens in a real factory: other chambers need a while to deliver and synthesizers are shared */
function factory(ch, target, hard, late) {
	const ids = new Set([...ch.req, ...ch.cat].map(x => x[0]));
	return { synths: [...ids].map((id, i) => ({ id, out: 'g', manual: !SYNTH.has(id), once: id === target ? SEED : undefined, purity: best[id] && target === 'blood' ? 1 : undefined, delay: late > 0 ? i * late % 41 + 1 : hard && !SYNTH.has(id) && best[id] ? 40 : 0, rate: hard && (hard + i) % 2 ? 2 : 5, ...(late && late.id === id ? { delay: 100 } : late && late.id ? { delay: 0 } : {}) })), chambers: [ch], sinks: [{ in: 'o', target }] };
}
const harmful = res => Object.keys(res.hazards).some(k => /^(overheat|impure|effect)/.test(k));
function score(res) {
	const s = res.sinks[0];
	if (!(s.rate > 0.005)) return -1000;
	const junk = Object.values(s.startJunk).reduce((a, b) => a + b, 0) / Math.max(s.total, 1);
	const bad = (1 - s.purity) * 100 + (1 - s.clean) * 100 + (harmful(res) ? 60 : 0) + (junk > 0.05 ? 5 : 0);
	return s.purity >= 0.99 && s.clean >= 0.99 && !harmful(res) ? s.rate * 60 - bad : -bad;
}

/* the tests a setting has to pass before it is recommended */
function trials(target, bufs) {
	const good = x => x.sinks[0].purity >= 0.985 && x.sinks[0].clean >= 0.985 && x.sinks[0].rate > 0.05 && !harmful(x);
	// does it recover when the machines were switched on one after another, or when one ingredient comes much later than the rest?
	const recovers = ch => [...new Set([...ch.req, ...ch.cat].map(x => x[0]))].filter(id => id !== target && (!ch.warm || !bufs.includes(id))).every(id => FLIPS.every(flip => good(Engine.simulate(factory(ch, target, 0, { id }), 260, 180, 2, flip))))
		&& [3, 11, 17].every(late => FLIPS.every(flip => good(Engine.simulate(factory(ch, target, late % 3, late), 500, 300, 2, flip))));
	// the same with a customer that only takes the product: a leftover nobody asks for then blocks the chamber for good
	const closed = ch => [...[...new Set([...ch.req, ...ch.cat].map(x => x[0]))].filter(id => id !== target && (!ch.warm || !bufs.includes(id))).map(id => ({ id })), 3, 7, 11, 17, 26].every(late => FLIPS.every(flip => {
		const f = factory(ch, target, 0, late);
		f.sinks[0].only = true;
		return good(Engine.simulate(f, 400, 260, 2, flip));
	}));
	const test = ch => {
		// the subsystems are not always lined up the same way, so check the winner with other timings too
		let worst = null;
		for (const [phase, flip] of [[0, false], [1, true], [3, false], [6, true]]) {
			const res = Engine.simulate(factory(ch, target), 300, 120, phase, flip && FLIPS[1]);
			const s = score(res);
			if (!worst || s < worst.s) worst = { s, res };
		}
		// does it ever let anything else out, even when starved? Needed for chambers that feed other chambers
		let waste = 0;
		for (const [h, phase, flip] of [[0, 2, false], [1, 2, false], [2, 0, false], [0, 2, true], [1, 2, true], [2, 0, true]]) {
			const x = Engine.simulate(factory(ch, target, h), 200, 199, phase, flip && FLIPS[1]).sinks[0];
			waste = Math.max(waste, Object.values(x.startJunk).reduce((a, b) => a + b, 0));
		}
		const robust = recovers(ch);
		return { worst, tight: waste < 0.05 && closed(ch), robust, ok: good(worst.res) };
	};
	return { recovers, closed, test };
}

/*
 * Every catalyst is another button to press. They are only faster because a chamber asks for all catalysts at once and for the
 * rest one after another. So: the same machines with as few catalysts as possible, as long as it passes the same tests.
 */
function plain(o, target) {
	const mix = inputs(target, o.inl), amount = Object.fromEntries([...o.req, ...o.cat]);
	const must = new Set([...Object.keys(mix.cat), ...o.buf]), free = Object.keys(mix.need).filter(k => !must.has(k));
	const have = o.cat.length;
	if (have <= must.size) return null;
	const { test } = trials(target, o.buf);
	const old = Math.max(...free.map(k => amount[k] / mix.need[k])), perRun = Object.values(mix.need).reduce((a, b) => a + b, 0);
	const scales = [...new Set([1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 15, 18, 20, 24, 30, 40].flatMap(s => [s, s / 3, s * 2 / 3]))].filter(s => perRun * s >= 3 && perRun * s <= 190);
	for (let extra = 0; extra < have - must.size; extra++) {
		const found = [];
		for (let bits = 0; bits < 1 << free.length; bits++) {
			const cats = free.filter((k, i) => bits >> i & 1);
			if (cats.length !== extra) continue;
			for (const scale of scales) for (const k of o.buf.length ? [1, 1.5] : [1]) {
				const req = [], cat = [];
				for (const id of new Set([...Object.keys(mix.cat), ...o.buf, ...Object.keys(mix.need)])) {
					const need = (mix.need[id] || 0) * scale, more = o.buf.includes(id) ? Math.max(1, Math.round((amount[id] - (mix.need[id] || 0) * old - (mix.cat[id] || 0)) * scale / old * k)) : 0;
					if (must.has(id) || cats.includes(id)) cat.push([id, Math.max(1, Math.ceil(need - 1e-6) + more + (mix.cat[id] || 0))]);
					else if (nice(need) && need >= 1) req.push([id, Math.round(need)]);
				}
				if (req.length !== free.length - extra || [...req, ...cat].reduce((a, x) => a + x[1], 0) > 196 || [...req, ...cat].some(x => x[1] > 100)) continue;
				const ch = { in: 'g', out: 'o', req, cat, temp: o.temp, target, warm: o.warm && o.buf.length ? o.buf : undefined };
				const s = Math.min(...FLIPS.map(flip => score(Engine.simulate(factory(ch, target), 160, 70, 2, flip))));
				if (s > 0) found.push({ s, ch });
			}
		}
		found.sort((a, b) => b.s - a.s);
		for (const { ch } of found.slice(0, 12)) {
			const t = test(ch), s = t.worst.res.sinks[0];
			if (t.ok && t.tight >= o.tight && t.robust >= o.robust) return { req: ch.req, cat: ch.cat, warm: ch.warm, rate: +(s.rate * 60).toFixed(1), purity: +s.purity.toFixed(3), clean: +s.clean.toFixed(3) };
		}
	}
	return null;
}

/* a chamber should work whichever of two competing reactions starts first. Only when nothing good does, the order this game uses has to do */
let FLIPS;
function optimize(target) {
	FLIPS = [false, true];
	const list = find(target);
	if (list.some(x => x.ok && x.tight && x.robust)) return list;
	FLIPS = [false];
	const beats = x => x.ok && !list.some(y => y.ok && y.tight >= x.tight && y.robust >= x.robust);
	const more = find(target).filter(beats).map(x => ({ ...x, fixed: true }));
	return more.length ? [...list.filter(x => x.ok), ...more] : list;
}
function find(target) {
	const r = best[target], out = [];
	const temps = [...new Set([5, 50, 110, 200, 245, 280, 300, 330, 350, 375, 390, 420, 450, 500, 550, 600, 700, 850, 1000, ...(r.cold ? [15, 22, 36, 43] : []), r.tMin + 4, r.tOpt, Math.round((r.tMin + r.tOpt) / 2), r.tMax - 5])].filter(t => t >= 0 && t <= 1000);
	// a starving chamber sits at its target temperature, so that may never be one where the reaction goes wrong
	const safe = (t, list) => list.every(id => { const x = best[id]; return !x.special.some(k => k.startsWith('overheated')) || x.id === 'medicine/multiver' || (x.cold ? t > x.tMax : t < x.tMax - 3); });
	const entry = sheet[R[target].name];
	const fromSheet = (entry || []).map(o => ({ parts: o[0] || 1, buf: o.length ? o.slice(1).reduce((a, v, i, l) => (i % 2 ? [...a, [byName[v], l[i - 1]]] : a), []) : [] }));
	for (const inl of inlineSets(target)) {
		const mix = inputs(target, inl), heat = temps.filter(t => safe(t, [target, ...inl]));
		if (!mix || !heat.length) continue;
		const calm = t => heat.reduce((a, b) => Math.abs(b - t) < Math.abs(a - t) ? b : a);
		const ids = Object.keys(mix.need), perRun = ids.reduce((a, k) => a + mix.need[k], 0);
		const scales = [...new Set([1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 15, 18, 20, 24, 30, 40].flatMap(s => [s, s / 3, s * 2 / 3]))].filter(s => perRun * s >= 3 && perRun * s <= 190).sort((a, b) => a - b);
		if (!scales.length) scales.push(1);
		const near = v => scales.reduce((a, b) => Math.abs(b * perRun - v) < Math.abs(a * perRun - v) ? b : a);
		// with side products in the chamber a late ingredient ends as waste, or blocks the chamber for good
		const outside = ids.some(k => !SYNTH.has(k) && best[k]);
		for (const hard of !inl.length ? [0] : outside ? [1] : [0, 1]) {
		const cache = new Map();
		const run = c => {
			const ch = build(target, mix, c);
			if (!ch) return { s: -2000 };
			const key = JSON.stringify(ch);
			if (!cache.has(key)) {
				// most ideas are hopeless and that shows within the first half minute
				let res = Engine.simulate(factory(ch, target, hard), hard ? 75 : 40, hard ? 50 : 20);
				const early = res.sinks[0];
				if (!harmful(res) && (early.rate > 0 ? early.purity > 0.9 && early.clean > 0.9 : ch.temp !== 300)) res = Engine.simulate(factory(ch, target, hard), 160, 70);
				let s = score(res);
				// competing reactions: it has to work whichever of them the game starts first
				if (s > 0 && FLIPS[1]) { const other = Engine.simulate(factory(ch, target, hard), 160, 70, 2, true); if (score(other) < s) { res = other; s = score(res); } }
				cache.set(key, { s: s - (ch.temp === 300 ? 0 : 1) - ch.cat.length * 0.01 - ch.cat.reduce((a, x) => a + x[1], 0) * 0.01, ch, c, res });
			}
			return cache.get(key);
		};
		const starts = [];
		// the sheet comes first, buffers that are already an ingredient cost no extra machine, the rest is a fallback
		const seeds = [{ buf: [] }, ...fromSheet.filter(o => o.buf.length).map(o => ({ parts: o.parts, buf: o.buf, listed: true })),
			...data.synth.filter(id => mix.need[id]).map(id => ({ parts: 1, buf: [[id, 1]] })),
			...data.synth.filter(id => !mix.need[id]).map(id => ({ parts: 1, buf: [[id, 1]], fallback: true }))];
		let pure = 0;
		for (const seed of seeds) {
			if (seed.fallback && pure) break;
			for (const family of [['all'], ['none', ...ids.slice(0, 1)]]) {
			let top = null;
			const amounts = seed.buf.length ? (seed.listed ? [1, 2, 8] : [0.5, 1.5, 4]) : [0];
			for (const vol of [12, 40]) for (const temp of [300, 1000, r.cold ? r.tMax < 0 || r.tMax > 9999 ? r.tOpt : (r.tMin + r.tMax) / 2 : (r.tMin + Math.min(r.tOpt, r.tMax)) / 2 + 5]) for (const mode of family) for (const k of amounts) {
				const scale = near(vol);
				const x = run({ seed, family, scale, temp: calm(temp), mode, k, buf: seed.buf.map(([id, p]) => [id, Math.max(1, Math.round(p / seed.parts * perRun * scale * k))]) });
				if (!top || x.s > top.s) top = x;
			}
			if (top && top.ch) { starts.push(top); if (top.s > 0) pure++; }
			}
		}
		starts.sort((a, b) => b.s - a.s);
		const listed = starts.filter(x => x.c.seed.listed || !x.c.seed.buf.length);
		const chosen = [...new Set([...listed, ...starts.slice(0, 3)])];
		for (const start of chosen) {
			let cur = start;
			const seed = start.c.seed;
			const with_ = over => { const c = { ...cur.c, ...over }; c.buf = seed.buf.map(([id, p]) => [id, Math.max(1, Math.round(p / seed.parts * perRun * c.scale * c.k))]); return c; };
			for (let round = 0; round < 3; round++) {
				const before = cur.s;
				const tryAll = list => { for (const o of list) { const x = run(with_(o)); if (x.s > cur.s + 0.01) cur = x; } };
				tryAll(scales.map(scale => ({ scale })));
				tryAll(heat.map(temp => ({ temp })));
				if (cur.c.family[0] !== 'all') tryAll(['none', ...ids].map(mode => ({ mode })));
				if (seed.buf.length) tryAll([0.1, 0.2, 0.33, 0.5, 0.67, 1, 1.33, 1.67, 2, 3, 4, 6, 9, 13].map(k => ({ k })));
				if (cur.c.mode === 'none') tryAll(ids.map(lead => ({ lead })));
				if (cur.s <= before + 0.01) break;
			}
			if (cur.s <= -999) continue;
			const bufs = cur.c.buf.map(b => b[0]);
			const { recovers, closed, test } = trials(target, bufs);
			// the warm up by hand is only asked for when it makes a difference
			const finals = [cur];
			if (cur.s > 0 && !recovers(cur.ch)) {
				const other = [...cache.values()].filter(x => x.s > 0 && x.c.seed === seed && x.s < cur.s).sort((a, b) => b.s - a.s).filter((x, i, l) => !i || l[i - 1].s - x.s > 0.5).slice(0, 14).find(x => recovers(x.ch));
				if (other) finals.push(other);
			}
			if (cur.s > 0 && !closed(cur.ch)) {
				const ideas = [...cache.values()].filter(x => x.s > 0 && x.c.seed === seed && x !== cur).sort((a, b) => b.s - a.s);
				// one attempt per way of dividing the reagents over catalysts and the rest, faster ones first
				const kinds = new Map();
				for (const x of ideas) { const k = x.ch.req.map(e => e[0]).join(); const l = kinds.get(k) || []; if (l.length < 4) kinds.set(k, [...l, x]); }
				const other = [...kinds.values()].flat().sort((a, b) => b.s - a.s).slice(0, 40).find(x => closed(x.ch) && recovers(x.ch));
				if (other && !finals.includes(other)) finals.push(other);
				if (!other) {
					// hold one ingredient back until all others are in and have the right temperature, like the water of cryostylane
					let held = null;
					const seen = new Set();
					for (const x of [cur, ...ideas].slice(0, 60)) for (const late of ids) for (const more of [1, 2, 3]) {
						const cat = [...x.ch.cat, ...x.ch.req].filter(e => e[0] !== late).map(([id, v]) => [id, v * more]), last = [...x.ch.cat, ...x.ch.req].find(e => e[0] === late);
						if (!last || !cat.length || cat.reduce((a, e) => a + e[1], last[1]) > 196 || cat.some(e => e[1] > 100)) continue;
						const ch = { ...x.ch, req: [], cat: [...cat, last], warm: cat.map(e => e[0]) }, key = JSON.stringify(ch);
						if (seen.has(key)) continue;
						seen.add(key);
						const res = Engine.simulate(factory(ch, target), 240, 140), s = score(res);
						if (s > 0 && res.sinks[0].purity >= 0.99 && (!held || s > held.s + 1) && closed(ch) && recovers(ch)) held = { ...x, ch, res, s };
					}
					if (held) finals.push(held);
				}
			}
			for (cur of finals) {
			let t = test(cur.ch);
			if (cur.ch.warm) {
				const ch = { ...cur.ch, warm: undefined }, w = test(ch);
				if (w.ok >= t.ok && w.tight >= t.tight && w.robust >= t.robust) { t = w; cur = { ...cur, ch }; }
			}
			const { worst } = t, s = worst.res.sinks[0];
			out.push({
				tight: t.tight, robust: t.robust, warm: cur.ch.warm || undefined,
				inl, ext: ids.concat(Object.keys(mix.cat)).filter(k => !SYNTH.has(k) && best[k] && k !== target), req: cur.ch.req, cat: cur.ch.cat, temp: cur.ch.temp, buf: seed.buf.map(x => x[0]),
				listed: !!(entry && (seed.listed || (!seed.buf.length && fromSheet.some(o => !o.buf.length)))),
				rate: +(s.rate * 60).toFixed(1), purity: +s.purity.toFixed(3), clean: +s.clean.toFixed(3), ok: t.ok,
				hazards: Object.keys(worst.res.hazards),
			});
			}
		}
		}
	}
	// keep the useful ones: all good ones, or the best effort when nothing is pure
	const good = out.filter(x => x.ok);
	const keep = good.length ? good : out.filter(x => x.purity > 0).sort((a, b) => (a.hazards.some(h => /^(overheat|impure|effect)/.test(h)) - b.hazards.some(h => /^(overheat|impure|effect)/.test(h))) || b.purity * b.clean - a.purity * a.clean).slice(0, 2);
	const seen = new Set(), list = [];
	for (const x of keep.sort((a, b) => b.rate - a.rate)) {
		const key = [...x.inl].sort() + '|' + [...x.buf].sort() + '|' + x.tight + x.robust;
		if (seen.has(key)) continue;
		seen.add(key);
		list.push(x);
	}
	// anything beaten in every way by a setting with the same machines is not worth keeping
	const things = x => [...x.req, ...x.cat].map(e => e[0]);
	const last = list.filter((x, i) => !list.slice(0, i).some(y => y.tight >= x.tight && y.robust >= x.robust && y.listed >= x.listed && things(y).every(k => things(x).includes(k)))).slice(0, 24);
	for (const x of last) if (x.ok) x.plain = plain(x, target) || undefined;
	return last;
}

if (process.send) {
	process.on('message', id => { let res = []; try { res = optimize(id); } catch (e) { console.error(id, e); } process.send({ id, res }); });
} else {
	const filter = process.argv[2] && process.argv[2].toLowerCase();
	const file = path.join(__dirname, 'recipes.json');
	const result = filter && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
	const queue = Object.keys(best).filter(id => R[id] && !cyclic(id) && (!filter || R[id].name.toLowerCase().includes(filter)))
		.sort((a, b) => leaves(b) - leaves(a));
	const total = queue.length;
	let done = 0, active = 0;
	const t0 = Date.now();
	for (let i = 0; i < Math.min(Math.max(1, os.cpus().length - 3), total); i++) {
		const w = fork(__filename);
		const next = () => { if (queue.length) { active++; w.send(queue.shift()); } else w.kill(); };
		w.on('message', ({ id, res }) => {
			active--;
			result[id] = { r: best[id].id, options: res };
			const top = res[0];
			console.log(`${++done}/${total} ${R[id].name}: ${res.length} options, best ${top ? `${top.rate}u/min purity ${top.purity} ok=${top.ok}` : '-'}`);
			next();
			if (!queue.length && !active) {
				const sorted = Object.fromEntries(Object.entries(result).sort(([a], [b]) => a < b ? -1 : 1));
				fs.writeFileSync(file, '{\n' + Object.entries(sorted).map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v)).join(',\n') + '\n}\n');
				console.log('done in', Math.round((Date.now() - t0) / 1000), 's');
			}
		});
		next();
	}
}
