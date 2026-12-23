'use strict';

/**
 * 用途の言葉から決める科目と税区分の直し（`.tmp-spec_usage_word_fixes.md` 1.0
 * §7 の uwf 1〜11）。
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

  const CUSTOMER = {customerId: 'C001', customerCategory: 'CORPORATE'};
  const INDIVIDUAL = {customerId: 'C001', customerCategory: 'INDIVIDUAL'};

  const SEED_ACCOUNTS = plain(evaluate('ACCOUNT_SEED_ACCOUNTS_'));
  const FULL_LIST = new Map(SEED_ACCOUNTS.map((account) => [account.code, account.name]));

  function priorityCell(word) {
    if (word.priority === undefined) return '';
    return word.priority === true ? true : (word.priority === false ? '' : word.priority);
  }

  function activeCell(word) {
    return word.active === undefined ? true : word.active;
  }

  /** 種の 2 つの表から、`resolveAccountCode_` に渡す材料を作る（純粋な関数）。 */
  function seedMasters(extraWords) {
    const accounts = plain(evaluate('ACCOUNT_SEED_ACCOUNTS_')).map((account) => [
      account.code, account.name, account.category, true, '']);
    const words = plain(evaluate('ACCOUNT_SEED_WORDS_')).map((word) => [
      word.word, word.code, word.category, '', priorityCell(word), true, '', '', '']);
    (extraWords || []).forEach((word) => {
      words.push([word.word, word.code, word.category || '共通', word.customerId || '',
        priorityCell(word), activeCell(word), '', '', '']);
    });
    return call('accountMastersFromValues_', [accounts, words]);
  }

  function resolveAccount(purpose, customer, masters, list) {
    return plain(call('resolveAccountCode_', [purpose, customer || CUSTOMER,
      masters || seedMasters(), list || FULL_LIST]));
  }

  function hasPriority(result) {
    return Object.prototype.hasOwnProperty.call(result, 'priority');
  }

  function decided(name) {
    return {status: 'DECIDED', name: name, reason: null};
  }

  function undecided(reason) {
    return {status: 'UNDECIDED', name: null, reason: reason};
  }

  function taxTables(markRows, flagRows) {
    return call('taxTablesFromValues_', [
      [MARK_HEADERS.slice()].concat(markRows || []),
      [FLAG_HEADERS.slice()].concat(flagRows || [])
    ]);
  }

  function taxInput(overrides) {
    return Object.assign({customer: {customerId: 'K9001'}, accountCode: 712,
      purpose: '仕入', date: '2026-11-01', amount: 3000, partnerName: '',
      cashback: false}, overrides || {});
  }

  function resolveTax(overrides, table) {
    const target = table === undefined ? taxTables() : table;
    return plain(call('resolveTaxCategory_', [taxInput(overrides), target]));
  }

  // ---------------- 取込の世界（uwf 10） ----------------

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

  function addAccounts(accounts) {
    const sheet = master('勘定科目一覧');
    accounts.forEach((account) => {
      const active = account.length > 3 ? account[3] : true;
      sheet.appendRow([account[0], account[1], account[2], active, '']);
    });
  }

  function addSeedAccounts() {
    addAccounts(plain(evaluate('ACCOUNT_SEED_ACCOUNTS_')).map((account) => [
      account.code, account.name, account.category, true, '']));
  }

  function addWords(words) {
    const sheet = master('用途科目辞書');
    words.forEach((word) => sheet.appendRow([word.word, word.code, word.category || '共通',
      word.customerId || '', priorityCell(word), activeCell(word), '', '', '']));
  }

  function addSeedWords() {
    addWords(plain(evaluate('ACCOUNT_SEED_WORDS_')));
  }

  function formatRow() {
    const row = blank(37);
    Object.assign(row, {
      0: 'uwf_fake_format', 1: '架空形式', 2: 'active', 3: true, 4: '["csv"]',
      5: JSON.stringify({allOf: [{maxRow: 1, keywords: ['利用日', '利用店名', '金額', '使用用途'], minMatch: 4}]}),
      6: 1, 7: 2, 8: 'A', 9: 'B', 10: 'C', 11: 'D',
      14: JSON.stringify({excludeRowRanges: [{from: 1, to: 1}], excludeWhenDateAndAmountEmpty: true, rules: []}),
      16: JSON.stringify({sources: [{id: 'fn', kind: 'fileName', pattern: '(20\\d{2})(0[1-9]|1[0-2])',
        groups: {year: 1, month: 2}, yearDigits: 4, means: 'payment', offsetMonths: 1}]}),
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
        0: 'UWF_DICT_' + index, 1: merchant, 2: call('normalizeMerchant', [merchant]),
        3: partner, 4: 'exact_original', 5: 1, 9: true, 10: 'tester@example.com',
        12: '2026-01-01', 13: 1, 14: true, 15: false
      });
      sheet.appendRow(row);
    });
  }

  function addTaxTabs(taxTabs) {
    if (!taxTabs) return;
    const spreadsheet = gas.stubs.getSpreadsheet('master');
    spreadsheet.insertSheet('取引先の税の印', {values: [
      MARK_HEADERS.slice()].concat(taxTabs.marks || [])});
    spreadsheet.insertSheet('顧客の税の設定', {values: [
      FLAG_HEADERS.slice()].concat(taxTabs.flags || [])});
  }

  function setupWorld(options = {}) {
    setupMaster();
    const destinationId = 'dest1';
    const header = blank(15);
    Object.assign(header, {1: '利用日', 2: '相手科目コード', 3: '相手勘定科目',
      5: '取引先', 6: '相手税区分', 8: 'メモ', 10: '摘要', 11: '借方', 12: '貸方', 14: '取引ID'});
    const values = [blank(15), blank(15), header, Object.assign(blank(15), {0: '区切り'}), blank(15)];
    const list = options.sheetEntries || [];
    list.forEach((entry, index) => {
      values[4 + index] = values[4 + index] || blank(15);
      const row = values[4 + index];
      row[16] = entry[0];
      row[17] = entry[1];
    });
    gas.stubs.createSpreadsheet(destinationId, {sheets: [
      {name: '入力用シート', values: values, maxRows: 30, maxColumns: 30},
      {name: '取引先一覧', values: [['元店名', '取引先名']]}
    ]});
    gas.stubs.createFolder('parent', {fileIds: [destinationId]});
    gas.stubs.createFolder('folder1', {fileIds: []});
    master('カード形式マスター').appendRow(formatRow());
    if (options.seedAccounts) addSeedAccounts();
    if (options.seedWords) addSeedWords();
    if (options.dictionary) addDictionary(options.dictionary);
    const config = {
      customerId: options.customerId || 'C001', customerName: '架空顧客',
      sourceFolderId: 'folder1', destinationSpreadsheetId: destinationId,
      destinationSheetName: '入力用シート', partnerListSheetName: '取引先一覧',
      headerRow: 3, dataStartRow: 5, rowScanLastColumn: 15,
      customerCategory: options.category || 'CORPORATE',
      columns: {B: 2, C: 3, F: 6, G: 7, I: 9, K: 11, L: 12, M: 13, txId: 15},
      reviewers: 'tester@example.com', admins: 'tester@example.com',
      accountListRange: options.listRange || 'Q5:R12'
    };
    if (options.category === 'INDIVIDUAL') config.fiscalYear = 2026;
    call('registerTestCustomer', [config]);
    const registered = call('getCustomerById', [config.customerId]);
    addTaxTabs(options.taxTabs);
    const fileIds = [];
    function addFile(fileId, rows, name = '架空カード202611.csv') {
      const csv = ['利用日,利用店名,金額,使用用途'].concat(rows).join('\n');
      gas.stubs.createFile(fileId, {name: name, bytes: Buffer.from(csv, 'utf8'),
        contentType: 'text/csv', lastUpdated: new Date(Date.now() - 3600000),
        createdTime: '2026-08-01T00:00:00Z'});
      fileIds.push(fileId);
      gas.stubs.createFolder('folder1', {fileIds: fileIds.slice()});
    }
    return {customer: registered, destinationId: destinationId, addFile: addFile};
  }

  function importReport(world) {
    const report = plain(call('runImport', [{}]));
    assert.equal(report.stoppedBy, null, JSON.stringify(report));
    return report;
  }

  function transactionsFor(fileId) {
    return call('getTransactionsForFile_', [fileId])
      .sort((a, b) => a.sourceRow - b.sourceRow);
  }

  function cell(row, column, id = 'dest1') {
    return destSheet(id).getRange(row, column).getValue();
  }

  // ---------------- uwf 1: §1 の 11 件 ----------------

  const TABLE_1 = [
    {label: '1 仕入れ　お菓子', purpose: '仕入れ　お菓子', code: 712, tax: '課対仕入8%（軽）'},
    {label: '2 仕入れのための高速代', purpose: '仕入れのための高速代', code: 842, tax: '課対仕入10%'},
    {label: '3 携帯電話契約に必要な事務手数料', purpose: '携帯電話契約に必要な事務手数料',
      code: 869, tax: '課対仕入10%'},
    {label: '4 カード年会費の消費税', purpose: 'カード年会費の消費税', code: 859, tax: '課対仕入10%'},
    {label: '5 大会参加に必要なカード代', purpose: '大会参加に必要なカード代', code: 869,
      tax: '課対仕入10%'},
    {label: '6 オンランサロン代', purpose: 'オンランサロン代', code: 864, tax: '課対仕入10%'},
    {label: '7 コワーキングスペース代', purpose: 'コワーキングスペース代', code: 846,
      tax: '課対仕入10%'},
    {label: '8 大会参加費', purpose: '大会参加費', code: 869, tax: '課対仕入10%'},
    {label: '9 発送代', purpose: '発送代', code: 854, tax: '課対仕入10%'},
    {label: '10 買取屋さんへの発送代', purpose: '買取屋さんへの発送代', code: 854,
      tax: '課対仕入10%'},
    {label: '11 買取屋さんに提出する住民票', purpose: '買取屋さんに提出する住民票', code: 853,
      tax: '非課仕入'}
  ];

  test('uwf 1: 本物の種で §1 の 11 件の科目と税区分（個人・法人）', () => {
    const masters = seedMasters();
    const table = taxTables();
    [INDIVIDUAL, CUSTOMER].forEach((customer) => {
      TABLE_1.forEach((item) => {
        const account = resolveAccount(item.purpose, customer, masters, FULL_LIST);
        assert.equal(account.status, 'MATCHED',
          customer.customerCategory + ' ' + item.label + ' ' + JSON.stringify(account));
        assert.equal(account.code, item.code, customer.customerCategory + ' ' + item.label);
        assert.equal(hasPriority(account), false, '用件の言い方に priority を付けない ' + item.label);
        const tax = resolveTax({accountCode: account.code, purpose: item.purpose,
          customer: {customerId: 'K9001'}, partnerName: ''}, table);
        assert.deepEqual(tax, decided(item.tax),
          customer.customerCategory + ' ' + item.label);
      });
    });
  });

  // ---------------- uwf 2: 用件の言い方すべて ----------------

  test('uwf 2: 言い方の全部に「仕入れのための」「携帯の」を前に付けても、その言い方の科目', () => {
    const expected = {};
    ['高速代', '高速料金', '高速道路', '有料道路', 'ETC代', 'ETC料金',
      '駐車代', '駐車料', '駐車場代', 'パーキング代', 'タクシー代', '電車代', '新幹線代',
      '航空券', '交通費', '宿泊費', '宿泊代', 'ホテル代']
      .forEach((phrase) => { expected[phrase] = 842; });
    expected['ガソリン代'] = 851;
    expected['事務手数料'] = 869;
    ['発送代', '発送費', '発送料'].forEach((phrase) => { expected[phrase] = 854; });
    const phrases = plain(evaluate('ACCOUNT_STRONG_PHRASES_'));
    assert.equal(phrases.length, 23);
    const masters = seedMasters();
    phrases.forEach((phrase) => {
      assert.ok(Object.prototype.hasOwnProperty.call(expected, phrase), '言い方の期待値 ' + phrase);
      ['仕入れのための', '携帯の'].forEach((prefix) => {
        const purpose = prefix + phrase;
        const result = resolveAccount(purpose, CUSTOMER, masters, FULL_LIST);
        assert.equal(result.status, 'MATCHED', purpose + ' ' + JSON.stringify(result));
        assert.equal(result.code, expected[phrase], purpose);
        assert.equal(hasPriority(result), false, purpose);
      });
    });
  });

  // ---------------- uwf 3: 変わらないもの ----------------

  test('uwf 3: 変わらないもの（仕入れの付いた言い方・発送用梱包材・振込手数料・携帯代・美容サロン代・印紙）', () => {
    const masters = seedMasters();
    ['仕入れ　送料', '仕入れ　スマホ', '仕入れ　書籍', '仕入れ　高速充電器',
      '大会用カード仕入れ'].forEach((purpose) => {
      const result = resolveAccount(purpose, CUSTOMER, masters, FULL_LIST);
      assert.equal(result.status, 'MATCHED', purpose + ' ' + JSON.stringify(result));
      assert.equal(result.code, 712, purpose);
    });
    const packing = resolveAccount('発送用梱包材', CUSTOMER, masters, FULL_LIST);
    assert.equal(packing.status, 'MATCHED');
    assert.equal(packing.code, 852, '発送用梱包材');
    const transfer = resolveAccount('振込手数料', CUSTOMER, masters, FULL_LIST);
    assert.equal(transfer.status, 'MATCHED');
    assert.equal(transfer.code, 858, '振込手数料');
    const mobile = resolveAccount('携帯代', CUSTOMER, masters, FULL_LIST);
    assert.equal(mobile.status, 'MATCHED');
    assert.equal(mobile.code, 843, '携帯代');
    const salon = resolveAccount('美容サロン代', CUSTOMER, masters, FULL_LIST);
    assert.equal(salon.status, 'NO_MATCH', JSON.stringify(salon));
    const stamp = resolveAccount('印紙', CUSTOMER, masters, FULL_LIST);
    assert.equal(stamp.status, 'MATCHED');
    assert.equal(stamp.code, 853, '印紙');
    assert.deepEqual(
      resolveTax({accountCode: stamp.code, purpose: '印紙'}, taxTables()), decided('対象外'),
      '印紙は対象外');
  });

  // ---------------- uwf 4: 込・行の除外 ----------------

  test('uwf 4: 「仕入れ　発送代込」＝712、「仕入れ　発送代行」＝712', () => {
    const masters = seedMasters();
    ['仕入れ　発送代込', '仕入れ　発送代行'].forEach((purpose) => {
      const result = resolveAccount(purpose, CUSTOMER, masters, FULL_LIST);
      assert.equal(result.status, 'MATCHED', purpose + ' ' + JSON.stringify(result));
      assert.equal(result.code, 712, purpose);
    });
  });

  // ---------------- uwf 5: 優先 ----------------

  test('uwf 5: 優先の言葉は 294／362 で priority: true、金券　仕入は 712', () => {
    const masters = seedMasters();
    ['私用　高速代', '私用　事務手数料', '住民税'].forEach((purpose) => {
      const individual = resolveAccount(purpose, INDIVIDUAL, masters, FULL_LIST);
      assert.equal(individual.status, 'MATCHED', purpose);
      assert.equal(individual.code, 294, '個人 ' + purpose);
      assert.equal(individual.priority, true, '個人 ' + purpose);
      const corporate = resolveAccount(purpose, CUSTOMER, masters, FULL_LIST);
      assert.equal(corporate.status, 'MATCHED', purpose);
      assert.equal(corporate.code, 362, '法人 ' + purpose);
      assert.equal(corporate.priority, true, '法人 ' + purpose);
    });
    [INDIVIDUAL, CUSTOMER].forEach((customer) => {
      const yielded = resolveAccount('金券　仕入', customer, masters, FULL_LIST);
      assert.equal(yielded.status, 'MATCHED');
      assert.equal(yielded.code, 712, customer.customerCategory);
      assert.equal(hasPriority(yielded), false, customer.customerCategory);
    });
  });

  // ---------------- uwf 6: 顧客別 ----------------

  test('uwf 6: 顧客別の行が勝ち、別の顧客には効かない', () => {
    const c777 = {customerId: 'C777', customerCategory: 'CORPORATE'};
    const c778 = {customerId: 'C778', customerCategory: 'CORPORATE'};
    const withHighway = seedMasters([
      {word: '高速', code: 851, category: '共通', customerId: 'C777'}]);
    const overridden = resolveAccount('仕入れのための高速代', c777, withHighway, FULL_LIST);
    assert.equal(overridden.status, 'MATCHED', JSON.stringify(overridden));
    assert.equal(overridden.code, 851, '顧客別の高速が用件の区間に入る');
    assert.equal(hasPriority(overridden), false);
    const other = resolveAccount('仕入れのための高速代', c778, withHighway, FULL_LIST);
    assert.equal(other.status, 'MATCHED');
    assert.equal(other.code, 842, '別の顧客には効かない');

    const withPurchase = seedMasters([
      {word: '仕入', code: 869, category: '共通', customerId: 'C777'}]);
    const kept = resolveAccount('仕入れのための高速代', c777, withPurchase, FULL_LIST);
    assert.equal(kept.status, 'MATCHED', JSON.stringify(kept));
    assert.equal(kept.code, 869, '顧客別の仕入の行が区間の外なら、その行の科目');
    assert.equal(hasPriority(kept), false);
    const otherPurchase = resolveAccount('仕入れのための高速代', c778, withPurchase, FULL_LIST);
    assert.equal(otherPurchase.status, 'MATCHED');
    assert.equal(otherPurchase.code, 842, '別の顧客には効かない');
  });

  // ---------------- uwf 7: 誤りの行・同点・hits を書き換えない ----------------

  test('uwf 7: 誤りの行は INVALID_ENTRY、同点は AMBIGUOUS、hits を書き換えない', () => {
    const masters = seedMasters([
      {word: '高速', code: 842, category: '共通', priority: 'maybe'}]);
    const invalid = resolveAccount('仕入れのための高速代', CUSTOMER, masters, FULL_LIST);
    assert.equal(invalid.status, 'INVALID_ENTRY', JSON.stringify(invalid));
    assert.equal(invalid.code, null);

    const ambiguousMasters = seedMasters([
      {word: '高速代', code: 851, category: '共通', priority: false},
      {word: '高速代', code: 869, category: '共通', priority: false}]);
    const ambiguous = resolveAccount('仕入れのための高速代', CUSTOMER,
      ambiguousMasters, FULL_LIST);
    assert.equal(ambiguous.status, 'AMBIGUOUS', JSON.stringify(ambiguous));
    assert.equal(ambiguous.code, null);

    // accountStrongHits_ は元の hits を書き換えない（純粋な関数）。
    const hits = [
      {row: {key: '高速', priority: false, code: 842}, position: 0},
      {row: {key: '仕入', priority: false, code: 712}, position: 0},
      {row: {key: '高速', priority: true, code: 294}, position: 7},
      {row: {key: '送料', priority: false, code: 854}, position: 2}
    ];
    const before = plain(hits);
    const key = call('usageWordKey_', ['仕入れのための高速代']);
    const strong = plain(call('accountStrongHits_', [key, hits]));
    assert.deepEqual(plain(hits), before, 'hits の行も配列も書き換えない');
    assert.equal(strong.length, 1, JSON.stringify(strong));
    assert.equal(strong[0].row.code, 842, '優先の行は選ばない');
    assert.equal(strong[0].row.key, '高速');
    assert.equal(strong[0].position, key.indexOf('高速'), '区間の中の位置');

    // 同じ言い方が 2 回出たら一番前、込・行が直後の区間は使わない。
    const doubled = plain(call('accountStrongHits_', [
      call('usageWordKey_', ['高速代 と 高速代']),
      [{row: {key: '高速', priority: false, code: 842}, position: 0}]]));
    assert.equal(doubled.length, 1);
    assert.equal(doubled[0].position, 0);
    [['発送代込', '発送代'], ['発送代行', '発送代']].forEach(([purpose, word]) => {
      const ignored = plain(call('accountStrongHits_', [
        call('usageWordKey_', [purpose]),
        [{row: {key: word, priority: false, code: 854}, position: 0}]]));
      assert.deepEqual(ignored, [], purpose);
    });
  });

  // ---------------- uwf 8: 税（軽減・期間・サービス・経過措置） ----------------

  test('uwf 8: お菓子は 8%（軽）、2027-04-01 は RATE_PERIOD_MISSING、ビールは FOOD_AMBIGUOUS、854 は 10%、フリマの 12,000 円は経過措置の 8%', () => {
    const table = taxTables([['架空フリマ', 'フリマ', '', '', '', '', '']], []);
    ['お菓子', '駄菓子', '和菓子', '洋菓子', '菓子折り'].forEach((purpose) => {
      assert.deepEqual(resolveTax({purpose: purpose}, table), decided('課対仕入8%（軽）'),
        purpose);
    });
    assert.deepEqual(resolveTax({purpose: 'お菓子', date: '2027-04-01'}, table),
      undecided('RATE_PERIOD_MISSING'));
    assert.deepEqual(resolveTax({purpose: 'お菓子　ビール'}, table),
      undecided('FOOD_AMBIGUOUS'));
    assert.deepEqual(resolveTax({accountCode: 854, purpose: 'お菓子の発送代'}, table),
      decided('課対仕入10%'), 'サービスの科目は軽減にしない');
    assert.deepEqual(resolveTax({accountCode: 712, purpose: '仕入 お菓子',
      partnerName: '架空フリマ', amount: 12000, date: '2026-11-01'}, table),
    decided('課対仕入（控70）8%（軽）'), 'フリマの印と 12,000 円の菓子');
  });

  // ---------------- uwf 9: 税（年会費・証明書） ----------------

  test('uwf 9: 年会費の消費税は 10%、分割・消費税は決めない、証明書 7 つは非課仕入、印紙は対象外、853 でない住民票は今の決まり', () => {
    const table = taxTables([['架空フリマ', 'フリマ', '', '', '', '', '']], []);
    assert.deepEqual(resolveTax({accountCode: 859, purpose: '年会費の消費税', amount: 110}, table),
      decided('課対仕入10%'));
    assert.deepEqual(resolveTax({accountCode: 859, purpose: '年会費の消費税　分割'}, table),
      undecided('UNDECIDED_WORD'));
    assert.deepEqual(resolveTax({accountCode: 712, purpose: '仕入の消費税'}, table),
      undecided('UNDECIDED_WORD'));

    ['住民票', '印鑑証明', '印鑑登録証明', '戸籍', '納税証明', '課税証明', '所得証明']
      .forEach((purpose) => {
        assert.deepEqual(resolveTax({accountCode: 853, purpose: purpose, date: '',
          amount: 'x', partnerName: '架空フリマ'}, table), decided('非課仕入'), purpose);
      });
    assert.deepEqual(resolveTax({accountCode: 853, purpose: '印紙'}, table),
      decided('対象外'));

    // 853 でない行は、今の科目の決まりのまま（住民票でも非課仕入にしない）。
    assert.deepEqual(resolveTax({accountCode: 852, purpose: '住民票'}, table),
      decided('課対仕入10%'));
    assert.deepEqual(resolveTax({accountCode: 294, purpose: '住民票'}, table),
      decided('対象外'));
  });

  // ---------------- uwf 10: 取込の通し ----------------

  test('uwf 10: 11 件の CSV を取り込み、C と G が §1 のとおり書かれ、取引先は今どおり照合される', () => {
    const accountNames = {
      712: '仕入高', 842: '旅費交通費', 869: '雑費', 859: '諸会費',
      864: '研修費', 846: '賃借料', 854: '荷造運賃', 853: '租税公課'
    };
    const sheetEntries = Object.keys(accountNames).map((code) => [
      Number(code), accountNames[code]]);
    const world = setupWorld({
      category: 'CORPORATE', seedAccounts: true, seedWords: true,
      sheetEntries: sheetEntries,
      dictionary: [['架空店', '架空取引先']],
      taxTabs: {marks: [], flags: []}
    });
    world.addFile('fileA', TABLE_1.map((item, index) =>
      '2026/11/' + String(10 + index).padStart(2, '0') + ',架空店,' +
      (1000 + index) + ',' + item.purpose));
    const report = importReport(world);
    const file = report.customers[0].files[0];
    assert.equal(file.outcome, 'WRITTEN', JSON.stringify(file));
    assert.equal(file.accountCode, undefined, '全部の行の科目が決まり、知らせは出ない');
    const txs = transactionsFor('fileA');
    assert.equal(txs.length, TABLE_1.length);
    TABLE_1.forEach((item, index) => {
      const row = 5 + index;
      assert.equal(cell(row, 3), item.code, item.label);
      assert.equal(cell(row, 7), item.tax, item.label);
      assert.equal(cell(row, 6), '架空取引先', item.label);
      assert.equal(txs[index].partnerResolutionStatus, 'RESOLVED_WITH_PARTNER', item.label);
    });
  });

  // ---------------- uwf 11: 種の表 ----------------

  test('uwf 11: 足した 19 行が共通・優先なし、鍵とコードと対象の組に重なりなし、4 つの一覧が凍結', () => {
    const seed = plain(evaluate('ACCOUNT_SEED_WORDS_'));
    assert.equal(seed.length, 118);
    const packing = seed.findIndex((row) => row.word === '梱包');
    assert.equal(packing, 66, '梱包の位置');
    const added = [
      ['事務手数料', 869], ['大会参加', 869], ['大会に必要', 869], ['大会費', 869],
      ['大会エントリー', 869], ['オンラインサロン', 864], ['オンランサロン', 864],
      ['コワーキング', 846], ['コーワーキング', 846], ['発送代', 854], ['発送費', 854],
      ['発送料', 854], ['住民票', 853], ['印鑑証明', 853], ['印鑑登録証明', 853],
      ['戸籍', 853], ['納税証明', 853], ['課税証明', 853], ['所得証明', 853]
    ];
    assert.equal(added.length, 19);
    const addedRows = seed.slice(packing + 1, packing + 1 + 19).map((row) => [
      row.word, row.code, row.category, row.priority]);
    assert.deepEqual(addedRows, added.map(([word, code]) => [word, code, '共通', false]));

    const keys = new Set();
    const triples = new Set();
    seed.forEach((row) => {
      const key = call('usageWordKey_', [row.word]);
      const pair = key + '|' + row.category;
      assert.equal(keys.has(pair), false, '鍵と対象の重なり ' + row.word);
      keys.add(pair);
      const triple = key + '|' + row.code + '|' + row.category;
      assert.equal(triples.has(triple), false, '鍵とコードと対象の重なり ' + row.word);
      triples.add(triple);
    });

    assert.deepEqual(plain(evaluate('ACCOUNT_STRONG_PHRASES_')), [
      '高速代', '高速料金', '高速道路', '有料道路', 'ETC代', 'ETC料金',
      '駐車代', '駐車料', '駐車場代', 'パーキング代', 'タクシー代', '電車代', '新幹線代',
      '航空券', '交通費', '宿泊費', '宿泊代', 'ホテル代', 'ガソリン代',
      '事務手数料', '発送代', '発送費', '発送料'
    ]);
    assert.deepEqual(plain(evaluate('TAX_STANDARD_ONLY_CODES_')),
      [841, 842, 843, 846, 848, 849, 851, 854, 857, 858, 863, 864, 866]);
    assert.deepEqual(plain(evaluate('TAX_ANNUAL_FEE_WORDS_')), ['年会費']);
    assert.deepEqual(plain(evaluate('TAX_NON_TAXABLE_WORDS_')),
      ['住民票', '印鑑証明', '印鑑登録証明', '戸籍', '納税証明', '課税証明', '所得証明']);

    ['ACCOUNT_SEED_WORDS_', 'ACCOUNT_STRONG_PHRASES_', 'TAX_STANDARD_ONLY_CODES_',
      'TAX_ANNUAL_FEE_WORDS_', 'TAX_NON_TAXABLE_WORDS_', 'TAX_REDUCED_WORDS_']
      .forEach((name) => {
        assert.equal(Object.isFrozen(evaluate(name)), true, name + ' は凍結');
      });
  });
};
