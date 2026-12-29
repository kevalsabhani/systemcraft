/** The text of a file. Windows PowerShell writes the output of `terraform show -json > plan.json` as UTF-16, and other
 *  Windows programs put a mark in front of UTF-8. On its own, so that the page can use it without the importers. */
export function decodeText(bytes: Uint8Array): string {
  const [a, b] = bytes;
  // the decoder takes the mark away
  return new TextDecoder(a === 0xff && b === 0xfe ? "utf-16le" : a === 0xfe && b === 0xff ? "utf-16be" : "utf-8").decode(bytes);
}
