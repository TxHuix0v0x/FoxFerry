'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/model.cjs');
const { createDemo } = require('../src/simulation.cjs');
test('three subscriptions preserve duplicate names, stable IDs and independent process rules', () => {
  const { state } = createDemo(); const all = M.nodes(state);
  assert.equal(new Set(all.map(n => n.id)).size, 12);
  const first = all[0]; const updated = M.parseNodes(M.stringify({ proxies: [{ ...first.config, server: 'changed.example' }] }), first.subscriptionId);
  assert.equal(updated[0].id, first.id);
  const config = M.compile(state, { 'mixed-port': 9999, rules: ['GEOIP,CN,DIRECT', 'DOMAIN-SUFFIX,cn,DIRECT', 'RULE-SET,China,DIRECT', 'MATCH,DIRECT'], 'rule-providers': { China: { type: 'inline', behavior: 'domain', payload: ['+.cn'] } } });
  assert.ok(config.rules.includes('GEOIP,CN,DIRECT'));
  assert.deepEqual(config['rule-providers'].China.payload, ['+.cn']);
  assert.ok(config.rules.includes('AND,((PROCESS-NAME,chrome.exe),(DOMAIN-SUFFIX,example.com)),AS_daily'));
  assert.ok(config.rules.includes('AND,((PROCESS-NAME,chrome.exe),(DOMAIN-SUFFIX,example.com)),REJECT'));
  assert.equal(config.rules.at(-1), 'MATCH,REJECT');
  assert.equal(config['mixed-port'], undefined);
  assert.equal(config['proxy-groups'].find(g => g.name === 'AS_qb').proxies[0], M.nodeName(state.scenes[2].selected));
});
test('update removal fails closed; candidate and country limits compile to REJECT', () => {
  const { state } = createDemo(); state.subscriptions[0].nodes.shift();
  assert.equal(M.compile(state)['proxy-groups'][1].proxies[0], 'REJECT');
  state.scenes[1].countries = ['HK'];
  assert.equal(M.compile(state)['proxy-groups'][2].proxies[0], 'REJECT');
});
test('rule matching uses AND between app and domain, OR within each list; no suffix confusion', () => {
  const r = { processes: ['chrome.exe', 'msedge.exe'], domains: ['example.com'] };
  assert.ok(M.matchRule(r, 'Chrome.exe', 'a.example.com'));
  assert.ok(!M.matchRule(r, 'IDMan.exe', 'example.com'));
  assert.ok(!M.matchRule(r, 'chrome.exe', 'notexample.com'));
  assert.equal(M.expression(r), 'AND,((OR,((PROCESS-NAME,chrome.exe),(PROCESS-NAME,msedge.exe))),(DOMAIN-SUFFIX,example.com))');
});
test('reject unsupported format, YAML alias expansion, duplicate keys and unsafe rules', () => {
  for (const text of ['c3M6Ly90ZXN0', 'proxies: []', 'proxies: []\nproxies: []', 'proxy-providers: {}']) assert.throws(() => M.parseNodes(text, 'a'));
  const { state } = createDemo(); state.rules[0].processes = ['x),MATCH,DIRECT']; assert.throws(() => M.compile(state));
  const { state: other } = createDemo(); other.rules[0].domains = ['https://example.com']; assert.throws(() => M.compile(other));
  assert.equal(M.countryFromName, undefined);
});
test('app rules cover the containing folder by default and can be narrowed to the exact exe', () => {
  const base = { processes: [], domains: [], processPaths: ['C:\\Program Files\\Demo\\demo.exe'] };
  const wide = M.expression(base);
  assert.ok(wide.includes(String.raw`PROCESS-PATH-REGEX,^C:\\Program Files\\Demo\\`), wide);
  assert.ok(wide.includes(String.raw`PROCESS-PATH-REGEX,^C:\\Program Files\\Demo\\demo\.exe$`));
  const narrow = M.expression({ ...base, includeDir: false });
  assert.equal(wide.split('PROCESS-PATH-REGEX,').length - 1, 2);
  assert.equal(narrow.split('PROCESS-PATH-REGEX,').length - 1, 1);
  const invalid = structuredClone(createDemo().state); invalid.rules[0].includeDir = 'yes';
  assert.throws(() => M.validateState(invalid), /目录匹配标记无效/);
});
test('direct entries compile before line entries without a reject companion', () => {
  const { state } = createDemo(); const direct = state.rules[0];
  direct.processes = ['qbittorrent.exe']; direct.processPaths = []; direct.domains = ['example.org']; direct.direct = true;
  const config = M.compile(state);
  const rule = 'OR,((PROCESS-NAME,qbittorrent.exe),(DOMAIN-SUFFIX,example.org)),DIRECT';
  assert.ok(config.rules.includes(rule));
  assert.ok(!config.rules.includes(rule.replace(',DIRECT', ',REJECT')));
  const lineRule = config.rules.find(x => /,AS_[a-z]+$/.test(x));
  assert.ok(config.rules.indexOf(rule) < config.rules.indexOf(lineRule));
  assert.equal(config.rules.at(-1), 'MATCH,REJECT');
  const invalid = structuredClone(state); invalid.rules[0].direct = 'yes';
  assert.throws(() => M.validateState(invalid), /直连标记无效/);
  direct.direct = false;
  assert.ok(M.compile(state).rules.includes('AND,((PROCESS-NAME,qbittorrent.exe),(DOMAIN-SUFFIX,example.org)),AS_daily'));
});
test('older v2 state gains default website test settings and validates the URL list', () => {
  const { state } = createDemo(); delete state.preferences.siteTestUrls; delete state.preferences.siteTestMaxDelay;
  const next = M.upgradeState(state);
  assert.deepEqual(next.preferences.siteTestUrls, ['https://www.apple.com', 'https://www.github.com', 'https://www.google.com', 'https://www.youtube.com']);
  assert.equal(next.preferences.siteTestMaxDelay, 2000);
  assert.throws(() => M.validateState({ ...next, preferences: { ...next.preferences, siteTestUrls: ['ftp://example.com/'] } }), /网站测试地址无效/);
  assert.throws(() => M.validateState({ ...next, preferences: { ...next.preferences, siteTestUrls: ['https://user:pass@example.com/'] } }), /网站测试地址无效/);
  assert.throws(() => M.validateState({ ...next, preferences: { ...next.preferences, siteTestUrls: [] } }), /网站测试地址/);
  for (const name of ['香港-3 [x10][⚠️][直连]', '日本-1 ❗', '美国-2 ‼️', '新加坡-1 ❕', '香港-2 ❌', '台湾-1 ⛔', '香港-1 🚫', '日本-2 🚨', '香港-3 !', '香港-4 ！', '节点维护中', '线路故障', '即将下线', '无可用节点，请检查套餐是否到期']) assert.equal(M.warnedNode({ name }), true, name);
  for (const name of ['香港-4 [x6][直连]', '剩余流量：448.74 GB', '*** [ 记得每日更新订阅 ] ***', '3元100G https://一元机场.机场发布页.com', '日本-1 [x3][直连]']) assert.equal(M.warnedNode({ name }), false, name);
});
