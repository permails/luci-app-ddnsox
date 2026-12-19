'use strict';

import * as fs from 'fs';
import * as ubus from 'ubus';
import { cursor } from 'uci';
import * as migrate from '/usr/share/ddnsox/lib/migrate.uc';

const REGISTRY_PATH = '/usr/share/ddnsox/providers/registry.json';
const ALLOWED_ACTIONS = { start: true, stop: true, restart: true, reload: true };

function call_daemon(method, args) {
	let conn = ubus.connect();
	if (!conn)
		return { _ubus_error: 'ubus connection failed' };
	let res = conn.call('ddnsox', method, args || {});
	let err = !res ? (conn.error() || 'ubus call failed') : null;
	conn.disconnect();
	return res || { _ubus_error: err };
}

function get_stopped_overview() {
	let pmap = {};
	let raw = fs.readfile(REGISTRY_PATH);
	if (raw) {
		try {
			let parsed = json(raw);
			for (let p in (parsed?.providers || []))
				pmap[p.id] = p.name;
		} catch (e) {}
	}
	let list = [];
	let u = cursor();
	u.load('ddnsox');
	u.foreach('ddnsox', 'rule', (sec) => {
		let p_id = sec.provider || 'dyndns2';
		push(list, {
			id: sec['.name'],
			enabled: (sec.enabled != '0'),
			provider: p_id,
			provider_name: pmap[p_id] || p_id,
			domain: sec.domain || sec['.name'],
			ip_mode: sec.ip_mode || 'dual',
			state: 'disabled',
			v4: { probed_ip: null, dns_ip: null, dns_source: null, in_sync: false },
			v6: { probed_ip: null, dns_ip: null, dns_source: null, in_sync: false },
			last_update: 0,
			last_check: 0,
			next_check: 0,
			retry_count: 0,
			error_code: null,
			error_message: null
		});
	});
	return {
		daemon: { running: false, uptime: 0, version: '26.11.24', wan_v4: {}, wan_v6: {} },
		summary: { total: length(list), synced: 0, updating: 0, error: 0, disabled: length(list) },
		rules: list,
		has_legacy_config: migrate.has_legacy_config()
	};
}

const methods = {
	get_overview: {
		call: function() {
			let st = call_daemon('status', {});
			let running = !!(st && !st._ubus_error && st.daemon?.running);
			if (!running)
				return get_stopped_overview();
			return {
				daemon: st.daemon,
				summary: st.summary,
				rules: st.rules || [],
				has_legacy_config: migrate.has_legacy_config()
			};
		}
	},

	get_providers: {
		call: function() {
			let raw = fs.readfile(REGISTRY_PATH);
			if (!raw)
				return { providers: [] };
			try {
				return json(raw);
			} catch (e) {
				return { providers: [] };
			}
		}
	},

	trigger_sync: {
		args: { id: '', force: false },
		call: function(req) {
			let res = call_daemon('sync', {
				id: req.args?.id || '',
				force: !!req.args?.force
			});
			if (!res || res._ubus_error)
				return { accepted: false, error: 'ddnsox daemon is not running' };
			return res;
		}
	},

	test_probe: {
		args: { id: '', ip_mode: 'dual', interface: 'auto' },
		call: function(req) {
			let res = call_daemon('probe', {
				id: req.args?.id || '',
				ip_mode: req.args?.ip_mode || 'dual',
				interface: req.args?.interface || 'auto'
			});
			if (!res || res._ubus_error)
				return { ok: false, error: 'ddnsox daemon is not running' };
			return res;
		}
	},

	get_logs: {
		args: { rule: 'all', level: 'debug', query: '', limit: 250 },
		call: function(req) {
			let res = call_daemon('get_log', {
				rule: req.args?.rule || 'all',
				level: req.args?.level || 'debug',
				query: req.args?.query || '',
				limit: int(req.args?.limit || 250)
			});
			if (!res || res._ubus_error)
				return { total: 0, lines: [] };
			return res;
		}
	},

	service_action: {
		args: { action: '' },
		call: function(req) {
			let act = req.args?.action;
			if (!ALLOWED_ACTIONS[act])
				return { ok: false, error: 'Invalid service action' };
			if (act == 'reload') {
				let res = call_daemon('reload', {});
				if (res && !res._ubus_error)
					return { ok: true, action: act, reloaded: true };
			}
			system(sprintf('/etc/init.d/ddnsox %s >/dev/null 2>&1 &', act));
			return { ok: true, action: act };
		}
	},

	migrate_legacy: {
		args: { dry_run: false },
		call: function(req) {
			let res = migrate.run({ dry_run: !!req.args?.dry_run });
			if (res.ok && !req.args?.dry_run && res.migrated > 0)
				call_daemon('reload', {});
			return res;
		}
	}
};

return { 'luci.ddnsox': methods };
