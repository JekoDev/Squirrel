// Encode markup delimiters at the JSON boundary without altering stored or signed values.
export function encodeJson(value: unknown): string {
  return JSON.stringify(value).replace(/&/g,'\\u0026').replace(/</g,'\\u003c').replace(/>/g,'\\u003e');
}
