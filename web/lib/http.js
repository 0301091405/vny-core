export const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()'
};
const BASE_HEADERS = { 'Cache-Control': 'no-store', ...SECURITY_HEADERS };

function respond(body, status, headers, cookies = []) {
    const out = new Headers({ ...BASE_HEADERS, ...headers });
    for (const cookie of cookies) out.append('Set-Cookie', cookie);
    return new Response(body, { status, headers: out });
}

export const json = (data, status = 200) =>
    respond(JSON.stringify(data), status, { 'Content-Type': 'application/json' });

export const redirect = (location, cookies) => respond(null, 303, { Location: location }, cookies);

export const download = (body, filename) =>
    respond(body, 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });

export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// __Host- pins the cookie to this exact host over HTTPS. Browsers refuse that
// prefix on plain http, so local runs use the bare name.
export function cookieJar(origin) {
    const secure = origin.startsWith('https:');
    const full = (name) => (secure ? `__Host-${name}` : name);
    const attributes = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
    return {
        get(request, name) {
            for (const part of (request.headers.get('cookie') || '').split(';')) {
                const at = part.indexOf('=');
                if (part.slice(0, at).trim() === full(name)) return part.slice(at + 1).trim();
            }
            return '';
        },
        set: (name, value, maxAge) => `${full(name)}=${value}; ${attributes}; Max-Age=${maxAge}`,
        clear: (name) => `${full(name)}=; ${attributes}; Max-Age=0`
    };
}
