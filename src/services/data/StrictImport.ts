import Decimal from 'decimal.js-light';
import { visit } from 'jsonc-parser';

// The chart model uses JS numbers and the template displays fractional
// values at 15 significant digits. Both boundaries must preserve the value.
export function checkedNumber(value: number, context: string, source?: string) {
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    throw Error(context + ': unsafe numeric range. Store identifiers as text.');
  if (source !== undefined && !new Decimal(source).eq(value))
    throw Error(context + ': numeric precision loss. Store identifiers as text.');
  if (!Number.isInteger(value) && Number(value.toPrecision(15)) !== value)
    throw Error(context + ': fractional values support up to 15 significant digits.');
  return value;
}

// Scan decoded names and original numeric tokens before JSON.parse can
// overwrite even equal keys or round an unsafe number. Native parsing still
// enforces JSON grammar. Object scopes are independent, including wrappers.
export function checkJSON(text: string) {
  const scopes: Set<string>[] = [];
  const where = (line: number, column: number) => 'JSON line ' + (line + 1) + ', column ' + (column + 1);
  let depth = 0;
  function begin() {
    if (++depth > 4) throw Error('JSON nesting too deep. Use flat records.');
  }
  visit(
    text,
    {
      onArrayBegin: begin,
      onArrayEnd() {
        depth--;
      },
      onObjectBegin() {
        begin();
        scopes.push(new Set());
      },
      onObjectEnd() {
        depth--;
        scopes.pop();
      },
      onObjectProperty(key, _offset, _length, line, column) {
        const keys = scopes.at(-1)!;
        if (keys.has(key)) throw Error(where(line, column) + ': duplicate JSON key');
        keys.add(key);
      },
      onLiteralValue(value, offset, length, line, column) {
        if (typeof value !== 'number') return;
        if (length > 512) throw Error(where(line, column) + ': numeric literal too long');
        checkedNumber(value, where(line, column), text.slice(offset, offset + length));
      },
      onError(_code, _offset, _length, line, column) {
        throw Error(where(line, column) + ': invalid JSON');
      },
    },
    { disallowComments: true },
  );
}

export function checkHeaders(headers: string[]) {
  const seen = new Set<string>();
  if (!headers.length || headers.length > 200) throw Error('Expected 1–200 header columns in row 1');
  for (let i = 0; i < headers.length; i++) {
    const name = headers[i]?.trim();
    const where = 'Header row 1, column ' + (i + 1);
    if (!name) throw Error(where + ': blank header');
    if (seen.has(name)) throw Error(where + ': duplicate header');
    seen.add(name);
  }
}
