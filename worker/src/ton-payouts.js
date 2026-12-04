import { Buffer } from "buffer";
import { mnemonicToPrivateKey, signVerify } from "@ton/crypto";
import { Address, Cell, contractAddress, loadStateInit } from "@ton/core";
import { TonClient, WalletContractV4, SendMode, internal } from "@ton/ton";

const PROOF_PREFIX = Buffer.from("ton-proof-item-v2/", "utf8");
const CONNECT_PREFIX = Buffer.from([0xff, 0xff, ...Buffer.from("ton-connect", "utf8")]);
const V4_WALLET_ID = 0x29a9a317;

function concat(parts) {
  return Buffer.concat(parts.map(part => Buffer.from(part)));
}
function u32be(value) {
  const out = Buffer.alloc(4);
  out.writeInt32BE(value, 0);
  return out;
}
function u32le(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value, 0);
  return out;
}
function u64le(value) {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value), 0);
  return out;
}
function safeHex(value) {
  return Buffer.from(value).toString("hex");
}
function equalBytes(left, right) {
  const a = Buffer.from(left), b = Buffer.from(right);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
function decodeBase64(value, maxBytes = 4096) {
  if (typeof value !== "string" || value.length > maxBytes * 2 || !/^[A-Za-z0-9+/_=-]+$/.test(value)) {
    throw new Error("Invalid base64 data");
  }
  const decoded = Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!decoded.length || decoded.length > maxBytes) throw new Error("Invalid base64 data");
  return decoded;
}
function decodePublicKey(value) {
  const text = String(value || "");
  if (/^[a-f0-9]{64}$/i.test(text)) return Buffer.from(text, "hex");
  return decodeBase64(text, 64);
}
function expectedDomain(env) {
  const configured = String(env.TON_CONNECT_DOMAIN || "").trim();
  if (configured) return configured.toLowerCase();
  const origin = String(env.ALLOWED_ORIGIN || "https://appnest-ekd.pages.dev").split(",")[0].trim();
  try { return new URL(origin).hostname.toLowerCase(); } catch { return ""; }
}

export async function verifyTonWalletProof(env, request, challenge) {
  try {
    const address = Address.parse(String(request.address || ""));
    const network = String(request.network || "");
    if (!["-3", "-239"].includes(network)) return { ok: false, reason: "Unsupported TON network" };
    const proof = request.proof || {};
    const domain = String(proof.domain?.value || "").toLowerCase();
    const domainBytes = Buffer.from(domain, "utf8");
    const expected = expectedDomain(env);
    if (!expected || domain !== expected || Number(proof.domain?.lengthBytes) !== domainBytes.length) {
      return { ok: false, reason: "TON proof domain mismatch" };
    }
    const timestamp = Number(proof.timestamp);
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(timestamp) || timestamp > now + 30 || now - timestamp > 600) {
      return { ok: false, reason: "TON proof expired" };
    }
    if (String(proof.payload || "") !== String(challenge.payload || "")) {
      return { ok: false, reason: "TON proof challenge mismatch" };
    }

    const stateCell = Cell.fromBase64(String(request.wallet_state_init || request.state_init || ""));
    const stateInit = loadStateInit(stateCell.beginParse());
    const template = WalletContractV4.create({
      workchain: address.workChain,
      publicKey: Buffer.alloc(32),
      walletId: V4_WALLET_ID
    });
    if (!stateInit.code || !stateInit.data || !stateInit.code.hash().equals(template.init.code.hash())) {
      return { ok: false, reason: "Unsupported wallet contract. Connect a TON Wallet V4R2 account." };
    }
    const data = stateInit.data.beginParse();
    data.loadUint(32);
    data.loadUint(32);
    const publicKey = data.loadBuffer(32);
    const derivedAddress = contractAddress(address.workChain, stateInit);
    if (!derivedAddress.equals(address)) return { ok: false, reason: "Wallet address does not match its StateInit" };
    if (request.public_key && !equalBytes(decodePublicKey(request.public_key), publicKey)) {
      return { ok: false, reason: "Wallet public key mismatch" };
    }

    const signature = decodeBase64(String(proof.signature || ""), 128);
    if (signature.length !== 64) return { ok: false, reason: "Invalid TON proof signature" };
    const addressBytes = concat([u32be(address.workChain), address.hash]);
    const message = concat([
      PROOF_PREFIX,
      addressBytes,
      u32le(domainBytes.length),
      domainBytes,
      u64le(timestamp),
      Buffer.from(String(proof.payload || ""), "utf8")
    ]);
    const innerHash = Buffer.from(await crypto.subtle.digest("SHA-256", message));
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", concat([CONNECT_PREFIX, innerHash])));
    if (!signVerify(digest, signature, publicKey)) return { ok: false, reason: "TON proof signature is invalid" };
    return {
      ok: true,
      address: address.toString({ bounceable: false, urlSafe: true }),
      address_raw: address.toRawString(),
      network,
      public_key: safeHex(publicKey),
      domain
    };
  } catch (error) {
    return { ok: false, reason: error?.message || "TON wallet proof could not be verified" };
  }
}

async function deriveTreasuryWallet(env) {
  const mnemonic = String(env.TON_PAYOUT_MNEMONIC || "").trim().split(/\s+/).filter(Boolean);
  if (![12, 15, 18, 21, 24].includes(mnemonic.length)) throw new Error("TON payout mnemonic is not configured");
  const keyPair = await mnemonicToPrivateKey(mnemonic);
  const wallet = WalletContractV4.create({ workchain: 0, publicKey: keyPair.publicKey, walletId: V4_WALLET_ID });
  return { keyPair, wallet, address: wallet.address.toString({ bounceable: false, urlSafe: true }) };
}

function tonClientFor(env, network) {
  if (!env.TONCENTER_API_KEY) throw new Error("TONCENTER_API_KEY is not configured");
  const isTestnet = network === "testnet";
  if (!isTestnet && env.TON_MAINNET_APPROVED !== "true") throw new Error("Mainnet payouts require explicit TON_MAINNET_APPROVED=true");
  const endpoint = isTestnet ? "https://testnet.toncenter.com/api/v2/jsonRPC" : "https://toncenter.com/api/v2/jsonRPC";
  return new TonClient({ endpoint, apiKey: String(env.TONCENTER_API_KEY) });
}

export async function getTonTreasury(env, network) {
  const derived = await deriveTreasuryWallet(env);
  const configuredAddress = String(env.TON_PAYOUT_TREASURY_ADDRESS || "").trim();
  if (!configuredAddress || Address.parse(configuredAddress).toRawString() !== derived.wallet.address.toRawString()) {
    throw new Error("TON_PAYOUT_TREASURY_ADDRESS does not match the wallet derived from the secret");
  }
  const client = tonClientFor(env, network);
  const contract = client.open(derived.wallet);
  return { ...derived, client, contract, network };
}

export async function getTonTreasuryStatus(env, network = "testnet") {
  try {
    const derived = await deriveTreasuryWallet(env);
    const configuredAddress = String(env.TON_PAYOUT_TREASURY_ADDRESS || "").trim();
    if (!configuredAddress) return { configured: false, deployed: false, network, derived_address: derived.address, error: "Set TON_PAYOUT_TREASURY_ADDRESS to the derived address shown here" };
    if (Address.parse(configuredAddress).toRawString() !== derived.wallet.address.toRawString()) {
      return { configured: false, deployed: false, network, derived_address: derived.address, error: "TON_PAYOUT_TREASURY_ADDRESS does not match the mnemonic" };
    }
    const client = tonClientFor(env, network);
    const deployed = await client.isContractDeployed(derived.wallet.address);
    const contract = client.open(derived.wallet);
    const balance = deployed ? await contract.getBalance() : 0n;
    return {
      configured: true,
      deployed,
      address: derived.address,
      derived_address: derived.address,
      network,
      balance_nano: balance.toString(),
      balance_ton: (Number(balance) / 1e9).toFixed(4)
    };
  } catch (error) {
    return { configured: false, deployed: false, network, error: error?.message || "TON treasury is not ready" };
  }
}

export async function broadcastTonPayout(env, payout) {
  const network = String(payout.network || "testnet");
  const treasury = await getTonTreasury(env, network);
  const deployed = await treasury.client.isContractDeployed(treasury.wallet.address);
  if (!deployed) throw new Error("TON treasury wallet is not deployed or funded");
  const amount = BigInt(String(payout.amount_nano || "0"));
  if (amount <= 0n) throw new Error("TON payout amount must be positive");
  const balance = await treasury.contract.getBalance();
  const feeReserve = 100000000n;
  if (balance < amount + feeReserve) throw new Error("TON treasury balance is too low for this payout and network fees");
  const seqno = await treasury.contract.getSeqno();
  const memo = "APPNEST-PAYOUT-" + String(payout.id);
  const transfer = await treasury.contract.createTransfer({
    seqno,
    secretKey: treasury.keyPair.secretKey,
    sendMode: SendMode.PAY_GAS_SEPARATELY,
    timeout: Math.floor(Date.now() / 1000) + 600,
    messages: [internal({ to: Address.parse(String(payout.wallet_address)), value: amount, body: memo })]
  });
  const txHash = transfer.hash().toString("hex");
  await treasury.contract.send(transfer);
  return { tx_hash: txHash, seqno, treasury_address: treasury.address, memo, network };
}

export async function findTonPayoutReceipt(env, payout) {
  const treasury = await getTonTreasury(env, String(payout.network || "testnet"));
  const recipient = Address.parse(String(payout.wallet_address));
  const amount = BigInt(String(payout.amount_nano || "0"));
  const memo = "APPNEST-PAYOUT-" + String(payout.id);
  const transactions = await treasury.client.getTransactions(recipient, { limit: 30 });
  for (const tx of transactions || []) {
    const message = tx.inMessage;
    const info = message?.info;
    if (!message || info?.type !== "internal" || !info.src || !info.dest) continue;
    if (info.src.toRawString() !== treasury.wallet.address.toRawString()) continue;
    if (info.dest.toRawString() !== recipient.toRawString() || BigInt(info.value?.coins || 0) < amount) continue;
    let comment = "";
    try {
      const body = message.body.beginParse();
      if (body.remainingBits >= 32 && body.loadUint(32) === 0) comment = body.loadStringTail();
    } catch {}
    if (comment !== memo) continue;
    return {
      confirmed: true,
      tx_hash: tx.hash?.toString("hex") || tx.transaction?.id?.hash || "",
      lt: String(tx.lt || ""),
      treasury_address: treasury.address
    };
  }
  return { confirmed: false };
}
