'use strict';

/*
 * Oblivious DNS over HTTPS (ODoH, RFC 9230; issue #126), for the user's own
 * DNS setting (custom-dns.js, kind "odoh").
 *
 * A question goes encrypted to the resolver (the "target") through a relay
 * (an "oblivious proxy"): the relay sees who asks but cannot read the
 * question; the target reads the question but sees only the relay's address.
 * Neither alone knows who asked what. The encryption is HPKE (RFC 9180) in
 * its base mode with the suite every ODoH target offers: DHKEM(X25519,
 * HKDF-SHA256), HKDF-SHA256, AES-128-GCM. All of it is in Node's own crypto
 * (X25519, HMAC-SHA256, AES-GCM), which Electron's BoringSSL has as well.
 *
 * The target's public key comes from https://<target>/.well-known/odohconfigs
 * (fetched through the same way the questions go, and kept for a while).
 */

const crypto = require('crypto');

const KEM_X25519 = 0x0020;
const KDF_SHA256 = 0x0001;
const AEAD_AES128GCM = 0x0001;
const NK = 16;   // AES-128 key
const NN = 12;   // GCM nonce
const NH = 32;   // SHA-256
const ODOH_VERSION = 0x0001;
const MSG_QUERY = 0x01;
const MSG_RESPONSE = 0x02;
const CONTENT_TYPE = 'application/oblivious-dns-message';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n, 0); return b; };
const vec16 = (b) => Buffer.concat([u16(b.length), b]);

/* ── HKDF (RFC 5869) and HPKE's labeled forms (RFC 9180 §4) ───────────────── */
function extract(salt, ikm) {
  return crypto.createHmac('sha256', salt && salt.length ? salt : Buffer.alloc(NH)).update(ikm).digest();
}
function expand(prk, info, len) {
  const out = [];
  let t = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(out).length < len; i++) {
    t = crypto.createHmac('sha256', prk).update(Buffer.concat([t, info, Buffer.from([i])])).digest();
    out.push(t);
  }
  return Buffer.concat(out).subarray(0, len);
}
const HPKE_V1 = Buffer.from('HPKE-v1');
const KEM_SUITE = Buffer.concat([Buffer.from('KEM'), u16(KEM_X25519)]);
const HPKE_SUITE = Buffer.concat([Buffer.from('HPKE'), u16(KEM_X25519), u16(KDF_SHA256), u16(AEAD_AES128GCM)]);
function labeledExtract(suite, salt, label, ikm) {
  return extract(salt, Buffer.concat([HPKE_V1, suite, Buffer.from(label), ikm]));
}
function labeledExpand(suite, prk, label, info, len) {
  return expand(prk, Buffer.concat([u16(len), HPKE_V1, suite, Buffer.from(label), info]), len);
}

/* ── X25519 keys as raw bytes ─────────────────────────────────────────────── */
// DER, not JWK: newer Node checks a JWK's x against its d, so a private key
// cannot be read without its public half; the DER forms need nothing else.
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
function publicFromRaw(raw) {
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_X25519, Buffer.from(raw)]), format: 'der', type: 'spki' });
}
function privateFromRaw(raw) {
  return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_X25519, Buffer.from(raw)]), format: 'der', type: 'pkcs8' });
}
const rawPublic = (key) => Buffer.from(key.export({ format: 'jwk' }).x, 'base64url');
function generateKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
  return { privateKey, publicKey, pub: rawPublic(publicKey) };
}

/* ── HPKE base mode (RFC 9180 §5.1) ───────────────────────────────────────── */
function kemShared(dh, enc, pkRm) {
  const prk = labeledExtract(KEM_SUITE, Buffer.alloc(0), 'eae_prk', dh);
  return labeledExpand(KEM_SUITE, prk, 'shared_secret', Buffer.concat([enc, pkRm]), NH);
}
function keySchedule(shared, info) {
  const pskIdHash = labeledExtract(HPKE_SUITE, Buffer.alloc(0), 'psk_id_hash', Buffer.alloc(0));
  const infoHash = labeledExtract(HPKE_SUITE, Buffer.alloc(0), 'info_hash', info);
  const ctx = Buffer.concat([Buffer.from([0x00]), pskIdHash, infoHash]);
  const secret = labeledExtract(HPKE_SUITE, shared, 'secret', Buffer.alloc(0));
  return {
    key: labeledExpand(HPKE_SUITE, secret, 'key', ctx, NK),
    nonce: labeledExpand(HPKE_SUITE, secret, 'base_nonce', ctx, NN),
    exporter: labeledExpand(HPKE_SUITE, secret, 'exp', ctx, NH),
  };
}
function seal(key, nonce, aad, pt) {
  const c = crypto.createCipheriv('aes-128-gcm', key, nonce);
  c.setAAD(aad);
  return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
}
function open(key, nonce, aad, ct) {
  if (ct.length < 16) throw new Error('ODoH: message too short');
  const d = crypto.createDecipheriv('aes-128-gcm', key, nonce);
  d.setAAD(aad);
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
}
const exportSecret = (ks, context, len) => labeledExpand(HPKE_SUITE, ks.exporter, 'sec', Buffer.from(context), len);

/* SetupBaseS: to the holder of pkR (raw 32 bytes). An ephemeral key may be
 * given (tests). */
function setupSender(pkR, info, eph) {
  const e = eph || generateKeyPair();
  const dh = crypto.diffieHellman({ privateKey: e.privateKey, publicKey: publicFromRaw(pkR) });
  const enc = e.pub;
  return { enc, ks: keySchedule(kemShared(dh, enc, pkR), Buffer.from(info)) };
}
/* SetupBaseR: the target's side (tests, and a target in the lab). */
function setupReceiver(enc, skR, pkR, info) {
  const dh = crypto.diffieHellman({ privateKey: skR, publicKey: publicFromRaw(enc) });
  return keySchedule(kemShared(dh, enc, pkR), Buffer.from(info));
}

/* ── ODoH messages (RFC 9230 §6) ──────────────────────────────────────────── */

/* ObliviousDoHConfigs: the first one this client can use, as
 * { contents, pub, keyId }, or null. */
function parseConfigs(buf) {
  const b = Buffer.from(buf || []);
  if (b.length < 2) return null;
  const total = b.readUInt16BE(0);
  let p = 2;
  const end = Math.min(b.length, 2 + total);
  while (p + 4 <= end) {
    const version = b.readUInt16BE(p);
    const len = b.readUInt16BE(p + 2);
    const contents = b.subarray(p + 4, p + 4 + len);
    p += 4 + len;
    if (version !== ODOH_VERSION || contents.length !== len || len < 8) continue;
    const kem = contents.readUInt16BE(0), kdf = contents.readUInt16BE(2), aead = contents.readUInt16BE(4);
    const klen = contents.readUInt16BE(6);
    const pub = contents.subarray(8, 8 + klen);
    if (kem !== KEM_X25519 || kdf !== KDF_SHA256 || aead !== AEAD_AES128GCM || klen !== 32 || pub.length !== 32) continue;
    return { contents: Buffer.from(contents), pub: Buffer.from(pub), keyId: expand(extract(Buffer.alloc(0), contents), Buffer.from('odoh key id'), NH) };
  }
  return null;
}

/* The configs a target with this public key would publish (tests). */
function makeConfigs(pub) {
  const contents = Buffer.concat([u16(KEM_X25519), u16(KDF_SHA256), u16(AEAD_AES128GCM), vec16(Buffer.from(pub))]);
  const one = Buffer.concat([u16(ODOH_VERSION), vec16(contents)]);
  return vec16(one);
}

const message = (type, keyId, encrypted) => Buffer.concat([Buffer.from([type]), vec16(keyId), vec16(encrypted)]);
function parseMessage(buf) {
  const b = Buffer.from(buf || []);
  if (b.length < 5) throw new Error('ODoH: message too short');
  const type = b[0];
  const kl = b.readUInt16BE(1);
  if (b.length < 3 + kl + 2) throw new Error('ODoH: message too short');
  const keyId = b.subarray(3, 3 + kl);
  const el = b.readUInt16BE(3 + kl);
  const encrypted = b.subarray(5 + kl, 5 + kl + el);
  if (encrypted.length !== el) throw new Error('ODoH: message cut short');
  return { type, keyId, encrypted };
}

/* The padded plaintext: the DNS message and zeros to a multiple of 128
 * bytes, so the question's length says little about the name. */
function plaintext(dns, pad = 128) {
  const padLen = pad > 0 ? (pad - ((dns.length + 4) % pad)) % pad : 0;
  return Buffer.concat([vec16(Buffer.from(dns)), vec16(Buffer.alloc(padLen))]);
}
function fromPlaintext(pt) {
  if (pt.length < 4) throw new Error('ODoH: plaintext too short');
  const n = pt.readUInt16BE(0);
  if (pt.length < 2 + n + 2) throw new Error('ODoH: plaintext cut short');
  const pl = pt.readUInt16BE(2 + n);
  if (pt.length !== 4 + n + pl || pt.subarray(4 + n).some((x) => x !== 0)) throw new Error('ODoH: bad padding');
  return Buffer.from(pt.subarray(2, 2 + n));
}

/* A question for the target of `config` (parseConfigs): the body to send,
 * and how to read the answer to it. */
function encryptQuery(config, dns, eph) {
  const q = plaintext(dns);
  const { enc, ks } = setupSender(config.pub, 'odoh query', eph);
  const aad = Buffer.concat([Buffer.from([MSG_QUERY]), vec16(config.keyId)]);
  const body = message(MSG_QUERY, config.keyId, Buffer.concat([enc, seal(ks.key, ks.nonce, aad, q)]));
  return {
    body,
    /* The target's answer: the DNS message in it, or an error. */
    decrypt(resp) {
      const m = parseMessage(resp);
      if (m.type !== MSG_RESPONSE) throw new Error('ODoH: not a response');
      const { key, nonce } = responseKeys(ks, q, m.keyId);
      const aadR = Buffer.concat([Buffer.from([MSG_RESPONSE]), vec16(m.keyId)]);
      return fromPlaintext(open(key, nonce, aadR, m.encrypted));
    },
  };
}

function responseKeys(ks, qPlain, respNonce) {
  const secret = exportSecret(ks, 'odoh response', NK);
  const salt = Buffer.concat([qPlain, vec16(respNonce)]);
  const prk = extract(salt, secret);
  return { key: expand(prk, Buffer.from('odoh key'), NK), nonce: expand(prk, Buffer.from('odoh nonce'), NN) };
}

/* The target's side, for tests: the question in `body`, and a function that
 * encrypts the answer to it. */
function targetOpen(body, keys) {
  const m = parseMessage(body);
  if (m.type !== MSG_QUERY) throw new Error('ODoH: not a query');
  const cfg = parseConfigs(makeConfigs(keys.pub));
  if (!m.keyId.equals(cfg.keyId)) throw new Error('ODoH: another key');
  const enc = m.encrypted.subarray(0, 32);
  const ks = setupReceiver(enc, keys.privateKey, keys.pub, 'odoh query');
  const aad = Buffer.concat([Buffer.from([MSG_QUERY]), vec16(m.keyId)]);
  const q = open(ks.key, ks.nonce, aad, m.encrypted.subarray(32));
  return {
    dns: fromPlaintext(q),
    answer(dns) {
      const nonceR = crypto.randomBytes(Math.max(NN, NK));
      const { key, nonce } = responseKeys(ks, q, nonceR);
      const aadR = Buffer.concat([Buffer.from([MSG_RESPONSE]), vec16(nonceR)]);
      return message(MSG_RESPONSE, nonceR, seal(key, nonce, aadR, plaintext(dns)));
    },
  };
}

module.exports = {
  CONTENT_TYPE, parseConfigs, makeConfigs, encryptQuery, targetOpen, generateKeyPair,
  // for the tests
  _hpke: { extract, expand, labeledExtract, labeledExpand, setupSender, setupReceiver, seal, open, exportSecret, privateFromRaw, publicFromRaw, rawPublic, keySchedule, kemShared },
};
