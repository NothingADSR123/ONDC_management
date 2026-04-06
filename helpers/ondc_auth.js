"use strict";

const sodium = require("libsodium-wrappers");

/**
 * ONDC signature headers generator
 * - payload MUST be the exact JSON string you will send on the wire
 * - private_key is base64 ed25519 (32 seed OR 64 secretkey)
 */
async function createAuthHeaders({ payload, subscriberId, uniqueKeyId, signingPrivateKeyB64, ttlSeconds = 3600 }) {
  if (typeof payload !== "string" || payload.length === 0) throw new Error("payload must be a raw JSON string");
  if (!subscriberId) throw new Error("subscriberId missing");
  if (!uniqueKeyId) throw new Error("uniqueKeyId missing");
  if (!signingPrivateKeyB64) throw new Error("signingPrivateKeyB64 missing");

  await sodium.ready;

  const created = Math.floor(Date.now() / 1000);
  const expires = created + ttlSeconds;

  // BLAKE2b-512 of EXACT payload string
  const payloadBytes = sodium.from_string(payload);
  const hashBytes = sodium.crypto_generichash(64, payloadBytes); // 64 bytes = 512-bit
  const digestB64 = sodium.to_base64(hashBytes, sodium.base64_variants.ORIGINAL);
  const digest = `BLAKE-512=${digestB64}`;

  // signing string EXACT format
  const signingString = `(created): ${created}\n(expires): ${expires}\ndigest: ${digest}`;

  // Handle 32-byte seed OR 64-byte secret key
  const privBytes = sodium.from_base64(signingPrivateKeyB64, sodium.base64_variants.ORIGINAL);
  let sk;
  if (privBytes.length === sodium.crypto_sign_SEEDBYTES) {
    const kp = sodium.crypto_sign_seed_keypair(privBytes);
    sk = kp.privateKey; // 64 bytes
  } else if (privBytes.length === sodium.crypto_sign_SECRETKEYBYTES) {
    sk = privBytes;
  } else {
    throw new Error(`Invalid signing private key length: ${privBytes.length} bytes (expected 32 or 64)`);
  }

  const sigBytes = sodium.crypto_sign_detached(sodium.from_string(signingString), sk);
  const signature = sodium.to_base64(sigBytes, sodium.base64_variants.ORIGINAL);

  const authorization =
    `Signature keyId="${subscriberId}|${uniqueKeyId}|ed25519",` +
    `algorithm="ed25519",created="${created}",expires="${expires}",` +
    `headers="(created) (expires) digest",signature="${signature}"`;

  return { authorization, digest, created, expires, signingString };
}

module.exports = { createAuthHeaders };
