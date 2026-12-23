/*
 * Tick for tick port of the reagent and plumbing code this designer depends on.
 *  Holder / react      -> code/modules/reagents/chemistry/holder/*.dm, equilibrium.dm
 *  Factory             -> code/datums/components/plumbing/*.dm, code/modules/plumbing/plumbers/*.dm
 * Machines run every 2 s, plumbing every 1 s and reactions every 0.25 s, like their subsystems.
 */
(function (root) {
const QUANT = 0.0001, VOL = 0.01, TRANSFER = 10;
const CLEAR_INVERSE = 1, INSTANT = 2, HEAT_ARBITRARY = 4, PH_VOL_CONSTANT = 16;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const q = v => Math.floor(v / QUANT + 0.5) * QUANT;
const r2 = v => Math.floor(v / VOL + 0.5) * VOL;

let R, REACTIONS, INDEX;
// two reactions can want the same ingredients at the same moment, and which one the game starts first depends on the order its
// reaction lists were built in. FLIP goes through them the other way round, a sound chamber works both ways
let FLIP = false;

function load(data) {
	R = data.reagents;
	REACTIONS = data.reactions;
	for (const r of REACTIONS) {
		r.inL = Object.entries(r.in);
		r.outL = Object.entries(r.out);
		r.catL = Object.entries(r.cat);
		const need = { ...r.in };
		for (const [k, v] of r.catL) if (!(k in need)) need[k] = v;
		r.needL = Object.entries(need);
		r.ratio = r.outL.reduce((a, b) => a + b[1], 0) || 1;
		r.has = name => r.special.some(s => s.startsWith(name + '@'));
		r.hazardHot = r.has('overheated');
		r.hazardImpure = r.has('overly_impure');
		r.effect = r.has('on_reaction');
	}
	// the order the game really uses, and for reactions it does not list the rule of build_chemical_reactions_lists()
	const count = {};
	for (const r of REACTIONS) for (const [k] of r.inL) count[k] = (count[k] || 0) + 1;
	INDEX = {};
	const byId = Object.fromEntries(REACTIONS.map(r => [r.id, r])), placed = new Set();
	for (const k in data.order || {}) for (const id of data.order[k]) if (byId[id]) { (INDEX[k] = INDEX[k] || []).push(byId[id]); placed.add(id); }
	for (const r of REACTIONS) {
		if (placed.has(r.id)) continue;
		let best = null;
		for (const [k] of r.inL) {
			if (best === null) { best = k; continue; }
			if ((INDEX[k] || []).length < (INDEX[best] || []).length) { best = k; continue; }
			if (count[k] < count[best]) best = k;
		}
		(INDEX[best] = INDEX[best] || []).push(r);
	}
}

class Holder {
	constructor(max, noReact) {
		this.max = max; this.list = []; this.total = 0; this.temp = 150; this.ph = 7;
		this.noReact = noReact; this.reacting = false; this.eqs = []; this.onUpdate = null; this.log = null;
	}
	get(id) { for (const x of this.list) if (x.id === id) return x; return null; }
	amount(id) { const x = this.get(id); return x ? x.v : 0; }
	capacity() { let c = 0; for (const x of this.list) c += R[x.id].heat * x.v; return c; }
	full() { return this.total >= this.max; }
	update() {
		let sum = 0, ph = 0, removed = false;
		for (const x of this.list) {
			const v = q(x.v);
			if (v <= 0 || (!this.reacting && v < VOL - 1e-9)) { x.v = 0; removed = true; continue; }
			sum += v; ph += x.ph * v; x.v = v;
		}
		if (removed) this.list = this.list.filter(x => x.v > 0);
		this.total = Math.min(r2(sum), this.max);
		this.ph = this.total ? clamp(ph / this.total, 0, 14) : 7;
		if (this.onUpdate) this.onUpdate();
	}
	add(id, amount, temp, purity, ph, noReact, overridePh) {
		const base = R[id];
		if (!purity) purity = base.purity;
		if (!ph) ph = base.ph;
		if (this.total + amount > this.max) amount = this.max - this.total;
		amount = q(amount);
		if (amount <= 0) return 0;
		const oldTemp = this.temp, oldCap = temp !== oldTemp ? this.capacity() : 0;
		let x = this.get(id);
		const existing = !!x;
		if (existing) {
			if (overridePh) ph = x.ph;
			x.p = (x.cp * x.v + purity * amount) / (x.v + amount);
			x.cp = x.p;
			x.ph = (x.ph * x.v + ph * amount) / (x.v + amount);
			x.v += amount;
		} else {
			if (!this.reacting && amount < VOL - 1e-9) return 0;
			x = { id, v: amount, p: purity, cp: purity, ph };
			this.list.push(x);
		}
		this.update();
		if (temp !== oldTemp) {
			const cap = this.capacity();
			this.temp = cap ? (oldCap * oldTemp + base.heat * amount * temp) / cap : temp;
		}
		if (!noReact && !(existing && this.reacting)) this.react();
		return amount;
	}
	remove(id, amount) {
		amount = q(amount);
		if (amount <= 0) return 0;
		let done = 0;
		const x = this.get(id);
		if (x) { done = Math.min(x.v, amount); x.v -= done; }
		this.update();
		return done;
	}
	avgPurity() {
		let v = 0, p = 0;
		for (const x of this.list) { v += x.v; p += x.v * x.p; }
		return p / v;
	}
	note(kind, r) { if (this.log) this.log(kind, r); }

	/* handle_reactions() */
	react() {
		if (!this.list.length) return;
		if (this.noReact) { if (this.reacting) this.stop(); return; }
		// quick way out: nothing here can start, which is the case most of the time
		let any = false;
		scan: for (const x of this.list) {
			const options = INDEX[x.id];
			if (!options) continue;
			for (const r of options) {
				if (r.cold ? this.temp > r.tMin : this.temp < r.tMin) continue;
				let all = true;
				for (const n of r.needL) if (!this.get(n[0])) { all = false; break; }
				if (all && !this.eqs.some(e => e.r === r)) { any = true; break scan; }
			}
		}
		if (!any) { this.reacting = this.eqs.length > 0; return; }
		const cached = {};
		for (const x of this.list) cached[x.id] = x.v;
		const queue = [];
		for (const id in cached) if (INDEX[id]) queue.push(...INDEX[id]);
		if (FLIP) queue.reverse();
		{
			next: for (const r of queue) {
				for (const e of this.eqs) if (e.r === r) continue next;
				const gran = r.flags & INSTANT ? 1 : QUANT;
				for (const [k, need] of r.needL) { const have = cached[k]; if (!have || have < need * gran) continue next; }
				if (r.tMin !== 0 && r.cold ? this.temp > r.tMin : this.temp < r.tMin) continue;
				if (r.flags & INSTANT || !r.outL.length) { this.instant(r); continue; }
				const e = { r, dead: false, made: 0, mult: Infinity, stepTarget: Infinity, target: 0, thermic: 1, dT: 0, dP: 0 };
				for (const [k, need] of r.inL) e.mult = Math.min(e.mult, this.amount(k) / need);
				e.mult = q(e.mult);
				if (!e.mult || this.ph < r.phMin - r.phRange || this.ph > r.phMax + r.phRange) continue;
				this.eqs.push(e);
				this.reacting = true;
				this.note('start', r);
				if (r.effect) this.effect(r);
				this.step(e, 1);
			}
		}
		this.reacting = this.eqs.length > 0;
	}
	effect(r) {
		if (r.id === 'cryostylane') {
			const oxy = this.get('oxygen');
			if (oxy) { this.temp = Math.max(this.temp - 20 * oxy.v, 0); this.remove('oxygen', oxy.v); }
		} else if (r.id === 'pyrosium') this.temp += (20 - this.temp) * 0.25;
		else if (!/^(drink|food|mix_virus)/.test(r.id)) this.note('effect', r);
	}
	instant(r) {
		let m = Infinity;
		for (const [k, need] of r.inL) m = Math.min(m, this.amount(k) / need);
		m = q(m);
		if (!m) return;
		const purity = this.avgPurity();
		this.note('start', r);
		for (const [k, need] of r.inL) this.remove(k, need * m);
		for (const [k, out] of r.outL) this.add(k, out * m * purity, this.temp, purity);
		if (r.effect) this.effect(r);
	}
	/* /datum/equilibrium/react_timestep() */
	step(e, dt) {
		if (e.dead) return;
		const r = e.r;
		if (!this.list.length) { e.dead = true; return; }
		for (const [k] of r.catL) if (!this.get(k)) { e.dead = true; return; }
		let mult = Infinity;
		for (const [k, need] of r.inL) mult = Math.min(mult, this.amount(k) / need);
		mult = q(mult);
		if (!mult) { e.dead = true; return; }
		e.stepTarget = 0; e.made = 0;
		for (const [k, out] of r.outL) { e.stepTarget += mult * out; e.made += this.amount(k); }
		e.target = e.made + e.stepTarget;

		const ph = this.ph, temp = this.temp;
		let dP = 1;
		if (ph < r.phMin) { const lim = r.phMin - r.phRange; dP = ph < lim ? 0 : Math.pow((ph - lim) / r.phRange, r.phExp); }
		else if (ph > r.phMax) { const lim = r.phMax + r.phRange; dP = ph > lim ? 0 : Math.pow((lim - ph) / r.phRange, r.phExp); }
		let dT;
		if (!r.cold) {
			if (temp < r.tMin) { e.dead = true; return; }
			dT = temp >= r.tOpt ? 1 : Math.pow((temp - r.tMin) / (r.tOpt - r.tMin), r.tExp);
		} else {
			if (temp > r.tMin) { e.dead = true; return; }
			dT = temp <= r.tOpt ? 1 : Math.pow((r.tMin - temp) / (r.tMin - r.tOpt), r.tExp);
		}
		e.dT = dT; e.dP = dP;
		if (SPECIAL_STEP[r.id]) SPECIAL_STEP[r.id](this, e);
		dT = e.dT; dP = e.dP;

		const purity = dP * this.avgPurity();
		let factor = r.rate * dT * dt;
		const minRate = r.ratio * VOL / 2;
		if (factor > e.stepTarget) factor = e.stepTarget; else if (factor < minRate) factor = minRate;
		factor = r2(factor / r.ratio);
		if (factor <= 0) { e.dead = true; return; }
		const vol = r.flags & PH_VOL_CONSTANT;
		for (const [k, need] of r.inL) {
			if (!this.remove(k, factor * need)) { e.dead = true; return; }
			this.shiftPh(k, factor * need / (vol ? e.target : 1) * r.hIon);
		}
		let added = 0;
		for (const [k, out] of r.outL) {
			const a = this.add(k, factor * out, temp, purity, null, false, true);
			if (!a) { e.dead = true; return; }
			this.shiftPh(k, a / (vol ? e.target : 1) * r.hIon);
			e.made += a; added += a;
		}
		const heat = r.heat * added * e.thermic;
		if (r.flags & HEAT_ARBITRARY) this.temp = clamp(this.temp + heat, 0, 99999);
		else { const c = this.capacity(); if (c) this.temp = clamp(this.temp + heat * 200 / c, 0, 99999); }

		if (r.cold ? this.temp < r.tMax && r.tMax !== 99999 : this.temp > r.tMax) {
			this.note(r.hazardHot && (r.id !== 'medicine/multiver' || this.get('inverse/healing/monover')) ? 'overheat' : 'hot', r);
			if (r.id !== 'nitrous_oxide') { for (const [k] of r.outL) { const x = this.get(k); if (x) x.v *= 0.98; } this.update(); }
		}
		for (const [k] of r.outL) {
			const x = this.get(k);
			if (x && x.p < r.purityMin) {
				this.note(r.hazardImpure ? 'impure' : 'dirty', r);
				for (const id of [...r.outL, ...r.inL]) { const y = this.get(id[0]); if (y) y.p = clamp(y.p - 0.01, 0, 1); }
			}
		}
		if (!this.list.length) { e.dead = true; return; }
		if (added >= e.stepTarget && this.eqs.length === 1) e.dead = true;
	}
	shiftPh(id, value) { const x = this.get(id); if (x) x.ph = clamp(x.ph + value, 0, 14); }
	end(e) {
		const r = e.r;
		if (r.id === 'methamphetamine') { const m = this.get('drug/methamphetamine'); if (m && m.p < r.purityMin) this.note('impure', r); }
		if (r.flags & CLEAR_INVERSE) {
			const inverse = [];
			for (const x of this.list) {
				const base = R[x.id];
				if (!r.out[x.id] || !base.inv || x.p === 1 || x.p > base.invVal) continue;
				inverse.push([base.inv, x.v, 1 - x.p]);
				x.v = 0;
			}
			this.update();
			for (const [id, v, p] of inverse) if (R[id]) this.add(id, v, this.temp, p);
		}
		this.eqs = this.eqs.filter(x => x !== e);
		this.update();
	}
	stop() { for (const e of this.eqs.slice()) this.end(e); this.reacting = false; this.update(); }
	/* /datum/reagents/process() */
	process(dt) {
		for (const e of this.eqs.slice()) { this.step(e, dt); if (e.dead) this.end(e); }
		if (!this.eqs.length) { this.reacting = false; this.update(); } else this.react();
	}
}

const SPECIAL_STEP = {
	'medicine/convermol'(h, e) { if (h.get('oxygen')) h.remove('oxygen', 0.25); else e.dT /= 10; },
	'medicine/multiver'(h, e) { if (e.dP < 0.35) h.temp += (1 - e.dP / 0.35) * 12; },
	'medicine/syriniver'(h, e) { e.dT *= e.dP; },
	methamphetamine(h, e) { const m = h.get('drug/methamphetamine'); e.thermic = (1 - (m ? m.p : e.dP)) * 5; },
	cryostylane(h, e) {
		if (h.temp < 50) h.note('overheat', e.r);
		const t = (h.temp - 50) / 200;
		if (t < 1) e.dP *= Math.max(t, 0);
	},
	catalyst_precursor_ph(h, e) { if (h.get('gold')) { h.remove('gold', 1); e.dT *= 5; } },
	prefactor_b(h, e) { if (h.get('bluespace')) { h.remove('bluespace', 1); e.dT *= 5; } },
};

/* /datum/reagents/plumbing/trans_to(), always round robin. keep = catalysts of a reaction chamber */
function transfer(from, to, amount, id, keep) {
	let avail = from.total;
	if (keep) {
		avail = 0;
		for (const x of from.list) { const c = keep[x.id] || 0; if (!c) avail += x.v; else if (x.v > c) avail += x.v - c; }
		avail = r2(avail);
	}
	amount = q(Math.min(amount, avail, to.max - to.total));
	if (amount <= 0) return 0;
	let left = amount, moved = 0;
	for (const x of from.list.slice()) {
		if (!left) break;
		const c = keep && keep[x.id] || 0;
		const v = x.v - c;
		if (v <= 0 || (id && x.id !== id)) continue;
		const got = to.add(x.id, Math.min(left, v), from.temp, x.p, x.ph, true);
		if (!got) continue;
		moved += got; left -= got; x.v -= got;
		if (id) break;
	}
	from.update();
	return moved;
}

class Synth {
	constructor(d) { this.id = d.id; this.rate = d.rate || 5; this.out = d.out; this.h = new Holder(50, true); this.manual = d.manual; this.once = d.once; this.purity = d.purity; this.delay = d.delay || 0; this.taken = 0; }
	// once = poured in by hand before the factory starts, and never again
	machine(now) { if (this.once) { this.h.add(this.id, this.once, 300); this.once = 0; } if (now < this.delay || this.once === 0) return; if (this.manual && !this.delay) { if (this.h.total < 40) this.h.add(this.id, 50, 300, this.purity); return; } if (this.h.total < this.rate) this.h.add(this.id, this.rate, 300, this.purity); }
	canGive(id) { return id ? !!this.h.get(id) : this.h.total > 0; }
	give(to, amount, id) { const got = transfer(this.h, to, amount, id); this.taken += got; return got; }
}

class Chamber {
	constructor(d) {
		this.d = d; this.in = d.in; this.out = d.out; this.temp = d.temp;
		this.h = new Holder(200, true);
		this.emptying = false; this.cat = {}; this.ask = [];
		for (const [id, v] of d.cat || []) { this.cat[id] = v; this.ask.push([id, v, true]); }
		for (const [id, v] of d.req) this.ask.push([id, v, false]);
		// warm = the player enters only these first, and the rest once they are all in and the chamber has reached its temperature
		this.cold = d.warm && d.warm.length ? this.ask.filter(a => d.warm.includes(a[0])) : null;
		this.batches = 0; this.wait = {};
		this.changed = () => { if (!this.free()) { this.emptying = false; this.h.noReact = true; this.h.onUpdate = null; } };
	}
	free() {
		let v = 0;
		for (const x of this.h.list) { const c = this.cat[x.id] || 0; if (!c) v += x.v; else if (x.v > c) v += x.v - c; }
		return r2(v);
	}
	machine() { if (this.h.total && (!this.emptying || this.h.reacting)) this.h.temp = clamp(this.h.temp + (this.temp - this.h.temp) * 0.1, 2.7, 1000); }
	canGive(id) {
		if (!this.h.total || !this.emptying || this.h.reacting) return false;
		for (const x of this.h.list) if ((!id || x.id === id) && x.v > (this.cat[x.id] || 0)) return true;
		return false;
	}
	give(to, amount, id) { return transfer(this.h, to, amount, id, this.cat); }
	demand(net) {
		if (this.h.full() || this.emptying) return;
		if (this.cold && Math.abs(this.h.temp - this.temp) < 5 && this.cold.every(([id, want]) => this.h.amount(id) >= want - 0.5)) this.cold = null;
		for (const [id, want, cat] of this.cold || this.ask) {
			const diff = Math.min(want - this.h.amount(id), TRANSFER);
			if (diff >= QUANT) {
				const before = this.h.total;
				request(net, this.h, diff, id);
				if (!cat) { if (this.h.total - before < diff - 0.02) this.wait[id] = (this.wait[id] || 0) + 1; return; }
			}
		}
		if (this.cold) return;
		this.h.noReact = false;
		this.h.react();
		this.batches++;
		this.emptying = true;
		this.changed();
		if (this.emptying) this.h.onUpdate = this.changed;
	}
}

class Sink {
	constructor(d) { this.d = d; this.in = d.in; this.got = {}; this.pills = []; if (d.press) this.h = new Holder(50, true); }
	machine() {
		if (!this.h || this.h.total < this.d.press) return;
		const pill = new Holder(this.d.press, true);
		transfer(this.h, pill, this.d.press);
		this.pills.push(pill.list.map(x => [x.id, x.v]));
		this.store(pill);
	}
	demand(net) {
		if (this.h) {
			// what already sits in the press counts towards its three kinds, so one pill never gets a fourth
			if (this.h.total >= this.d.press) return;
			const kinds = new Set(this.h.list.map(x => x.id));
			for (const s of net.suppliers) for (const x of s.h.list) kinds.add(x.id);
			const ids = [...kinds].slice(0, 3);
			for (const id of ids) request(net, this.h, r2(TRANSFER / ids.length), id);
			return;
		}
		if (this.d.only) {
			// a mixing chamber: takes nothing but the product and may leave it standing for a while
			if (this.rest > 0) { this.rest--; return; }
			const h = new Holder(1e6, true);
			request(net, h, TRANSFER, this.d.target);
			this.store(h);
			this.load = (this.load || 0) + h.total;
			if (this.d.pause && this.load > 15) { this.load = 0; this.rest = this.d.pause; }
			return;
		}
		// a tank takes whatever comes, gates and presses only look at the first few kinds they see
		const cap = this.d.cap === undefined ? 5 : this.d.cap;
		if (!cap) { const h = new Holder(1e6, true); request(net, h, TRANSFER); this.store(h); return; }
		const kinds = new Set();
		for (const s of net.suppliers) for (const x of s.h.list) kinds.add(x.id);
		const ids = [...kinds].slice(0, cap);
		for (const id of ids) {
			const h = new Holder(1e6, true);
			request(net, h, r2(TRANSFER / ids.length), id);
			this.store(h);
		}
	}
	store(h) { for (const x of h.list) { const g = this.got[x.id] = this.got[x.id] || { v: 0, p: 0 }; g.v += x.v; g.p += x.v * x.p; } }
}

class Tank {
	constructor(d) { this.in = d.in; this.out = d.out; this.id = d.id; this.h = new Holder(d.cap || 400, true); }
	canGive(id) { return id ? !!this.h.get(id) : this.h.total > 0; }
	give(to, amount, id) { return transfer(this.h, to, amount, id); }
	demand(net) { if (!this.h.full()) request(net, this.h, TRANSFER); }
	junk() { return this.h.total - this.h.amount(this.id); }
}

/* /datum/component/plumbing/process_request() */
function request(net, holder, amount, id) {
	const valid = net.suppliers.filter(s => s.canGive(id));
	let left = valid.length;
	const target = holder.total + amount;
	for (const s of valid) { s.give(holder, (target - holder.total) / left, id); left--; }
}

/*
 * factory = { synths: [{id, rate, out, manual, once, purity}], chambers: [{in, out, req: [[id, volume]], cat: [[id, volume]], temp, target}], sinks: [{in, target}] }
 * in / out are names of duct networks.
 */
function simulate(factory, seconds = 240, warmup = 80, phase = 2, flip = false) {
	FLIP = flip;
	const nets = {};
	const net = n => nets[n] = nets[n] || { suppliers: [] };
	const synths = factory.synths.map(d => new Synth(d));
	const chambers = factory.chambers.map(d => new Chamber(d));
	const sinks = factory.sinks.map(d => new Sink(d));
	const tanks = (factory.tanks || []).map(d => new Tank(d));
	const hazards = {}, reactions = {};
	for (const s of [...synths, ...chambers, ...tanks]) net(s.out).suppliers.push(s);
	for (const s of [...chambers, ...tanks, ...sinks]) net(s.in);
	chambers.forEach((c, i) => c.h.log = (kind, r) => {
		const store = kind === 'start' ? reactions : hazards, key = kind === 'start' ? r.id : kind + ':' + r.id;
		store[key] = (store[key] || 0) + 1;
	});
	const demanders = [...chambers, ...tanks, ...sinks];
	if (phase < 4) demanders.reverse();
	let mark = null;
	for (let t = 0; t < seconds * 4; t++) {
		if (t % 8 === 0) { for (const s of synths) s.machine(t / 4); for (const c of chambers) c.machine(); for (const s of sinks) s.machine(); }
		if (t % 4 === phase % 4) for (const d of demanders) d.demand(nets[d.in]);
		for (const c of chambers) if (c.h.reacting) c.h.process(0.25);
		if (t === warmup * 4) mark = { sinks: sinks.map(s => JSON.parse(JSON.stringify(s.got))), junk: tanks.map(t => t.junk()), taken: synths.map(s => s.taken), batches: chambers.map(c => c.batches) };
	}
	const span = seconds - warmup;
	return {
		hazards, reactions,
		synths: synths.map((s, i) => ({ id: s.id, use: (s.taken - mark.taken[i]) / span })),
		chambers: chambers.map((c, i) => ({ batches: c.batches, temp: c.h.temp, ph: c.h.ph, left: c.h.list.map(x => [x.id, x.v, x.p, x.ph]), cycle: span / Math.max(c.batches - mark.batches[i], 0.001), wait: c.wait })),
		pills: sinks.map(s => s.pills),
		tanks: tanks.map((t, i) => ({ id: t.id, junk: t.junk(), growth: (t.junk() - mark.junk[i]) / span })),
		// an outlet for a mixture reports every chemical that belongs in it
		sinks: sinks.flatMap((s, i) => (s.d.targets || [s.d.target]).map(target => {
			const mine = s.d.targets || [target], before = mark.sinks[i];
			let all = 0, wanted = 0, junk = {}, good = s.got[target] || { v: 0, p: 0 }, old = before[target] || { v: 0, p: 0 };
			for (const id in s.got) { const v = s.got[id].v - (before[id] ? before[id].v : 0); all += v; if (mine.includes(id)) wanted += v; else if (v > 0.005) junk[id] = v; }
			const v = good.v - old.v;
			return { target, rate: v / span, purity: v > 0 ? (good.p - old.p) / v : 0, clean: all > 0 ? wanted / all : 0, junk, total: good.v, startJunk: Object.fromEntries(Object.entries(before).filter(([k]) => !mine.includes(k)).map(([k, x]) => [k, x.v])) };
		})),
	};
}

root.Engine = { load, simulate, Holder, get R() { return R; }, get reactions() { return REACTIONS; }, clamp };
})(typeof module !== 'undefined' ? module.exports : self);
