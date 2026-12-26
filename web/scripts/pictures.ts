/**
 * Takes the readme's pictures of a made-up life, on a desktop and on a phone, in light and in
 * dark. They never show anyone's real days.
 *
 *   bun scripts/pictures.ts           (writes ../docs)
 *
 * It needs what demo.ts needs, and playwright's chromium.
 */
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContextOptions } from '@playwright/test';
import { startDemo } from './demo.ts';

const ZONE = 'America/Sao_Paulo';
/** A thursday afternoon. */
const NOW = Date.parse('2026-12-17T15:42:00-03:00');

const docs = resolve(import.meta.dirname, '../../docs');
const demo = await startDemo('127.0.0.1:0', NOW, ZONE);
const browser = await chromium.launch();

/** `paths` as one signed-in device sees them, once everything synced and settled. */
async function screens(device: BrowserContextOptions, paths: string[]): Promise<Buffer[]> {
	const context = await browser.newContext({ timezoneId: ZONE, locale: 'en-US', ...device });
	const [name, value] = demo.cookie.split('=');
	await context.addCookies([{ name, value, url: demo.url }]);
	await context.clock.install({ time: NOW });
	const page = await context.newPage();
	await page.goto(demo.url);
	await page.getByRole('region', { name: "today's watch" }).waitFor();
	const shots: Buffer[] = [];
	for (const path of paths) {
		await page.goto(demo.url + path);
		await page.waitForTimeout(1800);
		shots.push(await page.screenshot());
	}
	await context.close();
	return shots;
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
