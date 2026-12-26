// Which addresses EdgeMeter goes to for Higgsfield: encrypted, public, and for the sign-in only the expected hosts.

import { BlockList, isIP } from 'node:net';

export const MCP_URL = 'https://mcp.higgsfield.ai/mcp';

const LOCAL_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|invalid|onion|arpa)$/;

// 198.18.0.0/15 is missing on purpose: VPN and proxy apps on the Mac answer every name with an address from there.
const inside = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
  ['100.64.0.0', 10], ['192.0.0.0', 24], ['224.0.0.0', 3]]) inside.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 96], ['64:ff9b::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) inside.addSubnet(net, bits, 'ipv6');

/** True for an IP address of this computer or its network. */
export function isPrivateIp(ip) {
  const plain = ip.replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  const family = isIP(plain);
  return family === 0 || inside.check(plain, family === 4 ? 'ipv4' : 'ipv6');
}

/** A URL object for a public https address, or null. Bare IP addresses never pass: no server of this service needs one. */
export function publicUrl(text, base) {
  let url;
  try {
    url = new URL(text, base);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  if (!host.includes('.') || host.startsWith('[') || isIP(host) || LOCAL_NAME.test(host)) return null;
  return url;
}

export const isHiggsfield = (host) => host === 'higgsfield.ai' || host.endsWith('.higgsfield.ai');

/** An address for the sign-in: Higgsfield itself, or the authorization server that Higgsfield names. */
export function signInUrl(text, issuer) {
  const url = typeof text === 'string' ? publicUrl(text) : null;
  return url && (isHiggsfield(url.hostname) || (issuer && url.hostname === new URL(issuer).hostname)) ? url : null;
}

/**
 * Throws if a name leads into the user's own network. A name that cannot be looked up here passes: behind a proxy only
 * the proxy can do it. The certificate check covers what changes between this look and the connection.
 */
export async function checkResolved(host, lookup) {
  let found;
  try {
    found = await lookup(host, { all: true });
  } catch {
    return;
  }
  if (found.some(({ address }) => isPrivateIp(address))) throw new Error('leads into the local network');
}
