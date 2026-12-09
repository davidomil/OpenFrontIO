#!/bin/sh
set -eu

: "${API_KEY:?Set API_KEY to a random local shared secret}"
: "${PUBLIC_ORIGIN:?Set PUBLIC_ORIGIN to the exact browser origin}"

node --input-type=module <<'JS'
import fs from 'node:fs';

const origin = new URL(process.env.PUBLIC_ORIGIN);
if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== process.env.PUBLIC_ORIGIN) {
  throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin without a path or trailing slash');
}
const wsOrigin = `${origin.protocol === 'https:' ? 'wss:' : 'ws:'}//${origin.host}`;
const csp = [
  "default-src 'self'",
  `connect-src 'self' ${wsOrigin}`,
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');
fs.writeFileSync('/etc/nginx/local-security-headers.conf', [
  `add_header Content-Security-Policy "${csp}" always;`,
  'add_header Referrer-Policy "same-origin" always;',
  'add_header X-Content-Type-Options "nosniff" always;',
].join('\n') + '\n');
JS

install -d -o node -g node -m 0700 /var/lib/openfront
/usr/local/bin/generate-nginx-upstream.sh
/usr/local/bin/block-egress.sh
nginx -t

exec setpriv --bounding-set=-net_admin --inh-caps=-all --ambient-caps=-all \
    --no-new-privs /usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf
