'use strict';
'require view';
'require form';
'require uci';
'require ui';
'require poll';
'require view.ddnsox.common as ddnsox';

return view.extend({
	showActionStatus: function(msg, level) {
		var el = document.getElementById('ddnsox_action_feedback');
		if (!el) return;
		if (this._feedbackTimer) {
			clearTimeout(this._feedbackTimer);
			this._feedbackTimer = null;
		}
		var pill = (level === 'error') ? 'ddnsox-pill-err' : (level === 'ok' ? 'ddnsox-pill-ok' : 'ddnsox-pill-info');
		el.className = 'ddnsox-dot ddnsox-inline-status is-visible ' + pill;
		el.textContent = msg || '';
		this._feedbackTimer = setTimeout(function() {
			el.classList.remove('is-visible');
		}, 2600);
	},

	reloadUciConfig: function() {
		uci.unload('ddnsox');
		return uci.load('ddnsox');
	},

	commitAndReload: function() {
		var self = this;
		return uci.save().then(function() {
			if (typeof uci.callApply === 'function') {
				return uci.callApply(10, false).then(function(rv) {
					if (rv && rv !== 0 && rv !== 5) return Promise.reject(rv);
					return 0;
				});
			}
			return uci.apply(10);
		}).catch(function(err) {
			if (err === 5 || (err && /ubus code 5\b/i.test(String(err.message || err))))
				return 0;
			return Promise.reject(err);
		}).then(function() {
			return uci.changes().then(function(ch) {
				var count = 0;
				if (ch && typeof ch === 'object') {
					Object.keys(ch).forEach(function(k) {
						if (Array.isArray(ch[k])) count += ch[k].length;
					});
				}
				if (ui.changes && typeof ui.changes.setIndicator === 'function')
					ui.changes.setIndicator(count);
			}).catch(function() {});
		}).then(function() {
			return self.reloadUciConfig();
		}).then(function() {
			return ddnsox.rpc.serviceAction('reload').catch(function() {});
		});
	},

	load: function() {
		return Promise.all([
			ddnsox.rpc.getOverview(),
			ddnsox.rpc.getProviders(),
			ddnsox.rpc.getInterfaces().catch(function() { return { interface: [] }; }),
			uci.load('ddnsox')
		]);
	},

	renderGlobalSection: function(data) {
		var self = this;
		var d = data.daemon || {};
		var s = data.summary || {};
		var rules = data.rules || [];
		var running = !!d.running;
		var v4 = d.wan_v4 || {};
		var v6 = d.wan_v6 || {};

		var errCount = s.error || 0;
		var healthCls = errCount > 0 ? 'is-err' : (s.total > 0 ? 'is-ok' : 'is-info');
		var healthPill = errCount > 0 ? 'ddnsox-pill-err' : (s.total > 0 ? 'ddnsox-pill-ok' : 'ddnsox-pill-info');

		var toggleBtn = E('button', {
			type: 'button',
			'class': 'cbi-button ' + (running ? 'cbi-button-negative' : 'cbi-button-positive')
		}, running ? _('Stop DDNS') : _('Start DDNS'));
		toggleBtn.addEventListener('click', function() {
			var nextAct = running ? 'stop' : 'start';
			self._actionBusy = true;
			if (self._refreshGate) self._refreshGate.invalidate();
			toggleBtn.disabled = true;
			toggleBtn.textContent = (running ? _('Stop DDNS') : _('Start DDNS')) + '...';
			ddnsox.rpc.serviceAction(nextAct).then(function(res) {
				if (res && res.ok === false)
					return Promise.reject(new Error(res.error || _('Error')));
				return new Promise(function(resolve) { setTimeout(resolve, 900); });
			}).then(function() {
				self._actionBusy = false;
				return self.refreshOverview();
			}).then(function() {
				self.showActionStatus(running ? (_('Stop DDNS') + ': ' + _('Stopped')) : (_('Start DDNS') + ': ' + _('Running')), 'ok');
				setTimeout(function() { self.refreshOverview(); }, 900);
			}).catch(function(err) {
				self._actionBusy = false;
				toggleBtn.disabled = false;
				toggleBtn.textContent = running ? _('Stop DDNS') : _('Start DDNS');
				self.showActionStatus((err && err.message) ? err.message : String(err || _('Error')), 'error');
			});
		});

		var restartBtn = E('button', {
			type: 'button',
			'class': 'cbi-button cbi-button-neutral'
		}, _('Restart DDNS'));
		restartBtn.addEventListener('click', function() {
			self._actionBusy = true;
			if (self._refreshGate) self._refreshGate.invalidate();
			restartBtn.disabled = true;
			restartBtn.textContent = _('Restart DDNS') + '...';
			ddnsox.rpc.serviceAction('restart').then(function(res) {
				if (res && res.ok === false)
					return Promise.reject(new Error(res.error || _('Error')));
				return new Promise(function(resolve) { setTimeout(resolve, 1000); });
			}).then(function() {
				self._actionBusy = false;
				return self.refreshOverview();
			}).then(function() {
				self.showActionStatus(_('Restart DDNS') + ': ' + _('Running'), 'ok');
			}).catch(function(err) {
				self._actionBusy = false;
				restartBtn.disabled = false;
				restartBtn.textContent = _('Restart DDNS');
				self.showActionStatus((err && err.message) ? err.message : String(err || _('Error')), 'error');
			});
		});

		var syncAllBtn = E('button', {
			type: 'button',
			'class': 'cbi-button cbi-button-action',
			disabled: !running || rules.length === 0 ? true : null
		}, _('Sync All'));
		syncAllBtn.addEventListener('click', function() {
			self._actionBusy = true;
			syncAllBtn.disabled = true;
			syncAllBtn.textContent = _('Syncing...');
			ddnsox.rpc.triggerSync('', true).then(function(res) {
				if (res && res.accepted)
					self.showActionStatus(_('Triggered immediate sync for all rules.'), 'info');
				setTimeout(function() { self.refreshOverview(); }, 700);
			}).catch(function(err) {
				self.showActionStatus((err && err.message) ? err.message : String(err || _('Error')), 'error');
			}).finally(function() {
				self._actionBusy = false;
				syncAllBtn.disabled = false;
				syncAllBtn.textContent = _('Sync All');
			});
		});

		var toolbarBtns = running ? [toggleBtn, restartBtn, syncAllBtn] : [toggleBtn, syncAllBtn];

		var v4Text = v4.ip ? (v4.ip + (v4.interface ? ' (' + v4.interface + ')' : '')) : _('Unavailable');
		var v6Text = v6.ip ? (v6.ip + (v6.interface ? ' (' + v6.interface + ')' : '')) : _('None');
		var hasAnyIp = !!(v4.ip || v6.ip);

		var cards = E('div', { 'class': 'ddnsox-summary-grid' }, [
			E('div', { 'class': 'ddnsox-card ' + (hasAnyIp ? 'is-ok' : 'is-warn') }, [
				E('div', { 'class': 'ddnsox-card-head' }, [
					E('span', { 'class': 'ddnsox-card-title' }, _('Public WAN IPs')),
					E('span', { 'class': 'ddnsox-dot ' + (hasAnyIp ? 'ddnsox-pill-ok' : 'ddnsox-pill-warn') },
						v4.cgnat ? 'CGNAT' : (hasAnyIp ? _('Online') : _('No Public IP')))
				]),
				E('div', { 'class': 'ddnsox-card-body' }, [
					E('div', { 'class': 'ddnsox-ip-line', title: v4Text }, 'v4: ' + v4Text),
					E('div', { 'class': 'ddnsox-ip-line', title: v6Text }, 'v6: ' + v6Text)
				])
			]),

			E('div', { 'class': 'ddnsox-card ' + healthCls }, [
				E('div', { 'class': 'ddnsox-card-head' }, [
					E('span', { 'class': 'ddnsox-card-title' }, _('Domain Sync')),
					E('span', { 'class': 'ddnsox-dot ' + healthPill },
						errCount > 0 ? _('%d Errors').format(errCount) : _('Healthy'))
				]),
				E('div', { 'class': 'ddnsox-card-body' }, [
					E('div', { 'class': 'ddnsox-card-main' }, '%d / %d'.format(s.synced || 0, s.total || 0)),
					E('div', { 'class': 'ddnsox-card-sub' },
						_('%d active, %d stopped').format((s.total || 0) - (s.disabled || 0), s.disabled || 0))
				])
			]),

			E('div', { 'class': 'ddnsox-card ' + (running ? 'is-info' : 'is-err') }, [
				E('div', { 'class': 'ddnsox-card-head' }, [
					E('span', { 'class': 'ddnsox-card-title' }, _('DDNSox Daemon')),
					E('span', { 'class': 'ddnsox-dot ' + (running ? 'ddnsox-pill-info' : 'ddnsox-pill-err') },
						running ? 'v' + (d.version || '26.11.24') : _('Stopped'))
				]),
				E('div', { 'class': 'ddnsox-card-body' }, [
					E('div', { 'class': 'ddnsox-card-main' }, running ? ddnsox.formatUptime(d.uptime) : _('Offline')),
					E('div', { 'class': 'ddnsox-card-sub' }, _('ucode event-driven + DoH'))
				])
			])
		]);

		var notes = [];
		if (data.has_legacy_config) {
			var migBtn = E('button', { type: 'button', 'class': 'cbi-button cbi-button-action' }, _('Import /etc/config/ddns'));
			migBtn.addEventListener('click', function() {
				migBtn.disabled = true;
				ddnsox.rpc.migrateLegacy(false).then(function(res) {
					self.showActionStatus(_('Imported %d rule(s) from legacy /etc/config/ddns.').format(res.migrated || 0), 'ok');
					return self.reloadUciConfig();
				}).then(function() {
					return self.refreshOverview();
				}).catch(function(err) {
					self.showActionStatus((err && err.message) ? err.message : String(err || _('Error')), 'error');
				}).finally(function() {
					migBtn.disabled = false;
				});
			});
			notes.push(E('div', { 'class': 'ddnsox-note' }, [
				E('span', {}, _('Legacy /etc/config/ddns detected. Click to migrate existing rules.')),
				migBtn
			]));
		}

		var errRules = rules.filter(function(r) { return r.state === 'error' && r.error_message; });
		if (errRules.length > 0) {
			notes.push(E('div', { 'class': 'ddnsox-note is-err' }, [
				E('span', {}, '%s: %s'.format(errRules[0].domain, errRules[0].error_message))
			]));
		}

		return E('div', {}, [
			E('div', { 'class': 'ddnsox-header-bar' }, [
				E('div', { 'class': 'ddnsox-panel-head', style: 'margin-bottom:0 !important' }, [
					E('span', {}, _('Information'))
				]),
				E('div', { 'class': 'ddnsox-toolbar' }, toolbarBtns)
			]),
			cards
		].concat(notes));
	},

	openRuleModal: function(ruleId, providers, interfaces) {
		var self = this;
		var isNew = !ruleId;
		var sec = isNew ? {} : (uci.get('ddnsox', ruleId) || {});
		var credRefs = [];
		var ifaceList = (interfaces || []).filter(function(i) {
			var name = i.interface || '';
			var dev = i.l3_device || i.device || '';
			if (!name || name === 'loopback' || name === 'lan' || /^lan[0-9_]*$/i.test(name))
				return false;
			if (dev === 'br-lan' || /^(docker|veth|br-lan)/.test(dev))
				return false;
			return true;
		});

		var domainInput = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			value: sec.domain || '',
			placeholder: 'nas.example.com'
		});

		var ipModeSelect = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'dual', selected: (sec.ip_mode || 'dual') === 'dual' ? '' : null }, _('Dual Stack (IPv4 + IPv6)')),
			E('option', { value: 'ipv4', selected: sec.ip_mode === 'ipv4' ? '' : null }, _('IPv4 (A)')),
			E('option', { value: 'ipv6', selected: sec.ip_mode === 'ipv6' ? '' : null }, _('IPv6 (AAAA)'))
		]);

		var credsContainer = E('div', { 'class': 'ddnsox-creds-wrap' });
		var credValues = {
			username: sec.username || '',
			password: sec.password || '',
			custom_url: sec.custom_url || ''
		};

		function renderCredsForProvider(p) {
			credRefs = [];
			credsContainer.innerHTML = '';
			(p.fields || []).forEach(function(f) {
				var cf = ddnsox.createCredField(f, credValues[f.key] || '', function(val) {
					credValues[f.key] = val;
				});
				credRefs.push({ key: f.key, ref: cf });
				credsContainer.appendChild(cf.el);
			});
		}

		function updateIpModeForProvider(p) {
			var supportsV6 = !p || p.supports_ipv6 !== false;
			var dualOpt = ipModeSelect.querySelector('option[value="dual"]');
			var v6Opt = ipModeSelect.querySelector('option[value="ipv6"]');
			if (dualOpt) dualOpt.disabled = !supportsV6;
			if (v6Opt) v6Opt.disabled = !supportsV6;
			if (!supportsV6 && ipModeSelect.value !== 'ipv4')
				ipModeSelect.value = 'ipv4';
		}

		var selectedProviderId = sec.provider || (providers[0] ? providers[0].id : 'cloudflare_v4');
		var selectedProvider = providers.find(function(p) { return p.id === selectedProviderId; }) || providers[0];
		var combo = ddnsox.createCombobox(providers, selectedProviderId, function(p) {
			renderCredsForProvider(p);
			updateIpModeForProvider(p);
		});
		if (selectedProvider) {
			renderCredsForProvider(selectedProvider);
			updateIpModeForProvider(selectedProvider);
		}

		var enabledChk = E('input', { type: 'checkbox', checked: sec.enabled !== '0' ? '' : null });
		var currentIface = sec.interface || 'auto';
		var ifaceOpts = [
			E('option', { value: 'auto', selected: currentIface === 'auto' ? '' : null }, _('auto (Auto-track default route)'))
		];
		var seenIface = { auto: true };
		ifaceList.forEach(function(ifc) {
			seenIface[ifc.interface] = true;
			var dev = ifc.l3_device || ifc.device || '';
			var ip = (ifc['ipv4-address'] && ifc['ipv4-address'][0] && ifc['ipv4-address'][0].address) ||
				(ifc['ipv6-address'] && ifc['ipv6-address'][0] && ifc['ipv6-address'][0].address) || '';
			var label = ifc.interface + (dev ? ' (' + dev + (ip ? ' · ' + ip : '') + ')' : '');
			ifaceOpts.push(E('option', { value: ifc.interface, selected: currentIface === ifc.interface ? '' : null }, label));
		});
		if (!seenIface[currentIface])
			ifaceOpts.push(E('option', { value: currentIface, selected: '' }, currentIface + ' (' + _('offline') + ')'));
		var ifaceInput = E('select', { 'class': 'cbi-input-select' }, ifaceOpts);
		var ipSourceSelect = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { value: 'auto', selected: (sec.ip_source || 'auto') === 'auto' ? '' : null }, _('Auto (Interface + Public Fallback)')),
			E('option', { value: 'interface', selected: sec.ip_source === 'interface' ? '' : null }, _('Network Interface')),
			E('option', { value: 'public_url', selected: sec.ip_source === 'public_url' ? '' : null }, _('URL'))
		]);
		var ttlInput = E('input', { type: 'number', 'class': 'cbi-input-text', value: sec.ttl || '600', min: '60' });
		var forceIntInput = E('input', { type: 'number', 'class': 'cbi-input-text', value: sec.force_interval || '259200', min: '0' });
		var proxiedChk = E('input', { type: 'checkbox', checked: sec.proxied === '1' ? '' : null });
		var allowPrivChk = E('input', { type: 'checkbox', checked: sec.allow_private_ip === '1' ? '' : null });
		var proxyInput = E('input', { type: 'text', 'class': 'cbi-input-text', value: sec.proxy || '', placeholder: 'http://127.0.0.1:7890' });
		var dnsServerInput = E('input', { type: 'text', 'class': 'cbi-input-text', value: sec.dns_server || '', placeholder: 'https://dns.example.com/dns-query' });

		function makeRow(label, fieldEl, desc) {
			return E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, label),
				E('div', { 'class': 'cbi-value-field' }, desc ? [fieldEl, E('div', { 'class': 'cbi-value-description' }, desc)] : [fieldEl])
			]);
		}

		var basicPane = E('div', {}, [
			makeRow(_('Enabled'), enabledChk),
			makeRow(_('Lookup Hostname / Domain'), domainInput, _('Standard FQDN, e.g. home.example.com')),
			makeRow(_('DDNS Service Provider'), combo.el),
			makeRow(_('Credentials'), credsContainer),
			makeRow(_('IP Address Version'), ipModeSelect)
		]);

		var advPane = E('div', { style: 'display:none' }, [
			E('div', { 'class': 'ddnsox-adv-section' }, [
				E('div', { 'class': 'ddnsox-adv-section-head' }, [
					E('div', { 'class': 'ddnsox-adv-section-title' }, _('WAN Interface & Record Options')),
					E('div', { 'class': 'ddnsox-adv-section-desc' },
						_('Used for multi-WAN outbound binding, record TTL, and keep-alive renewal intervals.'))
				]),
				makeRow(_('IP Address Source'), ipSourceSelect),
				makeRow(_('Outbound WAN Interface'), ifaceInput, _('Bind this rule to a specific WAN interface for multi-WAN setups, or keep "auto".')),
				makeRow(_('TTL (seconds)'), ttlInput),
				makeRow(_('Force Interval (seconds)'), forceIntInput),
				makeRow(_('Cloudflare Proxy'), proxiedChk),
				makeRow(_('Allow Non-Public IPs'), allowPrivChk)
			]),
			E('div', { 'class': 'ddnsox-adv-section' }, [
				E('div', { 'class': 'ddnsox-adv-section-head' }, [
					E('div', { 'class': 'ddnsox-adv-section-title' }, _('Special Environments: Proxy & Private DNS')),
					E('div', { 'class': 'ddnsox-adv-section-desc' },
						_('Optional overrides for restricted networks or internal enterprise DNS. Leave empty for standard broadband.'))
				]),
				makeRow(_('HTTP / SOCKS5 Proxy'), proxyInput,
					_('Use when the router cannot reach overseas provider APIs (e.g. Cloudflare/Porkbun) directly. Only provider API updates use this proxy; WAN IP probing is unaffected.')),
				makeRow(_('Custom Verification DNS'), dnsServerInput,
					_('Use for internal/private authoritative DNS (e.g. 10.0.0.53) or a custom DoH URL. Leave empty to use the global anti-poisoning DoH servers.'))
			])
		]);

		var logArea = E('textarea', {
			readonly: 'readonly',
			style: 'width:100%;height:260px;font-family:var(--font-mono,monospace);font-size:12px;box-sizing:border-box;padding:8px'
		}, _('Loading logs...'));
		var logPane = E('div', { style: 'display:none' }, [logArea]);

		var tabBasic = E('button', { type: 'button', 'class': 'ddnsox-modal-tab active' }, _('Basic Settings'));
		var tabAdv = E('button', { type: 'button', 'class': 'ddnsox-modal-tab' }, _('Advanced Settings'));
		var tabLog = E('button', { type: 'button', 'class': 'ddnsox-modal-tab' }, _('Log File Viewer'));

		function switchTab(name) {
			tabBasic.classList.toggle('active', name === 'basic');
			tabAdv.classList.toggle('active', name === 'adv');
			tabLog.classList.toggle('active', name === 'log');
			basicPane.style.display = name === 'basic' ? '' : 'none';
			advPane.style.display = name === 'adv' ? '' : 'none';
			logPane.style.display = name === 'log' ? '' : 'none';
			if (name === 'log' && ruleId) {
				ddnsox.rpc.getLogs(ruleId, 'debug', '', 100).then(function(res) {
					var lines = (res && res.lines) || [];
					logArea.value = lines.length
						? lines.map(function(l) { return '[%s] %s'.format(l.level.toUpperCase(), l.msg); }).join('\n')
						: _('No logs for this rule yet.');
				});
			}
		}

		tabBasic.addEventListener('click', function() { switchTab('basic'); });
		tabAdv.addEventListener('click', function() { switchTab('adv'); });
		tabLog.addEventListener('click', function() { switchTab('log'); });

		var sid = ruleId || ('rule_' + Date.now().toString(36));
		var banner = E('div', { 'class': 'alert-message error', style: 'display:none;margin-bottom:12px' });

		var cancelBtn = E('button', { type: 'button', 'class': 'cbi-button cbi-button-neutral' }, _('Dismiss'));
		cancelBtn.addEventListener('click', ui.hideModal);

		var saveBtn = E('button', { type: 'button', 'class': 'cbi-button cbi-button-action' }, _('Save'));
		saveBtn.addEventListener('click', function() {
			credRefs.forEach(function(item) { credValues[item.key] = item.ref.flush(); });
			var domain = domainInput.value.trim().toLowerCase().replace(/@/g, '.');
			var ttlRaw = ttlInput.value.trim();
			var forceRaw = forceIntInput.value.trim();
			var proxyVal = proxyInput.value.trim();
			var dnsVal = dnsServerInput.value.trim();

			[domainInput, ttlInput, forceIntInput, proxyInput, dnsServerInput].forEach(function(el) {
				el.classList.remove('cbi-input-invalid');
			});

			if (!domain || !/^[a-z0-9*]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(domain)) {
				domainInput.classList.add('cbi-input-invalid');
				banner.textContent = _('Please enter a valid domain name.');
				banner.style.display = 'block';
				return;
			}
			var ttlNum = Number(ttlRaw);
			if (ttlRaw === '' || !/^\d+$/.test(ttlRaw) || ttlNum < 60) {
				ttlInput.classList.add('cbi-input-invalid');
				banner.textContent = _('TTL must be an integer of at least 60 seconds.');
				banner.style.display = 'block';
				return;
			}
			var forceNum = Number(forceRaw);
			if (forceRaw === '' || !/^\d+$/.test(forceRaw) || forceNum < 0) {
				forceIntInput.classList.add('cbi-input-invalid');
				banner.textContent = _('Force interval must be a non-negative integer.');
				banner.style.display = 'block';
				return;
			}
			if (proxyVal && !/^(https?|socks5h?):\/\/\S+$/i.test(proxyVal)) {
				proxyInput.classList.add('cbi-input-invalid');
				banner.textContent = _('Proxy URL must start with http://, https://, socks5://, or socks5h://.');
				banner.style.display = 'block';
				return;
			}
			if (dnsVal && !/^https:\/\/\S+$/i.test(dnsVal) && !/^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(dnsVal) && !/^\[?[0-9a-f:]+\]?(:\d+)?$/i.test(dnsVal)) {
				dnsServerInput.classList.add('cbi-input-invalid');
				banner.textContent = _('Custom DNS must be a valid IP address or https:// DoH URL.');
				banner.style.display = 'block';
				return;
			}

			banner.style.display = 'none';
			saveBtn.disabled = true;
			saveBtn.textContent = _('Saving...');

			if (isNew && !uci.get('ddnsox', sid)) uci.add('ddnsox', 'rule', sid);
			uci.set('ddnsox', sid, 'enabled', enabledChk.checked ? '1' : '0');
			uci.set('ddnsox', sid, 'domain', domain);
			uci.set('ddnsox', sid, 'provider', combo.getValue());
			uci.set('ddnsox', sid, 'ip_mode', ipModeSelect.value);
			uci.set('ddnsox', sid, 'username', credValues.username || '');
			uci.set('ddnsox', sid, 'password', credValues.password || '');
			uci.set('ddnsox', sid, 'custom_url', credValues.custom_url || '');
			uci.set('ddnsox', sid, 'interface', ifaceInput.value.trim() || 'auto');
			uci.set('ddnsox', sid, 'ip_source', ipSourceSelect.value);
			uci.set('ddnsox', sid, 'ttl', ttlInput.value || '600');
			uci.set('ddnsox', sid, 'force_interval', forceIntInput.value || '259200');
			uci.set('ddnsox', sid, 'proxied', proxiedChk.checked ? '1' : '0');
			uci.set('ddnsox', sid, 'allow_private_ip', allowPrivChk.checked ? '1' : '0');
			uci.set('ddnsox', sid, 'proxy', proxyInput.value.trim());
			uci.set('ddnsox', sid, 'dns_server', dnsServerInput.value.trim());

			self.commitAndReload().then(function() {
				ui.hideModal();
				self.refreshOverview();
				setTimeout(function() { self.refreshOverview(); }, 1500);
			}).catch(function(err) {
				banner.textContent = (err && err.message) ? err.message : _('Failed to save rule');
				banner.style.display = 'block';
			}).finally(function() {
				saveBtn.disabled = false;
				saveBtn.textContent = _('Save');
			});
		});

		var tabs = isNew ? [tabBasic, tabAdv] : [tabBasic, tabAdv, tabLog];
		var modalBody = E('div', { 'class': 'ddnsox-modal-body' }, [basicPane, advPane, logPane]);
		var modal = ui.showModal(isNew ? _('Add new services...') : _('Configure: %s').format(sec.domain || ruleId), [
			banner,
			E('div', { 'class': 'ddnsox-modal-tabs' }, tabs),
			modalBody,
			E('div', { 'class': 'button-row right' }, [cancelBtn, saveBtn])
		]);
		if (modal) modal.classList.add('ddnsox-modal');
	},

	renderServicesTable: function(data, providers, interfaces) {
		var self = this;
		var rules = data.rules || [];

		var head = E('div', { 'class': 'ddnsox-panel-head' }, [
			E('span', {}, _('Services')),
			E('span', { 'class': 'ddnsox-count-pill' }, String(rules.length))
		]);

		var rows = [
			E('div', { 'class': 'tr table-titles' }, [
				E('div', { 'class': 'th' }, _('Name')),
				E('div', { 'class': 'th' }, _('Registered IP')),
				E('div', { 'class': 'th' }, _('Last Update / Next Check')),
				E('div', { 'class': 'th' }, _('Status')),
				E('div', { 'class': 'th cbi-section-actions' }, _('Actions'))
			])
		];

		if (rules.length === 0) {
			rows.push(E('div', { 'class': 'tr placeholder' }, [
				E('div', { 'class': 'td' }, _('This section contains no values yet'))
			]));
		} else {
			rules.forEach(function(r) {
				if (!r || !r.id) return;
				var st = ddnsox.stateMeta(r.state);
				var ipLines = [];
				if (r.ip_mode !== 'ipv6' && r.v4) {
					var v4Txt = r.v4.in_sync && r.v4.probed_ip
						? 'v4: ' + r.v4.probed_ip + ' ✓'
						: 'v4: %s → %s'.format(r.v4.probed_ip || '-', r.v4.dns_ip || '-');
					ipLines.push(E('div', { 'class': 'ddnsox-mono' }, v4Txt));
				}
				var pMeta = (providers || []).find(function(p) { return p.id === r.provider; });
				var supportsV6 = !pMeta || pMeta.supports_ipv6 !== false;
				if (r.ip_mode !== 'ipv4' && r.v6 && (supportsV6 || r.v6.probed_ip || r.v6.dns_ip)) {
					var v6Txt = r.v6.in_sync && r.v6.probed_ip
						? 'v6: ' + r.v6.probed_ip + ' ✓'
						: 'v6: %s → %s'.format(r.v6.probed_ip || '-', r.v6.dns_ip || '-');
					ipLines.push(E('div', { 'class': 'ddnsox-mono' }, v6Txt));
				}

				var isDaemonRunning = !!(data.daemon && data.daemon.running);
				var reloadBtn = E('button', {
					type: 'button',
					'class': 'cbi-button cbi-button-action',
					disabled: (!isDaemonRunning || !r.enabled) ? true : null
				}, _('Reload'));
				reloadBtn.addEventListener('click', function() {
					reloadBtn.disabled = true;
					reloadBtn.textContent = _('Syncing...');
					ddnsox.rpc.triggerSync(r.id, true).finally(function() {
						setTimeout(function() { self.refreshOverview(); }, 600);
					});
				});

				var stopBtn = E('button', {
					type: 'button',
					'class': 'cbi-button cbi-button-neutral'
				}, r.enabled ? _('Stop') : _('Start'));
				stopBtn.addEventListener('click', function() {
					var nextEnabled = r.enabled ? '0' : '1';
					stopBtn.disabled = true;
					stopBtn.textContent = (r.enabled ? _('Stop') : _('Start')) + '...';
					var prep = uci.get('ddnsox', r.id) ? Promise.resolve() : self.reloadUciConfig();
					prep.then(function() {
						uci.set('ddnsox', r.id, 'enabled', nextEnabled);
						return self.commitAndReload();
					}).then(function() {
						return self.refreshOverview();
					}).then(function() {
						self.showActionStatus('%s: %s'.format(r.domain || r.id, nextEnabled === '0' ? _('Disabled') : _('Syncing')), 'ok');
						if (nextEnabled === '1')
							setTimeout(function() { self.refreshOverview(); }, 1500);
					}).catch(function(err) {
						stopBtn.disabled = false;
						stopBtn.textContent = r.enabled ? _('Stop') : _('Start');
						self.showActionStatus((err && err.message) ? err.message : String(err || _('Error')), 'error');
					});
				});

				var editBtn = E('button', { type: 'button', 'class': 'cbi-button cbi-button-neutral' }, _('Edit'));
				editBtn.addEventListener('click', function() {
					self.openRuleModal(r.id, providers, interfaces);
				});

				var delBtn = E('button', { type: 'button', 'class': 'cbi-button cbi-button-negative' }, _('Delete'));
				delBtn.addEventListener('click', function() {
					delBtn.disabled = true;
					delBtn.textContent = _('Delete') + '...';
					var prep = uci.get('ddnsox', r.id) ? Promise.resolve() : self.reloadUciConfig();
					prep.then(function() {
						if (uci.get('ddnsox', r.id))
							uci.remove('ddnsox', r.id);
						return self.commitAndReload();
					}).then(function() {
						return self.refreshOverview();
					}).then(function() {
						self.showActionStatus('%s: %s'.format(r.domain || r.id, _('Delete')), 'ok');
					}).catch(function(err) {
						delBtn.disabled = false;
						delBtn.textContent = _('Delete');
						self.showActionStatus((err && err.message) ? err.message : String(err || _('Error')), 'error');
					});
				});

				var boundIface = uci.get('ddnsox', r.id, 'interface');
				var pname = String(r.provider_name || r.provider || '').replace(/\s*\([^)]*\)\s*$/, '') || '-';
				var subLabel = '%s · %s'.format(pname, (r.ip_mode || 'dual').toUpperCase()) +
					(boundIface && boundIface !== 'auto' ? ' · ' + boundIface : '');

				rows.push(E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td', 'data-title': _('Name') }, [
						E('div', { style: 'font-weight:600;word-break:break-word' }, r.domain || r.id),
						E('div', { style: 'font-size:12px;color:var(--text-color-medium)' }, subLabel)
					]),
					E('div', { 'class': 'td', 'data-title': _('Registered IP') }, ipLines.length ? ipLines : '-'),
					E('div', { 'class': 'td', 'data-title': _('Last Update / Next Check') }, [
						E('div', { style: 'white-space:nowrap' }, _('Last: %s').format(ddnsox.formatTime(r.last_update))),
						E('div', { style: 'font-size:12px;color:var(--text-color-medium);white-space:nowrap' }, _('Next: %s').format(ddnsox.formatTime(r.next_check)))
					]),
					E('div', { 'class': 'td', 'data-title': _('Status') }, [
						E('span', { 'class': 'ddnsox-tag ' + st.cls, title: r.error_message || '' }, st.label),
						r.error_message ? E('div', {
							'class': 'ddnsox-ellipsis',
							style: 'font-size:11.5px;color:var(--error-color-low);margin-top:3px',
							title: r.error_message
						}, r.error_message) : null
					].filter(Boolean)),
					E('div', { 'class': 'td cbi-section-actions' }, [
						E('div', {}, [reloadBtn, stopBtn, editBtn, delBtn])
					])
				]));
			});
		}

		var addBtn = E('button', { type: 'button', 'class': 'cbi-button cbi-button-add' }, _('Add new services...'));
		addBtn.addEventListener('click', function() {
			self.openRuleModal(null, providers, interfaces);
		});

		return E('div', {}, [
			head,
			E('div', { 'class': 'ddnsox-panel-body' }, [
				E('div', { 'class': 'table' }, rows),
				E('div', { 'class': 'ddnsox-table-footer' }, [
					addBtn,
					E('span', { style: 'font-size:12px;color:var(--text-color-medium)' },
						_('Event-driven updates + clean DoH verification'))
				])
			])
		]);
	},

	refreshOverview: function() {
		var self = this;
		var statusBox = document.getElementById('ddnsox_status_panel');
		if (!statusBox || !statusBox.isConnected)
			return Promise.resolve();
		if (self._actionBusy)
			return Promise.resolve();
		if (!self._refreshGate)
			self._refreshGate = ddnsox.createRequestGate();
		var ticket = self._refreshGate.next();

		return Promise.all([
			ddnsox.rpc.getOverview(),
			ddnsox.rpc.getProviders(),
			ddnsox.rpc.getInterfaces().catch(function() { return { interface: [] }; })
		]).then(function(res) {
			if (!self._refreshGate.isLatest(ticket) || self._actionBusy)
				return;
			var curStatusBox = document.getElementById('ddnsox_status_panel');
			if (!curStatusBox || !curStatusBox.isConnected)
				return;

			var data = res[0] || {};
			var providers = (res[1] && res[1].providers) || [];
			var interfaces = (res[2] && res[2].interface) || [];
			var badge = document.getElementById('ddnsox_service_badge');
			var tablesBox = document.getElementById('ddnsox_tables_box');
			var running = !!(data.daemon && data.daemon.running);

			if (badge) {
				badge.className = 'ddnsox-dot ' + (running ? 'ddnsox-pill-ok' : 'ddnsox-pill-err');
				badge.textContent = running ? _('Running') : _('Stopped');
			}
			try {
				var nextGlobal = self.renderGlobalSection(data);
				curStatusBox.innerHTML = '';
				curStatusBox.appendChild(nextGlobal);
			} catch (e) {}
			var modalOpen = document.body.classList.contains('modal-overlay-active') &&
				!!document.querySelector('#modal_overlay > .modal.ddnsox-modal');
			if (tablesBox && tablesBox.isConnected && !modalOpen) {
				try {
					var nextTable = self.renderServicesTable(data, providers, interfaces);
					tablesBox.innerHTML = '';
					tablesBox.appendChild(nextTable);
				} catch (e) {}
			}
		}).catch(function(err) {
			if (!self._refreshGate.isLatest(ticket))
				return;
			self.showActionStatus((err && err.message) ? err.message : _('Failed to refresh status.'), 'error');
		});
	},

	render: function(res) {
		var self = this;
		var data = res[0] || {};
		var providers = (res[1] && res[1].providers) || [];
		var interfaces = (res[2] && res[2].interface) || [];
		var running = !!(data.daemon && data.daemon.running);
		var styleEl = ddnsox.injectStyles();

		self._refreshGate = ddnsox.createRequestGate();
		self._refreshInFlight = false;
		self._actionBusy = false;

		var statusPanel = E('div', { id: 'ddnsox_status_panel', 'class': 'ddnsox-outer-box' },
			this.renderGlobalSection(data));
		var tablesBox = E('div', { id: 'ddnsox_tables_box', 'class': 'ddnsox-outer-box' },
			this.renderServicesTable(data, providers, interfaces));

		poll.add(function() {
			if (!statusPanel.isConnected || self._refreshInFlight || self._actionBusy)
				return;
			self._refreshInFlight = true;
			return self.refreshOverview().finally(function() {
				self._refreshInFlight = false;
			});
		}, 5);

		return E('div', { id: 'cbi-ddnsox' }, [
			styleEl,
			E('h2', { 'class': 'ddnsox-page-title' }, [
				E('span', {}, _('Dynamic DNSox')),
				E('span', {
					id: 'ddnsox_service_badge',
					'class': 'ddnsox-dot ' + (running ? 'ddnsox-pill-ok' : 'ddnsox-pill-err')
				}, running ? _('Running') : _('Stopped')),
				E('span', {
					id: 'ddnsox_action_feedback',
					'class': 'ddnsox-dot ddnsox-inline-status'
				})
			]),
			E('div', { 'class': 'cbi-map-descr' },
				_('Event-driven Dynamic DNS client with netifd interface tracking and DoH verification.')),
			statusPanel,
			tablesBox
		].filter(Boolean));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
