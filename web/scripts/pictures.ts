/**
 * Takes the readme's pictures of a made-up life, on a desktop and on a phone, in light and in
 * dark, and the card a link to the repository unfurls into. They never show anyone's real days.
 *
 *   bun scripts/pictures.ts           (writes ../docs)
 *
 * It needs what demo.ts needs, and playwright's chromium.
 */
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContextOptions, type Page } from '@playwright/test';
import { startDemo } from './demo.ts';

const ZONE = 'America/Sao_Paulo';
/** A thursday afternoon. */
const NOW = Date.parse('2026-12-17T15:42:00-03:00');

const docs = resolve(import.meta.dirname, '../../docs');
const demo = await startDemo('127.0.0.1:0', NOW, ZONE);
const browser = await chromium.launch();

/** Today on a signed-in device, once the board synced. */
async function signedIn(device: BrowserContextOptions): Promise<Page> {
	const context = await browser.newContext({ timezoneId: ZONE, locale: 'en-US', ...device });
	const [name, value] = demo.cookie.split('=');
	await context.addCookies([{ name, value, url: demo.url }]);
	await context.clock.install({ time: NOW });
	const page = await context.newPage();
	await page.goto(demo.url);
	await page.getByRole('region', { name: "today's watch" }).waitFor();
	return page;
}

/** `paths` as one device sees them, once everything settled. */
async function screens(device: BrowserContextOptions, paths: string[]): Promise<Buffer[]> {
	const page = await signedIn(device);
	const shots: Buffer[] = [];
	for (const path of paths) {
		await page.goto(demo.url + path);
		await page.waitForTimeout(1800);
		shots.push(await page.screenshot());
	}
	await page.context().close();
	return shots;
}

/**
 * The name, the tagline, the eye and the ribbon of today as `docs/social.png`, at the size
 * GitHub asks of a social preview. The eye and the ribbon are the app's own, only larger.
 */
async function card() {
	const page = await signedIn({ colorScheme: 'dark', viewport: { width: 1280, height: 640 } });
	await page.waitForTimeout(1800);
	await page.evaluate(() => {
		const eye = document.querySelector<HTMLElement>('.iris.juggle')!.cloneNode(true) as HTMLElement;
		const ribbon = document.querySelector('section.ribbon')!.cloneNode(true) as HTMLElement;
		const card = document.createElement('div');
		card.className = 'card';
		card.innerHTML = `<h1>heimdall</h1>
			<p>a watchman for your context switches.<br>it won't stop you, but it will write down the time.</p>
			<style>
				.card { position: fixed; inset: 0; z-index: 9999; background: var(--bg); color: var(--ink) }
				.card h1 { position: absolute; left: 72px; top: 84px; margin: 0; font-size: 104px; font-weight: 640; letter-spacing: -0.045em; line-height: 1 }
				.card p { position: absolute; left: 76px; top: 218px; margin: 0; font-size: 31px; line-height: 1.4; color: var(--ink-2) }
				.card .iris { position: absolute; right: 72px; top: 72px; --s: 250px !important }
				.card .iris .in { animation: none }
				.card .ribbon { position: absolute; left: 45px; right: 45px; bottom: 34px; zoom: 1.6 }
				.card .top { margin-bottom: 14px }
				.card .now::after { animation: none }
			</style>`;
		card.append(eye, ribbon);
		document.body.append(card);
	});
	await page.screenshot({ path: join(docs, 'social.png') });
	await page.context().close();
}

/** The screens beside each other, with round corners, as `docs/<name>.webp`. */
async function save(name: string, shots: Buffer[], width: number, radius: number, line: string) {
	const gap = 28;
	const page = await browser.newPage({
		viewport: { width: shots.length * (width + gap) - gap, height: 100 },
		deviceScaleFactor: 1.5
	});
	const style = `width:${width}px;box-sizing:border-box;border:1px solid ${line};border-radius:${radius}px`;
	const images = shots.map(
		(png) => `<img style="${style}" src="data:image/png;base64,${png.toString('base64')}">`
	);
	await page.setContent(
		`<body style="margin:0;background:none;display:flex;align-items:start;gap:${gap}px">${images.join('')}`
	);
	await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
	const png = await page.screenshot({ fullPage: true, omitBackground: true });
	const webp = await page.evaluate(
		async (data) => {
			const image = new Image();
			image.src = data;
			await image.decode();
			const canvas = document.createElement('canvas');
			canvas.width = image.width;
			canvas.height = image.height;
			canvas.getContext('2d')!.drawImage(image, 0, 0);
			return canvas.toDataURL('image/webp', 0.92).split(',')[1];
		},
		`data:image/png;base64,${png.toString('base64')}`
	);
	await writeFile(join(docs, `${name}.webp`), Buffer.from(webp, 'base64'));
	await page.close();
}

try {
	await card();
	for (const colorScheme of ['light', 'dark'] as const) {
		const line = colorScheme === 'light' ? '#0002' : '#fff3';
		const desktop = { colorScheme, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
		await save(`today-${colorScheme}`, await screens(desktop, ['/']), 1440, 12, line);
		await save(`insights-${colorScheme}`, await screens(desktop, ['/insights']), 1440, 12, line);
		const phone = {
			colorScheme,
			viewport: { width: 390, height: 844 },
			deviceScaleFactor: 3,
			isMobile: true,
			hasTouch: true
		};
		await save(
			`phone-${colorScheme}`,
			await screens(phone, ['/', '/week', '/month']),
			390,
			28,
			line
		);
	}
} finally {
	await browser.close();
	demo.stop();
}
