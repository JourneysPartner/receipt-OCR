'use strict';

const crypto = require('node:crypto');
const zlib = require('node:zlib');

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return Buffer.from(data);
  if (Array.isArray(data) || ArrayBuffer.isView(data)) {
    return Buffer.from(Array.from(data, (byte) => (Number(byte) + 256) & 0xff));
  }
  return Buffer.from(String(data), 'utf8');
}

function signedBytes(buffer) {
  return Array.from(buffer, (byte) => (byte > 127 ? byte - 256 : byte));
}

function zonedParts(date, timezone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  return Object.fromEntries(formatter.formatToParts(date)
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, part.value]));
}

function timezoneOffset(date, timezone, parts) {
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offsetMinutes = Math.round((asUtc - date.getTime()) / 60000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absolute = Math.abs(offsetMinutes);
  return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
}

function formatDate(date, timezone, pattern) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new TypeError('Utilities.formatDate requires a valid Date');
  }
  const parts = zonedParts(date, timezone);
  if (pattern === 'yyyy') return parts.year;
  if (pattern === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
  if (pattern === 'yyyyMMdd-HHmm') {
    return `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}`;
  }
  if (pattern === "yyyy-MM-dd'T'HH:mm:ssXXX") {
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${timezoneOffset(date, timezone, parts)}`;
  }
  throw new Error(`Unsupported Utilities.formatDate pattern in test stub: ${pattern}`);
}

/** 小さい ZIP の読み取り（無圧縮 0・deflate 8）。中身はテストが作る。 */
function readZipEntries(buffer) {
  if (!buffer || buffer.length < 22) throw new Error('Invalid zip: too small');
  let eocd = -1;
  const searchStart = Math.max(0, buffer.length - 22 - 65535);
  for (let offset = buffer.length - 22; offset >= searchStart; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error('Invalid zip: end of central directory not found');
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > buffer.length ||
        buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid zip: central directory entry');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.slice(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extraLength + commentLength;
    if (localOffset + 30 > buffer.length ||
        buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('Invalid zip: local header');
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > buffer.length) {
      throw new Error('Invalid zip: compressed data');
    }
    const compressed = buffer.slice(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) data = zlib.inflateRawSync(compressed);
    else throw new Error(`Unsupported zip compression method: ${method}`);
    entries.push({name: name, data: data});
  }
  return entries;
}

function createUtilitiesStub(onSleep) {
  const blobBuffers = new WeakMap();
  function makeBlob(data, contentType, name) {
    const buffer = toBuffer(data);
    const blob = Object.freeze({
      getBytes: () => signedBytes(buffer),
      getDataAsString: (charset = 'UTF-8') => {
        if (/^utf-?8$/i.test(charset)) return buffer.toString('utf8');
        if (/^(shift[_-]?jis|windows-31j|cp932)$/i.test(charset)) return new TextDecoder('shift_jis').decode(buffer);
        throw new Error(`Unsupported blob charset in test stub: ${charset}`);
      },
      getContentType: () => contentType || null,
      getName: () => name || null
    });
    blobBuffers.set(blob, buffer);
    return blob;
  }
  function unzip(blob) {
    const buffer = blobBuffers.get(blob) || toBuffer(
      blob && typeof blob.getBytes === 'function' ? blob.getBytes() : blob);
    return readZipEntries(buffer).map((entry) =>
      makeBlob(entry.data, 'application/octet-stream', entry.name));
  }
  return Object.freeze({
    DigestAlgorithm: Object.freeze({SHA_256: 'SHA_256'}),
    computeDigest(algorithm, bytes) {
      if (algorithm !== 'SHA_256') throw new Error(`Unsupported digest algorithm: ${algorithm}`);
      return signedBytes(crypto.createHash('sha256').update(toBuffer(bytes)).digest());
    },
    newBlob(data, contentType, name) {
      return makeBlob(data, contentType, name);
    },
    base64Encode(data) {
      if (data === undefined || data === null) {
        throw new TypeError('base64Encode requires data');
      }
      return toBuffer(data).toString('base64');
    },
    unzip(blob) {
      return unzip(blob);
    },
    formatDate,
    base64Decode(base64) {
      if (typeof base64 !== 'string') throw new TypeError('base64Decode requires a string');
      const text = base64.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
        throw new Error('Invalid base64 input');
      }
      return signedBytes(Buffer.from(text, 'base64'));
    },
    getUuid: () => crypto.randomUUID(),
    sleep: (milliseconds) => {
      if (typeof onSleep === 'function') onSleep(Number(milliseconds) || 0);
    }
  });
}

function columnToNumber(column) {
  let result = 0;
  for (const char of String(column).toUpperCase()) {
    if (char < 'A' || char > 'Z') throw new Error(`Invalid column: ${column}`);
    result = result * 26 + char.charCodeAt(0) - 64;
  }
  return result;
}

function numberToColumn(number) {
  let value = Number(number);
  let result = '';
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

// `SpreadsheetApp` の読みだけを古い控えに差し替えるための深さ。Sheets API の
// 読みの間は 1 以上にして、今の値を読ませる（cash 38 以降）。
let staleAppReadDepth = 0;
function withCurrentApiRead(fn) {
  staleAppReadDepth += 1;
  try { return fn(); } finally { staleAppReadDepth -= 1; }
}

function unquoteSheetName(name) {
  const text = String(name);
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

function parseA1(a1, defaults = {}) {
  let source = String(a1);
  let sheetName = defaults.sheetName || null;
  const bang = source.lastIndexOf('!');
  if (bang >= 0) { sheetName = unquoteSheetName(source.slice(0, bang)); source = source.slice(bang + 1); }
  const pair = source.split(':');
  const parseCell = (cell, fallbackRow, fallbackColumn) => {
    const match = String(cell || '').match(/^([A-Za-z]+)?(\d+)?$/);
    if (!match) throw new Error(`Unsupported A1 notation: ${a1}`);
    return {row: match[2] ? Number(match[2]) : fallbackRow, column: match[1] ? columnToNumber(match[1]) : fallbackColumn};
  };
  const start = parseCell(pair[0], 1, 1);
  const end = parseCell(pair[1] || pair[0], defaults.maxRows || start.row, defaults.maxColumns || start.column);
  return {sheetName, row: start.row, column: start.column,
    numRows: end.row - start.row + 1, numColumns: end.column - start.column + 1};
}

function cloneCellValue(value) { return value instanceof Date ? new Date(value.getTime()) : value; }

/** 実 Sheets の FORMATTED_VALUE。表示形式 `0000` の 12 は '0012' になる。 */
function formatValueForRender(value, format, renderOption) {
  if (renderOption !== 'FORMATTED_VALUE') return value;
  if (value === '' || value === null || value === undefined) return value;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    const pattern = String(format || 'General');
    if (/^0+$/.test(pattern)) {
      const text = String(value);
      return text.length < pattern.length ? '0'.repeat(pattern.length - text.length) + text : text;
    }
    return String(value);
  }
  return String(value);
}

function interpretUserEntered(value, valueInputOption) {
  if (valueInputOption !== 'USER_ENTERED') return value;
  if (typeof value !== 'string') return value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T00:00:00+09:00`);
  }
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function trimTrailingValues(rows) {
  const trimmed = rows.map((row) => {
    let width = row.length;
    while (width > 0 && (row[width - 1] === '' || row[width - 1] === null)) width -= 1;
    return row.slice(0, width);
  });
  let height = trimmed.length;
  while (height > 0 && trimmed[height - 1].length === 0) height -= 1;
  return trimmed.slice(0, height);
}

// 実GASでは Range の読み書き・flush・Sheets APIの各呼出しが、それぞれ
// サーバーへの往復になる（1往復およそ0.1〜1秒）。処理が6分上限に当たるか
// どうかを決めるのは計算量ではなくこの往復回数なので、テストから見える
// ように数える。`depth`はcopyToのように実機では1往復で済む操作の内側を
// 二重に数えないための抑止。
const roundTrips = {rangeReads: 0, rangeWrites: 0, flushes: 0, _depth: 0};
// 書込の順をテストから見るための控え。セルを書く経路（Range.setValues と
// Sheets.Values.update）を、呼ばれた順に 1 件ずつ残す。値そのものは残さない。
const writeLog = [];
function recordWrite(kind, sheetName, spreadsheetId, detail) {
  writeLog.push(Object.assign({kind: String(kind), sheetName: sheetName === null ? null : String(sheetName),
    spreadsheetId: String(spreadsheetId)}, detail || {}));
}
// clearContent が効かない状況を作る切り替え（雛形の取引先一覧の読返しを検査する）。
let clearContentIgnored = false;
let roundTripListener = null;
  let valuesBatchUpdateListener = null;
  let valuesUpdateListener = null;
function countRoundTrip(kind) {
  if (roundTrips._depth !== 0) return;
  roundTrips[kind] += 1;
  if (roundTripListener) roundTripListener(kind);
}
function asOneRoundTrip(kind, fn) {
  countRoundTrip(kind);
  roundTrips._depth += 1;
  try { return fn(); } finally { roundTrips._depth -= 1; }
}

class MemoryRange {
  constructor(sheet, row, column, numRows, numColumns) {
    this.sheet = sheet; this.row = row; this.column = column; this.numRows = numRows; this.numColumns = numColumns;
  }
  getRow() { return this.row; }
  getColumn() { return this.column; }
  getNumRows() { return this.numRows; }
  getNumColumns() { return this.numColumns; }
  getA1Notation() {
    const start = `${numberToColumn(this.column)}${this.row}`;
    const end = `${numberToColumn(this.column + this.numColumns - 1)}${this.row + this.numRows - 1}`;
    return start === end ? start : `${start}:${end}`;
  }
  getValues() { countRoundTrip('rangeReads'); return this.sheet._read(this.row, this.column, this.numRows, this.numColumns, false); }
  getFormulas() { countRoundTrip('rangeReads'); return this.sheet._read(this.row, this.column, this.numRows, this.numColumns, true); }
  getValue() { return this.getValues()[0][0]; }
  getFormula() { return this.getFormulas()[0][0]; }
  setValues(values) {
    if (!Array.isArray(values) || values.length !== this.numRows ||
        values.some((row) => !Array.isArray(row) || row.length !== this.numColumns)) {
      throw new RangeError('setValues dimensions do not match range');
    }
    countRoundTrip('rangeWrites');
    recordWrite('range.setValues', this.sheet.getName(), this.sheet.getParent().getId(),
      {row: this.row, column: this.column, numRows: this.numRows, numColumns: this.numColumns});
    // setValuesでの追記も、appendRowと同じ入れ子実行の仕掛けを通す。
    if (this.sheet.beforeAppendHook && this.row > this.sheet._lastContentRow()) {
      const hook = this.sheet.beforeAppendHook; this.sheet.beforeAppendHook = null; hook();
    }
    this.sheet._write(this.row, this.column, values, false); return this;
  }
  setFormulas(values) {
    if (!Array.isArray(values) || values.length !== this.numRows ||
        values.some((row) => !Array.isArray(row) || row.length !== this.numColumns)) {
      throw new RangeError('setFormulas dimensions do not match range');
    }
    countRoundTrip('rangeWrites');
    this.sheet._write(this.row, this.column, values, true); return this;
  }
  setValue(value) { return this.setValues([[value]]); }
  setFormula(value) { return this.setFormulas([[value]]); }
  getNumberFormats() {
    return Array.from({length: this.numRows}, (_, r) => Array.from({length: this.numColumns},
      (_, c) => this.sheet._format(this.row + r, this.column + c)));
  }
  getNumberFormat() { return this.getNumberFormats()[0][0]; }
  setNumberFormat(format) {
    for (let r = 0; r < this.numRows; r += 1) {
      for (let c = 0; c < this.numColumns; c += 1) {
        this.sheet._setFormat(this.row + r, this.column + c, format);
      }
    }
    return this;
  }
  setNumberFormats(formats) {
    formats.forEach((row, r) => row.forEach((format, c) =>
      this.sheet._setFormat(this.row + r, this.column + c, format)));
    return this;
  }
  getDataValidations() {
    countRoundTrip('rangeReads');
    return Array.from({length: this.numRows}, (_, r) => Array.from({length: this.numColumns},
      (_, c) => this.sheet._dataValidation(this.row + r, this.column + c)));
  }
  setDataValidation(validation) {
    countRoundTrip('rangeWrites');
    recordWrite('range.setDataValidation', this.sheet.getName(), this.sheet.getParent().getId(),
      {row: this.row, column: this.column, numRows: this.numRows, numColumns: this.numColumns,
        criteriaType: validation && typeof validation.getCriteriaType === 'function' ?
          String(validation.getCriteriaType()) : null});
    for (let r = 0; r < this.numRows; r += 1) {
      for (let c = 0; c < this.numColumns; c += 1) {
        this.sheet._setDataValidation(this.row + r, this.column + c, validation || null);
      }
    }
    return this;
  }
  setDataValidations(validations) {
    if (!Array.isArray(validations) || validations.length !== this.numRows ||
        validations.some((row) => !Array.isArray(row) || row.length !== this.numColumns)) {
      throw new RangeError('setDataValidations dimensions do not match range');
    }
    countRoundTrip('rangeWrites');
    recordWrite('range.setDataValidations', this.sheet.getName(), this.sheet.getParent().getId(),
      {row: this.row, column: this.column, numRows: this.numRows, numColumns: this.numColumns});
    validations.forEach((row, r) => row.forEach((validation, c) =>
      this.sheet._setDataValidation(this.row + r, this.column + c, validation || null)));
    return this;
  }
  clearContent() {
    if (clearContentIgnored) return this;
    const blanks = Array.from({length: this.numRows}, () => Array(this.numColumns).fill(''));
    this.sheet._write(this.row, this.column, blanks, false); this.sheet._write(this.row, this.column, blanks, true); return this;
  }
  // 実 Range.copyTo はセルの内容をまとめて複製する。setValues + setFormulas
  // に分解すると、空文字列の数式が直前に書いた値を消してしまう（_write を見よ）。
  // なお実 Sheets は相対参照を移動先へずらすが、ここでは式を字句のまま複製する。
  copyTo(destination) {
    return asOneRoundTrip('rangeWrites', () => this._copyTo(destination));
  }
  _copyTo(destination) {
    const values = this.getValues();
    const formulas = this.getFormulas();
    values.forEach((row, r) => row.forEach((value, c) => {
      const cell = destination.sheet.getRange(destination.row + r, destination.column + c);
      cell.setValue(value);
      if (formulas[r][c] !== '') cell.setFormula(formulas[r][c]);
    }));
    return destination;
  }
}

class MemorySheet {
  constructor(parent, name, options = {}) {
    this.parent = parent; this.name = name;
    this.hidden = options.hidden === true;
    this.maxRows = options.maxRows || Math.max(1000, (options.values || []).length || 1);
    this.maxColumns = options.maxColumns || Math.max(26, Math.max(0, ...(options.values || []).map((r) => r.length)));
    this.values = Array.from({length: this.maxRows}, () => Array(this.maxColumns).fill(''));
    this.formulas = Array.from({length: this.maxRows}, () => Array(this.maxColumns).fill(''));
    // セルごとの入力規則。無いセルは null。
    this.validations = {};
    this.beforeAppendHook = null;
    // `SpreadsheetApp` の読みだけを古い控えに差し替える仕掛け（既定は無効）。
    this.staleSpreadsheetAppSnapshot = null;
    if (options.values && options.values.length) {
      const width = Math.max(1, ...options.values.map((r) => r.length));
      this.getRange(1, 1, options.values.length, width).setValues(options.values.map((row) => row.concat(Array(width - row.length).fill(''))));
    }
    if (options.formulas && options.formulas.length) {
      // 初期状態の組み立てであって「数式を書く操作」ではないので、
      // 空数式で値を消す実 Sheets の挙動（_write を見よ）は適用しない。
      options.formulas.forEach((row, r) => row.forEach((formula, c) => {
        if (formula !== '') this.formulas[r][c] = formula;
      }));
    }
  }
  getName() { return this.name; }
  isSheetHidden() { return this.hidden; }
  setName(name) { this.name = String(name); return this; }
  getProtections() { return (this.protections || []).slice(); }
  getParent() { return this.parent; }
  getSheetId() { return this.parent.sheets.indexOf(this) + 1; }
  getMaxRows() {
    if (this.staleSpreadsheetAppSnapshot && staleAppReadDepth === 0) {
      return this.staleSpreadsheetAppSnapshot.maxRows;
    }
    return this.staleSpreadsheetAppView && this.staleSpreadsheetAppView.maxRows !== undefined
      ? this.staleSpreadsheetAppView.maxRows : this.maxRows;
  }
  getMaxColumns() { return this.maxColumns; }
  insertColumnsAfter(afterPosition, howMany) {
    const count = Number(howMany);
    if (!Number.isInteger(count) || count < 1) throw new Error('insertColumnsAfter requires a positive count');
    this.maxColumns += count;
    this.values.forEach((row) => { for (let i = 0; i < count; i += 1) row.push(''); });
    this.formulas.forEach((row) => { for (let i = 0; i < count; i += 1) row.push(''); });
    return this;
  }
  getLastRow() {
    if (this.staleSpreadsheetAppSnapshot && staleAppReadDepth === 0) {
      return this.staleSpreadsheetAppSnapshot.lastRow;
    }
    if (this.staleSpreadsheetAppView && this.staleSpreadsheetAppView.lastRow !== undefined) {
      return this.staleSpreadsheetAppView.lastRow;
    }
    return this._lastContentRow();
  }
  _lastContentRow() {
    for (let row = this.maxRows - 1; row >= 0; row -= 1) {
      if (this.values[row].some((v) => v !== '' && v !== null) || this.formulas[row].some((v) => v !== '')) return row + 1;
    }
    return 0;
  }
  getLastColumn() {
    if (this.staleSpreadsheetAppSnapshot && staleAppReadDepth === 0) {
      return this.staleSpreadsheetAppSnapshot.lastColumn;
    }
    let result = 0;
    for (let row = 0; row < this.maxRows; row += 1) {
      for (let column = this.maxColumns - 1; column >= 0; column -= 1) {
        if (this.values[row][column] !== '' || this.formulas[row][column] !== '') { result = Math.max(result, column + 1); break; }
      }
    }
    return result;
  }
  getRange(rowOrA1, column, numRows = 1, numColumns = 1) {
    if (typeof rowOrA1 === 'string') {
      const parsed = parseA1(rowOrA1, {sheetName: this.name, maxRows: this.maxRows, maxColumns: this.maxColumns});
      return this.getRange(parsed.row, parsed.column, parsed.numRows, parsed.numColumns);
    }
    const row = Number(rowOrA1);
    if (![row, column, numRows, numColumns].every(Number.isInteger) || row < 1 || column < 1 || numRows < 1 || numColumns < 1) {
      throw new RangeError('Invalid range coordinates');
    }
    this._ensureSize(row + numRows - 1, column + numColumns - 1);
    return new MemoryRange(this, row, column, numRows, numColumns);
  }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  createTextFinder(findText) {
    const sheet = this; let entire = false; let matchCase = false;
    return {
      matchEntireCell(value) { entire = Boolean(value); return this; },
      matchCase(value) { matchCase = Boolean(value); return this; },
      findAll() {
        const wanted = matchCase ? String(findText) : String(findText).toLowerCase();
        const found = [];
        for (let r = 0; r < sheet.getLastRow(); r += 1) {
          for (let c = 0; c < sheet.getLastColumn(); c += 1) {
            const raw = sheet.values[r][c];
            const text = matchCase ? String(raw) : String(raw).toLowerCase();
            if ((entire && text === wanted) || (!entire && text.includes(wanted))) found.push(sheet.getRange(r + 1, c + 1));
          }
        }
        return found;
      }
    };
  }
  appendRow(row) {
    if (this.beforeAppendHook) { const hook = this.beforeAppendHook; this.beforeAppendHook = null; hook(); }
    const target = this.getLastRow() + 1;
    this.getRange(target, 1, 1, Math.max(1, row.length)).setValues([row.length ? row : ['']]); return this;
  }
  insertRowsAfter(afterPosition, howMany) {
    if (!Number.isInteger(afterPosition) || !Number.isInteger(howMany) || howMany < 1) throw new RangeError('Invalid row insertion');
    while (this.maxRows < afterPosition) this._ensureSize(this.maxRows + 1, this.maxColumns);
    const values = Array.from({length: howMany}, () => Array(this.maxColumns).fill(''));
    const formulas = Array.from({length: howMany}, () => Array(this.maxColumns).fill(''));
    this.values.splice(afterPosition, 0, ...values); this.formulas.splice(afterPosition, 0, ...formulas); this.maxRows += howMany; return this;
  }
  deleteRow(rowPosition) {
    if (!Number.isInteger(rowPosition) || rowPosition < 1 || rowPosition > this.maxRows) throw new RangeError('Invalid row deletion');
    this.values.splice(rowPosition - 1, 1); this.formulas.splice(rowPosition - 1, 1); this.maxRows -= 1; return this;
  }
  deleteRows(rowPosition, howMany) { for (let i = 0; i < howMany; i += 1) this.deleteRow(rowPosition); return this; }
  setBeforeAppendHook(hook) { this.beforeAppendHook = hook; }
  _ensureSize(rows, columns) {
    if (columns > this.maxColumns) {
      for (const row of this.values) row.push(...Array(columns - this.maxColumns).fill(''));
      for (const row of this.formulas) row.push(...Array(columns - this.maxColumns).fill(''));
      this.maxColumns = columns;
    }
    while (this.maxRows < rows) {
      this.values.push(Array(this.maxColumns).fill('')); this.formulas.push(Array(this.maxColumns).fill('')); this.maxRows += 1;
    }
  }
  /** 表示形式。既定は自動（'General'）。 */
  _format(row, column) {
    const key = `${row}:${column}`;
    return (this.formats && this.formats[key]) || 'General';
  }
  _setFormat(row, column, format) {
    if (!this.formats) this.formats = {};
    this.formats[`${row}:${column}`] = String(format);
  }
  _dataValidation(row, column) {
    return (this.validations && this.validations[`${row}:${column}`]) || null;
  }
  _setDataValidation(row, column, validation) {
    if (!this.validations) this.validations = {};
    this.validations[`${row}:${column}`] = validation;
  }
  _read(row, column, numRows, numColumns, formulas) {
    // 走査量を検査できるようにする（INV-25）。スタブ上では全面走査も一瞬で
    // 終わるため、回数と面積で見るしかない。
    if (this.parent && this.parent.counters) {
      this.parent.counters.rangeReads += 1;
      this.parent.counters.cellsRead += numRows * numColumns;
    }
    const stale = this.staleSpreadsheetAppSnapshot && staleAppReadDepth === 0
      ? this.staleSpreadsheetAppSnapshot : null;
    const source = stale ? (formulas ? stale.formulas : stale.values)
      : (formulas ? this.formulas : this.values);
    return Array.from({length: numRows}, (_, r) => Array.from({length: numColumns}, (_, c) => cloneCellValue(source[row + r - 1][column + c - 1])));
  }
  _write(row, column, matrix, formulas) {
    this._ensureSize(row + matrix.length - 1, column + matrix[0].length - 1);
    const target = formulas ? this.formulas : this.values;
    matrix.forEach((values, r) => values.forEach((value, c) => {
      target[row + r - 1][column + c - 1] = cloneCellValue(value);
      if (!formulas && value !== '') this.formulas[row + r - 1][column + c - 1] = '';
      // 実 Sheets では setFormulas に空文字列を渡すとセルの内容が消える。
      // 値と数式を別配列に持つ都合でここを省くと、setValues の直後に
      // setFormulas([['', ...]]) を呼ぶ実装が本番でだけ値を失う。
      if (formulas && value === '') this.values[row + r - 1][column + c - 1] = '';
    }));
  }
}

class MemorySpreadsheet {
  constructor(id, options = {}) {
    this.id = String(id); this.name = options.name || this.id; this.sheets = [];
    this.ownerEmail = options.ownerEmail || null; this.activeSheet = null;
    this.appProperties = options.appProperties || null;
    this.createdTime = options.createdTime ? new Date(options.createdTime) : null;
    this.trashed = options.trashed === true;
    // 共有の編集者。`getEditors`／`addEditor` の模型だけが使う（既定は空）。
    this.editors = (options.editors || []).map(String);
    this.counters = {rangeReads: 0, cellsRead: 0};
    for (const spec of options.sheets || []) this.insertSheet(spec.name, spec);
  }
  getId() { return this.id; }
  getName() { return this.name; }
  isTrashed() { return this.trashed; }
  getUrl() { return `https://docs.google.com/spreadsheets/d/${this.id}`; }
  getOwner() {
    return this.ownerEmail === null ? null : {getEmail: () => this.ownerEmail};
  }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(name) { return this.sheets.find((sheet) => sheet.getName() === name) || null; }
  insertSheet(name, options = {}) {
    if (this.getSheetByName(name)) throw new Error(`Sheet already exists: ${name}`);
    const sheet = new MemorySheet(this, String(name), options); this.sheets.push(sheet); return sheet;
  }
  deleteSheet(sheet) { const index = this.sheets.indexOf(sheet); if (index < 0) throw new Error('Unknown sheet'); this.sheets.splice(index, 1); }
  setActiveSheet(sheet) {
    if (!sheet || sheet.getParent() !== this) throw new Error('Sheet belongs to another spreadsheet');
    this.activeSheet = sheet; return sheet;
  }
  getActiveSheet() { return this.activeSheet; }
}

class MemoryDriveFile {
  constructor(id, options, utilities) {
    this.id = String(id); this.name = options.name || this.id; this.contentType = options.contentType || 'application/octet-stream';
    this.bytes = toBuffer(options.bytes || options.data || ''); this.utilities = utilities; this.renameAllowed = options.renameAllowed !== false;
    this.lastUpdated = options.lastUpdated || new Date();
    // Drive.Files.copy の変換シミュレーション用。XLSXの中身をシート配列で
    // 持たせる（実DriveはバイナリをGoogleシートへ変換する）。
    this.xlsxSheets = options.xlsxSheets || null;
    this.targetMimeType = options.targetMimeType || null;
    this.targetId = options.targetId || null;
    this.trashed = options.trashed === true;
    this.createdTime = options.createdTime ? new Date(options.createdTime) : this.lastUpdated;
    this.revisionId = options.revisionId || null;
    this.appProperties = options.appProperties || null;
    // 共有の編集者（`getEditors`／`addEditor`）。
    this.editors = (options.editors || []).map(String);
    // 最後に更新した人（`Drive.Files.list`／`get` の `lastModifyingUser(me)`）。
    // 指定が無ければ今までどおり欄を持たせない（既存テストの形を変えない）。
    this.lastModifyingUser = options.lastModifyingUser;
    // 持ち主（口座明細の受け渡しフォルダの確かめだけが使う。既定は null）。
    // 既存のファイルの直列化（`JSON.stringify`）を変えないよう、列挙しない。
    Object.defineProperty(this, 'ownerEmail', {
      value: options.ownerEmail === undefined ? (options.owner || null) : options.ownerEmail,
      writable: true, enumerable: false, configurable: true
    });
    // `getBlob` を呼ばれた回数（大きさで読まないことを数える。既定は 0）。
    // 数えるだけで、ファイルの直列化には出さない。
    Object.defineProperty(this, 'blobReads', {
      value: 0, writable: true, enumerable: false, configurable: true
    });
    // Drive への書込を数える口（S2・reg 18）。テストの模型だけが使う。
    this.onWrite = typeof options.onWrite === 'function' ? options.onWrite : null;
    // `isTrashed` を呼ばれた回数と、何回目で投げるか（口座明細の「読めない」を
    // 試すテストだけが使う。既定は 0＝投げない）。直列化には出さない。
    Object.defineProperty(this, 'trashedCalls', {
      value: 0, writable: true, enumerable: false, configurable: true
    });
    Object.defineProperty(this, 'trashedFailureOnCall', {
      value: 0, writable: true, enumerable: false, configurable: true
    });
    // 一覧の File 代用品を展開しても、種類で判定するための口を引き継ぐ。
    this.getMimeType = this.getMimeType.bind(this);
  }
  getId() { return this.id; }
  getName() { return this.name; }
  setName(name) {
    if (!this.renameAllowed) throw new Error('Drive rename denied');
    if (this.onWrite) this.onWrite('renameFile', this.id, {name: String(name)});
    this.name = String(name); return this;
  }
  getBlob() { this.blobReads += 1; return this.utilities.newBlob(this.bytes, this.contentType, this.name); }
  getMimeType() { return this.contentType; }
  getOwner() {
    return this.ownerEmail === null || this.ownerEmail === undefined ?
      null : {getEmail: () => String(this.ownerEmail)};
  }
  /** 口座明細の掃除（`opsFreeeBankSweep`）だけが使う。 */
  setTrashed(flag) {
    this.trashed = Boolean(flag);
    if (this.onWrite) this.onWrite('trashFile', this.id, {trashed: this.trashed});
    return this;
  }
  getTargetMimeType() { return this.targetMimeType; }
  getTargetId() { return this.targetId; }
  isTrashed() {
    this.trashedCalls = Number(this.trashedCalls || 0) + 1;
    if (this.trashedFailureOnCall && this.trashedCalls >= this.trashedFailureOnCall) {
      throw new Error('Fake isTrashed failure');
    }
    return this.trashed;
  }
  getSize() { return this.bytes.length; }
  getLastUpdated() { return new Date(this.lastUpdated.getTime()); }
  getEditors() { return (this.editors || []).map((email) => ({getEmail: () => String(email)})); }
  addEditor(email) {
    const value = email && typeof email === 'object' && typeof email.getEmail === 'function' ?
      email.getEmail() : String(email);
    if (this.editors.indexOf(value) < 0) this.editors.push(value);
    if (this.onWrite) this.onWrite('addEditor', this.id, {email: value});
    return this;
  }
}

class MemoryScriptLock {
  constructor() { this.reset(); }
  tryLock() {
    this.tryCount += 1;
    if (this.results.length && !this.results.shift()) return false;
    if (this.locked) return false;
    this.locked = true; return true;
  }
  releaseLock() { if (this.locked) { this.locked = false; this.releaseCount += 1; } }
  setTryLockResults(results) { this.results = results.slice(); }
  reset() { this.locked = false; this.results = []; this.tryCount = 0; this.releaseCount = 0; }
}

function createGasStubs() {
  const sleepCalls = [];
  let sleepHook = null;
  const Utilities = createUtilitiesStub((milliseconds) => {
    sleepCalls.push(milliseconds);
    if (sleepHook) sleepHook(milliseconds);
  });
  const spreadsheets = new Map(); const files = new Map(); const folders = new Map(); const properties = new Map();
  const scriptCacheValues = new Map();
  // Drive の操作（読取も含む）。S2・reg 18 が「書込 0・明細ファイルを開かない」を
  // 数えるための記録であり、既存の振る舞いには影響しない。
  const driveOps = [];
  const openedSpreadsheetIds = [];
  let driveOpListener = null;
  const recordDrive = (op, id, extra) => {
    const entry = Object.assign({op: String(op), id: String(id)}, extra || {});
    driveOps.push(entry);
    if (driveOpListener) driveOpListener(Object.assign({}, entry));
  };
  // 記録するのは、模型が実際に持つ書込の方法だけ（F5）。名前だけあって
  // どこからも記録されない `moveFile`・`trashFile`・`updateContent`・
  // `changeSharing`・`createFile` は外した（模型にその方法が無い）。
  //   renameFile   … ファイル・スプレッドシートの setName
  //   copyFile     … スプレッドシートの makeCopy
  //   createFolder … フォルダの createFolder
  const DRIVE_WRITE_OPS_ = ['renameFile', 'copyFile', 'createFolder', 'updateFile', 'renameFolder'];
  const isDriveWrite = (operation) => DRIVE_WRITE_OPS_.indexOf(String(operation.op)) >= 0;
  let folderCounter = 0;
  let folderCreateCounter = 0;
  let folderCreateFileCalls = 0;
  let folderCreateFileFailure = 'none';
  // フォルダの改名・作成の失敗の差し込み（§10.1）。op ごとに 1 件だけ。
  const folderMutationFailures = {rename: null, create: null};
  const folderMutationCounts = {rename: 0, create: 0};
  const consumeFolderMutationFailure = (op) => {
    folderMutationCounts[op] = Number(folderMutationCounts[op] || 0) + 1;
    const spec = folderMutationFailures[op];
    if (!spec) return null;
    if (folderMutationCounts[op] !== spec.onCall) return null;
    folderMutationFailures[op] = null;
    return spec;
  };
  let folderGetFilesByNameFailures = [];
  let folderGetFilesByNameFailuresByFolder = {};
  let folderGetFilesByNameEmptyByFolder = {};
  let folderSharingAccessCalls = 0;
  let rootFolderId = 'stub_root';
  let spreadsheetCopyCounter = 0;
  let stubClock = null;
  let driveCreateCounter = 0;
  const driveRemovedIds = [];
  let driveRemoveFailures = [];
  let freeeExportCorruptCell = null;
  let sheetsBatchUpdateListener = null;
  const sheetsBatchUpdateRequests = [];
  const stubNow = () => stubClock === null ? new Date() : new Date(stubClock);
  let sheetsBatchGetFailures = [];
  let sheetsGetFailures = [];
  let getScriptPropertiesFailures = [];
  const scriptCacheFailures = {getScriptCache: [], get: [], put: [], remove: []};
  const triggers = [];
  const apiCallCounts = {batchGet: 0, get: 0, cellsRead: 0, batchUpdate: 0, rangesWritten: 0, cellsWritten: 0};
  const scriptLock = new MemoryScriptLock(); let activeSpreadsheetId = null;
  let activeUserEmail = 'tester@example.com'; let effectiveUserEmail = 'tester@example.com';
  let mailQuota = 100; let mailFailures = []; const sentMails = [];
  const propertyCallCounts = {getProperty: 0, setProperty: 0, deleteProperty: 0, getProperties: 0};
  const propertyWrites = [];
  let uiAvailable = true; const uiEvents = []; const menus = []; let promptResponses = []; let alertResponses = [];
  const htmlTemplates = new Map();
  const openSpreadsheet = (id) => {
    openedSpreadsheetIds.push(String(id));
    const value = spreadsheets.get(String(id));
    if (!value) throw new Error(`Spreadsheet not found: ${id}`);
    return value;
  };
  const iteratorFor = (items) => {
    let index = 0;
    return {hasNext: () => index < items.length, next: () => items[index++]};
  };
  const cloneProtection = (protection) => {
    const sourceRange = protection && typeof protection.getRange === 'function' ?
      protection.getRange() : null;
    const startColumn = sourceRange && typeof sourceRange.getColumn === 'function' ?
      Number(sourceRange.getColumn()) : null;
    const lastColumn = sourceRange && typeof sourceRange.getLastColumn === 'function' ?
      Number(sourceRange.getLastColumn()) : startColumn;
    const warningOnly = protection && typeof protection.isWarningOnly === 'function' ?
      protection.isWarningOnly() : false;
    const editable = protection && typeof protection.canEdit === 'function' ?
      protection.canEdit() : true;
    return {
      getRange: () => sourceRange === null ? null : ({
        getColumn: () => startColumn,
        getLastColumn: () => lastColumn
      }),
      isWarningOnly: () => warningOnly,
      canEdit: () => editable
    };
  };
  const cloneSpreadsheet = (source, id, name) => {
    const clone = new MemorySpreadsheet(id, {
      name: String(name || source.getName()), ownerEmail: source.ownerEmail, sheets: []
    });
    source.getSheets().forEach((sourceSheet) => {
      const clonedSheet = clone.insertSheet(sourceSheet.getName(), {
        hidden: sourceSheet.hidden,
        maxRows: sourceSheet.maxRows,
        maxColumns: sourceSheet.maxColumns
      });
      // 値と数式を setValues/setFormulas 経由で写すと、空数式が値を消す。
      // 複製は内部配列を直接、かつ Date も別インスタンスにして差し替える。
      clonedSheet.values = sourceSheet.values.map((row) => row.map(cloneCellValue));
      clonedSheet.formulas = sourceSheet.formulas.map((row) => row.map(cloneCellValue));
      clonedSheet.formats = sourceSheet.formats ? Object.fromEntries(
        Object.entries(sourceSheet.formats).map(([key, value]) => [key, cloneCellValue(value)])) : undefined;
      clonedSheet.validations = sourceSheet.validations ? Object.assign({}, sourceSheet.validations) : {};
      clonedSheet.protections = sourceSheet.protections ?
        sourceSheet.protections.map(cloneProtection) : undefined;
    });
    if (source.activeSheet) {
      const activeIndex = source.sheets.indexOf(source.activeSheet);
      if (activeIndex >= 0) clone.activeSheet = clone.sheets[activeIndex];
    }
    return clone;
  };
  let folderHandle;
  let driveFileHandle;
  const parentFolderHandles = (id) => Array.from(folders.values())
    .filter((folder) => (folder.fileIds || []).map(String).indexOf(String(id)) >= 0)
    .map((folder) => folderHandle(folder));
  const spreadsheetFileHandle = (spreadsheet) => ({
    getId: () => spreadsheet.getId(),
    getName: () => spreadsheet.getName(),
    setName(name) {
      recordDrive('renameFile', spreadsheet.getId(), {name: String(name)});
      spreadsheet.name = String(name); return this;
    },
    getParents: () => iteratorFor(parentFolderHandles(spreadsheet.getId())),
    isTrashed: () => spreadsheet.trashed === true,
    getMimeType: () => 'application/vnd.google-apps.spreadsheet',
    makeCopy(name, destinationFolder) {
      let copyName = name;
      let targetFolder = destinationFolder;
      if (name && typeof name !== 'string') {
        targetFolder = name;
        copyName = spreadsheet.getName();
      }
      spreadsheetCopyCounter += 1;
      let copyId = `copy_${spreadsheet.getId()}_${spreadsheetCopyCounter}`;
      while (spreadsheets.has(copyId) || files.has(copyId)) {
        spreadsheetCopyCounter += 1;
        copyId = `copy_${spreadsheet.getId()}_${spreadsheetCopyCounter}`;
      }
      recordDrive('copyFile', copyId, {sourceId: spreadsheet.getId(),
        name: copyName === undefined || copyName === null ? spreadsheet.getName() : String(copyName)});
      const copy = cloneSpreadsheet(spreadsheet, copyId,
        copyName === undefined || copyName === null ? spreadsheet.getName() : String(copyName));
      spreadsheets.set(copyId, copy);
      if (targetFolder) {
        const folderId = typeof targetFolder.getId === 'function' ?
          targetFolder.getId() : targetFolder.id;
        const folder = folders.get(String(folderId));
        if (!folder || folder.readAllowed === false) {
          spreadsheets.delete(copyId);
          throw new Error(`Folder not found or denied: ${folderId}`);
        }
        if (folder.fileIds.map(String).indexOf(copyId) < 0) folder.fileIds.push(copyId);
      }
      return spreadsheetFileHandle(copy);
    },
    getEditors() {
      return (spreadsheet.editors || []).map((email) => ({getEmail: () => String(email)}));
    },
    addEditor(email) {
      const value = email && typeof email === 'object' && typeof email.getEmail === 'function' ?
        email.getEmail() : String(email);
      if (!spreadsheet.editors) spreadsheet.editors = [];
      if (spreadsheet.editors.indexOf(value) < 0) spreadsheet.editors.push(value);
      recordDrive('addEditor', spreadsheet.getId(), {email: value});
      return this;
    }
  });
  driveFileHandle = (id) => {
    const key = String(id);
    const file = files.get(key);
    if (file) {
      file.getParents = () => iteratorFor(parentFolderHandles(key));
      return file;
    }
    const spreadsheet = spreadsheets.get(key);
    return spreadsheet ? spreadsheetFileHandle(spreadsheet) : null;
  };
  const newFolder = (id, options = {}) => {
    const folder = {id: String(id), name: options.name || String(id),
      fileIds: (options.fileIds || []).map(String),
      subFolderIds: (options.subFolderIds || []).map(String),
      editors: (options.editors || []).map(String),
      // 口座明細の確かめ（G6）だけが使う。既定は今までどおり「秘密・持ち主なし」。
      viewers: (options.viewers || []).map(String),
      sharingAccess: options.sharingAccess || 'PRIVATE',
      sharingPermission: options.sharingPermission || 'NONE',
      ownerEmail: options.ownerEmail === undefined ? (options.owner || null) : options.ownerEmail,
      trashed: options.trashed === true,
      // `isTrashed` を何回目で投げるか（口座明細の「読めない」を試すテストだけ）。
      trashedCalls: 0,
      trashedFailureOnCall: Number(options.trashedFailureOnCall || 0),
      readAllowed: options.readAllowed !== false};
    folders.set(folder.id, folder);
    const parentIds = options.parentIds ||
      (options.parentId === undefined || options.parentId === null ? [] : [options.parentId]);
    parentIds.map(String).forEach((parentId) => {
      const parent = folders.get(parentId);
      if (parent && parent.subFolderIds.indexOf(folder.id) < 0) parent.subFolderIds.push(folder.id);
    });
    return folder;
  };
  folderHandle = (folder) => ({
    getId: () => folder.id,
    getName: () => folder.name,
    setName(name) {
      const spec = consumeFolderMutationFailure('rename');
      if (spec && spec.mode === 'before') throw new Error('Fake folder rename failure');
      if (!spec || spec.mode !== 'ignore') {
        folder.name = String(name);
        recordDrive('renameFolder', folder.id, {name: String(name)});
      }
      if (spec && spec.mode === 'after') throw new Error('Fake folder rename failure after');
      return this;
    },
    getParents: () => iteratorFor(Array.from(folders.values())
      .filter((parent) => parent.readAllowed !== false &&
        (parent.subFolderIds || []).map(String).includes(String(folder.id)))
      .map((parent) => folderHandle(parent))),
    isTrashed: () => {
      folder.trashedCalls = Number(folder.trashedCalls || 0) + 1;
      if (folder.trashedFailureOnCall && folder.trashedCalls >= folder.trashedFailureOnCall) {
        throw new Error('Fake isTrashed failure');
      }
      return folder.trashed === true;
    },
    getSharingAccess() { folderSharingAccessCalls += 1; return folder.sharingAccess || 'PRIVATE'; },
    getSharingPermission() { return folder.sharingPermission || 'NONE'; },
    getOwner() {
      return folder.ownerEmail === null || folder.ownerEmail === undefined ?
        null : {getEmail: () => String(folder.ownerEmail)};
    },
    getViewers() {
      return (folder.viewers || []).map((email) => ({getEmail: () => String(email)}));
    },
    getFiles: () => {
      recordDrive('listFiles', folder.id);
      return iteratorFor((folder.fileIds || [])
        .map((id) => driveFileHandle(id)).filter(Boolean));
    },
    getFilesByName(name) {
      // 作った直後は見えない、を模す口（投げずに 0 個を 1 回だけ返す）。
      const emptyQueue = folderGetFilesByNameEmptyByFolder[folder.id];
      if (emptyQueue && emptyQueue.length && emptyQueue.shift()) {
        recordDrive('listFilesByName', folder.id, {name: String(name)});
        return iteratorFor([]);
      }
      const byFolder = folderGetFilesByNameFailuresByFolder[folder.id];
      if (byFolder && byFolder.length) {
        const folderFailure = byFolder.shift();
        if (folderFailure) throw (folderFailure instanceof Error ? folderFailure : new Error(String(folderFailure)));
      }
      if (folderGetFilesByNameFailures.length) {
        const failure = folderGetFilesByNameFailures.shift();
        if (failure) throw (failure instanceof Error ? failure : new Error(String(failure)));
      }
      recordDrive('listFilesByName', folder.id, {name: String(name)});
      const items = [];
      (folder.fileIds || []).map((id) => driveFileHandle(id)).filter(Boolean).forEach((handle) => {
        if (String(handle.getName()) !== String(name)) return;
        try { if (handle.isTrashed()) return; } catch (ignored) { return; }
        items.push(handle);
      });
      return iteratorFor(items);
    },
    getFoldersByName(name) {
      const items = (folder.subFolderIds || []).map((id) => folders.get(String(id)))
        .filter((item) => item && item.readAllowed !== false && item.name === String(name) &&
          item.trashed !== true);
      return iteratorFor(items.map((item) => folderHandle(item)));
    },
    createFile(name, content, mimeType) {
      folderCreateFileCalls += 1;
      if (folderCreateFileFailure === 'throwBefore') {
        throw new Error('Fake folder createFile failure');
      }
      folderCreateCounter += 1;
      let createdId = `stub_created_${folderCreateCounter}`;
      while (files.has(createdId) || spreadsheets.has(createdId)) {
        folderCreateCounter += 1;
        createdId = `stub_created_${folderCreateCounter}`;
      }
      const created = new MemoryDriveFile(createdId, {
        name: String(name),
        data: content,
        contentType: mimeType || 'text/plain',
        ownerEmail: folder.ownerEmail,
        onWrite: (op, fileId, extra) => recordDrive(op, fileId, extra)
      }, Utilities);
      files.set(createdId, created);
      if ((folder.fileIds || []).map(String).indexOf(createdId) < 0) folder.fileIds.push(createdId);
      recordDrive('createFile', createdId,
        {name: String(name), parents: [folder.id], mimeType: String(mimeType || '')});
      if (folderCreateFileFailure === 'throwAfter') {
        throw new Error('Fake folder createFile failure after create');
      }
      return created;
    },
    getFolders: () => iteratorFor((folder.subFolderIds || [])
      .map((id) => folders.get(String(id))).filter((item) => item && item.readAllowed !== false)
      .map((item) => folderHandle(item))),
    createFolder(name) {
      const spec = consumeFolderMutationFailure('create');
      if (spec && spec.mode === 'before') throw new Error('Fake folder create failure');
      folderCounter += 1;
      while (folders.has(`stub_folder_${folderCounter}`)) { folderCounter += 1; }
      const resolvedId = `stub_folder_${folderCounter}`;
      const createdName = spec && spec.mode === 'ignore' ?
        String(name) + '（別名）' : String(name);
      const child = newFolder(resolvedId, {name: createdName, parentId: folder.id});
      recordDrive('createFolder', resolvedId, {parentId: folder.id, name: createdName});
      if (spec && spec.mode === 'after') throw new Error('Fake folder create failure after');
      return folderHandle(child);
    },
    getEditors() {
      return (folder.editors || []).map((email) => ({getEmail: () => String(email)}));
    },
    addEditor(email) {
      const value = email && typeof email === 'object' && typeof email.getEmail === 'function' ?
        email.getEmail() : String(email);
      if (!folder.editors) folder.editors = [];
      if (folder.editors.indexOf(value) < 0) folder.editors.push(value);
      recordDrive('addEditor', folder.id, {email: value});
      return this;
    }
  });
  const sheetAndRange = (spreadsheetId, a1) => {
    const spreadsheet = openSpreadsheet(spreadsheetId); const parsed = parseA1(a1);
    const sheet = parsed.sheetName ? spreadsheet.getSheetByName(parsed.sheetName) : spreadsheet.getSheets()[0];
    if (!sheet) throw new Error(`Sheet not found for range: ${a1}`);
    const resolved = parseA1(a1, {sheetName: sheet.getName(), maxRows: sheet.maxRows, maxColumns: sheet.getMaxColumns()});
    return {sheet, range: sheet.getRange(resolved.row, resolved.column, resolved.numRows, resolved.numColumns)};
  };
  const ButtonSet = Object.freeze({OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO', YES_NO_CANCEL: 'YES_NO_CANCEL'});
  const Button = Object.freeze({OK: 'OK', CANCEL: 'CANCEL', CLOSE: 'CLOSE', YES: 'YES', NO: 'NO'});
  const makeMenu = (name) => {
    const node = {name: String(name), items: []};
    return {
      _node: node,
      addItem(caption, functionName) {
        node.items.push({caption: String(caption), functionName: String(functionName)}); return this;
      },
      addSeparator() { node.items.push({separator: true}); return this; },
      addSubMenu(menu) { node.items.push(menu._node); return this; },
      addToUi() { menus.push(node); return this; }
    };
  };
  const Ui = {
    ButtonSet,
    Button,
    createMenu: makeMenu,
    alert(...args) {
      let title = null; let prompt = ''; let buttons = null;
      if (args.length === 1) prompt = args[0];
      else if (args.length === 2) { prompt = args[0]; buttons = args[1]; }
      else { title = args[0]; prompt = args[1]; buttons = args[2]; }
      let returned = 'OK';
      if (buttons !== ButtonSet.OK && buttons !== null && buttons !== undefined) {
        returned = alertResponses.length ? String(alertResponses.shift()) :
          (String(buttons).indexOf('CANCEL') >= 0 ? 'CANCEL' : 'NO');
      }
      uiEvents.push({type: 'alert', title, prompt: String(prompt), buttons, returned});
      return Button[returned] || returned;
    },
    prompt(title, prompt, buttons) {
      uiEvents.push({type: 'prompt', title: String(title), prompt: String(prompt), buttons});
      const response = promptResponses.length ? promptResponses.shift() : {button: 'CANCEL', text: ''};
      return {
        getSelectedButton: () => Button[String(response.button || 'CANCEL')] || String(response.button || 'CANCEL'),
        getResponseText: () => String(response.text || '')
      };
    },
    showModalDialog(output, title) {
      uiEvents.push({type: 'modal', title: String(title), html: output.getContent(),
        width: output.getWidth(), height: output.getHeight()});
    },
    showSidebar(output) {
      uiEvents.push({type: 'modal', title: output.getTitle(), html: output.getContent(),
        width: output.getWidth(), height: output.getHeight()});
    }
  };
  const HtmlService = {
    createHtmlOutput(content) {
      let html = String(content || ''); let width = null; let height = null; let title = null;
      return {
        setWidth(value) { width = Number(value); return this; },
        setHeight(value) { height = Number(value); return this; },
        setTitle(value) { title = String(value); return this; },
        append(value) { html += String(value); return this; },
        getContent: () => html,
        getWidth: () => width,
        getHeight: () => height,
        getTitle: () => title
      };
    },
    createTemplateFromFile(fileName) {
      const templateName = String(fileName);
      if (!htmlTemplates.has(templateName)) {
        throw new Error(`HTML template not found: ${templateName}`);
      }
      const htmlTemplate = htmlTemplates.get(templateName);
      return {
        evaluate() { return HtmlService.createHtmlOutput(htmlTemplate); }
      };
    }
  };
  const DataValidationCriteria = Object.freeze({
    VALUE_IN_LIST: 'VALUE_IN_LIST',
    VALUE_IN_RANGE: 'VALUE_IN_RANGE',
    NUMBER_BETWEEN: 'NUMBER_BETWEEN',
    TEXT_CONTAINS: 'TEXT_CONTAINS',
    CUSTOM_FORMULA: 'CUSTOM_FORMULA'
  });

  /** 実 GAS の DataValidation（不変）。検査に使う口だけを持つ。 */
  class StubDataValidation {
    constructor(criteriaType, criteriaValues, allowInvalid) {
      this.criteriaType = criteriaType;
      this.criteriaValues = criteriaValues;
      this.allowInvalid = allowInvalid;
    }
    getCriteriaType() { return this.criteriaType; }
    getCriteriaValues() { return this.criteriaValues.slice(); }
    getAllowInvalid() { return this.allowInvalid; }
    copy() {
      return new StubDataValidation(this.criteriaType, this.criteriaValues.slice(), this.allowInvalid);
    }
  }

  function newDataValidationBuilder() {
    let criteriaType = null;
    let criteriaValues = [];
    let allowInvalid = false;
    const builder = {
      requireValueInList(values, showDropdown) {
        criteriaType = DataValidationCriteria.VALUE_IN_LIST;
        criteriaValues = [(values || []).map((value) => String(value)),
          showDropdown === undefined ? true : Boolean(showDropdown)];
        return builder;
      },
      requireValueInRange(range, showDropdown) {
        criteriaType = DataValidationCriteria.VALUE_IN_RANGE;
        criteriaValues = [range, showDropdown === undefined ? true : Boolean(showDropdown)];
        return builder;
      },
      setAllowInvalid(value) { allowInvalid = Boolean(value); return builder; },
      setHelpText() { return builder; },
      build() {
        return new StubDataValidation(criteriaType, criteriaValues.slice(), allowInvalid);
      }
    };
    return builder;
  }

  const SpreadsheetApp = {openById: openSpreadsheet, getActiveSpreadsheet: () => activeSpreadsheetId ? openSpreadsheet(activeSpreadsheetId) : null, getUi: () => { if (!uiAvailable) throw new Error('Cannot call SpreadsheetApp.getUi() from this context.'); return Ui; }, flush: () => { roundTrips.flushes += 1; if (roundTripListener) roundTripListener('flushes'); }, newDataValidation: newDataValidationBuilder, DataValidationCriteria, ProtectionType: Object.freeze({RANGE: 'RANGE', SHEET: 'SHEET'})};
  const Sheets = {Spreadsheets: {
    get(spreadsheetId, request = {}) {
      return asOneRoundTrip('rangeReads', () => {
        apiCallCounts.get += 1;
        if (sheetsGetFailures.length) {
          const failure = sheetsGetFailures.shift();
          const error = new Error(failure.message || `Sheets failure ${failure.code || failure}`);
          error.code = Number(failure.code || failure); throw error;
        }
        if (request.includeGridData) {
          // 中身ハッシュは SpreadsheetApp の控えを読まない。日付は時刻も含む
          // シリアル値と DATE にして、値の型が変わる表示形式も検査できるようにする。
          return {sheets: openSpreadsheet(spreadsheetId).getSheets().map((sheet, index) => ({
            properties: {title: sheet.getName(), index},
            data: [{rowData: sheet.values.map((row, r) => ({values: row.map((value, c) => {
              if (value === '' || value === null || value === undefined) return {};
              if (value instanceof Date) {
                const p = zonedParts(value, 'Asia/Tokyo');
                const serial = (Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day),
                  Number(p.hour), Number(p.minute), Number(p.second), value.getUTCMilliseconds()) -
                  Date.UTC(1899, 11, 30)) / 86400000;
                return {effectiveValue: {numberValue: serial}, effectiveFormat: {numberFormat: {type: 'DATE'}}};
              }
              if (typeof value === 'number') return {effectiveValue: {numberValue: value},
                effectiveFormat: {numberFormat: {type: /[yd]/i.test(sheet._format(r + 1, c + 1)) ? 'DATE' : 'NUMBER'}}};
              if (typeof value === 'boolean') return {effectiveValue: {boolValue: value}};
              return {effectiveValue: {stringValue: String(value)}};
            })}))}]
          }))};
        }
        const names = (request.ranges || []).map(name => String(name).replace(/^'|'$/g, '').replace(/''/g, "'"));
        return {sheets: openSpreadsheet(spreadsheetId).getSheets()
          .filter(sheet => !names.length || names.includes(sheet.getName()))
          .map(sheet => ({properties: {title: sheet.getName(), sheetId: sheet.getSheetId(),
            gridProperties: {rowCount: sheet.maxRows, columnCount: sheet.maxColumns}}}))};
      });
    },
    Values: {
      get(spreadsheetId, a1, options = {}) {
        return asOneRoundTrip('rangeReads', () => withCurrentApiRead(() => this._get(spreadsheetId, a1, options)));
      },
      _get(spreadsheetId, a1, options) {
        apiCallCounts.batchGet += 1;
        const {sheet, range} = sheetAndRange(spreadsheetId, a1);
        const raw = range.getValues();
        const values = raw.map((row, r) => row.map((value, c) =>
          formatValueForRender(value, sheet._format(range.getRow() + r, range.getColumn() + c),
            options.valueRenderOption)));
        return {range: a1, majorDimension: 'ROWS',
          values: trimTrailingValues(values)};
      },
      update(body, spreadsheetId, a1, options = {}) {
        return asOneRoundTrip('rangeWrites', () => this._update(body, spreadsheetId, a1, options));
      },
      _update(body, spreadsheetId, a1, options) {
        if (valuesUpdateListener) valuesUpdateListener(body, spreadsheetId, a1, options);
        apiCallCounts.batchUpdate += 1;
        apiCallCounts.rangesWritten += 1;
        const {range} = sheetAndRange(spreadsheetId, a1);
        const values = (body && body.values) || [];
        recordWrite('values.update', range.sheet.getName(), spreadsheetId,
          {a1: String(a1), valueInputOption: options.valueInputOption === undefined ?
            null : String(options.valueInputOption),
          numRows: values.length, numColumns: values.length ? values[0].length : 0});
        const interpreted = values.map((row) => row.map((value) =>
          interpretUserEntered(value, options.valueInputOption)));
        range.setValues(interpreted);
        const cells = interpreted.reduce((sum, row) => sum + row.length, 0);
        apiCallCounts.cellsWritten += cells;
        return {spreadsheetId: String(spreadsheetId), updatedRange: String(a1),
          updatedRows: interpreted.length, updatedCells: cells};
      },
      batchGet(spreadsheetId, request) {
        return asOneRoundTrip('rangeReads', () => withCurrentApiRead(() => this._batchGet(spreadsheetId, request)));
      },
      _batchGet(spreadsheetId, request) {
        // INV-08（転記先を取引ごとに読まない）を検査できるようにする。
        apiCallCounts.batchGet += 1;
        if (sheetsBatchGetFailures.length) {
          const failure = sheetsBatchGetFailures.shift();
          const error = new Error(failure.message || `Sheets failure ${failure.code || failure}`);
          error.code = Number(failure.code || failure); throw error;
        }
        // 実 Sheets は UNFORMATTED_VALUE + SERIAL_NUMBER で日付セルを
        // **シリアル値（数値）**として返す。文字列のまま返すと、
        // `normalizeReadValue` のシリアル値経路がどのテストでも走らない。
        const serialize = (value) => {
          if (value instanceof Date &&
              request.dateTimeRenderOption === 'SERIAL_NUMBER' &&
              request.valueRenderOption !== 'FORMULA') {
            const parts = zonedParts(value, 'Asia/Tokyo');
            return Math.round((Date.UTC(Number(parts.year), Number(parts.month) - 1,
              Number(parts.day)) - Date.UTC(1899, 11, 30)) / 86400000);
          }
          return value;
        };
        return {valueRanges: (request.ranges || []).map((a1) => {
          const {sheet, range} = sheetAndRange(spreadsheetId, a1); let values;
          if (request.valueRenderOption === 'FORMULA') {
            const formulas = range.getFormulas(); const raw = range.getValues();
            values = formulas.map((row, r) => row.map((formula, c) => formula || raw[r][c]));
          } else if (request.valueRenderOption === 'FORMATTED_VALUE') {
            values = range.getValues().map((row, r) => row.map((value, c) =>
              formatValueForRender(value,
                sheet._format(range.getRow() + r, range.getColumn() + c),
                request.valueRenderOption)));
          } else values = range.getValues().map((row) => row.map(serialize));
          const fullCells = range.getNumRows() * range.getNumColumns();
          values = trimTrailingValues(values);
          const trimmedCells = values.reduce((sum, row) => sum + row.length, 0);
          apiCallCounts.cellsRead += trimmedCells;
          // シート側の走査量カウンタも「実APIが読んだ実体」で数え直す。
          // 開放レンジ（B2:B）をグリッド全高で数えると、鍵列1本の読取が
          // INV-25違反に見える。
          if (sheet.parent && sheet.parent.counters) {
            sheet.parent.counters.cellsRead -= (fullCells - trimmedCells);
          }
          return {range: a1, majorDimension: 'ROWS', values};
        })};
      },
      batchUpdate(request, spreadsheetId) {
        return asOneRoundTrip('rangeWrites', () => this._batchUpdate(request, spreadsheetId));
      },
      _batchUpdate(request, spreadsheetId) {
        if (valuesBatchUpdateListener) valuesBatchUpdateListener(request, spreadsheetId);
        // 書込レンジ数を検査できるようにする。1セル1レンジだと200件で
        // 1,200レンジになり、リクエストサイズ上限に近づく。
        apiCallCounts.batchUpdate += 1;
        apiCallCounts.rangesWritten += (request.data || []).length;
        // 実 Sheets の USER_ENTERED は値を**解釈して**格納する。
        // '2026-01-02' は日付セルに、'1200' は数値になる。素通しにすると、
        // 読み返しがシリアル値で返る本番の経路をどのテストも通らない。
        let totalUpdatedCells = 0;
        for (const data of request.data || []) {
          const {range} = sheetAndRange(spreadsheetId, data.range);
          range.setValues(data.values.map((row) => row.map((value) =>
            interpretUserEntered(value, request.valueInputOption))));
          totalUpdatedCells += range.getNumRows() * range.getNumColumns();
        }
        apiCallCounts.cellsWritten += totalUpdatedCells;
        return {totalUpdatedCells};
      }
    },
    batchUpdate(request, spreadsheetId) {
      if (sheetsBatchUpdateListener) sheetsBatchUpdateListener(request, spreadsheetId);
      try {
        sheetsBatchUpdateRequests.push(JSON.parse(JSON.stringify(request || {})));
      } catch (ignored) {
        sheetsBatchUpdateRequests.push(request);
      }
      const spreadsheet = openSpreadsheet(spreadsheetId); const replies = [];
      const items = (request && request.requests) || [];
      // GridRange（0 始まり・終端は含まない）を、スタブの行・列（1 始まり）へ。
      const grid = (spec) => {
        if (!spec) throw new Error('GridRange is required');
        const sheet = spreadsheet.getSheets()
          .find((candidate) => candidate.getSheetId() === Number(spec.sheetId));
        if (!sheet) throw new Error(`Unknown sheetId: ${spec.sheetId}`);
        const startRowIndex = Number(spec.startRowIndex);
        const endRowIndex = Number(spec.endRowIndex);
        const startColumnIndex = Number(spec.startColumnIndex);
        const endColumnIndex = Number(spec.endColumnIndex);
        if (![startRowIndex, endRowIndex, startColumnIndex, endColumnIndex].every(Number.isInteger) ||
            startRowIndex < 0 || startColumnIndex < 0 ||
            endRowIndex <= startRowIndex || endColumnIndex <= startColumnIndex) {
          throw new Error(`Invalid GridRange: ${JSON.stringify(spec)}`);
        }
        return {sheet, row: startRowIndex + 1, column: startColumnIndex + 1,
          rows: endRowIndex - startRowIndex, columns: endColumnIndex - startColumnIndex};
      };
      const sheetById = (sheetId) => spreadsheet.getSheets()
        .find((candidate) => candidate.getSheetId() === Number(sheetId));
      // 同じ batch の updateSheetProperties を反映した、適用後のグリッド。
      const grids = new Map(spreadsheet.getSheets().map((sheet) =>
        [sheet.getSheetId(), {rows: sheet.maxRows, columns: sheet.maxColumns}]));
      // **全部を確かめてから適用する。**知らない要求が 1 つでもあれば何も変えない。
      items.forEach((item) => {
        if (item.addSheet) {
          if (!item.addSheet.properties || !item.addSheet.properties.title) {
            throw new Error('addSheet requires properties.title');
          }
        } else if (item.insertDimension || item.deleteDimension) {
          const operation = item.insertDimension || item.deleteDimension;
          const range = operation.range;
          if (!range || range.dimension !== 'ROWS') {
            throw new Error('Stub supports row dimensions only');
          }
          const sheet = spreadsheet.getSheets()
            .find((candidate) => candidate.getSheetId() === range.sheetId);
          if (!sheet) throw new Error(`Unknown sheetId: ${range.sheetId}`);
          if (!Number.isInteger(range.startIndex) || !Number.isInteger(range.endIndex) ||
              range.startIndex < 0 || range.endIndex <= range.startIndex) {
            throw new Error('Invalid row dimension range');
          }
        } else if (item.copyPaste) {
          const copy = item.copyPaste;
          if (copy.pasteType !== 'PASTE_NORMAL' || copy.pasteOrientation !== 'NORMAL') {
            throw new Error(`Unsupported copyPaste options: ${JSON.stringify(copy)}`);
          }
          const source = grid(copy.source);
          const destination = grid(copy.destination);
          if (source.rows !== destination.rows || source.columns !== destination.columns) {
            throw new Error('copyPaste source and destination must be the same size');
          }
        } else if (item.updateSheetProperties) {
          const properties = item.updateSheetProperties.properties || {};
          const sheet = sheetById(properties.sheetId);
          if (!sheet) throw new Error(`Unknown sheetId: ${properties.sheetId}`);
          if (properties.title !== undefined) {
            const title = String(properties.title);
            if (!title) throw new Error('updateSheetProperties requires a non-empty title');
            const other = spreadsheet.getSheetByName(title);
            if (other && other !== sheet) throw new Error(`Sheet already exists: ${title}`);
          }
          const gridState = grids.get(sheet.getSheetId());
          if (properties.gridProperties) {
            if (properties.gridProperties.rowCount !== undefined) {
              const rowCount = Number(properties.gridProperties.rowCount);
              if (!Number.isInteger(rowCount) || rowCount < 1) {
                throw new Error('Invalid grid rowCount');
              }
              gridState.rows = rowCount;
            }
            if (properties.gridProperties.columnCount !== undefined) {
              const columnCount = Number(properties.gridProperties.columnCount);
              if (!Number.isInteger(columnCount) || columnCount < 1) {
                throw new Error('Invalid grid columnCount');
              }
              gridState.columns = columnCount;
            }
          }
        } else if (item.updateCells) {
          const update = item.updateCells;
          const start = update.start;
          if (!start) throw new Error('updateCells requires start');
          const sheet = sheetById(start.sheetId);
          if (!sheet) throw new Error(`Unknown sheetId: ${start.sheetId}`);
          const startRow = Number(start.rowIndex); const startColumn = Number(start.columnIndex);
          if (!Number.isInteger(startRow) || !Number.isInteger(startColumn) ||
              startRow < 0 || startColumn < 0 || !Array.isArray(update.rows)) {
            throw new Error('Invalid updateCells request');
          }
          let width = 0;
          update.rows.forEach((row) => {
            if (!row || !Array.isArray(row.values)) throw new Error('updateCells rows require values');
            width = Math.max(width, row.values.length);
            row.values.forEach((cell) => {
              const value = cell && cell.userEnteredValue;
              if (!value) return;
              if (value.stringValue === undefined && value.numberValue === undefined &&
                  value.boolValue === undefined) {
                throw new Error(`Unsupported userEnteredValue: ${JSON.stringify(cell)}`);
              }
            });
          });
          const gridState = grids.get(sheet.getSheetId());
          if (startRow + update.rows.length > gridState.rows ||
              startColumn + width > gridState.columns) {
            // 実 Sheets はグリッドの外への updateCells を拒否する。
            throw new Error('updateCells writes outside the grid');
          }
        } else if (item.repeatCell) {
          grid(item.repeatCell.range);
          if (!item.repeatCell.cell || !item.repeatCell.cell.userEnteredFormat) {
            throw new Error('repeatCell requires cell.userEnteredFormat');
          }
        } else {
          throw new Error(`Unsupported Sheets.batchUpdate request: ${JSON.stringify(item)}`);
        }
      });
      for (const item of items) {
        if (item.addSheet) {
          const properties = item.addSheet.properties;
          const sheet = spreadsheet.insertSheet(properties.title, {
            maxRows: properties.gridProperties && properties.gridProperties.rowCount,
            maxColumns: properties.gridProperties && properties.gridProperties.columnCount
          });
          replies.push({addSheet: {properties: {sheetId: sheet.getSheetId(), title: sheet.getName()}}});
        } else if (item.insertDimension || item.deleteDimension) {
          const operation = item.insertDimension || item.deleteDimension; const range = operation.range;
          const sheet = spreadsheet.getSheets().find((candidate) => candidate.getSheetId() === range.sheetId);
          if (item.insertDimension) sheet.insertRowsAfter(range.startIndex, range.endIndex - range.startIndex);
          else sheet.deleteRows(range.startIndex + 1, range.endIndex - range.startIndex);
          replies.push({});
        } else if (item.updateSheetProperties) {
          const properties = item.updateSheetProperties.properties || {};
          const sheet = sheetById(properties.sheetId);
          if (properties.title !== undefined) sheet.name = String(properties.title);
          if (properties.gridProperties) {
            if (properties.gridProperties.rowCount !== undefined) {
              const rowCount = Number(properties.gridProperties.rowCount);
              while (sheet.values.length > rowCount) { sheet.values.pop(); sheet.formulas.pop(); }
              while (sheet.values.length < rowCount) {
                sheet.values.push(Array(sheet.maxColumns).fill(''));
                sheet.formulas.push(Array(sheet.maxColumns).fill(''));
              }
              sheet.maxRows = rowCount;
            }
            if (properties.gridProperties.columnCount !== undefined) {
              const columnCount = Number(properties.gridProperties.columnCount);
              if (columnCount > sheet.maxColumns) {
                const extra = columnCount - sheet.maxColumns;
                sheet.values.forEach((row) => row.push(...Array(extra).fill('')));
                sheet.formulas.forEach((row) => row.push(...Array(extra).fill('')));
              } else if (columnCount < sheet.maxColumns) {
                sheet.values.forEach((row) => { row.length = columnCount; });
                sheet.formulas.forEach((row) => { row.length = columnCount; });
              }
              sheet.maxColumns = columnCount;
            }
          }
          replies.push({updateSheetProperties: {
            properties: {title: sheet.getName(), sheetId: sheet.getSheetId()}
          }});
        } else if (item.updateCells) {
          const update = item.updateCells;
          const sheet = sheetById(update.start.sheetId);
          const startRow = Number(update.start.rowIndex); const startColumn = Number(update.start.columnIndex);
          let width = 0;
          update.rows.forEach((row) => { width = Math.max(width, row.values.length); });
          sheet._ensureSize(startRow + update.rows.length, startColumn + width);
          update.rows.forEach((row, rowOffset) => row.values.forEach((cell, columnOffset) => {
            const value = cell && cell.userEnteredValue;
            let resolved = '';
            if (value) {
              if (value.stringValue !== undefined) resolved = String(value.stringValue);
              else if (value.numberValue !== undefined) resolved = Number(value.numberValue);
              else if (value.boolValue !== undefined) resolved = Boolean(value.boolValue);
            }
            const rowNumber = startRow + rowOffset;
            const columnNumber = startColumn + columnOffset;
            sheet.values[rowNumber][columnNumber] = resolved;
            sheet.formulas[rowNumber][columnNumber] = '';
          }));
          // 読み返しを崩す切り替え（fx 20）。書込の後に 1 セルだけ書き換える。
          if (freeeExportCorruptCell && !freeeExportCorruptCell.used) {
            freeeExportCorruptCell.used = true;
            const row = freeeExportCorruptCell.row;
            const column = freeeExportCorruptCell.column;
            sheet._ensureSize(row, column);
            sheet.values[row - 1][column - 1] = freeeExportCorruptCell.value;
            sheet.formulas[row - 1][column - 1] = '';
          }
          replies.push({updateCells: {}});
        } else if (item.repeatCell) {
          const range = grid(item.repeatCell.range);
          const numberFormat = item.repeatCell.cell.userEnteredFormat.numberFormat || {};
          const text = numberFormat.pattern || numberFormat.type || 'General';
          for (let row = 0; row < range.rows; row += 1) {
            for (let column = 0; column < range.columns; column += 1) {
              range.sheet._setFormat(range.row + row, range.column + column, text);
            }
          }
          replies.push({repeatCell: {}});
        } else {
          const copy = item.copyPaste;
          const source = grid(copy.source);
          const destination = grid(copy.destination);
          // 元の値・数式・書式を先に控えてから、同じ大きさの先へ書く。
          const values = source.sheet._read(source.row, source.column,
            source.rows, source.columns, false);
          const formulas = source.sheet._read(source.row, source.column,
            source.rows, source.columns, true);
          const formats = Array.from({length: source.rows}, (_, r) =>
            Array.from({length: source.columns}, (_, c) =>
              source.sheet._format(source.row + r, source.column + c)));
          values.forEach((row, r) => row.forEach((value, c) => {
            const rowNumber = destination.row + r;
            const columnNumber = destination.column + c;
            destination.sheet._write(rowNumber, columnNumber, [[value]], false);
            if (formulas[r][c] !== '') {
              destination.sheet._write(rowNumber, columnNumber, [[formulas[r][c]]], true);
            } else if (value === '') {
              // 空のセルは数式も消す（`_write` は空文字で既存の数式を残す）。
              destination.sheet._write(rowNumber, columnNumber, [['']], true);
            }
            destination.sheet._setFormat(rowNumber, columnNumber, formats[r][c]);
          }));
          replies.push({});
        }
      }
      return {replies};
    }
  }};
  const DriveApp = {
    getFileById(id) {
      recordDrive('getFileById', id);
      const file = driveFileHandle(id);
      if (!file) throw new Error(`File not found: ${id}`);
      return file;
    },
    getFolderById(id) {
      recordDrive('getFolderById', id);
      const folder = folders.get(String(id)); if (!folder || folder.readAllowed === false) throw new Error(`Folder not found or denied: ${id}`);
      return folderHandle(folder);
    },
    getRootFolder() {
      if (!folders.has(rootFolderId)) newFolder(rootFolderId, {name: 'My Drive'});
      return folderHandle(folders.get(rootFolderId));
    },
    Access: Object.freeze({
      PRIVATE: 'PRIVATE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', ANYONE: 'ANYONE',
      DOMAIN_WITH_LINK: 'DOMAIN_WITH_LINK', DOMAIN: 'DOMAIN'
    }),
    Permission: Object.freeze({
      NONE: 'NONE', VIEW: 'VIEW', EDIT: 'EDIT', COMMENT: 'COMMENT', OWNER: 'OWNER'
    })
  };
  const MimeType = Object.freeze({PLAIN_TEXT: 'text/plain'});
  // Drive Advanced Service（v3）。copy はXLSX→Googleシート変換だけを模す。
  let driveCopyCounter = 0;
  let driveListFailures = [];
  let driveCreateFailures = [];
  let driveUpdateFailures = [];
  let driveGetHook = null;
  const parentIdsOf = (id) => Array.from(folders.values())
    .filter((folder) => (folder.fileIds || []).map(String).indexOf(String(id)) >= 0)
    .map((folder) => folder.id);
  const driveFileMeta = (file) => {
    const meta = {
      id: file.id, name: file.name, mimeType: file.contentType,
      createdTime: (file.createdTime || file.lastUpdated).toISOString ?
        (file.createdTime || file.lastUpdated).toISOString() : String(file.createdTime || file.lastUpdated),
      modifiedTime: file.lastUpdated.toISOString(),
      size: file.bytes.length, headRevisionId: file.revisionId || 'rev-1',
      parents: parentIdsOf(file.id),
      appProperties: file.appProperties || undefined
    };
    // 指定した時だけ載せる（既定の形を変えないため）。
    if (file.lastModifyingUser !== undefined) meta.lastModifyingUser = file.lastModifyingUser;
    return meta;
  };
  /** 高度な Drive API が作った Google スプレッドシートの一覧用の形。 */
  const spreadsheetFileMeta = (spreadsheet) => {
    const created = spreadsheet.createdTime || stubNow();
    const meta = {
      id: spreadsheet.getId(), name: spreadsheet.getName(),
      mimeType: 'application/vnd.google-apps.spreadsheet',
      createdTime: created.toISOString(), modifiedTime: created.toISOString(),
      parents: parentIdsOf(spreadsheet.getId()),
      appProperties: spreadsheet.appProperties || undefined
    };
    // ゴミ箱のものは既定の形を変えないよう、true のときだけ載せる。
    if (spreadsheet.trashed === true) meta.trashed = true;
    return meta;
  };
  const Drive = {Files: {
    create(resource, media, options) {
      const request = resource || {};
      const queuedFailure = driveCreateFailures.length ?
        driveCreateFailures.shift() : null;
      const failureError = (spec) => {
        const error = new Error(spec.message || 'Drive create failure');
        if (spec.code !== undefined && spec.code !== null) {
          error.code = spec.code;
        }
        return error;
      };
      if (queuedFailure && queuedFailure.afterCreate !== true) {
        throw failureError(queuedFailure);
      }
      driveCreateCounter += 1;
      const id = `drive_created_${driveCreateCounter}`;
      const parents = (request.parents || []).map(String);
      const createdTime = stubNow();
      const spreadsheet = new MemorySpreadsheet(id, {
        name: request.name || id,
        sheets: [{name: 'シート1', maxRows: 1000, maxColumns: 26}],
        appProperties: request.appProperties || null,
        createdTime: createdTime
      });
      spreadsheet.createdTime = createdTime;
      spreadsheets.set(id, spreadsheet);
      parents.forEach((parentId) => {
        const folder = folders.get(parentId);
        if (folder && folder.fileIds.map(String).indexOf(id) < 0) folder.fileIds.push(id);
      });
      recordDrive('createFile', id, {name: String(request.name || id), parents: parents});
      if (queuedFailure && queuedFailure.afterCreate === true) {
        throw failureError(queuedFailure);
      }
      return {
        id: id, name: String(request.name || id),
        mimeType: String(request.mimeType || 'application/vnd.google-apps.spreadsheet'),
        parents: parents.slice(),
        appProperties: request.appProperties || undefined,
        createdTime: createdTime.toISOString()
      };
    },
    list(request) {
      if (driveListFailures.length) {
        const failure = driveListFailures.shift();
        const error = new Error(`Drive failure ${failure}`); error.code = Number(failure); throw error;
      }
      const match = /^'([^']+)' in parents/.exec(String(request.q || ''));
      if (!match) throw new Error(`Stub supports only parent queries: ${request.q}`);
      const folder = folders.get(match[1]);
      if (!folder || folder.readAllowed === false) throw new Error(`Folder not found or denied: ${match[1]}`);
      const items = []
        .concat((folder.subFolderIds || []).map((id) => ({id, name: (folders.get(String(id)) || {}).name || id, mimeType: 'application/vnd.google-apps.folder'})))
        .concat(folder.fileIds.map((id) => {
          const file = files.get(id);
          if (file) return driveFileMeta(file);
          const spreadsheet = spreadsheets.get(id);
          return spreadsheet ? spreadsheetFileMeta(spreadsheet) : null;
        }).filter(Boolean));
      // Google のファイルにはバイナリの headRevisionId がない。
      items.forEach(item => {
        if (item.mimeType === 'application/vnd.google-apps.spreadsheet') delete item.headRevisionId;
        const file = files.get(String(item.id));
        if (file && item.mimeType === 'application/vnd.google-apps.shortcut') {
          item.shortcutDetails = {targetId: file.targetId, targetMimeType: file.targetMimeType};
        }
      });
      const pageSize = Number(request.pageSize || 100);
      const start = Number(request.pageToken || 0);
      const page = items.slice(start, start + pageSize);
      const nextStart = start + pageSize;
      return {files: page, nextPageToken: nextStart < items.length ? String(nextStart) : undefined};
    },
    get(fileId) {
      if (driveGetHook) {
        const override = driveGetHook(String(fileId));
        if (override !== undefined && override !== null) {
          if (override.throw) {
            const error = new Error('Drive get failure');
            error.code = Number(override.code || 500);
            throw error;
          }
          return override;
        }
      }
      const file = files.get(String(fileId));
      if (file) {
        const meta = Object.assign(driveFileMeta(file), {trashed: file.isTrashed()});
        if (file.contentType === 'application/vnd.google-apps.spreadsheet') delete meta.headRevisionId;
        if (file.contentType === 'application/vnd.google-apps.shortcut') {
          meta.shortcutDetails = {targetId: file.targetId, targetMimeType: file.targetMimeType};
        }
        return meta;
      }
      // 高度な Drive API の `get` は Google スプレッドシートも返す（出納帳の印。）
      const spreadsheet = spreadsheets.get(String(fileId));
      if (!spreadsheet) {
        const error = new Error('Fake file not found');
        error.code = 404;
        throw error;
      }
      const meta = Object.assign(spreadsheetFileMeta(spreadsheet),
        {trashed: spreadsheet.trashed === true});
      return meta;
    },
    update(resource, fileId, media, options) {
      if (driveUpdateFailures.length) {
        const failure = driveUpdateFailures.shift();
        const error = new Error(`Drive update failure ${failure}`);
        error.code = Number(failure); throw error;
      }
      const id = String(fileId);
      const request = resource || {};
      const merge = (target) => {
        const next = Object.assign({}, target.appProperties || {});
        Object.assign(next, request.appProperties || {});
        target.appProperties = next;
        recordDrive('updateFile', id, {keys: Object.keys(request.appProperties || {})});
        return {id: id, appProperties: Object.assign({}, next)};
      };
      const spreadsheet = spreadsheets.get(id);
      if (spreadsheet) return merge(spreadsheet);
      const file = files.get(id);
      if (file) return merge(file);
      const error = new Error('Fake file not found');
      error.code = 404;
      throw error;
    },
    copy(resource, fileId) {
      // Google スプレッドシートどうしの写し（雛形→出納帳）。実 v3 の
      // `files.copy` と同じく、resource の name／parents をそのまま使う。
      const sourceSpreadsheet = spreadsheets.get(String(fileId));
      if (sourceSpreadsheet) {
        let copyName = resource && resource.name !== undefined && resource.name !== null ?
          String(resource.name) : sourceSpreadsheet.getName();
        spreadsheetCopyCounter += 1;
        let copyId = `copy_${sourceSpreadsheet.getId()}_${spreadsheetCopyCounter}`;
        while (spreadsheets.has(copyId) || files.has(copyId)) {
          spreadsheetCopyCounter += 1;
          copyId = `copy_${sourceSpreadsheet.getId()}_${spreadsheetCopyCounter}`;
        }
        recordDrive('copyFile', copyId, {sourceId: sourceSpreadsheet.getId(), name: copyName});
        const copy = cloneSpreadsheet(sourceSpreadsheet, copyId, copyName);
        copy.appProperties = resource && resource.appProperties ?
          Object.assign({}, resource.appProperties) : null;
        spreadsheets.set(copyId, copy);
        const parents = ((resource && resource.parents) || []).map(String);
        parents.forEach((parentId) => {
          const folder = folders.get(parentId);
          if (!folder || folder.readAllowed === false) {
            spreadsheets.delete(copyId);
            throw new Error(`Folder not found or denied: ${parentId}`);
          }
          if (folder.fileIds.map(String).indexOf(copyId) < 0) folder.fileIds.push(copyId);
        });
        const result = {id: copyId, name: copyName,
          mimeType: 'application/vnd.google-apps.spreadsheet', parents: parents.slice()};
        if (copy.appProperties) result.appProperties = copy.appProperties;
        return result;
      }
      const file = files.get(String(fileId));
      if (!file) throw new Error(`File not found: ${fileId}`);
      if (!file.xlsxSheets) throw new Error(`Stub cannot convert file without xlsxSheets: ${fileId}`);
      driveCopyCounter += 1;
      const tempId = `tmp_${fileId}_${driveCopyCounter}`;
      spreadsheets.set(tempId, new MemorySpreadsheet(tempId, {sheets: file.xlsxSheets}));
      return {id: tempId, mimeType: resource && resource.mimeType};
    },
    remove(fileId, options) {
      if (driveRemoveFailures.length) {
        const failure = driveRemoveFailures.shift();
        const error = new Error(`Drive remove failure ${failure}`);
        error.code = Number(failure); throw error;
      }
      const id = String(fileId);
      if (!spreadsheets.delete(id) && !files.delete(id)) throw new Error(`File not found: ${id}`);
      driveRemovedIds.push(id);
    }
  }};
  const logLines = [];
  const Logger = {log(message) { logLines.push(String(message)); }};
  const LockService = {getScriptLock: () => scriptLock};
  const Session = {
    getActiveUser: () => ({getEmail: () => activeUserEmail}),
    getEffectiveUser: () => ({getEmail: () => effectiveUserEmail})
  };
  const MailApp = {
    getRemainingDailyQuota() { return mailQuota; },
    sendEmail(...args) {
      if (mailFailures.length) throw new Error(String(mailFailures.shift()));
      const value = args.length === 1 && args[0] && typeof args[0] === 'object' ? args[0] :
        {to: args[0], subject: args[1], body: args[2]};
      const recipients = String(value.to || '').split(',').map((item) => item.trim()).filter(Boolean);
      if (mailQuota < recipients.length) {
        throw new Error('Service invoked too many times for one day: email.');
      }
      mailQuota -= recipients.length;
      sentMails.push({to: recipients, subject: String(value.subject || ''),
        body: String(value.body || ''), name: value.name === undefined ? undefined : String(value.name)});
    }
  };
  const scriptProperties = {
    getProperty(key) {
      propertyCallCounts.getProperty += 1;
      return properties.has(String(key)) ? properties.get(String(key)) : null;
    },
    setProperty(key, value) {
      propertyCallCounts.setProperty += 1;
      propertyWrites.push({operation: 'set', key: String(key)});
      properties.set(String(key), String(value)); return scriptProperties;
    },
    deleteProperty(key) {
      propertyCallCounts.deleteProperty += 1;
      propertyWrites.push({operation: 'delete', key: String(key)});
      properties.delete(String(key)); return scriptProperties;
    },
    getProperties() {
      propertyCallCounts.getProperties += 1;
      return Object.fromEntries(properties);
    },
    deleteAllProperties() { properties.clear(); return scriptProperties; }
  };
  const PropertiesService = {
    getScriptProperties() {
      if (getScriptPropertiesFailures.length) {
        const failure = getScriptPropertiesFailures.shift();
        if (failure) throw (failure instanceof Error ? failure : new Error(String(failure)));
      }
      return scriptProperties;
    }
  };
  function scriptCacheFailure(operation) {
    const failures = scriptCacheFailures[operation];
    if (!failures.length) return;
    const failure = failures.shift();
    if (failure) throw (failure instanceof Error ? failure : new Error(String(failure)));
  }
  const scriptCache = {
    get(key) {
      scriptCacheFailure('get');
      const item = scriptCacheValues.get(String(key));
      if (!item) return null;
      if (item.expiresAt && item.expiresAt <= Date.now()) {
        scriptCacheValues.delete(String(key));
        return null;
      }
      return item.value;
    },
    put(key, value, expirationInSeconds) {
      scriptCacheFailure('put');
      const expiration = Number(expirationInSeconds || 0);
      scriptCacheValues.set(String(key), {value: String(value),
        expiresAt: expiration > 0 ? Date.now() + expiration * 1000 : 0});
    },
    remove(key) {
      scriptCacheFailure('remove');
      scriptCacheValues.delete(String(key));
    }
  };
  const CacheService = {
    getScriptCache() {
      scriptCacheFailure('getScriptCache');
      return scriptCache;
    }
  };

  // UrlFetchApp（Cloud Run Admin API の偽物）。呼出しを全部記録し、URL と method
  // ごとに返事を仕込める。投げさせられる。`reset()` で空になる。
  const FAKE_OAUTH_TOKEN_ = 'fake-oauth-token-value';
  const urlFetchCalls = [];
  const urlFetchResponses = [];
  let urlFetchHandler = null;
  const urlFetchResponse = (code, body, bytes) => {
    const text = body === undefined || body === null ?
      '' : (typeof body === 'string' ? body : JSON.stringify(body));
    const rawBytes = bytes === undefined || bytes === null ?
      Buffer.from(text, 'utf8') : toBuffer(bytes);
    return {
      getResponseCode: () => Number(code === undefined || code === null ? 200 : code),
      getContentText: () => text,
      getHeaders: () => ({'Content-Type': 'application/json'}),
      getBlob: () => Utilities.newBlob(rawBytes, 'application/octet-stream')
    };
  };
  const nextUrlFetchResponse = (request) => {
    if (!urlFetchResponses.length) return null;
    const head = urlFetchResponses[0];
    if (head.url !== undefined && String(head.url) !== request.url) return null;
    if (head.method !== undefined && String(head.method).toUpperCase() !== request.method) return null;
    urlFetchResponses.shift();
    return head;
  };
  const UrlFetchApp = {
    fetch(url, params) {
      const request = {
        url: String(url),
        method: String((params && params.method) || 'get').toUpperCase(),
        payload: params && params.payload !== undefined ? String(params.payload) : null,
        headers: Object.assign({}, (params && params.headers) || {}),
        contentType: params && params.contentType !== undefined ?
          String(params.contentType) : null,
        muteHttpExceptions: Boolean(params && params.muteHttpExceptions)
      };
      urlFetchCalls.push(request);
      const queued = nextUrlFetchResponse(request);
      if (queued) {
        if (queued.throw === true) throw new Error('UrlFetchApp failed');
        return urlFetchResponse(queued.code, queued.body, queued.bytes);
      }
      if (urlFetchHandler) {
        const next = urlFetchHandler(request) || {};
        if (next.throw === true) throw new Error('UrlFetchApp failed');
        return urlFetchResponse(next.code, next.body, next.bytes);
      }
      return urlFetchResponse(200, '{}');
    }
  };

  // 時間主導トリガー。実GASの ScriptApp のうち、取込の定期実行に使う分だけ。
  const ScriptApp = {
    getOAuthToken: () => FAKE_OAUTH_TOKEN_,
    newTrigger(handler) {
      return {
        timeBased() {
          return {
            everyMinutes(minutes) {
              return {
                create() {
                  const trigger = {
                    id: 'TRIG_' + (triggers.length + 1),
                    handler: String(handler),
                    minutes: Number(minutes),
                    getUniqueId() { return this.id; },
                    getHandlerFunction() { return this.handler; }
                  };
                  triggers.push(trigger);
                  return trigger;
                }
              };
            },
            everyHours(hours) {
              return {
                create() {
                  const trigger = {
                    id: 'TRIG_' + (triggers.length + 1),
                    handler: String(handler),
                    hours: Number(hours),
                    getUniqueId() { return this.id; },
                    getHandlerFunction() { return this.handler; }
                  };
                  triggers.push(trigger);
                  return trigger;
                }
              };
            }
          };
        }
      };
    },
    getProjectTriggers: () => triggers.slice(),
    deleteTrigger(trigger) {
      const index = triggers.findIndex((item) => item.id === (trigger && trigger.id));
      if (index >= 0) triggers.splice(index, 1);
    }
  };
  const control = {
    getTriggers: () => triggers.slice(),
    createSpreadsheet(id, options = {}) { const ss = new MemorySpreadsheet(id, options); if (!ss.createdTime) ss.createdTime = stubNow(); spreadsheets.set(String(id), ss); if (!activeSpreadsheetId) activeSpreadsheetId = String(id); return ss; },
    createFile(id, options = {}) {
      const file = new MemoryDriveFile(id, Object.assign({}, options,
        {onWrite: (op, fileId, extra) => recordDrive(op, fileId, extra)}), Utilities);
      files.set(String(id), file); return file;
    },
    createFolder(id, options = {}) { return newFolder(id, options); },
    getFolder(id) { return folders.get(String(id)) || null; },
    setFolderOptions(id, options = {}) {
      const folder = folders.get(String(id));
      if (!folder) throw new Error(`Folder not found: ${id}`);
      Object.keys(options).forEach((key) => {
        if (key === 'viewers' || key === 'editors') folder[key] = (options[key] || []).map(String);
        else folder[key] = options[key];
      });
      return folder;
    },
    setRootFolder(id) { rootFolderId = String(id); },
    getRootFolderId: () => rootFolderId,
    /** `isTrashed` を throwOnCall 回目から投げさせる（0・null で戻す）。 */
    setFileIsTrashedFailure(id, throwOnCall) {
      const file = files.get(String(id));
      if (!file) throw new Error(`File not found: ${id}`);
      file.trashedCalls = 0;
      file.trashedFailureOnCall = throwOnCall === null || throwOnCall === undefined ?
        0 : Math.max(1, Number(throwOnCall));
      return file;
    },
    /** フォルダの `isTrashed` を throwOnCall 回目から投げさせる（0・null で戻す）。 */
    setFolderIsTrashedFailure(id, throwOnCall) {
      const folder = folders.get(String(id));
      if (!folder) throw new Error(`Folder not found: ${id}`);
      folder.trashedCalls = 0;
      folder.trashedFailureOnCall = throwOnCall === null || throwOnCall === undefined ?
        0 : Math.max(1, Number(throwOnCall));
      return folder;
    },
    setFolderCreateFileFailure(mode) { folderCreateFileFailure = String(mode || 'none'); },
    /** フォルダの改名・作成を失敗させる（op: 'rename'|'create'）。 */
    setFolderMutationFailure(op, spec) {
      const key = String(op);
      if (key !== 'rename' && key !== 'create') {
        throw new Error(`Unknown folder mutation op: ${op}`);
      }
      if (spec === null || spec === undefined) {
        folderMutationFailures[key] = null;
        folderMutationCounts[key] = 0;
        return;
      }
      folderMutationFailures[key] = {
        onCall: Math.max(1, Number(spec.onCall === undefined ? 1 : spec.onCall)),
        mode: String(spec.mode || 'before')
      };
      folderMutationCounts[key] = 0;
    },
    getFolderCreateFileCalls: () => folderCreateFileCalls,
    setFolderGetFilesByNameFailures(failures) { folderGetFilesByNameFailures = (failures || []).slice(); },
    setFolderGetFilesByNameFailuresFor(folderId, failures) {
      folderGetFilesByNameFailuresByFolder[String(folderId)] = (failures || []).slice();
    },
    /** 次の `getFilesByName` を、投げずに 0 個で返させる（真の回数ぶん）。 */
    setFolderGetFilesByNameEmptyFor(folderId, values) {
      folderGetFilesByNameEmptyByFolder[String(folderId)] = (values || []).slice();
    },
    getFolderSharingAccessCalls: () => folderSharingAccessCalls,
    resetFolderSharingAccessCalls() { folderSharingAccessCalls = 0; },
    setFileContent(id, content) {
      const file = files.get(String(id));
      if (!file) throw new Error(`File not found: ${id}`);
      file.bytes = toBuffer(content);
      return file;
    },
    setFileLastUpdated(id, value) {
      const file = files.get(String(id));
      if (!file) throw new Error(`File not found: ${id}`);
      file.lastUpdated = value === null || value === undefined ? new Date() : new Date(value);
      return file;
    },
    getFileBlobReads(id) {
      const file = files.get(String(id));
      return file ? Number(file.blobReads || 0) : 0;
    },
    resetFileBlobReads() {
      files.forEach((file) => { file.blobReads = 0; });
    },
    onDriveOp(fn) { driveOpListener = typeof fn === 'function' ? fn : null; },
    removeScriptCacheValue(key) { scriptCacheValues.delete(String(key)); },
    setDriveListFailures(failures) { driveListFailures = failures.slice(); },
    /** Drive.Files.create の失敗を順に仕込む。`{message, code, afterCreate}`。 */
    setDriveCreateFailures(failures) {
      driveCreateFailures = (failures || []).map((item) => {
        if (item instanceof Error) {
          return {message: item.message, code: item.code};
        }
        if (typeof item === 'string') return {message: item};
        return Object.assign({}, item);
      });
    },
    setDriveUpdateFailures(failures) { driveUpdateFailures = (failures || []).slice(); },
    setDriveGetHook(fn) { driveGetHook = typeof fn === 'function' ? fn : null; },
    setDriveRemoveFailures(failures) { driveRemoveFailures = (failures || []).slice(); },
    setClock(value) { stubClock = value === null || value === undefined ? null : new Date(value); },
    getDriveCreateCount: () => driveCreateCounter,
    getDriveRemovedIds: () => driveRemovedIds.slice(),
    setFreeeExportCorruptCell(spec) {
      freeeExportCorruptCell = spec ? {
        row: Number(spec.row), column: Number(spec.column), value: spec.value
      } : null;
    },
    onSheetsBatchUpdate(fn) { sheetsBatchUpdateListener = typeof fn === 'function' ? fn : null; },
    getSheetsBatchUpdateRequests: () => JSON.parse(JSON.stringify(sheetsBatchUpdateRequests)),
    clearSheetsBatchUpdateRequests() { sheetsBatchUpdateRequests.length = 0; },
    addProtection(spreadsheetId, sheetName, options = {}) {
      const sheet = openSpreadsheet(spreadsheetId).getSheetByName(sheetName);
      if (!sheet) throw new Error(`Sheet not found: ${sheetName}`);
      if (!sheet.protections) sheet.protections = [];
      sheet.protections.push({
        getRange: () => ({getColumn: () => Number(options.startColumn), getLastColumn: () => Number(options.endColumn || options.startColumn)}),
        isWarningOnly: () => options.warningOnly === true,
        canEdit: () => options.canEdit !== false
      });
    },
    getSpreadsheet: openSpreadsheet,
    getFile: (id) => files.get(String(id)) || null,
    getSpreadsheetIds: () => Array.from(spreadsheets.keys()),
    getLogLines: () => logLines.slice(),
    setActiveSpreadsheet(id) { activeSpreadsheetId = String(id); },
    setActiveUser(email) { activeUserEmail = String(email); },
    setEffectiveUser(email) { effectiveUserEmail = String(email); },
    getSentMails: () => sentMails.map((mail) => Object.assign({}, mail, {to: mail.to.slice()})),
    resetSentMails() { sentMails.length = 0; },
    setMailQuota(value) { mailQuota = Number(value); },
    setMailFailures(values) { mailFailures = (values || []).slice(); },
    getPropertyCallCounts: () => Object.assign({}, propertyCallCounts),
    getPropertyWrites: () => propertyWrites.map((item) => Object.assign({}, item)),
    resetPropertyCallCounts() {
      Object.keys(propertyCallCounts).forEach((key) => { propertyCallCounts[key] = 0; });
      propertyWrites.length = 0;
    },
    setSpreadsheetOwner(id, email) { openSpreadsheet(id).ownerEmail = email === null ? null : String(email); },
    getActiveSheetName(id) {
      const active = openSpreadsheet(id).getActiveSheet(); return active ? active.getName() : null;
    },
    hideSheet(id, name) {
      const target = openSpreadsheet(id).getSheetByName(name);
      if (!target) throw new Error(`Sheet not found: ${name}`);
      target.hidden = true;
    },
    setUiAvailable(value) { uiAvailable = Boolean(value); },
    setHtmlTemplate(value, fileName = '81_WebAppUi') {
      htmlTemplates.set(String(fileName),
        String(value === undefined || value === null ? '' : value));
    },
    setPromptResponses(responses) { promptResponses = (responses || []).slice(); },
    setAlertResponses(responses) { alertResponses = (responses || []).slice(); },
    getUiEvents: () => uiEvents.slice(),
    resetUiEvents() { uiEvents.length = 0; },
    getMenus: () => menus.slice(),
    setSheetsBatchGetFailures(failures) { sheetsBatchGetFailures = failures.slice(); },
    setSheetsGetFailures(failures) { sheetsGetFailures = failures.slice(); },
    setStaleSpreadsheetAppView(spreadsheetId, sheetName, view) {
      openSpreadsheet(spreadsheetId).getSheetByName(sheetName).staleSpreadsheetAppView = Object.assign({}, view);
    },
    /** `SpreadsheetApp` の読みだけを、今の値を控えた古い表に差し替える（既定は無効）。 */
    setStaleSpreadsheetAppSnapshot(spreadsheetId, sheetName) {
      const sheet = openSpreadsheet(spreadsheetId).getSheetByName(sheetName);
      if (!sheet) throw new Error(`Sheet not found: ${sheetName}`);
      let lastColumn = 0;
      for (let row = 0; row < sheet.values.length; row += 1) {
        for (let column = sheet.values[row].length - 1; column >= lastColumn; column -= 1) {
          if (sheet.values[row][column] !== '' || sheet.formulas[row][column] !== '') {
            lastColumn = Math.max(lastColumn, column + 1);
            break;
          }
        }
      }
      sheet.staleSpreadsheetAppSnapshot = {
        values: sheet.values.map((row) => row.map(cloneCellValue)),
        formulas: sheet.formulas.map((row) => row.map(cloneCellValue)),
        lastRow: sheet._lastContentRow(),
        lastColumn: lastColumn,
        maxRows: sheet.maxRows
      };
      return sheet;
    },
    clearStaleSpreadsheetAppSnapshot() {
      spreadsheets.forEach(spreadsheet => spreadsheet.getSheets().forEach(sheet => {
        sheet.staleSpreadsheetAppSnapshot = null;
      }));
    },
    clearStaleSpreadsheetAppView() {
      spreadsheets.forEach(spreadsheet => spreadsheet.getSheets().forEach(sheet => {
        delete sheet.staleSpreadsheetAppView;
      }));
    },
    setGetScriptPropertiesFailures(failures) { getScriptPropertiesFailures = (failures || []).slice(); },
    setScriptCacheFailures(failures = {}) {
      Object.keys(scriptCacheFailures).forEach((key) => {
        scriptCacheFailures[key] = (failures[key] || []).slice();
      });
    },
    setScriptCacheValue(key, value) {
      scriptCacheValues.set(String(key), {value: String(value), expiresAt: 0});
    },
    getScriptCacheValue(key) {
      const item = scriptCacheValues.get(String(key));
      return item ? item.value : null;
    },
    getScriptCacheEntries() {
      return Object.fromEntries(Array.from(scriptCacheValues, ([key, item]) => [key, item.value]));
    },
    /** UrlFetchApp の記録（呼ばれた順）。 */
    getUrlFetchCalls() {
      return urlFetchCalls.map((call) => Object.assign({}, call,
        {headers: Object.assign({}, call.headers)}));
    },
    resetUrlFetch() {
      urlFetchCalls.length = 0;
      urlFetchResponses.length = 0;
      urlFetchHandler = null;
    },
    /** 返事を順に仕込む。`{url, method, code, body}` か `{throw: true}`。 */
    setUrlFetchResponses(list) {
      urlFetchResponses.length = 0;
      (list || []).forEach((item) => urlFetchResponses.push(Object.assign({}, item)));
    },
    /** URL と method を見て返事を決める関数（`(request) => {code, body}`）。 */
    setUrlFetchHandler(fn) { urlFetchHandler = typeof fn === 'function' ? fn : null; },
    getFakeOAuthToken: () => FAKE_OAUTH_TOKEN_,
    setSleepHook(fn) { sleepHook = typeof fn === 'function' ? fn : null; },
    setClearContentIgnored(value) { clearContentIgnored = Boolean(value); },
    getSleepCalls() { return sleepCalls.slice(); },
    getLogs() { return logLines.slice(); },
    clearLogs() { logLines.length = 0; },
    getScriptLock: () => scriptLock,
    // 読取量の計上。INV-08 の違反はスタブ上では速度に現れないため、
    // 回数で見るしかない。
    getApiCallCounts: () => Object.assign({}, apiCallCounts),
    onRoundTrip(fn) { roundTripListener = fn; },
    /** 値書込の要求そのものを覗く。**どの列へ書いたか**を検査するために要る
     *  ── 書込後のセルを見るだけでは、空文字を書いたのか触れなかったのかを
     *  区別できない。 */
    onValuesBatchUpdate(fn) { valuesBatchUpdateListener = fn; },
    /** 値の単発書込（Sheets.Values.update）を覗く。監査→行→C の順を確かめる。 */
    onValuesUpdate(fn) { valuesUpdateListener = fn; },
    /** 書込の順（Range.setValues と Values.update）を、呼ばれた順に返す。 */
    getWriteLog: () => writeLog.map((item) => Object.assign({}, item)),
    resetWriteLog() { writeLog.length = 0; },
    getDriveOps: () => driveOps.map((item) => Object.assign({}, item)),
    getDriveWrites: () => driveOps.filter(isDriveWrite).map((item) => Object.assign({}, item)),
    getOpenedSpreadsheetIds: () => openedSpreadsheetIds.slice(),
    resetDriveOps() { driveOps.length = 0; openedSpreadsheetIds.length = 0; },
    roundTrips() { return {rangeReads: roundTrips.rangeReads, rangeWrites: roundTrips.rangeWrites, flushes: roundTrips.flushes}; },
    resetRoundTrips() { roundTrips.rangeReads = 0; roundTrips.rangeWrites = 0; roundTrips.flushes = 0; roundTrips._depth = 0; },
    resetApiCallCounts() { apiCallCounts.batchGet = 0; apiCallCounts.get = 0; apiCallCounts.cellsRead = 0; apiCallCounts.batchUpdate = 0; apiCallCounts.rangesWritten = 0; apiCallCounts.cellsWritten = 0; },
    reset() { writeLog.length = 0; spreadsheets.clear(); files.clear(); folders.clear(); properties.clear(); scriptCacheValues.clear(); driveOps.length = 0; openedSpreadsheetIds.length = 0; folderCounter = 0; valuesUpdateListener = null; Object.keys(scriptCacheFailures).forEach((key) => { scriptCacheFailures[key] = []; }); scriptLock.reset(); sheetsBatchGetFailures = []; sheetsGetFailures = []; getScriptPropertiesFailures = []; spreadsheetCopyCounter = 0; htmlTemplates.clear(); activeSpreadsheetId = null; activeUserEmail = 'tester@example.com'; effectiveUserEmail = 'tester@example.com'; mailQuota = 100; mailFailures = []; sentMails.length = 0; propertyWrites.length = 0; Object.keys(propertyCallCounts).forEach((key) => { propertyCallCounts[key] = 0; }); uiAvailable = true; uiEvents.length = 0; menus.length = 0; promptResponses = []; alertResponses = []; apiCallCounts.batchGet = 0; apiCallCounts.get = 0; apiCallCounts.cellsRead = 0; apiCallCounts.batchUpdate = 0; apiCallCounts.rangesWritten = 0; apiCallCounts.cellsWritten = 0; logLines.length = 0; sleepCalls.length = 0; sleepHook = null; clearContentIgnored = false; driveListFailures = []; driveCreateFailures = []; driveUpdateFailures = []; driveGetHook = null; triggers.length = 0; roundTrips.rangeReads = 0; roundTrips.rangeWrites = 0; roundTrips.flushes = 0; roundTrips._depth = 0; stubClock = null; driveCreateCounter = 0; driveRemovedIds.length = 0; driveRemoveFailures = []; freeeExportCorruptCell = null; sheetsBatchUpdateListener = null; sheetsBatchUpdateRequests.length = 0; staleAppReadDepth = 0; urlFetchCalls.length = 0; urlFetchResponses.length = 0; urlFetchHandler = null; folderCreateCounter = 0; folderCreateFileCalls = 0; folderCreateFileFailure = 'none'; folderMutationFailures.rename = null; folderMutationFailures.create = null; folderMutationCounts.rename = 0; folderMutationCounts.create = 0; folderGetFilesByNameFailures = []; folderGetFilesByNameFailuresByFolder = {}; folderGetFilesByNameEmptyByFolder = {}; folderSharingAccessCalls = 0; rootFolderId = 'stub_root'; driveOpListener = null; }
  };
  return {Utilities, SpreadsheetApp, Sheets, DriveApp, Drive, Logger, LockService, Session,
    PropertiesService, CacheService, ScriptApp, MailApp, HtmlService, UrlFetchApp, MimeType, control};
}

module.exports = {createUtilitiesStub, createGasStubs, columnToNumber, numberToColumn, parseA1};
