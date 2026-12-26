/**
 * heimdall over a made-up life, on a real server that goes away with its data on ctrl-c.
 *
 *   bun scripts/demo.ts [--listen 127.0.0.1:7979]
 *
 * It needs the server (`cargo build --release`) and the web app (`bun run build`) built, or
 * `HEIMDALL_BIN` and `HEIMDALL_WEB_DIR` pointing at them.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { madeUpLife } from './made-up.ts';

export const PASSWORD = 'bifrost';
const WEB = resolve(import.meta.dirname, '..');
const BIN = process.env.HEIMDALL_BIN ?? resolve(WEB, '../target/release/heimdall');
const WEB_DIR = process.env.HEIMDALL_WEB_DIR ?? resolve(WEB, 'build');
/** The most ops the server takes in one request. */
const PUSH_LIMIT = 500;

export type Demo = { readonly url: string; readonly cookie: string; stop(): void };

/** Starts a server on a temporary directory and gives it the life that ends at `now`. */
export async function startDemo(listen: string, now: number, zone: string): Promise<Demo> {
	for (const [what, path] of [
		['server', BIN],
		['web app', join(WEB_DIR, 'index.html')]
	]) {
		if (!existsSync(path)) throw new Error(`the ${what} is not built: ${path} is missing`);
	}
	const dir = mkdtempSync(join(tmpdir(), 'heimdall-demo-'));
	const hash = spawnSync(BIN, ['hash-password'], { input: PASSWORD, encoding: 'utf8' });
	writeFileSync(join(dir, 'hash'), hash.stdout);
	const server = spawn(
		BIN,
		[
			...['--listen', listen, '--data-dir', join(dir, 'data'), '--web-dir', WEB_DIR],
			...['--password-hash-file', join(dir, 'hash'), '--insecure-cookies']
		],
		{ env: { ...process.env, RUST_LOG: 'info', NO_COLOR: '1' } }
	);
	const stop = () => {
		server.kill();
		rmSync(dir, { recursive: true, force: true });
	};
	try {
		const url = await new Promise<string>((ok, fail) => {
			let log = '';
			const read = (chunk: Buffer) => {
				log += chunk.toString();
				const address = /listening on (\S+)/.exec(log)?.[1];
				if (address) ok(`http://${address}`);
			};
			server.stdout.on('data', read);
			server.stderr.on('data', read);
			server.on('exit', () => fail(new Error(`the server did not start:\n${log}`)));
		});
		const post = async (path: string, body: unknown, cookie = '') => {
			const response = await fetch(url + path, {
				method: 'POST',
				headers: { 'content-type': 'application/json', cookie },
				body: JSON.stringify(body)
			});
			if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
			return response;
		};
		const login = await post('/api/login', { password: PASSWORD });
		const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
		const ops = madeUpLife(now, zone);
		for (let i = 0; i < ops.length; i += PUSH_LIMIT) {
			await post('/api/sync', { after: 0, ops: ops.slice(i, i + PUSH_LIMIT) }, cookie);
		}
		return { url, cookie, stop };
	} catch (error) {
		stop();
		throw error;
	}
}

if (import.meta.main) {
	const flag = process.argv.indexOf('--listen');
	const listen = flag > 0 ? process.argv[flag + 1] : '127.0.0.1:7979';
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const demo = await startDemo(listen, Date.now(), zone);
	console.log(`heimdall runs at ${demo.url}, and the password is ${PASSWORD}`);
	console.log('ctrl-c stops it and throws its data away');
	for (const signal of ['SIGINT', 'SIGTERM'] as const) {
		process.on(signal, () => {
			demo.stop();
			process.exit();
		});
	}
}
