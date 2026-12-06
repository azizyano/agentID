# Existing VeriAbstain receipt console

This static interface supports the deployed BSC receipt MVP. The
[compatibility demo](dist/compatibility/index.html) displays a fixed saved
comparison and exports Markdown. The full checker for private case imports
runs locally. See the [active specification](../../docs/PROJECT_SPEC.md).
The owner hosts the existing preview on Vercel. Updates require separate
hosting approval.

## Preview locally

```powershell
.\.venv\Scripts\python.exe -m http.server 4173 --bind 127.0.0.1 --directory apps\web\dist
```

Open `http://127.0.0.1:4173`. Use any browser for the Agentic Wallet prompt or
a compatible extension for the connected-wallet flow.

Open `http://127.0.0.1:4173/compatibility/index.html` to try the public demo
without a wallet. After changing a shared sample, regenerate its static
report from the repository root with
`..venv\Scripts\python.exe tools\veriabstain.py compat-ui --export-demo`.
The report test checks that it matches the local checker.

The page makes only read-only wallet-provider calls on startup. Connecting,
switching networks, and recording a receipt each require an explicit user
action. The write request is fixed to BSC mainnet, the deployed contract, exact
locally generated calldata, and zero native value. The selected wallet handles
transaction confirmation.

The receipt and unique-holder counts load from the same finalized BNB Chain
block through the public RPC. They are available without a connected wallet.
Use **Refresh counts** to read a newer block. Unavailable or inconsistent
data displays a dash and a status message.

When both Binance Wallet and MetaMask are detected, choose a provider next
to **Connect wallet**. The console uses EIP-6963 announcements and injected
providers. It shows the selected provider and the full address returned by
that wallet, with a selector when the wallet exposes multiple accounts.
**Disconnect** clears the local address selection and
any prepared receipt in the current tab. It preserves unresolved transactions.
To end the wallet's site permission, use the wallet's connected-sites settings.
An Agent ID claim creates or binds a separate Agentic Wallet. **Run integrity
check** checks the selected address's registry balance on BNB Chain. The
deployed receipt contract applies the same requirement to the sender.
[Binance claim flow](https://web3.binance.com/en/dev-docs/products/agentic-wallet/ai-pro#came-from-the-agent-id-campaign)

## Binance Agentic Wallet

1. Use the AI icon in the Binance App to open AI Pro and sign in to your
   Agentic Wallet. Binance documents built-in wallet tools for AI Pro accounts.
   This custom call also needs active Developer Mode in the Binance App.
   [AI Pro setup](https://web3.binance.com/en/dev-docs/products/agentic-wallet/ai-pro) · [Developer Mode](https://web3.binance.com/en/dev-docs/products/agentic-wallet/use-cases/developer-mode)
2. Select **Prepare a receipt** and enter a `.ai` name or a public BSC
   address, then select **Prepare prompt**. A name resolves on BNB Chain.
   From Wallet activity, **Prepare a receipt** carries over the verified
   public address. If a browser wallet is connected, use **Use a different
   Agentic Wallet** to choose another name or address.
   The browser checks the deployed contract, registry and holder eligibility
   through BNB Chain RPC, and simulates the exact zero-value call. It also
   shows an independent network fee estimate for that call using the current
   BNB Chain RPC gas price. The estimate can change and does not represent a
   Binance quote or fee cap. The manual flow works without a browser wallet.
3. Select **Copy receipt preview prompt** and paste it into the same AI Pro
   chat. You can also use an agent already connected through Binance's official
   skill or copy the preview command for the official CLI. Keep VeriAbstain open.
4. Check the preview for the exact sender, contract, calldata, chain and zero
   BNB, an acceptable Binance-displayed fee, and no warnings or unexpected
   balance, allowance or authority changes. Binance returns the
   `requireConfirmation` flag. With `false`, requesting execution can
   broadcast directly. Stop at preview unless the flag is `true`, every
   required check passes, and both the preview and the snapshot are fresh.
   The prompt starts in preview-only mode. The next step requires your
   explicit approval of the exact preview and subsequent Binance App approval.
   [Binance external signing reference](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/external-sign.md)
5. After approving in the Binance App, paste the public transaction hash into
   **Verify finalized receipt**. The page checks it against the original
   prepared call. While a result is unknown, check the same hash or reconcile
   wallet activity before preparing another receipt.

Only a successful on-chain call from an Agent ID holder can change the
contract's unique-holder count. The first holder receipt was finalized on
BNB Chain. The separate App approval flow still needs a live walkthrough.
[First finalized receipt](https://bscscan.com/tx/0x03a733efa8f55ad792a6e6df413e56e193572c8127fe78f1c1037b51ceff7b2d)

## Rebuild pinned configuration

```powershell
node tools\build_mvp_ui.cjs --output apps\web\dist\config.js
```

The generator recompiles the reviewed Solidity source and links the official
Agent ID registry immutable before emitting the exact expected runtime. It
refuses bytecode or compiler-setting drift.

## Existing Vercel deployment reference

Follow these steps only with approval to update the hosted receipt console.

1. Push `apps/web` to your Git repository, including `dist/config.js` and the other
   files in `dist`.
2. Import your repository in Vercel and set **Root Directory** to `apps/web`.
   The included configuration selects **Other**, an empty build command, and
   `dist` as the output directory. Leave environment variables empty.
3. Deploy and check the production compatibility demo at
   `/compatibility/index.html`. Then open the receipt console in a browser
   with the wallet that holds
   the Agent ID. Check that the runtime and holder checks pass and that the
   reviewed digests match the receipt request. Review the contract destination,
   0 BNB value, and network gas in the wallet.
4. Have one willing Agent ID holder complete the flow and check for a finalized
   receipt before sharing the campaign link. If the app shows **Check previous
   transaction**, use it to reconcile the existing request.

## Receipt console scope

- Connect an injected EIP-1193 wallet.
- Require BNB Smart Chain mainnet.
- Show live receipt and unique-holder counts.
- At a finalized block, compare the exact deployed runtime, official registry
  binding, and current Agent ID balance.
- Canonically hash the locally constructed integrity observation and assessment.
- Simulate and request one zero-value `recordAssessment(bytes32,bytes32)` call.
- Reconcile the exact transaction against finalized state and refresh progress.

The receipt attributes two digests to the recording wallet. The console
includes no backend, account system, credential handling or private uploads.

## Wallet activity and swap comparison

1. Open **Look up an Agent ID** from the homepage. Enter a `.ai` name,
   a public address, or a finalized transaction the wallet sent. The
   page verifies the selected holder and reads its public activity.
2. A lookup stays in this browser until you switch or use **Forget saved
   wallet**. If you already connected a browser wallet and have no saved
   selection, Wallet activity can load the connected holder automatically.
   It confirms the account with the wallet after navigation. **Connect wallet**
   and **Disconnect wallet** are available on Wallet activity. **Prepare a
   receipt** passes only the public address to the receipt form on this site.
3. Review the transaction summaries and sender gas fees. Open **Compare a
   specific USDT buy** if you want to compare a buy with the approved USDT
   spend, output contract, and optional minimum received.
4. Open **Set a buy rule**, then choose **USDT buy** or **OpenFour launch
   buy (BNB)**. Enter the maximum trade spend, exact token contract and
   optional minimum received. Each wallet and buy type has its own rule
   in this browser. The BNB rule compares the event-reported payment,
   with network gas displayed separately.
5. Open **Review launch trade** on a supported activity row. The card shows
   the actual token fill, BNB sent, event-reported payment, trade fees and
   network gas. A refund stays unverified with the current receipt data.
   Use **Review an older launch trade** to check a hash from the same wallet.
   **Download evidence** saves the public receipt summary and its SHA-256
   digest. The file omits local rule inputs and the rule result.

**Try a public launch trade** replays an existing buy without connecting a
wallet, changing a saved wallet or applying a local buy rule.
Amounts in the activity summary may be rounded. The expanded review retains
exact values and raw token units. When the trade-block precision is unavailable,
the card labels a token count scaled using current finalized decimals. A saved
token minimum still requires the trade-block precision.

The page sends the public address to Binplorer for up to eight indexed
transaction hashes. Public BNB Chain RPC reconciles the selected wallet,
receipts and canonical blocks before the page sorts and displays up to three
finalized results. The development history endpoint uses Binplorer's public
quota. Confirm an appropriate production quota before a wider release.
Internal transfers, unindexed entries and private orders are outside this
history. [Binplorer API limits](https://github.com/amilabs/Binplorer/wiki/Binplorer-API)

The browser hashes Agent ID labels locally with [js-sha3 v0.9.3](https://github.com/emn178/js-sha3/tree/v0.9.3).
The source and MIT license are included under `dist/vendor`.
