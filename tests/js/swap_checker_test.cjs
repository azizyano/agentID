const assert = require('node:assert/strict');
const {createHash, webcrypto} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const swap = require('../../apps/web/dist/swap/checker.js');
const core = require('../../apps/web/dist/core.js');

const address = digit => '0x' + digit.repeat(40);
const hash = digit => '0x' + digit.repeat(64);
const word = value => '0x' + value.toString(16).padStart(64, '0');
const addressWord = value => '0x' + value.slice(2).padStart(64, '0');
const wallet = address('1');
const router = address('2');
const token = address('3');
const registry = address('4');
const swapHash = hash('5');
const setupHash = hash('6');
const timestamp = '0x' + Math.floor(Date.now() / 1000).toString(16);
const finalized = {number: '0x2000', hash: hash('7'), timestamp};
const included = {number: '0x1fff', hash: hash('8'), timestamp};

function transfer(contract, from, to, amount) {
  return {address: contract, topics: [swap.TRANSFER, addressWord(from), addressWord(to)], data: word(amount)};
}

function launchActivity({exact = false, trader = wallet, emitter = swap.OPENFOUR_CORE, preset = 1778027615735n,
  quote = '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', delivery = 2_500_000n, fee = 10n ** 15n,
  minimum = 2_000_000n, options = 0n, sent = 2n * 10n ** 16n} = {}) {
  const words = values => values.map(item => (typeof item === 'string' ? addressWord(item) : word(item)).slice(2)).join('');
  const cap = 2n * 10n ** 16n;
  const requested = 3_000_000n;
  const args = exact ? [requested, cap] : [cap, minimum];
  // The calldata and log use the published OpenFour ABI.
  const log = {address: emitter, topics: [
    '0x8728ba77a8dc0cbf185f23fe65b61fc658a37975e027062c3114394222a10f3f', addressWord(token), addressWord(trader), word(preset),
  ], data: '0x' + words([1n, quote, router, requested, 2_500_000n, 12n * 10n ** 15n, 13n * 10n ** 15n, 0n,
    cap, fee, 0n, 0n, 0n, 100n, 50n])};
  return {target: swap.OPENFOUR_CORE, value: '0x' + sent.toString(16),
    input: (exact ? '0x247d525e' : '0x995ee6da') + words([token, ...args, options, 160n, 0n]),
    logs: [log, transfer(token, router, wallet, delivery)]};
}

function fixture({sender = wallet, holder = true, pending = false, unknown = false, extra = [], noHistory = false,
  inconsistent = false, activity, activities = {}, receiptContract, chain = '0x38', decimals = 6n, currentDecimals = null,
  agentOwner = wallet} = {}) {
  const calls = [];
  const outgoing = transfer(swap.USDT, wallet, router, 10n * 10n ** 18n);
  const output = transfer(token, router, wallet, 2_500_000n);
  function request(method, params = []) {
    calls.push([method, params]);
    const [first, second] = params;
    const record = activities[first] ?? activity;
    const from = record?.sender ?? (first === setupHash ? wallet : sender);
    switch (method) {
      case 'eth_chainId': return chain;
      case 'eth_getBlockByNumber': return first === included.number
        ? (inconsistent ? {...included, hash: hash('9')} : included)
        : finalized;
      case 'eth_getLogs': {
        assert.equal(first.toBlock, finalized.number);
        assert.deepEqual(first.topics, [swap.TRANSFER, addressWord(wallet)]);
        return noHistory ? [] : [{...outgoing, blockNumber: included.number, logIndex: '0x2', transactionHash: swapHash}];
      }
      case 'eth_getTransactionByHash':
        if (unknown) return null;
        return {hash: first, from, to: record?.target ?? router, transactionIndex: record?.index ?? '0x1',
          value: record?.value ?? '0x0', input: record?.input ?? '0x12345678', blockNumber: included.number, blockHash: included.hash};
      case 'eth_getTransactionReceipt':
        if (unknown || record?.pending || (pending && first === swapHash)) return null;
        return {transactionHash: first, from, to: record?.target ?? router, transactionIndex: record?.index ?? '0x1',
          status: record?.status ?? '0x1',
          blockNumber: included.number, blockHash: included.hash, gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00',
          logs: record?.logs ?? (first === setupHash ? [] : [outgoing, output, ...extra])};
      case 'eth_call':
        if (first.to === registry) {
          assert.equal(second, finalized.number);
          if (first.data === '0x6352211e3451e9b8e556328d5d9ff559db9f5ce6c7eb9987a5fb87533ebfcf95bb2b0ab3') {
            return agentOwner === null ? '0x' : addressWord(agentOwner);
          }
          assert.equal(first.data, '0x70a08231' + addressWord(wallet).slice(2));
          return word(holder ? 1n : 0n);
        }
        assert.equal(first.to, token);
        assert.equal(first.data, '0x313ce567');
        if (second === finalized.number) return currentDecimals === null ? '0x' : word(currentDecimals);
        assert.equal(second, included.number);
        return decimals === null ? '0x' : word(decimals);
      default: assert.fail(`Unexpected method ${method}`);
    }
  }
  return {reader: swap.createVerifier(request, registry, receiptContract), calls};
}

test('remember a holder from a receipt alone and find a recent USDT movement', async () => {
  const {reader} = fixture();
  const {profile, report} = await reader.setup(`https://bscscan.com/tx/${setupHash}`);
  assert.deepEqual(profile, {sender: wallet});
  assert.equal(report.status, 'OUT_OF_SCOPE');
  const result = await reader.check(profile);
  assert.equal(result.hash, swapHash);
  assert.equal(result.status, 'OBSERVED');
  assert.equal(swap.formatAmount(result.spent, 18), '10');
  assert.equal(swap.formatAmount(result.amount, result.decimals), '2.5');
  assert.equal(result.fee, 21_000_000_000_000n);
  assert.equal(swap.compareApproved(result, {spend: '10', token, minimum: '2'}).status, 'Match');
  assert.deepEqual(swap.compareApproved(result, {spend: '12', token, minimum: '3'}).checks,
    {spend: 'Mismatch', token: 'Match', minimum: 'Mismatch'});
});

test('invalid link or non-holder cannot trigger history lookup', async () => {
  const {reader, calls} = fixture({holder: false});
  await assert.rejects(reader.setup('https://example.com/tx/' + setupHash), /public transaction/);
  assert.equal(calls.length, 0);
  await assert.rejects(reader.setup(setupHash), /no Agent ID/);
  await assert.rejects(reader.setupWallet(wallet), /no Agent ID/);
  assert.equal(calls.some(([method]) => method === 'eth_getLogs'), false);
});

test('a previously exposed holder can be selected without a transaction hash', async () => {
  const {reader, calls} = fixture();
  const profile = await reader.setupWallet(wallet);
  assert.deepEqual(profile, {sender: wallet});
  assert.equal(calls.some(([method]) => method.startsWith('eth_getTransaction')), false);
  assert.equal((await reader.check(profile)).status, 'OBSERVED');
});

test('pending transactions stay pending and another sender is rejected', async () => {
  const profile = {sender: wallet};
  assert.equal((await fixture({pending: true}).reader.check(profile, swapHash)).status, 'PENDING');
  await assert.rejects(fixture({sender: address('f')}).reader.check(profile, swapHash), /sender differs/);
  await assert.rejects(fixture({inconsistent: true}).reader.check(profile, swapHash), /inconsistent/);
});

test('additional token movements remain out of scope and empty history asks for a hash', async () => {
  const profile = {sender: wallet};
  const extra = transfer(address('f'), router, wallet, 1n);
  assert.equal((await fixture({extra: [extra]}).reader.check(profile, swapHash)).status, 'OUT_OF_SCOPE');
  assert.equal((await fixture({noHistory: true}).reader.check(profile)).status, 'NO_RECENT_MATCH');
});

test('finalized activity reports USDT spend and proceeds in either direction', async () => {
  const buy = await fixture().reader.inspectActivity(swapHash, wallet);
  assert.equal(buy.status, 'OBSERVED');
  assert.equal(buy.assurance, 'RPC_FINALIZED_READ');
  assert.equal(buy.sender, wallet);
  assert.equal(buy.action.kind, 'USDT_BUY');
  assert.equal(buy.action.spent.amount, '10');
  assert.equal(buy.action.received.amount, '2.5');
  assert.equal(buy.feeBnb, '0.000021');
  const logs = [transfer(token, wallet, router, 3_000_000n), transfer(swap.USDT, router, wallet, 12n * 10n ** 18n)];
  const sell = await fixture({activity: {logs}}).reader.inspectActivity(swapHash);
  assert.equal(sell.action.kind, 'USDT_SELL');
  assert.equal(sell.action.spent.token, token);
  assert.equal(sell.action.spent.amount, '3');
  assert.equal(sell.action.received.token, swap.USDT);
  assert.equal(sell.action.received.amount, '12');
  assert.equal(sell.holderCheckedAtBlock, finalized.number);
});

test('saved buy rule checks the ceiling, exact token identity and minimum output independently', async () => {
  const buy = await fixture().reader.inspectActivity(swapHash, wallet);
  const rule = swap.normalizeSwapRule({maximum: '10.00', token: token.toUpperCase(), minimum: '2.500000'});
  assert.deepEqual(rule, {maximum: '10', token, minimum: '2.5'});
  assert.deepEqual(swap.compareSwapRule(buy, rule), {
    status: 'MATCHED', checks: {spend: 'MATCHED', token: 'MATCHED', minimum: 'MATCHED'},
  });
  assert.deepEqual(swap.compareSwapRule(buy, {...rule, maximum: '9.999999999999999999', minimum: '2.5000001'}), {
    status: 'MISMATCH', checks: {spend: 'EXCEEDED', token: 'MATCHED', minimum: 'BELOW'},
  });
  assert.deepEqual(swap.compareSwapRule(buy, {...rule, token: router}), {
    status: 'MISMATCH', checks: {spend: 'MATCHED', token: 'MISMATCH', minimum: 'UNKNOWN'},
  });
  const withoutDecimals = {...buy, action: {...buy.action, received: {...buy.action.received, decimals: null}}};
  assert.equal(swap.compareSwapRule(withoutDecimals, rule).status, 'UNKNOWN');
  assert.equal(swap.compareSwapRule(withoutDecimals, {...rule, minimum: ''}).status, 'MATCHED');
  assert.equal(swap.compareSwapRule({...buy, assurance: 'USER_REPORTED'}, rule), null);
  assert.equal(swap.compareSwapRule({...buy, action: {...buy.action, kind: 'USDT_SELL'}}, rule), null);
  assert.throws(() => swap.normalizeSwapRule({maximum: '10', token: swap.USDT}), /Pick a token/);
  assert.throws(() => swap.normalizeSwapRule({maximum: '0', token}), /positive amount/);
  assert.throws(() => swap.normalizeSwapRule({maximum: '1e2', token}), /decimal numbers/);
});

test('simple sends expose the actual recipient and require matching ERC-20 calldata and event', async () => {
  const activity = {input: '0x', value: '0xde0b6b3a7640000', logs: []};
  const bnb = await fixture({activity}).reader.inspectActivity(swapHash);
  assert.equal(bnb.action.kind, 'BNB_SEND');
  assert.equal(bnb.action.recipient, router);
  assert.equal(bnb.action.spent.amount, '1');
  assert.equal(bnb.action.received, null);

  const amount = 2_500_000n;
  const call = {target: token, input: core.encodeAddressBytes32Call('0xa9059cbb', router, word(amount)),
    logs: [transfer(token, wallet, router, amount)]};
  const erc20 = await fixture({activity: call}).reader.inspectActivity(swapHash);
  assert.equal(erc20.action.kind, 'ERC20_SEND');
  assert.equal(erc20.action.recipient, router);
  assert.equal(erc20.action.spent.token, token);
  assert.equal(erc20.action.spent.amount, '2.5');
  const differentAmount = {...call, logs: [transfer(token, wallet, router, amount - 1n)]};
  assert.equal((await fixture({activity: differentAmount}).reader.inspectActivity(swapHash)).status, 'OUT_OF_SCOPE');
  const extraLog = {...call, logs: [call.logs[0], transfer(token, wallet, address('c'), 1n)]};
  assert.equal((await fixture({activity: extraLog}).reader.inspectActivity(swapHash)).status, 'OUT_OF_SCOPE');
});

test('activity keeps failed or ambiguous reads separate from successful movements', async () => {
  assert.equal((await fixture({pending: true}).reader.inspectActivity(swapHash)).status, 'PENDING');
  assert.equal((await fixture({unknown: true}).reader.inspectActivity(swapHash)).status, 'UNKNOWN');
  const reverted = await fixture({activity: {status: '0x0'}}).reader.inspectActivity(swapHash);
  assert.equal(reverted.status, 'REVERTED');
  assert.equal(reverted.action, null);
  assert.equal(reverted.feeWei, '21000000000000');
  assert.equal((await fixture({extra: [transfer(token, wallet, router, 1n)]}).reader.inspectActivity(swapHash)).status,
    'OUT_OF_SCOPE');
  await assert.rejects(fixture({holder: false}).reader.inspectActivity(swapHash), {code: 'NO_AGENT_ID'});
  await assert.rejects(fixture().reader.inspectActivity(swapHash, router), /sender differs/);
  await assert.rejects(fixture({inconsistent: true}).reader.inspectActivity(swapHash), /inconsistent/);
  await assert.rejects(fixture({chain: '0x61'}).reader.inspectActivity(swapHash), /finalized BNB Chain block/);
});

test('recent activity reconciles history, sorts by finalized position, and returns up to three', async () => {
  const receiptContract = address('c');
  const records = {
    [hash('1')]: {index: '0x1'},
    [hash('2')]: {index: '0x2', sender: router, target: wallet, value: '0x2386f26fc10000', input: '0x', logs: []},
    [hash('3')]: {index: '0x3', target: registry, logs: [{address: registry, data: '0x',
      topics: [swap.TRANSFER, word(0n), addressWord(wallet), word(123n)]}]},
    [hash('4')]: {index: '0x4', target: receiptContract, logs: [], input: '0x5475b0b4' + '1'.repeat(128)},
    [hash('5')]: {index: '0x5', sender: address('d')},
    [hash('6')]: {index: '0x6', pending: true},
  };
  const {reader, calls} = fixture({activities: records, receiptContract});
  const result = await reader.recentActivity({sender: wallet}, (sender, limit) => {
    assert.equal(sender, wallet);
    assert.ok(limit >= 3);
    return [hash('6'), hash('2'), hash('5'), hash('3'), hash('1'), hash('4'), hash('2')];
  });
  assert.equal(result.partial, true);
  assert.deepEqual(result.entries.map(entry => entry.hash), [hash('4'), hash('3'), hash('2')]);
  assert.deepEqual(result.entries.map(entry => entry.action.kind), ['RECEIPT_CALL', 'AGENT_ID_MINT', 'BNB_RECEIVE']);
  assert.equal(result.entries[2].action.received.amount, '0.01');
  assert.equal(result.entries[2].sender, router);
  assert.equal(calls.filter(([method, params]) => method === 'eth_call' && params[0].to === registry).length, 1);
  assert.equal(calls.filter(([method, params]) => method === 'eth_getTransactionByHash' && params[0] === hash('2')).length, 1);
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test('Agent ID name lookup verifies the canonical finalized owner and stops on missing or changed data', async () => {
  const {reader, calls} = fixture();
  assert.deepEqual(await reader.setupName(' VeriAbstin.AI '), {sender: wallet, name: 'veriabstin.ai'});
  assert.equal(calls.filter(([method]) => method === 'eth_call').length, 2);
  for (const input of ['veriabstin.ai extra', 'veriabstin.bnb', 'Kevin.ai']) {
    await assert.rejects(reader.setupName(input), /valid Agent ID name/);
  }
  assert.equal(calls.length, 5);
  await assert.rejects(fixture({agentOwner: null}).reader.setupName('veriabstin.ai'), /Could not verify/);
  await assert.rejects(fixture({holder: false}).reader.setupName('veriabstin.ai'), /has no Agent ID/);
  const changed = fixture({agentOwner: router}).reader;
  await assert.rejects(changed.recentActivity({sender: wallet, name: 'veriabstin.ai'}, () => assert.fail()), /holder changed/);
});

test('OpenFour direct BNB buys reconcile the caller, preset, observed fill, and reported payment', async () => {
  for (const exact of [false, true]) {
    const activity = launchActivity({exact});
    const {reader} = fixture({activity});
    const result = await reader.inspectActivity(swapHash, wallet);
    assert.equal(result.assurance, 'RPC_FINALIZED_READ');
    assert.equal(result.action.kind, 'OPENFOUR_BUY');
    assert.equal(result.action.spent.amount, '0.013');
    assert.equal(result.action.received.amount, '2.5');
    assert.deepEqual(result.action.launch, {presetId: '1778027615735', vault: router, sentWei: '20000000000000000',
      sentMinusReportedPaidWei: '7000000000000000', refundWei: null, requestedAmountRaw: exact ? '3000000' : null,
      tradeFeeWei: '1000000000000000', feesWei: {protocol: '1000000000000000', tax: '0', developer: '0', antiSniper: '0'}});
    assert.equal(result.feeBnb, '0.000021');
    const recent = await reader.recentActivity({sender: wallet}, async () => [swapHash]);
    assert.deepEqual(recent.entries, [result]);
  }
});

test('an unsupported or inconsistent OpenFour receipt cannot produce a launch verdict', async () => {
  for (const input of [{emitter: router}, {preset: 1n}, {trader: router}, {quote: swap.USDT},
    {delivery: 2_500_001n}, {sent: 1n}, {fee: 0n}, {minimum: 2_500_001n}, {options: 1n}]) {
    const {reader} = fixture({activity: launchActivity(input)});
    const result = await reader.inspectActivity(swapHash, wallet);
    assert.equal(result.status, 'OUT_OF_SCOPE');
    assert.equal(result.action, null);
  }
  const activity = launchActivity();
  activity.logs.push(activity.logs[0]);
  assert.equal((await fixture({activity}).reader.inspectActivity(swapHash, wallet)).action, null);
});

function swapPage({accounts, connectAccounts = accounts, saved, handoff, disconnected, otherBrowserWallet, legacyChoices,
  providerPreference, entries = [],
  verify = async sender => ({sender}), resolve, inspect, download, storage = new Map()}) {
  const elements = new Map();
  const events = {};
  const handlers = {};
  const walletCalls = [];
  const checks = [];
  if (saved) storage.set('veriabstain.ownSwapAgent', JSON.stringify({sender: saved}));
  const session = new Map();
  if (handoff) session.set('veriabstain.swapWalletHandoff', handoff);
  if (disconnected) session.set('veriabstain.walletDisconnected', '1');
  if (providerPreference) session.set('veriabstain.walletProvider', providerPreference);
  if (otherBrowserWallet) session.set('veriabstain.walletProvider', 'binance-wallet');
  const makeElement = id => ({
    hidden: false, dataset: {}, textContent: '', value: '', children: [],
    click() { if (download) download.name = this.download; },
    setAttribute() {}, reset() {}, addEventListener(event, handler) { handlers[`${id}:${event}`] = handler; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  const context = {
    VeriAbstainCore: core,
    VERIABSTAIN_CONFIG: {officialRegistry: registry},
    VeriAbstainSwap: {...swap, createVerifier: () => ({
      setupWallet: verify,
      setupName: resolve,
      inspectActivity: inspect,
      async recentActivity(profile) {
        checks.push(profile.sender);
        return {status: 'ACTIVITY', entries: typeof entries === 'function' ? entries(profile) : entries, partial: false};
      },
    })},
    ethereum: {
      async request({method}) { walletCalls.push(method); return method === 'eth_requestAccounts' ? connectAccounts : accounts; },
      on(event, action) { events[event] = action; },
    },
    document: {getElementById: get, createElement: makeElement},
    TextEncoder, Blob, crypto: webcrypto, setTimeout: action => action(),
    URL: {createObjectURL(blob) { download.blob = blob; return 'blob:fixture'; }, revokeObjectURL() {}},
    localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)},
    sessionStorage: {getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value),
      removeItem: key => session.delete(key)},
  };
  if (otherBrowserWallet) {
    context.binancew3w = {ethereum: context.ethereum};
    context.ethereum = {async request({method}) {
      walletCalls.push(`other:${method}`);
      return [otherBrowserWallet];
    }};
  }
  if (legacyChoices) {
    const primary = context.ethereum;
    context.ethereum = {providers: [primary, {isMetaMask: true, async request({method}) {
      walletCalls.push(`legacy:${method}`);
      return legacyChoices;
    }}]};
  }
  const dist = path.join(__dirname, '../../apps/web/dist');
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'wallet-provider.js'), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'swap/app.js'), 'utf8'), context);
  return {get, events, handlers, walletCalls, checks, storage, session};
}

test('a public name or address loads wallet activity and carries the selected address into receipt tools', async () => {
  const name = 'veriabstin.ai';
  const names = [];
  const resolve = async input => { names.push(input); return {name: input, sender: wallet}; };
  const ui = swapPage({accounts: [router], disconnected: true, resolve});
  const submit = {preventDefault() {}};
  await flush();
  ui.get('setup-hash').value = 'VeriAbstin.AI';
  ui.handlers['setup:submit'](submit);
  await flush();
  assert.equal(ui.get('saved-wallet').textContent, name);
  assert.equal(ui.get('profile-address').textContent, wallet);
  assert.deepEqual(ui.checks, [wallet]);
  assert.deepEqual(ui.walletCalls, []);
  ui.handlers['prepare-wallet-receipt:click']({preventDefault() { assert.fail(); }});
  assert.equal(ui.session.get('veriabstain.receiptWalletHandoff'), wallet);

  const opened = swapPage({accounts: [router], resolve, storage: ui.storage});
  await flush();
  opened.events.accountsChanged([address('9')]);
  await flush();
  assert.deepEqual(names, [name, name]);
  assert.deepEqual(opened.checks, [wallet]);
  assert.equal(opened.get('profile-address').textContent, wallet);

  const moved = swapPage({accounts: [router], resolve: async name => ({name, sender: router}), storage: ui.storage});
  await flush();
  assert.equal(moved.get('setup').hidden, false);
  assert.deepEqual(moved.checks, []);
  assert.match(moved.get('status').textContent, /holder changed/);

  opened.handlers['change-wallet:click']();
  assert.equal(opened.get('setup').hidden, false);
  opened.get('setup-hash').value = router;
  opened.handlers['setup:submit'](submit);
  await flush();
  assert.deepEqual(opened.checks, [wallet, router]);
  assert.equal(opened.get('profile-address').textContent, router);

  let finishLookup;
  const concurrent = swapPage({accounts: [router], resolve: input => new Promise(resolve => {
    finishLookup = () => resolve({name: input, sender: wallet});
  })});
  await flush();
  concurrent.handlers['change-wallet:click']();
  concurrent.get('setup-hash').value = name;
  concurrent.handlers['setup:submit'](submit);
  concurrent.events.accountsChanged([address('9')]);
  finishLookup();
  await flush();
  assert.deepEqual(concurrent.checks, [router, wallet]);
  assert.equal(concurrent.get('profile-address').textContent, wallet);
});

test('an exposed Agent ID wallet loads automatically and follows account changes without requesting access', async () => {
  const second = address('9');
  const ui = swapPage({accounts: [wallet], handoff: second});
  await flush();
  assert.deepEqual(ui.walletCalls, ['eth_accounts']);
  assert.deepEqual(ui.checks, [wallet]);
  assert.equal(ui.get('setup').hidden, true);
  assert.match(ui.get('saved-wallet').textContent, /Connected Agent ID wallet/);
  assert.equal(ui.storage.size, 0);
  ui.events.accountsChanged([second]);
  await flush();
  assert.deepEqual(ui.checks, [wallet, second]);
  ui.events.accountsChanged([]);
  await flush();
  assert.equal(ui.get('setup').hidden, false);
  assert.equal(ui.get('saved-wallet').textContent, '');
});

test('the activity page shows finalized summaries automatically with a link to each transaction', async () => {
  const entries = [{status: 'OBSERVED', action: {kind: 'RECEIPT_CALL'}, hash: swapHash,
    timestamp: null, transactionBlock: '0x1', feeBnb: '0.000021'}];
  const ui = swapPage({accounts: [wallet], entries});
  await flush();
  assert.equal(ui.get('activity-list').hidden, false);
  const [row] = ui.get('activity-list').children;
  assert.equal(row.children[0].textContent, 'VeriAbstain receipt');
  assert.equal(row.children[0].href, 'https://bscscan.com/tx/' + swapHash);
  assert.match(row.children[2].textContent, /0\.000021 BNB/);
  assert.deepEqual(ui.walletCalls, ['eth_accounts']);
});

test('saving, reloading, switching and removing a one-wallet rule update the activity rows', async () => {
  const buy = await fixture().reader.inspectActivity(swapHash, wallet);
  const second = address('9');
  const entries = profile => [{...buy, sender: profile.sender}];
  const ui = swapPage({accounts: [wallet], entries});
  const badge = page => page.get('activity-list').children[0]?.children[3];
  await flush();
  assert.equal(badge(ui), undefined);
  ui.get('swap-rule-maximum').value = '8';
  ui.get('swap-rule-token').value = token;
  ui.get('swap-rule-minimum').value = '2.5';
  ui.handlers['swap-rule-form:submit']({preventDefault() {}});
  assert.equal(badge(ui).dataset.result, 'mismatch');
  assert.match(badge(ui).children[1], /Over 8 USDT cap/);
  assert.deepEqual(ui.checks, [wallet]);
  assert.deepEqual(ui.walletCalls, ['eth_accounts']);

  const reloaded = swapPage({accounts: [wallet], entries, storage: ui.storage});
  await flush();
  assert.equal(reloaded.get('swap-rule-maximum').value, '8');
  assert.equal(badge(reloaded).dataset.result, 'mismatch');
  reloaded.events.accountsChanged([second]);
  await flush();
  assert.equal(reloaded.get('swap-rule-maximum').value, '');
  assert.equal(badge(reloaded), undefined);
  reloaded.events.accountsChanged([wallet]);
  await flush();
  assert.equal(badge(reloaded).dataset.result, 'mismatch');
  reloaded.handlers['swap-rule-remove:click']();
  assert.equal(badge(reloaded), undefined);
  assert.equal(ui.storage.size, 0);
});

test('the launch card checks its own rule, opens a historical receipt, and exports only public evidence', async () => {
  const buy = await fixture().reader.inspectActivity(swapHash, wallet);
  const launch = await fixture({activity: launchActivity({exact: true})}).reader.inspectActivity(hash('a'), wallet);
  const download = {};
  const requests = [];
  const ui = swapPage({accounts: [wallet], entries: [buy, launch], download,
    async inspect(input, sender) {
      requests.push([input, sender]);
      return input === launch.hash ? launch : buy;
    }});
  const submit = {preventDefault() {}};
  await flush();
  const fields = () => ui.get('activity-list').children.at(-1).children.at(-1).children[1].children
    .map(item => item.children.map(child => child.textContent));
  assert.ok(fields().some(([label, value]) => label === 'Refund' && value.includes('Unverified')));
  assert.ok(fields().some(([label, value]) => label === 'BNB sent minus reported paid' && value === '0.007 BNB'));

  const saveRule = (maximum, minimum) => {
    ui.get('swap-rule-maximum').value = maximum;
    ui.get('swap-rule-token').value = token;
    ui.get('swap-rule-minimum').value = minimum;
    ui.handlers['swap-rule-form:submit'](submit);
  };
  saveRule('8', '2.5');
  ui.get('swap-rule-kind').value = 'OPENFOUR_BUY';
  ui.handlers['swap-rule-kind:change']();
  assert.equal(ui.get('swap-rule-maximum').value, '');
  saveRule('0.015', '2.5');
  assert.deepEqual([...ui.get('activity-list').children].map(row => row.children[3].dataset.result), ['mismatch', 'matched']);
  assert.match(ui.get('activity-list').children[1].children[3].children[1], /Within 0.015 BNB cap/);
  saveRule('0.015', '3');
  assert.match(ui.get('activity-list').children[1].children[3].children[1], /Below 3 token minimum/);
  assert.deepEqual(ui.checks, [wallet]);
  assert.equal(ui.storage.size, 2);

  ui.get('launch-lookup-hash').value = launch.hash;
  ui.handlers['launch-lookup:submit'](submit);
  await flush();
  assert.deepEqual(requests, [[launch.hash, wallet]]);
  assert.equal(ui.get('activity-list').children.length, 1);
  assert.match(ui.get('report-state').textContent, /Finalized OpenFour launch trade/);
  await ui.handlers['button:click']();
  assert.match(download.name, /^veriabstain-launch-[a-f0-9]+\.json$/);
  const {sha256, evidence} = JSON.parse(await download.blob.text());
  assert.equal(sha256, '0x' + createHash('sha256').update(core.canonical(evidence)).digest('hex'));
  assert.deepEqual(evidence, {schema: 'veriabstain.openfour-launch.v1', ...launch});
  assert.deepEqual(ui.walletCalls, ['eth_accounts']);

  ui.get('launch-lookup-hash').value = buy.hash;
  ui.handlers['launch-lookup:submit'](submit);
  await flush();
  assert.equal(ui.get('activity-list').hidden, true);
  assert.match(ui.get('report-state').textContent, /did not establish.*OpenFour/);
});

test('the public launch example works without a wallet or local rule', async () => {
  const exampleHash = '0xa18ee4223e26c242fd5a0f33be228fb5deb743e6592622aa17447ab8785de4b6';
  const launch = await fixture({activity: launchActivity()}).reader.inspectActivity(exampleHash, wallet);
  const requests = [];
  for (const saved of [undefined, wallet]) {
    const ruleKey = 'veriabstain.launchRule.v1.' + wallet;
    const storedRule = JSON.stringify({maximum: '0.001', token, minimum: ''});
    const storage = new Map([[ruleKey, storedRule]]);
    const ui = swapPage({saved, disconnected: true, accounts: [wallet], storage,
      async inspect(input, sender) { requests.push([input, sender]); return launch; }});
    await flush();
    ui.handlers['launch-example:click']();
    await flush();
    assert.match(ui.get('report-state').textContent, /Public example.*Finalized OpenFour/);
    assert.equal(ui.get('activity-list').children[0].children[3].children[0].textContent, 'Review launch trade');
    assert.deepEqual(ui.walletCalls, []);
    assert.equal(ui.storage.get(ruleKey), storedRule);
    assert.equal(ui.storage.get('veriabstain.ownSwapAgent'), saved && JSON.stringify({sender: saved}));
  }
  assert.deepEqual(requests, [[exampleHash, undefined], [exampleHash, undefined]]);
});

test('current precision labels a readable launch fill while the historical minimum remains unknown', async () => {
  const activity = launchActivity();
  const {reader} = fixture({activity, decimals: null, currentDecimals: 3n});
  const launch = await reader.inspectActivity(swapHash, wallet);
  assert.equal(launch.action.received.amountRaw, '2500000');
  assert.equal(launch.action.received.decimals, null);
  assert.equal(launch.action.received.amount, null);
  assert.deepEqual(launch.action.received.currentDecimals,
    {value: 3, blockNumber: finalized.number, blockHash: finalized.hash});
  const rule = swap.normalizeSwapRule({maximum: '0.05', token, minimum: '2500'}, 'OPENFOUR_BUY');
  const result = swap.compareSwapRule(launch, rule, 'OPENFOUR_BUY');
  assert.equal(result.status, 'UNKNOWN');
  assert.equal(result.checks.minimum, 'UNKNOWN');

  const missing = await fixture({activity, decimals: null}).reader.inspectActivity(swapHash, wallet);
  const historical = await fixture({activity, currentDecimals: 3n}).reader.inspectActivity(swapHash, wallet);
  assert.equal(missing.action.received.currentDecimals, undefined);
  assert.equal(historical.action.received.currentDecimals, undefined);
  assert.equal(historical.action.received.amount, '2.5');
  const ui = swapPage({accounts: [wallet], entries: [launch, missing, historical]});
  await flush();
  const [current, raw, confirmed] = ui.get('activity-list').children;
  assert.match(current.children[1].textContent, /Paid 0\.013 BNB.*Received 2,500 tokens.*using current decimals/);
  assert.match(current.children[2].textContent, /gas fee about 0\.00002 BNB/);
  assert.match(raw.children[1].textContent, /Raw fill in details/);
  assert.match(confirmed.children[1].textContent, /Received 2\.5 tokens/);
  const fields = current.children[3].children[1].children.map(field => field.children.map(child => child.textContent));
  assert.deepEqual(fields.find(([name]) => name === 'Raw token fill'), ['Raw token fill', '2,500,000 raw units']);
  assert.deepEqual(fields.find(([name]) => name === 'Network gas fee'), ['Network gas fee', '0.000021 BNB']);
});

test('a non-holder leaves the fallback available and a locally disconnected wallet stays unused', async () => {
  const ui = swapPage({accounts: [wallet], verify: async () => {
    throw Object.assign(new Error('No Agent ID'), {code: 'NO_AGENT_ID'});
  }});
  await flush();
  assert.match(ui.get('status').textContent, /has no Agent ID/);
  assert.equal(ui.get('setup').hidden, false);
  assert.deepEqual(ui.checks, []);

  const disconnected = swapPage({accounts: [wallet], disconnected: true, saved: address('9')});
  await flush();
  assert.deepEqual(disconnected.walletCalls, []);
  assert.deepEqual(disconnected.checks, [address('9')]);
  assert.match(disconnected.get('saved-wallet').textContent, /Saved wallet/);
});

test('Verify Swap reads the selected Binance provider after leaving the receipt console', async () => {
  const ui = swapPage({accounts: [address('0'), wallet], otherBrowserWallet: address('9')});
  await flush();
  assert.deepEqual(ui.walletCalls, ['eth_accounts']);
  assert.deepEqual(ui.checks, [wallet]);
  assert.equal(ui.get('profile-address').textContent, wallet);
});

test('wallet activity restores a uniquely exposed handed-off account with multiple legacy wallets', async () => {
  const ui = swapPage({accounts: [router, wallet], legacyChoices: [registry], handoff: wallet});
  await flush();
  assert.deepEqual(ui.walletCalls, ['eth_accounts', 'legacy:eth_accounts']);
  assert.deepEqual(ui.checks, [wallet]);
  assert.equal(ui.get('profile-address').textContent, wallet);
  assert.equal(ui.get('activity-wallet-connect').textContent, 'Disconnect wallet');

  const ambiguous = swapPage({accounts: [wallet], legacyChoices: [wallet], handoff: wallet});
  await flush();
  assert.deepEqual(ambiguous.checks, []);
  assert.equal(ambiguous.get('activity-wallet-provider').hidden, false);
  assert.equal(ambiguous.get('activity-wallet-connect').textContent, 'Connect wallet');
});

test('wallet activity connects and disconnects on the same page using the selected provider', async () => {
  const ui = swapPage({accounts: [], legacyChoices: [registry], saved: router, disconnected: true});
  await flush();
  assert.deepEqual(ui.walletCalls, []);
  assert.deepEqual(ui.checks, [router]);
  await ui.handlers['activity-wallet-connect:click']();
  assert.match(ui.get('status').textContent, /Choose a wallet/);
  assert.deepEqual(ui.walletCalls, []);
  ui.get('activity-wallet-provider').value = 'injected:1';
  await ui.handlers['activity-wallet-connect:click']();
  assert.deepEqual(ui.walletCalls, ['legacy:eth_requestAccounts']);
  assert.equal(ui.get('profile-address').textContent, registry);
  assert.equal(ui.session.get('veriabstain.swapWalletHandoff'), registry);
  assert.equal(ui.session.has('veriabstain.walletDisconnected'), false);
  await ui.handlers['activity-wallet-connect:click']();
  assert.equal(ui.get('activity-wallet-connect').textContent, 'Connect wallet');
  assert.equal(ui.get('profile-address').textContent, router);
  assert.equal(ui.session.has('veriabstain.swapWalletHandoff'), false);
  assert.equal(ui.session.get('veriabstain.walletDisconnected'), '1');

  const sole = swapPage({accounts: [], connectAccounts: [wallet], providerPreference: 'unavailable-wallet'});
  await flush();
  await sole.handlers['activity-wallet-connect:click']();
  assert.deepEqual(sole.walletCalls, ['eth_requestAccounts']);
  assert.equal(sole.get('profile-address').textContent, wallet);
});

test('a slow holder check from the old wallet cannot replace the current account', async () => {
  const next = address('9');
  let finishOld;
  const ui = swapPage({accounts: [wallet], verify: sender => sender === wallet
    ? new Promise(resolve => { finishOld = resolve; })
    : Promise.resolve({sender})});
  await flush();
  ui.events.accountsChanged([next]);
  await flush();
  finishOld({sender: wallet});
  await flush();
  assert.deepEqual(ui.checks, [next]);
  assert.equal(ui.get('profile-address').textContent, next);
});
