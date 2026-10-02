// Generates icon.png (160x160) without external dependencies.
// Design: rounded blue square with a white toggle track and knob ("on" state).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {fileURLToPath} from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SIZE = 160;

const px = new Uint8Array(SIZE * SIZE * 4);
const setPixel = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    const i = (y * SIZE + x) * 4;
    const alpha = a / 255;
    px[i] = Math.round(px[i] * (1 - alpha) + r * alpha);
    px[i + 1] = Math.round(px[i + 1] * (1 - alpha) + g * alpha);
    px[i + 2] = Math.round(px[i + 2] * (1 - alpha) + b * alpha);
    px[i + 3] = Math.min(255, px[i + 3] + a);
};
const fillRoundRect = (x0, y0, x1, y1, radius, color) => {
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const dx = Math.max(x0 + radius - x, x - (x1 - radius), 0);
            const dy = Math.max(y0 + radius - y, y - (y1 - radius), 0);
            if (dx * dx + dy * dy <= radius * radius) setPixel(x, y, ...color);
        }
    }
};
const fillCircle = (cx, cy, radius, color) => {
    for (let y = Math.floor(cy - radius); y <= cy + radius; y++) {
        for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
            const dx = x - cx, dy = y - cy;
            if (dx * dx + dy * dy <= radius * radius) setPixel(x, y, ...color);
        }
    }
};

// Background: rounded square, SiYuan-ish blue
fillRoundRect(4, 4, SIZE - 5, SIZE - 5, 34, [63, 116, 224, 255]);
// Toggle track (semi-transparent white)
fillRoundRect(30, 58, 130, 102, 22, [255, 255, 255, 105]);
// Knob on the right ("enabled")
fillCircle(107, 80, 17, [255, 255, 255, 255]);

// --- minimal PNG encoder ---
const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();
const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;  // bit depth
ihdr[9] = 6;  // color type RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 4 + 1)] = 0; // filter none
    Buffer.from(px.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}
const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, {level: 9})),
    chunk("IEND", Buffer.alloc(0)),
]);
fs.writeFileSync(path.join(root, "icon.png"), png);
console.log(`icon.png written (${png.length} bytes)`);
