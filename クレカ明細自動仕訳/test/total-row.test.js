'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/**
 * 合計の行を取引にしない（`.tmp-spec_usage_word_fixes.md` 1.5 §9・§13.7 の
 * ttl 1〜6）。
 *
 * 値はすべて架空である。実在の顧客名・店名・明細の値は使わない。
 */
module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const blank = (n) => Array(n).fill('');
  const call = (name, args = []) => gas.call(name, args);
  const evaluate = (expression) => gas.evaluate(expression);
  const master = (name) => gas.stubs.getSpreadsheet('master').getSheetByName(name);
  const destSheet = (id = 'dest1') => gas.stubs.getSpreadsheet(id).getSheetByName('入力用シート');

  const MARK_HEADERS = ['取引先名', '印', '顧客ID', '有効', '登録日時', '登録者', 'メモ'];
  const FLAG_HEADERS = ['顧客ID', '少額特例を使えない', '更新日時', '更新者', 'メモ'];

  function format(overrides) {
    return Object.assign({
      formatId: 'ttl_fake_format', version: 1, parserKind: 'generic', status: 'active',
      enabled: true, valid: true, fileTypes: ['csv'], headerRow: 1, dataStartRow: 2,
      dateColumn: 'A', merchantColumn: 'B', amountColumn: 'C', purposeColumn: 'D',
      amountFallbackColumn: null, dateAltColumn: null, foreignCurrencyColumn: null,
      foreignAmountColumn: null, exchangeRateColumn: null, sectionBreakRule: null,
      exclusionRule: {excludeRowRanges: [{from: 1, to: 1}],
        excludeWhenDateAndAmountEmpty: true, rules: []},
      countTotalRule: {count: {source: 'none'}, total: {source: 'none'}, totalScope: 'all'},
      billingRule: {sources: [{id: 'fn', kind: 'fileName',
        pattern: '(20\\d{2})(0[1-9]|1[0-2])', groups: {year: 1, month: 2},
        yearDigits: 4, means: 'payment', offsetMonths: 1}]},
      cardNameRule: {sources: [{kind: 'folderName'}]}
    }, overrides || {});
  }

  function parse(rows, overrides) {
    return plain(call('parseFile', [{name: '架空明細', rows: rows}, format(overrides),
      {customerId: 'C001', fileId: 'ttl_file', fileNameOriginal: '架空カード202611.csv',
        fileRevision: '', regeneration: 0}]));
  }

  function exclusion(row, overrides) {
    return plain(call('applyExclusionRules', [row, 2, format(overrides)]));
  }

  // ---------------- ttl 1 ----------------

  test('ttl 1: 見出し・見出し行・明細 2 行・合計の行を rules: [] の形式で読むと取引は 2 件、合計の記録は _totalRow', () => {
    const rows = [
      ['利用日', '利用店名', '金額', '使用用途'],
      ['', '＊＊＊　通常払いご利用明細　＊＊＊', '', ''],
      ['2026/11/10', '架空店甲', 1000, '消耗品'],
      ['2026/11/11', '架空店乙', 2000, '消耗品'],
      ['', '＊＊＊　通常払いご利用合計', 3000, '']
    ];
    const parsed = parse(rows);
    assert.equal(parsed.txs.length, 2, JSON.stringify(parsed.txs));
    assert.deepEqual(parsed.txs.map((tx) => tx.sourceRow), [3, 4]);
    assert.deepEqual(parsed.excludedRows.filter((entry) => entry.ruleId === '_totalRow'),
      [{sourceRow: 5, ruleId: '_totalRow'}], JSON.stringify(parsed.excludedRows));
  });

  // ---------------- ttl 2 ----------------

  test('ttl 2: 区切りが 2 つ（通常払い・リボ払い）の表でも、合計の行だけが _totalRow で除外される', () => {
    const rows = [
      ['利用日', '利用店名', '金額', '使用用途'],
      ['', '＊＊＊　通常払いご利用明細　＊＊＊', '', ''],
      ['2026/11/10', '架空店甲', 1000, '消耗品'],
      ['', '＊＊＊　通常払いご利用合計', 1000, ''],
      ['', '＊＊＊　リボ払いご利用明細　＊＊＊', '', ''],
      ['2026/11/15', '架空店乙', 2000, '消耗品'],
      ['', '＊＊＊　リボ払いご利用合計', 2000, '']
    ];
    const parsed = parse(rows);
    assert.deepEqual(parsed.txs.map((tx) => tx.sourceRow), [3, 6]);
    assert.deepEqual(parsed.excludedRows.filter((entry) => entry.ruleId === '_totalRow'),
      [{sourceRow: 4, ruleId: '_totalRow'},
        {sourceRow: 7, ruleId: '_totalRow'}], JSON.stringify(parsed.excludedRows));
  });

  // ---------------- ttl 3 ----------------

  test('ttl 3: 合　計・小計・半角空白入り・合計額・【小計】・合計（税込）・ＥＴＣ利用合計も除外。日付がある行・読めない日付・店名が空・会員値引・用途の合計・合計で終わらない店名・会費や利子などの合計は残る', () => {
    const rows = [
      ['利用日', '利用店名', '金額', '使用用途'],
      ['', '合　計', 100, ''],
      ['', '小計', 200, ''],
      ['', ' 合 計 ', 300, ''],
      ['2026/11/10', '合計商品', 400, ''],
      ['不明', '合計', 500, ''],
      ['', '', 600, ''],
      ['', '会員値引（１回払い ￥５，４５６分）', -5456, ''],
      ['', '架空店', 700, '合計'],
      ['', 'ご利用合計額', 800, ''],
      ['', '【小計】', 900, ''],
      ['', '合計（税込）', 1000, ''],
      ['', 'ＥＴＣ利用合計', 1100, ''],
      ['', '東京小計器', 1200, ''],
      ['', '合計企画', 1300, ''],
      ['', '年会費合計', 1400, ''],
      ['', '会員値引合計', 1500, ''],
      ['', '分割払手数料合計', 1600, ''],
      ['', '金利合計', 1700, ''],
      ['', '遅延損害金合計', 1800, ''],
      ['', '払戻合計', 1900, ''],
      ['', '保険料合計', 2000, ''],
      ['', '分割払利子合計', 2100, ''],
      ['', '違約金合計', 2200, ''],
      ['', '取消合計', 2300, ''],
      ['', '返品合計', 2400, '']
    ];
    const parsed = parse(rows);
    assert.deepEqual(parsed.excludedRows.filter((entry) => entry.ruleId === '_totalRow'),
      [{sourceRow: 2, ruleId: '_totalRow'},
        {sourceRow: 3, ruleId: '_totalRow'},
        {sourceRow: 4, ruleId: '_totalRow'},
        {sourceRow: 10, ruleId: '_totalRow'},
        {sourceRow: 11, ruleId: '_totalRow'},
        {sourceRow: 12, ruleId: '_totalRow'},
        {sourceRow: 13, ruleId: '_totalRow'}], JSON.stringify(parsed.excludedRows));
    assert.deepEqual(parsed.txs.map((tx) => tx.sourceRow),
      [5, 6, 7, 8, 9, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26],
      JSON.stringify(parsed.txs));
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 5).merchantOriginal, '合計商品');
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 6).dateUnreadable, true);
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 9).purpose, '合計');
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 19).merchantOriginal, '金利合計');
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 22).merchantOriginal, '保険料合計');
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 23).merchantOriginal, '分割払利子合計');
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 24).merchantOriginal, '違約金合計');
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 25).merchantOriginal, '取消合計');
    assert.equal(parsed.txs.find((tx) => tx.sourceRow === 26).merchantOriginal, '返品合計');
  });

  // ---------------- ttl 4 ----------------

  test('ttl 4: excludeTotalRows: false なら残り、形式ごとの規則が先、exclusionRule が無ければ除外しない、用途に文字があっても除外', () => {
    const totalRow = ['', '＊＊＊　通常払いご利用合計', 3000, ''];
    const off = {exclusionRule: {excludeRowRanges: [{from: 1, to: 1}],
      excludeWhenDateAndAmountEmpty: true, rules: [], excludeTotalRows: false}};
    assert.equal(exclusion(totalRow, off).excluded, false);
    const parsedOff = parse([['利用日', '利用店名', '金額', '使用用途'],
      ['', '＊＊＊　通常払いご利用合計', 3000, '']], off);
    assert.equal(parsedOff.txs.length, 1, JSON.stringify(parsedOff.txs));

    const custom = {exclusionRule: {excludeRowRanges: [{from: 1, to: 1}],
      excludeWhenDateAndAmountEmpty: true,
      rules: [{id: 'custom_total', target: 'cell', column: 'B', match: 'contains',
        value: '合計'}]}};
    assert.deepEqual(exclusion(totalRow, custom),
      {excluded: true, ruleId: 'custom_total'}, '形式ごとの規則の ID のまま');

    const noRule = {exclusionRule: undefined};
    assert.deepEqual(exclusion(totalRow, noRule), {excluded: false, ruleId: null});

    assert.deepEqual(exclusion(['', '＊＊＊　通常払いご利用合計', 3000, '仕入']),
      {excluded: true, ruleId: '_totalRow'}, '用途の列に文字があっても合計の行は除外');
  });

  // ---------------- ttl 5: 取込の通し ----------------

  function priorityCell(word) {
    if (word.priority === undefined) return '';
    return word.priority === true ? true : (word.priority === false ? '' : word.priority);
  }

  function activeCell(word) {
    return word.active === undefined ? true : word.active;
  }

  function setupMaster() {
    gas.stubs.reset();
    gas.stubs.createSpreadsheet('master', {sheets: [{name: '仮', values: [['x']]}]});
    gas.stubs.setActiveSpreadsheet('master');
    call('setMasterSpreadsheetId', ['master']);
    call('provisionMasterSheets', []);
    gas.stubs.createSpreadsheet('txidx', {sheets: []});
    gas.stubs.createSpreadsheet('snap', {sheets: []});
    gas.evaluate(`
      SETTINGS.EXECUTION_TIMEOUT_SECONDS = 300;
      SETTINGS.SAFETY_MARGIN_SECONDS = 60;
      SETTINGS.TX_INDEX_SPREADSHEET_ID = 'txidx';
      SETTINGS.SNAPSHOT_SPREADSHEET_ID = 'snap';
      SETTINGS.SAMPLE_CORPUS_FOLDER_ID = 'corpus';
      SETTINGS.PARALLEL_WORK_FOLDER_ID = '';
      SETTINGS.FAULT_INJECTION = null;
    `);
    gas.stubs.setActiveUser('tester@example.com');
  }

  function addSeedAccounts() {
    const sheet = master('勘定科目一覧');
    plain(evaluate('ACCOUNT_SEED_ACCOUNTS_')).forEach((account) => {
      sheet.appendRow([account.code, account.name, account.category, true, '']);
    });
  }

  function addSeedWords() {
    const sheet = master('用途科目辞書');
    plain(evaluate('ACCOUNT_SEED_WORDS_')).forEach((word) => {
      sheet.appendRow([word.word, word.code, word.category, '',
        priorityCell(word), activeCell(word), '', '', '']);
    });
  }

  function formatRow() {
    const row = blank(37);
    Object.assign(row, {
      0: 'ttl_fake_format', 1: '架空形式', 2: 'active', 3: true, 4: '["csv"]',
      5: JSON.stringify({allOf: [{maxRow: 1,
        keywords: ['利用日', '利用店名', '金額', '使用用途'], minMatch: 4}]}),
      6: 1, 7: 2, 8: 'A', 9: 'B', 10: 'C', 11: 'D',
      14: JSON.stringify({excludeRowRanges: [{from: 1, to: 1}],
        excludeWhenDateAndAmountEmpty: true, rules: []}),
      16: JSON.stringify({sources: [{id: 'fn', kind: 'fileName',
        pattern: '(20\\d{2})(0[1-9]|1[0-2])', groups: {year: 1, month: 2},
        yearDigits: 4, means: 'payment', offsetMonths: 1}]}),
      17: 'generic', 18: 1, 19: 'tester@example.com', 21: '2026-01-01T00:00:00+09:00',
      29: 'NEW', 33: '2026-01-01T00:00:00+09:00'
    });
    return row;
  }

  function addDictionary(entries) {
    const sheet = master('共通取引先辞書');
    entries.forEach((entry, index) => {
      const merchant = Array.isArray(entry) ? entry[0] : entry;
      const partner = Array.isArray(entry) ? entry[1] : '架空取引先';
      const row = blank(18);
      Object.assign(row, {
        0: 'TTL_DICT_' + index, 1: merchant, 2: call('normalizeMerchant', [merchant]),
        3: partner, 4: 'exact_original', 5: 1, 9: true, 10: 'tester@example.com',
        12: '2026-01-01', 13: 1, 14: true, 15: false
      });
      sheet.appendRow(row);
    });
  }

  function addTaxTabs() {
    const spreadsheet = gas.stubs.getSpreadsheet('master');
    spreadsheet.insertSheet('取引先の税の印', {values: [MARK_HEADERS.slice()]});
    spreadsheet.insertSheet('顧客の税の設定', {values: [FLAG_HEADERS.slice()]});
  }

  function setupWorld() {
    setupMaster();
    const destinationId = 'dest1';
    const header = blank(15);
    Object.assign(header, {1: '利用日', 2: '相手科目コード', 3: '相手勘定科目',
      5: '取引先', 6: '相手税区分', 8: 'メモ', 10: '摘要', 11: '借方', 12: '貸方', 14: '取引ID'});
    const values = [blank(15), blank(15), header,
      Object.assign(blank(15), {0: '区切り'}), blank(15), blank(15)];
    values[4][16] = 852;
    values[4][17] = '消耗品費';
    gas.stubs.createSpreadsheet(destinationId, {sheets: [
      {name: '入力用シート', values: values, maxRows: 30, maxColumns: 30},
      {name: '取引先一覧', values: [['元店名', '取引先名']]}
    ]});
    gas.stubs.createFolder('parent', {fileIds: [destinationId]});
    gas.stubs.createFolder('folder1', {fileIds: []});
    master('カード形式マスター').appendRow(formatRow());
    addSeedAccounts();
    addSeedWords();
    addDictionary([['架空店', '架空取引先']]);
    const config = {
      customerId: 'C001', customerName: '架空顧客', sourceFolderId: 'folder1',
      destinationSpreadsheetId: destinationId, destinationSheetName: '入力用シート',
      partnerListSheetName: '取引先一覧', headerRow: 3, dataStartRow: 5,
      rowScanLastColumn: 15, customerCategory: 'CORPORATE',
      columns: {B: 2, C: 3, F: 6, G: 7, I: 9, K: 11, L: 12, M: 13, txId: 15},
      reviewers: 'tester@example.com', admins: 'tester@example.com',
      accountListRange: 'Q5:R12'
    };
    call('registerTestCustomer', [config]);
    addTaxTabs();
    const csv = [
      '利用日,利用店名,金額,使用用途',
      ',＊＊＊　通常払いご利用明細　＊＊＊,,',
      '2026/11/10,架空店,1000,消耗品',
      '2026/11/11,架空店,2000,消耗品',
      ',＊＊＊　通常払いご利用合計,3000,'
    ].join('\n');
    gas.stubs.createFile('fileTtl', {name: '架空カード202611.csv',
      bytes: Buffer.from(csv, 'utf8'), contentType: 'text/csv',
      lastUpdated: new Date(Date.now() - 3600000), createdTime: '2026-08-01T00:00:00Z'});
    gas.stubs.createFolder('folder1', {fileIds: ['fileTtl']});
  }

  test('ttl 5: 9.1 の CSV を取り込むと、転記は明細の行だけ、要確認 0、ファイルは要修正にならない', () => {
    setupWorld();
    const report = plain(call('runImport', [{}]));
    assert.equal(report.stoppedBy, null, JSON.stringify(report));
    const file = report.customers[0].files[0];
    assert.equal(file.outcome, 'WRITTEN', JSON.stringify(file));
    const txs = call('getTransactionsForFile_', ['fileTtl'])
      .sort((a, b) => a.sourceRow - b.sourceRow);
    assert.deepEqual(Array.from(txs, (tx) => tx.sourceRow), [3, 4]);
    assert.deepEqual(Array.from(txs, (tx) => tx.planned.m), [1000, 2000]);
    assert.equal(plain(call('openReviews', [{}])).length, 0, '要確認 0');
    assert.equal(destSheet().getRange(7, 2).getValue(), '', '合計の行は転記しない');
  });

  // ---------------- ttl 6: 画面の登録の道 ----------------

  test('ttl 6: formatDerivedSpec_ で作った形式で見本を読むと取引の件数に合計の行が入らず、formatExcludedReason は「合計の行」', () => {
    const sheet = {name: '架空明細', rows: [
      ['利用日', '店名', '金額', '用途'],
      ['2026/11/10', '架空店甲', 1000, '消耗品'],
      ['2026/11/11', '架空店乙', 2000, '消耗品'],
      ['', '＊＊＊　通常払いご利用合計', 3000, '']
    ]};
    const answers = {formatId: 'ttl_fake_format', formatName: '架空形式',
      headerRow: 1, dataStartRow: 2,
      columns: {date: 'A', merchant: 'B', amount: 'C', purpose: 'D'},
      acknowledgements: {customerSide: true, amountChoice: true}};
    const derived = plain(call('formatDerivedSpec_', [
      {customerId: 'C001', fileId: 'ttl6', fileName: '架空カード202611.csv',
        referenceFileId: null},
      {fileType: 'csv', sheets: [sheet]}, sheet, answers, null,
      {amountCandidates: []}, null]));
    const spec = derived.spec;
    assert.deepEqual(spec.exclusionRule.rules, [], '画面登録の形式は rules: []');
    const parsed = plain(call('parseFile', [sheet, spec,
      {customerId: 'C001', fileId: 'ttl6', fileNameOriginal: '架空カード202611.csv',
        fileRevision: '', regeneration: 0}]));
    assert.equal(parsed.txs.length, 2, JSON.stringify(parsed.txs));
    assert.deepEqual(parsed.txs.map((tx) => tx.amountBillingJpy), [1000, 2000]);
    assert.deepEqual(parsed.excludedRows.filter((entry) => entry.ruleId === '_totalRow'),
      [{sourceRow: 4, ruleId: '_totalRow'}], JSON.stringify(parsed.excludedRows));

    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    const script = /<script>([\s\S]*?)<\/script>/.exec(source)[1];
    const needle = "    el['customer-search'].addEventListener";
    const probe = "    globalThis.__reason = formatExcludedReason('_totalRow');\n    return;\n";
    const sandbox = {document: {getElementById() { return {}; }}};
    vm.runInNewContext(script.replace(needle, probe + needle), sandbox);
    assert.equal(sandbox.__reason, '合計の行');
  });
};
