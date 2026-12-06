(function () {
  'use strict';

  const swap = globalThis.VeriAbstainSwap;
  const cfg = globalThis.VERIABSTAIN_CONFIG;
  const core = globalThis.VeriAbstainCore;
  const {discover, exposedAddresses, selectedAddress} = globalThis.VeriAbstainWalletProvider;
  const $ = id => document.getElementById(id);
  const storageKey = 'veriabstain.ownSwapAgent';
  const ruleTypes = {
    USDT_BUY: {unit: 'USDT', label: 'USDT buy', keyPrefix: 'veriabstain.swapRule.v1.'},
    OPENFOUR_BUY: {unit: 'BNB', label: 'OpenFour launch buy', keyPrefix: 'veriabstain.launchRule.v1.'},
  };
  const swapWalletKey = 'veriabstain.swapWalletHandoff';
  const receiptWalletKey = 'veriabstain.receiptWalletHandoff';
  const disconnectKey = 'veriabstain.walletDisconnected';
  const addressPattern = /^0x[0-9a-f]{40}$/i;
  const transactionPattern = /^(?:https:\/\/bscscan\.com\/tx\/)?0x[0-9a-f]{64}\/?$/i;
  const lookupMessage = 'Look up an Agent ID wallet to see its activity.';
  const methods = new Set([
    'eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionByHash', 'eth_getTransactionReceipt',
    'eth_getLogs', 'eth_call',
  ]);
  let profile = null;
  let profileSource = null;
  let savedProfile = null;
  let connectedAddress;
  let walletAccounts = [];
  let activeWallet = null;
  let walletChoices = [];
  let connecting = false;
  let walletRead = 0;
  let currentReport = null;
  let currentActivity = [];
  let savedRules = {};
  let ruleKind = 'USDT_BUY';
  let busy = false;
  let lookingUpWallet = false;
  let revision = 0;

  const statusMessages = {
    OBSERVED: 'Finalized token movements · RPC_FINALIZED_READ',
    PENDING: 'This transaction has not finalized yet. Check the same hash later.',
    REVERTED: 'The finalized transaction reverted.',
    UNKNOWN: 'The public RPC could not locate that transaction.',
    OUT_OF_SCOPE: 'This receipt is outside the supported pattern of one USDT debit and one other token credit.',
    LAUNCH_OUT_OF_SCOPE: 'This receipt did not establish a direct BNB-funded OpenFour Agent ID Exclusive buy.',
    NO_RECENT_MATCH: 'No supported USDT swap was found in the last 5,000 finalized blocks. You can check a specific hash.',
    RECENT_UNKNOWN: 'The recent search was inconclusive. Check a specific transaction hash.',
  };

  async function publicRead(method, params = []) {
    if (!methods.has(method)) throw new Error('Unsupported read.');
    const endpoints = method === 'eth_getTransactionReceipt'
      ? ['https://bsc-dataseed.bnbchain.org/', 'https://bsc-rpc.publicnode.com/']
      : ['https://bsc-rpc.publicnode.com/', 'https://bsc-dataseed.bnbchain.org/'];
    for (const endpoint of endpoints) {
      try {
        const response = await fetch(endpoint, {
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
            if (method === 'eth_getBlockByNumber' && result.result === null) continue;
            return result.result;
          }
        }
      } catch {
        // Try the other public provider when a read is unavailable.
      }
    }
    throw new Error('Public BNB Chain data is temporarily unavailable.');
  }

  const verifier = swap.createVerifier(publicRead, cfg.officialRegistry, cfg.contractAddress);

  async function findActivityHashes(wallet, limit) {
    const url = new URL(`https://api.binplorer.com/getAddressTransactions/${wallet}`);
    url.search = new URLSearchParams({apiKey: 'freekey', limit: String(limit), showZeroValues: 'true'});
    try {
      const response = await fetch(url, {
        credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: globalThis.AbortSignal?.timeout?.(8_000),
      });
      if (response.ok) {
        const rows = await response.json();
        if (Array.isArray(rows)) return rows.map(row => row?.hash);
      }
    } catch {
      // An unavailable index does not imply an empty wallet history.
    }
    throw new Error('The wallet history provider is unavailable. Try refreshing later.');
  }

  function loadActivity(wallet) {
    return verifier.recentActivity(wallet, findActivityHashes);
  }

  function displayProfile() {
    $('setup').hidden = Boolean(profile);
    $('saved').hidden = !profile;
    $('forget').hidden = profileSource !== 'saved';
    const label = profileSource === 'connected' ? 'Connected Agent ID wallet' : 'Saved wallet';
    $('saved-wallet').textContent = profile?.name ?? (profile ? label : '');
    $('profile-address').textContent = profile?.sender ?? '';
    $('profile-address').href = profile ? `https://bscscan.com/address/${profile.sender}` : '';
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
    $('launch-lookup').reset();
    loadSwapRule();
    displayProfile();
  }

  function ruleStorageKey(kind) {
    return ruleTypes[kind].keyPrefix + profile.sender.toLowerCase();
  }

  function renderSwapRule() {
    const rule = savedRules[ruleKind];
    const {unit, label} = ruleTypes[ruleKind];
    const count = Object.keys(savedRules).length;
    $('swap-rule-heading').textContent = count ? `Buy rules (${count} saved)` : 'Set a buy rule';
    $('swap-rule-kind').value = ruleKind;
    $('swap-rule-spend-label').textContent = `Maximum trade spend (${unit})`;
    $('swap-rule-maximum').placeholder = unit === 'BNB' ? '0.02' : '10';
    $('swap-rule-summary').textContent = rule
      ? `Up to ${rule.maximum} ${unit} per buy for token ${core.shorten(rule.token)}. Saved in this browser.`
      : `Check finalized activity against your current ${label} rule. It stays in this browser.`;
    $('swap-rule-maximum').value = rule?.maximum ?? '';
    $('swap-rule-token').value = rule?.token ?? '';
    $('swap-rule-minimum').value = rule?.minimum ?? '';
    $('swap-rule-remove').hidden = !rule;
  }

  function loadSwapRule() {
    savedRules = {};
    $('swap-rule-editor').open = false;
    $('swap-rule-status').textContent = '';
    if (profile) {
      for (const kind of Object.keys(ruleTypes)) {
        try {
          const raw = localStorage.getItem(ruleStorageKey(kind));
          if (raw !== null) savedRules[kind] = swap.normalizeSwapRule(JSON.parse(raw), kind);
        } catch {
          $('swap-rule-status').textContent = 'A saved rule could not be loaded.';
        }
      }
    }
    ruleKind = savedRules.OPENFOUR_BUY && !savedRules.USDT_BUY ? 'OPENFOUR_BUY' : 'USDT_BUY';
    renderSwapRule();
  }

  function resetReport(message) {
    currentReport = null;
    currentActivity = [];
    $('report-state').textContent = message;
    $('observed').hidden = true;
    $('explorer').hidden = true;
    $('activity-list').replaceChildren();
    $('activity-list').hidden = true;
    $('compare').reset();
    $('compare-section').open = false;
    $('comparison').textContent = '';
  }

  function assetLabel(asset) {
    const name = asset.symbol ?? `token ${core.shorten(asset.token)}`;
    return asset.amount === null ? `${asset.amountRaw} raw units of ${name}` : `${asset.amount} ${name}`;
  }

  function groupedAmount(amount) {
    const [whole, fraction] = amount.split('.');
    const grouped = BigInt(whole).toLocaleString('en-US');
    return fraction ? `${grouped}.${fraction}` : grouped;
  }

  function shortBnb(raw) {
    const wei = BigInt(raw);
    const step = 10n ** 13n;
    const rounded = (wei + step / 2n) / step;
    if (wei % step === 0n) return `${groupedAmount(swap.formatAmount(rounded, 5))} BNB`;
    if (rounded === 0n) return 'less than 0.00001 BNB';
    return `about ${groupedAmount(swap.formatAmount(rounded, 5))} BNB`;
  }

  function launchFill(received) {
    const decimals = received.decimals ?? received.currentDecimals?.value;
    return decimals === undefined ? null : groupedAmount(swap.formatAmount(received.amountRaw, decimals));
  }

  function activityText(entry) {
    if (entry.status === 'REVERTED') return ['Transaction reverted', 'The call failed on-chain. The sender may still have paid gas.'];
    const action = entry.action;
    switch (action?.kind) {
      case 'USDT_BUY':
      case 'USDT_SELL':
        return [action.kind === 'USDT_BUY' ? 'Bought with USDT' : 'Sold for USDT',
          `Spent ${assetLabel(action.spent)}. Received ${assetLabel(action.received)}.`];
      case 'OPENFOUR_BUY': {
        const {received, spent} = action;
        const fill = launchFill(received);
        const token = core.shorten(received.token);
        const purchase = fill === null ? `Received token ${token}. Raw fill in details.`
          : `Received ${fill} tokens (${token}${received.decimals === null ? ', using current decimals' : ''}).`;
        return ['OpenFour launch buy', `Paid ${shortBnb(spent.amountRaw)} (trade event). ${purchase}`];
      }
      case 'BNB_SEND':
      case 'ERC20_SEND':
        return ['Sent funds', `Sent ${assetLabel(action.spent)} to ${action.recipient}.`];
      case 'BNB_RECEIVE':
        return ['Received BNB', `Received ${assetLabel(action.received)} from ${core.shorten(entry.sender)}.`];
      case 'AGENT_ID_MINT':
        return ['Agent ID minted', 'The official registry emitted a mint event for this wallet.'];
      case 'AGENT_ID_CALL':
        return ['Agent ID registry call', 'This wallet completed a call to the official Agent ID registry.'];
      case 'RECEIPT_CALL':
        return ['VeriAbstain receipt', 'The wallet’s receipt call finalized on BNB Chain.'];
      default:
        return ['Other finalized transaction', 'Open BscScan for details of this action.'];
    }
  }

  function appendActivityRule(row, entry) {
    const kind = entry.action?.kind;
    const savedRule = savedRules[kind];
    if (!savedRule || entry.sender !== profile?.sender) return;
    const result = swap.compareSwapRule(entry, savedRule, kind);
    if (!result) return;
    const {checks, status} = result;
    const labels = {MATCHED: 'Matched saved rule', MISMATCH: 'Saved rule mismatch', UNKNOWN: 'Saved rule check incomplete'};
    const unit = ruleTypes[kind].unit;
    const spend = {MATCHED: `Within ${savedRule.maximum} ${unit} cap`, EXCEEDED: `Over ${savedRule.maximum} ${unit} cap`, UNKNOWN: 'Spend unknown'};
    const token = {MATCHED: 'Expected token received', MISMATCH: 'Different token received', UNKNOWN: 'Output token unknown'};
    const minimum = {MATCHED: 'Minimum met', BELOW: `Below ${savedRule.minimum} token minimum`, UNKNOWN: 'Minimum unverified'};
    const findings = [spend[checks.spend], token[checks.token]];
    if (checks.minimum) findings.push(minimum[checks.minimum]);
    const summary = document.createElement('p');
    const label = document.createElement('strong');
    label.textContent = labels[status];
    summary.className = 'activity-rule';
    summary.dataset.result = status.toLowerCase();
    summary.append(label, ` · ${findings.join(' · ')}`);
    row.append(summary);
  }

  async function downloadLaunchEvidence(entry) {
    const evidence = core.canonical({schema: 'veriabstain.openfour-launch.v1', ...entry});
    const sha256 = await core.sha256Hex(evidence);
    const download = document.createElement('a');
    // Preserve the exact evidence serialization used for the digest.
    const payload = `{"sha256":"${sha256}","evidence":${evidence}}\n`;
    const url = URL.createObjectURL(new Blob([payload], {type: 'application/json'}));
    download.href = url;
    download.download = `veriabstain-launch-${entry.hash.slice(2, 14)}.json`;
    try {
      download.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  function appendLaunchReview(row, entry) {
    const {launch, received, spent} = entry.action;
    const bnb = amount => `${swap.formatAmount(amount, 18)} BNB`;
    const details = document.createElement('details');
    details.className = 'compare-details';
    const summary = document.createElement('summary');
    summary.textContent = 'Review launch trade';
    const data = document.createElement('dl');
    data.className = 'swap-details';
    const fill = launchFill(received);
    const fields = [
      ['Agent ID wallet', entry.sender],
      ['Token contract', received.token],
      ['BNB sent', bnb(launch.sentWei)],
      ['BNB paid (trade event)', assetLabel(spent)],
      ['Trade fees included in BNB paid', bnb(launch.tradeFeeWei)],
      ['Network gas fee', entry.feeBnb === null ? 'Unavailable' : `${entry.feeBnb} BNB`],
      ['Refund', 'Unverified from the transaction receipt'],
    ];
    const tokenFields = [['Raw token fill', groupedAmount(received.amountRaw) + ' raw units']];
    if (fill !== null) {
      const label = received.decimals === null ? 'Tokens filled using current decimals' : 'Tokens filled';
      tokenFields.unshift([label, fill]);
    }
    if (launch.requestedAmountRaw !== null) {
      tokenFields.push(['Tokens requested', received.decimals === null ? `${groupedAmount(launch.requestedAmountRaw)} raw units`
        : groupedAmount(swap.formatAmount(launch.requestedAmountRaw, received.decimals))]);
    }
    fields.splice(2, 0, ...tokenFields);
    if (launch.sentMinusReportedPaidWei !== '0') fields.push(['BNB sent minus reported paid', bnb(launch.sentMinusReportedPaidWei)]);
    for (const [label, value] of fields) {
      const item = document.createElement('div');
      const term = document.createElement('dt');
      const definition = document.createElement('dd');
      term.textContent = label;
      definition.textContent = value;
      item.append(term, definition);
      data.append(item);
    }
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'RPC_FINALIZED_READ · The saved BNB rule uses the trade event’s reported payment. Gas is shown separately.';
    const button = document.createElement('button');
    button.className = 'button secondary';
    button.type = 'button';
    button.textContent = 'Download evidence';
    const status = document.createElement('p');
    status.className = 'notice';
    status.setAttribute('role', 'status');
    button.addEventListener('click', async () => {
      try {
        await downloadLaunchEvidence(entry);
        status.textContent = '';
      } catch {
        status.textContent = 'The evidence could not be downloaded in this browser.';
      }
    });
    details.append(summary, data, note, button, status);
    row.append(details);
  }

  function activityRow(entry) {
    const row = document.createElement('li');
    const link = document.createElement('a');
    const summary = document.createElement('p');
    const detail = document.createElement('p');
    const [title, message] = activityText(entry);
    link.textContent = title;
    link.href = `https://bscscan.com/tx/${entry.hash}`;
    link.target = '_blank';
    link.rel = 'noreferrer';
    summary.textContent = message;
    const time = new Date(entry.timestamp * 1000);
    const when = entry.timestamp !== null && Number.isFinite(time.getTime())
      ? time.toLocaleString() : `Block ${BigInt(entry.transactionBlock).toLocaleString()}`;
    const gas = entry.feeBnb === null ? 'Gas fee unavailable'
      : `Sender gas fee ${entry.action?.launch ? shortBnb(entry.feeWei) : `${entry.feeBnb} BNB`}`;
    detail.textContent = `${when} · ${gas}`;
    detail.className = 'muted';
    row.append(link, summary, detail);
    appendActivityRule(row, entry);
    if (entry.action?.kind === 'OPENFOUR_BUY') appendLaunchReview(row, entry);
    return row;
  }

  function renderActivityEntries() {
    $('activity-list').replaceChildren(...currentActivity.map(activityRow));
    $('activity-list').hidden = currentActivity.length === 0;
  }

  function displayActivity(report) {
    const count = report.entries.length;
    const message = report.launchLookup ? 'Finalized OpenFour launch trade.'
      : count ? `${count} recent finalized ${count === 1 ? 'transaction' : 'transactions'}.`
      : 'No indexed transactions could be verified for this wallet.';
    resetReport(message + (report.partial ? ' Some history entries could not be verified yet.' : ''));
    currentActivity = report.entries;
    renderActivityEntries();
  }

  function displayReport(report) {
    if (report.status === 'ACTIVITY') return displayActivity(report);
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
    const controls = ['setup-button', 'recent-button', 'lookup-button', 'launch-lookup-button',
      'change-wallet', 'forget', 'swap-rule-save', 'swap-rule-remove'];
    controls.forEach(id => { $(id).disabled = true; });
    $('status').textContent = '';
    $('status').dataset.tone = 'neutral';
    resetReport('Checking public BNB Chain data…');
    try {
      const report = await action(isCurrent);
      if (isCurrent()) {
        if (report) displayReport(report);
        else resetReport(lookupMessage);
      }
    } catch (error) {
      if (isCurrent()) {
        if (error.code === 'AGENT_ID_UNVERIFIED' || error.code === 'NO_AGENT_ID') selectProfile(null);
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

  async function reviewLaunch(input, sender) {
    const entry = await verifier.inspectActivity(input, sender);
    if (entry.action?.kind === 'OPENFOUR_BUY') {
      return {status: 'ACTIVITY', entries: [entry], partial: false, launchLookup: true};
    }
    return ['PENDING', 'UNKNOWN', 'REVERTED'].includes(entry.status) ? entry
      : {status: 'LAUNCH_OUT_OF_SCOPE', hash: entry.hash};
  }

  function applyWalletAccounts(accounts, preferred = null, chooseConnected = false) {
    walletAccounts = exposedAddresses(accounts);
    const wanted = preferred ?? connectedAddress;
    const candidate = selectedAddress(walletAccounts, wanted);
    const previous = connectedAddress;
    connectedAddress = candidate;
    renderWalletAccounts();
    renderWalletConnection();
    if (candidate === previous && !chooseConnected) return;
    try {
      if (candidate) sessionStorage.setItem(swapWalletKey, candidate);
      else if (previous) sessionStorage.removeItem(swapWalletKey);
    } catch { /* The current page can still follow the wallet. */ }
    if (lookingUpWallet || (profileSource === 'saved' && !chooseConnected)) return;
    const useSaved = savedProfile && (!candidate || (!chooseConnected && profileSource !== 'connected'));
    selectProfile(null);
    return run(async isCurrent => {
      if (useSaved) {
        const saved = savedProfile.name ? await verifier.setupName(savedProfile.name) : await verifier.setupWallet(savedProfile.sender);
        if (!isCurrent()) return null;
        if (saved.sender !== savedProfile.sender) throw new Error('The saved Agent ID holder changed. Look up the name again.');
        selectProfile(saved, 'saved');
        return loadActivity(saved);
      }
      if (!candidate) return null;
      try {
        const connected = await verifier.setupWallet(candidate);
        if (!isCurrent()) return null;
        selectProfile(connected, 'connected');
        return await loadActivity(connected);
      } catch (error) {
        if (error.code !== 'NO_AGENT_ID') throw error;
        if (isCurrent()) $('status').textContent = `Connected wallet ${core.shorten(candidate)} has no Agent ID.`;
        return null;
      }
    }, true);
  }

  async function lookUpWallet(input) {
    const name = core.normalizeAgentIdName(input);
    if (name) return verifier.setupName(name);
    if (addressPattern.test(input)) return verifier.setupWallet(input);
    if (transactionPattern.test(input)) return (await verifier.setup(input)).profile;
    throw new Error('Enter an Agent ID name, a public wallet address, or a BscScan transaction link.');
  }

  $('setup').addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    lookingUpWallet = true;
    void run(async isCurrent => {
      const selected = await lookUpWallet($('setup-hash').value.trim());
      if (!isCurrent()) return null;
      rememberProfile(selected);
      return loadActivity(selected);
    }).finally(() => { lookingUpWallet = false; });
  });
  $('recent-button').addEventListener('click', () => void run(() => loadActivity(profile)));
  $('change-wallet').addEventListener('click', () => {
    $('setup').hidden = false;
    $('setup-hash').focus?.();
  });
  $('prepare-wallet-receipt').addEventListener('click', event => {
    if (!profile || busy) return event.preventDefault();
    try {
      sessionStorage.setItem(receiptWalletKey, profile.sender);
    } catch {
      event.preventDefault();
      $('status').textContent = 'Copy the wallet address to prepare a receipt in this browser.';
    }
  });
  $('swap-rule-kind').addEventListener('change', () => {
    const kind = $('swap-rule-kind').value;
    if (!Object.hasOwn(ruleTypes, kind)) return;
    ruleKind = kind;
    $('swap-rule-status').textContent = '';
    renderSwapRule();
  });
  $('swap-rule-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!profile || busy) return;
    const status = $('swap-rule-status');
    let rule;
    try {
      rule = swap.normalizeSwapRule({maximum: $('swap-rule-maximum').value,
        token: $('swap-rule-token').value, minimum: $('swap-rule-minimum').value}, ruleKind);
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    try {
      localStorage.setItem(ruleStorageKey(ruleKind), JSON.stringify(rule));
    } catch {
      status.textContent = 'This browser could not save your rule.';
      return;
    }
    savedRules[ruleKind] = rule;
    renderSwapRule();
    renderActivityEntries();
    $('swap-rule-editor').open = false;
    status.textContent = `Rule saved for supported ${ruleTypes[ruleKind].label}s.`;
  });
  $('swap-rule-remove').addEventListener('click', () => {
    if (!profile || busy || !savedRules[ruleKind]) return;
    try {
      localStorage.removeItem(ruleStorageKey(ruleKind));
    } catch {
      $('swap-rule-status').textContent = 'This browser could not remove your rule.';
      return;
    }
    delete savedRules[ruleKind];
    renderSwapRule();
    renderActivityEntries();
    $('swap-rule-status').textContent = 'Rule removed.';
  });
  $('lookup').addEventListener('submit', event => {
    event.preventDefault();
    void run(() => verifier.check(profile, $('lookup-hash').value));
  });
  $('launch-lookup').addEventListener('submit', event => {
    event.preventDefault();
    if (!profile) return;
    void run(() => reviewLaunch($('launch-lookup-hash').value, profile.sender));
  });
  $('forget').addEventListener('click', () => {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      $('status').textContent = 'Browser storage is unavailable.';
    }
    savedProfile = null;
    selectProfile(null);
    resetReport(lookupMessage);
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
      const name = core.normalizeAgentIdName(saved.name);
      if (name) savedProfile.name = name;
    }
  } catch {
    // The setup form is available when the browser has no saved profile.
  }
  let preferred = null;
  let explicitlyDisconnected = false;
  try {
    explicitlyDisconnected = sessionStorage.getItem(disconnectKey) === '1';
    const connected = sessionStorage.getItem(swapWalletKey);
    if (addressPattern.test(connected)) preferred = connected.toLowerCase();
  } catch {
    // The address can also be taken from a public receipt.
  }
  const watchedWallets = new WeakSet();
  let walletChoicesReady = false;
  const wallets = discover(choices => {
    if (!walletChoicesReady) return;
    renderWalletChoices(choices);
    void restoreWallet();
  });

  function renderWalletConnection() {
    const connected = Boolean(connectedAddress);
    const choose = walletAccounts.length === 0 && walletChoices.length > 1;
    $('activity-wallet-provider').hidden = !choose;
    $('activity-wallet-options').hidden = !choose;
    $('activity-wallet-provider').disabled = connecting;
    $('activity-wallet-connect').disabled = connecting;
    $('activity-wallet-connect').textContent = walletAccounts.length ? 'Disconnect wallet' : 'Connect wallet';
    $('activity-wallet-status').textContent = connected ? `Wallet shared · ${activeWallet.label} · ${core.shorten(connectedAddress)}` : '';
    $('activity-wallet-status').hidden = !connected;
  }

  function renderWalletAccounts() {
    const label = $('activity-account-options');
    const select = $('activity-account-select');
    label.hidden = walletAccounts.length < 2;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose an account';
    select.replaceChildren(placeholder, ...walletAccounts.map(address => {
      const option = document.createElement('option');
      option.value = address;
      option.textContent = address;
      return option;
    }));
    select.value = connectedAddress ?? '';
  }

  function renderWalletChoices(choices) {
    const select = $('activity-wallet-provider');
    const previous = select.value;
    walletChoices = choices;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose a wallet';
    select.replaceChildren(placeholder, ...choices.map(choice => {
      const option = document.createElement('option');
      option.value = choice.key;
      option.textContent = choice.label;
      return option;
    }));
    select.value = choices.find(choice => choice.key === previous)?.key ?? wallets.selected(choices)?.key ?? '';
    renderWalletConnection();
  }

  function useWallet(choice) {
    activeWallet = choice;
    if (watchedWallets.has(choice.provider)) return;
    watchedWallets.add(choice.provider);
    function changed(accounts) {
      if (explicitlyDisconnected || activeWallet?.provider !== choice.provider) return;
      if (connectedAddress === undefined && preferred && !exposedAddresses(accounts).includes(preferred)) return;
      ++walletRead;
      void applyWalletAccounts(accounts, connectedAddress === undefined ? preferred : null);
    }
    choice.provider.on?.('accountsChanged', changed);
    choice.provider.on?.('disconnect', () => changed([]));
  }

  async function restoreWallet() {
    if (activeWallet || connecting || explicitlyDisconnected) return;
    const read = ++walletRead;
    const selected = wallets.selected(walletChoices);
    if (selected) useWallet(selected);
    const candidates = selected ? [selected] : preferred ? walletChoices : [];
    const reads = await Promise.allSettled(candidates.map(async choice => ({choice,
      accounts: exposedAddresses(await choice.provider.request({method: 'eth_accounts'})),
    })));
    if (read !== walletRead) return;
    const matches = reads.flatMap(result => result.status === 'fulfilled' &&
      (preferred ? result.value.accounts.includes(preferred) : result.value.accounts.length > 0) ? [result.value] : []);
    if (matches.length === 1 && reads.every(result => result.status === 'fulfilled')) {
      const {choice, accounts} = matches[0];
      useWallet(choice);
      await applyWalletAccounts(accounts, preferred);
    } else {
      activeWallet = null;
      await applyWalletAccounts([]);
    }
  }

  function rememberDisconnect(value) {
    explicitlyDisconnected = value;
    try {
      if (value) sessionStorage.setItem(disconnectKey, '1');
      else sessionStorage.removeItem(disconnectKey);
    } catch { /* The choice still applies on this page. */ }
  }

  async function toggleWallet() {
    if (connecting) return;
    ++walletRead;
    if (walletAccounts.length) {
      rememberDisconnect(true);
      activeWallet = null;
      await applyWalletAccounts([]);
      return;
    }
    activeWallet = null;
    connecting = true;
    renderWalletChoices(wallets.refresh());
    $('status').textContent = '';
    try {
      const choice = walletChoices.find(item => item.key === $('activity-wallet-provider').value) ??
        (walletChoices.length === 1 ? walletChoices[0] : null);
      if (!choice) {
        $('status').textContent = walletChoices.length ? 'Choose a wallet to connect.'
          : 'Open Wallet activity in a wallet browser or use a public Agent ID lookup.';
        return;
      }
      const accounts = exposedAddresses(await choice.provider.request({method: 'eth_requestAccounts'}));
      if (!accounts.length) throw new Error('Wallet did not expose an account');
      rememberDisconnect(false);
      wallets.remember(choice);
      useWallet(choice);
      await applyWalletAccounts(accounts, null, true);
    } catch (error) {
      $('status').textContent = error?.code === 4001 ? 'Wallet connection was declined.'
        : 'Could not connect. Unlock your wallet and try again.';
    } finally {
      connecting = false;
      renderWalletConnection();
    }
  }

  $('activity-wallet-connect').addEventListener('click', toggleWallet);
  $('activity-account-select').addEventListener('change', () => {
    const account = $('activity-account-select').value;
    if (!connecting && walletAccounts.includes(account)) void applyWalletAccounts(walletAccounts, account, true);
  });
  globalThis.addEventListener?.('ethereum#initialized', () => {
    renderWalletChoices(wallets.refresh());
    void restoreWallet();
  });
  displayProfile();
  renderWalletChoices(wallets.refresh());
  walletChoicesReady = true;
  if (explicitlyDisconnected) void applyWalletAccounts([]);
  else void restoreWallet();
})();
