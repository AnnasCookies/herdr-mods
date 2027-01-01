import { Buffer } from "buffer";

// Herdr 0.1.21 on Windows can return an empty string from Buffer.toString()
// and drop every byte in Buffer.concat(). Its string codecs and indexed byte
// reads work. Use the same transport on every desktop, including during check.
export function encodeText(value) {
  return btoa(unescape(encodeURIComponent(String(value))));
}

export function decodeText(encoded) {
  return decodeURIComponent(escape(atob(encoded)));
}

function binaryString(bytes) {
  // Bound the number of arguments even for a multi-megabyte document.
  const parts = [];
  for (let i = 0; i < bytes.length; i += 4096) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 4096)));
  }
  return parts.join("");
}

export const encodeBytes = (bytes) => btoa(binaryString(bytes));
export const utf8Text = (bytes) => decodeURIComponent(escape(binaryString(bytes)));

export function checkTransport() {
  const text = "aé💡";
  const bytes = new Uint8Array(7);
  bytes.set(Buffer.from("YcOp8A==", "base64"));
  bytes.set(Buffer.from("n5Kh", "base64"), 4);
  if (encodeText(text) !== "YcOp8J+SoQ==" || decodeText("YcOp8J+SoQ==") !== text ||
      encodeBytes(bytes) !== "YcOp8J+SoQ==" || utf8Text(bytes) !== text) {
    throw new Error("Preview cannot transfer UTF-8 text and file bytes in this app.");
  }
}
