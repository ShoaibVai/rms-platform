import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * P0-2 / docs/security §1: provider webhooks must not be reachable through the
 * public vhost. The app-side signature checks are covered by
 * `tests/integration/payment-webhooks.spec.ts`; this is the edge guarantee.
 *
 * nginx is not started here (CI has no TLS certs or compose stack), so the gate
 * parses the shipped config. A change that re-adds `webhooks` to the public
 * proxy regex, removes the 404 guard, publishes port 8443, or opens the
 * allow-list fails the suite.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NGINX = readFileSync(path.join(ROOT, 'infra/nginx/nginx.conf'), 'utf8');
const ALLOW_FILE = readFileSync(path.join(ROOT, 'infra/nginx/webhook-allow.conf'), 'utf8');
const COMPOSE = readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');

/** Extracts the body of every `server { ... }` block (nested locations included). */
function serverBlocks(source: string): string[] {
  const blocks: string[] = [];
  for (const match of source.matchAll(/\bserver\s*\{/g)) {
    const open = source.indexOf('{', match.index);
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
      const char = source[index];
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          blocks.push(source.slice(open + 1, index));
          break;
        }
      }
    }
  }
  return blocks;
}

const servers = serverBlocks(NGINX);
const publicServer = servers.find((block) => /listen\s+443\b/.test(block));
const internalServer = servers.find((block) => /listen\s+8443\b/.test(block));

describe('nginx webhook isolation', () => {
  it('has a public 443 vhost and an internal 8443 vhost', () => {
    expect(publicServer, 'public :443 server block').toBeTruthy();
    expect(internalServer, 'internal :8443 server block').toBeTruthy();
  });

  it('never proxies /webhooks from the public vhost', () => {
    if (!publicServer) throw new Error('missing public server block');

    const proxyRegex = publicServer.match(/location\s+~\s+\^\/\(([^)]+)\)/);
    expect(proxyRegex, 'public REST location regex').toBeTruthy();
    const proxied = proxyRegex?.[1]?.split('|') ?? [];
    expect(proxied).toEqual(['g', 's', 'a', 'i']);
    expect(proxied).not.toContain('webhooks');

    expect(publicServer).toMatch(/location\s+\/webhooks\/\s*\{\s*return\s+404;/);
  });

  it('serves webhooks only from the internal vhost with an allow-list', () => {
    if (!internalServer) throw new Error('missing internal server block');

    expect(internalServer).toMatch(/server_name\s+webhooks\.internal;/);
    expect(internalServer).toMatch(/include\s+\/etc\/nginx\/webhook-allow\.conf;/);
    expect(internalServer).toMatch(/proxy_pass\s+http:\/\/api:3000;/);

    // No rewriting/buffering directive may alter the signed bytes.
    expect(internalServer).not.toMatch(/sub_filter|proxy_set_body|gunzip/);
    expect(internalServer).toMatch(/proxy_request_buffering\s+off;/);
  });

  it('does not publish the internal webhook port', () => {
    const composeStart = COMPOSE.indexOf('\n  nginx:');
    expect(composeStart).toBeGreaterThan(-1);
    const composeEnd = COMPOSE.indexOf('\n  prometheus:', composeStart);
    const nginxService = COMPOSE.slice(composeStart, composeEnd === -1 ? undefined : composeEnd);

    expect(nginxService).toContain("- '443:443'");
    expect(nginxService).toContain("- '80:80'");
    expect(nginxService).not.toMatch(/8443:8443/);
    expect(nginxService).toContain(
      './infra/nginx/webhook-allow.conf:/etc/nginx/webhook-allow.conf:ro',
    );
  });

  it('defaults the allow-list to deny with no wildcard', () => {
    const directives = ALLOW_FILE.split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    expect(directives.filter((line) => line.startsWith('allow ')).length).toBeGreaterThan(0);
    expect(directives.at(-1)).toBe('deny all;');
    expect(directives).not.toContain('allow all;');
  });
});
