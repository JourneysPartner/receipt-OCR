'use strict';

/**
 * 明細の読み方 第3段（spec_formats_phase3.md）。
 * 判定の日付のある標本・イオン系10列・三井住友系6列・会員の見出し行・
 * 第3段の投入・診断。値はすべて架空。実在の顧客・カード・明細は使わない。
 */
module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const NOW = '2026-01-01T00:00:00+09:00';

  function annotated(id) {
    const list = plain(gas.evaluate('ANNOTATED_FORMAT_SPECS_'));
    return list.filter((spec) => spec.formatId === id)[0];
  }

  function fullSpec(spec) {
    return Object.assign({parserKind: 'generic', version: 1, revisionReason: 'NEW'}, spec);
  }

  function defFromSpec(spec) {
    const values = gas.call('cardFormatRowValues_', [fullSpec(spec), 1, NOW, 'tester@example.com']);
    const def = gas.call('formatRowFromValues_', [values, 1]);
    assert.equal(def.valid, true, JSON.stringify(plain(def.problems)));
    return def;
  }

  // 判定だけを見る作り物の形式（3列）。使う項目のほかは既定値。
  function syntheticDef(overrides) {
    const base = {
      formatId: 'fp3_fake', formatName: '架空形式',
      fileTypes: ['xlsx'],
      keywordRule: {allOf: [{maxRow: 1, keywords: ['架空見出し'], minMatch: 1}]},
      headerRow: 1, dataStartRow: 2,
      dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C',
      columnProfile: {minColumns: 3, maxColumns: 3, sampleRows: 5, columns: [
        {index: 0, type: 'date', required: true},
        {index: 1, type: 'text', required: true},
        {index: 2, type: 'number', required: true}]},
      exclusionRule: {excludeRowRanges: [{from: 1, to: 1}],
        excludeWhenDateAndAmountEmpty: true, rules: []},
      countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
      cardNameRule: {sources: [{kind: 'folderName'}]},
      billingRule: null
    };
    return defFromSpec(Object.assign(base, overrides || {}));
  }

  const blank = (n) => Array(n).fill('');
  const sheetHeader = (n, label) => { const row = blank(n); row[0] = label; return row; };

  // 形式の一覧を入れるための最小のマスター（カード形式マスターだけ）。
  function newMaster() {
    gas.stubs.reset();
    gas.stubs.createSpreadsheet('master', {sheets: [
      {name: 'カード形式マスター', values: [sheetHeader(37, '形式ID')]}
    ]});
    gas.stubs.setActiveSpreadsheet('master');
    gas.call('setMasterSpreadsheetId', ['master']);
    return gas.stubs.getSpreadsheet('master').getSheetByName('カード形式マスター');
  }

  function installSmbcFormats() {
    newMaster();
    gas.call('installSmbcXlsxFormat', []);
    gas.call('installAnnotatedFormatsBatch1', []);
  }

  function defsByIds(ids) {
    const defs = plain(gas.call('loadFormatDefinitions', [{status: 'active', enabled: true}]));
    return ids.map((id) => {
      const def = defs.filter((entry) => entry.formatId === id)[0];
      assert.ok(def, id + ' が入っていない');
      return def;
    });
  }

  // 三井住友系の作り物の明細（1行目は氏名行）。幅だけを変える。
  function smbcRows(width) {
    const header = blank(width);
    header[0] = 'ご利用日';
    header[1] = '甲野 太郎 様';
    header[2] = 'ご利用金額';
    header[3] = '当月支払額';
    for (let index = 4; index < width; index += 1) header[index] = '欄' + (index + 1);
    const rows = [header];
    for (let index = 0; index < 5; index += 1) {
      const row = blank(width);
      row[0] = 20251201 + index;
      row[1] = '架空ストア';
      row[2] = 1000 + index * 100;
      row[3] = row[2];
      rows.push(row);
    }
    return rows;
  }

  // イオン系の作り物の明細（1〜7行目は見出し、8行目が明細の見出し）。
  function aeonRows(width) {
    const rows = [['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額']];
    for (let index = 0; index < 6; index += 1) rows.push(blank(width));
    const header = blank(width);
    header[0] = 'ご利用日';
    header[1] = 'ご利用先';
    header[2] = '備考';
    header[6] = 'ご利用金額';
    header[7] = '欄8';
    header[8] = '欄9';
    if (width > 9) header[9] = '使用用途';
    rows.push(header);
    const data = blank(width);
    data[0] = 20251201;
    data[2] = '架空ストア';
    data[6] = 1200;
    if (width > 9) data[9] = '仕入れ';
    rows.push(data);
    return rows;
  }

  function parseRows(def, rows, fileName) {
    return plain(gas.call('parseFile', [{name: '明細', rows: rows}, def,
      {customerId: 'C001', fileId: 'fictional_file', fileNameOriginal: fileName || '架空.xlsx'}]));
  }

  // ---- §3 aeon_x10 / §4 smbc_family_x6 --------------------------------

  test('fp3 6: aeon_x10 の定義が 2.1.2 の検証を通る', () => {
    const def = defFromSpec(annotated('aeon_x10'));
    assert.equal(def.formatId, 'aeon_x10');
    assert.equal(def.purposeColumn, 'J');
    assert.equal(def.columnProfile.minColumns, 10);
    assert.equal(def.columnProfile.maxColumns, 10);
  });

  test('fp3 7: 10列は aeon_x10 だけに、9列は aeon_x9 だけに当たる', () => {
    const defs = [defFromSpec(annotated('aeon_x9')), defFromSpec(annotated('aeon_x10'))];
    const ten = plain(gas.call('detectFormatWith',
      [defs, {name: '明細', rows: aeonRows(10)}, 'xlsx', '架空_202601.xlsx']));
    assert.deepEqual(ten.map((item) => item.formatId), ['aeon_x10']);
    const nine = plain(gas.call('detectFormatWith',
      [defs, {name: '明細', rows: aeonRows(9)}, 'xlsx', '架空_202601.xlsx']));
    assert.deepEqual(nine.map((item) => item.formatId), ['aeon_x9']);
    // 上限を消すと11列にも当たる（幅の上限が変種を分ける唯一の材料）。
    const elevenRows = aeonRows(10);
    elevenRows[7][10] = 'はみ出し';
    const eleven = plain(gas.call('detectFormatWith',
      [defs, {name: '明細', rows: elevenRows}, 'xlsx', '架空_202601.xlsx']));
    assert.deepEqual(eleven.map((item) => item.formatId), []);
  });

  test('fp3 8: aeon_x10 は用途をJ列から読み、分割・ボーナス払い明細で打ち切る', () => {
    const def = defFromSpec(annotated('aeon_x10'));
    const rows = aeonRows(10).slice(0, 9);
    const second = blank(10);
    second[0] = 20251202;
    second[2] = '架空マート';
    second[6] = 800;
    second[9] = '経費';
    rows.push(second);
    const section = blank(10);
    section[0] = '分割・ボーナス払い明細';
    rows.push(section);
    const after = blank(10);
    after[0] = 20251203;
    after[2] = '架空別店';
    after[6] = 400;
    after[9] = '私用';
    rows.push(after);
    const parsed = parseRows(def, rows);
    assert.deepEqual(parsed.txs.map((tx) => tx.purpose), ['仕入れ', '経費']);
    assert.equal(parsed.txs.length, 2, JSON.stringify(parsed.excludedRows));
    assert.equal(parsed.stop.reason, 'SECTION_BREAK');
  });

  test('fp3 9: smbc_family_x6 の定義が通り、用途の列を持たない', () => {
    const def = defFromSpec(annotated('smbc_family_x6'));
    assert.equal(def.valid, true);
    assert.equal(def.purposeColumn, null);
    assert.equal(def.columnProfile.minColumns, 6);
    assert.equal(def.columnProfile.maxColumns, 6);
  });

  test('fp3 10: 6列は smbc_family_x6 だけに、7列は smbc_family_x7 だけに当たる', () => {
    installSmbcFormats();
    const defs = defsByIds(['smbc_family_x6', 'smbc_family_x7', 'smbc_family_x8', 'smbc_family_x9']);
    const six = plain(gas.call('detectFormatWith',
      [defs, {name: '明細', rows: smbcRows(6)}, 'xlsx', '架空_202601.xlsx']));
    assert.deepEqual(six.map((item) => item.formatId), ['smbc_family_x6']);
    const seven = plain(gas.call('detectFormatWith',
      [defs, {name: '明細', rows: smbcRows(7)}, 'xlsx', '架空_202601.xlsx']));
    assert.deepEqual(seven.map((item) => item.formatId), ['smbc_family_x7']);
  });

  function detectFile(defs, rows, fileName) {
    return plain(gas.call('detectFileFormat_', [defs,
      [{name: '明細', rows: rows}], 'xlsx', fileName,
      {origin: 'FILE', fileName: fileName, fileType: 'xlsx',
        targetSheetName: null, sourceId: 'fictional_file'}]));
  }

  test('fp3 11: 「仕入れ専用」の6列は普通の判定で決まり、全行が仕入れになる', () => {
    const defs = [defFromSpec(annotated('smbc_family_x6')),
      defFromSpec(annotated('smbc_family_x7'))];
    const rows = smbcRows(6);
    const name = '架空カード仕入れ専用_202601.xlsx';
    const result = detectFile(defs, rows, name);
    assert.equal(result.status, 'RESOLVED');
    assert.equal(result.formatId, 'smbc_family_x6');
    assert.equal('purposeColumnAbsent' in result, false, '予備の形ではない');
    const parsed = parseRows(defs[0], rows, name);
    assert.deepEqual(parsed.txs.map((tx) => tx.purpose), ['', '', '', '', '']);
    const resolved = plain(gas.call('resolvePurposes', [parsed.txs, name, []]));
    assert.deepEqual(resolved.txs.map((tx) => tx.purpose),
      ['仕入れ', '仕入れ', '仕入れ', '仕入れ', '仕入れ']);
    assert.equal(resolved.unresolvedCount, 0);
  });

  test('fp3 12: 「仕入れ専用」でない6列は用途が全行空のまま（要修正の道）', () => {
    const defs = [defFromSpec(annotated('smbc_family_x6')),
      defFromSpec(annotated('smbc_family_x7'))];
    const rows = smbcRows(6);
    const name = '架空カード_202601.xlsx';
    const result = detectFile(defs, rows, name);
    assert.equal(result.status, 'RESOLVED');
    assert.equal(result.formatId, 'smbc_family_x6');
    assert.equal('purposeColumnAbsent' in result, false);
    const parsed = parseRows(defs[0], rows, name);
    assert.deepEqual(parsed.txs.map((tx) => tx.purpose), ['', '', '', '', '']);
    const resolved = plain(gas.call('resolvePurposes', [parsed.txs, name, []]));
    assert.deepEqual(resolved.txs.map((tx) => tx.purpose), ['', '', '', '', '']);
    assert.equal(resolved.unresolvedCount, 5);
  });

  // ---- §5 member ---------------------------------------------------------

  function smbcTxRow(width, date, merchant, amount) {
    const row = blank(width);
    row[0] = date;
    row[1] = merchant;
    row[2] = amount;
    row[3] = amount;
    return row;
  }

  // 明細の途中に、1行目と同じ形の会員の見出し行を1つ入れる。
  function rowsWithMember(width) {
    const header = blank(width);
    header[0] = 'ご利用日';
    header[1] = '甲野 太郎 様';
    header[2] = 'ご利用金額';
    header[3] = '当月支払額';
    const member = blank(width);
    member[0] = '甲野 太郎 様';
    member[1] = '9999-0000';
    member[2] = 'テストカード';
    return [header,
      smbcTxRow(width, '2025/12/01', '架空ストア', 1200),
      member,
      smbcTxRow(width, '2025/12/02', '架空マート', 800)];
  }

  test('fp3 13: 会員の見出し行は member で除外され、取引にならない（4形式）', () => {
    installSmbcFormats();
    const defs = defsByIds(['smbc_family_x6', 'smbc_family_x7', 'smbc_family_x8', 'smbc_family_x9']);
    const widths = [6, 7, 8, 9];
    defs.forEach((def, index) => {
      const parsed = parseRows(def, rowsWithMember(widths[index]));
      assert.equal(parsed.txs.length, 2, def.formatId + ': ' + JSON.stringify(parsed.excludedRows));
      assert.deepEqual(parsed.txs.map((tx) => tx.sourceRow), [2, 4]);
      const member = parsed.excludedRows.filter((entry) => entry.sourceRow === 3)[0];
      assert.ok(member, def.formatId + ' の見出し行が除外されていない');
      assert.equal(member.ruleId, 'member');
    });
  });

  test('fp3 14: Aが読める日付なら、ほかの列に様があっても取引のまま（S2）', () => {
    const def = defFromSpec(annotated('smbc_family_x7'));
    const rows = [smbcRows(7)[0],
      smbcTxRow(7, '2025/12/01', '様式美ストア', 1200)];
    const parsed = parseRows(def, rows);
    assert.equal(parsed.txs.length, 1, JSON.stringify(parsed.excludedRows));
    assert.equal(parsed.txs[0].sourceRow, 2);
    assert.equal(parsed.excludedRows.some((entry) => entry.ruleId === 'member'), false);
  });

  test('fp3 15: Aが空でBに様、Cが数の行は member では除外しない', () => {
    const def = defFromSpec(annotated('smbc_family_x7'));
    const rows = [smbcRows(7)[0],
      smbcTxRow(7, '', '様式美ストア', 1200)];
    const parsed = parseRows(def, rows);
    assert.equal(parsed.txs.length, 1, JSON.stringify(parsed.excludedRows));
    assert.equal(parsed.excludedRows.some((entry) => entry.ruleId === 'member'), false);
  });

  test('fp3 16: Aに様がありCが数の行も member で除外する（S1）', () => {
    // Aに`様`があり日付として読めない行は、Cが数でも取引である見込みが無い
    // （取引ならAは日付）。店名の列で見ると本物の取引を落とすので、Aだけを見る。
    const def = defFromSpec(annotated('smbc_family_x7'));
    const rows = [smbcRows(7)[0],
      smbcTxRow(7, '甲野 太郎 様', '架空ストア', 1200)];
    const parsed = parseRows(def, rows);
    assert.equal(parsed.txs.length, 0, JSON.stringify(parsed.txs));
    const member = parsed.excludedRows.filter((entry) => entry.sourceRow === 2)[0];
    assert.ok(member);
    assert.equal(member.ruleId, 'member');
  });

  // ---- §7 installPhase3Formats ------------------------------------------

  // 本番に残っている member 追加前の版を模した作り物（member を外す）。
  function legacySpec(id, overrides) {
    const spec = plain(annotated(id));
    spec.exclusionRule.rules = spec.exclusionRule.rules.filter((rule) => rule.id !== 'member');
    return Object.assign(spec, overrides || {});
  }

  function legacyX8Spec() {
    return {
      formatId: 'smbc_family_x8', formatName: '三井住友系Excel（氏名行つき8列）',
      fileTypes: ['xlsx'],
      keywordRule: {allOf: [{maxRow: 1, keywords: ['様'], minMatch: 1}]},
      headerRow: 1, dataStartRow: 2,
      dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C', purposeColumn: 'H',
      amountFallbackColumn: 'F',
      columnProfile: {minColumns: 8, maxColumns: 8, sampleRows: 5, columns: [
        {index: 0, type: 'date', required: true},
        {index: 1, type: 'text', required: true},
        {index: 2, type: 'number', required: true}]},
      exclusionRule: {excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true,
        rules: [{id: 'deposit', target: 'cell', column: 'B', match: 'contains', value: 'ご入金'},
                {id: 'total', target: 'row', match: 'contains', value: '合計', onlyWhenDateEmpty: true}]},
      countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
      cardNameRule: {sources: [{kind: 'folderName'}, {kind: 'cell', row: 1, column: 3},
        {kind: 'sheetName', pattern: '^([^0-9]+?)\\s*[0-9]{4,}'}]},
      billingRule: {sources: [
        {id: 'fn_ym', kind: 'fileName', pattern: '(20\\d{2})[-_年/]?(0[1-9]|1[0-2])月?',
          groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}
      ]}
    };
  }

  function seedLegacySmbc() {
    newMaster();
    gas.call('installCardFormat', [fullSpec(legacySpec('smbc_family_x7',
      {answers: {q: '架空回答'}}))]);
    gas.call('installCardFormat', [fullSpec(legacySpec('smbc_family_x9'))]);
    gas.call('installCardFormat', [fullSpec(legacyX8Spec())]);
  }

  function actionOf(list, formatId) {
    return (list.filter((entry) => entry.formatId === formatId)[0] || {}).action;
  }

  function masterValues() {
    return plain(gas.stubs.getSpreadsheet('master')
      .getSheetByName('カード形式マスター').getDataRange().getValues());
  }

  test('fp3 17: 見るだけ（引数なし・false・文字のtrue・1）は書かず、予定だけ返す（S3）', () => {
    seedLegacySmbc();
    const before = masterValues();
    for (const args of [[], [false], ['true'], [1]]) {
      gas.stubs.resetRoundTrips();
      const result = plain(gas.call('installPhase3Formats', args));
      assert.equal(gas.stubs.roundTrips().rangeWrites, 0, JSON.stringify(args));
      assert.equal(result.apply, false);
      assert.equal(actionOf(result.formats, 'aeon_x10'), 'WOULD_INSTALL');
      assert.equal(actionOf(result.formats, 'smbc_family_x6'), 'WOULD_INSTALL');
      assert.equal(actionOf(result.memberRule, 'smbc_family_x6'), 'NOT_INSTALLED');
      assert.equal(actionOf(result.memberRule, 'smbc_family_x7'), 'WOULD_ADD');
      assert.equal(actionOf(result.memberRule, 'smbc_family_x8'), 'WOULD_ADD');
      assert.equal(actionOf(result.memberRule, 'smbc_family_x9'), 'WOULD_ADD');
    }
    assert.deepEqual(masterValues(), before);
  });

  test('fp3 18: true で2形式が入り、三井住友系に member が足され、ほかの項目は元の版のまま（S5）', () => {
    seedLegacySmbc();
    const result = plain(gas.call('installPhase3Formats', [true]));
    assert.equal(actionOf(result.formats, 'aeon_x10'), 'INSTALLED');
    assert.equal(actionOf(result.formats, 'smbc_family_x6'), 'INSTALLED');
    // 手順2で入れた x6 は定義に member を持つので、そのまま ALREADY_SET。
    assert.equal(actionOf(result.memberRule, 'smbc_family_x6'), 'ALREADY_SET');
    assert.equal(actionOf(result.memberRule, 'smbc_family_x7'), 'ADDED');
    assert.equal(actionOf(result.memberRule, 'smbc_family_x8'), 'ADDED');
    assert.equal(actionOf(result.memberRule, 'smbc_family_x9'), 'ADDED');

    const x6 = plain(gas.call('loadFormatDefinitions', [{formatId: 'smbc_family_x6'}]))[0];
    assert.equal(x6.valid, true);
    assert.equal(x6.purposeColumn, null);
    assert.deepEqual(x6.exclusionRule.rules.map((rule) => rule.id), ['deposit', 'total', 'member']);
    const x10 = plain(gas.call('loadFormatDefinitions', [{formatId: 'aeon_x10'}]))[0];
    assert.equal(x10.purposeColumn, 'J');

    const versions = plain(gas.call('loadFormatDefinitions', [{formatId: 'smbc_family_x7'}]));
    const oldVersion = versions.filter((entry) => !entry.enabled)[0];
    const newVersion = versions.filter((entry) => entry.enabled)[0];
    assert.ok(oldVersion && newVersion);
    assert.equal(oldVersion.disabledReason, 'SUPERSEDED');
    assert.equal(newVersion.version, 2);
    assert.deepEqual(newVersion.exclusionRule.rules.map((rule) => rule.id),
      ['deposit', 'total', 'member']);
    assert.deepEqual(newVersion.answers, {q: '架空回答'});
    assert.equal(newVersion.amountFallbackColumn, 'F');
    assert.deepEqual(newVersion.cardNameRule, oldVersion.cardNameRule);
    assert.deepEqual(newVersion.billingRule, oldVersion.billingRule);
    assert.deepEqual(newVersion.columnProfile, oldVersion.columnProfile);
    assert.deepEqual(newVersion.exclusionRule.rules.slice(0, 2), oldVersion.exclusionRule.rules);
  });

  test('fp3 19: 2回目の true は書かず、全部 ALREADY_EXISTS・ALREADY_SET（S4）', () => {
    seedLegacySmbc();
    gas.call('installPhase3Formats', [true]);
    const before = masterValues();
    gas.stubs.resetRoundTrips();
    const second = plain(gas.call('installPhase3Formats', [true]));
    assert.equal(gas.stubs.roundTrips().rangeWrites, 0);
    assert.deepEqual(masterValues(), before);
    assert.equal(second.formats.length, 2);
    assert.ok(second.formats.every((entry) => entry.action === 'ALREADY_EXISTS'),
      JSON.stringify(second.formats));
    assert.equal(second.memberRule.length, 4);
    assert.ok(second.memberRule.every((entry) => entry.action === 'ALREADY_SET'),
      JSON.stringify(second.memberRule));
  });

  test('fp3 20: aeon_x10 が無効の版だけ残っていても入れ直さない', () => {
    newMaster();
    gas.call('installCardFormat', [Object.assign(fullSpec(annotated('aeon_x10')),
      {enabled: false})]);
    const before = masterValues();
    gas.stubs.resetRoundTrips();
    const result = plain(gas.call('installPhase3Formats', []));
    assert.equal(actionOf(result.formats, 'aeon_x10'), 'ALREADY_EXISTS');
    assert.equal(gas.stubs.roundTrips().rangeWrites, 0);
    assert.deepEqual(masterValues(), before);
  });

  test('fp3 21: 三井住友系の形式が1つも無くても例外にせず NOT_INSTALLED', () => {
    newMaster();
    const result = plain(gas.call('installPhase3Formats', []));
    assert.equal(actionOf(result.formats, 'aeon_x10'), 'WOULD_INSTALL');
    assert.equal(actionOf(result.formats, 'smbc_family_x6'), 'WOULD_INSTALL');
    assert.equal(result.memberRule.length, 4);
    assert.ok(result.memberRule.every((entry) => entry.action === 'NOT_INSTALLED'),
      JSON.stringify(result.memberRule));
  });

  test('fp3 22: コードに無い規則があっても、member を足した後も残る', () => {
    newMaster();
    const spec = legacySpec('smbc_family_x7');
    spec.exclusionRule.rules.push(
      {id: 'extra', target: 'row', match: 'contains', value: '架空'});
    gas.call('installCardFormat', [fullSpec(spec)]);
    const result = plain(gas.call('installPhase3Formats', [true]));
    assert.equal(actionOf(result.memberRule, 'smbc_family_x7'), 'ADDED');
    const current = plain(gas.call('loadFormatDefinitions',
      [{formatId: 'smbc_family_x7', enabled: true}]))[0];
    assert.deepEqual(current.exclusionRule.rules.map((rule) => rule.id),
      ['deposit', 'total', 'extra', 'member']);
  });

  // ---- §6 診断 -----------------------------------------------------------

  // 架空の UCS 形の 10 列（用途の列なし）＋表の外に文字を1つ置いた行。
  // 標本の5行より後ろなので、表の幅は 10 のまま。
  function diagPurchaseRows() {
    const rows = [[
      '支払方法コード', '支払方法', '利用日', '加盟店名称', '利用金額',
      '今回請求額', '備考', '区分', '摘要', 'メモ']];
    for (let index = 0; index < 5; index += 1) {
      rows.push(['01', '1回', 20251201 + index, '架空ストア', 1000 + index * 100,
        1000 + index * 100, '', '', '', '']);
    }
    rows.push(['', '', '', '', '架空金額メモ', '', '', '', '', '', '架空の外側']);
    return rows;
  }

  function toCsv(rows) {
    return rows.map((row) => row.map((cell) => String(cell)).join(',')).join('\n');
  }

  function diagItem(name, rows) {
    gas.stubs.reset();
    const fileId = 'fictional_diag_file';
    gas.stubs.createFile(fileId, {name: name, bytes: Buffer.from(toCsv(rows), 'utf8')});
    const defs = [defFromSpec(annotated('ucs_family'))];
    return plain(gas.call('diagExamineFile_', [gas.stubs.getFile(fileId), defs, {}]));
  }

  test('fp3 23: 「仕入れ専用」の予備で決まる表は診断も RESOLVED で purposeColumnAbsent を返す', () => {
    const item = diagItem('架空カード仕入れ専用_202601.csv', diagPurchaseRows());
    assert.equal(item.status, 'RESOLVED');
    assert.equal(item.formatId, 'ucs_family');
    assert.equal(item.purposeColumnAbsent, true);
    assert.equal(item.txCount, 5, JSON.stringify(item));
    assert.equal(item.purposeBlank, 5);
  });

  test('fp3 24: 「仕入れ専用」でない同じ表は今までどおり形式不明と nearest・shape', () => {
    const item = diagItem('架空カード_202601.csv', diagPurchaseRows());
    assert.equal(item.status, 'UNKNOWN_CARD_FORMAT');
    assert.equal('purposeColumnAbsent' in item, false);
    assert.ok(Array.isArray(item.nearest) && item.nearest.length > 0);
    assert.ok(Array.isArray(item.shape) && item.shape.length > 0);
    assert.equal(item.txCount, undefined);
  });

  // ---- §2 判定 ----------------------------------------------------------

  test('fp3 1: 明細1行＋合計行（日付が空・金額あり）でも、その形式に当たる', () => {
    const def = syntheticDef();
    const sheet = {name: '明細', rows: [
      ['架空見出し', '架空店名', '架空金額'],
      ['2025/12/01', '架空ストア', 1200],
      ['', '合計', 1200]
    ]};
    assert.equal(gas.call('matchesColumnProfile', [sheet, def]), true,
      '日付の無い合計行を分母に入れない');
  });

  test('fp3 2: 日付のある標本3行のうち2行が型で外れれば偽（日付の無い行を足しても真にしない）', () => {
    const def = syntheticDef({columnProfile: {minColumns: 3, maxColumns: 3, sampleRows: 10,
      columns: [
        {index: 0, type: 'date', required: true},
        {index: 1, type: 'text', required: true},
        {index: 2, type: 'number', required: true}]}});
    const sheet = {name: '明細', rows: [
      ['架空見出し', '架空店名', '架空金額'],
      ['2025/12/01', '架空ストア', 1200],
      ['架空日付', '架空ストア', 1200],
      ['2025/12/03', '', 1200],
      ['', '架空ストア', 1200],
      ['', '架空ストア', 1300],
      ['', '架空ストア', 1400]
    ]};
    assert.equal(gas.call('matchesColumnProfile', [sheet, def]), false,
      '日付の無い型の合う行を足しても、日付のある標本の過半数は変わらない');
  });

  test('fp3 3: 日付のある標本が0行なら、全部の標本で数える（今と同じ）', () => {
    // 日付を必須にしない形式（セゾン系のように日付の型を見ない形式）で、
    // 分母が標本全体に戻ることを見る。日付の無い行だけでも型は合う。
    const def = syntheticDef({columnProfile: {minColumns: 3, maxColumns: 3, sampleRows: 5,
      columns: [
        {index: 1, type: 'text', required: true},
        {index: 2, type: 'number', required: true}]}});
    const sheet = {name: '明細', rows: [
      ['架空見出し', '架空店名', '架空金額'],
      ['', '架空ストア', 1200],
      ['', '架空ストア', 1300],
      ['', '架空ストア', 1400]
    ]};
    assert.equal(gas.call('matchesColumnProfile', [sheet, def]), true);
  });

  test('fp3 4: 日付の無い標本が上限より右にセルを持てば偽（幅は全部の標本から）', () => {
    const def = syntheticDef();
    const sheet = {name: '明細', rows: [
      ['架空見出し', '架空店名', '架空金額'],
      ['2025/12/01', '架空ストア', 1200],
      ['', '合計', 1200, 'はみ出し']
    ]};
    assert.equal(gas.call('matchesColumnProfile', [sheet, def]), false,
      '日付の無い行を幅の計算から外すと上限を超える');
  });

  test('fp3 5: detectorDatedSamples_ は日付の列が無い形式で標本をそのまま返す', () => {
    const samples = [['', '架空ストア', 1200], ['2025/12/01', '架空ストア', 1300]];
    const result = plain(gas.call('detectorDatedSamples_',
      [samples, {dateColumn: '', dateAltColumn: ''}]));
    assert.deepEqual(result, plain(samples));
  });
};
