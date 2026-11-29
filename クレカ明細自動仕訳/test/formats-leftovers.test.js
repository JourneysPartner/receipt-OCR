'use strict';

/**
 * 形式不明の残り（spec_formats_leftovers.md 1.0）。
 * 判定の語を5語中4語で通す・区切りのある形式でも「仕入れ専用」の予備を作る。
 * 値はすべて架空。実在の顧客・カード・明細は使わない。
 */
module.exports = ({test, assert, gas}) => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const NOW = '2026-01-01T00:00:00+09:00';
  const blank = (n) => Array(n).fill('');
  const sheetHeader = (n, label) => { const row = blank(n); row[0] = label; return row; };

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

  // 「全部の定義」＝コードの定義の全部。「本番と同じ集まり」＝aeon_x8 を除いたもの。
  function allDefinitions() {
    return plain(gas.evaluate('ANNOTATED_FORMAT_SPECS_')).map((spec) => defFromSpec(spec));
  }

  function productionDefinitions() {
    return allDefinitions().filter((def) => def.formatId !== 'aeon_x8');
  }

  function detectWith(defs, rows, fileName) {
    return plain(gas.call('detectFormatWith',
      [defs, {name: '明細', rows: rows}, 'xlsx', fileName || '架空_202601.xlsx']));
  }

  function detectedIds(defs, rows, fileName) {
    return detectWith(defs, rows, fileName).map((candidate) => candidate.formatId);
  }

  const UCS_LABELS = ['支払方法コード', '支払方法', '利用日', '加盟店名称', '利用金額',
    '今回請求額', '備考', '区分', '摘要', 'メモ', '使用用途'];

  // UCS 形（11列・見出し1行目・C日付・D文字・E数）。width と空にする見出しを選べる。
  function ucsRows(options) {
    const settings = options || {};
    const width = settings.width || 11;
    const header = blank(width);
    for (let index = 0; index < Math.min(width, UCS_LABELS.length); index += 1) {
      header[index] = UCS_LABELS[index];
    }
    if (width > UCS_LABELS.length) header[width - 1] = '追加';
    (settings.empty || []).forEach((index) => { header[index] = ''; });
    const rows = [header];
    for (let line = 0; line < 5; line += 1) {
      const row = blank(width);
      row[0] = '01';
      row[1] = '1回';
      row[2] = 20251201 + line;
      row[3] = '架空ストア';
      row[4] = 1000 + line * 100;
      rows.push(row);
    }
    return rows;
  }

  // イオン形（1〜7行目が前置き・8行目が見出し・A数値YYMMDD・C文字・G数）。
  function aeonRows(options) {
    const settings = options || {};
    const width = settings.width || 10;
    const first = blank(width);
    ['ご利用カード', 'ご利用明細', 'ご利用日', 'ご利用先', 'ご利用金額']
      .forEach((label, index) => { first[index] = label; });
    (settings.empty || []).forEach((index) => { first[index] = ''; });
    const rows = [first];
    for (let index = 0; index < 6; index += 1) rows.push(blank(width));
    const header = blank(width);
    header[0] = 'ご利用日';
    header[1] = 'ご利用先';
    header[2] = '備考';
    header[6] = 'ご利用金額';
    for (let index = 7; index < width; index += 1) header[index] = '欄' + (index + 1);
    if (settings.headerPurpose) header[settings.headerPurpose - 1] = '使用用途';
    rows.push(header);
    const lineCount = settings.lineCount || 5;
    for (let line = 0; line < lineCount; line += 1) {
      const row = blank(width);
      row[0] = 20251201 + line;
      row[2] = '架空ストア';
      row[6] = settings.amountText ? '架空金額' : 1200 + line * 100;
      rows.push(row);
    }
    return rows;
  }

  // ---- §2 判定の語（5語中4語） -----------------------------------------

  test('fl 1: UCS の A1 が空でも 11 列は ucs_family だけに当たる', () => {
    const defs = allDefinitions();
    assert.deepEqual(detectedIds(defs, ucsRows({empty: [0]})), ['ucs_family']);
    assert.deepEqual(detectedIds(defs, ucsRows({})), ['ucs_family']);
  });

  test('fl 2: UCS は5語のどれか1つが空なら当たり、2つ空なら当たらない（S1）', () => {
    const defs = allDefinitions();
    for (let index = 0; index < 5; index += 1) {
      assert.deepEqual(detectedIds(defs, ucsRows({empty: [index]})), ['ucs_family'],
        '空にした見出し: ' + UCS_LABELS[index]);
    }
    assert.deepEqual(detectedIds(defs, ucsRows({empty: [0, 2]})), [],
      '残る語は 支払方法・加盟店名称・利用金額 の3つ');
  });

  test('fl 3: イオン系は ご利用カード が空でも、10列は aeon_x10、9列は aeon_x9 だけに当たる', () => {
    const defs = allDefinitions();
    assert.deepEqual(detectedIds(defs, aeonRows({width: 10, empty: [0]})), ['aeon_x10']);
    assert.deepEqual(detectedIds(defs, aeonRows({width: 9, empty: [0]})), ['aeon_x9']);
  });

  test('fl 4: イオン系の語が3つ（ご利用カードとご利用明細が空）なら当たらない（S1）', () => {
    const defs = allDefinitions();
    assert.deepEqual(detectedIds(defs, aeonRows({width: 10, empty: [0, 1]})), []);
    assert.deepEqual(detectedIds(defs, aeonRows({width: 9, empty: [0, 1]})), []);
  });

  test('fl 5: 語が4つでも、幅違い・列の型違いは当たらない（S2）', () => {
    const defs = allDefinitions();
    assert.deepEqual(detectedIds(defs, aeonRows({width: 11, empty: [0]})), [],
      '上限より1つ多い11列');
    assert.deepEqual(detectedIds(defs, aeonRows({width: 10, empty: [0], amountText: true})), [],
      'Gが文字');
    assert.deepEqual(detectedIds(defs, ucsRows({width: 12, empty: [0]})), [],
      'UCS の形で12列');
    assert.deepEqual(detectedIds(defs, ucsRows({width: 10, empty: [0]})), [],
      'UCS の形で10列');
  });

  test('fl 6: 語が4つの8列・用途Hはどの形式にも当たらず、5語なら aeon_x8 だけ（S4）', () => {
    const defs = allDefinitions();
    assert.deepEqual(detectedIds(defs, aeonRows({width: 8, empty: [0], headerPurpose: 8})), []);
    assert.deepEqual(detectedIds(defs, aeonRows({width: 8, headerPurpose: 8})), ['aeon_x8']);
  });

  test('fl 7: ほかの形式の表は自分の形式1つだけに当たる（S3）', () => {
    const defs = allDefinitions();

    const komeri = [blank(11)];
    ['ご利用日', 'ご利用先など', 'ご利用金額', '今回のご請求額', '使用用途']
      .forEach((label, index) => { komeri[0][index] = label; });
    for (let index = 5; index < 11; index += 1) komeri[0][index] = '欄' + (index + 1);
    for (let line = 0; line < 5; line += 1) {
      const row = blank(11);
      row[0] = 20251201 + line;
      row[2] = '架空ストア';
      row[3] = 1000 + line * 100;
      komeri.push(row);
    }
    assert.deepEqual(detectedIds(defs, komeri), ['komeri_family']);

    const rakuten = [blank(11)];
    ['利用日', '利用店名・商品名', '利用金額', '新規サイン', '使用用途', '支払方法', '備考']
      .forEach((label, index) => { rakuten[0][index] = label; });
    for (let index = 7; index < 11; index += 1) rakuten[0][index] = '欄' + (index + 1);
    for (let line = 0; line < 5; line += 1) {
      const row = blank(11);
      row[0] = 20251201 + line;
      row[1] = '架空ストア';
      row[4] = 1000 + line * 100;
      rakuten.push(row);
    }
    assert.deepEqual(detectedIds(defs, rakuten), ['rakuten_x11']);
    assert.equal(gas.call('matchesKeywords',
      [{name: '明細', rows: rakuten}, defFromSpec(annotated('ucs_family'))]), false,
    '楽天の表は 支払方法・利用日・利用金額 の3語だけ');

    const aupay = [blank(7)];
    ['ご利用者', '支払区分', '利用日', '利用店名', '利用金額', '備考', '使用用途']
      .forEach((label, index) => { aupay[0][index] = label; });
    for (let line = 0; line < 5; line += 1) {
      const row = blank(7);
      row[2] = 20251201 + line;
      row[3] = '架空ストア';
      row[4] = 1000 + line * 100;
      aupay.push(row);
    }
    assert.deepEqual(detectedIds(defs, aupay), ['aupay_family']);

    const jcb = [];
    for (let index = 0; index < 5; index += 1) jcb.push(blank(13));
    jcb.push(blank(13));
    ['ご利用者', 'カテゴリ', 'ご利用日', 'ご利用先など', '使用用途']
      .forEach((label, index) => { jcb[5][index] = label; });
    for (let index = 5; index < 13; index += 1) jcb[5][index] = '欄' + (index + 1);
    for (let line = 0; line < 5; line += 1) {
      const row = blank(13);
      row[2] = 20251201 + line;
      row[3] = '架空ストア';
      row[4] = 1000 + line * 100;
      jcb.push(row);
    }
    assert.deepEqual(detectedIds(defs, jcb), ['jcb_family']);
  });

  // ---- §3 installKeywordRelaxation --------------------------------------

  function newMaster() {
    gas.stubs.reset();
    gas.stubs.createSpreadsheet('master', {sheets: [
      {name: 'カード形式マスター', values: [sheetHeader(37, '形式ID')]}
    ]});
    gas.stubs.setActiveSpreadsheet('master');
    gas.call('setMasterSpreadsheetId', ['master']);
    return gas.stubs.getSpreadsheet('master').getSheetByName('カード形式マスター');
  }

  function masterValues() {
    return plain(gas.stubs.getSpreadsheet('master')
      .getSheetByName('カード形式マスター').getDataRange().getValues());
  }

  function actionOf(list, formatId) {
    return (list.filter((entry) => entry.formatId === formatId)[0] || {}).action;
  }

  function entryOf(list, formatId) {
    return list.filter((entry) => entry.formatId === formatId)[0] || {};
  }

  // 本番に残っている「minMatch 5」の版（コードの定義は 4 なので作り直す）。
  function relaxableSpec(id, overrides) {
    const spec = plain(annotated(id));
    spec.keywordRule.allOf[0].minMatch = 5;
    return Object.assign(spec, overrides || {});
  }

  function seedRelaxable(overridesById) {
    newMaster();
    ['ucs_family', 'aeon_x9', 'aeon_x10'].forEach((id) => {
      const spec = relaxableSpec(id, (overridesById || {})[id]);
      gas.call('installCardFormat', [fullSpec(spec)]);
    });
  }

  function enabledDef(id) {
    return plain(gas.call('loadFormatDefinitions', [{formatId: id, enabled: true}]))[0];
  }

  function versionsOf(id) {
    return plain(gas.call('loadFormatDefinitions', [{formatId: id}]));
  }

  test('fl 8: 見るだけ（引数なし・false・文字のtrue・1）は書かず、3つとも WOULD_RELAX（S5）', () => {
    seedRelaxable();
    const before = masterValues();
    for (const args of [[], [false], ['true'], [1]]) {
      gas.stubs.resetRoundTrips();
      const result = plain(gas.call('installKeywordRelaxation', args));
      assert.equal(gas.stubs.roundTrips().rangeWrites, 0, JSON.stringify(args));
      assert.equal(result.apply, false);
      for (const id of ['ucs_family', 'aeon_x9', 'aeon_x10']) {
        assert.equal(actionOf(result.formats, id), 'WOULD_RELAX', id);
        assert.equal(entryOf(result.formats, id).version, 1, id);
      }
    }
    assert.deepEqual(masterValues(), before);
  });

  test('fl 9: true で3つとも minMatch 4 の新しい版に入れ替わり、ほかの項目は元の版のまま（S7）', () => {
    seedRelaxable();
    const result = plain(gas.call('installKeywordRelaxation', [true]));
    for (const id of ['ucs_family', 'aeon_x9', 'aeon_x10']) {
      assert.equal(actionOf(result.formats, id), 'RELAXED', id);
      const versions = versionsOf(id);
      const oldVersion = versions.filter((entry) => !entry.enabled)[0];
      const newVersion = versions.filter((entry) => entry.enabled)[0];
      assert.ok(oldVersion && newVersion, id);
      assert.equal(oldVersion.version, 1, id);
      assert.equal(newVersion.version, 2, id);
      assert.equal(oldVersion.disabledReason, 'SUPERSEDED', id);
      assert.equal(newVersion.revisionReason, 'ENHANCEMENT', id);
      assert.equal(newVersion.keywordRule.allOf[0].minMatch, 4, id);
      assert.equal(oldVersion.keywordRule.allOf[0].minMatch, 5, id);
      const expectedKeywordRule = plain(oldVersion.keywordRule);
      expectedKeywordRule.allOf[0].minMatch = 4;
      assert.deepEqual(newVersion.keywordRule, expectedKeywordRule, id + ' / keywordRule');
      for (const field of ['columnProfile', 'exclusionRule', 'cardNameRule', 'billingRule',
        'sectionBreakRule', 'amountFallbackColumn', 'answers', 'purposeColumn',
        'dateColumn', 'merchantColumn', 'amountColumn', 'headerRow', 'dataStartRow',
        'countTotalRule', 'fileTypes', 'formatName', 'parserKind', 'dateAltColumn']) {
        assert.deepEqual(newVersion[field], oldVersion[field], id + ' / ' + field);
      }
    }
  });

  test('fl 10: 2回目の true は書かず、3つとも ALREADY_SET（S6）', () => {
    seedRelaxable();
    gas.call('installKeywordRelaxation', [true]);
    const before = masterValues();
    gas.stubs.resetRoundTrips();
    const second = plain(gas.call('installKeywordRelaxation', [true]));
    assert.equal(gas.stubs.roundTrips().rangeWrites, 0);
    assert.deepEqual(masterValues(), before);
    assert.equal(second.formats.length, 3);
    assert.ok(second.formats.every((entry) => entry.action === 'ALREADY_SET'),
      JSON.stringify(second.formats));
  });

  test('fl 11: 見込みと違う規則は UNEXPECTED_RULE で書かず、ほかの2つは処理する（S8）', () => {
    const cases = {
      '語が1つ違う': (rule) => { rule.allOf[0].keywords[0] = '架空の語'; },
      '語が6つ': (rule) => { rule.allOf[0].keywords.push('架空の語'); },
      'allOfが2条件': (rule) => {
        rule.allOf.push({maxRow: 1, keywords: ['架空の語'], minMatch: 1});
      },
      'anyOfに条件がある': (rule) => {
        rule.anyOf = [{maxRow: 1, keywords: ['架空の語'], minMatch: 1}];
      },
      'minMatchが3': (rule) => { rule.allOf[0].minMatch = 3; }
    };
    for (const label of Object.keys(cases)) {
      const spec = relaxableSpec('ucs_family');
      cases[label](spec.keywordRule);
      newMaster();
      gas.call('installCardFormat', [fullSpec(spec)]);
      const before = masterValues();
      gas.stubs.resetRoundTrips();
      const result = plain(gas.call('installKeywordRelaxation', [true]));
      assert.equal(actionOf(result.formats, 'ucs_family'), 'UNEXPECTED_RULE', label);
      assert.equal(gas.stubs.roundTrips().rangeWrites, 0, label + ' は書かない');
      assert.deepEqual(masterValues(), before, label + ' はマスターを変えない');
      if (label === 'minMatchが3') {
        assert.equal(entryOf(result.formats, 'ucs_family').minMatch, 3);
      }
    }

    // 1つが UNEXPECTED_RULE でも、ほかの2つは処理される。
    const broken = relaxableSpec('ucs_family');
    broken.keywordRule.allOf[0].keywords[0] = '架空の語';
    newMaster();
    gas.call('installCardFormat', [fullSpec(broken)]);
    gas.call('installCardFormat', [fullSpec(relaxableSpec('aeon_x9'))]);
    gas.call('installCardFormat', [fullSpec(relaxableSpec('aeon_x10'))]);
    const mixed = plain(gas.call('installKeywordRelaxation', [true]));
    assert.equal(actionOf(mixed.formats, 'ucs_family'), 'UNEXPECTED_RULE');
    assert.equal(actionOf(mixed.formats, 'aeon_x9'), 'RELAXED');
    assert.equal(actionOf(mixed.formats, 'aeon_x10'), 'RELAXED');
    assert.equal(enabledDef('ucs_family').version, 1);
    assert.equal(enabledDef('ucs_family').keywordRule.allOf[0].minMatch, 5);
    assert.equal(enabledDef('aeon_x9').version, 2);
    assert.equal(enabledDef('aeon_x10').version, 2);
  });

  test('fl 12: 有効な版が無い形式は NOT_INSTALLED で、無効な版を戻さない（S8）', () => {
    newMaster();
    const empty = plain(gas.call('installKeywordRelaxation', [true]));
    assert.equal(empty.formats.length, 3);
    assert.ok(empty.formats.every((entry) => entry.action === 'NOT_INSTALLED'),
      JSON.stringify(empty.formats));

    // 無効な aeon_x8 と、無効な ucs_family の版（minMatch 4）だけがあるマスター。
    // 後者は「有効な版だけを見る」ことを確かめる（拾うと ALREADY_SET になる）。
    newMaster();
    gas.call('installCardFormat', [Object.assign(fullSpec(annotated('aeon_x8')),
      {enabled: false})]);
    gas.call('installCardFormat', [Object.assign(fullSpec(annotated('ucs_family')),
      {enabled: false})]);
    const before = masterValues();
    gas.stubs.resetRoundTrips();
    const result = plain(gas.call('installKeywordRelaxation', [true]));
    assert.ok(result.formats.every((entry) => entry.action === 'NOT_INSTALLED'),
      JSON.stringify(result.formats));
    assert.equal(gas.stubs.roundTrips().rangeWrites, 0);
    assert.deepEqual(masterValues(), before, '行が1つも増えない');
    const x8 = versionsOf('aeon_x8');
    assert.equal(x8.length, 1);
    assert.equal(x8[0].enabled, false, '無効のまま');
    const ucs = versionsOf('ucs_family');
    assert.equal(ucs.length, 1);
    assert.equal(ucs[0].enabled, false, '無効の版を有効に戻さない');
  });

  test('fl 13: 本番だけが持つ項目（cardNameRule・exclusionRule の規則・maxRow）も新しい版に残る（S7）', () => {
    const spec = relaxableSpec('ucs_family', {
      cardNameRule: {sources: [{kind: 'sheetName', pattern: '^架空(\\d+)$'}]},
      exclusionRule: Object.assign({}, plain(annotated('ucs_family')).exclusionRule, {
        rules: [{id: 'extra_fake', target: 'row', match: 'contains', value: '架空の見出し'}]
      }),
      answers: {架空の質問: '架空の回答'}
    });
    // コードの定義（maxRow 1）と違うが、見込みどおりの形（整数）なので直してよい。
    spec.keywordRule.allOf[0].maxRow = 2;
    newMaster();
    gas.call('installCardFormat', [fullSpec(spec)]);
    const oldVersion = enabledDef('ucs_family');
    const result = plain(gas.call('installKeywordRelaxation', [true]));
    assert.equal(actionOf(result.formats, 'ucs_family'), 'RELAXED');
    const newVersion = enabledDef('ucs_family');
    assert.equal(newVersion.version, 2);
    assert.equal(newVersion.keywordRule.allOf[0].minMatch, 4);
    assert.equal(newVersion.keywordRule.allOf[0].maxRow, 2, '本番の maxRow を写す');
    assert.deepEqual(newVersion.cardNameRule, oldVersion.cardNameRule);
    assert.deepEqual(newVersion.cardNameRule.sources.map((source) => source.kind),
      ['sheetName']);
    assert.deepEqual(newVersion.exclusionRule, oldVersion.exclusionRule);
    assert.deepEqual(newVersion.exclusionRule.rules.map((rule) => rule.id), ['extra_fake']);
    assert.deepEqual(newVersion.answers, {架空の質問: '架空の回答'});
  });

  // ---- §4 予備（区切りの規則がある形式） -------------------------------

  function detectFile(defs, rows, fileName) {
    return plain(gas.call('detectFileFormat_', [defs,
      [{name: '明細', rows: rows}], 'xlsx', fileName,
      {origin: 'FILE', fileName: fileName, fileType: 'xlsx',
        targetSheetName: null, sourceId: 'fictional_file'}]));
  }

  const PURCHASE_NAME = '架空カード仕入れ専用_202601.xlsx';
  const PLAIN_NAME = '架空カード_202601.xlsx';

  test('fl 14: aeon_x9 の予備は幅8・用途なしで、区切りの規則とほかの列をそのまま写す', () => {
    const original = plain(defFromSpec(annotated('aeon_x9')));
    const before = plain(original);
    const variant = plain(gas.call('purposeAbsentVariant_', [original]));
    assert.ok(variant);
    assert.equal(variant.columnProfile.minColumns, 8);
    assert.equal(variant.columnProfile.maxColumns, 8);
    assert.equal(variant.purposeColumn, null);
    assert.equal(variant.purposeAbsentOf, 'aeon_x9');
    assert.equal(variant.formatId, original.formatId);
    assert.equal(variant.version, original.version);
    assert.deepEqual(variant.sectionBreakRule, original.sectionBreakRule);
    assert.equal(variant.dateColumn, original.dateColumn);
    assert.equal(variant.merchantColumn, original.merchantColumn);
    assert.equal(variant.amountColumn, original.amountColumn);
    assert.deepEqual(variant.keywordRule.allOf[0].keywords,
      original.keywordRule.allOf[0].keywords);
    assert.equal(variant.keywordRule.allOf[0].minMatch,
      original.keywordRule.allOf[0].minMatch);
    assert.deepEqual(plain(original), before, '元の定義を書き換えない');
    assert.equal(gas.call('purposeAbsentVariant_',
      [defFromSpec(annotated('docomo_family'))]), null, '幅が1つに決まらない形式は作らない');
  });

  test('fl 15: 8列・用途なしの予備は「仕入れ専用」のときだけ aeon_x9 で決まる（S8・S10）', () => {
    const production = productionDefinitions();
    const all = allDefinitions();

    // (a) 本番と同じ集まり・名前が「仕入れ専用」
    const a = detectFile(production, aeonRows({width: 8}), PURCHASE_NAME);
    assert.equal(a.status, 'RESOLVED');
    assert.equal(a.formatId, 'aeon_x9');
    assert.equal(a.purposeColumnAbsent, true);

    // (b) 同じ集まり・名前に「仕入れ専用」なし（S10）
    const b = detectFile(production, aeonRows({width: 8}), PLAIN_NAME);
    assert.equal(b.status, 'UNKNOWN_CARD_FORMAT');
    assert.equal('purposeColumnAbsent' in b, false);

    // (c) 全部の定義・名前が「仕入れ専用」→ 普通の判定で aeon_x8
    const c = detectFile(all, aeonRows({width: 8}), PURCHASE_NAME);
    assert.equal(c.status, 'RESOLVED');
    assert.equal(c.formatId, 'aeon_x8');
    assert.equal('purposeColumnAbsent' in c, false);

    // (d) 8行目に使用用途のセルがある
    const d = detectFile(production, aeonRows({width: 8, headerPurpose: 8}), PURCHASE_NAME);
    assert.equal(d.status, 'UNKNOWN_CARD_FORMAT');

    // (e) 7列
    const e = detectFile(production, aeonRows({width: 7}), PURCHASE_NAME);
    assert.equal(e.status, 'UNKNOWN_CARD_FORMAT');

    // (f) 8列で ご利用カード のセルが空（§2 と §4 の組み）
    const f = detectFile(production, aeonRows({width: 8, empty: [0]}), PURCHASE_NAME);
    assert.equal(f.status, 'RESOLVED');
    assert.equal(f.formatId, 'aeon_x9');
    assert.equal(f.purposeColumnAbsent, true);
  });

  // 見出しより上に明細3行、下に列構成の違う表（日付と金額が読める行2行）。
  function sectionRows() {
    const rows = aeonRows({width: 8, lineCount: 3});
    const section = blank(8);
    section[0] = '分割・ボーナス払い明細';
    rows.push(section);
    for (let line = 0; line < 2; line += 1) {
      const row = blank(10);
      row[0] = 20251210 + line;
      row[2] = '架空下段';
      row[6] = 5000 + line;
      row[9] = '下段' + line;
      rows.push(row);
    }
    return rows;
  }

  test('fl 16: 予備の形でも区切りの見出しで打ち切り、幅は上だけから数える（S9）', () => {
    const production = productionDefinitions();
    const rows = sectionRows();
    const result = detectFile(production, rows, PURCHASE_NAME);
    assert.equal(result.status, 'RESOLVED');
    assert.equal(result.formatId, 'aeon_x9');
    assert.equal(result.purposeColumnAbsent, true);

    const variant = Object.assign({}, defFromSpec(annotated('aeon_x9')), {purposeColumn: null});
    const parsed = plain(gas.call('parseFile', [{name: '明細', rows: rows}, variant,
      {customerId: 'C001', fileId: 'fictional_file', fileNameOriginal: PURCHASE_NAME}]));
    assert.equal(parsed.txs.length, 3, JSON.stringify(parsed.excludedRows));
    assert.equal(parsed.txs.every((tx) => tx.purpose === ''), true);
    assert.deepEqual(parsed.txs.map((tx) => tx.sourceRow), [9, 10, 11]);
    assert.equal(parsed.stop.reason, 'SECTION_BREAK');
    assert.equal(parsed.txs.some((tx) => String(tx.merchantOriginal).indexOf('架空下段') >= 0),
      false, '見出しより下の行を取引にしない');
    // 71 が実際に読む値（validation.scanTruncation = parsed.truncation）。
    assert.equal(parsed.truncation.ok, false);
    assert.equal(parsed.truncation.remainingCandidateRows, 2);
    assert.equal(parsed.remainingCandidateRows, 2);
    const truncation = plain(gas.call('checkScanTruncation',
      [Object.assign({}, parsed, {
        rows: rows,
        stopIndex: parsed.stop.stopIndex,
        stopReason: parsed.stop.reason,
        dateColumnIndex: gas.call('parserDateColumnIndex_', [variant]),
        amountColumnIndex: gas.call('parserColumnIndex_', ['G'])
      })]));
    assert.equal(truncation.ok, false);
    assert.equal(truncation.remainingCandidateRows, 2);
  });

  // ---- 取込の通し（fl 17） ----------------------------------------------
  function customerRow() {
    const row = blank(37);
    Object.assign(row, {
      0: 'C001', 1: '架空顧客', 2: 'TRUE', 3: 'folder1', 5: 'dest1', 7: '入力用シート',
      8: '取引先一覧', 9: 2, 10: 3, 11: 4, 12: 5, 13: 6, 14: 7, 15: '1.0',
      16: 'reviewer@example.com', 17: 'admin@example.com', 18: 0, 20: 'システム情報', 21: '',
      23: 0, 24: 0, 29: 1,
      30: JSON.stringify({row: 1, cells: [{column: 2, text: '利用日', match: 'exact'}]}),
      31: '{}', 32: '{}', 33: 8, 34: '取引先一覧', 35: 'CORPORATE', 36: ''
    });
    return row;
  }

  function dictRow() {
    const row = blank(18);
    Object.assign(row, {
      0: 'DICT_1', 1: '架空ストア', 2: '架空ストア', 3: '株式会社架空ストア',
      4: 'exact_original', 5: 1, 6: '', 7: '', 8: '', 9: 'TRUE',
      10: 'admin@example.com', 12: '2026-01-01T00:00:00+09:00', 13: 1,
      14: 'TRUE', 15: 'FALSE'
    });
    return row;
  }

  function importSetup(rows, describe) {
    const formatValues = plain(gas.evaluate('ANNOTATED_FORMAT_SPECS_'))
      .filter((spec) => spec.formatId !== 'aeon_x8')
      .map((spec) => gas.call('cardFormatRowValues_',
        [fullSpec(spec), 1, NOW, 'admin@example.com']));
    gas.stubs.reset();
    gas.stubs.createSpreadsheet('master', {sheets: [
      {name: '顧客マスター', values: [sheetHeader(37, '顧客ID'), customerRow()]},
      {name: 'カード形式マスター', values: [sheetHeader(37, '形式ID')].concat(formatValues)},
      {name: '使用用途補完マスター', values: [sheetHeader(10, 'ルールID'),
        Object.assign(blank(10), {0: 'PR1', 1: '架空', 2: '仕入れ', 3: 'TRUE'})]},
      {name: '共通取引先辞書', values: [sheetHeader(18, '辞書ID'), dictRow()]}
    ]});
    gas.stubs.setActiveSpreadsheet('master');
    gas.call('setMasterSpreadsheetId', ['master']);
    gas.call('provisionMasterSheets', []);
    gas.stubs.createSpreadsheet('dest1', {sheets: [
      {name: '入力用シート',
        values: [['', '利用日', 'freee取引先名', '摘要', '金額', 'メモ', '内部ID', '']],
        maxRows: 30, maxColumns: 8},
      {name: '取引先一覧', values: [['取引先']]}
    ]});
    gas.stubs.createSpreadsheet('txidx', {sheets: []});
    gas.stubs.createSpreadsheet('snap', {sheets: []});
    gas.evaluate(`
      SETTINGS.EXECUTION_TIMEOUT_SECONDS = 300;
      SETTINGS.SAFETY_MARGIN_SECONDS = 60;
      SETTINGS.TX_INDEX_SPREADSHEET_ID = 'txidx';
      SETTINGS.SNAPSHOT_SPREADSHEET_ID = 'snap';
      SETTINGS.SAMPLE_CORPUS_FOLDER_ID = 'corpus';
      SETTINGS.PARALLEL_WORK_FOLDER_ID = 'purchase-only-work-folder';
      SETTINGS.FAULT_INJECTION = null;
    `);
    gas.stubs.setActiveUser('admin@example.com');
    const fileId = 'fictional_source';
    gas.stubs.createFile(fileId, {
      name: describe || PLAIN_NAME, bytes: Buffer.from('FICTIONAL_XLSX_BYTES'),
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      lastUpdated: new Date(Date.now() - 3600 * 1000),
      createdTime: '2026-08-01T00:00:00Z',
      xlsxSheets: [{name: '明細', values: rows, maxRows: rows.length, maxColumns: 11}]
    });
    gas.stubs.createFolder('folder1', {fileIds: [fileId]});
    return fileId;
  }

  const destinationSheet = () => gas.stubs.getSpreadsheet('dest1').getSheetByName('入力用シート');
  const written = () => destinationSheet().getDataRange().getValues().slice(1)
    .filter((row) => row[6] !== '');

  // 取込の通しは、見出しより下の行の金額だけを空にして打切りだけを見る
  // （日付は残す ── 区切りが失われたら取引になってしまう行でなければ、
  // 「下の表を転記しない」ことを確かめた意味がない。日付と金額の両方が
  // 読めると 71 は SCAN_TRUNCATED で止まり転記まで進まないので、その形は
  // fl 17b で確かめる。打切りそのものは fl 16 で固定する）。
  function importRows() {
    const rows = sectionRows();
    for (let index = rows.length - 2; index < rows.length; index += 1) {
      rows[index][6] = '';
    }
    return rows;
  }

  test('fl 17: 「仕入れ専用」の8列は取り込まれ、全行が仕入れで、下の表は転記しない', () => {
    const rows = importRows();
    const fileId = importSetup(rows, PURCHASE_NAME);
    const report = plain(gas.call('runImport', [{}]));
    assert.equal(report.stoppedBy, null, JSON.stringify(report));
    const fileReport = report.customers[0].files[0];
    assert.equal(fileReport.outcome, 'WRITTEN', JSON.stringify(fileReport));
    assert.equal(fileReport.written, 3);
    assert.equal(plain(gas.call('openReviews', [{reviewType: 'FORMAT_UNKNOWN'}])).length, 0);
    const txRows = written();
    assert.equal(txRows.length, 3);
    assert.deepEqual(txRows.map((row) => row[3]), ['仕入れ', '仕入れ', '仕入れ']);
    assert.equal(JSON.stringify(txRows).indexOf('架空下段') >= 0, false, '下の表を転記しない');
    assert.equal(gas.call('getProcessLogRecord_', [fileId]).values[14], 'aeon_x9');
    assert.equal(plain(gas.call('openReviews', [{}])).length, 0);

    // 同じ表で名前に「仕入れ専用」が無ければ今どおり形式不明。
    importSetup(rows, PLAIN_NAME);
    const plainReport = plain(gas.call('runImport', [{}]));
    assert.equal(plainReport.stoppedBy, null, JSON.stringify(plainReport));
    assert.notEqual(plainReport.customers[0].files[0].outcome, 'WRITTEN');
    const reviews = plain(gas.call('openReviews', [{reviewType: 'FORMAT_UNKNOWN'}]));
    assert.equal(reviews.length, 1);
    assert.equal(written().length, 0);
  });

  test('fl 17b: 下の表の日付と金額が読める「仕入れ専用」は転記せず、打切りの要確認を1件だけ出す', () => {
    const fileId = importSetup(sectionRows(), PURCHASE_NAME);
    const report = plain(gas.call('runImport', [{}]));
    assert.equal(report.stoppedBy, null, JSON.stringify(report));
    const fileReport = report.customers[0].files[0];
    assert.notEqual(fileReport.outcome, 'WRITTEN', JSON.stringify(fileReport));
    assert.equal(fileReport.written, 0, JSON.stringify(fileReport));
    assert.equal(written().length, 0, '1行も転記しない');

    const scanType = gas.evaluate('REVIEW_TYPE.SCAN_TRUNCATED');
    const truncationReviews = plain(gas.call('openReviews', [{reviewType: scanType}]));
    assert.equal(truncationReviews.length, 1, JSON.stringify(truncationReviews));
    assert.equal(truncationReviews[0].fileId, fileId);
    assert.equal(plain(gas.call('openReviews',
      [{reviewType: gas.evaluate('REVIEW_TYPE.FORMAT_UNKNOWN')}])).length, 0,
    '形式不明の要確認は出さない');
  });
};
