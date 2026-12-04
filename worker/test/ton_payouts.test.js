import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Buffer } from "buffer";
import { Address, beginCell, storeStateInit } from "@ton/core";
import { keyPairFromSeed, sign } from "@ton/crypto";
import { WalletContractV4, WalletContractV5R1 } from "@ton/ton";
import { verifyTonWalletProof, getTonTreasuryStatus } from "../src/ton-payouts.js";

function u32be(value){const b=Buffer.alloc(4);b.writeInt32BE(value);return b;}
function u32le(value){const b=Buffer.alloc(4);b.writeUInt32LE(value);return b;}
function u64le(value){const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(value));return b;}
function sha(value){return createHash("sha256").update(value).digest();}

test("TON wallet proof verifies Wallet V4R2 StateInit, address, domain and signature", async () => {
  const pair=keyPairFromSeed(Buffer.alloc(32,7));
  const wallet=WalletContractV4.create({workchain:0,publicKey:pair.publicKey,walletId:0x29a9a317});
  const stateCell=beginCell().store(storeStateInit(wallet.init)).endCell();
  const address=wallet.address;
  const domain="appnest-ekd.pages.dev";
  const payload="appnest-test-ton-proof-challenge";
  const timestamp=Math.floor(Date.now()/1000);
  const message=Buffer.concat([
    Buffer.from("ton-proof-item-v2/","utf8"),
    u32be(address.workChain),
    address.hash,
    u32le(Buffer.byteLength(domain)),
    Buffer.from(domain,"utf8"),
    u64le(timestamp),
    Buffer.from(payload,"utf8")
  ]);
  const digest=sha(Buffer.concat([Buffer.from([0xff,0xff]),Buffer.from("ton-connect","utf8"),sha(message)]));
  const signature=sign(digest,pair.secretKey);
  const result=await verifyTonWalletProof(
    {ALLOWED_ORIGIN:"https://appnest-ekd.pages.dev"},
    {
      address:address.toString({bounceable:false,urlSafe:true}),
      network:"-3",
      public_key:pair.publicKey.toString("hex"),
      wallet_state_init:stateCell.toBoc().toString("base64"),
      proof:{timestamp,domain:{lengthBytes:Buffer.byteLength(domain),value:domain},signature:signature.toString("base64"),payload}
    },
    {payload}
  );
  assert.equal(result.ok,true,result.reason);
  assert.equal(result.address_raw,address.toRawString());
  assert.equal(result.network,"-3");
});

test("TON wallet proof verifies Wallet V5R1 on its configured network", async () => {
  const pair=keyPairFromSeed(Buffer.alloc(32,9));
  const wallet=WalletContractV5R1.create({walletId:{networkGlobalId:-3},workchain:0,publicKey:pair.publicKey});
  const stateCell=beginCell().store(storeStateInit(wallet.init)).endCell();
  const address=wallet.address,domain="appnest-ekd.pages.dev",payload="appnest-v5-proof-challenge",timestamp=Math.floor(Date.now()/1000);
  const message=Buffer.concat([Buffer.from("ton-proof-item-v2/"),u32be(address.workChain),address.hash,u32le(Buffer.byteLength(domain)),Buffer.from(domain),u64le(timestamp),Buffer.from(payload)]);
  const digest=sha(Buffer.concat([Buffer.from([0xff,0xff]),Buffer.from("ton-connect"),sha(message)]));
  const signature=sign(digest,pair.secretKey);
  const result=await verifyTonWalletProof({ALLOWED_ORIGIN:"https://appnest-ekd.pages.dev"},{address:address.toString({bounceable:false,urlSafe:true}),network:"-3",public_key:pair.publicKey.toString("hex"),wallet_state_init:stateCell.toBoc().toString("base64"),proof:{timestamp,domain:{lengthBytes:Buffer.byteLength(domain),value:domain},signature:signature.toString("base64"),payload}},{payload});
  assert.equal(result.ok,true,result.reason);
  assert.equal(result.wallet_version,"V5R1");
});

test("TON wallet proof rejects a challenge that does not match the server-issued nonce", async () => {
  const pair=keyPairFromSeed(Buffer.alloc(32,8));
  const wallet=WalletContractV4.create({workchain:0,publicKey:pair.publicKey,walletId:0x29a9a317});
  const result=await verifyTonWalletProof(
    {ALLOWED_ORIGIN:"https://appnest-ekd.pages.dev"},
    {address:wallet.address.toString({bounceable:false,urlSafe:true}),network:"-3",proof:{timestamp:Math.floor(Date.now()/1000),domain:{lengthBytes:Buffer.byteLength("appnest-ekd.pages.dev"),value:"appnest-ekd.pages.dev"},payload:"forged"}},
    {payload:"server-nonce"}
  );
  assert.equal(result.ok,false);
  assert.match(result.reason,/challenge mismatch/i);
});

test("TON treasury status fails closed when secrets are absent", async () => {
  const result=await getTonTreasuryStatus({},"testnet");
  assert.equal(result.configured,false);
  assert.equal(result.deployed,false);
  assert.match(result.error,/TONCENTER_API_KEY|mnemonic/i);
});
