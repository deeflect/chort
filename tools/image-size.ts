import { launchBrowser } from '../src/core/worker/browser.ts';

export async function imageSize(bytes: Uint8Array, mime: string): Promise<[number, number]> {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const src = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
    return await page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight] as [number, number];
    }, src);
  } finally { await browser.close(); }
}
