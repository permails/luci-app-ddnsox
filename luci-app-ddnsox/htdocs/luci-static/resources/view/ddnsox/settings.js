'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require view.ddnsox.common as ddnsox';

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('ddnsox'),
			ddnsox.rpc.getOverview()
		]);
	},

	render: function(res) {
		var overview = res[1] || {};
		var hasLegacy = !!overview.has_legacy_config;
		var styleEl = ddnsox.injectStyles();

		var m = new form.Map('ddnsox', _('Dynamic DNSox') + ' - ' + _('Settings'),
			_('Configure global event-driven probing, clean DoH verification servers, and log retention.'));

		// Card 1: Service & Scheduling
		var s1 = m.section(form.NamedSection, 'global', 'global', _('Service & Scheduling'),
			_('Control the ucode background daemon and safety-net fallback verification interval.'));
		s1.addremove = false;

		var o = s1.option(form.Flag, 'enabled', _('Enable DDNSox Daemon'));
		o.rmempty = false;

		o = s1.option(form.Value, 'check_interval', _('Fallback Check Interval (s)'),
			_('Safety-net verification interval in addition to real-time netifd ubus events.'));
		o.datatype = 'min(60)';
		o.placeholder = '1800';

		// Card 2: Anti-Poisoning DNS & WAN Probe
		var s2 = m.section(form.NamedSection, 'global', 'global', _('Anti-Poisoning DNS & WAN Probe'),
			_('Bypass local port 53 cache/fake-ip via DoH, and configure fallback public IP probe URLs for CGNAT WANs.'));
		s2.addremove = false;

		o = s2.option(form.Flag, 'use_authoritative_ns', _('Authoritative NS Fallback'),
			_('Query the domain authoritative nameserver directly if DoH upstream servers fail.'));
		o.rmempty = false;

		var validateHttpUrl = function(section_id, value) {
			if (!value || value === '')
				return true;
			if (!/^https?:\/\/\S+$/i.test(String(value).trim()))
				return _('URL must start with http:// or https://.');
			return true;
		};

		o = s2.option(form.DynamicList, 'doh_servers', _('DoH Verification Servers'),
			_('Used to verify live DNS records without trusting local port 53 cache or fake-ip.'));
		o.validate = function(section_id, value) {
			if (!value || value === '')
				return true;
			if (!/^https:\/\/\S+$/i.test(String(value).trim()))
				return _('DoH server URL must start with https://.');
			return true;
		};

		o = s2.option(form.DynamicList, 'public_ip_urls_v4', _('Public IPv4 Probe URLs'),
			_('Fallback endpoints when the WAN interface is behind CGNAT or private IPv4.'));
		o.validate = validateHttpUrl;

		o = s2.option(form.DynamicList, 'public_ip_urls_v6', _('Public IPv6 Probe URLs'));
		o.validate = validateHttpUrl;

		// Card 3: Logging
		var s3 = m.section(form.NamedSection, 'global', 'global', _('Logging & Maintenance'));
		s3.addremove = false;

		o = s3.option(form.ListValue, 'log_level', _('Log Level'));
		o.value('debug', _('Debug'));
		o.value('info', _('Info'));
		o.value('warn', _('Warning'));
		o.value('error', _('Error'));

		o = s3.option(form.Value, 'log_lines', _('Log Ring Buffer Size'));
		o.datatype = 'range(50, 2000)';
		o.placeholder = '300';

		function enhanceSettingsMap(mapNode) {
			if (!mapNode) return mapNode;
			var existing = mapNode.querySelector('#ddnsox_legacy_banner');
			if (hasLegacy && !existing) {
				var migBtn = E('button', {
					type: 'button',
					'class': 'cbi-button cbi-button-action'
				}, _('Migrate Legacy Rules'));
				migBtn.addEventListener('click', function() {
					migBtn.disabled = true;
					ddnsox.rpc.migrateLegacy(false).then(function(r) {
						hasLegacy = false;
						var bar = mapNode.querySelector('#ddnsox_legacy_banner');
						if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
						ddnsox.showToast(_('Migrated %d rule(s) from legacy /etc/config/ddns.').format(r.migrated || 0), 'ok');
					}).catch(function(err) {
						migBtn.disabled = false;
						ddnsox.showToast((err && err.message) ? err.message : String(err || _('Error')), 'error');
					});
				});

				var banner = E('div', { id: 'ddnsox_legacy_banner', 'class': 'ddnsox-note' }, [
					E('span', {}, _('Legacy /etc/config/ddns detected. Click to migrate existing rules.')),
					migBtn
				]);
				var firstSection = mapNode.querySelector('.cbi-section');
				if (firstSection && firstSection.parentNode)
					firstSection.parentNode.insertBefore(banner, firstSection);
				else
					mapNode.appendChild(banner);
			}
			return mapNode;
		}

		var origRenderContents = m.renderContents.bind(m);
		m.renderContents = function() {
			return origRenderContents().then(function(node) {
				return enhanceSettingsMap(node);
			});
		};

		return m.render().then(function(mapEl) {
			enhanceSettingsMap(mapEl);
			var wrap = E('div', { id: 'cbi-ddnsox', 'class': 'ddnsox-settings-wrap' }, [mapEl]);
			return E('div', {}, [styleEl, wrap].filter(Boolean));
		});
	}
});
