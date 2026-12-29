/*
 * ROI and pricing quote forms: they can be sent whatever ZoomInfo FormComplete answers, or if it never does.
 *
 * Opens the real pages in Chromium with every POST answered here, so nothing reaches HubSpot, and the tag
 * manager blocked, so ZoomInfo never loads: its verdict is simulated. By default the page gets this repo's
 * ui/ scripts in place of its own; with --served it keeps the ones it brings.
 *
 *   node tools/tests/enrich-form.test.mjs [--base https://host] [--served] [--only text,text]
 */
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const BASE = opt('--base', 'https://assetpanda1dev.wpenginepowered.com').replace(/\/$/, '');
const SERVED = args.includes('--served');
const ONLY = opt('--only', '');
const EMAIL = 'test.person@acme-example.com';
const VALUES = { firstname: 'Test', lastname: 'Person', company: 'Acme Example', phone: '+1 214 555 0100', phone_entered_by_prospect: '+1 214 555 0100' };

const FORMS = [['roi', '/roi-calculator/'], ['pricing', '/new-pricing/']];
const CASES = ['no answer', 'could not fill', 'filled', 'filled but empty', 'filled late'];
const runs = FORMS.flatMap(([kind, path]) => CASES.map((verdict) => ({ kind, path, verdict, name: `${kind}, ${verdict}` })))
	.filter(({ name }) => ONLY.split(',').some((part) => name.includes(part)));

let failed = 0;
const say = (ok, name, detail = '') => {
	if (!ok) failed++;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? '  -- ' + detail : ''}`);
};

const browser = await chromium.launch();

async function check({ kind, path, verdict, name }) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const posts = [];
	let replaced = false;
	await page.route('**/*', (route) => {
		const r = route.request();
		if (r.method() === 'POST') {
			if (/\/submissions\/v3\//.test(r.url())) posts.push(r.postData() || '');
			return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"success":true}' });
		}
		if (/googletagmanager|google-analytics|data\.assetpanda|cookiebot|zoominfo/.test(r.url())) return route.abort();
		if (!SERVED && r.url().includes(`/components/${kind}-hero/behaviour.js`)) {
			replaced = true;
			return route.fulfill({ contentType: 'text/javascript', body: readFileSync(new URL(`../../ui/components/${kind}-hero/behaviour.js`, import.meta.url), 'utf8') });
		}
		return route.continue();
	});
	try {
		await page.goto(`${BASE}${path}?fresh=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
		const mount = page.locator(`[data-ap-${kind}-form][data-ap-hs-form]`).first();
		await mount.scrollIntoViewIfNeeded();
		const email = mount.locator('input[name="email"]');
		await email.waitFor({ timeout: 25000 });
		await page.waitForTimeout(500);
		if (!SERVED && !replaced) throw new Error('the repo script was not put into the page');

		const enrich = (await mount.getAttribute('data-ap-hs-enrich')).split(/\s+/);
		const fields = [];
		for (const n of enrich) if (await mount.locator(`input[name="${n}"]:not([type="hidden"])`).count()) fields.push(n);
		const field = (n) => mount.locator(`input[name="${n}"]`);
		const visible = async () => {
			const out = [];
			for (const n of fields) if (await field(n).isVisible()) out.push(n);
			return out;
		};
		const all = (list) => list.length === fields.length;
		const zoominfo = (state, values) => mount.evaluate((el, [names, s, v]) => {
			for (const n of names) {
				const input = el.querySelector(`input[name="${n}"]`);
				if (v) {
					Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, v[n]);
					input.dispatchEvent(new Event('input', { bubbles: true }));
					input.dispatchEvent(new Event('change', { bubbles: true }));
				}
				input.setAttribute('data-zi-input-enriched', s);
			}
		}, [fields, state, values]);
		const type = async () => {
			for (const n of fields) {
				await field(n).click({ timeout: 3000 });
				await field(n).pressSequentially(VALUES[n], { delay: 5, timeout: 3000 });
			}
		};
		const submit = () => mount.locator('[type="submit"]').first().click();
		const sent = async () => {
			for (let i = 0; i < 20 && !posts.length; i++) await page.waitForTimeout(150);
			if (posts.length !== 1) return false;
			const got = Object.fromEntries([...posts[0].matchAll(/name="([^"]+)"\r?\n\r?\n([^\r\n]*)/g)].map((m) => [m[1], m[2]])); // multipart form
			return got.email === EMAIL && fields.every((n) => got[n] === VALUES[n]);
		};

		await email.fill(EMAIL);
		const phone = mount.locator('input[name="phone_entered_by_prospect"]');
		if (!fields.includes('phone_entered_by_prospect') && await phone.count()) await phone.fill(VALUES.phone);
		say(!(await visible()).length && ['firstname', 'lastname', 'company'].every((n) => fields.includes(n)), `${name}: name and company start hidden`, fields.join(' '));

		if (verdict === 'filled') {
			await zoominfo('true', VALUES);
			await page.waitForTimeout(300);
			say(!(await visible()).length, `${name}: filled fields stay hidden`);
			await submit();
			say(await sent(), `${name}: sent on the first click`, `${posts.length} sent`);
			return;
		}
		if (verdict === 'could not fill') {
			await zoominfo('false');
			await page.waitForTimeout(300);
			say(all(await visible()), `${name}: fields shown before any click`);
			await type();
			await submit();
			say(await sent(), `${name}: sent on the first click`, `${posts.length} sent`);
			return;
		}
		if (verdict === 'filled but empty') await zoominfo('true');
		await submit();
		// HubSpot redraws the form with its errors; that redraw is what used to hide the fields again.
		await mount.locator('.hs-error-msg, .hs-error-msgs').first().waitFor({ state: 'attached', timeout: 5000 });
		await page.waitForTimeout(500);
		const asked = await visible();
		say(all(asked) && !posts.length, `${name}: fields shown and kept after the click`, asked.join(' ') || 'none shown');
		if (!all(asked)) return;
		if (verdict === 'filled late') {
			await zoominfo('true', VALUES);
			await page.waitForTimeout(300);
			say(all(await visible()), `${name}: fields the visitor was asked for do not vanish`);
		} else {
			await type();
		}
		await submit();
		say(await sent(), `${name}: sent on the second click`, `${posts.length} sent`);
	} catch (e) {
		say(false, name, String(e.message).split('\n')[0]);
	} finally {
		await page.close();
	}
}

if (!runs.length) say(false, 'no test matches --only');
const queue = [...runs];
await Promise.all(Array.from({ length: 4 }, async () => {
	while (queue.length) await check(queue.shift());
}));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
