(function () {
  'use strict';

  const swap = globalThis.VeriAbstainSwap;
  const cfg = globalThis.VERIABSTAIN_CONFIG;
  const core = globalThis.VeriAbstainCore;
  const {discover, exposedAddresses} = globalThis.VeriAbstainWalletProvider;
  const $ = id => document.getElementById(id);
  const storageKey = 'veriabstain.ownSwapAgent';
  const swapWalletKey = 'veriabstain.swapWalletHandoff';
  const disconnectKey = 'veriabstain.walletDisconnected';
  const addressPattern = /^0x[0-9a-f]{40}$/i;
  const methods = new Set([
    'eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionByHash', 'eth_getTransactionReceipt',
    'eth_getLogs', 'eth_call',
  ]);
  let profile = null;
  let profileSource = null;
  let savedProfile = null;
  let connectedAddress;
  let currentReport = null;
  let busy = false;
  let revision = 0;

  const statusMessages = {
    OBSERVED: 'Finalized token movements · RPC_FINALIZED_READ',
    PENDING: 'This transaction has not finalized yet. Check the same hash later.',
    REVERTED: 'The finalized transaction reverted.',
    UNKNOWN: 'The public RPC could not locate that transaction.',
    OUT_OF_SCOPE: 'This receipt is outside the supported pattern of one USDT debit and one other token credit.',
    NO_RECENT_MATCH: 'No supported USDT swap was found in the last 5,000 finalized blocks. You can check a specific hash.',
    RECENT_UNKNOWN: 'The recent search was inconclusive. Check a specific transaction hash.',
  };

  async function publicRead(method, params = []) {
    if (!methods.has(method)) throw new Error('Unsupported read.');
    try {
      const response = await fetch('https://bsc-rpc.publicnode.com/', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: {'Content-Type': 'application/json'},
        signal: globalThis.AbortSignal?.timeout?.(10_000),
        body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
      });
      if (response.ok) {
        const result = await response.json();
        if (result?.jsonrpc === '2.0' && result.id === 1 && !result.error && Object.hasOwn(result, 'result')) {
          return result.result;
        }
      }
    } catch {
      // The public endpoint may be unreachable in this browser.
    }
    throw new Error('Public BNB Chain data is temporarily unavailable.');
  }

  const verifier = swap.createVerifier(publicRead, cfg.officialRegistry);

  function displayProfile() {
    $('setup').hidden = Boolean(profile);
    $('saved').hidden = !profile;
    $('forget').hidden = profileSource !== 'saved';
    const label = profileSource === 'connected' ? 'Connected Agent ID wallet' : 'Saved wallet';
    $('saved-wallet').textContent = profile ? `${label} · ${core.shorten(profile.sender)}` : '';
  }

  function rememberProfile(selected) {
    savedProfile = selected;
    try {
      localStorage.setItem(storageKey, JSON.stringify(savedProfile));
    } catch {
      $('status').textContent = 'The wallet is available for this visit. Browser storage is unavailable.';
    }
    $('setup').reset();
    selectProfile(savedProfile, 'saved');
  }

  function selectProfile(selected, source = null) {
    profile = selected;
    profileSource = source;
    $('lookup').reset();
    displayProfile();
  }

  function resetReport(message) {
    currentReport = null;
    $('report-state').textContent = message;
    $('observed').hidden = true;
    $('explorer').hidden = true;
    $('compare').reset();
    $('compare-section').open = false;
    $('comparison').textContent = '';
  }

  function displayReport(report) {
    resetReport(statusMessages[report.status]);
    if (report.hash) {
      $('explorer').href = 'https://bscscan.com/tx/' + report.hash;
      $('explorer').hidden = false;
    }
    if (report.status !== 'OBSERVED') return;
    currentReport = report;
    $('spent').textContent = swap.formatAmount(report.spent, 18) + ' USDT';
    $('received').textContent = swap.formatAmount(report.amount, report.decimals);
    $('received-token').textContent = report.token;
    $('network-fee').textContent = report.fee === null ? 'Unavailable' : swap.formatAmount(report.fee, 18) + ' BNB';
    $('swap-block').textContent = BigInt(report.block).toLocaleString();
    $('observed').hidden = false;
  }

  async function run(action, supersede = false) {
    if (busy && !supersede) return;
    const id = ++revision;
    const isCurrent = () => id === revision;
    busy = true;
    $('report').setAttribute('aria-busy', 'true');
    const controls = ['setup-button', 'recent-button', 'lookup-button', 'forget'];
    controls.forEach(id => { $(id).disabled = true; });
    $('status').textContent = '';
    $('status').dataset.tone = 'neutral';
    resetReport('Checking public BNB Chain data…');
    try {
      const report = await action(isCurrent);
      if (isCurrent()) {
        if (report) displayReport(report);
        else resetReport('Connect your Agent ID wallet or use a public transaction to start.');
      }
    } catch (error) {
      if (isCurrent()) {
        resetReport('The check could not be completed.');
        $('status').textContent = error.message;
        $('status').dataset.tone = 'error';
      }
    } finally {
      if (isCurrent()) {
        $('report').setAttribute('aria-busy', 'false');
        controls.forEach(id => { $(id).disabled = false; });
        busy = false;
      }
    }
  }

  function applyWalletAccounts(accounts, preferred = null) {
    const exposed = exposedAddresses(accounts);
    const candidate = exposed.includes(preferred) ? preferred : exposed[0] ?? null;
    if (candidate === connectedAddress) return;
    connectedAddress = candidate;
    selectProfile(null);
    return run(async isCurrent => {
      if (candidate) {
        try {
          const connected = await verifier.setupWallet(candidate);
          if (!isCurrent()) return null;
          selectProfile(connected, 'connected');
          return await verifier.check(connected);
        } catch (error) {
          if (error.code !== 'NO_AGENT_ID') throw error;
          if (!isCurrent()) return null;
          selectProfile(null);
          $('status').textContent = `Connected wallet ${core.shorten(candidate)} has no Agent ID.`;
        }
      }
      if (!savedProfile) return null;
      selectProfile(savedProfile, 'saved');
      return verifier.check(savedProfile);
    }, true);
  }

  $('setup').addEventListener('submit', event => {
    event.preventDefault();
    void run(async isCurrent => {
      const setup = await verifier.setup($('setup-hash').value);
      if (!isCurrent()) return null;
      rememberProfile(setup.profile);
      return setup.report.status === 'OBSERVED' ? setup.report : verifier.check(profile);
    });
  });
  $('recent-button').addEventListener('click', () => void run(() => verifier.check(profile)));
  $('lookup').addEventListener('submit', event => {
    event.preventDefault();
    void run(() => verifier.check(profile, $('lookup-hash').value));
  });
  $('forget').addEventListener('click', () => {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      $('status').textContent = 'Browser storage is unavailable.';
    }
    savedProfile = null;
    selectProfile(null);
    resetReport('Connect your Agent ID wallet or use a public transaction to start.');
  });
  $('compare').addEventListener('submit', event => {
    event.preventDefault();
    if (!currentReport) return;
    try {
      const {status, checks} = swap.compareApproved(currentReport, {
        spend: $('approved-spend').value.trim(),
        token: $('approved-token').value.trim(),
        minimum: $('approved-minimum').value.trim(),
      });
      const minimum = checks.minimum ? `, minimum received ${checks.minimum.toLowerCase()}` : '';
      $('comparison').textContent = `${status} against supplied limits. USDT spent ${checks.spend.toLowerCase()}, received token ${checks.token.toLowerCase()}${minimum}.`;
    } catch (error) {
      $('comparison').textContent = error.message;
    }
  });

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (addressPattern.test(saved?.sender)) {
      savedProfile = {sender: saved.sender.toLowerCase()};
      if (Object.hasOwn(saved, 'name')) localStorage.setItem(storageKey, JSON.stringify(savedProfile));
    }
  } catch {
    // The setup form is available when the browser has no saved profile.
  }
  let preferred = null;
  let explicitlyDisconnected = false;
  try {
    explicitlyDisconnected = sessionStorage.getItem(disconnectKey) === '1';
    const connected = sessionStorage.getItem(swapWalletKey);
    sessionStorage.removeItem(swapWalletKey);
    if (addressPattern.test(connected)) preferred = connected.toLowerCase();
  } catch {
    // The address can also be taken from a public receipt.
  }
  displayProfile();
  if (explicitlyDisconnected) {
    void applyWalletAccounts([]);
    return;
  }

  let activeWallet = null;
  let ready = false;
  const wallets = discover(choices => {
    if (ready) loadWallet(choices);
  });

  function loadWallet(choices) {
    if (activeWallet) return;
    const choice = wallets.selected(choices);
    if (!choice) {
      void applyWalletAccounts([]);
      return;
    }
    activeWallet = choice.provider;
    let accountEventSeen = false;
    function updateWallet(accounts) {
      accountEventSeen = true;
      void applyWalletAccounts(accounts);
    }
    activeWallet.on?.('accountsChanged', updateWallet);
    activeWallet.on?.('disconnect', () => updateWallet([]));
    void Promise.resolve()
      .then(() => activeWallet.request({method: 'eth_accounts'}))
      .then(
        accounts => { if (!accountEventSeen) return applyWalletAccounts(accounts, preferred); },
        () => { if (!accountEventSeen) return applyWalletAccounts([]); },
      );
  }
  const choices = wallets.refresh();
  ready = true;
  loadWallet(choices);
})();
