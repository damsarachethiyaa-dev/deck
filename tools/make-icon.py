# Draws the Deck icon: a dark glass squircle with a 3x3 grid of app tiles, one in PR1ME red.
from PIL import Image, ImageDraw, ImageFilter
import os
S = 1024
out = os.path.join(os.path.dirname(__file__), '..', 'src', 'assets')

def squircle_mask(size, r):
    m = Image.new('L', (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size - 1, size - 1), r, fill=255)
    return m

def draw(size_px):
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    pad = 40; box = S - pad * 2
    # body: vertical gradient
    body = Image.new('RGBA', (box, box))
    px = body.load()
    for y in range(box):
        t = y / box
        c = (int(46 - 32 * t), int(46 - 32 * t), int(52 - 36 * t), 255)
        for x in range(box): px[x, y] = c
    mask = squircle_mask(box, 230)
    img.paste(body, (pad, pad), mask)
    d = ImageDraw.Draw(img)
    # soft top highlight
    hl = Image.new('RGBA', (S, S), (0, 0, 0, 0)); hd = ImageDraw.Draw(hl)
    hd.ellipse((pad - 200, pad - 520, S - pad + 200, pad + 380), fill=(255, 255, 255, 34))
    hl_mask = Image.new('L', (S, S), 0); hl_mask.paste(mask, (pad, pad))
    img = Image.composite(Image.alpha_composite(img, hl), img, hl_mask)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((pad, pad, S - pad - 1, S - pad - 1), 230, outline=(255, 255, 255, 46), width=6)
    # 3x3 tiles
    n, g = 3, 54
    inner = 560; t = (inner - g * (n - 1)) / n; x0 = (S - inner) / 2
    for r in range(n):
        for c in range(n):
            x = x0 + c * (t + g); y = x0 + r * (t + g)
            col = (245, 10, 10, 255) if (r, c) == (0, 2) else (244, 244, 245, 255)
            d.rounded_rectangle((x, y, x + t, y + t), t * 0.3, fill=col)
    return img.resize((size_px, size_px), Image.LANCZOS)

big = draw(1024)
big.resize((256, 256), Image.LANCZOS).save(os.path.join(out, 'icon.png'))
big.save(os.path.join(out, 'icon-1024.png'))
big.save(os.path.join(out, 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
big.resize((32, 32), Image.LANCZOS).save(os.path.join(out, 'tray.png'))
big.resize((64, 64), Image.LANCZOS).save(os.path.join(out, 'tray@2x.png'))
print('ok')
