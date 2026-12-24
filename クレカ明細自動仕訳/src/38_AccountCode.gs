'use strict';

/**
 * 相手科目コード（C 列）の第 1 段。
 *
 * 使用用途を用途科目辞書の言葉に当て、勘定科目一覧でコードを決める。決まった
 * 行だけを C に書く。決まらない行には触らない ── 誤った科目を書くより、
 * 空のまま担当者に渡すほうが安全である（仕様 §14）。
 */

var ACCOUNT_CATEGORY_ = Object.freeze({
  COMMON: '共通',
  INDIVIDUAL: '個人だけ',
  CORPORATE: '法人だけ'
});

var ACCOUNT_RESOLUTION_STATUS_ = Object.freeze({
  MATCHED: 'MATCHED',
  NO_MATCH: 'NO_MATCH',
  AMBIGUOUS: 'AMBIGUOUS',
  INVALID_ENTRY: 'INVALID_ENTRY',
  // 1.2：当て方は決まったが、転記シートの一覧にそのコードの行が無い（同じ
  // 科目名の行も無い）。一覧の空いた行へ足せば D の VLOOKUP が当たる。
  NEEDS_LIST_ENTRY: 'NEEDS_LIST_ENTRY',
  NOT_IN_SHEET_LIST: 'NOT_IN_SHEET_LIST'
});

/** 用途と辞書の言葉に共通のかぎ。空白はすべて落とす。 */
function usageWordKey_(value) {
  return partnerNameKey_(value).replace(/\s+/g, '');
}

/**
 * 店名に当たる規則を返す（`work/spec_account_by_merchant.md` §3.1。純粋な
 * 関数）。
 *
 * 店名の全体が規則の店名と同じ鍵のときだけ当たる（含む・前方一致では当て
 * ない ── 「ｍａｊｉｃａチャージ返金」のような別の取引まで同じ科目にしない）。
 * 当たらなければ null。
 *
 * @param {*} merchant 取引の店名（K 列の元店名）
 * @return {?Object} `MERCHANT_ACCOUNT_RULES_` の規則
 */
function merchantAccountRule_(merchant) {
  var key = usageWordKey_(merchant);
  if (!key) return null;
  var rules = MERCHANT_ACCOUNT_RULES_ || [];
  for (var index = 0; index < rules.length; index += 1) {
    if (usageWordKey_(rules[index].merchant) === key) return rules[index];
  }
  return null;
}

/** マスターの科目コード。数と数字の文字だけを整数として読む。 */
function accountCodeValue_(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    var text = value.trim();
    if (!/^\d+$/.test(text)) return null;
    var number = Number(text);
    return Number.isInteger(number) && number > 0 ? number : null;
  }
  return null;
}

/** 有効・優先の 3 値。空は既定値、解釈できない値は null（誤り）。 */
function accountFlagValue_(value, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  if (value === true || value === 1 || value === 'TRUE' || value === 'true' || value === '1') return true;
  if (value === false || value === 0 || value === 'FALSE' || value === 'false' || value === '0') return false;
  return null;
}

function accountCategoryValue_(value) {
  var text = String(value === null || value === undefined ? '' : value).trim();
  return text === ACCOUNT_CATEGORY_.COMMON || text === ACCOUNT_CATEGORY_.INDIVIDUAL ||
    text === ACCOUNT_CATEGORY_.CORPORATE ? text : null;
}

function accountTextValue_(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

/**
 * 勘定科目一覧の行を読む（§3.1）。誤りの行も返す。
 * @param {!Array<!Array<*>>} values A2:E の値
 * @return {!Array<!Object>}
 */
function accountListRowsFromValues_(values) {
  var rows = [];
  (values || []).forEach(function(raw, index) {
    var row = raw || [];
    var code = accountCodeValue_(row[0]);
    var name = accountTextValue_(row[1]);
    var category = accountCategoryValue_(row[2]);
    var active = accountFlagValue_(row[3], true);
    var problems = [];
    if (code === null) problems.push('CODE_INVALID');
    if (!name) problems.push('NAME_EMPTY');
    if (category === null) problems.push('CATEGORY_INVALID');
    if (active === null) problems.push('ACTIVE_INVALID');
    rows.push({rowNumber: index + 2, code: code, name: name, category: category,
      active: active === true, valid: problems.length === 0, problems: problems});
  });
  // 同じコードが 2 行あれば、その 2 行とも誤りにする。どちらが正しいかを
  // 決める材料がこのシートには無い。
  var counts = Object.create(null);
  rows.forEach(function(row) {
    if (row.code !== null) counts[String(row.code)] = (counts[String(row.code)] || 0) + 1;
  });
  rows.forEach(function(row) {
    if (row.code !== null && counts[String(row.code)] > 1) {
      if (row.problems.indexOf('DUPLICATE_CODE') < 0) row.problems.push('DUPLICATE_CODE');
      row.valid = false;
    }
  });
  return rows;
}

/**
 * 用途科目辞書の行を読む（§3.2）。誤りの行も返す。
 * @param {!Array<!Array<*>>} values A2:I の値
 * @param {!Array<!Object>} accounts 勘定科目一覧の行
 * @return {!Array<!Object>}
 */
function accountWordRowsFromValues_(values, accounts) {
  var byCode = Object.create(null);
  (accounts || []).forEach(function(account) {
    if (account.valid && account.active) byCode[String(account.code)] = account;
  });
  var rows = [];
  (values || []).forEach(function(raw, index) {
    var row = raw || [];
    var word = accountTextValue_(row[0]);
    var key = usageWordKey_(word);
    var code = accountCodeValue_(row[1]);
    var category = accountCategoryValue_(row[2]);
    var customerId = accountTextValue_(row[3]);
    var priority = accountFlagValue_(row[4], false);
    var active = accountFlagValue_(row[5], true);
    var problems = [];
    // 言葉が空の行は当たらないので候補から外れるが、報告には残す。
    if (!key) problems.push('KEY_EMPTY');
    var account = code === null ? null : byCode[String(code)];
    if (!account) problems.push('ACCOUNT_NOT_FOUND');
    if (category === null) problems.push('CATEGORY_INVALID');
    if (priority === null) problems.push('PRIORITY_INVALID');
    if (active === null) problems.push('ACTIVE_INVALID');
    // 行の対象と科目の対象が合わない行は誤り（共通の行が個人だけの科目を
    // 指す、個人だけの行が法人だけの科目を指す、など）。
    if (account && category !== null && account.category !== ACCOUNT_CATEGORY_.COMMON &&
        category !== account.category) {
      problems.push('CATEGORY_MISMATCH');
    }
    // 有効は 3 値のまま持つ。読めない値（null）を false に丸めると、候補から
    // 外れてほかの言葉が勝ち、誤った科目が入る（§3.2）。
    rows.push({rowNumber: index + 2, word: word, key: key, code: code,
      category: category, customerId: customerId, priority: priority === true,
      active: active, valid: problems.length === 0, problems: problems});
  });
  return rows;
}

function accountMastersFromValues_(accountValues, wordValues) {
  var accounts = accountListRowsFromValues_(accountValues);
  return {accounts: accounts, words: accountWordRowsFromValues_(wordValues, accounts)};
}

function requireAccountSheet_(name) {
  var sheet = masterSpreadsheet_().getSheetByName(name);
  if (!sheet) throw new MasterDataError('ACCOUNT_MASTER_MISSING: ' + name);
  return sheet;
}

/** 勘定科目一覧を 1 回の読取で読む。 */
function readAccountList_() {
  var sheet = requireAccountSheet_(CONFIG.SHEET_NAMES.ACCOUNT_LIST);
  return accountListRowsFromValues_(readSheetRows_(sheet, 5).map(function(row) {
    return row.values;
  }));
}

/** 用途科目辞書を 1 回の読取で読む。 */
function readUsageAccountDict_(accounts) {
  var sheet = requireAccountSheet_(CONFIG.SHEET_NAMES.USAGE_ACCOUNT_DICT);
  return accountWordRowsFromValues_(readSheetRows_(sheet, 9).map(function(row) {
    return row.values;
  }), accounts);
}

/** 1 回の実行の中では同じ表を使い回す（仕様 §7）。 */
function accountMastersForRun_() {
  if (runScopedReads_ && runScopedMasters_.accountMasters) {
    return runScopedMasters_.accountMasters;
  }
  var accounts = readAccountList_();
  var masters = {accounts: accounts, words: readUsageAccountDict_(accounts)};
  if (runScopedReads_) runScopedMasters_.accountMasters = masters;
  return masters;
}

/** 一覧の範囲（Q5:R49）を行・列に分ける。§5 の検査を通った値だけを渡す。 */
function accountListRangeParts_(listRange) {
  var match = /^([A-Z]{1,3})([1-9][0-9]*):([A-Z]{1,3})([1-9][0-9]*)$/.exec(String(listRange || ''));
  if (!match) return null;
  return {firstColumn: columnNumber_(match[1]), lastColumn: columnNumber_(match[3]),
    startRow: Number(match[2]), endRow: Number(match[4])};
}

/** 転記シートの科目一覧の生の値（§6）。1 回の batchGet。一時的な誤りは読み直す。 */
function readDestinationAccountListValues_(spreadsheetId, sheetName, listRange) {
  return destinationRangeValues_(spreadsheetId,
    quoteSheetName_(sheetName) + '!' + String(listRange), 'UNFORMATTED_VALUE');
}

/** 転記シートの科目一覧（§6・§23.3）。1 回の batchGet で読む。 */
function readDestinationAccountList_(spreadsheetId, sheetName, listRange) {
  if (!listRange) return new Map();
  return accountSheetListFromValues_(
    readDestinationAccountListValues_(spreadsheetId, sheetName, listRange), listRange);
}

/**
 * 転記シートの一覧を Map(コード → 科目名) にし、範囲の行ごとの生の値と行番号も
 * 持たせる（§23.3。ぶつかる行と空いた行を決めるため）。
 *
 * 表は範囲の全行ぶん作る。Sheets API は末尾の空行を返さないので、返ってきた
 * 値だけを行にすると「範囲の下に空いた行がある」ことを見失う。
 *
 * @param {!Array<!Array<*>>} values AS の範囲の値
 * @param {string} listRange AS の範囲（Q5:R49）
 * @return {!Map<number,string>}
 */
function accountSheetListFromValues_(values, listRange) {
  var list = accountListMapFromValues_(values);
  var parts = accountListRangeParts_(listRange);
  var startRow = parts ? parts.startRow : 2;
  var count = parts ? parts.endRow - parts.startRow + 1 : (values || []).length;
  var rows = [];
  for (var index = 0; index < count; index += 1) {
    var raw = (values || [])[index] || [];
    rows.push({rowNumber: startRow + index, code: raw[0],
      codeText: accountTextValue_(raw[0]), name: accountTextValue_(raw[1])});
  }
  list.listRange = parts;
  list.listRows = rows;
  return list;
}

/**
 * 転記シートの一覧を Map(コード → 科目名) にする。
 * 文字のコード・0・科目名の空・重複コードは入れない（VLOOKUP が当たらない）。
 */
function accountListMapFromValues_(values) {
  var result = new Map();
  var duplicates = Object.create(null);
  (values || []).forEach(function(row) {
    row = row || [];
    var code = row[0];
    var name = accountTextValue_(row[1]);
    if (typeof code !== 'number' || !Number.isInteger(code) || code <= 0 || !name) return;
    if (result.has(code)) {
      duplicates[String(code)] = true;
      return;
    }
    result.set(code, name);
  });
  Object.keys(duplicates).forEach(function(code) {
    result.delete(Number(code));
  });
  return result;
}

/** 実行の中で一覧を覚えるときの鍵。転記先と範囲が同じなら同じ一覧である。 */
function destinationAccountListKey_(customer) {
  return String(customer.customerId) + '\u0000' + String(customer.destinationSpreadsheetId) +
    '\u0000' + String(customer.destinationSheetName) + '\u0000' + String(customer.accountListRange);
}

/** 転記先ごとに 1 回だけ読む。同じ実行の 2 本目は覚えた一覧を使う。 */
function destinationAccountListForRun_(customer) {
  if (!customer || !customer.columnMapping || !customer.columnMapping.C || !customer.accountListRange) {
    return null;
  }
  var key = destinationAccountListKey_(customer);
  if (runScopedReads_ && runScopedMasters_.accountSheetLists[key]) {
    return runScopedMasters_.accountSheetLists[key];
  }
  var list = readDestinationAccountList_(customer.destinationSpreadsheetId,
    customer.destinationSheetName, customer.accountListRange);
  if (runScopedReads_) runScopedMasters_.accountSheetLists[key] = list;
  return list;
}

/** 覚えている一覧を、足した後の内容に置き換える（§23.4）。 */
function rememberDestinationAccountList_(customer, list) {
  if (!runScopedReads_) return;
  runScopedMasters_.accountSheetLists[destinationAccountListKey_(customer)] = list;
}

function accountCustomerCategory_(customer) {
  return customer && customer.customerCategory === CUSTOMER_CATEGORY.INDIVIDUAL ?
    ACCOUNT_CATEGORY_.INDIVIDUAL : ACCOUNT_CATEGORY_.CORPORATE;
}

function accountRowEligibleForCustomer_(row, customer, customerCategory) {
  if (row.customerId) {
    if (String(row.customerId) !== String(customer.customerId || '')) return false;
  } else if (row.category !== ACCOUNT_CATEGORY_.COMMON &&
      row.category !== customerCategory && row.category !== null) {
    // 対象の値が不正な行は候補に残し、決勝で INVALID_ENTRY にする。
    return false;
  }
  return true;
}

function accountCategoryFitsCustomer_(accountCategory, customerCategory) {
  return accountCategory === ACCOUNT_CATEGORY_.COMMON || accountCategory === customerCategory;
}

function accountListName_(sheetList, code) {
  if (!sheetList) return null;
  if (typeof sheetList.get === 'function') {
    return sheetList.has(code) ? sheetList.get(code) : null;
  }
  var key = String(code);
  return Object.prototype.hasOwnProperty.call(sheetList, key) ? sheetList[key] : null;
}

/**
 * 転記シートの一覧で、そのコードと科目名をどう扱うかを決める（§23.2 の 9）。
 *
 * ぶつかる行＝コードの欄を文字にして前後の空白を除いたものが同じ行、または
 * 科目名が `normalizeMerchant` で同じ行。コードの行（数）がちょうど 1 つで
 * 科目名も同じなら当たる。どちらの行も無ければ足せば当たる。それ以外は決め
 * ない（同じコードで名前が違う・同じコードが 2 行・コードの欄が文字の同じ
 * 数字・同じ名前でコードが違う）── D の VLOOKUP が別の科目を引くおそれがある。
 *
 * 表を持たない Map（1.1 の呼出し）は、コードと科目名がそろっているかだけを
 * 見る（足す判断に要る「ぶつかる行」が分からないため）。
 *
 * @return {{status:string, name:?string}}
 */
function accountListVerdict_(sheetList, code, name) {
  var status = ACCOUNT_RESOLUTION_STATUS_;
  if (!sheetList) return {status: status.NOT_IN_SHEET_LIST, name: null};
  if (!sheetList.listRows) {
    var listed = accountListName_(sheetList, code);
    return listed !== null && normalizeMerchant(listed) === normalizeMerchant(name) ?
      {status: status.MATCHED, name: null} : {status: status.NOT_IN_SHEET_LIST, name: null};
  }
  var codeText = String(code);
  var nameKey = normalizeMerchant(name);
  var codeRows = [];
  var textRows = [];
  var nameRows = [];
  sheetList.listRows.forEach(function(row) {
    var numeric = typeof row.code === 'number' && Number.isInteger(row.code) && row.code === code;
    if (numeric) codeRows.push(row);
    else if (row.codeText === codeText) textRows.push(row);
    if (row.name && normalizeMerchant(row.name) === nameKey) nameRows.push(row);
  });
  // 文字の同じ数字の行は VLOOKUP が当たらないうえ、数で足すと同じコードが
  // 2 行になる。コードの行がちょうど 1 つ（数）で、科目名も同じときだけ当たる。
  if (codeRows.length === 1 && !textRows.length &&
      normalizeMerchant(codeRows[0].name) === nameKey) {
    return {status: status.MATCHED, name: null};
  }
  if (!codeRows.length && !textRows.length && !nameRows.length) {
    return {status: status.NEEDS_LIST_ENTRY, name: name};
  }
  return {status: status.NOT_IN_SHEET_LIST, name: null};
}

/** 一覧の「正しいコードの行」か（§23.3。0 より大きい整数の数で、科目名がある）。 */
function accountListCodeRow_(row) {
  return typeof row.code === 'number' && Number.isInteger(row.code) && row.code > 0 &&
    Boolean(row.name);
}

/** コードの欄も科目名の欄も空の行か。 */
function accountListRowEmpty_(row) {
  return !row.codeText && !row.name;
}

/**
 * 一覧の空いた行（§23.3）。最後の正しいコードの行より下で、コードも科目名も
 * 空の行。下に値のある行（合計など）があれば、そこから下は空いた行にしない。
 * 正しいコードの行が 1 つも無ければ足さない（`LIST_FULL` と同じ扱い）。
 * @return {!Array<number>}
 */
function accountListFreeRows_(list) {
  var rows = list && list.listRows || [];
  var last = -1;
  rows.forEach(function(row, index) {
    if (accountListCodeRow_(row)) last = index;
  });
  if (last < 0) return [];
  var free = [];
  for (var index = last + 1; index < rows.length; index += 1) {
    if (!accountListRowEmpty_(rows[index])) break;
    free.push(rows[index].rowNumber);
  }
  return free;
}

/** 読み直した一覧の値に、書き足した行の読み戻しを重ねた値を作る。 */
function accountListValuesWithRows_(values, parts, rows) {
  var result = (values || []).slice();
  rows.forEach(function(item) {
    var index = item.row - parts.startRow;
    if (index < 0) return;
    result[index] = item.values.slice();
  });
  return result;
}

/**
 * NEEDS_LIST_ENTRY のコードを、転記シートの科目一覧の空いた行へ書き足す
 * （§23.4）。足すものが無ければ何もしない（読取も書込もしない）。
 *
 * 足すときはロックの中で一覧を読み直し、ぶつかる行と空いた行を決め直す ──
 * 同時の取込が足した行を上書きしないため（§23.7-14）。書いた後は読み戻して
 * 確かめ、違えばそのコードは足せなかったものとして扱う（書いた値は戻さない）。
 * 読む・書くのは一覧の範囲の中だけである（§23.7-13）。
 *
 * @param {!Object} customer 顧客マスターの行
 * @param {string} fileId 取込のファイル ID
 * @param {string} leaseId 取込のリース
 * @param {!Array<{code:number, name:string}>} entries 足す候補（コードごとに 1 つ）
 * @return {{added:!Array<!Object>, matched:!Array<number>, failed:!Array<number>}}
 *   `added` は書き足して読み戻しでも確かめられた行、`matched` は誰かが先に
 *   足していたコード、`failed` は足せなかったコード。
 */
function appendAccountListEntries_(customer, fileId, leaseId, entries) {
  var result = {added: [], matched: [], failed: []};
  var wanted = (entries || []).filter(function(entry) {
    return entry && Number.isInteger(entry.code) && entry.code > 0 && entry.name;
  });
  if (!wanted.length) return result;
  var listRange = customer.accountListRange;
  var parts = accountListRangeParts_(listRange);
  if (!parts) {
    result.failed = wanted.map(function(entry) { return entry.code; });
    return result;
  }
  var written = [];
  try {
    withScriptLock_(function() {
      assertLeaseHeldForWrite(fileId, leaseId);
      var reread = readDestinationAccountListValues_(customer.destinationSpreadsheetId,
        customer.destinationSheetName, listRange);
      var list = accountSheetListFromValues_(reread, listRange);
      var queue = wanted.filter(function(entry) {
        var verdict = accountListVerdict_(list, entry.code, entry.name);
        if (verdict.status === ACCOUNT_RESOLUTION_STATUS_.MATCHED) {
          result.matched.push(entry.code);
          return false;
        }
        if (verdict.status === ACCOUNT_RESOLUTION_STATUS_.NEEDS_LIST_ENTRY) return true;
        result.failed.push(entry.code);
        return false;
      });
      var freeRows = accountListFreeRows_(list);
      var plan = [];
      queue.forEach(function(entry) {
        // 空いた行が足りなければ、入らなかったコードは足さない（§23.7-15）。
        if (plan.length >= freeRows.length) {
          result.failed.push(entry.code);
          return;
        }
        plan.push({row: freeRows[plan.length], code: entry.code, name: entry.name});
      });
      if (!plan.length) return;
      var sheetName = customer.destinationSheetName;
      Sheets.Spreadsheets.Values.batchUpdate({valueInputOption: 'RAW',
        data: plan.map(function(item) {
          return {range: a1Range_(sheetName, item.row, parts.firstColumn, parts.lastColumn),
            values: [[item.code, item.name]]};
        })}, customer.destinationSpreadsheetId);
      // 読み戻して、書いた行のコードと科目名が書いたとおりかを見る。
      var firstRow = plan[0].row;
      var lastRow = plan[plan.length - 1].row;
      var readBack = destinationRangeValues_(customer.destinationSpreadsheetId,
        quoteSheetName_(sheetName) + '!' + columnLetter_(parts.firstColumn) + firstRow + ':' +
        columnLetter_(parts.lastColumn) + lastRow, 'UNFORMATTED_VALUE');
      plan.forEach(function(item) {
        var rowValues = readBack[item.row - firstRow] || [];
        if (rowValues[0] === item.code && accountTextValue_(rowValues[1]) === item.name) {
          result.added.push(item);
        } else {
          // 読み戻しが違う時点で何が起きたか分からない。書いた値は戻さず、
          // そのコードは足せなかったものとして扱う（§23.4-4）。
          result.failed.push(item.code);
        }
        written.push({row: item.row, values: rowValues});
      });
      // 同じ実行の次のファイルは読み直さない・足し直さない（§23.4）。
      rememberDestinationAccountList_(customer, accountSheetListFromValues_(
        accountListValuesWithRows_(reread, parts, written), listRange));
    });
  } catch (error) {
    // リースを失った実行は書かない。取込のほかの書込も同じく止まる。
    if (!(error && error.code === 'LEASE_CONFLICT')) throw error;
    result.matched = [];
    result.added = [];
    result.failed = wanted.map(function(entry) { return entry.code; });
    return result;
  }
  if (result.added.length) {
    try {
      appendAudit({type: 'SETTING', actor: activeUserEmail_(),
        targetType: 'DESTINATION', targetId: String(customer.destinationSpreadsheetId),
        customerId: customer.customerId,
        after: {rows: result.added.map(function(item) {
          return {row: item.row, code: item.code, name: item.name};
        })}, reason: 'ACCOUNT_LIST_APPEND'});
    } catch (error) {
      // 転記先はもう変わっている。ここで投げると取込だけが失敗して足した行は
      // 残るので、記録できなかったことをログに残して続ける。
      Logger.log('ACCOUNT_LIST_APPEND_AUDIT_NOT_RECORDED ' + JSON.stringify({
        fileId: String(fileId),
        code: String((error && error.code) || (error && error.name) || 'Error')}));
    }
  }
  return result;
}

/**
 * 用途の文全体に「込み・含む・別・無し」があるか（仕様 1.3 §11.1・1.4
 * §12.5・1.5 §13.1・§13.11。純粋な関数）。
 *
 * `key` は NFKC・カタカナにそろえたあとの文字列（`usageWordKey_`）を渡す。
 * 税金や申込みの言葉（税込・税抜・税別・振込・申込など）の中の「込・別」は
 * 当てない。「高速代　別府」の「別」も当てない。朝食込み・夕食込み・食事込み
 * は注記とみなさない。「無料・無シ・ナシ」は文の頭か費用の文字の直後だけ
 * （費用の文字と「なし」の間に「等・ナド・利用・発生・請求」と括弧が 1 つ
 * 入ってもよい。仕様 1.5 §13.12）。
 *
 * @param {string} key `usageWordKey_` の後の用途
 * @return {boolean} 除外の注記があるなら true
 */
function usageHasIncludedNote_(key) {
  var text = key === null || key === undefined ? '' : String(key);
  var removals = ['税込ミ', '税込', '税抜キ', '税抜', '税別', '振込', '振リ込ミ', '申込',
    '申シ込ミ', '払込', '払イ込ミ', '見込', '仕込', '特別', '個別',
    '朝食込ミ', '朝食込', '夕食込ミ', '夕食込', '食事込ミ', '食事込'];
  removals.forEach(function(word) {
    text = text.split(word).join('');
  });
  return /込|コミ(?!ツ)|含|別途|[ハ代費料]別(?![府館荘棟])|別\)|別$|除[クキ]|抜[キク]|(?:^|[代費料賃金場](?:等|ナド|利用|発生|請求)?[ハガモ]?\(?)(?:無料|無シ|ナシ)/.test(text);
}

/**
 * 言い方の終わり `to` より後ろの注記（仕様 1.5 §13.1・§13.11。純粋な関数）。
 *
 * `to` まではそのまま残し、`to` より後ろの、注記で始まらない括弧の中身だけ
 * を除いてから文として見る（言い方より前の注記も見る）。言い方より後ろの、
 * 注記で始まらない括弧の中身は、その言い方の注記ではない（「高速代（駐車代
 * 込み）」）。ほかの括弧は外さない。
 *
 * @param {string} key `usageWordKey_` の後の用途
 * @param {number} to 言い方・言葉の終わりの位置
 * @return {boolean} その文に除外の注記があるなら true
 */
function usageNoteForSpan_(key, to) {
  var text = key === null || key === undefined ? '' : String(key);
  var at = typeof to === 'number' && to > 0 ? to : 0;
  var rest = text.slice(at)
    .replace(/\((?![ハモヲガ]?(?:込|コミ|含|別|無|ナシ|除|抜))[^()]*\)/g, '');
  return usageHasIncludedNote_(text.slice(0, at) + rest);
}

/**
 * 並べた用途を判定するための文字（NFKC・空白なし・大文字だけ。ひらがなは
 * 残す。仕様 1.3 §11.2。純粋な関数）。
 *
 * @param {*} purpose 取引の使用用途
 * @return {string}
 */
function usageJoinText_(purpose) {
  if (purpose === null || purpose === undefined) return '';
  return String(purpose).normalize('NFKC').replace(/[\s\u3000]+/g, '').toUpperCase();
}

/** 文脈の言葉（`ACCOUNT_CONTEXT_WORDS_`）が `key` に出る区間をすべて返す。 */
function usageContextRanges_(key) {
  var ranges = [];
  (ACCOUNT_CONTEXT_WORDS_ || []).forEach(function(word) {
    var contextKey = usageWordKey_(word);
    if (!contextKey) return;
    var from = 0;
    while (from <= key.length - contextKey.length) {
      var at = key.indexOf(contextKey, from);
      if (at < 0) break;
      ranges.push({from: at, to: at + contextKey.length});
      from = at + 1;
    }
  });
  return ranges;
}

/**
 * 区間 `[spanFrom, spanTo)` と、その前にある一番近い文脈の言葉の終わり（無け
 * れば次にある文脈の言葉の始まり）までの間を返す（仕様 1.3 §11.2）。
 * 文脈の言葉が無ければ null。
 */
function usageJoinWindow_(key, spanFrom, spanTo) {
  var ranges = usageContextRanges_(key);
  var prevEnd = -1;
  var nextStart = -1;
  ranges.forEach(function(range) {
    if (range.to <= spanFrom && range.to > prevEnd) prevEnd = range.to;
    if (range.from >= spanTo && (nextStart < 0 || range.from < nextStart)) nextStart = range.from;
  });
  if (prevEnd >= 0) return {start: prevEnd, end: spanFrom, before: true};
  if (nextStart >= 0) return {start: spanTo, end: nextStart, before: false};
  return null;
}

/**
 * 区間と文脈の言葉の間に、並べた用途の区切りがあるか（仕様 1.3 §11.2・1.4
 * §12.1・1.5 §13.6・§13.11・§13.7）。`joinText` と `key` の長さが違うときは
 * `key` の側で `ト`・`ヤ` を見る。
 *
 * 区切りを見る前に日付の形を除く。間の文字をならしてから見る: まず理由の
 * 言葉の直後の `、` を除き、次に `とき`・`ところ`（`key` の側では `トキ`・
 * `トコロ`）を除く。文脈の言葉が区間の前にあり、間の文字が費用の言葉だけ
 * （後ろが終わり・括弧・数字。仕様 1.5 §13.12）のときは並べと見る。
 */
function usageParallelBetween_(key, joinText, spanFrom, spanTo) {
  var window = usageJoinWindow_(key, spanFrom, spanTo);
  if (!window || window.end <= window.start) return false;
  var useJoin = typeof joinText === 'string' && joinText.length === key.length;
  var source = useJoin ? joinText : key;
  var segment = source.slice(window.start, window.end);
  if (window.before && /^(代金|代|料金|料|費用|費)(?=$|[(\d])/.test(segment)) return true;
  segment = segment.replace(/\d+\/\d+/g, '');
  // 「仕入れのため、高速代」の「、」は並べと見ない。
  if (useJoin) {
    if (/(ため|為|際|時|とき)、$/.test(segment)) segment = segment.slice(0, segment.length - 1);
    segment = segment.split('とき').join('').split('ところ').join('');
  } else {
    if (/(タメ|為|際|時|トキ)、$/.test(segment)) segment = segment.slice(0, segment.length - 1);
    segment = segment.split('トキ').join('').split('トコロ').join('');
  }
  var separators = useJoin ?
    ['・', '、', ',', '+', '&', '/', 'と', 'や', '及び', 'および'] :
    ['・', '、', ',', '+', '&', '/', 'ト', 'ヤ', '及ビ'];
  return separators.some(function(separator) {
    return segment.indexOf(separator) >= 0;
  });
}

/** 区間と文脈の言葉の間の文字（`key` の側）。文脈の言葉が無ければ空。 */
function usageWindowSegment_(key, spanFrom, spanTo) {
  var window = usageJoinWindow_(key, spanFrom, spanTo);
  if (!window || window.end <= window.start) return '';
  return key.slice(window.start, window.end);
}

/**
 * 言い方の直後が、限定した言い方に使える形か（仕様 1.3 §11.3・1.4 §12.4）。
 */
function usageBoundedAfterOk_(rest) {
  var text = rest === null || rest === undefined ? '' : String(rest);
  if (!text) return true;
  var allowed = ['代', '料', '費', '利用', '(', ')', '・', '、', ',', '行キ', '帰リ', '往復'];
  return allowed.some(function(token) {
    return text.indexOf(token) === 0;
  });
}

/** 理由の言葉（仕様 1.3 §11.3・1.4 §12.2。`key` の側の形）。 */
function usageReasonMarks_() {
  return ['ため', '為', '際', '時', '行く', '行つ', '向か', 'とき'].map(function(word) {
    return usageWordKey_(word);
  });
}

/**
 * 文脈の言葉との間に理由の言葉があるか（仕様 1.3 §11.3・1.4 §12.2。純粋
 * な関数）。`key` と区間 `[spanFrom, spanTo)` を見る。
 */
function usageHasReasonBetween_(key, spanFrom, spanTo) {
  var segment = usageWindowSegment_(key, spanFrom, spanTo)
    .split('時計').join('').split('国際').join('')
    .split('交際').join('').split('為替').join('');
  return usageReasonMarks_().some(function(mark) {
    return segment.indexOf(mark) >= 0;
  });
}

/** 仕入の言葉と一緒のときだけ使う言い方か（仕様 1.5 §13.2）。 */
function usagePurchaseOnlyPhrase_(phraseKey) {
  return (ACCOUNT_PURCHASE_ONLY_PHRASES_ || []).some(function(word) {
    return usageWordKey_(word) === phraseKey;
  });
}

/** 言い方が、いまの用途で使えるか（仕入の言葉と一緒の言い方だけを見る）。 */
function usagePurchaseOnlyOk_(key, phraseKey) {
  if (!usagePurchaseOnlyPhrase_(phraseKey)) return true;
  return key.indexOf(usageWordKey_('仕入')) >= 0;
}

/** 言い方の種類（`ACCOUNT_BOUNDED_PHRASES_`・`ACCOUNT_CONNECTED_PHRASES_`）。 */
function usagePhraseKind_(phraseKey) {
  var bounded = (ACCOUNT_BOUNDED_PHRASES_ || []).some(function(word) {
    return usageWordKey_(word) === phraseKey;
  });
  var connected = (ACCOUNT_CONNECTED_PHRASES_ || []).some(function(word) {
    return usageWordKey_(word) === phraseKey;
  });
  return {bounded: bounded, connected: connected};
}

/**
 * 言い方の出る所が、限定・つながった言い方の条件を満たすか（仕様 1.3
 * §11.3・1.4 §12.2・§12.4。科目と税の共通の純粋な関数）。
 *
 * `taxSide` が真なら、直後の条件か文脈の言葉との間の理由の言葉のどちらか。
 * 偽（科目）なら、限定した言い方はどちらか、つながった言い方は両方。
 */
function usagePhraseConditionOk_(key, phraseKey, at, taxSide) {
  var kind = usagePhraseKind_(phraseKey);
  if (!kind.bounded && !kind.connected) return true;
  var to = at + phraseKey.length;
  var afterOk = usageBoundedAfterOk_(key.slice(to));
  var reason = usageHasReasonBetween_(key, at, to);
  if (taxSide || kind.bounded) return afterOk || reason;
  return afterOk && reason;
}

/**
 * 弱い言葉を譲らない組の当たりか（仕様 1.5 §13.1・§13.4。純粋な関数）。
 *
 * 証明書は、ほかの当たりが文脈の言葉（顧客別でない）だけなら譲らない。
 * サロン・コワーキングの 4 語は、ほかの当たり（顧客別でない）がどれも
 * コード 712 の文脈の言葉か、その語と同じコードなら譲らない（仕様 1.5
 * §13.12）。どちらも、当たりの終わりより後ろに注記があり、並べの区切り
 * があり、用途が代行・書士・振込を含むときは譲る。両方あれば両方残す。
 */
function accountHeldWeakHits_(key, joinText, weakHits, others, certKeys, keepOverKeys, contextKeys) {
  if (!others.length) return [];
  return weakHits.filter(function(hit) {
    if (!hit || !hit.row) return false;
    var rowKey = usageWordKey_(hit.row.key);
    var isCert = certKeys.indexOf(rowKey) >= 0;
    var isKeepOver = keepOverKeys.indexOf(rowKey) >= 0;
    var held = false;
    if (isCert) {
      held = others.every(function(other) {
        return other && other.row && !other.row.customerId &&
          contextKeys.indexOf(usageWordKey_(other.row.key)) >= 0;
      });
    }
    if (!held && isKeepOver) {
      held = others.every(function(other) {
        if (!other || !other.row || other.row.customerId) return false;
        var otherKey = usageWordKey_(other.row.key);
        if (other.row.code === ACCOUNT_PURCHASE_CODE_ &&
            contextKeys.indexOf(otherKey) >= 0) return true;
        return other.row.code === hit.row.code;
      });
    }
    if (!held) return false;
    if (/代行|書士|振込/.test(key)) return false;
    var to = hit.position + rowKey.length;
    if (usageNoteForSpan_(key, to)) return false;
    return !usageParallelBetween_(key, joinText, hit.position, to);
  });
}

/**
 * 弱い言葉（`ACCOUNT_WEAK_WORDS_`）の当たりを、ほかの当たりに譲る
 * （仕様 1.2 §4.1・1.3 §11.4・1.4 §12.3・1.5 §13.1・§13.4・§13.12。純粋な関数）。
 * `hits` は書き換えない。
 *
 * @param {string} key `usageWordKey_` の後の用途
 * @param {!Array<{row:!Object, position:number}>} hits 辞書の言葉の当たり
 * @param {string=} joinText 並べの判定に使う用途（無ければ `key` の側）
 * @return {!Array<{row:!Object, position:number}>}
 */
function accountWithoutWeakHits_(key, hits, joinText) {
  var source = hits || [];
  var weakKeys = (ACCOUNT_WEAK_WORDS_ || []).map(function(word) {
    return usageWordKey_(word);
  });
  var feeKeys = (ACCOUNT_FEE_WORDS_ || []).map(function(word) {
    return usageWordKey_(word);
  });
  var certKeys = (ACCOUNT_CERTIFICATE_WORDS_ || []).map(function(word) {
    return usageWordKey_(word);
  });
  var keepOverKeys = (ACCOUNT_KEEP_OVER_PURCHASE_WORDS_ || []).map(function(word) {
    return usageWordKey_(word);
  });
  var shipKeys = ['発送代', '発送費', '発送料'].map(function(word) {
    return usageWordKey_(word);
  });
  var contextKeys = (ACCOUNT_CONTEXT_WORDS_ || []).map(function(word) {
    return usageWordKey_(word);
  });
  var weakHits = [];
  var rest = [];
  source.forEach(function(hit) {
    if (!hit || !hit.row) {
      rest.push(hit);
      return;
    }
    var rowKey = usageWordKey_(hit.row.key);
    var plainRow = !hit.row.customerId && hit.row.priority !== true;
    // 発送代・発送費・発送料は、その当たりの終わりより後ろに除外の注記が
    // あるときだけ弱い言葉にする（「発送代込みの仕入れ」は仕入高）。
    var shipWeak = plainRow && shipKeys.indexOf(rowKey) >= 0 &&
      usageNoteForSpan_(key, hit.position + rowKey.length);
    var weak = plainRow && (weakKeys.indexOf(rowKey) >= 0 || shipWeak);
    if (weak) weakHits.push(hit);
    else rest.push(hit);
  });
  // 弱い当たりが無ければ hits をそのまま返す。
  if (!weakHits.length) return source;
  // 年会費を手数料と同じに扱うのは、弱い当たりにサロン・コワーキングの
  // 言葉があるときだけ（大会・証明書の弱い言葉は年会費に譲る。§13.12）。
  var keepOverFee = weakHits.some(function(hit) {
    return hit && hit.row && keepOverKeys.indexOf(usageWordKey_(hit.row.key)) >= 0;
  });
  var annualFeeKey = usageWordKey_('年会費');
  var feeKeysForWeak = keepOverFee ? feeKeys : feeKeys.filter(function(key) {
    return key !== annualFeeKey;
  });
  var feeHits = rest.filter(function(hit) {
    return hit && hit.row && feeKeysForWeak.indexOf(usageWordKey_(hit.row.key)) >= 0 &&
      !hit.row.customerId;
  });
  var others = rest.filter(function(hit) {
    return feeHits.indexOf(hit) < 0;
  });
  // ほかの当たりがあれば、弱い当たりを除いた残り（手数料も含む）。ただし
  // 証明書とサロン等を譲らない組は残す。
  if (others.length) {
    var held = accountHeldWeakHits_(key, joinText, weakHits, others, certKeys,
      keepOverKeys, contextKeys);
    if (held.length) return held;
    return rest;
  }
  var onlyCertificates = weakHits.every(function(hit) {
    return certKeys.indexOf(usageWordKey_(hit.row.key)) >= 0;
  });
  // 当たりが証明書の言葉だけで、代行・書士の用途なら決めない（人が決める）。
  if (rest.length === 0 && onlyCertificates && /代行|書士/.test(key)) return [];
  // 手数料だけなら、代行業者・書士・振込・決済などの手数料は課税の支払
  // 手数料にする（「カード払い」だけでは当たらない。§13.12）。
  if (feeHits.length &&
      /代行|書士|振込|(?:決済|カ-ド|システム)(?:決済|利用)?手数料/.test(key)) return rest;
  return weakHits;
}

/**
 * 当たりから勝つ行を出す（一番前 → 一番長い）。仕様 1.2 §4.3 の 2 と 4 で
 * 同じものを使う。`hits` は書き換えない。
 *
 * @param {!Array<{row:!Object, position:number}>} hits
 * @return {!Array<{row:!Object, position:number}>}
 */
function accountWinnerHits_(hits) {
  if (!hits || !hits.length) return [];
  var firstPosition = Math.min.apply(null, hits.map(function(hit) {
    return hit.position;
  }));
  var earliest = hits.filter(function(hit) {
    return hit.position === firstPosition;
  });
  var longest = Math.max.apply(null, earliest.map(function(hit) {
    return hit.row.key.length;
  }));
  return earliest.filter(function(hit) {
    return hit.row.key.length === longest;
  });
}

/**
 * 用件の言い方（`ACCOUNT_STRONG_PHRASES_`・`ACCOUNT_BOUNDED_PHRASES_`・
 * `ACCOUNT_CONNECTED_PHRASES_`）に重なる当たりを選ぶ（仕様 1.2 §4.2・1.3
 * §11.1〜§11.3・1.4 §12.2・1.5 §13.1・§13.2。純粋な関数）。`hits` は
 * 書き換えない。注記は言い方の出る所ごとに、その終わりより後ろで見る。
 *
 * @param {string} key `usageWordKey_` の後の用途
 * @param {!Array<{row:!Object, position:number}>} hits 辞書の言葉の当たり
 * @param {string=} joinText 並べの判定に使う用途（無ければ `key` の側）
 * @return {!Array<{row:!Object, position:number}>} 重なる一番前。無ければ空
 */
function accountStrongHits_(key, hits, joinText) {
  if (!key) return [];
  var phraseKeys = [];
  (ACCOUNT_STRONG_PHRASES_ || []).concat(ACCOUNT_CONNECTED_PHRASES_ || [])
    .forEach(function(phrase) {
      var phraseKey = usageWordKey_(phrase);
      if (phraseKey && phraseKeys.indexOf(phraseKey) < 0) phraseKeys.push(phraseKey);
    });
  var spans = [];
  phraseKeys.forEach(function(phraseKey) {
    var from = 0;
    while (from <= key.length - phraseKey.length) {
      var at = key.indexOf(phraseKey, from);
      if (at < 0) break;
      var to = at + phraseKey.length;
      var usable = usagePurchaseOnlyOk_(key, phraseKey) &&
        !usageNoteForSpan_(key, to) &&
        usagePhraseConditionOk_(key, phraseKey, at, false);
      // 並べた用途（1 回の支払いに 2 つの用件）は今までの答えのまま。
      if (usable && usageParallelBetween_(key, joinText, at, to)) usable = false;
      if (usable) spans.push({from: at, to: to});
      from = at + 1;
    }
  });
  if (!spans.length) return [];
  var contextKeys = (ACCOUNT_CONTEXT_WORDS_ || []).map(function(word) {
    return usageWordKey_(word);
  });
  var selected = [];
  (hits || []).forEach(function(hit) {
    if (!hit || !hit.row || hit.row.priority === true) return;
    var wordKey = usageWordKey_(hit.row.key);
    if (!wordKey) return;
    // 文脈の言葉（顧客別でない行）は選ばない。
    if (!hit.row.customerId && contextKeys.indexOf(wordKey) >= 0) return;
    var position = -1;
    var from = 0;
    while (from <= key.length - wordKey.length) {
      var at = key.indexOf(wordKey, from);
      if (at < 0) break;
      var end = at + wordKey.length;
      var overlaps = spans.some(function(span) {
        return at < span.to && end > span.from;
      });
      if (overlaps && (position < 0 || at < position)) position = at;
      from = at + 1;
    }
    if (position >= 0) selected.push({row: hit.row, position: position});
  });
  return selected;
}

/**
 * 使用用途から相手科目コードを決める（§4.2）。
 *
 * @param {*} purpose 取引の使用用途（メモタグを付ける前の文字）
 * @param {!Object} customer 顧客マスターの行
 * @param {!Object} masters {accounts, words}
 * @param {?Map<number,string>|?Object} sheetList 転記シートの科目一覧
 * @return {{status:string, code:?number, word:?string, name:?string,
 *   priority:(boolean|undefined)}}
 *   `NEEDS_LIST_ENTRY` のときだけ `code` と `name`（科目一覧の科目名）が入る。
 *   `priority` は、優先の言葉だけでコードが 1 つに決まったとき（仕入れに
 *   譲った §5.0 の 3 を除く）だけ `true`。ほかのときは付かない。
 */
function resolveAccountCode_(purpose, customer, masters, sheetList) {
  var key = usageWordKey_(purpose);
  if (!key) return {status: ACCOUNT_RESOLUTION_STATUS_.NO_MATCH, code: null, word: null};
  var joinText = usageJoinText_(purpose);

  var words = masters && masters.words || [];
  var customerCategory = accountCustomerCategory_(customer);
  var candidates = words.filter(function(row) {
    // 候補から外すのは有効がはっきり FALSE の行だけ。読めない値は候補に
    // 残し、当たったら誤りの行として INVALID_ENTRY にする（§3.2）。
    if (row.active === false || !row.key) return false;
    return accountRowEligibleForCustomer_(row, customer, customerCategory);
  });

  // 顧客別の行がある鍵は、その鍵の共通の行をすべて外す（顧客の言い方が勝つ）。
  var scopedKeys = Object.create(null);
  candidates.forEach(function(row) {
    if (row.customerId) scopedKeys[row.key] = true;
  });
  candidates = candidates.filter(function(row) {
    return Boolean(row.customerId) || !scopedKeys[row.key];
  });

  var hits = [];
  candidates.forEach(function(row) {
    var position = key.indexOf(row.key);
    if (position >= 0) hits.push({row: row, position: position});
  });
  if (!hits.length) return {status: ACCOUNT_RESOLUTION_STATUS_.NO_MATCH, code: null, word: null};

  // 当たりに誤りの行が 1 つでもあれば決めない（§4.2 手順 3）。優先の
  // 絞り込みより前に見る ── 優先の欄が壊れた私用の行が優先にならず、
  // 先頭の言葉が勝って誤った科目が入るのを防ぐ。
  if (hits.some(function(hit) { return hit.row.valid !== true; })) {
    return {status: ACCOUNT_RESOLUTION_STATUS_.INVALID_ENTRY, code: null, word: null};
  }

  // 私用系の言葉はどこにあっても優先する。金券系の言葉だけは、仕入高
  // （712）の優先でない言葉と一緒なら、その仕入れに譲る（§5.0）。
  var preferred = hits.filter(function(hit) { return hit.row.priority === true; });
  var usedPriority = false;
  if (preferred.length) {
    var yieldKeys = (ACCOUNT_YIELD_TO_PURCHASE_WORDS_ || []).map(function(word) {
      return usageWordKey_(word);
    });
    var purchaseHits = hits.filter(function(hit) {
      return hit.row.priority !== true && hit.row.code === ACCOUNT_PURCHASE_CODE_;
    });
    var yieldsToPurchase = purchaseHits.length > 0 && preferred.every(function(hit) {
      return yieldKeys.indexOf(hit.row.key) >= 0;
    });
    if (yieldsToPurchase) {
      // 金券系の優先の言葉は全部捨てる。この道で決まった結果には priority を
      // 付けない（取引先は今どおり照合する）。
      hits = purchaseHits;
    } else {
      hits = preferred;
      usedPriority = true;
    }
  }

  // 優先の言葉が 1 つも当たらなかったときは、弱い言葉を譲り（§4.1）、
  // 「仕入れ」「携帯」などだけで決まった答えを用件の言い方（§4.2）で
  // 覆す（仕様 1.2 §4.3）。
  var finalists;
  if (preferred.length === 0) {
    hits = accountWithoutWeakHits_(key, hits, joinText);
    if (!hits.length) {
      return {status: ACCOUNT_RESOLUTION_STATUS_.NO_MATCH, code: null, word: null};
    }
    finalists = accountWinnerHits_(hits);
    var winnerCodes = [];
    finalists.forEach(function(hit) {
      if (winnerCodes.indexOf(hit.row.code) < 0) winnerCodes.push(hit.row.code);
    });
    var contextKeys = (ACCOUNT_CONTEXT_WORDS_ || []).map(function(word) {
      return usageWordKey_(word);
    });
    var contextWinner = winnerCodes.length === 1 &&
      (winnerCodes[0] === 712 || winnerCodes[0] === 843) &&
      finalists.every(function(hit) {
        return !hit.row.customerId &&
          contextKeys.indexOf(usageWordKey_(hit.row.key)) >= 0;
      });
    if (contextWinner) {
      var strong = accountStrongHits_(key, hits, joinText);
      if (strong.length) {
        var strongCustomer = strong.filter(function(hit) {
          return Boolean(hit.row.customerId);
        });
        var hasCustomerHit = hits.some(function(hit) {
          return Boolean(hit.row.customerId);
        });
        if (!hasCustomerHit || strongCustomer.length) {
          hits = strongCustomer.length ? strongCustomer : strong;
          finalists = accountWinnerHits_(hits);
        }
      }
    }
  } else {
    finalists = accountWinnerHits_(hits);
  }

  var codes = [];
  finalists.forEach(function(hit) {
    if (codes.indexOf(hit.row.code) < 0) codes.push(hit.row.code);
  });
  if (codes.length !== 1) {
    return {status: ACCOUNT_RESOLUTION_STATUS_.AMBIGUOUS, code: null, word: null};
  }

  var code = codes[0];
  // 優先の言葉だけでコードが 1 つに決まった（AMBIGUOUS を返さなかった）。
  // その後に返す値には priority を付ける（§5.1）。
  var withPriority = function(result) {
    if (usedPriority) result.priority = true;
    return result;
  };
  var accounts = masters && masters.accounts || [];
  var account = null;
  accounts.forEach(function(row) {
    if (row.code === code && row.valid && row.active) account = row;
  });
  if (!account || !accountCategoryFitsCustomer_(account.category, customerCategory)) {
    return withPriority({status: ACCOUNT_RESOLUTION_STATUS_.INVALID_ENTRY, code: null,
      word: null});
  }
  var verdict = accountListVerdict_(sheetList, code, account.name);
  if (verdict.status === ACCOUNT_RESOLUTION_STATUS_.NEEDS_LIST_ENTRY) {
    // 当て方は決まった。あとは一覧に足せば D の VLOOKUP が当たる（§23.2）。
    return withPriority({status: verdict.status, code: code,
      word: finalists[0].row.word, name: account.name});
  }
  if (verdict.status !== ACCOUNT_RESOLUTION_STATUS_.MATCHED) {
    return withPriority({status: ACCOUNT_RESOLUTION_STATUS_.NOT_IN_SHEET_LIST, code: null,
      word: null});
  }
  return withPriority({status: ACCOUNT_RESOLUTION_STATUS_.MATCHED, code: code,
    word: finalists[0].row.word});
}

/**
 * 店名の規則から相手科目コードを決める（`work/spec_account_by_merchant.md`
 * §3.2）。用途の言葉は見ない。守りは `resolveAccountCode_` の手順 8〜10 と
 * 同じである。
 *
 * @param {!Object} rule `merchantAccountRule_` の戻り値
 * @param {!Object} customer 顧客マスターの行
 * @param {!Object} masters {accounts, words}
 * @param {?Map<number,string>|?Object} sheetList 転記シートの科目一覧
 * @return {{status:string, code:?number, word:?string, name:?string}}
 */
function resolveMerchantAccountCode_(rule, customer, masters, sheetList) {
  var status = ACCOUNT_RESOLUTION_STATUS_;
  if (!rule || !rule.codes) return {status: status.INVALID_ENTRY, code: null, word: null};
  var category = customer && customer.customerCategory === CUSTOMER_CATEGORY.INDIVIDUAL ?
    'INDIVIDUAL' : 'CORPORATE';
  var code = rule.codes[category];
  if (!Number.isInteger(code)) {
    return {status: status.INVALID_ENTRY, code: null, word: null};
  }
  // 勘定科目一覧に、有効で、顧客の区分に合うそのコードの行がちょうど 1 つ
  // あること（個人に法人だけの科目を書かない）。
  var customerCategory = accountCustomerCategory_(customer);
  var accounts = masters && masters.accounts || [];
  var matches = accounts.filter(function(row) {
    return row.code === code && row.valid && row.active &&
      accountCategoryFitsCustomer_(row.category, customerCategory);
  });
  if (matches.length !== 1) {
    return {status: status.INVALID_ENTRY, code: null, word: null};
  }
  var verdict = accountListVerdict_(sheetList, code, matches[0].name);
  if (verdict.status === status.NEEDS_LIST_ENTRY) {
    return {status: status.NEEDS_LIST_ENTRY, code: code, word: rule.merchant,
      name: matches[0].name};
  }
  if (verdict.status !== status.MATCHED) {
    return {status: status.NOT_IN_SHEET_LIST, code: null, word: null};
  }
  return {status: status.MATCHED, code: code, word: rule.merchant};
}
