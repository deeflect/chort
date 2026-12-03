import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const blocked = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(address, prefix, 'ipv4');
// Only globally routed IPv6 addresses are permitted for remote content.
const publicAddress = (address: string) => {
  if (address.toLowerCase().startsWith('::ffff:')) return publicAddress(address.slice(7));
  return isIP(address) === 4 ? !blocked.check(address, 'ipv4') : isIP(address) === 6 && /^(2|3)[0-9a-f]*:/i.test(address);
};

export const localOrigin = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost') ? url.origin : undefined;

export const pinnedLookup = (addresses: string[]): LookupFunction => (_host, options, callback) => {
  if (options.all) callback(null, addresses.map(address => ({ address, family: isIP(address) })));
  else callback(null, addresses[0], isIP(addresses[0]));
};

// Callers use the returned address for the connection after this check.
export async function assertPublicUrl(url: URL, allowedLocalOrigin?: string, resolveHost = async (host: string) => host === 'localhost' || host.endsWith('.localhost') ? ['127.0.0.1', '::1'] : (await lookup(host, { all: true })).map(item => item.address)) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw Error('Image URL must use HTTP or HTTPS');
  if (url.username || url.password) throw Error('URL credentials are not allowed');
  const address = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(address) ? [address] : await resolveHost(address);
  if (url.origin === allowedLocalOrigin && localOrigin(url) && addresses.length && addresses.every(item => item === '::1' || /^127\./.test(item))) return addresses;
  if (!addresses.length || addresses.some(item => !publicAddress(item)) && url.origin !== allowedLocalOrigin) throw Error('Private network URL is not allowed');
  if (url.origin === allowedLocalOrigin) throw Error('Private network URL is not allowed');
  return addresses;
}
