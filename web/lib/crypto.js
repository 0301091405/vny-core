import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const MIN_SECRET = 32;

function deriveKey(secret, purpose) {
    if (!secret || secret.length < MIN_SECRET) {
        throw new Error(`VERIFY_SECRET must be at least ${MIN_SECRET} characters`);
    }
    return Buffer.from(hkdfSync('sha256', secret, '', `vny-verify:${purpose}`, 32));
}

// AES-256-GCM. The user id is authenticated alongside the token, so a stored
// token copied onto another member's row does not decrypt.
export function encryptToken(secret, userId, token) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', deriveKey(secret, 'tokens'), iv);
    cipher.setAAD(Buffer.from(userId));
    const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`;
}

export function decryptToken(secret, userId, stored) {
    const [version, data] = String(stored).split('.');
    if (version !== 'v1' || !data) throw new Error('Unknown token format');
    const raw = Buffer.from(data, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret, 'tokens'), raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(userId));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

function mac(secret, purpose, body) {
    return createHmac('sha256', deriveKey(secret, purpose)).update(body).digest();
}

// Signed, expiring payloads for the OAuth state and the session cookies. Each
// purpose has its own key, so a state value can never pass as a session.
export function sign(secret, purpose, payload, ttlSeconds) {
    const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
    return `${body}.${mac(secret, purpose, body).toString('base64url')}`;
}

export function unsign(secret, purpose, value) {
    const [body, signature] = String(value || '').split('.');
    if (!body || !signature) return null;
    const given = Buffer.from(signature, 'base64url');
    const expected = mac(secret, purpose, body);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        return payload.exp > Date.now() / 1000 ? payload : null;
    } catch {
        return null;
    }
}

export const nonce = () => randomBytes(16).toString('base64url');
