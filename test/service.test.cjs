'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Service, kernelStampSafe, ruleSignature } = require('../src/service.cjs');
const { Store, atomicWrite } = require('../src/store.cjs');
const { createDemo } = require('../src/simulation.cjs');
const M = require('../src/model.cjs');
const { selectedAssistant, vergeSubscriptions } = require('../src/discovery.cjs');
test('choosing a subscription with an automatic mode moves the scene to that subscription', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-auto-'));
  let service;
  try {
    service = await new Service(new Store(dir), { demo: true }).init();
    const sub = service.state.subscriptions[1];
    const node = sub.nodes.find(n => M.country(n));
    assert.ok(node, 'demo subscriptions carry detected countries');
    const result = await service.command('auto', { sceneId: 'daily', anyCountry: true, subscriptionId: sub.id, nodeId: node.id });
    const updated = result.state.scenes.find(s => s.id === 'daily');
    assert.equal(updated.subscriptionId, sub.id);
    assert.equal(updated.selected, node.id);
    assert.equal(updated.mode, 'auto');
    assert.equal(updated.anyCountry, true);
    const country = M.country(node);
    const other = service.state.subscriptions[2];
    const sameCountry = other.nodes.find(n => M.country(n) === country);
    if (sameCountry) {
      const locked = await service.command('auto', { sceneId: 'daily', country, subscriptionId: other.id });
      const scene = locked.state.scenes.find(s => s.id === 'daily');
      assert.equal(scene.subscriptionId, other.id);
      assert.equal(M.country(service.state.subscriptions.find(s => s.id === other.id).nodes.find(n => n.id === scene.selected)), country);
      assert.equal(scene.anyCountry, undefined);
    } else {
      await assert.rejects(() => service.command('auto', { sceneId: 'daily', country, subscriptionId: other.id }), /该订阅没有/);
    }
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('a failed process snapshot never pauses scheduling, and shutdown is bounded', async () => {
  assert.equal(await kernelStampSafe(async () => { throw Object.assign(Error('timeout'), { code: 'EPROCESS' }); }), undefined);
  await assert.rejects(() => kernelStampSafe(async () => { throw Error('boom'); }), /boom/);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-close-'));
  let service;
  try {
    service = await new Service(new Store(dir), { demo: true }).init();
    service.delayJob = new Promise(() => {});
    service.queue = new Promise(() => {});
    const started = Date.now();
    await service.close();
    assert.ok(Date.now() - started < 5000, 'shutdown waits at most about two seconds per stage');
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test('nested AND/OR rule signatures follow actual Mihomo normalized API shape', () => {
  const rules = ['AND,((OR,((PROCESS-NAME,chrome.exe),(PROCESS-NAME,msedge.exe))),(OR,((DOMAIN-SUFFIX,a.test),(DOMAIN-SUFFIX,b.test)))),AS_daily'];
  assert.deepEqual(ruleSignature({ rules }), [{ type: 'AND', payload: '((OR,((ProcessName,chrome.exe) || (ProcessName,msedge.exe))) && (OR,((DomainSuffix,a.test) || (DomainSuffix,b.test))))', proxy: 'AS_daily' }]);
});
test('source discovery excludes owned profile and scripts, prevents traversal, retains three subscriptions', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-source-'));
  try {
    await fs.mkdir(path.join(dir, 'profiles')); const { state } = createDemo(); const items = [];
    for (const s of state.subscriptions) { await fs.writeFile(path.join(dir, 'profiles', `${s.id}.yaml`), M.stringify({ proxies: s.nodes.map(n => n.config) })); items.push({ uid: s.id, name: s.name, type: 'remote', file: `${s.id}.yaml`, url: 'https://secret.example/?token=private' }); }
    await fs.writeFile(path.join(dir, 'profiles/owned.yaml'), M.stringify(M.compile(state))); items.push({ uid: 'owned', name: 'Assistant', type: 'local', file: 'owned.yaml' }); items.push({ uid: 'escape', name: 'bad', type: 'local', file: '../../bad.yaml' }); items.push({ uid: 'script', name: 'script', type: 'script', file: 'a.js' });
    await fs.writeFile(path.join(dir, 'profiles.yaml'), M.stringify({ current: 'owned', items }));
    const result = await vergeSubscriptions(dir, state.owner); assert.equal(result.imported.length, 3); assert.equal(result.errors.length, 1); assert.ok(!JSON.stringify(result.imported).includes('private')); assert.ok(await selectedAssistant(dir, state.owner));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('restart recovers interrupted transaction locally and requires explicit reattach', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-recover-')); let service;
  try {
    const store = new Store(dir); await store.load(); const { state } = createDemo(store.state.owner); state.setup.vergeDir = path.join(dir, 'verge');
    const profile = path.join(state.setup.vergeDir, 'profiles/owned.yaml'); const old = M.stringify(M.compile(state)); await store.save(state); await atomicWrite(profile, old); await atomicWrite(path.join(dir, 'assistant-owned.yaml'), 'interrupted');
    await atomicWrite(path.join(dir, 'transaction.json'), JSON.stringify({ previousState: state, previousFile: old, profile, previousProfile: old }));
    service = await new Service(store).init(); clearInterval(service.timer);
    assert.ok(service.paused); assert.ok(!store.state.setup.ready); assert.equal(await fs.readFile(service.file, 'utf8'), old); assert.equal(await fs.readFile(profile, 'utf8'), old); await assert.rejects(() => fs.access(path.join(dir, 'transaction.json')));
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test('renderer view contains no credential config, file paths or source URL', async () => {
  const { state } = createDemo(); state.subscriptions[0].nodes[0].config.password = 'private-password'; state.subscriptions[0].url = 'https://private.example/?token=private-token'; state.subscriptions[0].file = 'secret-file';
  const view = new Service({ state, dir: '/fixture' }).view(); const serialized = JSON.stringify(view);
  assert.ok(!serialized.includes('private-password')); assert.ok(!serialized.includes('private-token')); assert.ok(!serialized.includes('secret-file'));
});
test('committed transaction with delayed journal cleanup is retained on restart', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-committed-')); let service;
  try {
    const store = new Store(dir); await store.load(); const { state } = createDemo(store.state.owner); const previousState = structuredClone(state); state.setup.lastTransaction = 'committed-1'; await store.save(state);
    await atomicWrite(path.join(dir, 'assistant-owned.yaml'), 'committed config');
    await atomicWrite(path.join(dir, 'transaction.json'), JSON.stringify({ id: 'committed-1', previousState, previousFile: 'old config' }));
    service = await new Service(store).init(); clearInterval(service.timer);
    assert.equal(await fs.readFile(service.file, 'utf8'), 'committed config'); assert.equal(store.state.setup.lastTransaction, 'committed-1'); assert.ok(store.state.setup.ready);
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('a re-added Verge subscription with a new uid keeps scenes and nodes bound', () => {
  const { state } = createDemo();
  const service = new Service({ state, dir: path.join(os.tmpdir(), 'foxferry-verge-sync') });
  const old = state.subscriptions[0]; old.kind = 'verge'; old.uid = 'oldUid'; old.file = 'old.yaml';
  const scene = state.scenes.find(s => s.subscriptionId === old.id);
  const selected = old.nodes[2];
  scene.selected = selected.id; scene.candidates = [old.nodes[0].id, selected.id];
  const newId = 'verge_0123456789abcdef0123';
  const fresh = { id: newId, name: old.name, kind: 'verge', uid: 'newUid', file: 'new.yaml', updatedAt: Date.now(), nodes: M.parseNodes(M.stringify({ proxies: old.nodes.map(n => n.config) }), newId) };
  assert.equal(service.syncVerge(state, [fresh], [{ uid: 'newUid', type: 'remote' }]), true);
  assert.ok(!state.subscriptions.some(s => s.id === old.id), 'stale subscription is replaced');
  const moved = state.scenes.find(s => s.id === scene.id);
  assert.equal(moved.subscriptionId, newId);
  assert.equal(moved.selected, fresh.nodes.find(n => n.name === selected.name).id);
  assert.deepEqual(moved.candidates, [fresh.nodes.find(n => n.name === old.nodes[0].name).id, moved.selected], 'candidate filters follow the new node ids');
  assert.equal(service.syncVerge(state, [], [{ uid: 'newUid' }]), true);
  assert.match(state.subscriptions.find(s => s.id === newId).error, /保留上次节点/);
  assert.equal(state.subscriptions.find(s => s.id === newId).nodes.length, fresh.nodes.length, 'a transient read failure keeps the last nodes');
  assert.equal(service.syncVerge(state, [], [{ uid: 'newUid' }]), false, 'stable state is not committed again');
  assert.equal(service.syncVerge(state, [], []), true);
  assert.equal(state.subscriptions.find(s => s.id === newId).nodes.length, 0);
  assert.match(state.subscriptions.find(s => s.id === newId).error, /已移除/);
});

test('transient scheduler failures auto-reattach and user pause cancels recovery', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-retry-'));
  let service;
  try {
    const { state } = createDemo(); state.setup.ready = true;
    service = new Service({ state, dir });
    service.recoveryDelays = [10, 10, 10];
    service.scheduleSample = () => {};
    let attempts = 0;
    service.attach = async () => {
      attempts++;
      if (attempts < 2) throw Error('运行策略组被修改，调度已暂停');
      service.paused = false; service.status = '调度运行中';
    };
    service.fail(Error('运行策略组被修改，调度已暂停'));
    assert.equal(service.paused, true);
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(attempts, 2, 'failed attach is retried automatically');
    assert.equal(service.paused, false);
    assert.equal(service.status, '调度运行中');
    service.fail(Error('Verge 已切换到其他订阅，调度已暂停'));
    await service.command('pause');
    assert.equal(service.retryTimer, null);
    assert.equal(service.paused, true);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(attempts, 2, 'manual pause cancels pending recovery');
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test('website test command returns the node result and exposes it in the view', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-site-'));
  let service;
  try {
    service = await new Service(new Store(dir), { demo: true }).init(); clearInterval(service.timer);
    const node = service.state.subscriptions[0].nodes[0];
    const result = await service.command('probeSite', { nodeId: node.id });
    assert.ok(result.result.delay > 0);
    assert.equal(result.result.results.length, 4);
    const viewNode = result.state.subscriptions[0].nodes.find(n => n.id === node.id);
    assert.equal(viewNode.siteTested, true);
    assert.equal(viewNode.sitePassed, 4);
    assert.equal(viewNode.siteTotal, 4);
    assert.equal(viewNode.siteDelay, result.result.delay);
    assert.equal(viewNode.siteFailed, false);
    await assert.rejects(() => service.command('probeSite', { nodeId: 'missing' }), /节点不存在/);
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test('choosing a subscription with automatic mode skips warning-marked nodes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-warn-'));
  let service;
  try {
    service = await new Service(new Store(dir), { demo: true }).init(); clearInterval(service.timer);
    const sub = service.state.subscriptions[1];
    sub.nodes[0].name = `${sub.nodes[0].name} ⚠️`;
    const result = await service.command('auto', { sceneId: 'daily', anyCountry: true, subscriptionId: sub.id, nodeId: sub.nodes[0].id });
    const scene = result.state.scenes.find(s => s.id === 'daily');
    assert.equal(scene.subscriptionId, sub.id);
    assert.equal(scene.selected, sub.nodes[1].id);
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test('auto lowest latency clears the country scope and probe results reach the view', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-probe-')); let service;
  try {
    service = await new Service(new Store(dir), { demo: true }).init(); clearInterval(service.timer);
    const scene = service.state.scenes[0]; scene.mode = 'manual'; scene.countryLock = 'JP'; scene.countries = ['JP']; scene.candidates = [scene.selected];
    await service.store.save(service.state);
    await service.command('auto', { sceneId: scene.id, anyCountry: true });
    const next = service.state.scenes.find(s => s.id === scene.id);
    assert.equal(next.mode, 'auto'); assert.equal(next.anyCountry, true); assert.deepEqual(next.countries, ['JP']); assert.deepEqual(next.candidates, [scene.selected]);
    await service.command('auto', { sceneId: scene.id, country: 'US' });
    const scoped = service.state.scenes.find(s => s.id === scene.id);
    assert.equal(scoped.countryLock, 'US'); assert.equal('anyCountry' in scoped, false);
    const ids = service.state.subscriptions[0].nodes.map(n => n.id);
    const probed = await service.command('probeDelays', { ids });
    assert.ok(Object.values(probed.result).every(v => typeof v === 'number' && v > 0));
    assert.ok(probed.state.subscriptions[0].nodes[0].delay > 0); assert.equal(probed.state.subscriptions[0].nodes[0].delayFailed, false);
    service.core.delay = async () => { throw Error('timeout'); };
    const failed = await service.command('probeDelays', { ids });
    assert.equal(failed.state.subscriptions[0].nodes[0].delay, null); assert.equal(failed.state.subscriptions[0].nodes[0].delayFailed, true);
    await service.command('pause');
    await assert.rejects(() => service.command('probeDelays', { ids }), /请先接入调度/);
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
