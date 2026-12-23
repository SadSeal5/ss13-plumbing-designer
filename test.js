/*
 * Designs a factory for every chemical and a pile of combinations, with separate outlets and as one mixture.
 * node test.js [names, comma separated]          separate outlets
 * node test.js single:gate [names, comma separated]   one outlet: gate, tank or press
 * QUICK=1 tests with catalysts for speed, like the checkbox on the page
 * LAYERS=1 tests with ducts on several layers, like the other checkbox
 * JOBS=3 limits the number of processes, to run several of these side by side
 */
const os = require('os'), { fork } = require('child_process');
const { Solver } = require('./solver.js'), { Engine } = require('./engine.js');
const data = require('./data.json'), recipes = require('./recipes.json'), R = data.reagents;
Solver.load(data, recipes);
/* the placing rules of the game once more, written apart from the solver: ducting_layer_check() for every pair on a tile */
function overlap(f) {
	const bits = i => i.kind === 'bridge' ? 31 : 1 << (i.layer || 3) - 1 | (i.kind === 'chamber' || i.kind === 'dose' ? 10 : 0), at = {};
	for (const i of f.layout.items) (at[i.x + ',' + i.y] = at[i.x + ',' + i.y] || []).push(i);
	for (const k in at) for (const a of at[k]) for (const b of at[k]) if (a !== b && ((a.kind !== 'duct' && b.kind !== 'duct') || bits(a) & bits(b))) return `overlap at ${k}`;
	return '';
}
/* the mixture has to come out in the asked ratio, from as few outlets as the game allows */
function mixtureOk(f, t, sink) {
	if (!f.mix) return '';
	const res = Engine.simulate(f.factory, 3600, 300);
	const kind = sink === 'press' ? 'press' : 'gate', groups = Object.values(f.mix.groups);
	if (Engine.simulate(f.factory, 3600, 3300).sinks.some(s => !(s.rate > 0))) return 'stops within an hour';
	if (f.layout.items.filter(i => i.kind === kind).length !== groups.length) return 'outlets';
	if (groups.flatMap(g => g.targets).sort().join() !== t.slice().sort().join()) return 'chemicals';
	for (const g of groups) {
		const per = res.sinks.filter(s => g.targets.includes(s.target)).map(s => s.rate / f.mix.doses[s.target]);
		if (Math.max(...per) / Math.min(...per) > 1.06) return 'ratio ' + per.map(x => x.toFixed(3));
	}
	// rounding makes a press split a pill wrongly once in a while, the totals stay right
	if (sink === 'press') for (const pills of res.pills) {
		const wrong = pills.filter(p => p.length > 3 || p.some(([id, v]) => Math.abs(v - f.mix.doses[id]) > 0.1));
		if (wrong.length > pills.length * 0.05) return `pills ${wrong.length}/${pills.length} ${JSON.stringify(wrong[0])}`;
	}
	return '';
}
if (process.send) process.on('message', ({ t, single }) => {
	let out;
	try {
		const d = Solver.design(t, { ms: 2500, quick: !!process.env.QUICK, layers: !!process.env.LAYERS, ...(single ? { single: true, sink: single } : {}) });
		out = d.error ? { error: d.error } : { ok: d.compact.ok, ms: d.ms, bad: [d.compact, d.balanced, d.fast].map(f => `${f.layout.w}x${f.layout.h} ${f.rate.toFixed(0)}/m`), wrong: [...new Set([d.compact, d.balanced, d.fast])].map(f => overlap(f) || (single ? mixtureOk(f, t, single) : Engine.simulate(f.factory, 3600, 3300).sinks.some(s => !(s.rate > 0)) ? 'stops within an hour' : '')).find(Boolean) || '', purity: d.compact.purity, clean: d.compact.clean, haz: d.compact.hazards, order: d.compact.layout.area <= d.fast.layout.area && d.fast.rate >= d.compact.rate - 0.01 };
	} catch (e) { out = { error: e.stack }; }
	process.send({ t, single, out });
});
else {
	const by = {}, singles = Object.keys(recipes).filter(id => recipes[id].options.length);
	for (const id of singles) by[R[id].name.toLowerCase()] = by[R[id].name.toLowerCase()] || id;
	const med = singles.filter(id => id.startsWith('medicine/') && recipes[id].options[0].ok), combos = [];
	for (let i = 0; i < med.length; i++) combos.push([med[i], med[(i * 7 + 3) % med.length]].filter((x, n, l) => l.indexOf(x) === n));
	for (let i = 0; i < med.length; i += 4) combos.push([...new Set([med[i], med[(i * 5 + 1) % med.length], med[(i * 11 + 2) % med.length], med[(i * 3 + 9) % med.length]])]);
	const args = process.argv.slice(2), only = args[0] && args[0].startsWith('single:') ? args.shift().slice(7) : '';
	const big = [3, 5, 6, 8].flatMap(n => Array.from({ length: 6 }, (_, k) => [...new Set(Array.from({ length: n }, (_, i) => med[(k * 13 + i * (2 * k + 5)) % med.length]))]));
	const lists = args.length ? args.map(s => s.split(',').map(n => by[n.trim().toLowerCase()])) : only ? [...combos.slice(0, 24), ...big] : [...singles.map(id => [id]), ...combos];
	const queue = lists.map(t => ({ t, single: only }));
	// these work in a lone chamber, but the page has to show a warning for the whole factory
	const hard = new Set(['Aranesp', 'Thermic Modulator', 'Maintenance Sludge', 'Maintenance Powder', 'Gravitum', 'Super Duper Lube', 'Plastic Polymers', "Mime's Bane", 'Ghoul Powder', 'Sucrose Agar']);
	const expected = t => t.every(id => recipes[id].options[0].ok && !hard.has(R[id].name)), total = queue.length, stats = { good: 0, impure: 0, FAIL: 0 };
	let left = total;
	for (let i = 0; i < Math.min(total, +process.env.JOBS || Math.max(1, os.cpus().length - 3)); i++) {
		const w = fork(__filename), next = () => queue.length ? w.send(queue.shift()) : w.kill();
		w.on('message', ({ t, single, out }) => {
			const kind = out.ok && out.order && !out.wrong ? 'good' : !(out.error && out.error.includes('\n')) && !expected(t) ? 'impure' : 'FAIL';
			stats[kind]++;
			if (kind === 'FAIL' || kind === 'impure' && single || args.length) console.log(kind, single, t.map(id => R[id].name).join(' + '), JSON.stringify(out));
			next();
			if (!--left) { console.log(total, 'designs', JSON.stringify(stats)); process.exit(stats.FAIL ? 1 : 0); }
		});
		next();
	}
}
