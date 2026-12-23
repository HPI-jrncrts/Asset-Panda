/*
 * form-hero: a form that redirects after it is sent must not leave the page before the tag manager's
 * listeners have heard HubSpot's "form sent" signal (they are what counts the conversion).
 *
 * The real ui/components/form-hero/behaviour.js runs in Chromium against a small fixture page: a kit
 * mount, a stand-in for HubSpot's developer embed (window.HubSpotFormsV4) and, per case, a stand-in for
 * the site plugin's late tag-manager loader (window.apStartTags, window.google_tag_manager, a listener
 * tag, eventCallback on dataLayer messages). Nothing leaves the machine: every request is answered here.
 *
 *   node tools/tests/form-hero-tags.test.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const KIT = readFileSync(resolve(here, '../../ui/components/form-hero/behaviour.js'), 'utf8');
const SENT = 'hs-form-event:on-submission:success';

/*
 * mode: none (no loader on the page) | ready (container already running) | slow (runs `delay` ms after it
 * is asked for) | blocked (never loads). auto: the loader starts by itself as the page loads, as the real
 * one does in a quiet moment. embed: developer (default) | v2 (HubSpot's classic embed).
 */
function fixture({ mode, delay, after, auto, embed }) {
	const loader = mode === 'none' ? '' : `<script>
window.dataLayer = window.dataLayer || [];
(function () {
	var go = 0;
	function boot() {
		window.google_tag_manager = { 'GTM-TEST': {} };
		// A listener tag, as the container's HubSpot listeners are: it can only hear what is raised after it runs.
		window.addEventListener('${SENT}', function (e) {
			var f = window.HubSpotFormsV4.getFormFromEvent(e);
			console.log('T|heard|' + (f ? f.getFormId() : ''));
			window.dataLayer.push({ event: 'hubspot-form-success', 'hs-form-guid': f ? f.getFormId() : '' });
		});
		// Work through the queue in order, then every later message, calling eventCallback as the container does.
		var dl = window.dataLayer, at = 0, busy = false;
		function drain() {
			if (busy) return;
			busy = true;
			while (at < dl.length) {
				(function (m) {
					if (m && typeof m.eventCallback === 'function') setTimeout(function () { m.eventCallback('GTM-TEST'); }, 0);
				})(dl[at++]);
			}
			busy = false;
		}
		var push = dl.push;
		dl.push = function () { var r = push.apply(dl, arguments); drain(); return r; };
		drain();
	}
	function start() {
		if (go) return;
		go = 1;
		window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
		${mode === 'blocked' ? '' : mode === 'ready' ? 'boot();' : `setTimeout(boot, ${delay});`}
	}
	window.apStartTags = function () { console.log('T|start'); start(); };
	${mode === 'ready' || auto ? 'start();' : ''}
})();
</script>`;
	const v2 = embed === 'v2';
	return `<!doctype html><html><head><meta charset="utf-8">${loader}</head><body>
<div id="m1" class="ap-form-hero__form" data-ap-form-hero data-ap-hs-portal="1" data-ap-hs-form="form-a" data-ap-hs-region="na2"${v2 ? '' : ' data-ap-hs-embed="developer"'}${after ? ' data-ap-hs-after="https://app.test/signup?trial_token={trial_token}"' : ''}>
	<div class="hs-form-html"><div id="inst-a-r"><form class="hsfc-Form"><input name="0-1/email" type="email" value="visitor@example.com"><button type="submit">Start</button></form></div></div>
</div>
<script>
(function () {
	var fields = {};
	var form = {
		getInstanceId: function () { return 'inst-a'; },
		getFormId: function () { return 'form-a'; },
		setFieldValue: function (k, v) { fields[k] = v; },
		getFormFieldValues: function () { return Promise.resolve(Object.keys(fields).map(function (k) { return { name: k, value: fields[k] }; })); }
	};
	window.__fields = fields;
	window.HubSpotFormsV4 = {
		getForms: function () { return [form]; },
		getFormFromEvent: function (e) { return e && e.detail && e.detail.instanceId === 'inst-a' ? form : null; }
	};
	// The classic embed: the kit hands it the callbacks, the test calls them as HubSpot would.
	window.hbspt = { forms: { create: function (options) { window.__v2 = options; } } };
	// HubSpot sends the form itself; the page never navigates on submit.
	document.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); });
	new MutationObserver(function (list) {
		list.forEach(function (m) {
			Array.prototype.forEach.call(m.addedNodes, function (n) {
				if (n.classList && n.classList.contains('ap-form-hero__after')) console.log('T|link|' + n.querySelector('a').href);
			});
		});
	}).observe(document.getElementById('m1'), { childList: true });
})();
</script>
<script>${KIT}</script>
</body></html>`;
}

async function run(browser, opts, act) {
	const context = await browser.newContext();
	const page = await context.newPage();
	const log = [];
	const app = [];
	const t = { t0: 0 };
	page.on('console', (msg) => {
		const text = msg.text();
		if (text.startsWith('T|')) log.push({ at: Date.now(), parts: text.split('|').slice(1) });
	});
	await context.route('**/*', (route) => {
		const u = new URL(route.request().url());
		if (u.hostname === 'kit.test') return route.fulfill({ status: 200, contentType: 'text/html', body: fixture(opts) });
		if (u.hostname === 'app.test') {
			app.push({ at: Date.now(), token: u.searchParams.get('trial_token') || '' });
			// A slow app keeps the form's page alive after the redirect began, as a slow line does.
			return new Promise((done) => setTimeout(done, opts.appDelay || 0)).then(() => route.fulfill({ status: 200, contentType: 'text/html', body: 'app' }).catch(() => {}));
		}
		return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
	});
	await page.goto('https://kit.test/');
	await page.waitForFunction(({ needsToken, v2 }) => {
		if (v2) return !!window.__v2;
		const m = document.getElementById('m1');
		return m.getAttribute(needsToken ? 'data-ap-hs-token' : 'data-ap-hs-mounted') === '1';
	}, { needsToken: opts.after, v2: opts.embed === 'v2' }, { timeout: 5000 });
	if (opts.wait) await page.waitForTimeout(opts.wait);
	const fieldToken = await page.evaluate(() => window.__fields['0-1/trial_token'] || '');
	t.t0 = Date.now();
	await act(page);
	await page.waitForTimeout(opts.settle || 2600);
	const result = {
		fieldToken,
		leftAfter: app.length ? app[0].at - t.t0 : null,
		appRequests: app.length,
		appToken: app.length ? app[0].token : '',
		heard: log.filter((l) => l.parts[0] === 'heard'),
		starts: log.filter((l) => l.parts[0] === 'start'),
		links: log.filter((l) => l.parts[0] === 'link'),
		t0: t.t0,
		firstApp: app.length ? app[0].at : null,
	};
	await context.close();
	return result;
}

const sent = (page) => page.evaluate((name) => {
	window.dispatchEvent(new CustomEvent(name, { detail: { formId: 'form-a', instanceId: 'inst-a' } }));
}, SENT);

const submit = (page) => page.click('button[type="submit"]');
const between = (v, lo, hi) => v !== null && v >= lo && v <= hi;

/*
 * Times are from just before the test acts (the submit, or HubSpot's answer when there is no submit).
 * The kit's rule: a container that took t to start gets 2.5 x t more (0.4 s at least) before the redirect,
 * never more than 3 s after HubSpot's answer; one not running 2 s after it was asked for is given up on.
 */
const cases = [
	{
		name: 'no loader on the page: redirects at once with the form\'s token',
		opts: { mode: 'none', delay: 0, after: true },
		act: sent,
		check: (r) => [
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 0, 300), 'left within 0.3 s, took ' + r.leftAfter],
			[!!r.fieldToken && r.appToken === r.fieldToken, 'address token equals the form\'s token'],
			[r.links.length === 1, 'one "Continue" link, got ' + r.links.length],
		],
	},
	{
		name: 'container running before the visitor submits: redirects at once, heard once',
		opts: { mode: 'ready', delay: 0, after: true },
		act: async (page) => { await submit(page); await sent(page); },
		check: (r) => [
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 0, 400), 'left within 0.4 s, took ' + r.leftAfter],
			[r.heard.length === 1, 'listener heard it once, heard ' + r.heard.length],
			[r.starts.length === 0, 'the loader was not asked again, calls: ' + r.starts.length],
			[r.appToken === r.fieldToken, 'address token equals the form\'s token'],
		],
	},
	{
		name: 'container not asked for when HubSpot answers (0.4 s to start): starts it, repeats the signal once, leaves about 1 s after it ran',
		opts: { mode: 'slow', delay: 400, after: true },
		act: sent,
		check: (r) => [
			[r.starts.length >= 1, 'the kit asked the loader to start, calls: ' + r.starts.length],
			[r.heard.length === 1, 'listener heard it once, heard ' + r.heard.length],
			[r.heard.length === 1 && r.heard[0].parts[1] === 'form-a', 'the repeated signal resolves to the form'],
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[r.heard.length === 1 && r.firstApp !== null && r.heard[0].at <= r.firstApp, 'heard before the page was left'],
			[between(r.leftAfter, 1300, 1800), 'left about 1.4 s after the answer (0.4 s to start + 2.5 x 0.4 s), took ' + r.leftAfter],
			[r.appToken === r.fieldToken, 'address token equals the form\'s token'],
			[r.links.length === 1, 'one "Continue" link, got ' + r.links.length],
		],
	},
	{
		name: 'started at submit (0.2 s to start), HubSpot answers at 0.5 s: no second signal, leaves about 0.5 s after it ran',
		opts: { mode: 'slow', delay: 200, after: true },
		act: async (page) => { await submit(page); await page.waitForTimeout(500); await sent(page); },
		check: (r) => [
			[r.starts.length >= 1, 'the loader was asked to start at submit, calls: ' + r.starts.length],
			[r.heard.length === 1, 'listener heard it once, heard ' + r.heard.length],
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 650, 1050), 'left about 0.7 s after the submit (0.2 s to start + 0.5 s), took ' + r.leftAfter],
			[r.appToken === r.fieldToken, 'address token equals the form\'s token'],
		],
	},
	{
		name: 'slower container (0.8 s to start), HubSpot answers just after it ran: it still gets 2.5 x its start time to send',
		opts: { mode: 'slow', delay: 800, after: true, settle: 4200 },
		act: async (page) => { await submit(page); await page.waitForTimeout(900); await sent(page); },
		check: (r) => [
			[r.heard.length === 1, 'listener heard it once, heard ' + r.heard.length],
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 2700, 3200), 'left about 2.8 s after the submit (0.8 s to start + 2 s), took ' + r.leftAfter],
		],
	},
	{
		name: 'very slow container (1.45 s to start): the redirect is never held more than 3 s after HubSpot\'s answer',
		opts: { mode: 'slow', delay: 1450, after: true, settle: 6000 },
		act: async (page) => { await submit(page); await page.waitForTimeout(1490); await sent(page); },
		check: (r) => [
			[r.heard.length === 1, 'listener heard it once, heard ' + r.heard.length],
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 4350, 4900), 'left about 3 s after the answer (4.5 s after the submit), took ' + r.leftAfter],
		],
	},
	{
		name: 'started at an earlier submit, long since running when HubSpot answers: redirects at once',
		opts: { mode: 'slow', delay: 200, after: true, settle: 4200 },
		act: async (page) => { await submit(page); await page.waitForTimeout(1900); await sent(page); },
		check: (r) => [
			[r.heard.length === 1, 'listener heard it once, heard ' + r.heard.length],
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 1900, 2350), 'left within 0.4 s of the answer, took ' + r.leftAfter + ' from the submit'],
		],
	},
	{
		name: 'container blocked, visitor submits straight away: gives up 2 s after asking for it, then redirects',
		opts: { mode: 'blocked', delay: 0, after: true, settle: 3400 },
		act: sent,
		check: (r) => [
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 1900, 2450), 'left about 2 s after the answer, took ' + r.leftAfter],
			[r.heard.length === 0, 'no listener, heard ' + r.heard.length],
			[r.appToken === r.fieldToken, 'address token equals the form\'s token'],
		],
	},
	{
		name: 'container blocked, loader asked for it long before the submit: no wait at all',
		opts: { mode: 'blocked', delay: 0, after: true, auto: true, wait: 2300 },
		act: async (page) => { await submit(page); await sent(page); },
		check: (r) => [
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 0, 400), 'left within 0.4 s, took ' + r.leftAfter],
		],
	},
	{
		name: 'container that only runs after the kit gave up: no repeated signal, no second redirect',
		opts: { mode: 'slow', delay: 2400, after: true, appDelay: 1200, settle: 4400 },
		act: sent,
		check: (r) => [
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 1900, 2450), 'left about 2 s after the answer, took ' + r.leftAfter],
			[r.heard.length === 0, 'no repeated signal, heard ' + r.heard.length],
		],
	},
	{
		name: 'visitor presses "Continue" during the wait: one navigation, the automatic redirect stands down',
		opts: { mode: 'slow', delay: 400, after: true, appDelay: 2500, settle: 4600 },
		act: async (page) => {
			await sent(page);
			await page.waitForTimeout(100);
			await page.evaluate(() => { document.querySelector('.ap-form-hero__after a').click(); });
		},
		check: (r) => [
			[r.appRequests === 1, 'one request to the app, got ' + r.appRequests],
			[between(r.leftAfter, 50, 400), 'left when the link was pressed, took ' + r.leftAfter],
		],
	},
	{
		name: 'pressing submit on a redirecting form starts the container (before HubSpot answers)',
		opts: { mode: 'slow', delay: 400, after: true, settle: 900 },
		act: submit,
		check: (r) => [
			[r.starts.length >= 1, 'the loader was asked to start, calls: ' + r.starts.length],
			[r.appRequests === 0, 'no redirect on submit alone, got ' + r.appRequests],
		],
	},
	{
		name: 'a form without a redirect is left alone: submit does not start the container, sending does not redirect',
		opts: { mode: 'slow', delay: 400, after: false, settle: 900 },
		act: async (page) => { await submit(page); await sent(page); },
		check: (r) => [
			[r.starts.length === 0, 'the loader was not asked to start, calls: ' + r.starts.length],
			[r.appRequests === 0, 'no redirect, got ' + r.appRequests],
			[r.heard.length === 0, 'no repeated signal, heard ' + r.heard.length],
		],
	},
	{
		name: 'classic (v2) embed with a redirect is unchanged: redirects at once, never touches the tag manager',
		opts: { mode: 'slow', delay: 400, after: true, embed: 'v2', settle: 900 },
		act: (page) => page.evaluate(() => { window.__v2.onBeforeFormSubmit(); window.__v2.onFormSubmitted(); }),
		check: (r) => [
			[r.appRequests === 1, 'one redirect, got ' + r.appRequests],
			[between(r.leftAfter, 0, 300), 'left within 0.3 s, took ' + r.leftAfter],
			[r.starts.length === 0, 'the loader was not asked to start, calls: ' + r.starts.length],
			[r.links.length === 1, 'one "Continue" link, got ' + r.links.length],
		],
	},
];

const browser = await chromium.launch({ headless: true });
let failed = 0;
for (const c of cases) {
	const r = await run(browser, c.opts, c.act);
	const bad = c.check(r).filter(([ok]) => !ok).map(([, why]) => why);
	if (bad.length) failed++;
	console.log((bad.length ? 'FAIL  ' : 'PASS  ') + c.name + (bad.length ? '\n        expected: ' + bad.join('\n        expected: ') : ''));
}
await browser.close();
console.log(failed ? `\n${failed} of ${cases.length} failed` : `\nall ${cases.length} passed`);
process.exit(failed ? 1 : 0);
