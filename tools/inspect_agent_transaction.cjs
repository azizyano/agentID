const {parseArgs} = require('node:util');
require('../apps/web/dist/config.js');
const {createVerifier} = require('../apps/web/dist/swap/checker.js');

const rpcUrl = 'https://bsc-rpc.publicnode.com/';
const readMethods = new Set(['eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionByHash',
  'eth_getTransactionReceipt', 'eth_call']);

async function publicRead(method, params = []) {
  if (!readMethods.has(method)) throw new Error('Unsupported RPC read.');
  try {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: {'Content-Type': 'application/json'},
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
    });
    if (response.ok) {
      const payload = await response.json();
      if (payload?.jsonrpc === '2.0' && payload.id === 1 && !payload.error && Object.hasOwn(payload, 'result')) {
        return payload.result;
      }
    }
  } catch {
    // Report a bounded error without printing provider response bodies.
  }
  throw new Error('The public BNB Chain RPC could not complete the read.');
}

async function main() {
  const usage = 'Usage: node tools/inspect_agent_transaction.cjs <hash-or-BscScan-link> [--wallet <public-address>]';
  let args;
  try {
    args = parseArgs({allowPositionals: true, options: {wallet: {type: 'string'}, help: {type: 'boolean', short: 'h'}}});
  } catch {
    console.error(usage);
    return 2;
  }
  if (args.values.help || args.positionals.length !== 1) {
    console[args.values.help ? 'log' : 'error'](usage);
    return args.values.help ? 0 : 2;
  }

  try {
    const {officialRegistry, contractAddress} = globalThis.VERIABSTAIN_CONFIG;
    const verifier = createVerifier(publicRead, officialRegistry, contractAddress);
    const report = await verifier.inspectActivity(args.positionals[0], args.values.wallet);
    console.log(JSON.stringify(report, null, 2));
    return report.status === 'OBSERVED' ? 0 : 1;
  } catch (error) {
    console.error(JSON.stringify({status: error.code === 'NO_AGENT_ID' ? 'NO_AGENT_ID' : 'CHECK_FAILED', message: error.message}));
    return 2;
  }
}

main().then(code => {process.exitCode = code;});
