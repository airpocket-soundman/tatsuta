// Writes the PNG icons in public/icons from tatsuta-t.svg and public/media/tatsuta-avatar.jpg.
// Run after changing either source: node scripts/icons/render.mjs   (needs `npm run browser:install`, or ICON_BROWSER_CHANNEL=chrome)
//   PWA / apple-touch / notifications: the "T" in tatsuta-t.svg on white (iOS paints transparent pixels black)
//   Browser tab: the whole body of Tatsuta cut out of the white background, on a green rounded square
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const out = new URL('public/icons/', root);
await mkdir(out, { recursive: true });
const svg = await readFile(new URL('scripts/icons/tatsuta-t.svg', root), 'utf8');
const maskable = svg.replace('<g id="art">', '<g id="art" transform="translate(256 256) scale(.76) translate(-256 -256)">');
const avatar = (await readFile(new URL('public/media/tatsuta-avatar.jpg', root))).toString('base64');

const browser = await chromium.launch(process.env.ICON_BROWSER_CHANNEL ? { channel: process.env.ICON_BROWSER_CHANNEL } : {});
try {
  const page = await browser.newPage();
  const render = (source, size) => page.evaluate(async ([source, size]) => {
    const image = new Image();
    image.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(source)));
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, size, size);
    context.drawImage(image, 0, 0, size, size);
    return canvas.toDataURL('image/png');
  }, [source, size]);
  const favicon = page.evaluate(async jpeg => {
    const image = new Image();
    image.src = 'data:image/jpeg;base64,' + jpeg;
    await image.decode();
    const { width, height } = image;
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, width, height);
    const pixels = data.data;
    // Clear the near-white background reachable from the border, then the floor shadow enclosed between the legs.
    const white = i => pixels[i] > 234 && pixels[i + 1] > 234 && pixels[i + 2] > 234;
    const clear = seeds => {
      const stack = seeds.filter(([x, y]) => white((y * width + x) * 4));
      while (stack.length) {
        const [x, y] = stack.pop(), i = (y * width + x) * 4;
        if (x < 0 || y < 0 || x >= width || y >= height || !pixels[i + 3] || !white(i)) continue;
        pixels[i + 3] = 0;
        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
    };
    const border = [];
    for (let x = 0; x < width; x++) border.push([x, 0], [x, height - 1]);
    for (let y = 0; y < height; y++) border.push([0, y], [width - 1, y]);
    clear(border);
    clear([[256, 466]]);
    context.putImageData(data, 0, 0);
    // Trim to the body.
    let left = width, top = height, right = 0, bottom = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (pixels[(y * width + x) * 4 + 3]) {
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    const w = right - left + 1, h = bottom - top + 1, scale = 492 / Math.max(w, h);
    const icon = Object.assign(document.createElement('canvas'), { width: 512, height: 512 });
    const ctx = icon.getContext('2d');
    ctx.fillStyle = '#3f6049';
    ctx.beginPath(); ctx.roundRect(0, 0, 512, 512, 96); ctx.fill();
    ctx.drawImage(canvas, left, top, w, h, (512 - w * scale) / 2, (512 - h * scale) / 2, w * scale, h * scale);
    const small = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
    small.getContext('2d').imageSmoothingQuality = 'high';
    small.getContext('2d').drawImage(icon, 0, 0, 64, 64);
    return small.toDataURL('image/png');
  }, avatar);
  const files = {
    'icon-192.png': await render(svg, 192),
    'icon-512.png': await render(svg, 512),
    'maskable-512.png': await render(maskable, 512),
    'apple-touch-icon.png': await render(svg, 180),
    'favicon-64.png': await favicon,
  };
  for (const [name, url] of Object.entries(files)) await writeFile(new URL(name, out), Buffer.from(url.split(',')[1], 'base64'));
  console.log('Wrote', Object.keys(files).join(', '));
} finally { await browser.close(); }
