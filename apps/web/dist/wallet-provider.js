(function () {
  'use strict';

  const selectionKey = 'veriabstain.walletProvider';
  const addressPattern = /^0x[0-9a-f]{40}$/i;
  const zeroAddress = '0x' + '0'.repeat(40);

  function exposedAddresses(accounts) {
    if (!Array.isArray(accounts)) return [];
    return [...new Set(accounts.filter(account => typeof account === 'string' && addressPattern.test(account))
      .map(account => account.toLowerCase()).filter(account => account !== zeroAddress))];
  }

  function selectedAddress(accounts, preferred) {
    if (accounts.includes(preferred)) return preferred;
    return accounts.length === 1 ? accounts[0] : null;
  }

  function discover(onChange) {
    const announced = new Map();

    function options() {
      const choices = [];
      const seen = new Set();
      function add(provider, key, label) {
        if (typeof provider?.request !== 'function' || seen.has(provider)) return;
        seen.add(provider);
        choices.push({provider, key, label});
      }

      const binance = globalThis.binancew3w?.ethereum ?? globalThis.BinanceChain;
      const legacy = globalThis.ethereum;
      const injected = Array.isArray(legacy?.providers) ? legacy.providers : [legacy];
      add(binance, 'binance-wallet', 'Binance Wallet');
      const announcements = [...announced.values()];
      const binanceAnnouncements = announcements.filter(({info}) =>
        info.rdns === 'com.binance.wallet' && info.name.toLowerCase() === 'binance wallet');
      const namedBinance = choices.length > 0;
      // Keep the existing Binance connection when its announcement is an alternate entry point.
      const binanceAlias = namedBinance && binanceAnnouncements.length === 1 ? binanceAnnouncements[0] : null;
      if (binanceAlias) seen.add(binanceAlias.provider);
      const announcedMetaMask = announcements.some(({info}) =>
        info.rdns === 'io.metamask' && info.name.toLowerCase() === 'metamask');
      for (const {info, provider} of announcements) {
        const sharedName = announcements.some(other => other.provider !== provider && other.info.rdns === info.rdns);
        const key = sharedName ? `announced:${info.uuid}` : `announced:${info.rdns}`;
        add(provider, key, info.name);
      }
      injected.forEach((provider, index) => {
        // Legacy flags are used only to omit redundant compatibility entries.
        if (provider?.isBinance === true) {
          if (!namedBinance && binanceAnnouncements.length === 0) add(provider, `injected:${index}`, 'Binance Wallet');
        } else if (provider?.isMetaMask === true) {
          if (!announcedMetaMask) add(provider, `injected:${index}`, 'MetaMask');
        } else {
          add(provider, `injected:${index}`, 'Browser wallet');
        }
      });
      return choices;
    }

    function refresh() {
      if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
        globalThis.dispatchEvent(new Event('eip6963:requestProvider'));
      }
      return options();
    }

    function selected(choices) {
      let previous;
      try { previous = globalThis.sessionStorage?.getItem(selectionKey); } catch { /* Optional preference. */ }
      if (previous) return choices.find(choice => choice.key === previous) ?? null;
      return choices.length === 1 ? choices[0] : null;
    }

    function remember(choice) {
      // A legacy array index can point at a different extension after navigation.
      try {
        if (choice.key.startsWith('injected:')) globalThis.sessionStorage?.removeItem(selectionKey);
        else globalThis.sessionStorage?.setItem(selectionKey, choice.key);
      } catch {
        // The choice still applies on this page.
      }
    }

    globalThis.addEventListener?.('eip6963:announceProvider', event => {
      const {info, provider} = event.detail ?? {};
      if (typeof provider?.request !== 'function' || announced.has(provider) ||
          typeof info?.uuid !== 'string' || !info.uuid ||
          typeof info.rdns !== 'string' || !info.rdns ||
          typeof info.name !== 'string' || !info.name.trim()) return;
      announced.set(provider, {provider, info: {uuid: info.uuid, rdns: info.rdns, name: info.name.trim().slice(0, 60)}});
      onChange?.(options());
    });

    return {refresh, selected, remember};
  }

  globalThis.VeriAbstainWalletProvider = Object.freeze({discover, exposedAddresses, selectedAddress});
})();
