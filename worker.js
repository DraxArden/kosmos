// Legge i codici fuori dal thread principale, così la fotocamera resta fluida.
importScripts('vendor/zxing.js');
const ready = ZXingWASM.prepareZXingModule({ overrides: { locateFile: (p) => p.endsWith('.wasm') ? new URL('vendor/zxing_reader.wasm', location.href).href : p }, fireImmediately: true });
const formats = ['Code128', 'Code39', 'Code93', 'EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'ITF', 'DataMatrix', 'QRCode', 'MicroQRCode', 'PDF417', 'Aztec', 'DataBar', 'DataBarExpanded'];
onmessage = async ({ data: { id, w, h, buf } }) => {
  try {
    await ready;
    const r = await ZXingWASM.readBarcodes(new ImageData(new Uint8ClampedArray(buf), w, h), { formats, tryHarder: true, tryRotate: true, tryInvert: false, maxNumberOfSymbols: 24 });
    postMessage({ id, codes: r.filter((b) => b.isValid && b.text.trim().length > 2).map((b) => ({ t: b.text.trim(), f: b.format, y: b.position.topLeft.y, p: [b.position.topLeft, b.position.topRight, b.position.bottomRight, b.position.bottomLeft].map((q) => [q.x, q.y]) })) });
  } catch (e) { postMessage({ id, error: String(e && e.message || e) }); }
};
