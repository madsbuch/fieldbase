#!/usr/bin/env bun
/**
 * Placeholder icon generator. Writes a 1024x1024 solid-color PNG and then
 * shells out to `tauri icon` to derive every variant the bundler expects
 * (32x32, 128x128, 128x128@2x, icon.icns for macOS, icon.ico for Windows,
 * plus the Square+Stripe sets used on Windows).
 *
 * Replace `source.png` with a real logo when there's one to ship.
 */
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";

const SCRIPT_DIR = new URL(".", import.meta.url).pathname;
const SOURCE_PATH = join(SCRIPT_DIR, "source.png");
const SRC_TAURI = join(SCRIPT_DIR, "..", "src-tauri");

function crcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
}
const CRC = crcTable();

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = (CRC[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, data.length);
  const typeBuf = new TextEncoder().encode(type);
  const typeData = new Uint8Array(typeBuf.length + data.length);
  typeData.set(typeBuf);
  typeData.set(data, typeBuf.length);
  const crcBuf = new Uint8Array(4);
  new DataView(crcBuf.buffer).setUint32(0, crc32(typeData));
  return concat(len, typeData, crcBuf);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makePng(size: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, size);
  v.setUint32(4, size);
  ihdr[8] = 8;  // 8-bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; // no compression filter chain
  ihdr[11] = 0; // no filter
  ihdr[12] = 0; // no interlace

  const scan = new Uint8Array(1 + size * 4);
  scan[0] = 0; // filter: None
  for (let i = 0; i < size; i++) {
    const off = 1 + i * 4;
    scan[off] = r;
    scan[off + 1] = g;
    scan[off + 2] = b;
    scan[off + 3] = a;
  }
  const raw = new Uint8Array(size * scan.length);
  for (let i = 0; i < size; i++) raw.set(scan, i * scan.length);
  const idat = new Uint8Array(deflateSync(raw));

  return concat(sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0)));
}

async function main() {
  mkdirSync(SCRIPT_DIR, { recursive: true });
  // Slate-blue placeholder — visible enough to spot in dock/taskbar.
  writeFileSync(SOURCE_PATH, makePng(1024, 30, 64, 175));
  console.log(`[icons] wrote ${SOURCE_PATH}`);

  // `tauri icon` populates src-tauri/icons/ with every size the bundler needs.
  // Run via bunx so we don't depend on a global @tauri-apps/cli install.
  const cwd = join(SCRIPT_DIR, "..");
  await $`bunx --bun @tauri-apps/cli icon ${SOURCE_PATH}`.cwd(cwd);
  console.log(`[icons] generated set under ${SRC_TAURI}/icons/`);
}

if (!existsSync(SCRIPT_DIR)) mkdirSync(SCRIPT_DIR, { recursive: true });
await main();
