"use strict";

// Refuse to run inside a frame (clickjacking protection when the page is hosted somewhere).
if (window.top !== window.self) {
  document.body.textContent = "This page must not be embedded in another site. Open it directly.";
  throw new Error("framed");
}

const { ethers } = window;

// Circle contracts (same address on Ethereum, Arc, Avalanche and Optimism), see developers.circle.com
const CCTS = "0x431871229103b780868f8C6BB820cd16ECf942BC";               // CrossChainTokenService (non-USDC tokens)
const TOKEN_MESSENGER_V2 = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d"; // CCTP V2 for USDC
const TOKEN_MINTER_V2 = "0xfd78EE919681417d192449715b2594ab58f5D002";
const MESSAGE_TRANSMITTER = "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64";
const IRIS = "https://iris-api.circle.com";

const USDC_GAS_RESERVE = 1_000000n;   // on Arc USDC is also the gas token, so 1 USDC always stays behind
const usdcReserve = (r) => (r.src.chainId === 5042 ? USDC_GAS_RESERVE : 0n);
const MAX_USDC_FEE_BPS = 20;           // refuse if Circle ever asks more than 0.2 % for a USDC transfer
// Above these fees (in the source chain's gas token, 18 decimals everywhere) the page asks for confirmation.
const FEE_CONFIRM = { 1: ethers.parseEther("0.003"), 10: ethers.parseEther("0.003"), 5042: ethers.parseEther("3"), 43114: ethers.parseEther("0.2") };

const CHAINS = {
  1: { name: "Ethereum", hex: "0x1", rpc: "https://ethereum-rpc.publicnode.com", native: "ETH", explorer: "https://etherscan.io/tx/" },
  5042: { name: "Arc", hex: "0x13b2", rpc: "https://rpc.mainnet.arc.io", native: "USDC", explorer: "https://explorer.arc.io/tx/",
          add: { chainId: "0x13b2", chainName: "Arc", rpcUrls: ["https://rpc.mainnet.arc.io"],
                 nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 }, blockExplorerUrls: ["https://explorer.arc.io"] } },
  43114: { name: "Avalanche", hex: "0xa86a", rpc: "https://api.avax.network/ext/bc/C/rpc", native: "AVAX", explorer: "https://snowtrace.io/tx/",
          add: { chainId: "0xa86a", chainName: "Avalanche C-Chain", rpcUrls: ["https://api.avax.network/ext/bc/C/rpc"],
                 nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 }, blockExplorerUrls: ["https://snowtrace.io"] } },
  10: { name: "Optimism", hex: "0xa", rpc: "https://optimism-rpc.publicnode.com", native: "ETH", explorer: "https://optimistic.etherscan.io/tx/",
        add: { chainId: "0xa", chainName: "OP Mainnet", rpcUrls: ["https://mainnet.optimism.io"],
               nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: ["https://optimistic.etherscan.io"] } },
};

const USDC = {
  1: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  5042: "0x3600000000000000000000000000000000000000",   // ERC-20 interface of native USDC on Arc
  43114: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",  // native USDC, not the bridged USDC.e
  10: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",     // native USDC, not the bridged USDC.e
};
const DOMAIN = { 1: 0, 10: 2, 43114: 1, 5042: 26 };
// A standard transfer from these chains waits ~15–20 min for finality; from Arc and Avalanche it takes seconds.
const SLOW_FINALITY = new Set([1, 10]);
const usdcRoute = (src, dst, defaultFast) => ({
  kind: "usdc", symbol: "USDC", decimals: 6,
  src: { chainId: src, domain: DOMAIN[src], token: USDC[src] },
  dst: { chainId: dst, domain: DOMAIN[dst], token: USDC[dst] },
  tokenManager: TOKEN_MESSENGER_V2,   // spender for approve
  defaultFast, defaultSelfMint: true,
});

const WETH = { tokenId: "0x5c2cf12eccf48ab63313169ce192dc00af7c37a58bbc546ba4becf54df4962ea", manager: "0x8b86d0a92d779bbcc3208a98df0ab1926b3ac4dd",
               1: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", 5042: "0x128cC466B61f542da60c70e3aA11c10e19B84EDB" };
const CIRBTC = { tokenId: "0x3d26699fb5d40190fc3fa0dcbc1cd24e558355043c1997572ff9fd6efbb3fdca", manager: "0xa1db0fda2d1bfebe2e5701fe73b252bc2b25700e",
                 1: "0x72DFB2E44f59C5AD2bAFE84314E5b99a7cd5075E", 5042: "0x171A4217b86A807A64eB94757Db6849fb4bDbAA0" };
const EURC = { tokenId: "0x6ca9e29fa53becc29becaf4a90b9ca7a995ad4d2234880da13ca38c657fb241c", manager: "0x8c27579e24f9f19d96724e19fc059dacd1469e10",
               1: "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c", 5042: "0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1" };
const cctpxRoute = (t, symbol, decimals, src, dst, defaultFast) => ({
  kind: "cctpx", symbol, decimals, tokenId: t.tokenId, tokenManager: t.manager, circleToken: t !== WETH,
  src: { chainId: src, domain: DOMAIN[src], token: t[src] },
  dst: { chainId: dst, domain: DOMAIN[dst], token: t[dst] },
  defaultFast, defaultSelfMint: true,
});

// USDT between Ethereum and Optimism goes through Tether's USDT0 (a LayerZero OFT), see docs.usdt0.to.
// On Ethereum the OFT adapter locks USDT, on Optimism the OFT mints and burns USD₮0. No USDT0 fee,
// only LayerZero's fee in ETH on the source network. LayerZero delivers on the destination itself.
const LZ_ENDPOINT_V2 = "0x1a44076050125825900e736c501f859c50fE728c";   // same address on Ethereum and Optimism
const USDT0 = {
  1: { eid: 30101, token: "0xdAC17F958D2ee523a2206206994597C13D831ec7", oft: "0x6C96dE32CEa08842dcc4058c14d3aaAD7Fa41dee" },
  10: { eid: 30111, token: "0x01bFF41798a0BcF287b996046Ca68b395DbC1071", oft: "0xF03b4d9AC1D5d1E7c4cEf54C2A313b9fe051A0aD" },
};
const LEGACY_USDT_OP = "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58";   // old bridged USDT on Optimism, not USDT0
const MAX_USDT0_FEE_BPS = 5;           // USDT0 takes nothing today; refuse if it ever keeps more than 0.05 %
const LZ_SCAN = "https://layerzeroscan.com/tx/";
const usdt0Route = (src, dst) => ({
  kind: "usdt0", symbol: "USDT", decimals: 6,
  src: { chainId: src, ...USDT0[src] },
  dst: { chainId: dst, ...USDT0[dst] },
  tokenManager: USDT0[src].oft,        // spender for approve
  needsApproval: src === 1,            // the Ethereum adapter pulls USDT, the Optimism OFT burns USD₮0 directly
  defaultFast: false, defaultSelfMint: false,
});

const ROUTES = {
  usdc_av_arc: usdcRoute(43114, 5042, false),
  usdc_av_eth: usdcRoute(43114, 1, false),
  usdc_eth_arc: usdcRoute(1, 5042, true),
  usdc_eth_av: usdcRoute(1, 43114, true),
  usdc_arc_eth: usdcRoute(5042, 1, false),
  usdc_op_eth: usdcRoute(10, 1, false),
  usdc_eth_op: usdcRoute(1, 10, false),
  usdt_eth_op: usdt0Route(1, 10),
  usdt_op_eth: usdt0Route(10, 1),
  eurc_eth_arc: cctpxRoute(EURC, "EURC", 6, 1, 5042, false),
  eurc_arc_eth: cctpxRoute(EURC, "EURC", 6, 5042, 1, false),
  cirbtc_eth_arc: cctpxRoute(CIRBTC, "cirBTC", 8, 1, 5042, true),
  cirbtc_arc_eth: cctpxRoute(CIRBTC, "cirBTC", 8, 5042, 1, false),
  weth_eth_arc: { ...cctpxRoute(WETH, "WETH", 18, 1, 5042, true), canWrap: true },
  weth_arc_eth: cctpxRoute(WETH, "WETH", 18, 5042, 1, false),
};

// Tokens and bridge contracts must never be a recipient: tokens sent there are lost.
const NOT_A_RECIPIENT = new Set([CCTS, TOKEN_MESSENGER_V2, TOKEN_MINTER_V2, MESSAGE_TRANSMITTER,
  ...Object.values(USDC), WETH[1], WETH[5042], CIRBTC[1], CIRBTC[5042], EURC[1], EURC[5042],
  WETH.manager, CIRBTC.manager, EURC.manager,
  ...Object.values(USDT0).flatMap((u) => [u.token, u.oft]), LEGACY_USDT_OP, LZ_ENDPOINT_V2,
  ethers.ZeroAddress].map((a) => a.toLowerCase()));

const MESSENGER = [
  "function localMinter() view returns (address)",
  "function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)",
];
const ERC20 = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
];
const SERVICE = [
  "function resolveTokenManager(bytes32) view returns (address)",
  "function resolveTokenAddress(bytes32) view returns (address)",
  "function crossChainTransfer(bytes32 tokenId, uint256 amount, uint32 destinationDomain, bytes destinationAddress, bytes32 destinationCaller, uint32 minFinalityThreshold, (bytes signedQuote, address refundAddress) claim, bool autoExecuteHookData, bytes hookData) payable",
];
const SEND_PARAM = "(uint32 dstEid, bytes32 to, uint256 amountLD, uint256 minAmountLD, bytes extraOptions, bytes composeMsg, bytes oftCmd)";
const OFT = [
  "function token() view returns (address)",
  "function endpoint() view returns (address)",
  "function peers(uint32 eid) view returns (bytes32)",
  "function approvalRequired() view returns (bool)",
  `function quoteOFT(${SEND_PARAM} sendParam) view returns ((uint256 minAmountLD, uint256 maxAmountLD) limit, (int256 feeAmountLD, string description)[] fees, (uint256 amountSentLD, uint256 amountReceivedLD) receipt)`,
  `function quoteSend(${SEND_PARAM} sendParam, bool payInLzToken) view returns ((uint256 nativeFee, uint256 lzTokenFee))`,
  `function send(${SEND_PARAM} sendParam, (uint256 nativeFee, uint256 lzTokenFee) fee, address refundAddress) payable returns ((bytes32 guid, uint64 nonce, (uint256 nativeFee, uint256 lzTokenFee) fee), (uint256 amountSentLD, uint256 amountReceivedLD))`,
];

let provider, signer, me, quote, quotedFor;
const $ = (id) => document.getElementById(id);
const log = (m) => { $("log").textContent += m + "\n"; };
const route = () => ROUTES[$("route").value];
const fmtAddr = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const errText = (e) => revertText(e) || e.shortMessage || e.message || String(e);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

// ---------------------------------------------------------------- one action at a time

// Every action runs under a lock: all buttons are disabled until it finishes, so a double click
// cannot send two transactions. Actions only record which buttons should be enabled afterwards.
const BUTTONS = ["connect", "max", "wrap", "quote", "approve", "send", "resume", "abAdd"];
const want = { connect: true, max: true, abAdd: true, wrap: false, quote: false, approve: false, send: false, resume: false };
let busy = false;
function setBtn(id, on) { want[id] = on; if (!busy) $(id).disabled = !on; }
function applyButtons() {
  for (const id of BUTTONS) $(id).disabled = busy || !want[id];
  for (const id of ["route", "rcpt", "amt", "resumeHash"]) $(id).disabled = busy;
  const r = route();
  $("selfMint").disabled = busy || r.kind !== "cctpx";
  $("fast").disabled = busy || r.kind === "usdt0" || (r.kind === "usdc" && !SLOW_FINALITY.has(r.src.chainId));
  for (const b of document.querySelectorAll("#abList button")) b.disabled = busy;
}
async function run(fn) {
  if (busy) return;
  busy = true; applyButtons();
  try { await fn(); } catch (e) { log("ERROR: " + errText(e)); }
  finally { busy = false; applyButtons(); }
}
const onClick = (id, fn) => { $(id).onclick = () => run(fn); };

// ---------------------------------------------------------------- address book

const AB_KEY = "circle-cctp-bridge.addressBook";
// Labels are plain words only, so a label can never imitate an address or "This wallet".
const cleanLabel = (s) => String(s || "").replace(/[^\p{L}\p{N} ._-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24);
const badLabel = (s) => !s || /0x/i.test(s) || /wallet/i.test(s);

function validEntry(e) {
  try {
    const address = ethers.getAddress(String(e.address));
    const label = cleanLabel(e.label);
    if (badLabel(label) || NOT_A_RECIPIENT.has(address.toLowerCase())) return null;
    return { label, address };
  } catch { return null; }
}
function loadBook() {
  let raw = [];
  try { raw = JSON.parse(localStorage.getItem(AB_KEY) || "[]"); } catch { raw = []; }
  if (!Array.isArray(raw)) return [];
  const ok = raw.map(validEntry).filter(Boolean);
  if (ok.length !== raw.length) log(`Ignored ${raw.length - ok.length} invalid address book entr${raw.length - ok.length === 1 ? "y" : "ies"}.`);
  return ok;
}
function saveBook(b) {
  try { localStorage.setItem(AB_KEY, JSON.stringify(b)); } catch { log("Could not save the address book in this browser."); }
}
let book = loadBook();

function renderBook() {
  $("abList").textContent = "";
  book.forEach((e, i) => {
    const div = document.createElement("div"); div.className = "ab-item";
    const code = document.createElement("code"); code.textContent = `${e.label} — ${e.address}`;
    const del = document.createElement("button"); del.className = "small"; del.textContent = "Remove"; del.disabled = busy;
    del.onclick = () => { if (busy) return; book.splice(i, 1); saveBook(book); renderBook(); renderRecipients(); };
    div.append(code, del); $("abList").append(div);
  });
}

function renderRecipients() {
  const keep = $("rcpt").value;
  $("rcpt").textContent = "";
  const opt = (value, text) => { const o = document.createElement("option"); o.value = value; o.textContent = text; $("rcpt").append(o); };
  opt("self", me ? `This wallet — ${me}` : "This wallet (connect first)");
  book.forEach((e) => opt(e.address, `Saved: ${e.label} — ${e.address}`));
  if ([...$("rcpt").options].some((o) => o.value === keep)) $("rcpt").value = keep;
  showRecipientInfo();
}

function showRecipientInfo() {
  $("rcptInfo").textContent = $("rcpt").value === "self"
    ? "Funds arrive at the same address on the destination network."
    : "⚠️ Funds go to a different address than the connected wallet. Check that you control it on the destination network.";
}

$("abAdd").onclick = () => {
  if (busy) return;
  let a;
  try { a = ethers.getAddress($("abAddr").value.trim()); } catch { log("ERROR: not a valid address (check the checksum)."); return; }
  if (NOT_A_RECIPIENT.has(a.toLowerCase())) { log("ERROR: this is a token or bridge contract, not a wallet. Tokens sent there are lost."); return; }
  const label = cleanLabel($("abLabel").value);
  if (badLabel(label)) { log("ERROR: enter a short label with letters or digits only (no addresses, not \"wallet\")."); return; }
  if (book.some((e) => e.address.toLowerCase() === a.toLowerCase())) { log("This address is already in the address book."); return; }
  book.push({ label, address: a }); saveBook(book);
  $("abAddr").value = ""; $("abLabel").value = "";
  renderBook(); renderRecipients();
  log(`Added to the address book: ${label} — ${a}`);
};
$("rcpt").onchange = showRecipientInfo;

function recipient() {
  if (!me) throw new Error("Connect your wallet first.");
  const v = $("rcpt").value;
  if (v === "self") return { address: me, self: true, label: "this wallet" };
  const entry = book.find((e) => e.address === v);
  if (!entry) throw new Error("The recipient must be this wallet or an address from your address book.");
  return { address: ethers.getAddress(entry.address), self: false, label: entry.label };
}

// ---------------------------------------------------------------- transfer limits

// Circle can change every limit at any time, so the page always reads them from the contracts.
// USDC: TokenMinterV2 caps one burn. EURC, cirBTC and WETH: each token's TokenManager caps one transfer and
// the net flow (|in - out|) per fixed time window, separately on each network. The minting side also needs
// enough minter allowance (or, for a token that is locked rather than burned, enough locked tokens).
const MINTER = [
  "function burnLimitsPerMessage(address) view returns (uint256)",
  "function getLocalToken(uint32 remoteDomain, bytes32 remoteToken) view returns (address)",
  "function paused() view returns (bool)",
];
const MANAGER = [
  "function maxTransferAmount() view returns (uint256)",
  "function rateLimit() view returns (uint256)",
  "function rateLimitWindow() view returns (uint256)",
  "function rateLimitState() view returns (uint256 flowIn, uint256 flowOut, uint256 remainingInbound, uint256 remainingOutbound, uint256 epoch)",
  "function tokenManagerType() view returns (uint8)",
  "function paused() view returns (bool)",
];
const GUARDS = [
  "function paused() view returns (bool)",
  "function isSystemPaused() view returns (bool)",
  "function isTrustedDomain(uint32) view returns (bool)",
  "function remoteTokenMessengers(uint32) view returns (bytes32)",
  "function getMinFeeAmount(uint256) view returns (uint256)",
  "function denylistProvider() view returns (address)",
  "function isDenylisted(address) view returns (bool)",
  "function isBlacklisted(address) view returns (bool)",
  "function minterAllowance(address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
];
const LOCK_UNLOCK = 2n;                 // TokenManagerType: tokens are locked on this network, not burned
const NO_LIMIT = ethers.MaxUint256;     // how the contracts write "unlimited"
const minOf = (...v) => v.reduce((a, b) => (b < a ? b : a));

// All reads of one network that start together go out as a single Multicall3 call. The public RPC on Arc
// refuses bursts of requests, and this way all values also come from the same block.
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";   // same address on all four networks
const MULTICALL = ["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])"];
function batchReader(chainId) {
  const multicall = new ethers.Contract(MULTICALL3, MULTICALL, new ethers.JsonRpcProvider(CHAINS[chainId].rpc, chainId, { staticNetwork: true }));
  let queue = [];
  const flush = async () => {
    const batch = queue; queue = [];
    for (let attempt = 1; ; attempt++) {
      try {
        const results = await multicall.aggregate3(batch.map((q) => [q.to, true, q.data]));
        batch.forEach((q, i) => (results[i].success ? q.resolve(results[i].returnData) : q.reject(new Error(`A contract on ${CHAINS[chainId].name} did not answer (${q.to}).`))));
        return;
      } catch (e) {
        if (attempt === 3) { batch.forEach((q) => q.reject(e)); return; }
        await sleep(attempt * 1000);
      }
    }
  };
  return { call: ({ to, data }) => new Promise((resolve, reject) => {
    if (!queue.length) setTimeout(flush, 0);
    queue.push({ to, data, resolve, reject });
  }) };
}
const readers = {};
const reader = (chainId) => (readers[chainId] ??= batchReader(chainId));
const at = (chainId, address, abi) => new ethers.Contract(address, abi, reader(chainId));

// 1234567.5 -> "1,234,567.5"
function fmtUnits(v, decimals) {
  const [whole, frac] = ethers.formatUnits(v, decimals).split(".");
  return whole.replace(/\B(?=(\d{3})+$)/g, ",") + (frac && frac !== "0" ? "." + frac : "");
}
// Windows are fixed (timestamp / window), not rolling, so every one ends at a known time.
const windowEnd = (seconds) => new Date((Math.floor(Date.now() / 1000 / seconds) + 1) * seconds * 1000);
const fmtTime = (d) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fmtWindow = (s) => (s % 3600 === 0 ? `${s / 3600} h` : `${Math.round(s / 60)} min`);

// Everything the contracts enforce on this route that does not depend on the sender or the recipient.
async function readLimits(r) {
  const S = r.src.chainId, D = r.dst.chainId;
  const from = CHAINS[S].name, to = CHAINS[D].name;
  const blocked = [];   // reasons why no amount can be sent now
  const stop = (bad, why) => { if (bad) blocked.push(why); };
  const [srcMt, dstMt] = await Promise.all([S, D].map((c) => at(c, MESSAGE_TRANSMITTER, GUARDS).paused()));
  stop(srcMt, `Circle has paused CCTP on ${from}.`);
  stop(dstMt, `Circle has paused CCTP on ${to}.`);

  if (r.kind === "usdc") {
    const [perTransfer, srcPaused, srcToken, srcPeer, dstPaused, dstToken, dstPeer, mintable, minted, fastLeft] = await Promise.all([
      at(S, TOKEN_MINTER_V2, MINTER).burnLimitsPerMessage(r.src.token),
      at(S, TOKEN_MINTER_V2, MINTER).paused(),
      at(S, r.src.token, GUARDS).paused(),
      at(S, TOKEN_MESSENGER_V2, GUARDS).remoteTokenMessengers(r.dst.domain),
      at(D, TOKEN_MINTER_V2, MINTER).paused(),
      at(D, r.dst.token, GUARDS).paused(),
      at(D, TOKEN_MESSENGER_V2, GUARDS).remoteTokenMessengers(r.src.domain),
      at(D, r.dst.token, GUARDS).minterAllowance(TOKEN_MINTER_V2),
      at(D, TOKEN_MINTER_V2, MINTER).getLocalToken(r.src.domain, ethers.zeroPadValue(r.src.token, 32)),
      SLOW_FINALITY.has(S) ? readFastAllowance() : null,
    ]);
    stop(srcPaused || srcToken, `Circle has paused USDC burns on ${from}.`);
    stop(dstPaused || dstToken, `Circle has paused USDC mints on ${to}.`);
    stop(perTransfer === 0n || srcPeer === ethers.ZeroHash || dstPeer === ethers.ZeroHash ||
      minted.toLowerCase() !== r.dst.token.toLowerCase(), `Circle has switched off USDC transfers from ${from} to ${to}.`);
    return { blocked, perTransfer, mintable, fastLeft, readAt: new Date() };
  }

  const side = async (c, token, otherDomain) => {
    const m = at(c, r.tokenManager, MANAGER), svc = at(c, CCTS, GUARDS);
    const hasPause = r.circleToken || c !== 1;   // WETH on Ethereum is the plain WETH9 contract, it cannot be paused
    const [max, limit, window, state, type, paused, svcPaused, sysPaused, trusted, tokenPaused] = await Promise.all([
      m.maxTransferAmount(), m.rateLimit(), m.rateLimitWindow(), m.rateLimitState(), m.tokenManagerType(), m.paused(),
      svc.paused(), svc.isSystemPaused(), svc.isTrustedDomain(otherDomain), hasPause ? at(c, token, GUARDS).paused() : false]);
    stop(paused || svcPaused || sysPaused || tokenPaused, `Circle has paused ${r.symbol} transfers on ${CHAINS[c].name}.`);
    stop(!trusted, `Circle has switched off ${r.symbol} transfers between ${from} and ${to}.`);
    return { max, limit, window: Number(window), left: c === S ? state.remainingOutbound : state.remainingInbound, type };
  };
  const [src, dst] = await Promise.all([side(S, r.src.token, r.dst.domain), side(D, r.dst.token, r.src.domain)]);
  const token = at(D, r.dst.token, GUARDS);
  const locked = dst.type === LOCK_UNLOCK;
  const mintable = locked ? await token.balanceOf(r.tokenManager)
    : r.circleToken ? await token.minterAllowance(r.tokenManager) : NO_LIMIT;
  return { blocked: [...new Set(blocked)], perTransfer: src.max, out: src, in: dst, mintable, locked, readAt: new Date() };
}

// USDC only: how much Circle will still deliver before finality. It is an API value, not a contract limit,
// and running out only makes the transfer slower, so a failed request is ignored.
async function readFastAllowance() {
  try {
    const res = await fetch(`${IRIS}/v2/fastBurn/USDC/allowance`);
    const v = Number((await res.json()).allowance);
    return res.ok && Number.isFinite(v) && v >= 0 ? BigInt(Math.floor(v)) * 1_000000n : null;
  } catch { return null; }
}

// The most that can go through in one transfer right now.
const sendableNow = (L) => minOf(L.perTransfer, L.mintable, L.out ? L.out.left : NO_LIMIT, L.in ? L.in.left : NO_LIMIT);

// errors: the transfer would revert, or the tokens would be burned with no known time when they can be minted.
// warnings: the transfer works, but it would arrive later.
function judgeAmount(r, L, amount, fast) {
  const errors = [...L.blocked], warnings = [];
  const f = (v) => `${fmtUnits(v, r.decimals)} ${r.symbol}`;
  const from = CHAINS[r.src.chainId].name, to = CHAINS[r.dst.chainId].name;
  if (errors.length || amount <= 0n) return { errors, warnings };
  if (L.perTransfer === 0n) errors.push(`Circle has set the ${r.symbol} transfer limit on ${from} to 0, so nothing can be sent now.`);
  else if (amount > L.perTransfer) {
    const n = (amount + L.perTransfer - 1n) / L.perTransfer;
    errors.push(`The limit is ${f(L.perTransfer)} per transfer. Split it into ${n} transfers` +
      (n === 2n ? `, for example ${fmtUnits(L.perTransfer, r.decimals)} + ${fmtUnits(amount - L.perTransfer, r.decimals)}.` : ` of at most ${f(L.perTransfer)}.`));
  }
  if (L.out && amount > L.out.left)
    errors.push(`Only ${f(L.out.left)} can leave ${from} now. The limit resets at ${fmtTime(windowEnd(L.out.window))}.`);
  if (amount > L.mintable)
    errors.push(L.locked ? `Only ${f(L.mintable)} is available on ${to} to pay out this transfer.`
      : `Circle can mint only ${f(L.mintable)} on ${to} until it raises its minting allowance.`);
  // the room can be larger than the limit when more has left the destination than arrived there
  if (L.in && amount > L.in.left && amount > L.in.limit) errors.push(`${to} accepts at most ${f(L.in.limit)} per ${fmtWindow(L.in.window)}.`);
  else if (L.in && amount > L.in.left)
    warnings.push(`Only ${f(L.in.left)} can arrive on ${to} now. The mint may fail until the limit resets at ${fmtTime(windowEnd(L.in.window))}. ` +
      "The transfer would not be lost, you could finish it after that.");
  if (fast && L.fastLeft != null && amount > L.fastLeft)
    warnings.push(`Circle's allowance for fast transfers is down to ${f(L.fastLeft)}, so this one may take as long as a standard transfer.`);
  return { errors, warnings };
}

let limits = null;        // last limits read for the selected route
let limitsRun = 0;        // ignores answers that arrive after the route has changed

async function refreshLimits(r = route()) {
  const mine = ++limitsRun;
  if (r.kind === "usdt0") { limits = null; renderLimits(); return null; }
  try {
    const L = await readLimits(r);
    if (mine === limitsRun) { limits = L; renderLimits(); }
    return L;
  } catch (e) {
    if (mine === limitsRun) { limits = null; renderLimits("Could not read the transfer limits. Get fee tries again."); }
    throw new Error("Could not read the transfer limits from Circle's contracts, try again. " + errText(e));
  }
}
const refreshLimitsQuietly = () => refreshLimits().catch(() => {});

function renderLimits(problem) {
  const r = route(), L = limits, box = $("limits");
  box.textContent = "";
  const line = (text) => { const d = document.createElement("div"); d.textContent = text; box.append(d); };
  if (r.kind === "usdt0") line("USDT0 reports its own limits. They are checked when you click Get fee.");
  else if (problem) line(problem);
  else if (!L) line("Reading the transfer limits…");
  else {
    const f = (v) => (v === NO_LIMIT ? "no limit" : `${fmtUnits(v, r.decimals)} ${r.symbol}`);
    const from = CHAINS[r.src.chainId].name, to = CHAINS[r.dst.chainId].name;
    const flow = (x) => (x.limit === NO_LIMIT ? "no limit" : `${f(x.left)} (net limit ${fmtUnits(x.limit, r.decimals)} per ${fmtWindow(x.window)}, resets at ${fmtTime(windowEnd(x.window))})`);
    line(`Limit per transfer: ${f(L.perTransfer)}`);
    if (L.out) line(`Can leave ${from} now: ${flow(L.out)}`);
    if (L.in) line(`Can arrive on ${to} now: ${flow(L.in)}`);
    if (L.mintable !== NO_LIMIT) line(`${L.locked ? "Available" : "Circle can still mint"} on ${to}: ${f(L.mintable)}`);
    if (L.fastLeft != null) line(`Fast transfer allowance left: ${f(L.fastLeft)}`);
    line(`Read from Circle at ${fmtTime(L.readAt)}.`);
  }
  renderAmountCheck();
}

// Shows right under the amount whether it fits the limits.
function renderAmountCheck() {
  const r = route(), box = $("amtMsg"), text = $("amt").value.trim();
  let errors = [], warnings = [];
  let amount = 0n;
  if (text) {
    try { amount = ethers.parseUnits(text, r.decimals); if (amount < 0n) throw new Error(); }
    catch { amount = 0n; errors = [`Enter a number with at most ${r.decimals} decimals, with a dot and no spaces.`]; }
  }
  if (!errors.length && limits) ({ errors, warnings } = judgeAmount(r, limits, amount, $("fast").checked));
  box.textContent = [...errors.map((t) => "⛔ " + t), ...warnings.map((t) => "⚠️ " + t)].join("\n");
  box.className = errors.length ? "error" : "warn";
  $("amt").setAttribute("aria-invalid", String(errors.length > 0));
}
function setAmount(units, decimals) {
  $("amt").value = ethers.formatUnits(units, decimals);
  renderAmountCheck();
}
$("amt").oninput = renderAmountCheck;
$("fast").onchange = renderAmountCheck;
setInterval(() => { if (!busy && !document.hidden) refreshLimitsQuietly(); }, 60000);

// Lowers a balance to what one transfer can carry now, and says so.
function capToLimits(r, balance) {
  if (!limits) return balance;
  const cap = sendableNow(limits);
  if (balance <= cap) return balance;
  log(`The wallet holds ${fmtUnits(balance, r.decimals)} ${r.symbol}, but at most ${fmtUnits(cap, r.decimals)} ${r.symbol} fits in one transfer now.`);
  return cap;
}

// Reads the limits again and refuses an amount that cannot go through. Returns the warnings.
async function checkLimits(r, amount, to, fast) {
  if (r.kind === "usdt0") return [];
  const [L] = await Promise.all([refreshLimits(r), checkAccounts(r, to)]);
  const { errors, warnings } = judgeAmount(r, L, amount, fast);
  if (errors.length) throw new Error(errors.join(" "));
  return warnings;
}

// Circle's contracts refuse a blocked sender on the source and a blocked recipient on the destination.
// A blocked recipient is the worse case: the tokens would already be burned.
async function checkAccounts(r, to) {
  const listed = async (c, token, who) => {
    const checks = [];
    if (r.kind === "usdc" || r.circleToken) checks.push(at(c, token, GUARDS).isBlacklisted(who));
    else if (c !== 1) checks.push(at(c, token, GUARDS).isDenylisted(who));
    if (r.kind === "cctpx") checks.push(at(c, CCTS, GUARDS).denylistProvider().then((p) => at(c, p, GUARDS).isDenylisted(who)));
    return (await Promise.all(checks)).some(Boolean);
  };
  const [sender, messenger, receiver] = await Promise.all([
    listed(r.src.chainId, r.src.token, me),
    r.kind === "usdc" ? at(r.src.chainId, TOKEN_MESSENGER_V2, GUARDS).isDenylisted(me) : false,
    listed(r.dst.chainId, r.dst.token, to)]);
  if (sender || messenger) throw new Error(`Circle has blocked the connected wallet on ${CHAINS[r.src.chainId].name}.`);
  if (receiver) throw new Error(`Circle has blocked the recipient ${to} on ${CHAINS[r.dst.chainId].name}. The tokens could not be minted.`);
}

// Turns the contracts' custom errors into plain sentences. A limit can still be hit after the check,
// for example when someone else's transfer uses up the window first.
const REVERTS = new ethers.Interface([
  "error MaxTransferAmountExceeded(uint256 amount, uint256 maxAmount)",
  "error RateLimitExceeded(uint256 rateLimit, uint256 netFlow)",
  "error DenylistedAddress(address account)",
  "error UntrustedDomain(uint32 domain)",
  "error EnforcedPause()",
]);
function revertText(e) {
  const data = [e?.data, e?.info?.error?.data, e?.error?.data].find((d) => typeof d === "string" && d.length >= 10);
  let x = null;
  try { x = data && REVERTS.parseError(data); } catch { /* not one of these */ }
  if (!x) return "";
  const r = route(), f = (v) => `${fmtUnits(v, r.decimals)} ${r.symbol}`;
  switch (x.name) {
    case "MaxTransferAmountExceeded": return `The limit is ${f(x.args.maxAmount)} per transfer.`;
    case "RateLimitExceeded": return `Circle's limit of ${f(x.args.rateLimit)} net per time window is used up. Try again after it resets` +
      `${limits?.out ? ` at ${fmtTime(windowEnd(limits.out.window))}` : ""}. A transfer that has already left is not lost: use "Finish a pending transfer".`;
    case "DenylistedAddress": return `Circle has blocked the address ${x.args.account}.`;
    case "UntrustedDomain": return "Circle has switched off this route.";
    default: return "Circle has paused this contract. A transfer that has already left is not lost, finish it later.";
  }
}

// ---------------------------------------------------------------- route UI

function showRoute() {
  const r = route();
  const usdc = r.kind === "usdc";
  const info = $("routeInfo"); info.textContent = "";
  const line = (...parts) => {
    const div = document.createElement("div");
    for (const p of parts) {
      if (typeof p === "string") div.append(p);
      else { const c = document.createElement("code"); c.textContent = p.code; div.append(c); }
    }
    info.append(div);
  };
  line(`${r.symbol} ${CHAINS[r.src.chainId].name} `, { code: r.src.token }, ` → ${CHAINS[r.dst.chainId].name} `, { code: r.dst.token });
  if (usdc) {
    line("Approve for Circle TokenMessengerV2 ", { code: TOKEN_MESSENGER_V2 }, ", sent with depositForBurn. " +
      `You sign the mint on ${CHAINS[r.dst.chainId].name} yourself` +
      (r.src.chainId === 5042 ? ". 1 USDC always stays on Arc for gas." : ` (needs a little ${CHAINS[r.dst.chainId].native} for gas).`));
  } else if (r.kind === "usdt0") {
    const src = CHAINS[r.src.chainId], dst = CHAINS[r.dst.chainId];
    line(...(r.needsApproval
      ? ["Approve for Tether's USDT0 adapter ", { code: r.src.oft }, ", which locks the USDT and sends it"]
      : ["Sent with Tether's USDT0 contract ", { code: r.src.oft }, ", which burns the USD₮0 (no approval needed)"]),
      `. LayerZero delivers it on ${dst.name} by itself, you sign nothing there. The LayerZero fee is paid in ${src.native} on ${src.name}.`);
    if (r.dst.chainId === 10) line("It arrives as USD₮0 (USDT0), Tether's official USDT on Optimism.");
    else line("Only USD₮0 (USDT0). The old bridged USDT on Optimism ", { code: LEGACY_USDT_OP }, " cannot use this route.");
  } else {
    line("Approve for Circle TokenManager ", { code: r.tokenManager }, ", sent with CrossChainTokenService ", { code: CCTS },
      `. Any fee is paid in ${CHAINS[r.src.chainId].native} on ${CHAINS[r.src.chainId].name}.`);
  }
  $("fast").checked = r.defaultFast;
  $("selfMint").checked = r.defaultSelfMint;
  $("sym").textContent = r.symbol;
  quote = null; quotedFor = null;
  for (const id of ["wrap", "quote", "approve", "send", "resume"]) setBtn(id, false);
  $("acct").textContent = "";
  $("amt").value = "";
  limits = null; renderLimits(); refreshLimitsQuietly();
  applyButtons();
}
$("route").onchange = () => { if (!busy) showRoute(); };
renderBook(); renderRecipients(); showRoute();

function amountUnits() {
  return ethers.parseUnits(($("amt").value || "0").trim(), route().decimals);
}

async function ensureChain(chainId) {
  const c = CHAINS[chainId];
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: c.hex }] });
  } catch (e) {
    if (e.code === 4902 && c.add) {
      await window.ethereum.request({ method: "wallet_addEthereumChain", params: [c.add] });
    } else { throw e; }
  }
  provider = new ethers.BrowserProvider(window.ethereum);
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== chainId) throw new Error(`The wallet is not on ${c.name} (chainId ${net.chainId}).`);
  signer = await provider.getSigner();
  me = await signer.getAddress();
}

async function refreshBalances() {
  const r = route();
  const bal = await new ethers.Contract(r.src.token, ERC20, provider).balanceOf(me);
  const gas = await provider.getBalance(me);
  $("acct").textContent = `Sender: ${me} | ${r.symbol}: ${ethers.formatUnits(bal, r.decimals)} | ${CHAINS[r.src.chainId].native} (gas): ${ethers.formatEther(gas)}`;
  return bal;
}

async function checkArcReserve(r, amount) {
  if (!usdcReserve(r) || r.kind !== "usdc") return;
  const bal = await new ethers.Contract(r.src.token, ERC20, provider).balanceOf(me);
  if (bal < amount) throw new Error("Not enough USDC.");
  if (bal - amount < USDC_GAS_RESERVE / 2n) throw new Error("Keep at least 0.5 USDC on Arc for gas (USDC is the gas token there).");
}

// ---------------------------------------------------------------- actions

onClick("connect", async () => {
  if (!window.ethereum) throw new Error("No wallet found in this browser (Rabby, MetaMask…).");
  const r = route();
  await window.ethereum.request({ method: "eth_requestAccounts" });
  await ensureChain(r.src.chainId);
  // verify the bridge contracts on-chain before anything else
  if (r.kind === "usdc") {
    const lm = await new ethers.Contract(TOKEN_MESSENGER_V2, MESSENGER, provider).localMinter();
    if (lm.toLowerCase() !== TOKEN_MINTER_V2.toLowerCase()) throw new Error("TokenMessengerV2 check failed: " + lm);
  } else if (r.kind === "usdt0") {
    await verifyUsdt0(r);
  } else {
    const svc = new ethers.Contract(CCTS, SERVICE, provider);
    const tm = await svc.resolveTokenManager(r.tokenId);
    const ta = await svc.resolveTokenAddress(r.tokenId);
    if (tm.toLowerCase() !== r.tokenManager.toLowerCase()) throw new Error("TokenManager check failed: " + tm);
    if (ta.toLowerCase() !== r.src.token.toLowerCase()) throw new Error("Token check failed: " + ta);
  }
  renderRecipients();
  const bal = await refreshBalances();
  const reserve = r.kind === "usdc" ? usdcReserve(r) : 0n;
  await refreshLimitsQuietly();
  setAmount(capToLimits(r, bal > reserve ? bal - reserve : 0n), r.decimals);
  setBtn("quote", true); setBtn("resume", r.kind !== "usdt0"); setBtn("wrap", !!r.canWrap);
  setBtn("approve", false); setBtn("send", false);
  log(`Connected on ${CHAINS[r.src.chainId].name} as ${me}. ${r.kind === "usdt0" ? "USDT0" : "Circle"} contracts verified.`);
  if (r.kind === "usdt0" && r.src.chainId === 10) {
    const old = await new ethers.Contract(LEGACY_USDT_OP, ERC20, provider).balanceOf(me);
    if (old > 0n) log(`Note: this wallet also holds ${ethers.formatUnits(old, 6)} of the old bridged USDT (${LEGACY_USDT_OP}). USDT0 cannot move it. Swap it to USD₮0 on Optimism first.`);
  }
});

// Checks both USDT0 contracts against the addresses in the code, that they use the LayerZero endpoint,
// and that each one accepts only the other as its peer for this route.
async function verifyUsdt0(r) {
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const peer = (a) => ethers.zeroPadValue(a, 32);
  const src = new ethers.Contract(r.src.oft, OFT, provider);
  const dst = new ethers.Contract(r.dst.oft, OFT, new ethers.JsonRpcProvider(CHAINS[r.dst.chainId].rpc));
  const [token, endpoint, toPeer, approval, dstToken, dstEndpoint, backPeer] = await Promise.all([
    src.token(), src.endpoint(), src.peers(r.dst.eid), src.approvalRequired(),
    dst.token(), dst.endpoint(), dst.peers(r.src.eid)]);
  const where = CHAINS[r.src.chainId].name, there = CHAINS[r.dst.chainId].name;
  if (!same(token, r.src.token)) throw new Error(`USDT0 token check failed on ${where}: ${token}`);
  if (!same(endpoint, LZ_ENDPOINT_V2)) throw new Error(`LayerZero endpoint check failed on ${where}: ${endpoint}`);
  if (!same(toPeer, peer(r.dst.oft))) throw new Error(`USDT0 peer check failed on ${where}: ${toPeer}`);
  if (approval !== r.needsApproval) throw new Error(`USDT0 approval check failed on ${where}.`);
  if (!same(dstToken, r.dst.token)) throw new Error(`USDT0 token check failed on ${there}: ${dstToken}`);
  if (!same(dstEndpoint, LZ_ENDPOINT_V2)) throw new Error(`LayerZero endpoint check failed on ${there}: ${dstEndpoint}`);
  if (!same(backPeer, peer(r.src.oft))) throw new Error(`USDT0 peer check failed on ${there}: ${backPeer}`);
}

onClick("max", async () => {
  if (!me || !provider) throw new Error("Click 1. Connect wallet first.");
  const r = route();
  await ensureChain(r.src.chainId);
  const bal = await new ethers.Contract(r.src.token, ERC20, provider).balanceOf(me);
  await refreshLimitsQuietly();
  if (bal === 0n && r.canWrap) {
    // nothing wrapped yet: offer ETH minus a gas reserve
    const reserve = ethers.parseEther("0.012");
    const eth = await provider.getBalance(me);
    const v = capToLimits(r, eth > reserve ? eth - reserve : 0n);
    setAmount(v, 18);
    log(`MAX: ${ethers.formatEther(v)} ETH to wrap (0.012 ETH stays for gas).`);
  } else if (r.kind === "usdc") {
    const reserve = usdcReserve(r);
    const v = capToLimits(r, bal > reserve ? bal - reserve : 0n);
    setAmount(v, r.decimals);
    log(`MAX: ${ethers.formatUnits(v, r.decimals)} USDC` + (reserve ? " (1 USDC stays on Arc for gas)." : "."));
  } else {
    const v = capToLimits(r, bal);
    setAmount(v, r.decimals);
    log(`MAX: ${ethers.formatUnits(v, r.decimals)} ${r.symbol}.`);
  }
});

onClick("wrap", async () => {
  const r = route();
  if (!r.canWrap) throw new Error("Wrapping is only for the WETH Ethereum → Arc route.");
  await ensureChain(r.src.chainId);
  const amount = amountUnits();
  if (amount <= 0n) throw new Error("Enter the amount of ETH to wrap.");
  const eth = await provider.getBalance(me);
  if (eth - amount < ethers.parseEther("0.005")) throw new Error("Keep at least 0.005 ETH for gas.");
  const weth = new ethers.Contract(r.src.token, ["function deposit() payable"], signer);
  const tx = await weth.deposit({ value: amount });
  log("Wrap sent: " + CHAINS[r.src.chainId].explorer + tx.hash);
  await tx.wait();
  await refreshBalances();
  log("Wrap confirmed. Continue with 2. Get fee.");
});

onClick("quote", async () => {
  const r = route();
  await ensureChain(r.src.chainId);
  const amount = amountUnits();
  const to = recipient();
  const fast = $("fast").checked;
  const selfMint = $("selfMint").checked;
  if (amount <= 0n) throw new Error("Enter an amount.");
  setBtn("approve", false); setBtn("send", false);
  for (const w of await checkLimits(r, amount, to.address, fast)) log("⚠️ " + w);
  if (r.kind === "usdc") {
    await checkArcReserve(r, amount);
    const bal = await new ethers.Contract(r.src.token, ERC20, provider).balanceOf(me);
    if (bal < amount) throw new Error("Not enough USDC.");
    const fr = await fetch(`${IRIS}/v2/burn/USDC/fees/${r.src.domain}/${r.dst.domain}`);
    if (!fr.ok) throw new Error(await fr.text());
    const tiers = await fr.json();
    const tier = Array.isArray(tiers) && tiers.find((t) => t.finalityThreshold === (fast ? 1000 : 2000));
    if (!tier) throw new Error("Circle returned no fee for this transfer type.");
    const feeBps = Number(tier.minimumFee);           // in basis points, can be fractional
    if (!Number.isFinite(feeBps) || feeBps < 0 || feeBps > MAX_USDC_FEE_BPS)
      throw new Error(`Circle's fee looks wrong (${tier.minimumFee} bps). Refusing to send.`);
    const hundredths = BigInt(Math.ceil(feeBps * 100));
    // fast transfer: 2x headroom so a small fee change does not fall back to standard finality
    const maxFee = ((amount * hundredths + 999999n) / 1000000n) * (fast ? 2n : 1n);
    if (maxFee >= amount) throw new Error("The amount is too small, the fee would use it up.");
    // Arc's TokenMessengerV2 can require a minimum fee (0 today); the older ones on the other networks have no such check
    if (r.src.chainId === 5042 && maxFee < await at(5042, TOKEN_MESSENGER_V2, GUARDS).getMinFeeAmount(amount))
      throw new Error("The contract on Arc asks for a higher fee than Circle's API returned. Refusing to send.");
    quote = { usdc: true, maxFee };
    quotedFor = { key: $("route").value, amount, to: to.address, fast, selfMint: true };
    log(`Circle fee: at most ${ethers.formatUnits(maxFee, 6)} USDC (${fast ? "fast" : "standard"}, you sign the mint on ${CHAINS[r.dst.chainId].name}).`);
  } else if (r.kind === "usdt0") {
    const bal = await new ethers.Contract(r.src.token, ERC20, provider).balanceOf(me);
    if (bal < amount) throw new Error("Not enough USDT.");
    quote = await fetchUsdt0Quote(r, amount, to.address);
    quotedFor = { key: $("route").value, amount, to: to.address, fast, selfMint };
    const kept = amount - quote.received;
    log(`LayerZero fee: ${ethers.formatEther(quote.nativeFee)} ${CHAINS[r.src.chainId].native}. USDT0 fee: ${kept === 0n ? "none" : ethers.formatUnits(kept, 6) + " USDT"}. ` +
      `Arrives: ${ethers.formatUnits(quote.received, 6)} ${r.dst.chainId === 10 ? "USD₮0" : "USDT"} (the transfer reverts if less would arrive). Send fetches a fresh quote right before signing.`);
  } else {
    const bal = await new ethers.Contract(r.src.token, ERC20, provider).balanceOf(me);
    if (bal < amount) throw new Error(`Not enough ${r.symbol}.`);
    quote = await fetchCctpxQuote(r, amount, to.address, fast, selfMint);
    quotedFor = { key: $("route").value, amount, to: to.address, fast, selfMint };
    log(`Fee: ${ethers.formatEther(quote.feeTotalAmount)} ${CHAINS[r.src.chainId].native} (${fast ? "fast" : "standard"}, ${selfMint ? "you sign the mint" : "Circle mints for you"}). Send fetches a fresh quote right before signing.`);
  }
  log(`Recipient: ${to.address} on ${CHAINS[r.dst.chainId].name}${to.self ? "" : `  ← ${to.label}, a DIFFERENT address than the sender`}`);
  if (r.kind === "usdt0" && !r.needsApproval) {
    setBtn("approve", false); setBtn("send", true);
    log("No approval needed, you can send.");
    return;
  }
  const allowance = await new ethers.Contract(r.src.token, ERC20, provider).allowance(me, r.tokenManager);
  setBtn("approve", allowance < amount);
  setBtn("send", allowance >= amount);
  log(allowance >= amount ? "Allowance is already set, you can send." : "Approve first (exact amount).");
});

onClick("approve", async () => {
  const r = route();
  await ensureChain(r.src.chainId);
  const amount = amountUnits();
  if (!quotedFor || quotedFor.amount !== amount || quotedFor.key !== $("route").value) throw new Error("Click 2. Get fee for this amount first.");
  const token = new ethers.Contract(r.src.token, ERC20, signer);
  // USDT on Ethereum refuses to change a non-zero allowance to another non-zero value, so reset it to 0 first.
  if (r.kind === "usdt0" && r.src.chainId === 1 && (await token.allowance(me, r.tokenManager)) > 0n) {
    const reset = await token.approve(r.tokenManager, 0n);
    log("USDT needs the old allowance reset to 0 first. Reset sent: " + CHAINS[r.src.chainId].explorer + reset.hash);
    await reset.wait();
    log("Reset confirmed. Now sign the approve for the amount.");
  }
  const tx = await token.approve(r.tokenManager, amount);
  log("Approve sent: " + CHAINS[r.src.chainId].explorer + tx.hash);
  await tx.wait();
  log("Approve confirmed. Now 4. Send (it fetches a fresh quote if needed).");
  setBtn("approve", false);
  setBtn("send", true);
});

async function fetchCctpxQuote(r, amount, to, fast, selfMint) {
  const requests = selfMint ? [] : [{ type: "FORWARD", params: { msgType: "TransferMessage", destinationAddress: to } }];
  if (fast) requests.push({ type: "PRE_FINALITY" });
  const res = await fetch(`${IRIS}/v2/quote/cctpx/${r.tokenId}/${r.src.domain}/${r.dst.domain}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount: amount.toString(), feeToken: ethers.ZeroAddress, requests }),
  });
  if (!res.ok) {
    const text = await res.text();
    if (text.includes("PRE_FINALITY_INSUFFICIENT_ALLOWANCE"))
      throw new Error(`Circle cannot send this much ${r.symbol} as a fast transfer now. Untick "Fast transfer" or send less.`);
    throw new Error(text);
  }
  const q = await res.json();
  let fee;
  try { fee = BigInt(q.feeTotalAmount); } catch { throw new Error("Circle returned a quote without a valid fee."); }
  if (fee < 0n || !q.signedQuote) throw new Error("Circle returned an invalid quote.");
  return q;
}

// Asks the USDT0 contract how much arrives (its fee and per-transfer limits) and what LayerZero charges.
async function fetchUsdt0Quote(r, amount, to) {
  const oft = new ethers.Contract(r.src.oft, OFT, provider);
  // dstEid, recipient as bytes32, amount, minimum to receive, then no extra options, compose message or command
  const sendParam = [r.dst.eid, ethers.zeroPadValue(to, 32), amount, 0n, "0x", "0x", "0x"];
  const { limit, receipt } = await oft.quoteOFT(sendParam);
  if (amount < limit.minAmountLD || amount > limit.maxAmountLD)
    throw new Error(`USDT0 accepts ${ethers.formatUnits(limit.minAmountLD, 6)} to ${ethers.formatUnits(limit.maxAmountLD, 6)} USDT per transfer.`);
  const received = receipt.amountReceivedLD;
  if (receipt.amountSentLD !== amount || received > amount || (amount - received) * 10000n > amount * BigInt(MAX_USDT0_FEE_BPS))
    throw new Error(`USDT0's quote looks wrong (takes ${ethers.formatUnits(receipt.amountSentLD, 6)}, delivers ${ethers.formatUnits(received, 6)}). Refusing to send.`);
  sendParam[3] = received;   // minAmountLD: the transfer reverts instead of delivering less
  const fee = await oft.quoteSend(sendParam, false);
  if (fee.lzTokenFee !== 0n) throw new Error("LayerZero asked for a fee in its own token. Refusing to send.");
  return { usdt0: true, sendParam, received, nativeFee: fee.nativeFee };
}

// Circle returns the quote validity either as a time (TIMESTAMP) or as a block number (BLOCK_NUMBER)
async function quoteValidity(q) {
  const e = q.expiry || {};
  if (e.mode === "BLOCK_NUMBER" && e.expiresAtBlock) {
    const now = await provider.getBlockNumber();
    return { ok: e.expiresAtBlock - now >= 2, text: `valid for ${e.expiresAtBlock - now} more blocks` };
  }
  if (e.expiresAt) {
    const left = Math.round(e.expiresAt - Date.now() / 1000);
    return { ok: left >= 15, text: `valid for ${left} more seconds` };
  }
  return { ok: true, text: "no expiry given" };
}

// Waits for Circle's attestation and signs receiveMessage on the destination network.
// For a resumed transfer it gives up after 2 minutes if Circle does not know the hash.
async function selfMintOnDestination(r, burnHash, resume = false) {
  log("Waiting for Circle's attestation (a standard transfer from Ethereum or Optimism takes ~15–20 min, from Arc or Avalanche seconds)...");
  const url = `${IRIS}/v2/messages/${r.src.domain}?transactionHash=${burnHash}`;
  const started = Date.now();
  let msg;
  for (let i = 0; i < 480 && !msg; i++) {   // up to 40 min
    let res;
    try { res = await fetch(url); } catch { res = null; }
    if (res && res.status === 404 && resume && Date.now() - started > 120000)
      throw new Error(`Circle does not know this transaction on ${CHAINS[r.src.chainId].name}. Check the hash and that the route above matches the transfer.`);
    if (res && res.ok) {
      const m = (await res.json()).messages?.[0];
      const d = m && m.decodedMessage;
      if (d && Number(d.destinationDomain) !== r.dst.domain)
        throw new Error(`This transfer goes to Circle domain ${d.destinationDomain}, not to ${CHAINS[r.dst.chainId].name}. Pick the matching route.`);
      if (d && Number(d.sourceDomain) !== r.src.domain)
        throw new Error(`This transfer comes from Circle domain ${d.sourceDomain}, not from ${CHAINS[r.src.chainId].name}. Pick the matching route.`);
      if (m && m.status === "complete" && m.message && m.attestation && m.attestation !== "PENDING") msg = m;
    }
    if (!msg) await sleep(5000);
  }
  if (!msg) throw new Error(`No attestation within 40 min. The transfer is not lost: finish it later under "Finish a pending transfer" with hash ${burnHash}`);
  log(`Attestation ready. Switching to ${CHAINS[r.dst.chainId].name}: sign receiveMessage (the mint).`);
  await ensureChain(r.dst.chainId);
  const mt = new ethers.Contract(MESSAGE_TRANSMITTER, ["function receiveMessage(bytes message, bytes attestation) returns (bool)"], signer);
  const rtx = await mt.receiveMessage(msg.message, msg.attestation);
  log("Mint sent: " + CHAINS[r.dst.chainId].explorer + rtx.hash);
  await rtx.wait();
  log("Mint confirmed.");
}

// Extra confirmation before funds leave for an address other than the connected wallet.
async function confirmRecipient(r, to) {
  if (to.self) return;
  let isContract = false;
  try { isContract = (await new ethers.JsonRpcProvider(CHAINS[r.dst.chainId].rpc).getCode(to.address)) !== "0x"; } catch {}
  const msg = `Send to "${to.label}"\n${to.address}\non ${CHAINS[r.dst.chainId].name}?\n\nThis is NOT the connected wallet.` +
    (isContract ? `\n\nThis address is a smart contract on ${CHAINS[r.dst.chainId].name}. Make sure it can hold ${r.symbol}.` : "");
  if (!window.confirm(msg)) throw new Error("Cancelled.");
}

onClick("send", async () => {
  const r = route();
  await ensureChain(r.src.chainId);
  const amount = amountUnits();
  const to = recipient();
  const fast = $("fast").checked;
  const selfMint = $("selfMint").checked;
  if (!quote || !quotedFor || quotedFor.key !== $("route").value || quotedFor.amount !== amount || quotedFor.to !== to.address || quotedFor.fast !== fast || quotedFor.selfMint !== selfMint)
    throw new Error("Get the fee for this route, amount, recipient and mode first.");
  await checkArcReserve(r, amount);
  const warnings = await checkLimits(r, amount, to.address, fast);
  if (warnings.length && !window.confirm(warnings.join("\n\n") + "\n\nSend anyway?")) throw new Error("Cancelled.");
  await confirmRecipient(r, to);
  if (r.kind === "usdt0") {
    // LayerZero's fee follows gas prices, so ask again right before signing
    const fresh = await fetchUsdt0Quote(r, amount, to.address);
    if (fresh.received !== quote.received) throw new Error("The amount that arrives has changed. Click 2. Get fee and check it.");
    const maxFee = quote.nativeFee * 3n / 2n + ethers.parseEther("0.0001");
    if (fresh.nativeFee > maxFee) throw new Error(`The LayerZero fee jumped to ${ethers.formatEther(fresh.nativeFee)}. Click 2. Get fee and check it.`);
    if (fresh.nativeFee > FEE_CONFIRM[r.src.chainId] &&
        !window.confirm(`LayerZero's fee for this transfer is ${ethers.formatEther(fresh.nativeFee)} ${CHAINS[r.src.chainId].native}. Continue?`))
      throw new Error("Cancelled.");
    quote = fresh;
    log(`Fresh LayerZero fee: ${ethers.formatEther(fresh.nativeFee)} ${CHAINS[r.src.chainId].native}. The page sends 10 % more as headroom, LayerZero refunds the unused part.`);
  } else if (r.kind === "cctpx") {
    // a quote is only valid for a few blocks, so fetch a fresh one right before signing
    const fresh = await fetchCctpxQuote(r, amount, to.address, fast, selfMint);
    const v = await quoteValidity(fresh);
    if (!v.ok) throw new Error("Circle returned an already expired quote, click Send again.");
    const fee = BigInt(fresh.feeTotalAmount);
    const maxFee = BigInt(quote.feeTotalAmount) * 3n / 2n + ethers.parseEther("0.0001");
    if (fee > maxFee) throw new Error(`The fee jumped to ${ethers.formatEther(fee)}. Click 2. Get fee and check it.`);
    if (fee > FEE_CONFIRM[r.src.chainId] &&
        !window.confirm(`Circle's fee for this transfer is ${ethers.formatEther(fee)} ${CHAINS[r.src.chainId].native}. Continue?`))
      throw new Error("Cancelled.");
    quote = fresh;
    log(`Fresh quote: ${ethers.formatEther(fee)} ${CHAINS[r.src.chainId].native}, ${v.text}. Sign within ~2 minutes.`);
  }
  const destToken = new ethers.Contract(r.dst.token, ERC20, new ethers.JsonRpcProvider(CHAINS[r.dst.chainId].rpc));
  const before = await destToken.balanceOf(to.address);
  let tx;
  if (r.kind === "usdc") {
    const messenger = new ethers.Contract(TOKEN_MESSENGER_V2, MESSENGER, signer);
    tx = await messenger.depositForBurn(
      amount, r.dst.domain,
      ethers.zeroPadValue(to.address, 32),   // mintRecipient as bytes32
      r.src.token,
      ethers.ZeroHash,                       // anyone may deliver the message
      quote.maxFee,
      fast ? 1000 : 2000,                    // from Arc and Avalanche finality is near-instant anyway
    );
  } else if (r.kind === "usdt0") {
    const pay = quote.nativeFee + quote.nativeFee / 10n;   // headroom for a gas price change; the endpoint refunds the rest
    const oft = new ethers.Contract(r.src.oft, OFT, signer);
    tx = await oft.send(quote.sendParam, [pay, 0n], me, { value: pay });
  } else {
    const svc = new ethers.Contract(CCTS, SERVICE, signer);
    tx = await svc.crossChainTransfer(
      r.tokenId, amount, r.dst.domain,
      ethers.solidityPacked(["address"], [to.address]),   // raw 20 bytes, not 32
      ethers.ZeroHash,                                     // anyone may deliver the message
      fast ? 1000 : 2000,
      { signedQuote: quote.signedQuote, refundAddress: me },
      false, "0x",
      { value: BigInt(quote.feeTotalAmount) },
    );
  }
  quote = null; quotedFor = null;   // a quote is used only once
  setBtn("send", false);
  log("Transfer sent: " + CHAINS[r.src.chainId].explorer + tx.hash);
  const lz = r.kind === "usdt0";
  if (lz) {
    log(`LayerZero delivers it by itself, closing the page does not stop it. Track it here: ${LZ_SCAN}${tx.hash}`);
  } else {
    log(`Keep this hash. If you close the page, finish the transfer later with it: ${tx.hash}`);
    $("resumeHash").value = tx.hash;
  }
  await tx.wait();
  log(`Confirmed on ${CHAINS[r.src.chainId].name}. Waiting for the ${lz ? "LayerZero delivery (usually a few minutes)" : "mint"} on ${CHAINS[r.dst.chainId].name} for ${fmtAddr(to.address)}...`);
  if (selfMint) await selfMintOnDestination(r, tx.hash);
  for (let i = 0; i < 180; i++) {
    await sleep(10000);
    const now = await destToken.balanceOf(to.address);
    if (now > before) { log(`DONE: ${fmtAddr(to.address)} received ${ethers.formatUnits(now - before, r.decimals)} ${lz && r.dst.chainId === 10 ? "USD₮0" : r.symbol} on ${CHAINS[r.dst.chainId].name}.`); return; }
  }
  log(lz
    ? `Nothing has arrived yet (30 min). The transfer is not lost: check its status at ${LZ_SCAN}${tx.hash}`
    : `The mint has not shown up yet (30 min). The transfer is not lost: check the hash ${tx.hash} on the explorer or use "Finish a pending transfer".`);
});

onClick("resume", async () => {
  const r = route();
  const hash = $("resumeHash").value.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("Paste a transaction hash (0x followed by 64 hex characters).");
  if (r.kind === "usdt0") { log(`USDT transfers have no second step: LayerZero delivers them. Check the status at ${LZ_SCAN}${hash}`); return; }
  if (!me) throw new Error("Click 1. Connect wallet first.");
  try {
    await selfMintOnDestination(r, hash, true);
  } catch (e) {
    if (/nonce already used/i.test(errText(e))) throw new Error("This transfer has already been minted.");
    throw e;
  }
});
