/**
 * Three months in the life of someone who doesn't exist, as sync ops: a tagged board, busy
 * weekdays and slow weekends, juggles, reasons, and check-ins that sag after crowded days.
 * It ends in the middle of a workday at `now`. Seeded, so the same instant always gives the
 * same life. `demo.ts` serves it and `pictures.ts` photographs it.
 */
import type { CheckIn } from '../src/lib/domain/checkin.ts';
import type { DayKey, Gesture, Instant, Reason, Settings } from '../src/lib/domain/model.ts';
import { addDays, dayOf, rangeOf, weekday } from '../src/lib/domain/time.ts';
import { Clock, stamp, type Change, type Op } from '../src/lib/replica/op.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAYS = 90;

type MadeUpTask = {
	readonly title: string;
	readonly hue: number;
	readonly area?: string;
	readonly longRunning?: boolean;
	/** Hours from now. */
	readonly due?: number;
	/** The days it was around, counted back from today; the last of them finished it. */
	readonly days?: readonly [from: number, to: number];
	/** How often a workday turns to it, next to the others. */
	readonly weight: number;
};

const TASKS = {
	report: { title: 'quarterly report', hue: 32, area: 'work', due: 2.2, days: [16, 0], weight: 5 },
	inbox: { title: 'inbox, the bearable parts', hue: 200, area: 'work', weight: 4 },
	review: { title: 'review pr #412', hue: 280, area: 'work', days: [4, 0], weight: 3 },
	thesis: { title: 'thesis · chapter 3', hue: 140, area: 'college', longRunning: true, weight: 4 },
	dentist: { title: 'call the dentist', hue: 350, area: 'home', days: [9, 0], weight: 0.4 },
	groceries: { title: 'groceries for the week', hue: 90, area: 'home', weight: 0.8 },
	migration: { title: 'move the build server', hue: 250, area: 'work', days: [64, 17], weight: 5 },
	statistics: {
		title: 'statistics homework',
		hue: 320,
		area: 'college',
		days: [90, 24],
		weight: 3
	},
	onboarding: { title: 'onboard the new hire', hue: 60, area: 'work', days: [44, 5], weight: 3 }
} as const satisfies Record<string, MadeUpTask>;

type Name = keyof typeof TASKS;
const NAMES = Object.keys(TASKS) as Name[];
const task = (name: Name): MadeUpTask => TASKS[name];
const idOf = (name: Name) => `t_${name}`;

/** Today, in minutes before now. */
const TODAY: readonly [ago: number, gesture: 'tap' | 'hold' | 'rest', name?: Name, why?: Reason][] =
	[
		[448, 'tap', 'inbox'],
		[422, 'tap', 'report', 'pulled'],
		[377, 'tap', 'review', 'done'],
		[354, 'hold', 'inbox'],
		[329, 'tap', 'report', 'pulled'],
		[284, 'tap', 'thesis', 'blocked'],
		[232, 'tap', 'dentist', 'urge'],
		[221, 'rest'],
		[168, 'tap', 'report'],
		[126, 'tap', 'inbox', 'urge'],
		[107, 'tap', 'thesis', 'done'],
		[71, 'hold', 'inbox', 'pulled'],
		[47, 'tap', 'report', 'done'],
		[24, 'tap', 'review', 'pulled'],
		[12, 'hold', 'report']
	];

function rng(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function madeUpLife(now: number, timeZone: string): Op[] {
	const settings = { timeZone, dayStartHour: 4, bounceMinutes: 5 } as Settings;
	const today = dayOf(now as Instant, settings);
	const rand = rng(412);
	const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
	const events: { at: number; change: Change }[] = [];
	const push = (at: number, change: object) => events.push({ at, change: change as Change });

	/** `day` at a wall-clock time given in hours; the day itself begins at 04:00. */
	const clockTime = (day: DayKey, hours: number) =>
		rangeOf(day, settings).start + Math.round((hours - 4) * 60) * MINUTE;
	let marks = 0;
	const mark = (at: number, gesture: Gesture, reason: Reason | null = null) =>
		push(at, {
			kind: 'mark',
			id: `m_${++marks}`,
			set: { at, gesture, voided: false, reason }
		});
	const around = (name: Name, back: number) => {
		const [from, to] = task(name).days ?? [DAYS, 0];
		return back <= from && back >= to;
	};
	const plan = (day: DayKey, names: readonly Name[]) =>
		names.forEach((name, i) =>
			push(clockTime(day, 8), {
				kind: 'plan',
				id: `${day}:${idOf(name)}`,
				set: { on: true, rank: `a${i}` }
			})
		);

	push(clockTime(addDays(today, -DAYS), 5), { kind: 'settings', id: 'user', set: settings });
	for (const name of NAMES) {
		const { title, hue, area, longRunning, due, days } = task(name);
		const created = clockTime(addDays(today, -(days?.[0] ?? DAYS)), 7);
		push(created, {
			kind: 'task',
			id: idOf(name),
			set: {
				title,
				hue,
				note: null,
				deadline: due === undefined ? null : now + Math.round(due * 60) * MINUTE,
				longRunning: longRunning ?? false,
				status: 'active',
				createdAt: created,
				area: area ?? null
			}
		});
		if (days && days[1] > 0) {
			push(clockTime(addDays(today, -days[1]), 18), {
				kind: 'task',
				id: idOf(name),
				set: { status: 'done' }
			});
		}
	}

	for (let back = DAYS; back >= 1; back--) {
		const day = addDays(today, -back);
		const weekend = weekday(day) >= 5;
		if (weekend && rand() < 0.35) continue;
		const names = NAMES.filter(
			(name) => around(name, back) && (!weekend || task(name).area !== 'work')
		);
		plan(day, names);

		// How scattered the day is, from a calm one at 0 to a wild one at 1.
		const scatter = Math.min(1, Math.max(0, rand() * 0.75 + (weekday(day) === 1 ? 0.3 : 0)));
		let at = weekend ? between(10, 12) : between(8.2, 9.4);
		const lunch = between(12, 13);
		const end = weekend ? at + between(1.5, 4) : between(17, 19);
		let held: Name | null = null;
		let lunched = false;
		let switches = 0;
		let juggled = false;
		while (at < end) {
			if (!lunched && at >= lunch) {
				mark(clockTime(day, at), { k: 'rest' });
				at += between(0.6, 1.1);
				lunched = true;
				held = null;
				continue;
			}
			const choices = names.filter((name) => name !== held);
			let draw = rand() * choices.reduce((sum, name) => sum + task(name).weight, 0);
			const next = choices.find((name) => (draw -= task(name).weight) <= 0) ?? choices[0];
			const joins = held !== null && !juggled && rand() < 0.08 + scatter * 0.2;
			const roll = rand();
			const why: Reason | null =
				held === null || roll > 0.72
					? null
					: roll < 0.2
						? 'done'
						: roll < 0.3
							? 'blocked'
							: roll < 0.3 + 0.24 * (0.4 + scatter)
								? 'urge'
								: 'pulled';
			mark(clockTime(day, at), { k: joins ? 'hold' : 'tap', task: idOf(next) } as Gesture, why);
			juggled = joins;
			held = next;
			switches++;
			at += between(0.2, 0.5) + (1 - scatter) * between(0.1, 1.1);
		}
		mark(clockTime(day, at), { k: 'off' });

		if (rand() < 0.14) continue;
		const wear = Math.min(1, switches / 22) * 0.7 + rand() * 0.45;
		const scale = (x: number) => Math.min(5, Math.max(1, Math.round(1 + x * 4)));
		const checkIn: CheckIn = {
			stress: scale(wear - 0.1 + rand() * 0.15),
			strain: scale(wear),
			mood: scale(1.05 - wear * 0.8),
			sleepQuality: scale(0.35 + rand() * 0.55),
			headache: wear > 0.85 ? 2 : wear > 0.72 ? 1 : 0,
			switchOff: scale(1 - wear * 0.9),
			laughed: rand() < 0.6 ? 1 : rand() < 0.5 ? 2 : 0,
			sleepHours: Math.round(between(5.5, 8.5) * 2) / 2
		} as CheckIn;
		push(clockTime(day, 21.5), { kind: 'checkin', id: day, set: checkIn });
	}

	plan(today, ['report', 'inbox', 'review', 'thesis', 'dentist', 'groceries']);
	const { start } = rangeOf(today, settings);
	for (const [ago, k, name, why] of TODAY) {
		const at = now - ago * MINUTE;
		if (at < start) continue;
		mark(at, (name ? { k, task: idOf(name) } : { k }) as Gesture, why ?? null);
	}

	events.sort((a, b) => a.at - b.at);
	const clock = new Clock('madeuplife');
	return events.map((e) => stamp(e.change, clock.tick(e.at)));
}
