(function () {
  'use strict';

  const cfg = globalThis.VERIABSTAIN_CONFIG;
  const core = globalThis.VeriAbstainCore;
  let provider = null;
  let providerLabel = '';
  let walletChoices = [];
  const watchedProviders = new WeakSet();
  const publicRpcUrl = 'https://bsc-dataseed.bnbchain.org/';
  const publicRpcMethods = new Set([
    'eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call',
    'eth_estimateGas', 'eth_gasPrice', 'eth_getTransactionReceipt', 'eth_getTransactionByHash',
  ]);
  const pendingKey = 'veriabstain.pendingReceipt';
  const disconnectKey = 'veriabstain.walletDisconnected';
  const swapWalletKey = 'veriabstain.swapWalletHandoff';
  const receiptWalletKey = 'veriabstain.receiptWalletHandoff';
  const maxSnapshotAge = 300;
  const maxGasEstimate = 300_000n;
  const weiPerBnb = 10n ** 18n;
  const addressPattern = /^0x[0-9a-f]{40}$/i;
  const hashPattern = /^0x[0-9a-f]{64}$/i;
  const quantityPattern = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
  const $ = id => document.getElementById(id);
  const state = {account: null, accounts: [], chainId: null, plan: null, busy: false, disconnected: false};
  let agenticPlan = null;
  let agenticBusy = false;
  let agenticConnected = null;
  let agenticUseManual = false;
  let agenticRevision = 0;
  let counterRead = 0;

  const elements = {
    headerWallet: $('header-wallet'),
    walletProviders: $('wallet-providers'),
    walletProviderSelect: $('wallet-provider-select'),
    primary: $('primary-action'),
    record: $('record-action'),
    message: $('status-message'),
    dot: $('connection-dot'),
    connection: $('connection-label'),
    accountDetails: $('wallet-account-details'),
    accountAddress: $('wallet-account-address'),
    accountProvider: $('wallet-account-provider'),
    accountChoices: $('wallet-account-choices'),
    accountSelect: $('wallet-account-select'),
    session: $('session-id'),
    unique: $('unique-count'),
    receipts: $('receipt-count'),
    progress: $('progress-orb'),
    counterStatus: $('counter-status'),
    refreshCounters: $('refresh-counters'),
    digestPanel: $('digest-panel'),
    evidence: $('evidence-digest'),
    assessment: $('assessment-digest'),
    block: $('audit-block'),
    agenticForm: $('agentic-prepare'),
    agenticConnected: $('agentic-connected'),
    agenticConnectedLabel: $('agentic-connected-label'),
    agenticConnectedAddress: $('agentic-connected-address'),
    agenticManual: $('agentic-manual'),
    agenticSwitchSource: $('agentic-switch-source'),
    agenticFindAddress: $('agentic-find-address'),
    agenticAddress: $('agentic-address'),
    agenticPrepare: $('agentic-prepare-button'),
    agenticNameOutput: $('agentic-name-output'),
    agenticNamePrompt: $('agentic-name-prompt'),
    agenticCopyNamePrompt: $('agentic-copy-name-prompt'),
    agenticOutput: $('agentic-output'),
    agenticSummary: $('agentic-summary'),
    agenticPrompt: $('agentic-prompt'),
    agenticCopyPrompt: $('agentic-copy-prompt'),
    agenticCommand: $('agentic-preview-command'),
    agenticCopy: $('agentic-copy'),
    agenticVerifyForm: $('agentic-verify'),
    agenticHash: $('agentic-hash'),
    agenticVerify: $('agentic-verify-button'),
    agenticStatus: $('agentic-status'),
  };
  const {discover, exposedAddresses, selectedAddress} = globalThis.VeriAbstainWalletProvider;
  const wallets = discover(renderWalletChoices);

  function setMessage(text, kind = '') {
    elements.message.textContent = text;
    elements.message.className = `notice${kind ? ` ${kind}` : ''}`;
  }

  function setCheck(name, status, label) {
    const row = document.querySelector(`[data-check="${name}"]`);
    row.classList.remove('pass', 'fail');
    if (status) row.classList.add(status);
    row.querySelector('.check-result').textContent = label;
  }

  function resetChecks() {
    ['runtime', 'registry', 'holder'].forEach(name => setCheck(name, '', 'Waiting'));
    elements.digestPanel.hidden = true;
    elements.record.hidden = true;
    state.plan = null;
  }

  function applyAccounts(accounts, preferred = state.account) {
    state.accounts = exposedAddresses(accounts);
    state.account = selectedAddress(state.accounts, preferred);
    const options = state.accounts.map(account => {
      const option = document.createElement('option');
      option.value = account;
      option.textContent = core.shorten(account, 10, 6);
      return option;
    });
    if (options.length > 1) {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Choose an account';
      options.unshift(placeholder);
    }
    elements.accountSelect.replaceChildren(...options);
    handOffSwapWallet();
    resetChecks();
  }

  function rememberDisconnect(disconnected) {
    state.disconnected = disconnected;
    try {
      if (disconnected) globalThis.sessionStorage?.setItem(disconnectKey, '1');
      else globalThis.sessionStorage?.removeItem(disconnectKey);
    } catch {
      // The current page can still disconnect if session storage is unavailable.
    }
  }

  function handOffSwapWallet() {
    try {
      if (!state.disconnected && state.account) {
        globalThis.sessionStorage?.setItem(swapWalletKey, state.account);
      } else {
        globalThis.sessionStorage?.removeItem(swapWalletKey);
      }
    } catch {
      // Verify Swap can also read an already exposed account.
    }
  }

  async function rpc(method, params = []) {
    if (!provider?.request) throw new Error('A compatible browser wallet is required');
    return provider.request({method, params});
  }

  async function publicRead(method, params = []) {
    if (!publicRpcMethods.has(method)) throw new Error('Only read-only chain requests are supported.');
    const response = await fetch(publicRpcUrl, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: {'Content-Type': 'application/json'},
      signal: globalThis.AbortSignal?.timeout?.(12_000),
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
    });
    if (!response.ok) throw new Error('BNB Chain RPC is unavailable. Try again later.');
    const reply = await response.json();
    if (reply?.jsonrpc !== '2.0' || reply.id !== 1 || reply.error || !Object.hasOwn(reply, 'result')) {
      throw new Error('BNB Chain could not complete the read or simulation.');
    }
    return reply.result;
  }

  async function ethCall(to, data, blockTag = 'latest', from, request = rpc) {
    const transaction = {to, data};
    if (from) transaction.from = from;
    return request('eth_call', [transaction, blockTag]);
  }

  function readPending() {
    const raw = localStorage.getItem(pendingKey);
    return raw === null ? null : JSON.parse(raw) || {};
  }

  function hasPending() {
    try {
      return readPending() !== null;
    } catch {
      return true;
    }
  }

  function checkFreshBlock(block) {
    if (!quantityPattern.test(block?.number) || !hashPattern.test(block?.hash) ||
        !quantityPattern.test(block?.timestamp)) throw new Error('Finalized block unavailable.');
    const age = Math.floor(Date.now() / 1000) - Number(BigInt(block.timestamp));
    if (age < -30 || age > maxSnapshotAge) {
      throw new Error('The finalized snapshot is stale. Run a new integrity check.');
    }
  }

  async function checkWallet(account) {
    const [accounts, chainId] = await Promise.all([rpc('eth_accounts'), rpc('eth_chainId')]);
    if (chainId !== cfg.chainIdHex || state.account !== account || !exposedAddresses(accounts).includes(account)) {
      throw new Error('Wallet account or network changed. Run a new integrity check.');
    }
  }

  async function checkCanonical(block, request = rpc) {
    const current = await request('eth_getBlockByNumber', [block.number, false]);
    if (current?.number !== block.number || current?.hash?.toLowerCase() !== block.hash.toLowerCase()) {
      throw new Error('The snapshot changed. Run a new integrity check.');
    }
  }

  async function readCounters() {
    const read = ++counterRead;
    elements.refreshCounters.disabled = true;
    elements.counterStatus.textContent = 'Reading finalized counts…';
    try {
      const [chainId, block] = await Promise.all([
        publicRead('eth_chainId'),
        publicRead('eth_getBlockByNumber', ['finalized', false]),
      ]);
      if (chainId !== cfg.chainIdHex) throw new Error('Unexpected counter network');
      checkFreshBlock(block);
      const [receipts, unique] = await Promise.all([
        ethCall(cfg.contractAddress, cfg.selectors['receiptCount()'], block.number, undefined, publicRead),
        ethCall(cfg.contractAddress, cfg.selectors['uniqueAgentCount()'], block.number, undefined, publicRead),
      ]);
      await checkCanonical(block, publicRead);
      checkFreshBlock(block);
      const receiptCount = core.decodeUint(receipts);
      const uniqueCount = core.decodeUint(unique);
      if (uniqueCount > receiptCount) throw new Error('Malformed counters');
      if (read !== counterRead) return;
      elements.receipts.textContent = receiptCount.toString();
      elements.unique.textContent = uniqueCount.toString();
      const progress = Math.min(Number(uniqueCount), cfg.targetUniqueAgents) / cfg.targetUniqueAgents * 360;
      elements.progress.style.setProperty('--progress', `${progress}deg`);
      elements.counterStatus.textContent = `Finalized block ${BigInt(block.number).toLocaleString()}`;
    } catch {
      if (read !== counterRead) return;
      elements.receipts.textContent = '—';
      elements.unique.textContent = '—';
      elements.progress.style.setProperty('--progress', '0deg');
      elements.counterStatus.textContent = 'Finalized counts unavailable.';
    } finally {
      if (read === counterRead) elements.refreshCounters.disabled = false;
    }
  }

  function renderWalletChoices(choices) {
    const selected = elements.walletProviderSelect.value;
    walletChoices = choices;
    if (choices.length > 1) {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Choose a wallet';
      const options = choices.map(choice => {
        const option = document.createElement('option');
        option.value = choice.key;
        option.textContent = choice.label;
        return option;
      });
      elements.walletProviderSelect.replaceChildren(placeholder, ...options);
      elements.walletProviderSelect.value = choices.find(choice => choice.key === selected)?.key ?? wallets.selected(choices)?.key ?? '';
    }
    renderConnection();
  }

  function renderConnection() {
    const connected = Boolean(state.account);
    const hasAccounts = state.accounts.length > 0;
    const correctChain = state.chainId === cfg.chainIdHex;
    elements.dot.className = `status-dot${connected && correctChain ? ' online' : connected ? ' warning' : ''}`;
    elements.connection.textContent = connected
      ? correctChain ? `${providerLabel} · ${core.shorten(state.account)}` : 'Wrong network'
      : hasAccounts ? 'Choose a wallet account' : 'Wallet disconnected';
    elements.headerWallet.textContent = hasAccounts ? 'Disconnect' : 'Connect wallet';
    elements.walletProviders.hidden = hasAccounts || walletChoices.length < 2;
    elements.walletProviderSelect.disabled = state.busy;
    elements.accountDetails.hidden = !hasAccounts;
    elements.accountAddress.textContent = state.account ?? '';
    elements.accountProvider.textContent = hasAccounts ? providerLabel : '';
    elements.accountChoices.hidden = state.accounts.length < 2;
    elements.accountSelect.value = state.account ?? '';
    elements.accountSelect.disabled = state.busy;
    elements.session.textContent = connected ? `SESSION ${state.account.slice(2, 8).toUpperCase()}` : 'SESSION —';
    elements.primary.textContent = walletChoices.length === 0
      ? 'Connect with a wallet browser'
      : !connected
        ? hasAccounts ? 'Choose a wallet account' : 'Connect wallet'
        : !correctChain
          ? 'Switch to BNB Chain'
          : hasPending() ? 'Check previous transaction' : 'Run integrity check';
    elements.primary.disabled = state.busy;
    elements.headerWallet.disabled = state.busy;
    if (agenticConnected !== state.account) {
      agenticConnected = state.account;
      agenticUseManual = false;
      elements.agenticAddress.value = '';
      resetAgenticPlan();
    }
    renderAgenticSource();
  }

  async function connect() {
    if (state.busy) return;
    renderWalletChoices(wallets.refresh());
    if (walletChoices.length === 0) {
      setMessage('Open this page in your wallet’s dApp browser or use a compatible wallet extension.', 'error');
      return;
    }
    const choice = walletChoices.find(item => item.key === elements.walletProviderSelect.value) ??
      (walletChoices.length === 1 ? walletChoices[0] : null);
    if (!choice) {
      elements.walletProviderSelect.focus?.();
      setMessage('Choose Binance Wallet, MetaMask, or another detected provider before connecting.');
      return;
    }
    try {
      state.busy = true;
      renderConnection();
      provider = choice.provider;
      providerLabel = choice.label;
      const accounts = await rpc('eth_requestAccounts');
      if (exposedAddresses(accounts).length === 0) throw new Error('Wallet did not expose an account');
      state.chainId = await rpc('eth_chainId').catch(() => null);
      rememberDisconnect(false);
      applyAccounts(accounts);
      wallets.remember(choice);
      watchWallet(provider);
      if (state.account && globalThis.location?.search === '?next=swap') {
        handOffSwapWallet();
        globalThis.location.assign('/swap/index.html');
        return;
      }
      if (!state.account) {
        setMessage('Choose the account that holds your Agent ID.');
      } else if (state.chainId !== cfg.chainIdHex) {
        setMessage('Switch to BNB Smart Chain mainnet to continue.');
      } else {
        setMessage('Wallet connected. Run the integrity check or prepare a receipt preview prompt.');
      }
    } catch (error) {
      setMessage(error?.code === 4001 ? 'Wallet connection was declined.' : `Could not read an address from ${choice.label}. Unlock it and confirm which account to share.`, 'error');
    } finally {
      state.busy = false;
      renderConnection();
    }
  }

  function toggleWallet() {
    if (state.busy) return;
    if (!state.accounts.length) return connect();
    rememberDisconnect(true);
    applyAccounts([]);
    renderConnection();
    setMessage('Disconnected from VeriAbstain. To switch accounts, select the Agent ID address in your wallet and reconnect.');
  }

  function selectAccount() {
    const account = elements.accountSelect.value;
    if (state.busy || state.disconnected || !state.accounts.includes(account)) return;
    state.account = account;
    handOffSwapWallet();
    resetChecks();
    renderConnection();
    setMessage('Wallet account selected. Run a new integrity check.');
  }

  async function switchNetwork() {
    try {
      state.busy = true;
      renderConnection();
      await rpc('wallet_switchEthereumChain', [{chainId: cfg.chainIdHex}]);
      state.chainId = await rpc('eth_chainId');
      resetChecks();
      setMessage(state.chainId === cfg.chainIdHex ? 'BNB Chain selected. Run the integrity check.' : 'BNB Chain was not selected.');
    } catch (error) {
      setMessage(error?.code === 4001 ? 'Network switch was declined.' : 'Could not switch network automatically. Select BNB Smart Chain in your wallet.', 'error');
    } finally {
      state.busy = false;
      renderConnection();
    }
  }

  async function inspectReceipt(account, request, reportCheck = () => {}, name = null) {
    if (await request('eth_chainId') !== cfg.chainIdHex) throw new Error('BNB Smart Chain mainnet is required.');
    const call = (to, data, blockTag, from) => ethCall(to, data, blockTag, from, request);
    const block = await request('eth_getBlockByNumber', ['finalized', false]);
    checkFreshBlock(block);
    if (name) account = await core.readAgentIdOwner(name, cfg.officialRegistry, block.number, request);
    const code = String(await request('eth_getCode', [cfg.contractAddress, block.number])).toLowerCase();
    const runtimeMatch = code === cfg.expectedRuntime;
    reportCheck('runtime', runtimeMatch ? 'pass' : 'fail', runtimeMatch ? 'Exact match' : 'Mismatch');
    if (!runtimeMatch) throw new Error('Deployed runtime does not match the reviewed build');

    const [registryRaw, constantRaw, chainRaw, balanceRaw, holderRaw, participatedRaw] = await Promise.all([
      call(cfg.contractAddress, cfg.selectors['agentIdRegistry()'], block.number),
      call(cfg.contractAddress, cfg.selectors['BSC_AGENT_ID_REGISTRY()'], block.number),
      call(cfg.contractAddress, cfg.selectors['BSC_MAINNET_CHAIN_ID()'], block.number),
      call(cfg.officialRegistry, core.encodeAddressCall(cfg.selectors['balanceOf(address)'], account), block.number),
      call(cfg.contractAddress, core.encodeAddressCall(cfg.selectors['isAgentIdHolder(address)'], account), block.number),
      call(cfg.contractAddress, core.encodeAddressCall(cfg.selectors['hasParticipated(address)'], account), block.number),
    ]);
    const registry = core.decodeAddress(registryRaw).toLowerCase();
    const registryConstant = core.decodeAddress(constantRaw).toLowerCase();
    const configuredChain = core.decodeUint(chainRaw);
    const registryMatch = registry === cfg.officialRegistry.toLowerCase() && registryConstant === registry && configuredChain === 56n;
    reportCheck('registry', registryMatch ? 'pass' : 'fail', registryMatch ? 'Official' : 'Mismatch');
    if (!registryMatch) throw new Error('Contract registry configuration does not match');

    const balance = core.decodeUint(balanceRaw);
    const holder = core.decodeBool(holderRaw);
    const hasParticipated = core.decodeBool(participatedRaw);
    if (holder !== (balance > 0n) || !holder) {
      await checkCanonical(block, request);
      checkFreshBlock(block);
      if (holder !== (balance > 0n)) {
        reportCheck('holder', 'fail', 'Inconsistent registry reads');
        throw new Error('The Agent ID registry and the receipt contract returned different eligibility results. Run a fresh check.');
      }
      reportCheck('holder', 'fail', 'No Agent ID at this address');
      throw Object.assign(new Error('This wallet address does not currently hold an Agent ID on BNB Chain.'), {code: 'NO_AGENT_ID'});
    }
    reportCheck('holder', 'pass', `${balance} Agent ID`);

    const evidencePayload = {
      schema_version: 1,
      domain: cfg.evidenceDomain,
      participant: account.toLowerCase(),
      subject: {
        chain_id: cfg.chainId,
        contract: cfg.contractAddress.toLowerCase(),
        expected_runtime_keccak256: cfg.expectedRuntimeKeccak256,
        official_agent_id_registry: cfg.officialRegistry.toLowerCase(),
      },
      observation: {
        block_number: Number(BigInt(block.number)),
        block_hash: block.hash.toLowerCase(),
        block_timestamp: Number(BigInt(block.timestamp)),
        assurance: 'RPC_FINALIZED_READ',
      },
      checks: {
        exact_runtime: true,
        official_registry_binding: true,
        current_agent_id_holder: true,
      },
    };
    const evidenceDigest = await core.sha256Hex(evidencePayload);
    const assessmentPayload = {
      schema_version: 1,
      domain: cfg.assessmentDomain,
      evidence_digest: evidenceDigest,
      result: 'INTEGRITY_MATCHED',
      current_use_allowed: false,
      execution_authorized: false,
      native_value_wei: 0,
    };
    const assessmentDigest = await core.sha256Hex(assessmentPayload);
    const duplicateRaw = await call(
      cfg.contractAddress,
      core.encodeAddressBytes32Call(cfg.selectors['recorded(address,bytes32)'], account, evidenceDigest),
      block.number,
    );
    if (core.decodeBool(duplicateRaw)) throw new Error('This finalized snapshot was already recorded by this wallet');
    const calldata = core.buildRecordCalldata(cfg.selectors['recordAssessment(bytes32,bytes32)'], evidenceDigest, assessmentDigest);
    if (await call(cfg.contractAddress, calldata, block.number, account) !== '0x') {
      throw new Error('Unexpected simulation response.');
    }
    await checkCanonical(block, request);
    return {account, block, calldata, evidenceDigest, assessmentDigest, hasParticipated};
  }

  async function runAudit() {
    if (!state.account || state.chainId !== cfg.chainIdHex) throw new Error('Connect on BNB Smart Chain first');
    const account = state.account;
    resetChecks();
    setMessage('Reading one finalized BNB Chain snapshot…');
    const {block, calldata, evidenceDigest, assessmentDigest, hasParticipated} =
      await inspectReceipt(account, rpc, (...result) => {
        if (state.account === account && state.chainId === cfg.chainIdHex) setCheck(...result);
      });
    await checkWallet(account);
    state.plan = {account, block, calldata};
    elements.evidence.textContent = evidenceDigest;
    elements.assessment.textContent = assessmentDigest;
    elements.block.textContent = `${Number(BigInt(block.number)).toLocaleString()} · ${core.shorten(block.hash, 10, 8)}`;
    elements.digestPanel.hidden = false;
    elements.record.hidden = false;
    setMessage(hasParticipated ? 'Integrity matched. This wallet has participated before; another receipt will not increase the unique-holder count.' : 'Integrity matched. Review and record your first Agent ID receipt.', 'success');
    return state.plan;
  }

  async function auditAction() {
    if (state.busy) return;
    if (!state.account) {
      if (!state.accounts.length) return connect();
      elements.accountSelect.focus?.();
      return setMessage('Choose the account that holds your Agent ID.');
    }
    if (state.chainId !== cfg.chainIdHex) return switchNetwork();
    const account = state.account;
    try {
      state.busy = true;
      renderConnection();
      if (hasPending()) {
        await withReceiptLock(async () => {
          const pending = readPending();
          if (pending) await reconcile(pending);
        });
      } else {
        await runAudit();
      }
    } catch (error) {
      if (state.account !== account || state.chainId !== cfg.chainIdHex) return;
      setMessage(error?.code === 'NO_AGENT_ID'
        ? `${error.message} Your claimed ID may be in your separate Agentic Wallet. Use its holder address in the prompt section.`
        : error?.message || 'Integrity check failed closed.', 'error');
    } finally {
      state.busy = false;
      renderConnection();
    }
  }

  async function withReceiptLock(action) {
    if (!globalThis.navigator?.locks?.request) {
      throw new Error('Open the console in a secure browser that supports Web Locks.');
    }
    return navigator.locks.request(pendingKey, {ifAvailable: true}, lock => {
      if (!lock) throw new Error('A receipt check or wallet request is already open in another tab.');
      return action();
    });
  }

  async function inspectRecordedTransaction(pending, request) {
    const [receipt, tx, finalized] = await Promise.all([
      request('eth_getTransactionReceipt', [pending.hash]),
      request('eth_getTransactionByHash', [pending.hash]),
      request('eth_getBlockByNumber', ['finalized', false]),
    ]);
    if (!receipt || !tx || !quantityPattern.test(finalized?.number) ||
        !quantityPattern.test(receipt.blockNumber) || BigInt(receipt.blockNumber) > BigInt(finalized.number)) {
      return null;
    }
    if (receipt.transactionHash?.toLowerCase() !== pending.hash.toLowerCase() ||
        tx.hash?.toLowerCase() !== pending.hash.toLowerCase() ||
        !hashPattern.test(receipt.blockHash) || tx.blockHash !== receipt.blockHash ||
        tx.from?.toLowerCase() !== pending.account.toLowerCase() ||
        tx.to?.toLowerCase() !== cfg.contractAddress.toLowerCase() ||
        tx.input?.toLowerCase() !== pending.calldata.toLowerCase() ||
        tx.value !== '0x0' || !['0x0', '0x1'].includes(receipt.status)) {
      throw new Error('The prior transaction could not be reconciled with your reviewed receipt.');
    }
    await checkCanonical({number: receipt.blockNumber, hash: receipt.blockHash}, request);
    return receipt;
  }

  async function reconcile(pending) {
    if (!hashPattern.test(pending.hash) || typeof pending.account !== 'string' ||
        typeof pending.calldata !== 'string') {
      throw new Error('The previous request could not be matched. Review wallet activity before retrying.');
    }
    await checkWallet(pending.account);
    const receipt = await inspectRecordedTransaction(pending, rpc);
    if (!receipt) {
      setMessage(`Waiting for finality. Check again shortly. Transaction ${pending.hash}`);
      return;
    }
    await checkWallet(pending.account);
    localStorage.removeItem(pendingKey);
    resetChecks();
    if (receipt.status === '0x0') {
      setMessage('The transaction reverted and is finalized. You can run a fresh check.', 'error');
      return;
    }
    setMessage(`Receipt confirmed in finalized block ${BigInt(receipt.blockNumber).toLocaleString()}.`, 'success');
    await readCounters();
  }

  async function recheckSimulation(plan, request) {
    const transaction = {from: plan.account, to: cfg.contractAddress, data: plan.calldata, value: '0x0'};
    if (await request('eth_call', [transaction, 'latest']) !== '0x') {
      throw new Error('The reviewed receipt could not be simulated.');
    }
    const estimate = await request('eth_estimateGas', [transaction]);
    if (!quantityPattern.test(estimate) || BigInt(estimate) === 0n || BigInt(estimate) > maxGasEstimate) {
      throw new Error('Gas estimate is outside the reviewed range.');
    }
    return {transaction, estimate: BigInt(estimate)};
  }

  function agenticStatus(message, kind = '') {
    elements.agenticStatus.textContent = message;
    elements.agenticStatus.className = `notice${kind ? ' ' + kind : ''}`;
  }

  function renderAgenticSource() {
    const useConnected = Boolean(agenticConnected) && !agenticUseManual;
    elements.agenticConnected.hidden = !useConnected;
    elements.agenticConnectedLabel.textContent = useConnected ? `Using ${providerLabel}` : '';
    elements.agenticConnectedAddress.textContent = useConnected ? agenticConnected : '';
    elements.agenticManual.hidden = useConnected;
    elements.agenticAddress.required = !useConnected;
    elements.agenticAddress.disabled = agenticBusy || useConnected;
    elements.agenticFindAddress.disabled = agenticBusy || useConnected;
    elements.agenticSwitchSource.hidden = !agenticConnected;
    elements.agenticSwitchSource.disabled = agenticBusy;
    elements.agenticSwitchSource.textContent = useConnected ? 'Use a different Agentic Wallet' : 'Use connected wallet';
  }

  function switchAgenticSource() {
    if (!agenticConnected || agenticBusy) return;
    agenticUseManual = !agenticUseManual;
    resetAgenticPlan();
    renderAgenticSource();
  }

  function setAgenticBusy(busy) {
    agenticBusy = busy;
    renderAgenticSource();
    elements.agenticPrepare.disabled = busy;
    elements.agenticVerify.disabled = busy;
    elements.agenticHash.disabled = busy;
    elements.agenticCopyPrompt.disabled = busy || !agenticPlan;
    elements.agenticCopy.disabled = busy || !agenticPlan;
  }

  function resetAgenticPlan() {
    ++agenticRevision;
    agenticPlan = null;
    elements.agenticNameOutput.hidden = true;
    elements.agenticNamePrompt.value = '';
    elements.agenticOutput.hidden = true;
    elements.agenticPrompt.value = '';
    elements.agenticCommand.value = '';
    elements.agenticHash.value = '';
    agenticStatus('');
  }

  function showAgenticAddressPrompt() {
    elements.agenticNamePrompt.value =
      'Read only. Use the official Binance Agentic Wallet tool in this signed-in session. Use baw wallet agent-id --json to check my claim. If it has a confirmed Agent ID, use baw wallet address --json and return its full public BNB Smart Chain address (chain 56). Stop if the claim or chain cannot be verified. Do not request a signature or transaction.';
    elements.agenticNameOutput.hidden = false;
    agenticStatus('Address prompt ready. Use it in Binance AI Pro to get your Agentic Wallet address.', 'success');
  }

  function formatAgenticPrompt(plan, command, feeBnb) {
    const expiresAt = BigInt(plan.block.timestamp) + BigInt(maxSnapshotAge);
    const signature = 'recordAssessment(bytes32,bytes32)';
    return [
      'Preview one VeriAbstain integrity receipt with the official Binance Agentic Wallet tool. This message authorizes a preview only.',
      `First confirm the signed-in BNB Smart Chain Agentic Wallet address is ${plan.account}, it holds Agent ID, and Developer Mode is active. If any check fails or the official tool is unavailable, stop.`,
      `Review the deployed contract source and ABI at https://bscscan.com/address/${cfg.contractAddress}#code. The expected call is ${signature} (selector ${cfg.selectors[signature]}). It checks the sender's Agent ID and emits an AssessmentRecorded event with two public digests. Verify this against the source and decoded calldata before any approval.`,
      `The expected ABI arguments are evidenceDigest = ${plan.evidenceDigest} and assessmentDigest = ${plan.assessmentDigest}. Native value is 0 wei. Network gas is the only expected asset cost. Use this exact preview command.`,
      command,
      `VeriAbstain estimated ${feeBnb} BNB in network gas from the exact call and the BNB Chain RPC gas price. Label this as an independent estimate. It is neither a Binance quote nor a fee cap.`,
      `The VeriAbstain snapshot expires at Unix time ${expiresAt} (seconds). Show me the sender, chain, target, calldata, native value, Binance's displayed fee estimate, simulation, risk findings, balance, allowance and authority changes, and Binance's requireConfirmation flag. Stop if required data is missing, fields differ, either the snapshot or Binance preview has expired, a warning is present, or assets change beyond gas.`,
      'Report requireConfirmation exactly as Binance returned it. This workflow requires a separate Binance App approval. If requireConfirmation is not exactly true, stop at preview and explain that the required App approval path is unavailable. A false flag means execution can broadcast directly.',
      'Wait for my separate explicit approval of this exact preview. Only then may you request confirmation in the Binance App for the same fresh preview. Do not sign a message, grant an approval, transfer assets, change settings, substitute another call or retry automatically.',
      'If submitted, return the public transaction hash so I can verify it in VeriAbstain. If the outcome is unknown, check wallet activity before considering another receipt.',
    ].join('\n\n');
  }

  async function prepareAgenticReceipt(event) {
    event.preventDefault();
    if (agenticBusy) return;
    resetAgenticPlan();
    const revision = agenticRevision;
    const connected = agenticUseManual ? null : agenticConnected;
    const input = connected ?? elements.agenticAddress.value.trim();
    const name = core.normalizeAgentIdName(input);
    if (!name && !addressPattern.test(input)) {
      return agenticStatus('Enter your Agent ID name, like name.ai, or your full public 0x address.', 'error');
    }
    setAgenticBusy(true);
    agenticStatus('Checking Agent ID eligibility and simulating the unsigned receipt…');
    try {
      if (connected && !exposedAddresses(await rpc('eth_accounts')).includes(connected)) {
        throw new Error('The wallet no longer shares this address. Reconnect before preparing a prompt.');
      }
      if (revision !== agenticRevision) return;
      const plan = await inspectReceipt(name ? null : input.toLowerCase(), publicRead, undefined, name);
      const {account} = plan;
      if (revision !== agenticRevision) return;
      const [{estimate}, gasPrice] = await Promise.all([
        recheckSimulation(plan, publicRead),
        publicRead('eth_gasPrice'),
      ]);
      if (typeof gasPrice !== 'string' || !quantityPattern.test(gasPrice) || gasPrice.length > 66 || BigInt(gasPrice) === 0n) {
        throw new Error('BNB Chain did not provide a usable network fee estimate.');
      }
      const feeWei = estimate * BigInt(gasPrice);
      const feeFraction = (feeWei % weiPerBnb).toString().padStart(18, '0');
      const feeBnb = `${feeWei / weiPerBnb}.${feeFraction}`.replace(/\.?0+$/, '');
      if (revision !== agenticRevision) return;
      if (connected && !exposedAddresses(await rpc('eth_accounts')).includes(account)) {
        throw new Error('The wallet no longer shares this address. Reconnect before preparing a prompt.');
      }
      if (revision !== agenticRevision) return;
      checkFreshBlock(plan.block);
      agenticPlan = plan;
      elements.agenticSummary.textContent =
        `${name ?? 'Agent ID'} verified at finalized block ${BigInt(plan.block.number).toLocaleString()}. ` +
        `${plan.hasParticipated ? 'This address already counts toward the unique-holder goal. ' : ''}` +
        `BNB Smart Chain • 0 BNB sent • estimated network fee ${feeBnb} BNB (BNB Chain RPC estimate)`;
      elements.agenticCommand.value =
        `baw contract-call preview --binanceChainId ${cfg.chainId} --from ${account} --to ${cfg.contractAddress} --value 0 --inputData ${plan.calldata} --json`;
      elements.agenticPrompt.value = formatAgenticPrompt(plan, elements.agenticCommand.value, feeBnb);
      elements.agenticOutput.hidden = false;
      agenticStatus('Receipt preview prompt ready. Paste it into your Binance AI Pro chat.', 'success');
    } catch (error) {
      if (revision !== agenticRevision) return;
      const help = error?.code === 'NO_AGENT_ID' && connected
        ? ' Choose “Use a different Agentic Wallet” if your Agent ID is held elsewhere.' : '';
      agenticStatus((error?.message || 'Could not prepare the receipt.') + help, 'error');
    } finally {
      setAgenticBusy(false);
    }
  }

  function restoreReceiptWallet() {
    if (globalThis.location?.hash !== '#agentic-receipt') return;
    try {
      const sender = globalThis.sessionStorage?.getItem(receiptWalletKey);
      globalThis.sessionStorage?.removeItem(receiptWalletKey);
      if (!addressPattern.test(sender)) return;
      agenticUseManual = true;
      resetAgenticPlan();
      elements.agenticAddress.value = sender.toLowerCase();
      renderAgenticSource();
    } catch {
      // The form still accepts a public address or name.
    }
  }

  async function copyAgenticText(field, label) {
    if (!field.value || agenticBusy) return;
    try {
      await navigator.clipboard.writeText(field.value);
      agenticStatus(`Copied the ${label}.`, 'success');
    } catch {
      field.select();
      agenticStatus(`Copy the selected ${label}.`);
    }
  }

  async function copyAgenticReceiptText(field, label) {
    if (!agenticPlan || agenticBusy) return;
    try {
      checkFreshBlock(agenticPlan.block);
    } catch {
      agenticStatus('The snapshot expired. Prepare a fresh preview before continuing.', 'error');
      return;
    }
    await copyAgenticText(field, label);
  }

  async function verifyAgenticReceipt(event) {
    event.preventDefault();
    if (!agenticPlan || agenticBusy) return;
    const hash = elements.agenticHash.value.trim();
    if (!hashPattern.test(hash)) return agenticStatus('Enter the public transaction hash from the approved receipt.', 'error');
    const plan = agenticPlan;
    setAgenticBusy(true);
    try {
      if (await publicRead('eth_chainId') !== cfg.chainIdHex) throw new Error('BNB Smart Chain mainnet is required.');
      if (agenticPlan !== plan) return;
      const receipt = await inspectRecordedTransaction({...plan, hash}, publicRead);
      if (agenticPlan !== plan) return;
      if (!receipt) return agenticStatus('The transaction is not finalized yet. Check the same hash again.');
      if (receipt.status !== '0x1') return agenticStatus('The transaction reverted and did not record a receipt.', 'error');
      agenticStatus(`Receipt confirmed at finalized block ${BigInt(receipt.blockNumber).toLocaleString()}.`, 'success');
      await readCounters();
    } catch (error) {
      if (agenticPlan === plan) agenticStatus(error?.message || 'Could not verify the receipt.', 'error');
    } finally {
      setAgenticBusy(false);
    }
  }

  async function recordProof() {
    if (!state.plan || state.busy) return;
    const plan = state.plan;
    try {
      state.busy = true;
      elements.record.disabled = true;
      renderConnection();
      await withReceiptLock(async () => {
        if (readPending()) throw new Error('Check the previous transaction before recording again.');
        setMessage('Rechecking the receipt you reviewed…');
        await checkWallet(plan.account);
        checkFreshBlock(plan.block);
        await checkCanonical(plan.block);
        const {transaction, estimate} = await recheckSimulation(plan, rpc);
        transaction.gas = '0x' + ((estimate * 120n + 99n) / 100n).toString(16);
        await checkWallet(plan.account);
        checkFreshBlock(plan.block);
        if (state.plan !== plan) throw new Error('Wallet context changed. Run a new integrity check.');
        const pending = {account: plan.account, calldata: plan.calldata, hash: null};
        localStorage.setItem(pendingKey, JSON.stringify(pending));
        setMessage('Review BNB mainnet, the contract address, 0 BNB value, and gas in your wallet.');
        let hash;
        try {
          hash = await rpc('eth_sendTransaction', [transaction]);
        } catch (error) {
          if (error?.code === 4001 && error.data == null) {
            localStorage.removeItem(pendingKey);
            throw new Error('You declined the wallet request.');
          }
          throw new Error('Wallet response was uncertain. Review wallet activity before retrying.');
        }
        if (!hashPattern.test(hash)) throw new Error('Wallet did not return a valid transaction hash.');
        pending.hash = hash;
        localStorage.setItem(pendingKey, JSON.stringify(pending));
        await reconcile(pending);
      });
    } catch (error) {
      setMessage(error?.message || 'Receipt could not be recorded.', 'error');
    } finally {
      if (hasPending()) resetChecks();
      state.busy = false;
      elements.record.disabled = false;
      renderConnection();
    }
  }

  async function bootstrap() {
    void readCounters();
    let preferred;
    try {
      state.disconnected = globalThis.sessionStorage?.getItem(disconnectKey) === '1';
      preferred = globalThis.sessionStorage?.getItem(swapWalletKey);
    } catch {
      // Some browsers disallow storage in private contexts.
    }
    renderWalletChoices(wallets.refresh());
    if (walletChoices.length === 0) {
      setMessage('To connect, open this page in your wallet’s dApp browser or use a compatible wallet extension.');
      return;
    }
    const choice = wallets.selected(walletChoices);
    if (!choice || state.disconnected) return;
    provider = choice.provider;
    providerLabel = choice.label;
    state.busy = true;
    renderConnection();
    try {
      state.chainId = await rpc('eth_chainId').catch(() => null);
      const accounts = await rpc('eth_accounts');
      if (wallets.selected(walletChoices)?.provider !== provider) return;
      if (preferred && !exposedAddresses(accounts).includes(preferred)) {
        setMessage('The previously selected address is no longer shared. Connect your wallet to choose an account.');
        return;
      }
      applyAccounts(accounts, preferred);
      if (state.account && state.chainId === cfg.chainIdHex) {
        setMessage(hasPending() ? 'Check your previous wallet request before recording another receipt.' :
          'Wallet already connected. Run the finalized integrity check.');
      }
    } catch {
      setMessage('Wallet state is unavailable. No transaction request was made.', 'error');
    } finally {
      state.busy = false;
      renderConnection();
    }
    watchWallet(provider);
  }

  function watchWallet(wallet) {
    if (watchedProviders.has(wallet)) return;
    watchedProviders.add(wallet);
    function applyWalletEvent(accounts) {
      if (state.disconnected || provider !== wallet) return;
      applyAccounts(accounts);
      setMessage(state.account ? 'Account changed. Run a new integrity check.' : 'Wallet disconnected.');
      renderConnection();
    }
    wallet.on?.('accountsChanged', applyWalletEvent);
    wallet.on?.('disconnect', () => applyWalletEvent([]));
    wallet.on?.('chainChanged', chainId => {
      if (state.disconnected || provider !== wallet) return;
      state.chainId = chainId;
      resetChecks();
      setMessage(chainId === cfg.chainIdHex ? 'BNB Chain selected. Run a new integrity check.' : 'Select BNB Smart Chain mainnet to continue.');
      renderConnection();
    });
  }

  elements.headerWallet.addEventListener('click', toggleWallet);
  elements.accountSelect.addEventListener('change', selectAccount);
  elements.primary.addEventListener('click', auditAction);
  elements.record.addEventListener('click', recordProof);
  $('verify-swap-link').addEventListener('click', handOffSwapWallet);
  elements.refreshCounters.addEventListener('click', readCounters);
  elements.agenticForm.addEventListener('submit', prepareAgenticReceipt);
  elements.agenticSwitchSource.addEventListener('click', switchAgenticSource);
  elements.agenticFindAddress.addEventListener('click', () => {
    if (agenticBusy || elements.agenticManual.hidden) return;
    resetAgenticPlan();
    showAgenticAddressPrompt();
  });
  elements.agenticAddress.addEventListener('input', resetAgenticPlan);
  elements.agenticCopyNamePrompt.addEventListener('click', () => copyAgenticText(elements.agenticNamePrompt, 'address prompt'));
  elements.agenticCopyPrompt.addEventListener('click', () => copyAgenticReceiptText(elements.agenticPrompt, 'prompt'));
  elements.agenticCopy.addEventListener('click', () => copyAgenticReceiptText(elements.agenticCommand, 'preview command'));
  elements.agenticVerifyForm.addEventListener('submit', verifyAgenticReceipt);
  void bootstrap().finally(restoreReceiptWallet);
})();
