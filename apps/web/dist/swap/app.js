(function () {
  'use strict';

  const swap = globalThis.VeriAbstainSwap;
  const cfg = globalThis.VERIABSTAIN_CONFIG;
  const core = globalThis.VeriAbstainCore;
  const $ = id => document.getElementById(id);
  const storageKey = 'veriabstain.ownSwapAgent';
  const swapWalletKey = 'veriabstain.swapWalletHandoff';
  const addressPattern = /^0x[0-9a-f]{40}$/i;
  const methods = new Set([
    'eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionByHash', 'eth_getTransactionReceipt',
    'eth_getLogs', 'eth_call',
  ]);
  let profile = null;
  let sharedWallet = null;
  let currentReport = null;
  let busy = false;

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
    $('saved-wallet').textContent = profile ? `Saved wallet · ${core.shorten(profile.sender)}` : '';
    $('use-wallet').hidden = !sharedWallet || profile?.sender === sharedWallet;
    if (sharedWallet) $('use-wallet').textContent = `Use connected wallet · ${core.shorten(sharedWallet)}`;
  }

  function rememberProfile(selected) {
    profile = selected;
    try {
      localStorage.setItem(storageKey, JSON.stringify(profile));
    } catch {
      $('status').textContent = 'The wallet is available for this visit. Browser storage is unavailable.';
    }
    $('setup').reset();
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

  async function run(action) {
    if (busy) return;
    busy = true;
    $('report').setAttribute('aria-busy', 'true');
    const controls = ['use-wallet', 'setup-button', 'recent-button', 'lookup-button', 'forget'];
    controls.forEach(id => { $(id).disabled = true; });
    $('status').textContent = '';
    $('status').dataset.tone = 'neutral';
    resetReport('Checking public BNB Chain data…');
    try {
      displayReport(await action());
    } catch (error) {
      resetReport('The check could not be completed.');
      $('status').textContent = error.message;
      $('status').dataset.tone = 'error';
    } finally {
      $('report').setAttribute('aria-busy', 'false');
      controls.forEach(id => { $(id).disabled = false; });
      busy = false;
    }
  }

  $('setup').addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const setup = await verifier.setup($('setup-hash').value);
      rememberProfile(setup.profile);
      return setup.report.status === 'OBSERVED' ? setup.report : verifier.check(profile);
    });
  });
  $('use-wallet').addEventListener('click', () => void run(async () => {
    rememberProfile(await verifier.setupWallet(sharedWallet));
    return verifier.check(profile);
  }));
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
    profile = null;
    sharedWallet = null;
    $('lookup').reset();
    displayProfile();
    resetReport('Choose your Agent ID wallet to check a swap.');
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
      profile = {sender: saved.sender.toLowerCase()};
      if (Object.hasOwn(saved, 'name')) localStorage.setItem(storageKey, JSON.stringify(profile));
    }
  } catch {
    // The setup form is available when the browser has no saved profile.
  }
  try {
    const connected = sessionStorage.getItem(swapWalletKey);
    sessionStorage.removeItem(swapWalletKey);
    if (addressPattern.test(connected)) sharedWallet = connected.toLowerCase();
  } catch {
    // The address can also be taken from a public receipt.
  }
  displayProfile();
  if (profile) void run(() => verifier.check(profile));
})();
