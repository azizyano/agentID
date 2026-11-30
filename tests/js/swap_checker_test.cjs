const assert = require('node:assert/strict');
const test = require('node:test');
const swap = require('../../apps/web/dist/swap/checker.js');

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

function fixture({sender = wallet, holder = true, pending = false, extra = [], noHistory = false, inconsistent = false} = {}) {
  const calls = [];
  const outgoing = transfer(swap.USDT, wallet, router, 10n * 10n ** 18n);
  const output = transfer(token, router, wallet, 2_500_000n);
  function request(method, params = []) {
    calls.push([method, params]);
    const [first, second] = params;
    switch (method) {
      case 'eth_chainId': return '0x38';
      case 'eth_getBlockByNumber': return first === included.number
        ? (inconsistent ? {...included, hash: hash('9')} : included)
        : finalized;
      case 'eth_getLogs': {
        assert.equal(first.toBlock, finalized.number);
        assert.deepEqual(first.topics, [swap.TRANSFER, addressWord(wallet)]);
        return noHistory ? [] : [{...outgoing, blockNumber: included.number, logIndex: '0x2', transactionHash: swapHash}];
      }
      case 'eth_getTransactionByHash':
        return {hash: first, from: first === setupHash ? wallet : sender, to: router, value: '0x0', blockNumber: included.number, blockHash: included.hash};
      case 'eth_getTransactionReceipt':
        if (pending && first === swapHash) return null;
        return {transactionHash: first, from: first === setupHash ? wallet : sender, to: router, status: '0x1',
          blockNumber: included.number, blockHash: included.hash, gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00',
          logs: first === setupHash ? [] : [outgoing, output, ...extra]};
      case 'eth_call':
        if (first.to === registry) {
          assert.equal(second, finalized.number);
          assert.equal(first.data, '0x70a08231' + addressWord(wallet).slice(2));
          return word(holder ? 1n : 0n);
        }
        assert.equal(first.to, token);
        assert.equal(first.data, '0x313ce567');
        assert.equal(second, included.number);
        return word(6n);
      default: assert.fail(`Unexpected method ${method}`);
    }
  }
  return {reader: swap.createVerifier(request, registry), calls};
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
