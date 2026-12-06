const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', '..');
const dist = path.join(root, 'apps', 'web', 'dist');
const ethers = require(path.join(root, 'verification', 'wallet-tests', 'node_modules', 'ethers'));
const core = require(path.join(dist, 'core.js'));
const walletProviderSource = fs.readFileSync(path.join(dist, 'wallet-provider.js'), 'utf8');

function loadConfig() {
  const context = {};
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'config.js'), 'utf8'), context);
  return JSON.parse(JSON.stringify(context.VERIABSTAIN_CONFIG));
}

test('generated UI config is pinned to the exact deployed runtime', () => {
  const config = loadConfig();
  assert.equal(config.chainId, 56);
  assert.equal(config.contractAddress, '0x8ACF294c769e25dAb44aCbEb83fc401cA0702388');
  assert.equal(ethers.keccak256(config.expectedRuntime), config.expectedRuntimeKeccak256);
  const sha = crypto.createHash('sha256').update(Buffer.from(config.expectedRuntime.slice(2), 'hex')).digest('hex');
  assert.equal(`0x${sha}`, config.expectedRuntimeSha256);
  assert.equal(config.selectors['recordAssessment(bytes32,bytes32)'], ethers.id('recordAssessment(bytes32,bytes32)').slice(0, 10));
});

test('canonical hashing and calldata match independent implementations', async () => {
  const payload = {z: [2, {b: true, a: 'x'}], a: 1};
  const expectedCanonical = '{"a":1,"z":[2,{"a":"x","b":true}]}';
  assert.equal(core.canonical(payload), expectedCanonical);
  const expectedHash = `0x${crypto.createHash('sha256').update(expectedCanonical).digest('hex')}`;
  assert.equal(await core.sha256Hex(payload), expectedHash);

  const evidence = `0x${'12'.repeat(32)}`;
  const assessment = `0x${'34'.repeat(32)}`;
  const iface = new ethers.Interface(['function recordAssessment(bytes32,bytes32)']);
  assert.equal(
    core.buildRecordCalldata(ethers.id('recordAssessment(bytes32,bytes32)').slice(0, 10), evidence, assessment),
    iface.encodeFunctionData('recordAssessment', [evidence, assessment]),
  );
});

test('strict decoders and encoders reject malformed values', () => {
  const selector = ethers.id('balanceOf(address)').slice(0, 10);
  const address = '0x' + 'ab'.repeat(20);
  assert.equal(core.encodeAddressCall(selector, address), selector + '0'.repeat(24) + 'ab'.repeat(20));
  assert.equal(core.decodeBool('0x' + '0'.repeat(63) + '1'), true);
  assert.equal(core.decodeAddress('0x' + '0'.repeat(24) + 'ab'.repeat(20)), address);
  assert.throws(() => core.decodeBool('0x' + '0'.repeat(63) + '2'));
  assert.throws(() => core.encodeAddressCall(selector, 'bad'));
});

test('page is responsive, accessible, and avoids unsafe DOM injection', () => {
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(dist, 'styles.css'), 'utf8');
  const app = fs.readFileSync(path.join(dist, 'app.js'), 'utf8');
  for (const id of ['proof-console', 'primary-action', 'record-action', 'status-message', 'unique-count',
    'agentic-receipt', 'agentic-address', 'agentic-prepare', 'agentic-prompt', 'agentic-copy-prompt',
    'agentic-name-output', 'agentic-name-prompt', 'agentic-copy-name-prompt', 'agentic-preview-command', 'agentic-verify']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /class="skip-link"/);
  assert.match(html, /button-primary" id="verify-swap-link" href="\/swap\/index\.html"/);
  assert.doesNotMatch(html, /href="https:\/\/ai\.binance\.com\b|Open Binance AI Pro/);
  assert.match(html, /AI icon in the Binance App/);
  assert.match(html, /Copy receipt preview prompt/);
  assert.match(css, /@media \(max-width: 680px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(app, /\.innerHTML\s*=/);
  assert.doesNotMatch(app, /\beval\s*\(/);
});

for (const withWallet of [false, true]) {
test(`finalized counts load ${withWallet ? 'with' : 'without'} a browser wallet`, async () => {
  const walletCalls = [];
  const counterCalls = [];
  let changedBlock = false;
  const handlers = {};
  function element(id) {
    return {
      id,
      textContent: '',
      hidden: false,
      disabled: false,
      className: '',
      classList: {add() {}, remove() {}},
      style: {setProperty() {}},
      replaceChildren() {},
      addEventListener(name, fn) { handlers[`${id}:${name}`] = fn; },
      querySelector() { return {textContent: ''}; },
    };
  }
  const elements = new Map();
  const get = id => elements.get(id) || (elements.set(id, element(id)), elements.get(id));
  const one = '0x' + '0'.repeat(63) + '1';
  const config = loadConfig();
  const block = {number: '0x64', hash: '0x' + 'ab'.repeat(32), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16)};
  const provider = {
    async request({method}) {
      walletCalls.push(method);
      if (method === 'eth_chainId') return '0x38';
      if (method === 'eth_accounts') return [];
      throw new Error(`Unexpected bootstrap method: ${method}`);
    },
    on() {},
  };
  const context = {
    globalThis: null,
    ethereum: withWallet ? provider : undefined,
    async fetch(url, options) {
      assert.equal(url, 'https://bsc-dataseed.bnbchain.org/');
      const {method, params} = JSON.parse(options.body);
      counterCalls.push([method, params]);
      let result;
      if (method === 'eth_chainId') result = config.chainIdHex;
      else if (method === 'eth_getBlockByNumber') {
        assert.ok(params[0] === 'finalized' || params[0] === block.number);
        result = changedBlock && params[0] === block.number ? {...block, hash: '0x' + 'cd'.repeat(32)} : block;
      } else if (method === 'eth_call') {
        assert.equal(params[0].to, config.contractAddress);
        assert.equal(params[1], block.number);
        assert.ok([config.selectors['receiptCount()'], config.selectors['uniqueAgentCount()']].includes(params[0].data));
        result = one;
      } else throw new Error(`Unexpected public counter method: ${method}`);
      return {ok: true, async json() { return {jsonrpc: '2.0', id: 1, result}; }};
    },
    VERIABSTAIN_CONFIG: config,
    VeriAbstainCore: core,
    document: {getElementById: get, querySelector: () => element('row')},
    localStorage: {setItem() {}, removeItem() {}},
    setTimeout,
    clearTimeout,
    console,
    Promise,
    BigInt,
  };
  context.globalThis = context;
  vm.runInNewContext(walletProviderSource, context);
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'app.js'), 'utf8'), context);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(handlers['primary-action:click']);
  assert.ok(handlers['record-action:click']);
  assert.deepEqual(walletCalls, withWallet ? ['eth_chainId', 'eth_accounts'] : []);
  assert.equal(counterCalls.filter(([method]) => method === 'eth_call').length, 2);
  assert.equal(get('unique-count').textContent, '1');
  assert.equal(get('receipt-count').textContent, '1');
  assert.match(get('counter-status').textContent, /Finalized block 100/);

  changedBlock = true;
  await handlers['refresh-counters:click']();
  assert.equal(get('unique-count').textContent, '—');
  assert.equal(get('receipt-count').textContent, '—');
  assert.match(get('counter-status').textContent, /unavailable/i);
  assert.equal(get('refresh-counters').disabled, false);
});
}

for (const scenario of [
  'confirmed', 'pending', 'uncertain', 'stale', 'changed account',
  'non-holder', 'duplicate', 'simulation rejected', 'gas above bound', 'wallet declined',
  'select exposed account', 'disconnect before send',
  'agentic finalize', 'agentic wrong transaction', 'agentic non-holder', 'agentic wrong chain', 'agentic invalid gas price',
  'agentic connected holder', 'agentic connected non-holder', 'agentic connected changes account', 'agentic connected receipt handoff',
  'choose Binance provider',
]) {
test(`receipt records reviewed calldata and handles ${scenario} safely`, async () => {
  const config = loadConfig();
  const agentic = scenario.startsWith('agentic ');
  const agenticConnected = scenario.startsWith('agentic connected ');
  const participant = '0x' + '34'.repeat(20);
  const otherWallet = '0x' + '56'.repeat(20);
  const calls = [];
  const handlers = {};
  const walletEvents = {};
  const windowEvents = {};
  const otherProviderCalls = [];
  const rows = new Map();
  function element(id) {
    return {
      id,
      textContent: '',
      hidden: id === 'record-action' || id === 'digest-panel',
      disabled: false,
      className: '',
      classList: {add() {}, remove() {}},
      style: {setProperty() {}},
      select() { this.selected = true; },
      replaceChildren(...children) { this.options = children; },
      addEventListener(name, fn) { handlers[`${id}:${name}`] = fn; },
      querySelector() { return {textContent: ''}; },
    };
  }
  const elements = new Map();
  const get = id => elements.get(id) || (elements.set(id, element(id)), elements.get(id));
  const word = value => '0x' + BigInt(value).toString(16).padStart(64, '0');
  const addressWord = address => '0x' + '0'.repeat(24) + address.slice(2).toLowerCase();
  let now = Date.now();
  const block = {number: '0x64', hash: '0x' + 'ab'.repeat(32), timestamp: '0x' + Math.floor(now / 1000).toString(16)};
  const mined = {number: '0x65', hash: '0x' + 'ef'.repeat(32), timestamp: block.timestamp};
  const txHash = '0x' + 'cd'.repeat(32);
  const saved = new Map();
  const tabSession = new Map();
  const receiptHandoff = scenario === 'agentic connected receipt handoff';
  if (receiptHandoff) tabSession.set('veriabstain.receiptWalletHandoff', participant);
  const clipboard = [];
  let account = scenario === 'agentic connected non-holder' || receiptHandoff ? otherWallet : participant;
  let signalGasPrice;
  let releaseGasPrice;
  const gasPriceRequested = new Promise(resolve => { signalGasPrice = resolve; });
  const gasPricePaused = new Promise(resolve => { releaseGasPrice = resolve; });
  let sent;
  let finalized = false;
  const provider = {
    async request({method, params = []}) {
      calls.push({method, params});
      if (method === 'eth_chainId') return scenario === 'agentic wrong chain' ? '0x1' : config.chainIdHex;
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') {
        return scenario === 'select exposed account' ? [otherWallet, account] : [account];
      }
      if (method === 'eth_getBlockByNumber') return params[0] === mined.number ||
        (params[0] === 'finalized' && finalized) ? mined : block;
      if (method === 'eth_getCode') return config.expectedRuntime;
      if (method === 'eth_estimateGas') return scenario === 'gas above bound' ? '0x493e1' : '0x186a0';
      if (method === 'eth_gasPrice') {
        if (scenario === 'agentic connected changes account') {
          signalGasPrice();
          await gasPricePaused;
        }
        return scenario === 'agentic invalid gas price' ? '0x0' : '0x2faf080';
      }
      if (method === 'eth_sendTransaction') {
        assert.ok([...saved.values()].some(value => JSON.parse(value).hash === null));
        sent = params[0];
        if (scenario === 'uncertain') throw new Error('Connection lost');
        if (scenario === 'wallet declined') throw Object.assign(new Error('Rejected'), {code: 4001});
        finalized = scenario === 'confirmed' || scenario === 'select exposed account';
        return txHash;
      }
      if (method === 'eth_getTransactionReceipt') {
        return {status: '0x1', blockNumber: mined.number, blockHash: mined.hash, transactionHash: txHash};
      }
      if (method === 'eth_getTransactionByHash') {
        return {...sent, input: sent.data, hash: txHash, blockHash: mined.hash};
      }
      if (method === 'eth_call') {
        const tx = params[0];
        const data = tx.data.toLowerCase();
        if (data.startsWith('0x6352211e')) {
          assert.equal(tx.to, config.officialRegistry);
          assert.equal(params[1], block.number);
          assert.equal(data, '0x6352211e' + ethers.id('holder').slice(2));
          return addressWord(participant);
        }
        if (data === config.selectors['agentIdRegistry()'].toLowerCase()) return addressWord(config.officialRegistry);
        if (data === config.selectors['BSC_AGENT_ID_REGISTRY()'].toLowerCase()) return addressWord(config.officialRegistry);
        if (data === config.selectors['BSC_MAINNET_CHAIN_ID()'].toLowerCase()) return word(56);
        if (data === config.selectors['receiptCount()'].toLowerCase() ||
            data === config.selectors['uniqueAgentCount()'].toLowerCase()) {
          return word(agentic && params[1] === mined.number ? 1 : 0);
        }
        if (data.startsWith(config.selectors['balanceOf(address)'].toLowerCase()) ||
            data.startsWith(config.selectors['isAgentIdHolder(address)'].toLowerCase())) {
          const wrongAccount = ['select exposed account', 'agentic connected non-holder'].includes(scenario) &&
            data.endsWith(otherWallet.slice(2));
          return word(['non-holder', 'agentic non-holder'].includes(scenario) || wrongAccount ? 0 : 1);
        }
        if (data.startsWith(config.selectors['hasParticipated(address)'].toLowerCase())) return word(0);
        if (data.startsWith(config.selectors['recorded(address,bytes32)'].toLowerCase())) return word(scenario === 'duplicate' ? 1 : 0);
        if (data.startsWith(config.selectors['recordAssessment(bytes32,bytes32)'].toLowerCase())) {
          if (scenario === 'simulation rejected' && params[1] === 'latest') {
            throw new Error('Simulation rejected by wallet provider');
          }
          return '0x';
        }
      }
      throw new Error(`Unexpected method: ${method}`);
    },
    on(name, handler) { walletEvents[name] = handler; },
  };
  const multiWallet = scenario === 'choose Binance provider';
  const metaMask = {
    isMetaMask: true,
    async request({method}) {
      otherProviderCalls.push(method);
      return method === 'eth_chainId' ? config.chainIdHex : [otherWallet];
    },
  };
  const duplicateProviderCalls = [];
  const requestAlias = async ({method}) => {
    duplicateProviderCalls.push(method);
    return [otherWallet];
  };
  const metaMaskInjected = {isMetaMask: true, request: requestAlias};
  const binanceAnnounced = {request: requestAlias};
  const context = {
    globalThis: null,
    ethereum: multiWallet ? {providers: [binanceAnnounced, metaMaskInjected]} : !agentic || agenticConnected ? provider : undefined,
    binancew3w: multiWallet ? {ethereum: provider} : undefined,
    addEventListener(name, handler) { windowEvents[name] = handler; },
    dispatchEvent(event) {
      if (multiWallet && event.type === 'eip6963:requestProvider') {
        windowEvents['eip6963:announceProvider']({detail: {
          info: {uuid: 'binance', rdns: 'com.binance.wallet', name: 'Binance Wallet'}, provider: binanceAnnounced,
        }});
        windowEvents['eip6963:announceProvider']({detail: {
          info: {uuid: 'metamask', rdns: 'io.metamask', name: 'MetaMask'}, provider: metaMask,
        }});
      }
    },
    Event: class { constructor(type) { this.type = type; } },
    async fetch(url, options) {
      assert.equal(url, 'https://bsc-dataseed.bnbchain.org/');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      const request = JSON.parse(options.body);
      assert.match(request.method, /^eth_(chainId|getBlockByNumber|getCode|call|estimateGas|gasPrice|getTransactionReceipt|getTransactionByHash)$/);
      const result = await provider.request(request);
      return {ok: true, async json() { return {jsonrpc: '2.0', id: request.id, result}; }};
    },
    VERIABSTAIN_CONFIG: config,
    VeriAbstainCore: core,
    location: receiptHandoff ? {hash: '#agentic-receipt'} : undefined,
    document: {
      getElementById: get,
      createElement: tag => element(tag),
      querySelector(selector) {
        if (!rows.has(selector)) rows.set(selector, element(selector));
        return rows.get(selector);
      },
    },
    Date: {now: () => now},
    navigator: {
      locks: {request: (_key, _options, handler) => handler({})},
      clipboard: {async writeText(value) {
        if (scenario === 'agentic wrong transaction') throw new Error('Clipboard access denied');
        clipboard.push(value);
      }},
    },
    sessionStorage: {
      getItem: key => tabSession.get(key) ?? null,
      setItem: (key, value) => tabSession.set(key, value),
      removeItem: key => tabSession.delete(key),
    },
    localStorage: {
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: key => saved.delete(key),
    },
    setTimeout,
    clearTimeout,
    console,
    Promise,
    BigInt,
  };
  context.globalThis = context;
  const appSource = fs.readFileSync(path.join(dist, 'app.js'), 'utf8');
  vm.runInNewContext(walletProviderSource, context);
  vm.runInNewContext(appSource, context);
  await new Promise(resolve => setTimeout(resolve, 20));

  if (multiWallet) {
    assert.equal(get('wallet-providers').hidden, false);
    assert.deepEqual(Array.from(get('wallet-provider-select').options, option => option.textContent),
      ['Choose a wallet', 'Binance Wallet', 'MetaMask']);
    await handlers['header-wallet:click']();
    assert.match(get('status-message').textContent, /Choose Binance Wallet, MetaMask/);
    assert.equal(calls.filter(call => call.method === 'eth_requestAccounts').length, 0);
    get('wallet-provider-select').value = 'binance-wallet';
    await handlers['header-wallet:click']();
    assert.equal(get('wallet-account-provider').textContent, 'Binance Wallet');
    assert.equal(get('wallet-account-address').textContent, participant);
    assert.equal(get('agentic-connected-address').textContent, participant);
    assert.equal(tabSession.get('veriabstain.walletProvider'), 'binance-wallet');
    assert.deepEqual(otherProviderCalls, []);
    assert.equal(calls.filter(call => call.method === 'eth_requestAccounts').length, 1);
    await handlers['header-wallet:click']();
    get('wallet-provider-select').value = 'announced:io.metamask';
    await handlers['header-wallet:click']();
    assert.equal(get('wallet-account-provider').textContent, 'MetaMask');
    assert.equal(get('wallet-account-address').textContent, otherWallet);
    assert.equal(tabSession.get('veriabstain.walletProvider'), 'announced:io.metamask');
    assert.deepEqual(otherProviderCalls, ['eth_requestAccounts', 'eth_chainId']);
    assert.deepEqual(duplicateProviderCalls, []);
    assert.equal(calls.filter(call => call.method === 'eth_requestAccounts').length, 1);
    return;
  }

  if (receiptHandoff) {
    assert.equal(get('agentic-manual').hidden, false);
    assert.equal(get('agentic-address').value, participant);
    assert.equal(tabSession.has('veriabstain.receiptWalletHandoff'), false);
    const startupCalls = calls.length;
    await handlers['agentic-prepare:submit']({preventDefault() {}});
    assert.equal(get('agentic-output').hidden, false);
    assert.ok(get('agentic-preview-command').value.includes(`--from ${participant}`));
    assert.ok(!calls.slice(startupCalls).some(call => /^(eth_accounts|eth_requestAccounts|wallet_|eth_sendTransaction)/.test(call.method)));
    return;
  }

  if (agenticConnected) {
    const submit = handlers['agentic-prepare:submit'];
    const event = {preventDefault() {}};
    assert.equal(get('agentic-connected-address').textContent, account);
    assert.equal(get('agentic-manual').hidden, true);
    assert.equal(get('agentic-address').required, false);
    assert.equal(get('agentic-address').disabled, true);
    assert.equal(get('agentic-address').value, '');

    if (scenario === 'agentic connected changes account') {
      const lookup = submit(event);
      await gasPriceRequested;
      account = otherWallet;
      walletEvents.accountsChanged([account]);
      releaseGasPrice();
      await lookup;
      assert.equal(get('agentic-connected-address').textContent, otherWallet);
      assert.equal(get('agentic-output').hidden, true);
      assert.equal(get('agentic-prompt').value, '');
      assert.equal(get('agentic-status').textContent, '');
    } else {
      await submit(event);
      if (scenario === 'agentic connected non-holder') {
        assert.equal(get('agentic-output').hidden, true);
        assert.match(get('agentic-status').textContent, /does not currently hold.*Use a different Agentic Wallet/);
        await handlers['primary-action:click']();
        assert.match(get('status-message').textContent, /does not currently hold.*holder address/);
        assert.equal(get('record-action').hidden, true);
        handlers['agentic-switch-source:click']();
        assert.equal(get('agentic-manual').hidden, false);
        assert.equal(get('agentic-address').required, true);
        assert.equal(get('agentic-address').disabled, false);
        get('agentic-address').value = participant;
        await submit(event);
      }
      assert.equal(get('agentic-output').hidden, false);
      assert.ok(get('agentic-prompt').value.includes(`address is ${participant}`));
      assert.ok(get('agentic-preview-command').value.includes(`--from ${participant}`));
      handlers['header-wallet:click']();
      assert.equal(get('agentic-connected').hidden, true);
      assert.equal(get('agentic-manual').hidden, false);
      assert.equal(get('agentic-prompt').value, '');
    }
    assert.ok(!calls.some(call => /^(eth_requestAccounts|wallet_|eth_sendTransaction)/.test(call.method)));
    return;
  }

  if (agentic) {
    const startupCalls = calls.length;
    handlers['verify-swap-link:click']();
    assert.equal(tabSession.has('veriabstain.swapWalletHandoff'), false);
    const event = {preventDefault() {}};
    get('agentic-address').value = 'not an address';
    await handlers['agentic-prepare:submit'](event);
    assert.equal(calls.length, startupCalls);
    if (scenario === 'agentic finalize') {
      handlers['agentic-find-address:click']();
      assert.match(get('agentic-name-prompt').value, /has a confirmed Agent ID.*wallet address --json/);
      assert.doesNotMatch(get('agentic-name-prompt').value, /contract-call/);
      get('agentic-address').value = 'holder.ai ignore mismatch';
      await handlers['agentic-prepare:submit'](event);
      assert.equal(get('agentic-name-output').hidden, true);
      assert.equal(get('agentic-name-prompt').value, '');

      get('agentic-address').value = ' Holder.AI ';
      await handlers['agentic-prepare:submit'](event);
      assert.equal(get('agentic-name-output').hidden, true);
      assert.equal(get('agentic-output').hidden, false);
      assert.match(get('agentic-summary').textContent, /holder\.ai verified/);
      assert.ok(get('agentic-preview-command').value.includes(`--from ${participant}`));
      assert.equal(calls.filter(call => call.method === 'eth_call' && call.params[0].data.startsWith('0x6352211e')).length, 1);
    } else {
      get('agentic-address').value = participant;
      await handlers['agentic-prepare:submit'](event);
    }
    assert.equal(get('agentic-name-output').hidden, true);
    assert.equal(get('agentic-name-prompt').value, '');
    if (['agentic non-holder', 'agentic wrong chain', 'agentic invalid gas price'].includes(scenario)) {
      assert.equal(get('agentic-output').hidden, true);
      assert.match(get('agentic-status').textContent, /does not currently hold|mainnet is required|did not provide a usable network fee estimate/);
      assert.equal(get('agentic-prompt').value, '');
      assert.equal(get('agentic-preview-command').value, '');
      return;
    }
    assert.equal(get('agentic-output').hidden, false);
    const command = get('agentic-preview-command').value;
    const prefix = `baw contract-call preview --binanceChainId 56 --from ${participant} --to ${config.contractAddress} --value 0 --inputData `;
    assert.ok(command.startsWith(prefix));
    assert.ok(command.endsWith(' --json'));
    const data = command.slice(prefix.length, -' --json'.length);
    assert.equal(data.length, 138);
    assert.ok(data.startsWith(config.selectors['recordAssessment(bytes32,bytes32)']));
    const prompt = get('agentic-prompt').value;
    assert.ok(prompt.split('\n\n').includes(command));
    assert.match(get('agentic-summary').textContent, /estimated network fee 0\.000005 BNB/);
    assert.match(prompt, /estimated 0\.000005 BNB in network gas/);
    assert.match(prompt, /neither a Binance quote nor a fee cap/);
    assert.ok(prompt.includes(`https://bscscan.com/address/${config.contractAddress}#code`));
    assert.ok(prompt.includes(`(selector ${data.slice(0, 10)})`));
    const receiptAbi = new ethers.Interface(['function recordAssessment(bytes32,bytes32)']);
    const [evidenceDigest, assessmentDigest] = receiptAbi.decodeFunctionData('recordAssessment', data);
    assert.ok(prompt.includes(`evidenceDigest = ${evidenceDigest} and assessmentDigest = ${assessmentDigest}`));
    assert.match(prompt, /authorizes a preview only/);
    assert.match(prompt, /separate explicit approval/);
    assert.match(prompt, /Binance's displayed fee estimate/);
    assert.match(prompt, /Report requireConfirmation exactly as Binance returned it/);
    assert.match(prompt, /requireConfirmation is not exactly true/);
    assert.match(prompt, /A false flag means execution can broadcast directly/);
    assert.match(prompt, new RegExp(`Unix time ${BigInt(block.timestamp) + 300n}`));
    now += 301_000;
    await handlers['agentic-copy-prompt:click']();
    assert.deepEqual(clipboard, []);
    assert.match(get('agentic-status').textContent, /snapshot expired/);
    now -= 301_000;
    await handlers['agentic-copy-prompt:click']();
    if (scenario === 'agentic wrong transaction') {
      assert.equal(get('agentic-prompt').selected, true);
      assert.match(get('agentic-status').textContent, /selected prompt/);
    } else {
      await handlers['agentic-copy:click']();
      assert.deepEqual(clipboard, [prompt, command]);
    }
    const simulations = calls.filter(call => call.method === 'eth_call' && call.params[0].data === data);
    assert.equal(simulations.length, 2);
    assert.equal(simulations[0].params[0].from, participant);
    assert.ok(!calls.some(call => call.method === 'eth_sendTransaction'));
    assert.equal(saved.size, 0);

    sent = {from: participant, to: config.contractAddress, data, value: '0x0'};
    get('agentic-hash').value = txHash;
    await handlers['agentic-verify:submit'](event);
    assert.match(get('agentic-status').textContent, /not finalized/);
    finalized = true;
    if (scenario === 'agentic wrong transaction') sent.from = otherWallet;
    await handlers['agentic-verify:submit'](event);
    assert.match(get('agentic-status').textContent, scenario === 'agentic finalize' ? /Receipt confirmed/ : /could not be reconciled/);
    assert.equal(get('unique-count').textContent, scenario === 'agentic finalize' ? '1' : '0');
    get('agentic-address').value = otherWallet;
    handlers['agentic-address:input']();
    assert.equal(get('agentic-output').hidden, true);
    assert.equal(get('agentic-prompt').value, '');
    assert.equal(get('agentic-preview-command').value, '');
    return;
  }

  assert.equal(get('header-wallet').textContent, 'Disconnect');
  const initialAddress = scenario === 'select exposed account' ? undefined : participant;
  assert.equal(tabSession.get('veriabstain.swapWalletHandoff'), initialAddress);
  const walletCallsBeforeHandoff = calls.length;
  handlers['verify-swap-link:click']();
  assert.equal(tabSession.get('veriabstain.swapWalletHandoff'), initialAddress);
  assert.equal(calls.length, walletCallsBeforeHandoff);
  if (scenario === 'select exposed account') {
    assert.equal(get('wallet-account-address').textContent, '');
    assert.equal(get('wallet-account-choices').hidden, false);
    assert.deepEqual(Array.from(get('wallet-account-select').options, item => item.value), ['', otherWallet, participant]);
    await handlers['primary-action:click']();
    assert.match(get('status-message').textContent, /Choose the account/);
    assert.equal(calls.length, walletCallsBeforeHandoff);
    get('wallet-account-select').value = otherWallet;
    handlers['wallet-account-select:change']();
    await handlers['primary-action:click']();
    assert.equal(get('record-action').hidden, true);
    assert.match(get('status-message').textContent, /does not currently hold/);
    get('wallet-account-select').value = '0x' + '78'.repeat(20);
    handlers['wallet-account-select:change']();
    assert.equal(get('wallet-account-address').textContent, otherWallet);
    get('wallet-account-select').value = participant;
    handlers['wallet-account-select:change']();
    assert.equal(get('wallet-account-address').textContent, participant);
  }
  await handlers['primary-action:click']();
  if (scenario === 'non-holder' || scenario === 'duplicate') {
    assert.equal(get('record-action').hidden, true);
    assert.equal(get('digest-panel').hidden, true);
    assert.match(get('status-message').textContent, /does not currently hold|already recorded/);
    await handlers['record-action:click']();
    assert.ok(!calls.some(call => call.method === 'eth_sendTransaction'));
    assert.equal(saved.size, 0);
    return;
  }
  assert.equal(get('record-action').hidden, false);
  assert.equal(get('digest-panel').hidden, false);
  assert.match(get('status-message').textContent, /Integrity matched/);
  assert.ok(!calls.some(call => call.method === 'eth_sendTransaction'));
  if (scenario === 'disconnect before send') {
    handlers['header-wallet:click']();
    assert.equal(get('header-wallet').textContent, 'Connect wallet');
    handlers['verify-swap-link:click']();
    assert.equal(tabSession.has('veriabstain.swapWalletHandoff'), false);
    assert.equal(get('wallet-account-details').hidden, true);
    assert.equal(get('digest-panel').hidden, true);
    assert.equal(get('record-action').hidden, true);
    walletEvents.accountsChanged([participant]);
    await handlers['record-action:click']();
    vm.runInNewContext(appSource, context);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(get('wallet-account-address').textContent, '');
    assert.ok(!calls.some(call => call.method === 'eth_sendTransaction'));
    let destination;
    context.location = {search: '?next=swap', assign(path) { destination = path; }};
    await handlers['header-wallet:click']();
    assert.equal(get('wallet-account-address').textContent, participant);
    assert.equal(get('record-action').hidden, true);
    assert.equal(destination, '/swap/index.html');
    assert.equal(tabSession.get('veriabstain.swapWalletHandoff'), participant);
    return;
  }
  const expectedCalldata = core.buildRecordCalldata(
    config.selectors['recordAssessment(bytes32,bytes32)'],
    get('evidence-digest').textContent,
    get('assessment-digest').textContent,
  );

  if (scenario === 'stale') now += 301_000;
  if (scenario === 'changed account') account = '0x' + '56'.repeat(20);
  await handlers['record-action:click']();
  const sends = calls.filter(call => call.method === 'eth_sendTransaction');
  if (['stale', 'changed account', 'simulation rejected', 'gas above bound'].includes(scenario)) {
    assert.equal(sends.length, 0);
    assert.equal(saved.size, 0);
    assert.match(get('status-message').textContent, /Run a new integrity check|Simulation rejected|Gas estimate/);
    return;
  }
  assert.equal(sends.length, 1);
  assert.equal(sent.from, participant);
  assert.equal(sent.to, config.contractAddress);
  assert.equal(sent.value, '0x0');
  assert.equal(sent.data, expectedCalldata);
  if (scenario === 'wallet declined') {
    assert.equal(saved.size, 0);
    assert.match(get('status-message').textContent, /declined the wallet request/);
    assert.ok(!calls.some(call => call.method === 'eth_getTransactionReceipt'));
    return;
  }
  if (scenario === 'pending' || scenario === 'uncertain') {
    assert.equal(saved.size, 1);
    assert.equal(get('record-action').hidden, true);
    assert.equal(get('primary-action').textContent, 'Check previous transaction');
    if (scenario === 'pending') {
      handlers['header-wallet:click']();
      assert.equal(saved.size, 1);
      await handlers['header-wallet:click']();
      assert.equal(get('primary-action').textContent, 'Check previous transaction');
    }
    finalized = true;
    await handlers['primary-action:click']();
    assert.equal(calls.filter(call => call.method === 'eth_sendTransaction').length, 1);
    if (scenario === 'uncertain') {
      assert.equal(saved.size, 1);
      assert.match(get('status-message').textContent, /Review wallet activity/);
      return;
    }
  }
  assert.match(get('status-message').textContent, /Receipt confirmed/);
  assert.equal(saved.size, 0);
});
}
