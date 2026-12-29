<?php
/**
 * Work emails only: a form on the site is not sent while its email is a personal mailbox.
 *
 * Joseph, 2026-12-29 (Jon and Sophie: "The sales team would like to block form fills from Gmail
 * addresses"): a visitor who gives Gmail, Outlook, Yahoo or another personal address sees "Please use
 * your work email address…" under the field, and nothing is sent until they change it.
 *
 * One script (assets/work-email.js) covers every form, whoever draws it: the kit's booking widget and
 * homepage email bar, HubSpot's classic and developer embeds, and HubSpot forms inside HubSpot's own
 * iframe. It listens on the window ahead of the form's own handlers, so a refused form reaches neither
 * HubSpot, the Demo Guard plugin nor the tag manager's listeners. It replaces the booking widget's older
 * data-work-email rule, which still captured the lead.
 *
 * Why here and not in HubSpot: the booking widget sends through HubSpot's submission API in the
 * background. HubSpot's own "block free email providers" would refuse that lead silently while the
 * visitor still got the calendar.
 *
 * This is a check in the visitor's browser. A script that posts straight to HubSpot's address never
 * loads the page and is not stopped by it.
 *
 * Runs on any host. Settings → Asset Panda Site → Work emails only: on/off, message, domains, and
 * pages left out.
 *
 * @package AssetPandaSite
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Personal mailbox providers. "yahoo.*" is the name with any country ending (yahoo.co.uk, yahoo.ca).
 *
 * @return string[]
 */
function ap_site_work_email_default_domains() {
	return array(
		'gmail.com', 'googlemail.com', 'yahoo.*', 'ymail.com', 'rocketmail.com', 'outlook.*', 'hotmail.*', 'msn.com',
		'live.com', 'live.co.uk', 'live.ca', 'live.com.au', 'live.fr', 'live.nl', 'live.de', 'live.it', 'live.be', 'live.ie', 'live.in',
		'live.se', 'live.dk', 'live.no', 'live.cn', 'live.jp', 'live.com.mx', 'live.com.pt', 'live.com.sg', 'live.co.za',
		'aol.com', 'icloud.com', 'me.com', 'mac.com', 'protonmail.com', 'protonmail.ch', 'proton.me', 'pm.me', 'gmx.*', 'yandex.*', 'mail.ru',
		'mail.com', 'email.com', 'inbox.com', 'zoho.com', 'zohomail.com', 'fastmail.com', 'hey.com', 'tutanota.com', 'tutanota.de', 'tuta.io', 'tuta.com',
		'hushmail.com', 'duck.com', 'qq.com', '163.com', '126.com', 'naver.com', 'daum.net', 'rediffmail.com',
		'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'bellsouth.net', 'cox.net', 'charter.net', 'optonline.net',
		'earthlink.net', 'btinternet.com', 'sky.com', 'talktalk.net', 'virginmedia.com', 'shaw.ca', 'rogers.com',
		'sympatico.ca', 'telus.net', 'bigpond.com', 'optusnet.com.au', 'iinet.net.au', 'xtra.co.nz',
		'mailinator.com', 'guerrillamail.com', 'yopmail.com', '10minutemail.com', 'temp-mail.org',
	);
}

/**
 * A domain entry as the script reads it: "gmail.com" or "yahoo.*"; '' when it is neither.
 *
 * @param string $entry Raw entry ("@gmail.com" is accepted).
 * @return string
 */
function ap_site_work_email_domain( $entry ) {
	$entry = strtolower( ltrim( trim( (string) $entry ), '@' ) );
	return preg_match( '/^(?:[a-z0-9-]+\.)+(?:[a-z]{2,}|\*)$/', $entry ) ? $entry : '';
}

/** Whether the check runs on this request. */
function ap_site_work_email_on() {
	if ( defined( 'AP_SITE_DISABLE' ) && AP_SITE_DISABLE ) {
		return false;
	}
	if ( ! ap_site_setting( 'work_email' ) || ! ap_site_front_context() ) {
		return false;
	}
	return ! ap_site_path_matches( ap_site_request_path(), ap_site_setting( 'work_email_exclude' ) );
}

/**
 * The inline script tag, '' when there is nothing to check. Inline, so it is in place before any form
 * can be sent and a page never runs half of it from an old cached file.
 *
 * @param array|null $s Settings.
 * @return string
 */
function ap_site_work_email_html( $s = null ) {
	$s       = is_array( $s ) ? $s : ap_site_settings();
	$domains = array_values( array_filter( array_map( 'ap_site_work_email_domain', (array) $s['work_email_domains'] ) ) );
	$script  = file_get_contents( AP_SITE_DIR . '/assets/work-email.js' ); // phpcs:ignore WordPress.WP.AlternativeFunctions -- a file of this plugin.
	if ( ! $domains || ! is_string( $script ) || '' === $script ) {
		return '';
	}
	$config = wp_json_encode(
		array(
			'domains' => $domains,
			'message' => (string) $s['work_email_message'],
		),
		JSON_HEX_TAG | JSON_HEX_AMP
	);
	return '<script id="ap-work-email" data-cookieconsent="ignore" data-no-defer="1" data-no-optimize="1">window.apWorkEmail=' . $config . ";\n" . $script . "</script>\n";
}

add_action(
	'wp_footer',
	static function () {
		ap_site_guard(
			static function () {
				if ( ap_site_work_email_on() ) {
					echo ap_site_work_email_html(); // phpcs:ignore WordPress.Security.EscapeOutput -- JSON-encoded settings and this plugin's own script.
				}
			}
		);
	},
	2
);
