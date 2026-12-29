/**
 * Makes models/realesr-general-x4v3.onnx: Real-ESRGAN's own "-dn" setting, which
 * mixes the normal weights with the ones that keep noise and texture.
 * Usage: node scripts/blend-enhancer.mjs normal.pth wdn.pth normal.onnx strength out.onnx
 * The .pth files are from github.com/xinntao/Real-ESRGAN (release v0.2.5.0), and
 * the .onnx from huggingface.co/vlad-grig/realesr-general-x4v3-onnx.
 * strength: 1 = normal, strongest clean-up; 0 = keeps the most texture.
 */
import { readFileSync, writeFileSync } from 'node:fs';

/** The tensors in a PyTorch file: a zip with one uncompressed entry per tensor. */
function tensors(path) {
  const b = readFileSync(path);
  let end = b.length - 22;
  while (b.readUInt32LE(end) !== 0x06054b50) end--;
  const out = new Map();
  let at = b.readUInt32LE(end + 16);
  for (let i = b.readUInt16LE(end + 10); i > 0; i--) {
    const n = b.readUInt16LE(at + 28);
    const id = b.toString('utf8', at + 46, at + 46 + n).match(/\/data\/(\d+)$/)?.[1];
    if (id) {
      if (b.readUInt16LE(at + 10)) throw new Error('Compressed entries are not supported');
      const local = b.readUInt32LE(at + 42);
      const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      out.set(id, b.subarray(start, start + b.readUInt32LE(at + 24)));
    }
    at += 46 + n + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return out;
}

const [normalPath, wdnPath, onnxPath, strength, outPath] = process.argv.slice(2);
const normal = tensors(normalPath);
const wdn = tensors(wdnPath);
const onnx = readFileSync(onnxPath);
const out = Buffer.from(onnx);
const s = +strength;
for (const [id, a] of normal) {
  const b = wdn.get(id);
  if (b?.length !== a.length) throw new Error(`Tensor ${id} differs in size`);
  const at = onnx.indexOf(a);
  if (at < 0 || onnx.indexOf(a, at + 1) >= 0) throw new Error(`Tensor ${id} is not in the ONNX file exactly once`);
  for (let i = 0; i < a.length; i += 4) out.writeFloatLE(a.readFloatLE(i) * s + b.readFloatLE(i) * (1 - s), at + i);
}
writeFileSync(outPath, out);
console.log(`${normal.size} tensors mixed at ${s}`);
