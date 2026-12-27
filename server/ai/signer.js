// Proves to our own AI Worker (ai-worker/) that a request comes from this
// server, without a shared secret: we sign, it checks with our public key.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { getOrCreateSetting } from '../db/settings.js';

let keys = null; // { publicKey, privateKey } as base64 DER

export function createKeys() {
  const pair = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

export const useKeys = (k) => (keys = k);
export const publicKey = () => keys?.publicKey ?? null;

export async function initSigner() {
  if (config.llm.signed) useKeys(await getOrCreateSetting('ai_signing', createKeys));
}

export function signatureHeaders(body, time = Date.now()) {
  const key = crypto.createPrivateKey({ key: Buffer.from(keys.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  return {
    'x-krik-time': String(time),
    'x-krik-signature': crypto.sign(null, Buffer.from(`${time}.${body}`), key).toString('base64'),
  };
}
