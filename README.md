# Circle CCTP Bridge

A single-file web page that moves **USDC, EURC, cirBTC and WETH** between **Arc, Ethereum, Avalanche and Optimism** through Circle's own contracts:

- **USDC** goes through Circle **CCTP V2** (`depositForBurn`, then `receiveMessage` on the destination).
- **EURC, cirBTC and WETH** go through Circle's cross-chain token service, also called "CCTP for non-USDC" or CCTPx (`crossChainTransfer` on `CrossChainTokenService`).

It also moves **USDT between Ethereum and Optimism** through Tether's own **USDT0** (a LayerZero OFT, `send` on the USDT0 contract). On Ethereum USDT is locked in the USDT0 adapter, on Optimism it arrives as USD₮0, the USDT that Optimism uses now.

A standard transfer costs **no protocol fee**, so you pay only gas. Bridge apps typically charge 0.05–0.5% of every transfer. On large amounts that is real money: 0.25% of $100,000 is $250.

There is no backend, no account and no analytics. The page runs in your browser and your wallet signs every transaction.

> ⚠️ **Disclaimer: use entirely at your own risk.** This is an unaudited personal tool. It was written with an AI coding agent (Claude Code) and used with real funds on every route listed below, which makes it tested, not audited. The authors accept **no liability** for any loss of funds, bugs, misuse or abuse of this software, or for any damage arising from its use. You are solely responsible for every transaction you sign. Always try a small amount first.

Background: [How to live off a crypto loan, chapter 2.10](https://liberation.travel/live-off-crypto-loan-legally-pay-no-tax-2026/#aave-v4). The page was built to move Aave v4 positions between Arc, Ethereum and Avalanche cheaply.

## Routes

| Route | Protocol | Typical time |
|---|---|---|
| USDC: Avalanche → Arc | CCTP V2 | seconds |
| USDC: Avalanche → Ethereum | CCTP V2 | seconds |
| USDC: Ethereum → Arc | CCTP V2 | ~15–20 min standard, or seconds with "fast" (small fee) |
| USDC: Ethereum → Avalanche | CCTP V2 | ~15–20 min standard, or seconds with "fast" (small fee) |
| USDC: Arc → Ethereum | CCTP V2 | seconds |
| USDC: Optimism → Ethereum | CCTP V2 | ~15–20 min standard, or seconds with "fast" (small fee) (new, not yet used with real funds) |
| USDC: Ethereum → Optimism | CCTP V2 | ~15–20 min standard, or seconds with "fast" (small fee) (new, not yet used with real funds) |
| USDT: Ethereum → Optimism | USDT0 (LayerZero) | a few minutes (new, not yet used with real funds) |
| USDT: Optimism → Ethereum | USDT0 (LayerZero) | a few minutes (new, not yet used with real funds) |
| EURC: Ethereum → Arc | CCTPx | ~15–20 min standard, or faster with "fast" |
| EURC: Arc → Ethereum | CCTPx | seconds to minutes |
| cirBTC: Ethereum → Arc | CCTPx | ~15–20 min standard, or faster with "fast" |
| cirBTC: Arc → Ethereum | CCTPx | seconds to minutes |
| WETH: Ethereum → Arc | CCTPx (with optional ETH → WETH wrap) | ~15–20 min standard, or faster with "fast" |
| WETH: Arc → Ethereum | CCTPx | seconds to minutes |

The time is mostly Circle's attestation. Transfers that start on Ethereum or Optimism wait for finality unless you choose "fast".

Circle does not bridge EURC to or from Optimism. To move EURC from Optimism, swap it to USDC there first.

The USDT route on Optimism takes only USD₮0 (`0x01bF…1071`). The old bridged USDT on Optimism (`0x94b0…8e58`, which came over the Optimism standard bridge) is a different token, and USDT0 cannot move it. Swap it to USD₮0 on Optimism first. Exchanges are dropping it: Kraken, for example, stopped deposits of the old token on Optimism on 9 November 2026.

## How to run it

Wallet extensions do not inject into `file://` pages reliably, so serve the folder locally:

```bash
git clone https://github.com/wilderko/circle-cctp-bridge.git
cd circle-cctp-bridge
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open <http://127.0.0.1:8000> in a browser with **Rabby** or **MetaMask**. Ideally use a hardware wallet as the signer.

## How a transfer works

1. Pick the **route** and the **recipient**. The recipient is the connected wallet by default. To send to another address of yours, add it under "My other addresses" first.
2. **Connect wallet.** The page switches your wallet to the source network and checks Circle's contracts on-chain.
3. Enter the **amount** (or click MAX) and click **Get fee**.
4. **Approve** the exact amount, then **Send**.
5. If you sign the mint yourself (the default), the page waits for Circle's attestation and then switches your wallet to the destination network. There you sign `receiveMessage`, the mint. You need a little gas on the destination network for that: ETH on Ethereum and Optimism, USDC on Arc, AVAX on Avalanche.

For EURC, cirBTC and WETH you can instead untick "I sign the mint myself". Circle then delivers the tokens for a forwarding fee, which you pay in the source network's gas token.

**USDT routes have no mint step.** The LayerZero fee that you pay with the transfer already covers delivery, so you sign nothing on the destination network and need no gas there. From Optimism no approval is needed either, because the USDT0 contract burns the tokens directly. On Ethereum, USDT refuses to change an existing allowance to another non-zero amount, so if an old allowance is left over, the page first asks you to sign an approval of 0. The page shows a [LayerZero Scan](https://layerzeroscan.com) link to track the transfer.

**Closed the page before the mint?** The transfer is not lost. Open the page again, pick the same route, connect, and paste the source-chain transaction hash under **Finish a pending transfer**.

## Safety features

- **On-chain contract checks before every transfer.** For USDC it checks `TokenMessengerV2.localMinter()`. For EURC, cirBTC and WETH it checks `CrossChainTokenService.resolveTokenManager()` and `resolveTokenAddress()` against the addresses in the code. For USDT it checks on both networks that each USDT0 contract holds the expected token, uses the LayerZero endpoint and accepts only the other one as its peer.
- **Recipient allowlist.** The recipient is either the connected wallet or an address from your own address book, which is stored only in your browser. There is no free-text recipient field, which protects against address poisoning (look-alike addresses planted in your transaction history).
- **Address book hardening.**
  - Entries are re-validated every time the page loads.
  - Labels are plain words only, so a label cannot pretend to be an address or "This wallet".
  - Token and Circle contract addresses are refused as recipients.
- **Extra confirmation for other addresses.** Before funds go to an address other than the connected wallet, the page shows the full address in a confirmation dialog. It also warns if that address is a smart contract on the destination network.
- **One action at a time.** All buttons are locked while a transaction is pending, so a double click cannot send twice.
- **Limit checks.** An amount above Circle's limits is refused before you sign anything, see [Transfer limits](#transfer-limits).
- **Exact approvals.** The page never asks for an unlimited allowance.
- **Fee guards.**
  - A Circle USDC fee above 0.2% is refused.
  - For EURC, cirBTC and WETH the page fetches a fresh quote right before sending. It refuses a fee that jumped by more than 50%, and asks for confirmation above a small threshold.
  - For USDT the page asks the USDT0 contract how much will arrive. It refuses a USDT0 fee above 0.05% (it is 0 today). It sets that amount as the minimum to receive, so the transfer reverts rather than delivers less. Right before sending it fetches the LayerZero fee again, with the same 50% jump limit.
  - Each quote is used only once.
- **Safe resume.** "Finish a pending transfer" checks with Circle that the transfer really goes from and to the networks of the selected route before switching networks. It stops after 2 minutes if Circle does not know the hash.
- **Gas reserve on Arc.** USDC is the gas token on Arc, so 1 USDC always stays behind. This is checked again right before sending.
- **Strict Content-Security-Policy.**
  - No inline scripts.
  - Scripts load only from this folder and the pinned library.
  - Network requests can go only to Circle's API and the public RPC endpoints of the four networks.
  - Wallet extensions such as Rabby and MetaMask still work.
- **Pinned library.** ethers.js 6.13.2 is pinned with a Subresource Integrity hash.
- **No embedding.** The page refuses to run inside a frame of another site (clickjacking).

### Good practice

- Run it from a clone of this repository, not from a copy hosted by someone else. A modified copy could send funds anywhere.
- Smart contract wallets (for example a Safe) can have a different address, or no deployment at all, on another network. Bridge to them only if you know the address exists on the destination.
- Read what your wallet shows before signing: the contract, the amount and, for the transfer, the value of the native fee.

## Fees

- **USDC, standard:** 0 protocol fee. You pay gas on the source network, plus gas for the mint on the destination network.
- **USDC, fast (from Ethereum or Optimism only):** Circle's current fast-transfer fee, fetched live. It was about 0.25 bps when this was written. The page allows up to 2× that, so a small fee change does not fall back to a standard transfer.
- **EURC, cirBTC, WETH:** 0 protocol fee when you sign the mint yourself. If Circle mints for you, there is a forwarding fee in the source network's gas token. The page always shows the quote before you sign.
- **USDT (USDT0):** no USDT0 fee, the full amount arrives. You pay LayerZero's fee in ETH on the source network with the transfer. From Ethereum it is tiny (about 0.0000003 ETH). From Optimism it pays for the delivery on Ethereum, so it follows Ethereum gas prices: about 0.0002 ETH in November 2026, about 0.0036 ETH on 3 December 2026 with Ethereum gas at 11–16 gwei. The page sends 10% more than the quote so that a gas price change does not make the transfer fail. LayerZero refunds what it does not use.

## Transfer limits

Circle's contracts limit how much can be sent. The page reads the limits live, shows them under the amount and warns while you type. **Get fee** and **Send** read them again and refuse an amount that cannot go through. MAX fills in at most what fits in one transfer.

| Limit | Where it is | On 23 December 2026 |
|---|---|---|
| USDC per transfer | `TokenMinterV2.burnLimitsPerMessage` | 10,000,000 USDC on all four networks |
| cirBTC per transfer | `TokenManager.maxTransferAmount` | 9 cirBTC |
| WETH per transfer | `TokenManager.maxTransferAmount` | 500 WETH |
| EURC per transfer | `TokenManager.maxTransferAmount` | 862,068.965517 EURC |
| Net flow per time window (EURC, cirBTC, WETH) | `TokenManager.rateLimit`, `rateLimitWindow`, `rateLimitState` | 135 cirBTC, 2,500 WETH, 4,310,344.827586 EURC per 6 hours |
| What Circle can still mint on the destination | `minterAllowance` of the token | changes with every mint |
| WETH available on Ethereum | WETH balance of the TokenManager, because WETH is locked there, not burned | changes with every transfer |
| USDC fast transfer allowance | Circle's API, not a contract | changes all the time; above it the transfer is only slower |

- **The time window is shared by all users** and counted separately on each network. It is the difference between what arrived and what left, so transfers in the opposite direction free up room. The windows are fixed (00:00, 06:00, 12:00 and 18:00 UTC for 6 hours), not rolling.
- **The destination has its own window.** If it is full, the transfer leaves but the mint fails until the window resets. The page warns about this and asks before sending. The transfer is not lost: finish it later under "Finish a pending transfer".
- **Other checks:** paused contracts, routes that Circle has switched off, and a sender or recipient on Circle's blocklist.
- **USDT0** reports its own limits, which the page checks when it fetches the fee.

If the limits cannot be read, the page does not send.

## Contract addresses

The Circle contracts have the same address on Ethereum, Arc, Avalanche and Optimism:

| Contract | Address |
|---|---|
| TokenMessengerV2 (USDC) | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` |
| TokenMinterV2 | `0xfd78EE919681417d192449715b2594ab58f5D002` |
| MessageTransmitterV2 | `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64` |
| CrossChainTokenService | `0x431871229103b780868f8C6BB820cd16ECf942BC` |

The page reads the limits through [Multicall3](https://www.multicall3.com) (`0xcA11bde05977b3631167028862bE2a173976CA11`), a public read helper that never touches funds.

Tokens:

| Token | Ethereum | Arc | Avalanche | Optimism |
|---|---|---|---|---|
| USDC | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | `0x3600000000000000000000000000000000000000` (ERC-20 interface of native USDC) | `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E` (native, not USDC.e) | `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85` (native, not USDC.e) |
| EURC | `0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c` | `0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1` | – | – |
| cirBTC | `0x72DFB2E44f59C5AD2bAFE84314E5b99a7cd5075E` | `0x171A4217b86A807A64eB94757Db6849fb4bDbAA0` | – | – |
| WETH | `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` | `0x128cC466B61f542da60c70e3aA11c10e19B84EDB` | – | – |

Fake cirBTC tokens circulate on Arc, so compare the address before you trade or bridge.

USDT0 (Tether), LayerZero endpoint IDs 30101 (Ethereum) and 30111 (Optimism):

| Contract | Ethereum | Optimism |
|---|---|---|
| Token | USDT `0xdAC17F958D2ee523a2206206994597C13D831ec7` | USD₮0 `0x01bFF41798a0BcF287b996046Ca68b395DbC1071` |
| USDT0 OFT (spender / `send`) | OFT adapter `0x6C96dE32CEa08842dcc4058c14d3aaAD7Fa41dee` (locks USDT) | OFT `0xF03b4d9AC1D5d1E7c4cEf54C2A313b9fe051A0aD` (mints and burns) |
| LayerZero EndpointV2 | `0x1a44076050125825900e736c501f859c50fE728c` | `0x1a44076050125825900e736c501f859c50fE728c` |

Official references: [Circle CCTP docs](https://developers.circle.com/cctp), [CCTP for non-USDC tokens](https://developers.circle.com/cctp/expanded-assets), [cirBTC addresses](https://developers.circle.com/assets/cirbtc-contract-addresses), [Arc RPC endpoints](https://docs.arc.io/arc/references/rpc-endpoints), [USDT0 deployments](https://docs.usdt0.to/technical-documentation/deployments), [USDT0 developer guide](https://docs.usdt0.to/technical-documentation/developer).

## Troubleshooting

- **"Circle returned an already expired quote" or a `QuoteExpired` revert:** quotes are valid for only a few blocks. Click **Send** again, because it fetches a fresh quote.
- **"Insufficient balance" on Arc:** USDC is both the token and the gas there. Leave some USDC for gas.
- **"This transfer has already been minted":** the mint already happened. Check the destination balance.
- **The wallet shows "Value diff −100%"** for tokens it has no price for, such as some BTC wrappers. Check the token address instead.
- **A cached old version of the page** (for example the route text does not match the selected route): reload with Ctrl+Shift+R. After changing `app.js`, bump the `?v=` in `index.html`.

## Files

- `index.html`: the page with its Content-Security-Policy.
- `app.js`: all the logic.
- `style.css`: the styles.

## Adding a route

Routes live in the `ROUTES` object in `app.js`. A USDC route needs only the two chains (`usdcRoute(src, dst, defaultFast)`). A USDT0 route (`usdt0Route(src, dst)`) needs the chain's entry in `USDT0`: the LayerZero endpoint ID, the token and the USDT0 OFT. A CCTPx route needs the token's `tokenId`, its TokenManager and the token addresses on both chains. You can list the token IDs from Circle's API (`GET https://iris-api.circle.com/v2/cctpx/tokens`). Check every new route with a small amount first.

## Reporting a security issue

Open an issue on GitHub. If the issue could put funds at risk, describe the problem in general terms first and leave out a working exploit.

## Disclaimer

This software is provided "as is", without warranty of any kind. Use it entirely at your own risk. The authors and contributors are **not liable** for any loss of funds, failed or stuck transfers, bugs, changes in Circle's contracts or APIs, misuse or abuse of this software by anyone, or any other damage arising from its use. Nothing here is financial, legal or tax advice. You are solely responsible for checking every transaction before you sign it.

## License

MIT, see [LICENSE](LICENSE).
