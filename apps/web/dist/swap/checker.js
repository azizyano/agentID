(function (root, factory) {
  const api = factory(typeof module === 'object' ? require('../core.js') : root.VeriAbstainCore);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.VeriAbstainSwap = api;
})(globalThis, function (core) {
  'use strict';

  const USDT = '0x55d398326f99059ff775485246999027b3197955';
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const TRANSFER_CALL = /^0xa9059cbb([0-9a-f]{64})([0-9a-f]{64})$/i;
  const ADDRESS = /^0x[0-9a-f]{40}$/i;
  const ZERO_ADDRESS = '0x' + '0'.repeat(40);
  // BSC OpenFour integration guide, Address Discovery and TradeExecuted ABI.
  const OPENFOUR_CORE = '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3';
  const OPENFOUR_AGENT_PRESET = 1778027615735n;
  const WBNB = '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c';
  const OPENFOUR_TRADE = '0x8728ba77a8dc0cbf185f23fe65b61fc658a37975e027062c3114394222a10f3f';
  const OPENFOUR_BUY = /^0x(247d525e|995ee6da)([0-9a-f]{384})$/i;
  const HASH = /^0x[0-9a-f]{64}$/i;
  const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i;
  const RANGE = 5000n;
  const MAX_CANDIDATES = 8;
  const ACTIVITY_LIMIT = 3;

  function transactionHash(input) {
    const value = input.trim();
    if (HASH.test(value)) return value.toLowerCase();
    const match = /^https:\/\/bscscan\.com\/tx\/(0x[0-9a-f]{64})\/?$/i.exec(value);
    if (!match) throw new Error('Enter a public transaction hash or BscScan transaction link.');
    return match[1].toLowerCase();
  }

  function walletMovements(logs, sender) {
    if (!Array.isArray(logs)) return null;
    const walletTopic = '0x' + sender.slice(2).padStart(64, '0');
    const spent = new Map();
    const received = new Map();
    for (const log of logs) {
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
    return {spent, received};
  }

  function classify(tx, receipt, sender) {
    if (tx.value !== '0x0' || !ADDRESS.test(tx.to)) return null;
    const movements = walletMovements(receipt.logs, sender);
    if (!movements) return null;
    const {spent, received} = movements;
    if (spent.size !== 1 || !spent.has(USDT) || received.size !== 1 || received.has(USDT)) return null;
    const [[token, amount]] = received;
    return {spent: spent.get(USDT), token, amount};
  }

  function openFourBuy(tx, receipt, wallet) {
    const input = OPENFOUR_BUY.exec(tx.input);
    if (!input) return null;
    const [tokenWord, first, second, options, proofOffset, proofLength] = input[2].match(/.{64}/g).map(word => '0x' + word);
    const token = core.decodeAddress(tokenWord).toLowerCase();
    if (token === ZERO_ADDRESS || core.decodeUint(options) !== 0n || core.decodeUint(proofOffset) !== 160n ||
        core.decodeUint(proofLength) !== 0n) return null;
    const trades = receipt.logs.filter(log => log.address.toLowerCase() === OPENFOUR_CORE &&
      log.topics[0]?.toLowerCase() === OPENFOUR_TRADE);
    if (trades.length !== 1) return null;
    const [trade] = trades;
    if (trade.topics.length !== 4 || core.decodeAddress(trade.topics[1]).toLowerCase() !== token ||
        core.decodeAddress(trade.topics[2]).toLowerCase() !== wallet || core.decodeUint(trade.topics[3]) !== OPENFOUR_AGENT_PRESET ||
        !/^0x[0-9a-f]{960}$/i.test(trade.data)) return null;
    const [buy, quote, vaultWord, requested, fill, curveQuote, paid, , limit, protocol, tax, developer, antiSniper] =
      trade.data.slice(2).match(/.{64}/g).map(word => '0x' + word);
    if (!core.decodeBool(buy) || core.decodeAddress(quote).toLowerCase() !== WBNB) return null;
    const vault = core.decodeAddress(vaultWord).toLowerCase();
    if (vault === ZERO_ADDRESS || vault === wallet) return null;
    const requestedAmount = core.decodeUint(requested);
    const fillAmount = core.decodeUint(fill);
    const paidAmount = core.decodeUint(paid);
    const sent = BigInt(tx.value);
    const fees = {protocol: core.decodeUint(protocol), tax: core.decodeUint(tax),
      developer: core.decodeUint(developer), antiSniper: core.decodeUint(antiSniper)};
    const total = Object.values(fees).reduce((sum, fee) => sum + fee, 0n);
    const budgetBuy = input[1].toLowerCase() === '995ee6da';
    const quoteCap = core.decodeUint(budgetBuy ? first : second);
    if (fillAmount === 0n || paidAmount === 0n || paidAmount > sent || paidAmount > quoteCap ||
        core.decodeUint(limit) !== quoteCap || paidAmount !== core.decodeUint(curveQuote) + total ||
        (budgetBuy ? fillAmount < core.decodeUint(second) : requestedAmount !== core.decodeUint(first) || fillAmount > requestedAmount)) return null;

    const movements = walletMovements(receipt.logs, wallet);
    if (!movements || movements.spent.size !== 0 || movements.received.size !== 1 ||
        movements.received.get(token) !== fillAmount) return null;
    const walletTopic = '0x' + wallet.slice(2).padStart(64, '0');
    const vaultTopic = '0x' + vault.slice(2).padStart(64, '0');
    const deliveries = receipt.logs.filter(log => log.address.toLowerCase() === token && log.topics.length === 3 &&
      log.topics[0].toLowerCase() === TRANSFER && log.topics[1].toLowerCase() === vaultTopic &&
      log.topics[2].toLowerCase() === walletTopic);
    if (deliveries.length !== 1 || core.decodeUint(deliveries[0].data) !== fillAmount) return null;

    return {
      kind: 'OPENFOUR_BUY', spent: {token: null, amount: paidAmount}, received: {token, amount: fillAmount},
      launch: {presetId: OPENFOUR_AGENT_PRESET.toString(), vault, sentWei: sent.toString(),
        sentMinusReportedPaidWei: (sent - paidAmount).toString(), refundWei: null,
        requestedAmountRaw: budgetBuy ? null : requestedAmount.toString(), tradeFeeWei: total.toString(),
        feesWei: Object.fromEntries(Object.entries(fees).map(([name, amount]) => [name, amount.toString()]))},
    };
  }

  function describeActivity(tx, receipt, wallet, registry, receiptContract) {
    if (!ADDRESS.test(tx.to) || !QUANTITY.test(tx.value) ||
        typeof tx.input !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(tx.input) || !Array.isArray(receipt.logs)) return null;
    if (receipt.logs.some(log => !ADDRESS.test(log?.address) || !Array.isArray(log.topics) ||
        log.topics.some(topic => !HASH.test(topic)) || log.removed)) return null;
    const target = tx.to.toLowerCase();
    const sender = tx.from.toLowerCase();
    if (target === ZERO_ADDRESS) return null;
    if (target === OPENFOUR_CORE && BigInt(tx.value) > 0n && sender === wallet) return openFourBuy(tx, receipt, wallet);
    if (BigInt(tx.value) > 0n) {
      if (tx.input !== '0x' || receipt.logs.length !== 0 || sender === target) return null;
      const value = {token: null, amount: BigInt(tx.value)};
      return sender === wallet ? {kind: 'BNB_SEND', recipient: target, spent: value}
        : {kind: 'BNB_RECEIVE', recipient: target, received: value};
    }
    if (sender !== wallet) return null;
    if (target === receiptContract && /^0x5475b0b4[0-9a-f]{128}$/i.test(tx.input)) return {kind: 'RECEIPT_CALL'};
    if (target === registry && tx.input.length >= 10) {
      const walletTopic = '0x' + wallet.slice(2).padStart(64, '0');
      const mint = receipt.logs.some(log => log.address.toLowerCase() === registry && log.topics.length === 4 &&
        log.topics[0].toLowerCase() === TRANSFER && log.topics[1] === '0x' + '0'.repeat(64) &&
        log.topics[2].toLowerCase() === walletTopic && log.data === '0x');
      return {kind: mint ? 'AGENT_ID_MINT' : 'AGENT_ID_CALL'};
    }

    const transfer = TRANSFER_CALL.exec(tx.input);
    if (transfer) {
      const recipient = core.decodeAddress('0x' + transfer[1]).toLowerCase();
      const amount = core.decodeUint('0x' + transfer[2]);
      const [event] = receipt.logs;
      if (recipient === sender || recipient === ZERO_ADDRESS || amount === 0n || receipt.logs.length !== 1 ||
          event?.removed || event?.address?.toLowerCase() !== target || !Array.isArray(event.topics) || event.topics.length !== 3 ||
          event.topics[0]?.toLowerCase() !== TRANSFER || core.decodeAddress(event.topics[1]).toLowerCase() !== sender ||
          core.decodeAddress(event.topics[2]).toLowerCase() !== recipient || core.decodeUint(event.data) !== amount) return null;
      return {kind: 'ERC20_SEND', recipient, spent: {token: target, amount}};
    }

    if (tx.input.length < 10) return null;
    const movements = walletMovements(receipt.logs, sender);
    if (!movements || movements.spent.size !== 1 || movements.received.size !== 1) return null;
    const [[inputToken, inputAmount]] = movements.spent;
    const [[outputToken, outputAmount]] = movements.received;
    if (inputToken === outputToken || (inputToken !== USDT && outputToken !== USDT)) return null;
    return {
      kind: inputToken === USDT ? 'USDT_BUY' : 'USDT_SELL',
      spent: {token: inputToken, amount: inputAmount},
      received: {token: outputToken, amount: outputAmount},
    };
  }

  function networkFee(receipt) {
    return QUANTITY.test(receipt.gasUsed) && QUANTITY.test(receipt.effectiveGasPrice)
      ? BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice) : null;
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

  function normalizeSwapRule({maximum, token, minimum = ''}, kind = 'USDT_BUY') {
    if (typeof maximum !== 'string' || typeof token !== 'string' || typeof minimum !== 'string') {
      throw new Error('Enter a maximum spend and an output token contract.');
    }
    const outputToken = token.trim().toLowerCase();
    const inputToken = kind === 'OPENFOUR_BUY' ? WBNB : USDT;
    if (!ADDRESS.test(outputToken) || outputToken === ZERO_ADDRESS || outputToken === inputToken) {
      throw new Error(`Enter the output token contract on BNB Chain. Pick a token other than ${kind === 'OPENFOUR_BUY' ? 'WBNB' : 'USDT'}.`);
    }
    const maximumRaw = parseAmount(maximum.trim(), 18);
    const minimumText = minimum.trim();
    const minimumRaw = minimumText ? parseAmount(minimumText, 36) : null;
    if (maximumRaw === 0n || minimumRaw === 0n) throw new Error('Set a positive amount for each limit you use.');
    if (maximumRaw >= (1n << 256n)) throw new Error('The maximum spend is too large.');
    return {maximum: formatAmount(maximumRaw, 18), token: outputToken,
      minimum: minimumRaw === null ? '' : formatAmount(minimumRaw, 36)};
  }

  function compareSwapRule(report, rule, kind = 'USDT_BUY') {
    if (report.status !== 'OBSERVED' || report.assurance !== 'RPC_FINALIZED_READ' ||
        report.chainId !== 56 || report.action?.kind !== kind) return null;
    const {spent, received} = report.action;
    const spendToken = kind === 'OPENFOUR_BUY' ? null : USDT;
    const checks = {
      spend: spent?.token === spendToken && typeof spent.amountRaw === 'string' && /^\d+$/.test(spent.amountRaw)
        ? (BigInt(spent.amountRaw) <= parseAmount(rule.maximum, 18) ? 'MATCHED' : 'EXCEEDED') : 'UNKNOWN',
      token: typeof received?.token === 'string' && ADDRESS.test(received.token)
        ? (received.token.toLowerCase() === rule.token ? 'MATCHED' : 'MISMATCH') : 'UNKNOWN',
    };
    if (rule.minimum) {
      checks.minimum = 'UNKNOWN';
      if (checks.token === 'MATCHED' && Number.isInteger(received.decimals) && received.decimals >= 0 &&
          received.decimals <= 36 && typeof received.amountRaw === 'string' && /^\d+$/.test(received.amountRaw)) {
        const scaledAmount = BigInt(received.amountRaw) * 10n ** BigInt(36 - received.decimals);
        checks.minimum = scaledAmount >= parseAmount(rule.minimum, 36) ? 'MATCHED' : 'BELOW';
      }
    }
    const outcomes = Object.values(checks);
    const mismatch = outcomes.some(outcome => outcome === 'EXCEEDED' || outcome === 'MISMATCH' || outcome === 'BELOW');
    return {status: mismatch ? 'MISMATCH' : outcomes.includes('UNKNOWN') ? 'UNKNOWN' : 'MATCHED', checks};
  }

  function createVerifier(request, registry, receiptContract) {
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
      return canonical;
    }

    async function verifyProfile(profile, block) {
      if (profile.name) {
        const current = await core.readAgentIdOwner(profile.name, registry, block.number, request);
        if (current !== profile.sender) {
          const error = new Error('The Agent ID holder changed. Look up the name again.');
          error.code = 'AGENT_ID_UNVERIFIED';
          throw error;
        }
      }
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
      const included = await checkBlock(receipt.blockNumber, receipt.blockHash);
      if (receipt.status !== '0x0' && receipt.status !== '0x1') throw new Error('The receipt status is unavailable.');
      return {status: receipt.status === '0x0' ? 'REVERTED' : 'FINALIZED', hash, tx, receipt, included};
    }

    async function tokenDecimals(token, blockNumber) {
      try {
        const value = core.decodeUint(await request('eth_call', [{to: token, data: '0x313ce567'}, blockNumber]));
        return value <= 36n ? Number(value) : null;
      } catch {
        // An optional token decimals method can be absent.
        return null;
      }
    }

    async function summarize(record, sender) {
      if (record.tx && record.tx.from.toLowerCase() !== sender) {
        throw new Error('The transaction sender differs from the saved Agent ID wallet.');
      }
      if (record.status !== 'FINALIZED') return {status: record.status, hash: record.hash};
      const {receipt} = record;
      const movements = classify(record.tx, receipt, sender);
      if (!movements) return {status: 'OUT_OF_SCOPE', hash: record.hash};
      const decimals = await tokenDecimals(movements.token, receipt.blockNumber);
      const fee = networkFee(receipt);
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

    async function setupName(name) {
      const normalized = core.normalizeAgentIdName(name);
      if (!normalized) throw new Error('Enter a valid Agent ID name, like name.ai.');
      const block = await finalized();
      const sender = await core.readAgentIdOwner(normalized, registry, block.number, request);
      await verifyProfile({sender}, block);
      await checkBlock(block.number, block.hash);
      return {sender, name: normalized};
    }

    async function inspectActivity(input, expectedSender) {
      const hash = transactionHash(input);
      if (expectedSender !== undefined && !ADDRESS.test(expectedSender)) {
        throw new Error('Enter a full public wallet address.');
      }
      const block = await finalized();
      const record = await readTransaction(hash, block);
      const sender = record.tx?.from.toLowerCase();
      if (sender && expectedSender !== undefined && sender !== expectedSender.toLowerCase()) {
        throw new Error('The transaction sender differs from the supplied wallet address.');
      }
      if (record.status === 'PENDING' || record.status === 'UNKNOWN') {
        await checkBlock(block.number, block.hash);
        return {status: record.status, chainId: 56, hash};
      }

      await verifyProfile({sender}, block);
      const report = await summarizeActivity(record, block, sender);
      await checkBlock(block.number, block.hash);
      return report;
    }

    async function summarizeActivity(record, block, wallet) {
      const {tx, receipt, hash, included} = record;
      if (tx.to !== null && !ADDRESS.test(tx.to)) throw new Error('The transaction destination is unavailable.');
      const action = record.status === 'FINALIZED'
        ? describeActivity(tx, receipt, wallet, registry.toLowerCase(), receiptContract?.toLowerCase()) : null;
      async function asset(movement) {
        const {token, amount} = movement;
        const decimals = token === null || token === USDT ? 18 : await tokenDecimals(token, receipt.blockNumber);
        return {token, symbol: token === null ? 'BNB' : token === USDT ? 'USDT' : null,
          amountRaw: amount.toString(), decimals, amount: decimals === null ? null : formatAmount(amount, decimals)};
      }
      const [spent, received] = await Promise.all([action?.spent ? asset(action.spent) : null,
        action?.received ? asset(action.received) : null]);
      if (action?.launch && received.decimals === null && receipt.blockNumber !== block.number) {
        const value = await tokenDecimals(received.token, block.number);
        if (value !== null) {
          received.currentDecimals = {value, blockNumber: block.number, blockHash: block.hash.toLowerCase()};
        }
      }
      const fee = networkFee(receipt);
      const timestamp = QUANTITY.test(included.timestamp) && BigInt(included.timestamp) <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(BigInt(included.timestamp)) : null;
      return {
        status: action ? 'OBSERVED' : record.status === 'REVERTED' ? 'REVERTED' : 'OUT_OF_SCOPE',
        assurance: 'RPC_FINALIZED_READ', chainId: 56, hash, sender: tx.from.toLowerCase(), target: tx.to?.toLowerCase() ?? null,
        transactionBlock: receipt.blockNumber, transactionBlockHash: receipt.blockHash.toLowerCase(), timestamp,
        holderCheckedAtBlock: block.number, feeWei: fee?.toString() ?? null,
        feeBnb: fee === null ? null : formatAmount(fee, 18),
        action: action ? {kind: action.kind, recipient: action.recipient ?? null, spent, received,
          ...(action.launch ? {launch: action.launch} : {})} : null,
      };
    }

    async function recentActivity(profile, findHashes) {
      const block = await finalized();
      await verifyProfile(profile, block);
      const wallet = profile.sender.toLowerCase();
      const hashes = await findHashes(wallet, MAX_CANDIDATES);
      if (!Array.isArray(hashes) || hashes.length > MAX_CANDIDATES || hashes.some(hash => !HASH.test(hash))) {
        throw new Error('The wallet history returned invalid transaction hashes.');
      }
      const unique = [...new Set(hashes.map(hash => hash.toLowerCase()))];
      const candidates = await Promise.allSettled(unique.map(async hash => {
        const record = await readTransaction(hash, block);
        if (!record.receipt || (record.tx.from.toLowerCase() !== wallet && record.tx.to?.toLowerCase() !== wallet) ||
            !QUANTITY.test(record.tx.transactionIndex) || record.tx.transactionIndex !== record.receipt.transactionIndex) return null;
        const position = (BigInt(record.receipt.blockNumber) << 256n) + BigInt(record.tx.transactionIndex);
        return {record, position};
      }));
      const verified = candidates.flatMap(candidate => candidate.status === 'fulfilled' && candidate.value ? [candidate.value] : []);
      verified.sort((a, b) => a.position > b.position ? -1 : a.position < b.position ? 1 : 0);
      const ambiguous = new Set(verified.filter((item, index) => verified[index + 1]?.position === item.position).map(item => item.position));
      const summaries = await Promise.allSettled(verified.filter(item => !ambiguous.has(item.position)).slice(0, ACTIVITY_LIMIT)
        .map(item => summarizeActivity(item.record, block, wallet)));
      const entries = summaries.flatMap(summary => summary.status === 'fulfilled' ? [summary.value] : []);
      await checkBlock(block.number, block.hash);
      return {status: 'ACTIVITY', entries, partial: verified.length !== unique.length || ambiguous.size > 0 || entries.length !== summaries.length};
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

    return {setup, setupWallet, setupName, check, inspectActivity, recentActivity};
  }

  return {createVerifier, compareApproved, normalizeSwapRule, compareSwapRule, formatAmount, USDT, TRANSFER, OPENFOUR_CORE};
});
