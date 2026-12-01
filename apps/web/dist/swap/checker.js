(function (root, factory) {
  const api = factory(typeof module === 'object' ? require('../core.js') : root.VeriAbstainCore);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.VeriAbstainSwap = api;
})(globalThis, function (core) {
  'use strict';

  const USDT = '0x55d398326f99059ff775485246999027b3197955';
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const ADDRESS = /^0x[0-9a-f]{40}$/i;
  const HASH = /^0x[0-9a-f]{64}$/i;
  const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i;
  const RANGE = 5000n;
  const MAX_CANDIDATES = 8;

  function transactionHash(input) {
    const value = input.trim();
    if (HASH.test(value)) return value.toLowerCase();
    const match = /^https:\/\/bscscan\.com\/tx\/(0x[0-9a-f]{64})\/?$/i.exec(value);
    if (!match) throw new Error('Enter a public transaction hash or BscScan transaction link.');
    return match[1].toLowerCase();
  }

  function classify(tx, receipt, sender) {
    if (tx.value !== '0x0' || !ADDRESS.test(tx.to) || !Array.isArray(receipt.logs)) return null;
    const walletTopic = '0x' + sender.slice(2).padStart(64, '0');
    const spent = new Map();
    const received = new Map();
    for (const log of receipt.logs) {
      if (log?.topics?.[0]?.toLowerCase() !== TRANSFER) continue;
      const from = log.topics[1]?.toLowerCase();
      const to = log.topics[2]?.toLowerCase();
      if (from !== walletTopic && to !== walletTopic) continue;
      // A wallet-involving NFT or malformed Transfer makes the movement ambiguous.
      if (log.removed || log.topics.length !== 3 || !ADDRESS.test(log.address)) return null;
      core.decodeAddress(from);
      core.decodeAddress(to);
      const amount = core.decodeUint(log.data);
      if (amount === 0n) continue;
      if (from === to) return null;
      const token = log.address.toLowerCase();
      const movements = from === walletTopic ? spent : received;
      movements.set(token, (movements.get(token) ?? 0n) + amount);
    }
    if (spent.size !== 1 || !spent.has(USDT) || received.size !== 1 || received.has(USDT)) return null;
    const [[token, amount]] = received;
    return {spent: spent.get(USDT), token, amount};
  }

  function formatAmount(amount, decimals) {
    if (decimals === null) return `${amount} raw units`;
    const digits = amount.toString().padStart(decimals + 1, '0');
    if (decimals === 0) return digits;
    const fraction = digits.slice(-decimals).replace(/0+$/, '');
    return digits.slice(0, -decimals) + (fraction ? '.' + fraction : '');
  }

  function parseAmount(raw, decimals) {
    if (!/^(?:0|[1-9]\d{0,59})(?:\.\d{1,36})?$/.test(raw)) {
      throw new Error('Enter amounts as decimal numbers, such as 10 or 0.5.');
    }
    const [whole, fraction = ''] = raw.split('.');
    if (fraction.length > decimals) throw new Error('The amount has too many decimal places.');
    return BigInt(whole + fraction.padEnd(decimals, '0'));
  }

  function compareApproved(report, {spend, token, minimum}) {
    if (report.status !== 'OBSERVED' || !ADDRESS.test(token) || !spend) {
      throw new Error('Enter the approved USDT amount and exact token contract address.');
    }
    const checks = {
      spend: parseAmount(spend, 18) === report.spent ? 'Match' : 'Mismatch',
      token: token.toLowerCase() === report.token ? 'Match' : 'Mismatch',
    };
    if (minimum) checks.minimum = report.decimals === null || checks.token !== 'Match'
      ? 'Unknown'
      : report.amount >= parseAmount(minimum, report.decimals) ? 'Match' : 'Mismatch';
    const outcomes = Object.values(checks);
    return {checks, status: outcomes.includes('Mismatch') ? 'Mismatch' : outcomes.includes('Unknown') ? 'Unknown' : 'Match'};
  }

  function createVerifier(request, registry) {
    async function finalized() {
      const [chain, block] = await Promise.all([
        request('eth_chainId'), request('eth_getBlockByNumber', ['finalized', false]),
      ]);
      if (chain !== '0x38' || !QUANTITY.test(block?.number) || !HASH.test(block?.hash) ||
          !QUANTITY.test(block?.timestamp)) throw new Error('A finalized BNB Chain block is unavailable.');
      const age = Math.floor(Date.now() / 1000) - Number(BigInt(block.timestamp));
      if (age < -30 || age > 300) throw new Error('The finalized BNB Chain data is stale.');
      return block;
    }

    async function checkBlock(number, hash) {
      const canonical = await request('eth_getBlockByNumber', [number, false]);
      if (canonical?.number !== number || canonical?.hash?.toLowerCase() !== hash.toLowerCase()) {
        throw new Error('The public chain data was inconsistent. Try another read later.');
      }
    }

    async function verifyProfile(profile, block) {
      const data = core.encodeAddressCall('0x70a08231', profile?.sender);
      const answer = await request('eth_call', [{to: registry, data}, block.number]);
      if (core.decodeUint(answer) === 0n) {
        await checkBlock(block.number, block.hash);
        const error = new Error('This address has no Agent ID. Use a transaction from your Agent ID wallet.');
        error.code = 'NO_AGENT_ID';
        throw error;
      }
    }

    async function readTransaction(hash, block) {
      const [tx, receipt] = await Promise.all([
        request('eth_getTransactionByHash', [hash]), request('eth_getTransactionReceipt', [hash]),
      ]);
      if (tx === null && receipt === null) return {status: 'UNKNOWN', hash};
      if (tx?.hash?.toLowerCase() !== hash || !ADDRESS.test(tx.from)) {
        throw new Error('The public transaction data was inconsistent.');
      }
      if (receipt === null) return {status: 'PENDING', hash, tx};
      if (!QUANTITY.test(receipt.blockNumber) || !HASH.test(receipt.blockHash) ||
          receipt.transactionHash?.toLowerCase() !== hash || receipt.from?.toLowerCase() !== tx.from.toLowerCase() ||
          (receipt.to ?? '').toLowerCase() !== (tx.to ?? '').toLowerCase() ||
          receipt.blockNumber !== tx.blockNumber || receipt.blockHash.toLowerCase() !== tx.blockHash?.toLowerCase()) {
        throw new Error('The transaction and receipt could not be reconciled.');
      }
      if (BigInt(receipt.blockNumber) > BigInt(block.number)) return {status: 'PENDING', hash, tx};
      await checkBlock(receipt.blockNumber, receipt.blockHash);
      if (receipt.status !== '0x0' && receipt.status !== '0x1') throw new Error('The receipt status is unavailable.');
      return {status: receipt.status === '0x0' ? 'REVERTED' : 'FINALIZED', hash, tx, receipt};
    }

    async function summarize(record, sender) {
      if (record.tx && record.tx.from.toLowerCase() !== sender) {
        throw new Error('The transaction sender differs from the saved Agent ID wallet.');
      }
      if (record.status !== 'FINALIZED') return {status: record.status, hash: record.hash};
      const {receipt} = record;
      const movements = classify(record.tx, receipt, sender);
      if (!movements) return {status: 'OUT_OF_SCOPE', hash: record.hash};
      let decimals = null;
      try {
        const value = core.decodeUint(await request('eth_call', [{to: movements.token, data: '0x313ce567'}, receipt.blockNumber]));
        if (value <= 36n) decimals = Number(value);
      } catch {
        // An optional token decimals method can be absent.
      }
      const fee = QUANTITY.test(receipt.gasUsed) && QUANTITY.test(receipt.effectiveGasPrice)
        ? BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice) : null;
      return {status: 'OBSERVED', hash: record.hash, block: receipt.blockNumber, fee, decimals, ...movements};
    }

    async function setup(input) {
      const hash = transactionHash(input);
      const block = await finalized();
      const record = await readTransaction(hash, block);
      if (record.status !== 'FINALIZED') throw new Error('Use a successful transaction that has finalized on BNB Chain.');
      const profile = {sender: record.tx.from.toLowerCase()};
      await verifyProfile(profile, block);
      const report = await summarize(record, profile.sender);
      await checkBlock(block.number, block.hash);
      return {profile, report};
    }

    async function setupWallet(address) {
      if (!ADDRESS.test(address)) throw new Error('The connected wallet address is unavailable.');
      const profile = {sender: address.toLowerCase()};
      const block = await finalized();
      await verifyProfile(profile, block);
      await checkBlock(block.number, block.hash);
      return profile;
    }

    async function check(profile, input = '') {
      const block = await finalized();
      await verifyProfile(profile, block);
      const sender = profile.sender.toLowerCase();
      let report;
      if (input.trim()) {
        report = await summarize(await readTransaction(transactionHash(input), block), sender);
      } else {
        const end = BigInt(block.number);
        const start = end >= RANGE ? end - RANGE + 1n : 0n;
        const senderTopic = '0x' + sender.slice(2).padStart(64, '0');
        const logs = await request('eth_getLogs', [{
          address: USDT,
          fromBlock: '0x' + start.toString(16), toBlock: block.number, topics: [TRANSFER, senderTopic],
        }]);
        if (!Array.isArray(logs) || logs.length > 256 || logs.some(log => log?.removed ||
          !HASH.test(log?.transactionHash) || !QUANTITY.test(log?.blockNumber) || !QUANTITY.test(log?.logIndex) ||
          log.address?.toLowerCase() !== USDT || log.topics?.[0]?.toLowerCase() !== TRANSFER ||
          log.topics?.[1]?.toLowerCase() !== senderTopic || BigInt(log.blockNumber) < start || BigInt(log.blockNumber) > end)) {
          throw new Error('The recent history is unavailable. Enter a specific transaction hash.');
        }
        const position = log => (BigInt(log.blockNumber) << 256n) + BigInt(log.logIndex);
        logs.sort((a, b) => position(a) > position(b) ? -1 : position(a) < position(b) ? 1 : 0);
        const hashes = [...new Set(logs.map(log => log.transactionHash.toLowerCase()))];
        report = {status: 'NO_RECENT_MATCH'};
        for (const hash of hashes.slice(0, MAX_CANDIDATES)) {
          const candidate = await summarize(await readTransaction(hash, block), sender);
          if (candidate.status === 'OUT_OF_SCOPE') continue;
          report = candidate.status === 'OBSERVED' ? candidate : {status: 'RECENT_UNKNOWN'};
          break;
        }
        if (report.status === 'NO_RECENT_MATCH' && hashes.length > MAX_CANDIDATES) report = {status: 'RECENT_UNKNOWN'};
      }
      await checkBlock(block.number, block.hash);
      return report;
    }

    return {setup, setupWallet, check};
  }

  return {createVerifier, compareApproved, formatAmount, USDT, TRANSFER};
});
