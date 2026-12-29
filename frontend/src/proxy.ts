import { NextResponse, type NextRequest } from 'next/server';

// The document and the generated Next scripts must share this request's nonce.
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const dev = process.env.NODE_ENV === 'development';
  const connections = new Set(["'self'"]);
  const configured = process.env.NEXT_PUBLIC_SOCKET_ORIGIN?.trim();
  if (configured) {
    const socket = new URL(configured);
    if (!['http:', 'https:'].includes(socket.protocol) || socket.username || socket.password) {
      throw new Error('Expected an HTTP(S) socket origin without credentials.');
    }
    connections.add(socket.origin);
    socket.protocol = socket.protocol === 'https:' ? 'wss:' : 'ws:';
    connections.add(socket.origin);
  }
  if (dev) {
    connections.add('ws://localhost:*');
    connections.add('ws://127.0.0.1:*');
  }
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    // Motion and React need inline styles. No inline script exemption.
    "style-src 'self' 'unsafe-inline'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${[...connections].join(' ')}`,
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  return response;
}

export const config = {
  matcher: ['/((?!api/|_next/|favicon.ico|icon.svg|robots.txt|sitemap.xml).*)'],
};
