/* Work emails only: see includes/work-email.php. Settings arrive in window.apWorkEmail. */
(function () {
	'use strict';

	var config = window.apWorkEmail || {};
	var domains = config.domains || [];
	var message = config.message || 'Please use your work email address.';
	var FIELDS = 'input[type="email"], input[name="email"], input[name$="/email"]';
	var seen = typeof WeakSet === 'function' ? new WeakSet() : null;
	if (!domains.length || !seen || window.apWorkEmailReady) {
		return;
	}
	window.apWorkEmailReady = true;

	/* "gmail.com" matches itself and its subdomains; "yahoo.*" matches yahoo.com, yahoo.ca, yahoo.co.uk. */
	function isPersonal(value) {
		var domain = String(value || '').trim().toLowerCase().split('@')[1] || '';
		return !!domain && domains.some(function (entry) {
			if (entry.slice(-2) === '.*') {
				var name = entry.slice(0, -1);
				return domain.indexOf(name) === 0 && /^[a-z]{2,3}(\.[a-z]{2})?$/.test(domain.slice(name.length));
			}
			return domain === entry || domain.slice(-entry.length - 1) === '.' + entry;
		});
	}

	function isField(el) {
		return !!(el && el.matches && el.matches(FIELDS));
	}

	/* Only a field the visitor can see and change: a refusal nobody can see would lock the form. */
	function personalField(form) {
		return Array.prototype.filter.call(form.querySelectorAll(FIELDS), function (input) {
			return !input.disabled && input.getClientRects().length > 0 && isPersonal(input.value);
		})[0] || null;
	}

	/* The booking widget and the homepage bar have an error line of their own; other forms get one. */
	function ownLine(input) {
		var form = input.closest('form');
		return form ? form.querySelector('[data-err="email"], .ap-hero-email-err') : null;
	}

	function refuse(input) {
		var line = ownLine(input);
		if (line) {
			line.textContent = message;
			line.hidden = false;
		} else {
			line = input.apWorkEmailLine;
			if (!line || !line.isConnected) {
				line = input.ownerDocument.createElement('p');
				line.id = 'ap-work-email-' + Math.random().toString(36).slice(2, 8);
				line.setAttribute('role', 'alert');
				line.style.cssText = 'margin:6px 0 0;padding:0;color:#c62828;background:none;font:500 13px/1.4 Manrope,Arial,sans-serif;text-align:left;width:100%';
				var field = input.closest('.hs-form-field, .hsfc-EmailField') || input;
				field.parentNode.insertBefore(line, field.nextSibling);
				input.apWorkEmailLine = line;
				input.apWorkEmailDescribed = input.getAttribute('aria-describedby');
				input.setAttribute('aria-describedby', ((input.apWorkEmailDescribed || '') + ' ' + line.id).trim());
			}
			line.textContent = message;
		}
		input.setAttribute('aria-invalid', 'true');
		input.apWorkEmailRefused = true;
	}

	function accept(input) {
		if (!input.apWorkEmailRefused) {
			return;
		}
		input.apWorkEmailRefused = false;
		input.removeAttribute('aria-invalid');
		var line = ownLine(input);
		if (line) {
			if (line.textContent === message) {
				line.hidden = true;
			}
		} else if (input.apWorkEmailLine) {
			if (input.apWorkEmailDescribed) {
				input.setAttribute('aria-describedby', input.apWorkEmailDescribed);
			} else {
				input.removeAttribute('aria-describedby');
			}
			input.apWorkEmailLine.remove();
			input.apWorkEmailLine = null;
		}
	}

	function stop(event, input) {
		event.preventDefault();
		event.stopImmediatePropagation();
		refuse(input);
		input.focus();
	}

	/* On the window, capturing: ahead of HubSpot's, the kit's and the tag manager's own listeners. */
	function watch(win) {
		var doc;
		try {
			doc = win.document;
		} catch (e) {
			return; // Another site's frame.
		}
		if (!doc || seen.has(doc)) {
			return;
		}
		seen.add(doc);
		win.addEventListener('submit', function (event) {
			var input = event.target && event.target.querySelectorAll ? personalField(event.target) : null;
			if (input) {
				stop(event, input);
			}
		}, true);
		/* A button can send a form without a submit event, or move a stepped form on past its email. */
		win.addEventListener('click', function (event) {
			var button = event.target && event.target.closest ? event.target.closest('button, input[type="submit"]') : null;
			var form = button && button.closest('form');
			if (!form || (button.type !== 'submit' && !button.closest('.hsfc-NavigationRow'))) {
				return;
			}
			var input = personalField(form);
			if (input) {
				stop(event, input);
			}
		}, true);
		/* Said as soon as the visitor leaves the field; taken back as soon as the address is fine. */
		win.addEventListener('focusout', function (event) {
			if (isField(event.target) && event.target.closest('form') && isPersonal(event.target.value)) {
				refuse(event.target);
			}
		}, true);
		win.addEventListener('input', function (event) {
			if (isField(event.target) && !isPersonal(event.target.value)) {
				accept(event.target);
			}
		}, true);
	}

	/* HubSpot may draw a form in an iframe of its own, which this page can reach. */
	function watchFrames() {
		Array.prototype.forEach.call(document.querySelectorAll('iframe'), function (frame) {
			if (frame.contentWindow) {
				watch(frame.contentWindow);
			}
		});
	}

	watch(window);
	watchFrames();
	document.addEventListener('load', function (event) {
		if (event.target && event.target.tagName === 'IFRAME') {
			watchFrames();
		}
	}, true);
	/* Focus moving into a frame: the last moment before anyone types there. */
	window.addEventListener('blur', function () {
		window.setTimeout(watchFrames, 0);
	});
})();
