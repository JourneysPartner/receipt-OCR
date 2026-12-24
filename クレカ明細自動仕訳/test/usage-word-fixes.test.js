'use strict';

/**
 * 用途の言葉から決める科目と税区分の直し（`.tmp-spec_usage_word_fixes.md` 1.5
 * §13・§7〜§13.9 の uwf 1〜20）。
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

  test('uwf 2: 言い方の全部に「仕入れのための」「携帯の」を前に付けても、その言い方の科目（1.2 §4.2）', () => {
    const expected842 = [
      '高速代', '高速費', '高速料', '高速利用料', '高速道路', '有料道路', 'ETC代', 'ETC料', 'ETC利用',
      '駐車代', '駐車料', '駐車場', 'パーキング', 'タクシー', '電車代', '電車賃', '新幹線代', '新幹線料',
      '航空券', '交通費', '宿泊', 'ホテル代'
    ];
    const expected = {};
    expected842.forEach((phrase) => { expected[phrase] = 842; });
    ['ガソリン代', 'ガソリン料', '給油'].forEach((phrase) => { expected[phrase] = 851; });
    expected['事務手数料'] = 869;
    expected['出張費'] = 842;
    const phrases = plain(evaluate('ACCOUNT_STRONG_PHRASES_'));
    assert.equal(phrases.length, 27);
    const masters = seedMasters();
    const show = (result) => result.status + '/' + result.code;
    phrases.forEach((phrase) => {
      assert.ok(Object.prototype.hasOwnProperty.call(expected, phrase), '言い方の期待値 ' + phrase);
      ['仕入れのための', '携帯の'].forEach((prefix) => {
        const purpose = prefix + phrase;
        const result = resolveAccount(purpose, CUSTOMER, masters, FULL_LIST);
        // 出張費は仕入の言葉と一緒のときだけ言い方に使う（仕様 1.5 §13.2）。
        const wantCode = phrase === '出張費' && prefix === '携帯の' ? 843 : expected[phrase];
        assert.equal(result.status, 'MATCHED', purpose + ' ' + JSON.stringify(result));
        assert.equal(result.code, wantCode, purpose + ' -> ' + show(result));
        assert.equal(hasPriority(result), false, purpose);
      });
      // 込・含む・別途が直後にあると、言い方を使わない（712・843 のまま）。
      ['込み', '（含む）', '別途'].forEach((suffix) => {
        const purchase = resolveAccount('仕入れのための' + phrase + suffix, CUSTOMER,
          masters, FULL_LIST);
        assert.equal(purchase.status, 'MATCHED', phrase + suffix + ' ' + JSON.stringify(purchase));
        assert.equal(purchase.code, 712, '仕入れのための' + phrase + suffix + ' -> ' + show(purchase));
        const phone = resolveAccount('携帯の' + phrase + suffix, CUSTOMER, masters, FULL_LIST);
        assert.equal(phone.status, 'MATCHED', phrase + suffix + ' ' + JSON.stringify(phone));
        assert.equal(phone.code, 843, '携帯の' + phrase + suffix + ' -> ' + show(phone));
      });
      // ・と が直前にあると、1 回の支払いに 2 つの用件（言い方を使わない）。
      ['・', 'と'].forEach((separator) => {
        const purchase = resolveAccount('仕入れのための' + separator + phrase, CUSTOMER,
          masters, FULL_LIST);
        assert.equal(purchase.status, 'MATCHED', separator + phrase + ' ' + JSON.stringify(purchase));
        assert.equal(purchase.code, 712,
          '仕入れのための' + separator + phrase + ' -> ' + show(purchase));
        const phone = resolveAccount('携帯の' + separator + phrase, CUSTOMER, masters, FULL_LIST);
        assert.equal(phone.status, 'MATCHED', separator + phrase + ' ' + JSON.stringify(phone));
        assert.equal(phone.code, 843, '携帯の' + separator + phrase + ' -> ' + show(phone));
      });
    });
  });

  // ---------------- uwf 3: 変わらないもの ----------------

  test('uwf 3: 変わらないもの（仕入れの付いた言い方・発送用梱包材・振込手数料・携帯代・美容サロン代・印紙）', () => {
    const masters = seedMasters();
    ['仕入れ　送料', '仕入れ　スマホ', '仕入れ　書籍', '仕入れ　高速充電器',
      '大会用カード仕入れ', '商品代　高速代', '材料費　高速代'].forEach((purpose) => {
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
    const internet = resolveAccount('インターネット　高速代', CUSTOMER, masters, FULL_LIST);
    assert.equal(internet.status, 'MATCHED', JSON.stringify(internet));
    assert.equal(internet.code, 843, '文脈の言葉でない 843 の行にも言いは勝たない');
    const salon = resolveAccount('美容サロン代', CUSTOMER, masters, FULL_LIST);
    assert.equal(salon.status, 'NO_MATCH', JSON.stringify(salon));
    const stamp = resolveAccount('印紙', CUSTOMER, masters, FULL_LIST);
    assert.equal(stamp.status, 'MATCHED');
    assert.equal(stamp.code, 853, '印紙');
    assert.deepEqual(
      resolveTax({accountCode: stamp.code, purpose: '印紙'}, taxTables()), decided('対象外'),
      '印紙は対象外');
  });

  // ---------------- uwf 4: §4.4 の答えの見本 ----------------

  test('uwf 4: §4.4 の表の全部（個人・法人）、税区分のある行は税区分も（1.2）', () => {
    const TABLE_4_4 = [
      // 直った
      {purpose: '仕入れのための高速代', code: 842},
      {purpose: '仕入れのための高速代　行き', code: 842},
      {purpose: '仕入れのための高速代　帰り', code: 842},
      {purpose: '仕入れのための高速代（税込）', code: 842},
      {purpose: '仕入れの駐車場', code: 842},
      {purpose: '仕入れの電車賃', code: 842},
      {purpose: '仕入れの宿泊料', code: 842},
      {purpose: '仕入れのETC利用料', code: 842},
      {purpose: '仕入れの給油', code: 851},
      {purpose: '仕入れのためのガソリン料金', code: 851},
      {purpose: '携帯電話契約に必要な事務手数料', code: 869},
      {purpose: 'スマホ契約事務手数料', code: 869},
      // 同じ
      {purpose: '仕入れ（発送代含む）', code: 712},
      {purpose: '仕入れ　発送代込', code: 712},
      {purpose: '仕入れ　発送料金込み', code: 712},
      {purpose: '仕入れ・発送代', code: 712},
      {purpose: '商品代と発送代', code: 712},
      {purpose: '仕入れ商品の発送代', code: 712},
      {purpose: '仕入れ（交通費込）', code: 712},
      {purpose: '仕入れ　交通費別途', code: 712},
      {purpose: '仕入れと交通費', code: 712},
      {purpose: '仕入れ　駐車場代込み', code: 712},
      {purpose: '仕入れ（宿泊費含む）', code: 712},
      {purpose: '携帯代（事務手数料含む）', code: 843},
      {purpose: '携帯代・事務手数料', code: 843},
      {purpose: '接待　タクシー代', code: 844},
      {purpose: '会食　駐車場代', code: 844},
      {purpose: '家賃・駐車場代', code: 866},
      {purpose: '利息・事務手数料', code: 921},
      {purpose: '印紙　事務手数料', code: 853, tax: '対象外'},
      {purpose: 'セミナー交通費', code: 864},
      {purpose: '備品etc代', code: 852},
      {purpose: '大会参加　新幹線', code: 842},
      {purpose: '大会参加のためのホテル', code: 842},
      {purpose: '大会に必要なカードの仕入れ', code: 712},
      {purpose: '大会参加者用景品　仕入れ', code: 712},
      {purpose: '大会参加者への手土産', code: 844},
      {purpose: '住民票取得のための駐車場', code: 842},
      {purpose: '戸籍取得のためのタクシー', code: 842},
      {purpose: '住民票　郵送　送料', code: 854},
      {purpose: '住民票の発行手数料', code: 853, tax: '非課仕入'},
      {purpose: '住民票の事務手数料', code: 853, tax: '非課仕入'},
      {purpose: '事務手数料（住民票）', code: 853, tax: '非課仕入'},
      {purpose: '住民票取得代行手数料', code: 858},
      {purpose: '大会参加費', code: 869},
      {purpose: '大会参加手数料', code: 869}
    ];
    const masters = seedMasters();
    const table = taxTables();
    [INDIVIDUAL, CUSTOMER].forEach((customer) => {
      TABLE_4_4.forEach((item) => {
        const label = customer.customerCategory + ' ' + item.purpose;
        const result = resolveAccount(item.purpose, customer, masters, FULL_LIST);
        assert.equal(result.status, 'MATCHED', label + ' ' + JSON.stringify(result));
        assert.equal(result.code, item.code, label);
        assert.equal(hasPriority(result), false, label);
        if (item.tax) {
          const tax = resolveTax({accountCode: item.code, purpose: item.purpose,
            customer: {customerId: 'K9001'}, partnerName: '', amount: 1000}, table);
          assert.deepEqual(tax, decided(item.tax), label);
        }
      });
    });
  });

  // ---------------- uwf 5: 優先 ----------------

  test('uwf 5: 優先の言葉は 294／362 で priority: true、金券　仕入は 712', () => {
    const masters = seedMasters();
    ['私用　高速代', '私用　事務手数料', '住民税', '仕入れ　私用　高速代',
      '仕入れ　私用　事務手数料', '携帯　私用　事務手数料'].forEach((purpose) => {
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
      ['金券　仕入', '金券　仕入　高速代'].forEach((purpose) => {
        const yielded = resolveAccount(purpose, customer, masters, FULL_LIST);
        assert.equal(yielded.status, 'MATCHED', purpose);
        assert.equal(yielded.code, 712, customer.customerCategory + ' ' + purpose);
        assert.equal(hasPriority(yielded), false, customer.customerCategory + ' ' + purpose);
      });
    });
  });

  // ---------------- uwf 6: 顧客別 ----------------

  test('uwf 6: 顧客別の行が勝ち、別の顧客には効かない（1.2 の手で足した行も）', () => {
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

    // 顧客別の行が用件の言い方の外に当たっているときは、共通の言い方で上書きしない。
    const withBook = seedMasters([
      {word: '書籍', code: 861, category: '共通', customerId: 'C777'}]);
    const guarded = resolveAccount('仕入れのための高速代　書籍', c777, withBook, FULL_LIST);
    assert.equal(guarded.status, 'MATCHED', JSON.stringify(guarded));
    assert.equal(guarded.code, 712, '顧客別の書籍が区間の外なら共通の高速代で上書きしない');
    const otherBook = resolveAccount('仕入れのための高速代　書籍', c778, withBook, FULL_LIST);
    assert.equal(otherBook.status, 'MATCHED', JSON.stringify(otherBook));
    assert.equal(otherBook.code, 842, '別の顧客には顧客別の書籍が無い');

    // 顧客別の「交通費」→842 と「セミナー交通費」→864 なら、長い方が勝つ。
    const withSeminar = seedMasters([
      {word: '交通費', code: 842, category: '共通', customerId: 'C777'},
      {word: 'セミナー交通費', code: 864, category: '共通', customerId: 'C777'}]);
    const seminar = resolveAccount('セミナー交通費', c777, withSeminar, FULL_LIST);
    assert.equal(seminar.status, 'MATCHED', JSON.stringify(seminar));
    assert.equal(seminar.code, 864, '顧客別のセミナー交通費');
    const prefixedSeminar = resolveAccount('仕入れのためのセミナー交通費', c777,
      withSeminar, FULL_LIST);
    assert.equal(prefixedSeminar.status, 'MATCHED', JSON.stringify(prefixedSeminar));
    assert.equal(prefixedSeminar.code, 864, '仕入れのためのセミナー交通費');

    // 手で足した共通の行が勝つ。
    const commonAdded = seedMasters([
      {word: '接待交通費', code: 844, category: '共通'},
      {word: '月極駐車場', code: 866, category: '共通'},
      {word: '仕入交通費', code: 712, category: '共通'}]);
    [['接待交通費', 844], ['仕入れのための接待交通費', 844],
      ['月極駐車場', 866], ['仕入れのための月極駐車場', 866],
      ['仕入交通費', 712], ['仕入れのための仕入交通費', 712]].forEach(([purpose, code]) => {
      const result = resolveAccount(purpose, CUSTOMER, commonAdded, FULL_LIST);
      assert.equal(result.status, 'MATCHED', purpose + ' ' + JSON.stringify(result));
      assert.equal(result.code, code, purpose);
    });
  });

  // ---------------- uwf 7: 誤りの行・同点・hits を書き換えない ----------------

  test('uwf 7: 誤りの行は INVALID_ENTRY、同点は AMBIGUOUS、2 つの関数とも hits を書き換えない', () => {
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

    // 共通の「仕入」が 2 つのコードで並ぶ「仕入れの高速代」も AMBIGUOUS。
    const ambiguousPurchase = seedMasters([
      {word: '仕入', code: 869, category: '共通', priority: false}]);
    const purchase = resolveAccount('仕入れの高速代', CUSTOMER, ambiguousPurchase, FULL_LIST);
    assert.equal(purchase.status, 'AMBIGUOUS', JSON.stringify(purchase));
    assert.equal(purchase.code, null);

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

    // 同じ言い方が 2 回出たら一番前。
    const doubled = plain(call('accountStrongHits_', [
      call('usageWordKey_', ['高速代 と 高速代']),
      [{row: {key: '高速', priority: false, code: 842}, position: 0}]]));
    assert.equal(doubled.length, 1);
    assert.equal(doubled[0].position, 0);

    // 直後が「込み・含む・別途」なら使わない。行・税込は使う。
    [['高速代込', '使わない'], ['高速代（含む）', '使わない'],
      ['高速代別途', '使わない'], ['高速代　行き', '使う'],
      ['高速代（税込）', '使う']].forEach(([tail, expected]) => {
      const purpose = '仕入れの' + tail;
      const result = plain(call('accountStrongHits_', [
        call('usageWordKey_', [purpose]),
        [{row: {key: '高速', priority: false, code: 842},
          position: call('usageWordKey_', [purpose]).indexOf('高速')}]]));
      assert.equal(result.length, expected === '使う' ? 1 : 0, purpose);
    });

    // 直前が「・」か「と」なら使わない。
    ['携帯・高速代', '携帯と高速代'].forEach((purpose) => {
      const ignored = plain(call('accountStrongHits_', [
        call('usageWordKey_', [purpose]),
        [{row: {key: '高速', priority: false, code: 842}, position: 4}]]));
      assert.deepEqual(ignored, [], purpose);
    });

    // 長い言葉は言い方に重なれば選ぶ（丸ごと中でなくてよい）。
    const longKey = call('usageWordKey_', ['仕入れのための月極駐車場']);
    const overlapping = plain(call('accountStrongHits_', [longKey,
      [{row: {key: call('usageWordKey_', ['月極駐車場']), priority: false, code: 866},
        position: longKey.indexOf('月極駐車場')}]]));
    assert.equal(overlapping.length, 1, JSON.stringify(overlapping));
    assert.equal(overlapping[0].position, longKey.indexOf('月極駐車場'));

    // accountWithoutWeakHits_ も元の hits を書き換えない。
    const weakHits = [
      {row: {key: '住民票', priority: false, code: 853, customerId: ''}, position: 0},
      {row: {key: '送料', priority: false, code: 854, customerId: ''}, position: 4}
    ];
    const weakBefore = plain(weakHits);
    const withoutWeak = plain(call('accountWithoutWeakHits_', [
      call('usageWordKey_', ['住民票　送料']), weakHits]));
    assert.deepEqual(plain(weakHits), weakBefore, 'hits を書き換えない');
    assert.equal(withoutWeak.length, 1, JSON.stringify(withoutWeak));
    assert.equal(withoutWeak[0].row.code, 854);
  });

  // ---------------- uwf 8: 税（軽減・期間・サービス・経過措置） ----------------

  test('uwf 8: お菓子は 8%（軽）、2027-04-01 は RATE_PERIOD_MISSING、ビールは FOOD_AMBIGUOUS、送料・交通費・手数料・会費は 10%、前と同じ 8%、フリマの 12,000 円は経過措置の 8%', () => {
    const table = taxTables([['架空フリマ', 'フリマ', '', '', '', '', '']], []);
    ['お菓子', '駄菓子', '和菓子', '洋菓子', '菓子折り'].forEach((purpose) => {
      assert.deepEqual(resolveTax({purpose: purpose}, table), decided('課対仕入8%（軽）'),
        purpose);
    });
    assert.deepEqual(resolveTax({purpose: 'お菓子', date: '2027-04-01'}, table),
      undecided('RATE_PERIOD_MISSING'));
    assert.deepEqual(resolveTax({purpose: 'お菓子　ビール'}, table),
      undecided('FOOD_AMBIGUOUS'));
    // §5.2: サービスの科目でも、言い方があるときだけ 10%。
    [['お菓子の発送代', 854], ['お菓子の送料', 854],
      ['食品営業許可　事務手数料', 869], ['食品の会の年会費', 859]].forEach(([purpose, code]) => {
      assert.deepEqual(resolveTax({accountCode: code, purpose: purpose}, table),
        decided('課対仕入10%'), purpose);
    });
    // 言い方が無い・直後が「込み」なら、前と同じ 8%。
    [['食材宅配', 854], ['食品　送料込み', 854], ['出張　食料品', 842],
      ['研修用食材', 864]].forEach(([purpose, code]) => {
      assert.deepEqual(resolveTax({accountCode: code, purpose: purpose}, table),
        decided('課対仕入8%（軽）'), purpose);
    });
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

  test('uwf 11: 足した 21 行が共通・優先なし、鍵とコードと対象の組に重なりなし、足した一覧が全部凍結（1.5）', () => {
    const seed = plain(evaluate('ACCOUNT_SEED_WORDS_'));
    assert.equal(seed.length, 120);
    const packing = seed.findIndex((row) => row.word === '梱包');
    assert.equal(packing, 66, '梱包の位置');
    const added = [
      ['事務手数料', 869], ['大会参加', 869], ['大会に必要', 869], ['大会費', 869],
      ['大会エントリー', 869], ['大会の参加', 869], ['大会出場', 869],
      ['オンラインサロン', 864], ['オンランサロン', 864],
      ['コワーキング', 846], ['コーワーキング', 846], ['発送代', 854], ['発送費', 854],
      ['発送料', 854], ['住民票', 853], ['印鑑証明', 853], ['印鑑登録証明', 853],
      ['戸籍', 853], ['納税証明', 853], ['課税証明', 853], ['所得証明', 853]
    ];
    assert.equal(added.length, 21);
    const addedRows = seed.slice(packing + 1, packing + 1 + 21).map((row) => [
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
      '高速代', '高速費', '高速料', '高速利用料', '高速道路', '有料道路', 'ETC代', 'ETC料', 'ETC利用',
      '駐車代', '駐車料', '駐車場', 'パーキング', 'タクシー', '電車代', '電車賃', '新幹線代', '新幹線料',
      '航空券', '交通費', '宿泊', 'ホテル代', 'ガソリン代', 'ガソリン料', '給油', '事務手数料', '出張費'
    ]);
    assert.deepEqual(plain(evaluate('ACCOUNT_BOUNDED_PHRASES_')), [
      '駐車場', 'パーキング', 'タクシー', '宿泊', '給油', '高速道路', '有料道路'
    ]);
    assert.deepEqual(plain(evaluate('ACCOUNT_CONNECTED_PHRASES_')),
      ['電車', '新幹線', 'ホテル', '高速']);
    assert.deepEqual(plain(evaluate('ACCOUNT_CONTEXT_WORDS_')),
      ['仕入', '携帯', 'スマホ', '電話', '仕入レ', '携帯電話', 'スマートフォン']);
    assert.deepEqual(plain(evaluate('ACCOUNT_WEAK_WORDS_')), [
      '大会参加', '大会に必要', '大会費', '大会エントリー', '大会の参加', '大会出場',
      '住民票', '印鑑証明', '印鑑登録証明', '戸籍', '納税証明', '課税証明', '所得証明',
      'オンラインサロン', 'オンランサロン', 'コワーキング', 'コーワーキング'
    ]);
    assert.deepEqual(plain(evaluate('ACCOUNT_FEE_WORDS_')),
      ['手数料', '事務手数料', '年会費']);
    assert.deepEqual(plain(evaluate('ACCOUNT_KEEP_OVER_PURCHASE_WORDS_')),
      ['オンラインサロン', 'オンランサロン', 'コワーキング', 'コーワーキング']);
    assert.deepEqual(plain(evaluate('ACCOUNT_PURCHASE_ONLY_PHRASES_')), ['出張費']);
    assert.deepEqual(plain(evaluate('ACCOUNT_CERTIFICATE_WORDS_')), [
      '住民票', '印鑑証明', '印鑑登録証明', '戸籍', '納税証明', '課税証明', '所得証明'
    ]);
    assert.deepEqual(plain(evaluate('TAX_SERVICE_FEE_CODES_')), [842, 851, 854, 858, 859, 869]);
    assert.deepEqual(plain(evaluate('TAX_SWEETS_STANDARD_CODES_')),
      [843, 846, 848, 849, 861, 863, 866]);
    assert.deepEqual(plain(evaluate('TAX_SERVICE_FEE_PHRASES_')), [
      '発送代', '発送費', '発送料', '送料', '配送料', '配送代', '配送費', '宅配代', '宅配料', '運賃',
      '高速代', '高速料', 'ETC代', '駐車代', '駐車料', '駐車場代', 'タクシー代', '電車代', '電車賃',
      '新幹線代', '交通費', '宿泊費', '宿泊代', '宿泊料', 'ホテル代', 'ガソリン代', '手数料', '会費'
    ]);
    assert.deepEqual(plain(evaluate('TAX_SWEETS_SHIPPING_WORDS_')), ['配送', '荷造']);
    assert.deepEqual(plain(evaluate('TAX_ANNUAL_FEE_WORDS_')), ['年会費']);
    assert.deepEqual(plain(evaluate('TAX_NON_TAXABLE_WORDS_')),
      ['住民票', '印鑑証明', '印鑑登録証明', '戸籍', '納税証明', '課税証明', '所得証明']);
    assert.equal(evaluate('typeof TAX_STANDARD_ONLY_CODES_'), 'undefined',
      'TAX_STANDARD_ONLY_CODES_ は消した');

    const seedKeys = new Set(seed.map((row) => call('usageWordKey_', [row.word])));
    ['ACCOUNT_WEAK_WORDS_', 'ACCOUNT_FEE_WORDS_'].forEach((name) => {
      plain(evaluate(name)).forEach((word) => {
        assert.equal(seedKeys.has(call('usageWordKey_', [word])), true,
          name + ' の言葉が種にある ' + word);
      });
    });
    // 1.3 で足した文脈の言葉 3 つは種に無い言葉でよい（手で足した行にも効く）。
    plain(evaluate('ACCOUNT_CONTEXT_WORDS_')).forEach((word) => {
      if (['仕入レ', '携帯電話', 'スマートフォン'].indexOf(word) >= 0) return;
      assert.equal(seedKeys.has(call('usageWordKey_', [word])), true,
        'ACCOUNT_CONTEXT_WORDS_ の言葉が種にある ' + word);
    });

    ['ACCOUNT_SEED_WORDS_', 'ACCOUNT_STRONG_PHRASES_', 'ACCOUNT_PURCHASE_ONLY_PHRASES_',
      'ACCOUNT_BOUNDED_PHRASES_',
      'ACCOUNT_CONNECTED_PHRASES_', 'ACCOUNT_CONTEXT_WORDS_',
      'ACCOUNT_WEAK_WORDS_', 'ACCOUNT_FEE_WORDS_', 'ACCOUNT_KEEP_OVER_PURCHASE_WORDS_',
      'ACCOUNT_CERTIFICATE_WORDS_',
      'TAX_SERVICE_FEE_CODES_',
      'TAX_SERVICE_FEE_PHRASES_', 'TAX_SWEETS_SHIPPING_WORDS_',
      'TAX_SWEETS_STANDARD_CODES_',
      'TAX_ANNUAL_FEE_WORDS_', 'TAX_NON_TAXABLE_WORDS_',
      'TAX_REDUCED_WORDS_']
      .forEach((name) => {
        assert.equal(Object.isFrozen(evaluate(name)), true, name + ' は凍結');
      });
  });

  // ---------------- uwf 12: 前と後の比べ ----------------

  test('uwf 12: 種の言葉を 2 つ並べた全部の組で、答えが変わるのは仕入・携帯・スマホ・電話で決まっていた組で言い方があるときだけ', () => {
    const seed = plain(evaluate('ACCOUNT_SEED_WORDS_'));
    const packing = seed.findIndex((row) => row.word === '梱包');
    const oldWords = seed.filter((row, index) => index <= packing || index > packing + 21);
    assert.equal(oldWords.length, 99);
    const accounts = plain(evaluate('ACCOUNT_SEED_ACCOUNTS_'));
    const accountRows = accounts.map((account) =>
      [account.code, account.name, account.category, true, '']);
    const oldWordRows = oldWords.map((word) => [word.word, word.code, word.category, '',
      priorityCell(word), true, '', '', '']);
    const oldMasters = plain(call('accountMastersFromValues_', [accountRows, oldWordRows]));
    const newMasters = seedMasters();
    const yieldKeys = plain(evaluate('ACCOUNT_YIELD_TO_PURCHASE_WORDS_'))
      .map((word) => call('usageWordKey_', [word]));
    const purchaseCode = plain(evaluate('ACCOUNT_PURCHASE_CODE_'));

    /** 1.0 より前の決め方（弱い言葉・用件の言い方なし、足した 21 語なし）。 */
    function oldResolve(key, customer) {
      if (!key) return {status: 'NO_MATCH', code: null, hits: [], winnerKeys: []};
      const customerCategory = customer.customerCategory === 'INDIVIDUAL' ?
        '個人だけ' : '法人だけ';
      let candidates = oldMasters.words.filter((row) => {
        if (row.active === false || !row.key) return false;
        if (row.customerId) {
          if (String(row.customerId) !== String(customer.customerId || '')) return false;
        } else if (row.category !== '共通' && row.category !== customerCategory &&
            row.category !== null) {
          return false;
        }
        return true;
      });
      const scopedKeys = {};
      candidates.forEach((row) => { if (row.customerId) scopedKeys[row.key] = true; });
      candidates = candidates.filter((row) => Boolean(row.customerId) || !scopedKeys[row.key]);
      let hits = [];
      candidates.forEach((row) => {
        const position = key.indexOf(row.key);
        if (position >= 0) hits.push({row: row, position: position});
      });
      if (!hits.length) return {status: 'NO_MATCH', code: null, hits: [], winnerKeys: []};
      if (hits.some((hit) => hit.row.valid !== true)) {
        return {status: 'INVALID_ENTRY', code: null, hits: hits, winnerKeys: []};
      }
      const preferred = hits.filter((hit) => hit.row.priority === true);
      if (preferred.length) {
        const purchaseHits = hits.filter((hit) =>
          hit.row.priority !== true && hit.row.code === purchaseCode);
        const yields = purchaseHits.length > 0 &&
          preferred.every((hit) => yieldKeys.indexOf(hit.row.key) >= 0);
        hits = yields ? purchaseHits : preferred;
      }
      const first = Math.min.apply(null, hits.map((hit) => hit.position));
      const earliest = hits.filter((hit) => hit.position === first);
      const longest = Math.max.apply(null, earliest.map((hit) => hit.row.key.length));
      const finalists = earliest.filter((hit) => hit.row.key.length === longest);
      const codes = [];
      finalists.forEach((hit) => {
        if (codes.indexOf(hit.row.code) < 0) codes.push(hit.row.code);
      });
      return {status: codes.length === 1 ? 'MATCHED' : 'AMBIGUOUS',
        code: codes.length === 1 ? codes[0] : null, hits: hits,
        winnerKeys: finalists.map((hit) => hit.row.key)};
    }

    const wordList = oldWords.map((row) => row.word);
    const separators = ['　', 'の'];
    const customers = [INDIVIDUAL, CUSTOMER];
    let compared = 0;
    const changed = [];
    wordList.forEach((left) => {
      wordList.forEach((right) => {
        separators.forEach((separator) => {
          const purpose = left + separator + right;
          const key = call('usageWordKey_', [purpose]);
          customers.forEach((customer) => {
            const before = oldResolve(key, customer);
            const after = plain(call('resolveAccountCode_', [purpose, customer, newMasters, FULL_LIST]));
            compared += 1;
            if (before.status === after.status && before.code === after.code) return;
            changed.push([left, separator, right, after.code, customer.customerCategory]);
          });
        });
      });
    });
    // 変わる組は、文脈の言葉 4 つ × 勝てる言葉とコードの一覧と完全に一致する。
    const expected = [];
    ['仕入', '携帯', 'スマホ', '電話'].forEach((left) => {
      [['有料道路', 842], ['パーキング', 842], ['タクシー', 842], ['交通費', 842],
        ['航空券', 842], ['宿泊', 842], ['給油', 851]].forEach(([right, code]) => {
        ['　', 'の'].forEach((separator) => {
          ['INDIVIDUAL', 'CORPORATE'].forEach((category) => {
            expected.push([left, separator, right, code, category]);
          });
        });
      });
    });
    const sorted = (list) => list.map((item) => JSON.stringify(item)).sort();
    assert.deepEqual(sorted(changed), sorted(expected));
    assert.equal(compared, 99 * 99 * 2 * 2);
  });

  // ---------------- uwf 13: 確定の決め直し・種まき前 ----------------

  test('uwf 13: 確定の決め直しが新しい決まりで動き、辞書に 21 語が無くても §1 の #2・#4 は正しい（1.2）', () => {
    const table = taxTables([], []);
    const customer = {customerId: 'K9001', customerCategory: 'CORPORATE', cashbackMerchants: []};
    const recomputed = (purpose, planned) => plain(call('taxCategoryRecomputed_', [customer,
      {originalMerchant: '架空店', originalPurpose: purpose,
        planned: {g: planned.g === undefined ? '' : planned.g}},
      planned, table]));
    assert.deepEqual(recomputed('仕入れ　お菓子',
      {c: 712, b: '2026-11-01', m: 3000, f: '', g: ''}),
    {changed: true, g: '課対仕入8%（軽）'}, 'お菓子の空の G が 8%（軽）');
    assert.deepEqual(recomputed('カード年会費の消費税',
      {c: 859, b: '2026-11-01', m: 110, f: '', g: ''}),
    {changed: true, g: '課対仕入10%'}, '年会費の消費税が 10%');
    assert.deepEqual(recomputed('消耗品',
      {c: 852, b: '2026-11-01', m: 1000, f: '', g: '課対仕入10%'}),
    {changed: false, g: '課対仕入10%'}, '変わらない行は changed: false');

    // 辞書に 21 語が無い間（本番の種まき前）も例外にならず、#2・#4 は正しい。
    const seed = plain(evaluate('ACCOUNT_SEED_WORDS_'));
    const packing = seed.findIndex((row) => row.word === '梱包');
    const wordRows = seed.filter((row, index) => index <= packing || index > packing + 21)
      .map((word) => [word.word, word.code, word.category, '',
        priorityCell(word), true, '', '', '']);
    const accountRows = plain(evaluate('ACCOUNT_SEED_ACCOUNTS_')).map((account) =>
      [account.code, account.name, account.category, true, '']);
    const no19 = plain(call('accountMastersFromValues_', [accountRows, wordRows]));
    const highway = resolveAccount('仕入れのための高速代', CUSTOMER, no19, FULL_LIST);
    assert.equal(highway.status, 'MATCHED', JSON.stringify(highway));
    assert.equal(highway.code, 842, '#2 は種まき前でも 842');
    assert.deepEqual(resolveTax({accountCode: highway.code,
      purpose: '仕入れのための高速代', customer: {customerId: 'K9001'}}, table),
    decided('課対仕入10%'));
    const annualFee = resolveAccount('カード年会費の消費税', CUSTOMER, no19, FULL_LIST);
    assert.equal(annualFee.status, 'MATCHED', JSON.stringify(annualFee));
    assert.equal(annualFee.code, 859, '#4 は種まき前でも 859');
    assert.deepEqual(resolveTax({accountCode: annualFee.code,
      purpose: 'カード年会費の消費税', customer: {customerId: 'K9001'}}, table),
    decided('課対仕入10%'));
  });

  // ---------------- uwf 14: §11.7 の答えの見本 ----------------

  test('uwf 14: §11.7 の表の全部（個人・法人）、税区分のある行は税区分も（1.3）', () => {
    const TABLE_11_7 = [
      {purpose: '仕入れ（交通費を含む）', code: 712},
      {purpose: '仕入れ　高速代も含む', code: 712},
      {purpose: '仕入れ　交通費も込み', code: 712},
      {purpose: '仕入れ　交通費分含む', code: 712},
      {purpose: '仕入れ（交通費・宿泊費込み）', code: 712},
      {purpose: '仕入れ（高速代・駐車代込み）', code: 712},
      {purpose: '仕入れ（駐車場利用料込み）', code: 712},
      {purpose: '仕入れ（高速道路料金等込み）', code: 712},
      {purpose: '仕入れ（交通費は別）', code: 712},
      {purpose: '仕入れ　交通費除く', code: 712},
      {purpose: '仕入れ　交通費抜き', code: 712},
      {purpose: '仕入れ　交通費別　3点', code: 712},
      {purpose: '仕入れ　食品（交通費を含む）', code: 712, tax: '課対仕入8%（軽）'},
      {purpose: '発送代込みの仕入れ', code: 712},
      {purpose: '発送代含む仕入れ', code: 712},
      {purpose: '発送費込みの商品代', code: 712},
      {purpose: '仕入れ及び交通費', code: 712},
      {purpose: '仕入れや交通費', code: 712},
      {purpose: '仕入れと往復高速代', code: 712},
      {purpose: '携帯代および事務手数料', code: 843},
      {purpose: '仕入れ用トラックのガソリン代', code: 851},
      {purpose: '携帯電話の申込の事務手数料', code: 869},
      {purpose: '仕入れのため、高速代', code: 842},
      {purpose: '仕入れのための新幹線', code: 842},
      {purpose: '仕入れの出張費', code: 842},
      {purpose: '仕入れ　パーキングブレーキ', code: 712},
      {purpose: '仕入れ　駐車場看板', code: 712},
      {purpose: '仕入れ　タクシーミニカー', code: 712},
      {purpose: '仕入れ　宿泊券', code: 712},
      {purpose: '仕入れ　高速道路ジオラマ', code: 712},
      {purpose: '仕入れ　給油口キャップ', code: 712},
      {purpose: '仕入れ　新幹線', code: 712},
      {purpose: '携帯電話契約に必要な住民票', code: 853, tax: '非課仕入'},
      {purpose: '仕入れに必要な印鑑証明', code: 853, tax: '非課仕入'},
      {purpose: '住民票取得代行', code: null},
      {purpose: '住民票取得代行費用', code: null},
      {purpose: '住民票　振込手数料', code: 858},
      {purpose: '行政書士手数料　住民票', code: 858},
      {purpose: '大会参加費　振込手数料', code: 858}
    ];
    const masters = seedMasters();
    const table = taxTables();
    [INDIVIDUAL, CUSTOMER].forEach((customer) => {
      TABLE_11_7.forEach((item) => {
        const label = customer.customerCategory + ' ' + item.purpose;
        const result = resolveAccount(item.purpose, customer, masters, FULL_LIST);
        if (item.code === null) {
          assert.equal(result.status, 'NO_MATCH', label + ' ' + JSON.stringify(result));
          assert.equal(result.code, null, label);
          assert.equal(result.word, null, label);
          assert.equal(hasPriority(result), false, label);
          return;
        }
        assert.equal(result.status, 'MATCHED', label + ' ' + JSON.stringify(result));
        assert.equal(result.code, item.code, label);
        assert.equal(hasPriority(result), false, label);
        if (item.tax) {
          const tax = resolveTax({accountCode: item.code, purpose: item.purpose,
            customer: {customerId: 'K9001'}, partnerName: '', amount: 1000}, table);
          assert.deepEqual(tax, decided(item.tax), label);
        }
      });
    });
  });

  // ---------------- uwf 15: 税（言い方の全部で 10%） ----------------

  test('uwf 15: 言い方の全部に「お菓子仕入れのための」「食品仕入れのための」を付けると 842・851・869 で G は 10%（1.3 §11.5）', () => {
    const phrases = plain(evaluate('ACCOUNT_STRONG_PHRASES_'))
      .concat(plain(evaluate('ACCOUNT_CONNECTED_PHRASES_')));
    const expectedCode = (phrase) => {
      if (['ガソリン代', 'ガソリン料', '給油'].indexOf(phrase) >= 0) return 851;
      if (phrase === '事務手数料') return 869;
      return 842;
    };
    const masters = seedMasters();
    const table = taxTables();
    phrases.forEach((phrase) => {
      ['お菓子仕入れのための', '食品仕入れのための'].forEach((prefix) => {
        const purpose = prefix + phrase;
        const account = resolveAccount(purpose, CUSTOMER, masters, FULL_LIST);
        assert.equal(account.status, 'MATCHED', purpose + ' ' + JSON.stringify(account));
        assert.equal(account.code, expectedCode(phrase), purpose);
        const tax = resolveTax({accountCode: account.code, purpose: purpose,
          customer: {customerId: 'K9001'}, partnerName: ''}, table);
        assert.deepEqual(tax, decided('課対仕入10%'), purpose);
      });
    });
  });

  // ---------------- uwf 16: 除外の注記と手で足した文脈の言葉 ----------------

  test('uwf 16: usageHasIncludedNote_ の真と偽、手で足した「仕入れ」「携帯電話」があっても §1 の #2・#3 が正しい（1.3）', () => {
    const included = (purpose) => call('usageHasIncludedNote_',
      [call('usageWordKey_', [purpose])]);
    ['仕入れ（発送代含む）', '仕入れ　発送代込', '高速代も含む', '交通費も込み',
      '交通費分含む', '仕入れ（交通費は別）', '仕入れ　交通費除く', '仕入れ　交通費抜き',
      '仕入れ　交通費別途', '無料', '無シ', 'ナシ', '仕入れ（宿泊費含む）',
      '仕入れ（交通費・宿泊費込み）'].forEach((purpose) => {
      assert.equal(included(purpose), true, purpose);
    });
    ['税込', '税込ミ', '税抜', '税抜キ', '振込', '振リ込ミ', '申込', '申シ込ミ',
      '払込', '払イ込ミ', '見込', '仕込', '特別', '個別', 'コミック', '高速代（税込）',
      '振込手数料', '携帯電話の申込の事務手数料'].forEach((purpose) => {
      assert.equal(included(purpose), false, purpose);
    });

    const masters = seedMasters([
      {word: '仕入れ', code: 712, category: '共通'},
      {word: '携帯電話', code: 843, category: '共通'}]);
    const table = taxTables();
    const highway = resolveAccount('仕入れのための高速代', CUSTOMER, masters, FULL_LIST);
    assert.equal(highway.status, 'MATCHED', JSON.stringify(highway));
    assert.equal(highway.code, 842, '#2 は手で足した仕入れがあっても 842');
    assert.deepEqual(resolveTax({accountCode: highway.code,
      purpose: '仕入れのための高速代', customer: {customerId: 'K9001'}}, table),
    decided('課対仕入10%'));
    const fee = resolveAccount('携帯電話契約に必要な事務手数料', CUSTOMER, masters, FULL_LIST);
    assert.equal(fee.status, 'MATCHED', JSON.stringify(fee));
    assert.equal(fee.code, 869, '#3 は手で足した携帯電話があっても 869');
    assert.deepEqual(resolveTax({accountCode: fee.code,
      purpose: '携帯電話契約に必要な事務手数料', customer: {customerId: 'K9001'}}, table),
    decided('課対仕入10%'));
  });

  // ---------------- uwf 17: §12.6 の答えの見本 ----------------

  test('uwf 17: §12.6 の表の全部（個人・法人）、税区分のある行は税区分も（1.4）', () => {
    const TABLE_12_6 = [
      {purpose: '仕入れのときの高速代', code: 842},
      {purpose: '仕入れに行くときの駐車場代', code: 842},
      {purpose: '仕入れに行ったとき、タクシー代', code: 842},
      {purpose: '仕入れの際、高速代', code: 842},
      {purpose: '仕入れ時、駐車代', code: 842},
      {purpose: '仕入れのための高速代　別府', code: 842},
      {purpose: '仕入れのための駐車場2時間', code: 842},
      {purpose: '仕入れのためのパーキング　1200円', code: 842},
      {purpose: '仕入れのための駐車場の料金', code: 842},
      {purpose: '仕入れのためのタクシー　東京駅から', code: 842},
      {purpose: '仕入れのためのタクシー移動', code: 842},
      {purpose: '仕入れのための宿泊　2泊', code: 842},
      {purpose: '仕入れのための高速道路通行料', code: 842},
      {purpose: 'お菓子仕入れのための駐車場2時間', code: 842, tax: '課対仕入10%'},
      {purpose: 'お菓子仕入れのためのタクシー　東京駅から', code: 842, tax: '課対仕入10%'},
      {purpose: '仕入れと同時に高速代', code: 712},
      {purpose: '仕入れのための高速代　往復分込', code: 712},
      {purpose: '携帯電話契約に必要な住民票取得代行手数料', code: 843, tax: '課対仕入10%'},
      {purpose: '携帯契約用の住民票　行政書士手数料', code: 843, tax: '課対仕入10%'},
      {purpose: '仕入れに必要な住民票　振込手数料', code: 712, tax: '課対仕入10%'},
      {purpose: '新幹線で食べる食品', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: 'タクシーで食べた食品', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: 'ホテルで食べるお菓子', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: '駐車場で配るお菓子', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: 'お菓子展示会　新幹線', code: 842, tax: '課対仕入10%'},
      {purpose: 'お菓子仕入れの駐車場', code: 842, tax: '課対仕入10%'}
    ];
    const masters = seedMasters();
    const table = taxTables();
    [INDIVIDUAL, CUSTOMER].forEach((customer) => {
      TABLE_12_6.forEach((item) => {
        const label = customer.customerCategory + ' ' + item.purpose;
        const result = resolveAccount(item.purpose, customer, masters, FULL_LIST);
        assert.equal(result.status, 'MATCHED', label + ' ' + JSON.stringify(result));
        assert.equal(result.code, item.code, label);
        assert.equal(hasPriority(result), false, label);
        if (item.tax) {
          const tax = resolveTax({accountCode: item.code, purpose: item.purpose,
            customer: {customerId: 'K9001'}, partnerName: '', amount: 1000}, table);
          assert.deepEqual(tax, decided(item.tax), label);
        }
      });
    });
  });

  // ---------------- uwf 18: §13.8 の答えの見本 ----------------

  test('uwf 18: §13.8 の表の全部（個人・法人）、税区分のある行は税区分も（1.5）', () => {
    const TABLE_13_8 = [
      {purpose: 'お菓子の送料（梱包代込み）', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子の送料　領収書なし', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子展示会の交通費　領収書なし', code: 842, tax: '課対仕入10%'},
      {purpose: 'お菓子展示会のホテル代（朝食込み）', code: 842, tax: '課対仕入10%'},
      {purpose: 'お菓子　送料込み', code: 854, tax: '課対仕入8%（軽）'},
      {purpose: 'お菓子（送料込み）', code: 854, tax: '課対仕入8%（軽）'},
      {purpose: '仕入れのための高速代　領収書なし', code: 842},
      {purpose: '仕入れのための高速代　インボイスなし', code: 842},
      {purpose: '仕入れのための高速代（駐車代込み）', code: 842},
      {purpose: '仕入れのための宿泊費（朝食込み）', code: 842},
      {purpose: '仕入れのための宿泊費　朝食込み', code: 842},
      {purpose: '携帯電話契約に必要な事務手数料　領収書なし', code: 869},
      {purpose: '携帯電話契約に必要な事務手数料（SIM代込み）', code: 869},
      {purpose: '買取屋さんへの発送代（梱包代込み）', code: 854},
      {purpose: '仕入れ（交通費なし）', code: 712},
      {purpose: '仕入れ　送料なし', code: 712},
      {purpose: '仕入れ　交通費なし', code: 712},
      {purpose: '仕入れ（発送代・梱包代込み）', code: 712},
      {purpose: '出張費　食料品', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: '出張費（食材）', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: 'お菓子仕入れの出張費', code: 842, tax: '課対仕入10%'},
      {purpose: 'ETC　お菓子仕入れ', code: 842, tax: '課対仕入10%'},
      {purpose: '電車　お菓子仕入れ', code: 842, tax: '課対仕入10%'},
      {purpose: '駐車場　お菓子の仕入れ', code: 842, tax: '課対仕入10%'},
      {purpose: 'ガソリン　お菓子の配達', code: 851, tax: '課対仕入10%'},
      {purpose: 'お菓子配達の給油　20L', code: 851, tax: '課対仕入10%'},
      {purpose: 'お菓子の配送', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子の荷造り', code: 854, tax: '課対仕入10%'},
      {purpose: '食品の配送', code: 854, tax: '課対仕入8%（軽）'},
      {purpose: '食材宅配', code: 854, tax: '課対仕入8%（軽）'},
      {purpose: 'コワーキングスペースまでの交通費', code: 842},
      {purpose: 'コワーキングスペースの駐車場代', code: 842},
      {purpose: 'オンラインサロンのオフ会　ホテル', code: 842},
      {purpose: 'オンラインサロンの広告費', code: 857},
      {purpose: 'オンラインサロンの会食', code: 844},
      {purpose: 'コワーキングスペースで使うスマホ代', code: 843},
      {purpose: 'オンラインサロン（仕入れ勉強）', code: 864},
      {purpose: '仕入れ勉強のオンラインサロン', code: 864},
      {purpose: 'オンラインサロン年会費', code: 864},
      {purpose: 'オンラインサロン会費', code: 864},
      {purpose: 'コワーキングスペース年会費', code: 846},
      {purpose: 'コワーキングスペース代', code: 846},
      {purpose: '携帯代　事務手数料', code: 843},
      {purpose: '携帯電話料金　事務手数料', code: 843},
      {purpose: '携帯・住民票', code: 843},
      {purpose: '携帯代　住民票', code: 843},
      {purpose: '仕入れ代　高速代', code: 712},
      {purpose: '仕入れ代金　交通費', code: 712},
      {purpose: '仕入れ　11/3　高速代', code: 842},
      {purpose: '仕入れ代行のための高速代', code: 842},
      {purpose: '大会参加費　決済手数料', code: 858},
      {purpose: '大会参加費（カード手数料）', code: 858},
      {purpose: '大会の参加費', code: 869},
      {purpose: '大会出場費', code: 869},
      {purpose: '大会の参加に必要なカード代', code: 869},
      {purpose: '仕入れ　目覚まし時計　新幹線', code: 712},
      {purpose: '電話工事　出張費', code: 843},
      // §13.11 の表
      {purpose: '仕入れ　別途交通費', code: 712},
      {purpose: '仕入れ（別途高速代）', code: 712},
      {purpose: '仕入れ（含む交通費）', code: 712},
      {purpose: '仕入れ　送料込み　交通費', code: 712},
      {purpose: '仕入れ（交通費等別）3点', code: 712},
      {purpose: '別途発送代　仕入れ', code: 712},
      {purpose: '仕入れ　交通費（なし）', code: 712},
      {purpose: '仕入れ　交通費（込み）', code: 712},
      {purpose: '仕入れ　交通費（別）', code: 712},
      {purpose: '仕入れ代金のための高速代', code: 842},
      {purpose: '仕入れ費用で高速代', code: 842},
      {purpose: '仕入れのための高速代（領収書なし）', code: 842},
      {purpose: '携帯料金の事務手数料', code: 869},
      {purpose: '携帯代の事務手数料', code: 869},
      {purpose: 'ガソリンスタンドで食品', code: 851, tax: '課対仕入8%（軽）'},
      {purpose: 'ガソリン　食品', code: 851, tax: '課対仕入8%（軽）'},
      {purpose: '出張　食品仕入れ', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: '出張で仕入れた食品', code: 842, tax: '課対仕入8%（軽）'},
      {purpose: '出張　お菓子仕入れ', code: 842, tax: '課対仕入10%'},
      {purpose: '高速SAでお菓子仕入れ', code: 842, tax: '課対仕入10%'},
      {purpose: '食品仕入れのための駐車場2時間', code: 842, tax: '課対仕入10%'},
      {purpose: '食品仕入れのためのタクシー　東京駅から', code: 842, tax: '課対仕入10%'},
      {purpose: '携帯契約　住民票込み', code: 843},
      {purpose: '仕入れ　住民票込み', code: 712},
      {purpose: '住民票代　携帯契約', code: 853, tax: '非課仕入'},
      // §13.12 の表
      {purpose: '大会参加に必要なカード代（手数料込み）', code: 869},
      {purpose: 'カードゲーム大会エントリー手数料', code: 869},
      {purpose: '大会参加手数料　カード払い', code: 869},
      {purpose: '住民票発行手数料　カード払い', code: 853, tax: '非課仕入'},
      {purpose: '印鑑証明書発行手数料　マイナンバーカード', code: 853, tax: '非課仕入'},
      {purpose: '住民票の事務手数料（カード払い）', code: 853, tax: '非課仕入'},
      {purpose: 'コワーキングスペース年会費　カード払い', code: 846},
      {purpose: 'オンラインサロンの決済手数料', code: 858},
      {purpose: '大会参加費（カード決済手数料）', code: 858},
      {purpose: '協会年会費　大会参加費', code: 859},
      {purpose: '連盟年会費（大会参加のため）', code: 859},
      {purpose: '大会出場のための年会費', code: 859},
      {purpose: '携帯料金プラン変更の事務手数料', code: 869},
      {purpose: '仕入れ　代々木　駐車場代', code: 842},
      {purpose: '仕入れ　代官山　高速代', code: 842},
      {purpose: '仕入れのための高速代　税別', code: 842},
      {purpose: '仕入れ代（高速代）', code: 712},
      {purpose: '仕入れ（交通費等なし）', code: 712},
      {purpose: '仕入れ　駐車場利用なし', code: 712},
      {purpose: 'お菓子の送料　税別', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子の送料　梱包代込み', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子の宅配便', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子　宅配便', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子の配送（梱包込み）', code: 854, tax: '課対仕入10%'},
      {purpose: 'お菓子の送料込み', code: 854, tax: '課対仕入8%（軽）'},
      {purpose: 'お菓子　送料込み', code: 854, tax: '課対仕入8%（軽）'},
      {purpose: 'お菓子作りの書籍', code: 861, tax: '課対仕入10%'},
      {purpose: '菓子製造機の修理', code: 848, tax: '課対仕入10%'},
      {purpose: '菓子店の家賃', code: 866, tax: '課対仕入10%'},
      {purpose: 'お菓子売場の電気代', code: 849, tax: '課対仕入10%'},
      {purpose: 'オンラインサロン（仕入れセミナー）', code: 864},
      {purpose: 'オンラインサロン　仕入れ研修', code: 864}
    ];
    const masters = seedMasters();
    const table = taxTables();
    [INDIVIDUAL, CUSTOMER].forEach((customer) => {
      TABLE_13_8.forEach((item) => {
        const label = customer.customerCategory + ' ' + item.purpose;
        const result = resolveAccount(item.purpose, customer, masters, FULL_LIST);
        assert.equal(result.status, 'MATCHED', label + ' ' + JSON.stringify(result));
        assert.equal(result.code, item.code, label);
        assert.equal(hasPriority(result), false, label);
        if (item.tax) {
          const tax = resolveTax({accountCode: item.code, purpose: item.purpose,
            customer: {customerId: 'K9001'}, partnerName: '', amount: 1000}, table);
          assert.deepEqual(tax, decided(item.tax), label);
        }
      });
    });
  });

  // ---------------- uwf 19: 足した言葉 × 前からの共通の言葉 ----------------

  test('uwf 19: 足した 21 語のうち弱い 17 語 × 前からの共通の言葉は、例外のほか前の答えのまま（1.5 §13.9）', () => {
    const seed = plain(evaluate('ACCOUNT_SEED_WORDS_'));
    const packing = seed.findIndex((row) => row.word === '梱包');
    const addedRows = seed.slice(packing + 1, packing + 22);
    assert.equal(addedRows.length, 21);
    const weakWords = addedRows.map((row) => row.word).filter((word) =>
      ['事務手数料', '発送代', '発送費', '発送料'].indexOf(word) < 0);
    assert.equal(weakWords.length, 17);
    const oldCommon = seed.filter((row, index) =>
      (index <= packing || index > packing + 21) && row.category === '共通')
      .map((row) => row.word);
    assert.equal(oldCommon.length, 67);

    const accounts = plain(evaluate('ACCOUNT_SEED_ACCOUNTS_'));
    const accountRows = accounts.map((account) =>
      [account.code, account.name, account.category, true, '']);
    const oldWordRows = seed.filter((row, index) =>
      index <= packing || index > packing + 21).map((row) =>
      [row.word, row.code, row.category, '', priorityCell(row), true, '', '', '']);
    const oldMasters = plain(call('accountMastersFromValues_', [accountRows, oldWordRows]));
    const newMasters = seedMasters();
    const codeOf = {};
    seed.forEach((row) => { codeOf[row.word] = row.code; });

    // 弱い言葉が譲らない組（証明書とサロン等）と、手数料の例外。
    // 年会費はサロン・コワーキングの語のときだけ例外（§13.12）。
    const EXCEPTIONS = {
      '大会参加': ['手数料'],
      '大会に必要': ['手数料'],
      '大会費': ['手数料'],
      '大会エントリー': ['手数料'],
      '大会の参加': ['手数料'],
      '大会出場': ['手数料'],
      'オンラインサロン': ['手数料', '年会費', '仕入'],
      'オンランサロン': ['手数料', '年会費', '仕入'],
      'コワーキング': ['手数料', '年会費', '仕入'],
      'コーワーキング': ['手数料', '年会費', '仕入'],
      '住民票': ['手数料', '仕入', '携帯', 'スマホ', '電話'],
      '印鑑証明': ['手数料', '仕入', '携帯', 'スマホ', '電話'],
      '印鑑登録証明': ['手数料', '仕入', '携帯', 'スマホ', '電話'],
      '戸籍': ['手数料', '仕入', '携帯', 'スマホ', '電話'],
      '納税証明': ['手数料', '仕入', '携帯', 'スマホ', '電話'],
      '課税証明': ['手数料', '仕入', '携帯', 'スマホ', '電話'],
      '所得証明': ['手数料', '仕入', '携帯', 'スマホ', '電話']
    };
    assert.deepEqual(Object.keys(EXCEPTIONS).sort(), weakWords.slice().sort());

    const separators = ['の', '　'];
    [INDIVIDUAL, CUSTOMER].forEach((customer) => {
      const changed = [];
      weakWords.forEach((weak) => {
        oldCommon.forEach((other) => {
          separators.forEach((separator) => {
            [weak + separator + other, other + separator + weak].forEach((purpose) => {
              const before = plain(call('resolveAccountCode_',
                [purpose, customer, oldMasters, FULL_LIST]));
              if (before.status !== 'MATCHED') return;
              const after = plain(call('resolveAccountCode_',
                [purpose, customer, newMasters, FULL_LIST]));
              if (before.status === after.status && before.code === after.code) return;
              changed.push([customer.customerCategory, purpose, before.code, after.code]);
            });
          });
        });
      });
      const expected = [];
      Object.keys(EXCEPTIONS).forEach((weak) => {
        EXCEPTIONS[weak].forEach((other) => {
          separators.forEach((separator) => {
            [weak + separator + other, other + separator + weak].forEach((purpose) => {
              expected.push([customer.customerCategory, purpose,
                codeOf[other], codeOf[weak]]);
            });
          });
        });
      });
      const sorted = (list) => list.map((item) => JSON.stringify(item)).sort();
      assert.deepEqual(sorted(changed), sorted(expected));
      assert.ok(changed.length > 0, '例外がある');
    });
  });

  // ---------------- uwf 20: 注記と言い方の直接確認 ----------------

  test('uwf 20: usageNoteForSpan_ と usageParallelBetween_ を直接見る（1.5 §13.1・§13.6・§13.7）', () => {
    const keyOf = (value) => call('usageWordKey_', [value]);
    const noteAfter = (purpose, word) => {
      const key = keyOf(purpose);
      const wordKey = keyOf(word);
      const at = key.indexOf(wordKey);
      assert.ok(at >= 0, purpose + ' の ' + word);
      return call('usageNoteForSpan_', [key, at + wordKey.length]);
    };
    [
      ['高速代（駐車代込み）', '高速代', false],
      ['高速代（込み）', '高速代', true],
      ['高速代なし', '高速代', true],
      ['高速代　領収書なし', '高速代', false],
      ['高速代　インボイスなし', '高速代', false],
      ['高速代　朝食込み', '高速代', false],
      ['高速代　夕食込み', '高速代', false],
      ['仕入れ（交通費なし）', '交通費', true],
      ['仕入れ（交通費を含む）', '交通費', true],
      ['仕入れ（交通費・宿泊費込み）', '交通費', true],
      ['仕入れ（送料無料）', '送料', true],
      ['仕入れ　送料無料', '送料', true],
      ['高速代（税込）', '高速代', false],
      ['仕入れ　別途交通費', '交通費', true],
      ['仕入れ（別途高速代）', '高速代', true],
      ['仕入れ　送料込み　交通費', '交通費', true],
      ['仕入れ　交通費（なし）', '交通費', true],
      ['仕入れ　交通費（込み）', '交通費', true],
      ['仕入れ　交通費（別）', '交通費', true],
      ['仕入れ（交通費等なし）', '交通費', true],
      ['仕入れ　駐車場利用なし', '駐車場', true],
      ['仕入れのための高速代　税別', '高速代', false],
      ['お菓子の送料　税別', '送料', false]
    ].forEach(([purpose, word, expected]) => {
      assert.equal(noteAfter(purpose, word), expected, purpose);
    });
    [
      ['無料', true], ['なし', true], ['送料なし', true], ['領収書なし', false],
      ['インボイスなし', false], ['朝食込み', false], ['夕食込', false], ['食事込み', false],
      ['交通費等なし', true], ['駐車場利用なし', true], ['高速代　税別', false]
    ].forEach(([purpose, expected]) => {
      assert.equal(call('usageHasIncludedNote_', [keyOf(purpose)]), expected, purpose);
    });

    const parallel = (purpose, word, joinText) => {
      const key = keyOf(purpose);
      const wordKey = keyOf(word);
      const from = key.indexOf(wordKey);
      assert.ok(from >= 0, purpose + ' の ' + word);
      return call('usageParallelBetween_',
        [key, joinText, from, from + wordKey.length]);
    };
    [
      ['携帯代　事務手数料', '事務手数料', true],
      ['携帯電話料金　事務手数料', '事務手数料', true],
      ['仕入れ代　高速代', '高速代', true],
      ['仕入れ代金　交通費', '交通費', true],
      ['仕入れ代行のための高速代', '高速代', false],
      ['仕入れ　11/3　高速代', '高速代', false],
      ['仕入れ　11/3と高速代', '高速代', true],
      ['仕入れのため、高速代', '高速代', false],
      ['仕入れのときの高速代', '高速代', false],
      ['仕入れのための高速代', '高速代', false],
      ['仕入れ代金のための高速代', '高速代', false],
      ['仕入れ費用で高速代', '高速代', false],
      ['仕入れ費用　高速代', '高速代', true],
      ['携帯料金の事務手数料', '事務手数料', false],
      ['携帯代の事務手数料', '事務手数料', false],
      ['携帯料金プラン変更の事務手数料', '事務手数料', false],
      ['仕入れ　代々木　駐車場代', '駐車場', false],
      ['仕入れ　代官山　高速代', '高速代', false],
      ['仕入れ代（高速代）', '高速代', true]
    ].forEach(([purpose, word, expected]) => {
      assert.equal(parallel(purpose, word, undefined), expected, purpose + ' key');
      assert.equal(parallel(purpose, word, call('usageJoinText_', [purpose])),
        expected, purpose + ' join');
    });

    const reasonBetween = (purpose, word) => {
      const key = keyOf(purpose);
      const wordKey = keyOf(word);
      const from = key.indexOf(wordKey);
      assert.ok(from >= 0, purpose + ' の ' + word);
      return call('usageHasReasonBetween_', [key, from, from + wordKey.length]);
    };
    [
      ['仕入れ　目覚まし時計　新幹線', '新幹線', false],
      ['仕入れ　国際　新幹線', '新幹線', false],
      ['仕入れ　交際　新幹線', '新幹線', false],
      ['仕入れ　為替　新幹線', '新幹線', false],
      ['仕入れのための新幹線', '新幹線', true]
    ].forEach(([purpose, word, expected]) => {
      assert.equal(reasonBetween(purpose, word), expected, purpose);
    });

    // 所ごとの注記と、手数料の例外を足す場所（§13.1・§13.3・§13.7）。
    const masters = seedMasters();
    [
      ['携帯電話契約に必要な住民票（住所変更込み）', 853],
      ['オンラインサロン（仕入れ勉強込み）', 864],
      ['携帯決済　住民票', 853],
      ['住民票決済', 853],
      ['大会参加費　システム手数料', 858]
    ].forEach(([purpose, code]) => {
      const result = resolveAccount(purpose, CUSTOMER, masters, FULL_LIST);
      assert.equal(result.status, 'MATCHED', purpose + ' ' + JSON.stringify(result));
      assert.equal(result.code, code, purpose);
    });
  });
};
