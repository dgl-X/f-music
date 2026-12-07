// Hitmos publishes equivalent dw/dwc CDN links. Prefer dw to avoid a stalled dwc endpoint.
export async function fetchHitmosMedia(value, options = {}, request = fetch) {
  const original = new URL(value);
  if (!/^https:\/\/dwc?[1-9]\d?\.hitmos\.fm$/.test(original.origin) || original.username || original.password ||
      !/^\/[A-Za-z0-9_+=%-]+\.mp3$/.test(original.pathname)) throw new Error('Invalid Hitmos media URL');
  const preferred = new URL(original);
  preferred.hostname = preferred.hostname.replace(/^dwc/, 'dw');
  const urls = preferred.href === original.href ? [original] : [preferred, original];
  for (let index = 0; index < urls.length; index++) {
    try {
      const response = await request(urls[index], { ...options, redirect: 'error' });
      if (index === urls.length - 1 || ([200, 206].includes(response.status) &&
          /^audio\/mpeg(?:;|$)/i.test(response.headers.get('content-type') || ''))) return response;
      await response.body?.cancel();
    } catch (error) {
      if (index === urls.length - 1 || options.signal?.aborted) throw error;
    }
  }
}
