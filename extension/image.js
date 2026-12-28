const LIMIT = 50 * 1024;

export async function load(src) {
  if (src.startsWith("data:")) {
    const bytes = Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (c) => c.charCodeAt(0));
    return new Blob([bytes]);
  }
  const res = await fetch(src, { credentials: "omit" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

// Shrinks an image to a WebP of at most 50 KB.
export async function compress(src) {
  const bitmap = await createImageBitmap(await load(src));
  for (const max of [800, 640, 480, 360]) {
    const scale = Math.min(1, max / bitmap.width);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.65, 0.5, 0.35]) {
      const blob = await canvas.convertToBlob({ type: "image/webp", quality });
      if (blob.size <= LIMIT) return { blob, width: canvas.width, height: canvas.height };
    }
  }
  throw new Error("image too large");
}

export async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
