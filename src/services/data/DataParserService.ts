import { checkJSON, checkedNumber, checkHeaders } from './StrictImport.js';
import { parse as createCSVParser } from 'csv-parse';
import { createReadStream } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { normalizeUserPath } from '../../utils/pathNormalizer.js';

export interface ParsedData {
  rows: Record<string, unknown>[];
  headers: string[];
  format: 'csv' | 'json' | 'xlsx';
  sourceBytes?: number;
  parseDurationMs?: number;
}

export interface DataParserOptions {
  /** Safety bound for materialized output. CSV input itself is streamed. */
  maxRows?: number;
  /** Require an unambiguous flat input for local DashboardSpec snapshots. */
  strict?: boolean;
  /**
   * Byte ceiling for .json input, which cannot be streamed. Ignored for CSV
   * and Excel, both of which are read incrementally.
   */
  maxJsonBytes?: number;
}

const DEFAULT_MAX_ROWS = 1_000_000;

/**
 * A plain decimal number and nothing else: optional sign, no leading zeros on
 * the integer part, no exponent, no leading +.
 *
 * Trailing zeros after the point are deliberately allowed — "1234.50" is a
 * money amount, and a rule that rejected it (as a String(Number(v)) round-trip
 * would) turns every invoice total into text and breaks the charts.
 */
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$|^-?\.\d+$/;

/**
 * Convert a CSV cell to a number only when nothing is lost by doing so.
 *
 * The old rule was `!isNaN(Number(value))`, true for a great many strings that
 * are identifiers rather than quantities — and this product's flagship data is
 * invoices. "007" became 7, a ZIP of "01234" became 1234, "+123456" lost its
 * plus, "1e5" became 100000, a twenty-digit invoice number lost its low digits
 * to float precision, and "Infinity" passed the check and then serialised to
 * null in api/_data.
 *
 * What survives the two checks below is a quantity. Anything else — anything
 * whose written form carries meaning — stays exactly as the file had it.
 *
 * Returns undefined when the value should stay a string.
 */
/**
 * Byte ceiling for a .json source. 256 MB of JSON text becomes several times
 * that as parsed objects, which is already past what a TUI process should be
 * asking of a laptop.
 */
const DEFAULT_MAX_JSON_BYTES = 256 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / 1024 / 1024)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

// Discover late columns while checking every bounded record in one pass.
function unionHeaders(rows: Record<string, unknown>[], strict: boolean): string[] {
  const headers = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (strict && (!row || typeof row !== 'object' || Array.isArray(row)))
      throw Error('JSON row ' + (index + 1) + ': expected a flat object');
    if (row && typeof row === 'object') {
      let column = 0;
      for (const key of Object.keys(row)) {
        column++;
        if (strict && row[key] !== null && typeof row[key] === 'object')
          throw Error('JSON row ' + (index + 1) + ', column ' + column + ': nested values are unsupported');
        headers.add(key);
        if (strict && headers.size > 200) throw Error('JSON row ' + (index + 1) + ': exceeded 200 columns');
      }
    }
  }
  return [...headers];
}

function castNumeric(value: string): number | undefined {
  const trimmed = value.trim();
  if (!PLAIN_NUMBER.test(trimmed)) return undefined;

  const num = Number(trimmed);
  if (!Number.isFinite(num)) return undefined;

  // An integer past 2^53 cannot be held exactly, and the ones that get this
  // long are account and invoice numbers rather than amounts.
  if (!trimmed.includes('.') && !Number.isSafeInteger(num)) return undefined;

  return num;
}

export class DataParserService {
  static async parse(rawFilePath: string, options: DataParserOptions = {}): Promise<ParsedData> {
    const filePath = normalizeUserPath(rawFilePath);
    const ext = extname(filePath).toLowerCase();

    if (ext === '.xls') {
      throw new Error('Legacy .xls workbooks are not supported. Re-save the file as .xlsx and retry.');
    }

    if (!['.csv', '.json', '.xlsx'].includes(ext)) {
      throw new Error(`Unsupported format "${ext}". Supported: .csv, .xlsx, .json`);
    }

    try {
      await access(filePath);
    } catch {
      throw new Error(`File not found: ${filePath}`);
    }

    const startedAt = performance.now();
    const sourceBytes = (await stat(filePath)).size;
    const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS;
    const strict = options.strict ?? false;
    let parsed: ParsedData;

    if (ext === '.csv') {
      parsed = await DataParserService.parseCSVStream(filePath, maxRows, strict);
    } else if (ext === '.xlsx') {
      parsed = await DataParserService.parseExcel(filePath, maxRows, strict);
    } else {
      // Checked before the read, not after the parse. maxRows cannot help
      // here: the CSV path enforces it mid-stream, but JSON has to be whole
      // before it means anything, so a large file is already resident — twice
      // over, as text and as objects — by the time a row count exists to
      // reject. A byte bound is the only limit that can act in time.
      const maxJsonBytes = options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
      if (sourceBytes > maxJsonBytes) {
        throw new Error(
          `JSON file is too large (${formatBytes(sourceBytes)}, limit ${formatBytes(maxJsonBytes)}). ` +
            'The whole document must be held in memory to parse it. ' +
            'Convert it to CSV, which is streamed and has no such limit.',
        );
      }
      parsed = DataParserService.parseJSON(await readFile(filePath, 'utf-8'), maxRows, strict);
    }
    return { ...parsed, sourceBytes, parseDurationMs: performance.now() - startedAt };
  }

  /** Parse the first sheet of an .xlsx workbook into rows. */
  private static async parseExcel(filePath: string, maxRows: number, strict: boolean): Promise<ParsedData> {
    // Lazy import — ExcelJS is only loaded when an Excel file is parsed.
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    // Feed ExcelJS a stream so OpenBoardCLI does not retain a duplicate file buffer.
    await workbook.xlsx.read(createReadStream(filePath));
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      throw new Error('Excel file contains no sheets.');
    }

    const headers: string[] = [];
    const headerRow = sheet.getRow(1);
    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      headers[colNumber - 1] = String(DataParserService.excelCellValue(cell.value) ?? '');
    });

    if (strict) checkHeaders(headers);
    const rows: Record<string, unknown>[] = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;
      if (rows.length >= maxRows) {
        throw new Error(
          `Row limit exceeded (${maxRows.toLocaleString()}). Increase maxRows explicitly to continue.`,
        );
      }
      if (strict)
        row.eachCell((cell, col) => {
          if (col > headers.length && cell.value !== null && cell.value !== '')
            throw Error('XLSX row ' + rowNumber + ', column ' + col + ': value beyond header width');
        });
      const record: Record<string, unknown> = Object.create(null);
      headers.forEach((header, index) => {
        if (!header) return;
        const cell = row.getCell(index + 1);
        const raw = cell.value;
        if (
          strict &&
          raw &&
          typeof raw === 'object' &&
          ('error' in raw ||
            (('formula' in raw || 'sharedFormula' in raw) &&
              (raw.result == null || (typeof raw.result === 'object' && 'error' in raw.result))))
        )
          throw Error(
            `XLSX row ${rowNumber}, column ${index + 1}: export a literal value instead of an unresolved formula or error`,
          );
        const value = DataParserService.excelCellValue(raw);
        if (strict && typeof value === 'number')
          checkedNumber(value, 'XLSX row ' + rowNumber + ', column ' + (index + 1));
        record[header] = value ?? '';
      });
      rows.push(record);
    });

    return { rows, headers: headers.filter(Boolean), format: 'xlsx' };
  }

  /**
   * Normalize an ExcelJS cell value to a JSON-serializable primitive.
   * Date cells become ISO strings so rows stay JSON-serializable for
   * api/_data and the LLM data summary.
   */
  private static excelCellValue(value: unknown): unknown {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object') {
      const cell = value as Record<string, unknown>;
      // Formula cells carry their computed result.
      if ('result' in cell) return DataParserService.excelCellValue(cell.result);
      // Rich text cells: concatenate the runs.
      if (Array.isArray(cell.richText)) {
        return (cell.richText as { text?: string }[]).map((part) => part.text ?? '').join('');
      }
      // Hyperlink cells expose display text.
      if ('text' in cell) return DataParserService.excelCellValue(cell.text);
      // Error cells ({ error: '#N/A' }) and anything else unknown → ''.
      return '';
    }
    return value;
  }

  private static async parseCSVStream(
    filePath: string,
    maxRows: number,
    strict: boolean,
  ): Promise<ParsedData> {
    const stream = createReadStream(filePath);
    // ReadStream.destroy() is asynchronous: on an early validation error the
    // OS file descriptor may still be open when the parse promise rejects.
    // Capture close before reading so callers can safely replace/remove files
    // immediately on Windows, including after a failed strict import.
    const streamClosed = new Promise<void>((resolve) => stream.once('close', resolve));
    // Keep arrays until header and record width checks are complete.
    const parser = createCSVParser({ bom: true, skip_empty_lines: true, relax_column_count: true });
    stream.on('error', (error) => parser.destroy(error)).pipe(parser);
    let headers: string[] | undefined;
    const rows: Record<string, unknown>[] = [];
    try {
      for await (const cells of parser as AsyncIterable<string[]>) {
        if (!headers) {
          headers = cells;
          if (strict) checkHeaders(headers);
          continue;
        }
        if (strict && cells.length !== headers.length)
          throw Error(
            'CSV row ' +
              (rows.length + 2) +
              ': expected ' +
              headers.length +
              ' fields, received ' +
              cells.length +
              '. Use explicit empty cells.',
          );
        if (rows.length >= maxRows)
          throw new Error(
            `Row limit exceeded (${maxRows.toLocaleString()}). Increase maxRows explicitly to continue.`,
          );
        const record: Record<string, unknown> = Object.create(null);
        for (let i = 0; i < Math.min(headers.length, cells.length); i++) {
          const value = cells[i];
          const n = castNumeric(value);
          if (strict && n !== undefined && value.includes('.'))
            checkedNumber(n, 'CSV row ' + (rows.length + 2) + ', column ' + (i + 1), value.trim());
          record[headers[i]] = n ?? (value === 'true' ? true : value === 'false' ? false : value);
        }
        rows.push(record);
      }
    } finally {
      stream.destroy();
      parser.destroy();
      await streamClosed;
    }
    return { rows, headers: headers ?? [], format: 'csv' };
  }

  private static parseJSON(content: string, maxRows: number, strict: boolean): ParsedData {
    let data: unknown;
    try {
      if (strict) checkJSON(content);
      data = JSON.parse(content);
    } catch (e) {
      throw new Error(`JSON parse error: ${e instanceof Error ? e.message : String(e)}`);
    }

    let rows: Record<string, unknown>[];

    if (Array.isArray(data)) {
      rows = data as Record<string, unknown>[];
    } else if (data && typeof data === 'object') {
      // Find the first array property (flatten nested)
      const obj = data as Record<string, unknown>;
      const arrayKey = Object.keys(obj).find((k) => Array.isArray(obj[k]));
      if (strict && arrayKey !== undefined && Object.keys(obj).length !== 1)
        throw Error('JSON row 1: use a flat object or a single array wrapper without extra fields');
      if (arrayKey !== undefined) {
        rows = obj[arrayKey] as Record<string, unknown>[];
      } else {
        rows = [obj];
      }
    } else {
      if (strict) throw Error('JSON row 1: expected a flat object');
      rows = [];
    }

    if (rows.length > maxRows) {
      throw new Error(
        `Row limit exceeded (${maxRows.toLocaleString()}). Increase maxRows explicitly to continue.`,
      );
    }

    return { rows, headers: unionHeaders(rows, strict), format: 'json' };
  }
}
