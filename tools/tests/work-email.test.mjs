/*
 * Work emails only (asset-panda-site): no form is sent while its email is a personal mailbox.
 *
 * Opens the real pages in Chromium with every POST answered here, so nothing reaches HubSpot, Cal.com or
 * the Demo Guard plugin. By default this repo's script is put into pages that do not carry it yet; with
 * --served the page must bring its own.
 *
 *   node tools/tests/work-email.test.mjs [--base https://host] [--served] [--only text,text]
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const BASE = opt('--base', 'https://assetpanda1dev.wpenginepowered.com').replace(/\/$/, '');
const SERVED = args.includes('--served');
const ONLY = opt('--only', '');
const CONTROL = args.includes('--control'); // without the script: every Gmail check must then FAIL
const SUBMIT = /\/submissions\/v3\/|\/ap-demo\/v1\/lead/;
const plugin = fileURLToPath(new URL('../../gutenberg/plugins/asset-panda-site', import.meta.url));

/* The tag exactly as the plugin prints it. */
const tag = execFileSync('php', ['-r', `
define('ABSPATH', '/'); define('AP_SITE_DIR', $argv[1]);
function add_action() {}
function wp_json_encode($v, $f = 0) { return json_encode($v, $f); }
require $argv[1] . '/includes/environment.php'; require $argv[1] . '/includes/work-email.php';
echo ap_site_work_email_html(ap_site_defaults());`, plugin], { encoding: 'utf8' });
const inline = tag.replace(/^<script[^>]*>/, '').replace(/<\/script>\s*$/, '');

const PAGES = [
	['booking widget (demo)', '/get-a-demo/'],
	['booking widget (quote)', '/get-a-quote-pro/'],
	['trial, developer embed', '/start-a-free-trial-email-only/'],
	['AWS sign-up, developer embed', '/aws-marketplace-signup/'],
	['partners', '/partners/'],
	['ROI calculator', '/roi-calculator/'],
	['fire lander', '/products/asset-panda-for-fire/'],
	['higher education lander', '/products/asset-panda-for-higher-education/'],
	['K-12 lander', '/products/asset-panda-for-k12/'],
	['local government lander', '/products/asset-panda-for-local-government/'],
	['police lander', '/products/asset-panda-for-police/'],
	['public works lander', '/products/asset-panda-for-public-works/'],
	['white paper gate', '/resource-center/white-papers/questions-asset-tracking-software/'],
	['barcode labels', '/barcode-labels/'],
].filter(([name]) => ONLY.split(',').some((part) => name.includes(part)));

const EMAIL = 'input[type="email"], input[name="email"], input[name$="/email"]';
let failed = 0;
const say = (ok, name, detail = '') => {
	if (!ok) failed++;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? '  -- ' + detail : ''}`);
};

const browser = await chromium.launch();

/* The matching rule itself. */
{
	const page = await browser.newPage();
	await page.setContent('<form><input type="email" name="email"><button>Go</button></form><script>window.sent=0;document.querySelector("form").addEventListener("submit",e=>{e.preventDefault();window.sent++})</script>');
	await page.evaluate(inline);
	const sends = async (value) => {
		await page.fill('input', value);
		await page.evaluate(() => { window.sent = 0; });
		await page.click('button');
		return page.evaluate(() => window.sent === 1);
	};
	const refused = ['a@gmail.com', 'A.B@GMAIL.COM', 'a@yahoo.co.uk', 'a@yahoo.ca', 'a@outlook.com', 'a@hotmail.fr', 'a@live.com.au', 'a@icloud.com', 'a@comcast.net', 'a@mail.gmail.com'];
	const taken = ['a@assetpanda.com', 'a@notgmail.com', 'a@gmail.com.acme.com', 'a@outlook.acme.com', 'a@live.nation.com', 'a@k12.tx.us', 'a@yahooinc.com', 'a@acme.co.uk', 'a@live.ai'];
	for (const v of refused) say(!(await sends(v)), 'rule refuses ' + v);
	for (const v of taken) say(await sends(v), 'rule takes ' + v);
	/* A field nobody can see or change must not hold the form; a help text already tied to the field stays. */
	await page.fill('input', 'a@acme.com');
	await page.evaluate(() => { document.querySelector('form').insertAdjacentHTML('beforeend', '<input type="email" id="off" value="a@gmail.com" disabled><input type="email" id="hid" value="a@gmail.com" style="display:none">'); window.sent = 0; });
	await page.click('button');
	say(await page.evaluate(() => window.sent === 1), 'hidden and disabled email fields do not hold the form');
	const first = page.locator('input[name="email"]');
	await first.evaluate((n) => n.setAttribute('aria-describedby', 'help'));
	await first.fill('a@gmail.com');
	await page.click('button');
	const during = await first.getAttribute('aria-describedby');
	await first.fill('a@acme.com');
	say(/^help ap-work-email-/.test(during) && (await first.getAttribute('aria-describedby')) === 'help', 'existing help text stays tied to the field', during);
	await page.close();
}

async function check([name, path]) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const posts = [];
	await page.route('**/*', (route) => {
		const r = route.request();
		if (r.method() === 'POST') {
			posts.push(r.url().split('?')[0] + ' ' + (r.postData() || '').slice(0, 4000));
			return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ success: true, emailFree: false }) });
		}
		// The tag manager stays out: a test visit must not be counted.
		if (/googletagmanager|google-analytics|data\.assetpanda|cookiebot|api\.cal\.com/.test(r.url())) return route.abort();
		return route.continue();
	});
	const sent = (email) => posts.filter((p) => p.includes(email) || p.includes(encodeURIComponent(email)));
	try {
		await page.goto(`${BASE}${path}?fresh=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
		const has = await page.evaluate(() => !!window.apWorkEmailReady);
		if (SERVED) say(has, name + ': page carries the script');
		else if (!has && !CONTROL) await page.evaluate(inline);

		await page.evaluate(() => document.querySelector('[data-ap-hs-form]')?.scrollIntoView({ block: 'center' }));
		let where = null;
		for (let i = 0; i < 50 && !where; i++) {
			for (const frame of page.frames()) {
				const all = await frame.locator(EMAIL).all().catch(() => []);
				for (const el of all) {
					if (await el.isVisible().catch(() => false)) { where = { frame, el }; break; }
				}
				if (where) break;
			}
			if (!where) await page.waitForTimeout(400);
		}
		if (!where) { say(false, name + ': a form was drawn'); return; }
		const { frame, el } = where;
		// HubSpot's developer embed redraws the served form once its script runs; typing before that is lost.
		if (await page.locator('[data-ap-hs-embed="developer"]').count()) {
			await page.waitForFunction(() => window.HubSpotFormsV4?.getForms?.().length > 0, null, { timeout: 20000 });
			await page.waitForTimeout(500);
		}
		const kind = frame === page.mainFrame() ? 'in page' : 'in iframe';
		const form = frame.locator('form').filter({ has: el });
		const fillRest = async () => {
			// ZoomInfo is not loaded here; without its verdict the ROI form keeps its required name and company fields
			// hidden and never sends. Give the "could not fill" verdict, which makes the form show them.
			await frame.evaluate(() => {
				const mount = document.querySelector('[data-ap-roi-form][data-ap-hs-enrich]');
				if (!mount) return;
				for (const n of mount.getAttribute('data-ap-hs-enrich').split(/\s+/)) mount.querySelector(`[name="${n}"]`)?.setAttribute('data-zi-input-enriched', 'false');
			});
			await page.waitForTimeout(150);
			for (const field of await form.locator('input:visible, textarea:visible').all()) {
				const t = await field.getAttribute('type');
				const n = (await field.getAttribute('name')) || '';
				if (/email$/.test(n) || ['submit', 'checkbox', 'radio', 'button'].includes(t)) continue;
				if (!(await field.inputValue())) await field.fill(/phone/i.test(n) || t === 'tel' ? '+1 214 555 0100' : 'Test').catch(() => {});
			}
			for (const s of await form.locator('select:visible').all()) await s.selectOption({ index: 1 }).catch(() => {});
		};
		const shown = () => frame.evaluate(() => [...document.querySelectorAll('[id^="ap-work-email-"], [data-err="email"], .ap-hero-email-err')]
			.some((n) => !n.hidden && n.getClientRects().length && /work email address/.test(n.textContent)));
		const button = form.locator('button[type="submit"], input[type="submit"], button.ap-dw-btn').first();

		await el.click();
		await el.pressSequentially('test.person@gmail.com', { delay: 10 });
		await el.press('Tab');
		await page.waitForTimeout(300);
		say(await shown(), `${name} (${kind}): message on leaving the field`);
		await fillRest();
		await page.waitForTimeout(1600); // the booking widget's own minimum time
		await button.click();
		await page.waitForTimeout(1200);
		await el.press('Enter');
		await page.waitForTimeout(1200);
		say(await shown() && !sent('test.person@gmail.com').some((p) => SUBMIT.test(p.split(' ')[0])), `${name}: Gmail not sent by button or Enter`, sent('test.person@gmail.com').map((p) => p.split(' ')[0]).join(' '));
		if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${path.replace(/\W+/g, '_')}.png` });

		await el.fill('test.person@acme-example.com');
		await page.waitForTimeout(300);
		say(!(await shown()), `${name}: message gone with a work email`);
		await fillRest();
		await button.click();
		// A form may show more required fields on the first try (the ROI form's enrichment fields): fill and send again.
		for (let i = 0; i < 24 && !sent('test.person@acme-example.com').some((p) => SUBMIT.test(p.split(' ')[0])); i++) {
			await page.waitForTimeout(250);
			if (i % 8 === 7) { await fillRest(); await button.click({ timeout: 2000 }).catch(() => {}); }
		}
		const went = sent('test.person@acme-example.com').map((p) => p.split(' ')[0]);
		say(went.some((u) => SUBMIT.test(u)), `${name}: work email is sent`, went.join(' ') || 'no POST');
	} catch (e) {
		say(false, name, String(e.message).split('\n')[0]);
	} finally {
		await page.close();
	}
}

const queue = [...PAGES];
await Promise.all(Array.from({ length: 4 }, async () => {
	while (queue.length) await check(queue.shift());
}));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
