/** Numbers as text. The minus sign is U+2212, as in the drawings. */
const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** At most `digits` significant digits; very large and very small numbers as powers of ten. */
export function formatNumber(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return '';
  if (value === 0) return '0';
  const size = Math.abs(value);
  if (Number.isInteger(value) && size < 1e6) return sign(String(value));
  if (size >= 1e6 || size < 1e-3) {
    const [mantissa, exponent] = value.toExponential(digits - 1).split('e') as [string, string];
    const short = trim(mantissa);
    const power = [...exponent.replace('+', '')]
      .map((c) => (c === '-' ? '⁻' : SUPERSCRIPT[Number(c)]))
      .join('');
    return `${short === '1' ? '' : short === '-1' ? '−' : `${sign(short)} × `}10${power}`;
  }
  return sign(trim(size >= 10 ** digits ? value.toFixed(0) : value.toPrecision(digits)));
}
/** With a fixed number of decimals, for values on a grid. */
export const formatFixed = (value: number, decimals: number): string =>
  sign(value.toFixed(decimals).replace(/^-(0(?:\.0*)?)$/, '$1'));

const trim = (text: string) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);
const sign = (text: string) => text.replace('-', '−');

/** Decimals that are needed to write every one of `values` exactly, at most 10. */
export function decimalsOf(...values: number[]): number {
  let decimals = 0;
  for (const value of values)
    while (
      decimals < 10 &&
      Math.abs(Number(value.toFixed(decimals)) - value) > 1e-9 * Math.max(1e-9, Math.abs(value))
    )
      decimals++;
  return decimals;
}
/** What a number field shows: exact enough to be read back as the same settable value. */
export const plainNumber = (value: number): string => String(Number(value.toPrecision(12)));

/** Ticks at 1, 2, or 5 times a power of ten, about `count` of them. */
export function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / power;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power;
}
/** Integer multiples of `step` in a range. */
export function multiples(minimum: number, maximum: number, step: number): number[] {
  const slack = 1e-9 * (maximum - minimum);
  const first = Math.ceil((minimum - slack) / step);
  const last = Math.floor((maximum + slack) / step);
  if (last - first > 1000) return [];
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, k) => (first + k) * step);
}
