'use strict';

/**
 * 「設定」→「freee のカード名」の補助科目のカード（仕様 §8・§9.3 の fcsu 1〜8）。
 * 値はすべて架空。本番の ID・名前は書かない。
 */
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {browserWorld} = require('./kw26-ui-helpers');
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = async () => { for (let i = 0; i < 24; i += 1) await Promise.resolve(); };
const settle = async () => { for (let i = 0; i < 8; i += 1) await tick(); };

module.exports = ({test, assert}) => {
  function asyncTest(name, fn) {
    if (process.argv[2] === '--case') { if (process.argv[3] === name) test(name, fn); }
    else test(name, () => assert.match(execFileSync(process.execPath, [__filename, '--case', name],
      {encoding: 'utf8', timeout: 30000}), /^CASE_DONE$/m));
  }

  const BOOTSTRAP = {
    actor: 'owner@example.invalid',
    isOwner: true,
    customers: [
      {customerId: 'K9001', customerName: '架空 太郎', canImport: true},
      {customerId: 'K9002', customerName: '架空 花子', canImport: true}
    ],
    importLanes: 1,
    maxFilesPerImport: 6,
    version: 'v-fake'
  };

  function startReply(overrides) {
    return Object.assign({
      ok: true,
      customerId: 'K9001',
      customerName: '架空 太郎',
      csv: {
        fileName: '勘定科目.csv',
        uploadedAt: '2026-11-15T10:00:00+09:00',
        uploadedBy: 'owner@example.invalid',
        accountCount: 5,
        candidateCount: 3
      },
      candidates: ['架空カードA', 'テストカード', 'visaカード'],
      subCards: [],
      subParent: '未払金',
      subParentAvailable: true,
      folders: [],
      orphans: [],
      version: 3
    }, overrides || {});
  }

  function subCard(kind, name, folderName) {
    return {
      kind,
      name,
      label: '未払金／' + name,
      folderName: folderName === undefined ? null : folderName
    };
  }

  function previewReply(overrides) {
    return Object.assign({
      ok: true,
      version: 3,
      token: 'tok-fake-sub-1',
      renameCount: 1,
      createCount: 1,
      skipCount: 0,
      placeholdersLeft: 1,
      items: [
        {accountName: '架空カードA', newFolderName: '架空カードA',
          action: 'CREATE', folderName: null, reason: null},
        {accountName: '未払金／見本カード', newFolderName: '見本カード',
          action: 'RENAME', folderName: '〇〇〇カード', reason: null}
      ]
    }, overrides || {});
  }

  function runReply(overrides) {
    return Object.assign({
      ok: true,
      items: [
        {accountName: '架空カードA', newFolderName: '架空カードA',
          action: 'CREATE', status: 'DONE', folderName: null, reason: null},
        {accountName: '未払金／見本カード', newFolderName: '見本カード',
          action: 'RENAME', status: 'DONE', folderName: '〇〇〇カード', reason: null}
      ],
      mapping: {status: 'SAVED', changed: 2},
      placeholdersLeft: 1,
      auditIncomplete: false
    }, overrides || {});
  }

  function world(extra, options) {
    const responses = Object.assign({
      webAppBootstrap: plain(BOOTSTRAP),
      webAppFreeeCardNamesStart: plain(startReply()),
      webAppFreeeCardNamesUploadCsv: {ok: true, version: 4, csv: startReply().csv, invalidMappings: []},
      webAppFreeeCardNamesSave: {ok: true, changed: 1, version: 4},
      webAppFreeeCardNamesSaveSubCards: plain({ok: true, version: 4, changed: true, subCardCount: 1}),
      webAppFreeeCardFoldersPreview: plain(previewReply()),
      webAppFreeeCardFoldersRun: plain(runReply()),
      webAppListFolder: {kind: 'FOLDERS', folders: [], files: []},
      webAppListDestinations: {destinations: []},
      webAppListReviews: {reviews: [], partnerTotal: 0, otherReviews: [], otherTotal: 0},
      webAppPartnerNames: {active: [], retired: []}
    }, extra || {});
    const w = browserWorld(responses, options || {});
    const steps = new w.Node('div');
    steps.className = 'steps';
    w.root.appendChild(steps);
    const workspace = new w.Node('main');
    workspace.className = 'workspace';
    w.root.appendChild(workspace);
    w.ui.el['settings-panel'].hidden = true;
    w.ui.state.isOwner = true;
    w.ui.state.customers = plain(BOOTSTRAP.customers);
    w.stepsNode = steps;
    w.workspaceNode = workspace;
    w.namedCalls = (name) => w.calls.filter((call) => call.name === name);
    w.startCalls = () => w.namedCalls('webAppFreeeCardNamesStart');
    w.subSaveCalls = () => w.namedCalls('webAppFreeeCardNamesSaveSubCards');
    w.saveCalls = () => w.namedCalls('webAppFreeeCardNamesSave');
    w.previewCalls = () => w.namedCalls('webAppFreeeCardFoldersPreview');
    w.notice = () => w.ids.notice.textContent;
    w.noticeKind = () => w.ids.notice.className.split(/\s+/).filter(Boolean).pop();
    w.noticeItems = () => w.ids.notice.children
      .filter((child) => child.tagName === 'UL')
      .reduce((items, list) => items.concat(list.children.map((item) => item.textContent)), []);
    w.open = async () => { w.ids['nav-settings'].fire('click'); await settle(); };
    w.freee = async () => {
      await w.open();
      w.ids['settings-view-freee-card'].fire('click');
      await settle();
    };
    w.choose = async (customerId) => {
      w.ids['freee-card-customer'].value = customerId;
      w.ids['freee-card-customer'].fire('change');
      await settle();
    };
    w.typeSub = (text) => { w.ids['freee-card-sub-input'].value = text; };
    w.chooseSubKind = async (value) => {
      const select = w.ids['freee-card-sub-kind'];
      select.value = value;
      select.fire('change');
      await settle();
    };
    w.clickSubSave = async () => {
      w.ids['freee-card-sub-save'].fire('click');
      await settle();
    };
    w.cancelConfirm = async () => {
      w.ids['confirm-cancel'].fire('click');
      await settle();
    };
    w.submitConfirm = async () => {
      w.ids['confirm-submit'].fire('click');
      await settle();
    };
    w.subRows = () => w.ui.el['freee-card-sub-list'].querySelectorAll('tr').slice(1);
    w.subRow = (name) => w.subRows().filter((row) =>
      row.children[0].textContent === name)[0] || null;
    w.subRemove = (name) => {
      const row = w.subRow(name);
      assert.ok(row, name + ' の行が無い');
      return row.querySelector('button');
    };
    w.folderLabels = () => w.ui.el['freee-card-folders-list'].children
      .filter((child) => child.tagName === 'LABEL');
    w.folderRow = (name) => w.folderLabels().filter((label) =>
      label.children[1].textContent === name)[0] || null;
    w.folderCheck = (name) => {
      const row = w.folderRow(name);
      assert.ok(row, name + ' の行が無い');
      return row.children[0];
    };
    w.folderNote = (name) => {
      const row = w.folderRow(name);
      assert.ok(row, name + ' の行が無い');
      return row.children.length > 2 ? row.children[2].textContent : '';
    };
    w.mapSelects = () => w.ui.el['freee-card-map'].querySelectorAll('select');
    w.mapRows = () => w.ui.el['freee-card-map'].querySelectorAll('tr').slice(1);
    w.save = async () => {
      w.ids['freee-card-save'].fire('click');
      await settle();
    };
    return w;
  }

  // fcsu 1
  asyncTest('fcsu 1: 補助科目の節の出方と見出しの番号', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    assert.ok(source.indexOf('3. 補助科目のカード（使っている顧客だけ）') >= 0);
    assert.ok(source.indexOf('4. カードのフォルダを用意する') >= 0);
    assert.ok(source.indexOf('5. カードフォルダと freee のカード名') >= 0);
    assert.equal(source.indexOf('3. カードのフォルダを用意する'), -1);
    assert.equal(source.indexOf('4. カードフォルダと freee のカード名'), -1);
    const csvAt = source.indexOf('id="freee-card-csv-section"');
    const subAt = source.indexOf('id="freee-card-sub-section"');
    const foldersAt = source.indexOf('id="freee-card-folders-section"');
    const mapAt = source.indexOf('id="freee-card-map-section"');
    assert.ok(csvAt >= 0 && subAt > csvAt && foldersAt > subAt && mapAt > foldersAt,
      '節の並びが CSV → 補助科目のカード → カードのフォルダ → 対応表 になっていない');
    [
      'カード名を、勘定科目ではなく「未払金」の補助科目（freee の取引先か品目）にしている顧客だけ、ここで登録します。',
      'freee の取引先（品目）の画面から、名前をそのままコピーして貼ってください。1 文字でも違うと、取り込むときに freee に新しい取引先（品目）ができます。'
    ].forEach((text) => assert.ok(source.indexOf(text) >= 0, text));

    const noCsv = world({
      webAppFreeeCardNamesStart: plain(startReply({csv: null, candidates: [], subCards: []}))
    });
    await noCsv.freee();
    await noCsv.choose('K9001');
    assert.equal(noCsv.ui.el['freee-card-sub-section'].hidden, true,
      'CSV が無いのに補助科目の節が出ている');

    const noParent = world({
      webAppFreeeCardNamesStart: plain(startReply({subCards: [], subParentAvailable: false}))
    });
    await noParent.freee();
    await noParent.choose('K9001');
    assert.equal(noParent.ui.el['freee-card-sub-section'].hidden, false);
    assert.equal(noParent.ids['freee-card-sub-warning'].hidden, false);
    assert.equal(noParent.ids['freee-card-sub-warning'].textContent,
      '登録した勘定科目 CSV に「未払金」がないため、使えません。');
    assert.equal(noParent.ids['freee-card-sub-input'].disabled, true);
    assert.equal(noParent.ids['freee-card-sub-save'].disabled, true);
    assert.equal(noParent.ids['freee-card-sub-list'].textContent, '登録はありません。');

    const ready = world({
      webAppFreeeCardNamesStart: plain(startReply({subCards: []}))
    });
    await ready.freee();
    await ready.choose('K9001');
    assert.equal(ready.ui.el['freee-card-sub-section'].hidden, false);
    assert.equal(ready.ids['freee-card-sub-warning'].hidden, true);
    assert.equal(ready.ids['freee-card-sub-input'].disabled, false);
    assert.equal(ready.ids['freee-card-sub-save'].disabled, false);
    assert.equal(ready.ids['freee-card-sub-list'].textContent, '登録はありません。');
    const kindSelect = ready.ids['freee-card-sub-kind'];
    assert.deepEqual(kindSelect.options.map((option) => option.value), ['PARTNER', 'ITEM']);
    assert.deepEqual(kindSelect.options.map((option) => option.textContent), ['取引先', '品目']);
    assert.equal(kindSelect.value, 'PARTNER');

    const listed = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金／見本カード', '未払金／見本品目'],
        subCards: [subCard('PARTNER', '見本カード'), subCard('ITEM', '見本品目')]
      }))
    });
    await listed.freee();
    await listed.choose('K9001');
    assert.equal(listed.subRow('見本カード').children[1].textContent, '取引先');
    assert.equal(listed.subRow('見本品目').children[1].textContent, '品目');
    assert.equal(listed.subRemove('見本カード').textContent, '外す');
    assert.equal(listed.subRemove('見本カード').disabled, false);

    // 古い返事（subCards・subParentAvailable が無い）でも落ちない。
    const oldReply = startReply();
    delete oldReply.subCards;
    delete oldReply.subParentAvailable;
    const old = world({webAppFreeeCardNamesStart: plain(oldReply)});
    await old.freee();
    await old.choose('K9001');
    assert.equal(old.ui.el['freee-card-sub-section'].hidden, false);
    assert.equal(old.ids['freee-card-sub-warning'].hidden, false);
    assert.equal(old.ids['freee-card-sub-save'].disabled, true);
    assert.equal(old.ids['freee-card-sub-list'].textContent, '登録はありません。');
  });

  // fcsu 2
  asyncTest('fcsu 2: 複数行の入力から送る一覧と確認の窓、種類の変更は入れ替える', async () => {
    const reply = startReply({
      candidates: ['架空カードA', '未払金／既存カード'],
      subCards: [subCard('PARTNER', '既存カード')]
    });
    const w = world({webAppFreeeCardNamesStart: plain(reply)});
    await w.freee();
    await w.choose('K9001');
    w.typeSub('\n  見本カード  \n既存カード\n見本カード\n別カード\n\n');
    await w.clickSubSave();
    assert.equal(w.ids['confirm-dialog'].open, true, '確認の窓が開いていない');
    assert.equal(w.ids['confirm-title'].textContent, '補助科目のカード');
    assert.equal(w.ids['confirm-intro'].textContent, [
      '架空 太郎に、次のカードを登録します。',
      '・見本カード（取引先）',
      '・別カード（取引先）',
      'freee にある名前と 1 文字も違わないことを確かめてください。'
    ].join('\n'));
    assert.equal(w.subSaveCalls().length, 0, '窓の確定前に送っている');
    await w.cancelConfirm();
    assert.equal(w.subSaveCalls().length, 0, '窓でやめたのに送っている');
    assert.equal(w.ui.state.freeeCardBusy, 0);
    assert.equal(w.ui.state.freeeCardMutating, false);

    await w.clickSubSave();
    assert.equal(w.ids['confirm-dialog'].open, true);
    await w.submitConfirm();
    assert.equal(w.subSaveCalls().length, 1);
    const args = w.subSaveCalls()[0].args;
    assert.deepEqual(plain(args), [
      'K9001',
      [
        {kind: 'PARTNER', name: '既存カード'},
        {kind: 'PARTNER', name: '見本カード'},
        {kind: 'PARTNER', name: '別カード'}
      ],
      3
    ]);

    // 同じ名前で種類が違うものは、2 件にせず、その位置で種類を替える（R12）。
    const changing = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金／見本カード', '未払金／後ろカード'],
        subCards: [subCard('PARTNER', '見本カード'), subCard('ITEM', '後ろカード')]
      }))
    });
    await changing.freee();
    await changing.choose('K9001');
    await changing.chooseSubKind('ITEM');
    assert.equal(changing.ids['freee-card-sub-kind'].value, 'ITEM');
    changing.typeSub('見本カード');
    await changing.clickSubSave();
    assert.equal(changing.ids['confirm-dialog'].open, true);
    assert.equal(changing.ids['confirm-intro'].textContent, [
      '架空 太郎に、次のカードを登録します。',
      '・見本カード（品目）',
      'freee にある名前と 1 文字も違わないことを確かめてください。'
    ].join('\n'));
    await changing.submitConfirm();
    assert.equal(changing.subSaveCalls().length, 1);
    assert.deepEqual(plain(changing.subSaveCalls()[0].args), [
      'K9001',
      [
        {kind: 'ITEM', name: '見本カード'},
        {kind: 'ITEM', name: '後ろカード'}
      ],
      3
    ]);

    // 同じ名前で同じ種類は足さない。
    const same = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金／既存カード'],
        subCards: [subCard('PARTNER', '既存カード')]
      }))
    });
    await same.freee();
    await same.choose('K9001');
    same.typeSub('既存カード');
    await same.clickSubSave();
    assert.equal(same.notice(), 'もう登録されています。');
    assert.equal(Boolean(same.ids['confirm-dialog'].open), false);
    assert.equal(same.subSaveCalls().length, 0);

    // 全角半角・大文字小文字だけが違う名前は、画面では 1 つにまとめない。
    const width = world({webAppFreeeCardNamesStart: plain(startReply({subCards: []}))});
    await width.freee();
    await width.choose('K9001');
    width.typeSub('カードA\nカードＡ\nカードa');
    await width.clickSubSave();
    assert.equal(width.ids['confirm-intro'].textContent, [
      '架空 太郎に、次のカードを登録します。',
      '・カードA（取引先）',
      '・カードＡ（取引先）',
      '・カードa（取引先）',
      'freee にある名前と 1 文字も違わないことを確かめてください。'
    ].join('\n'));
    await width.submitConfirm();
    assert.equal(width.subSaveCalls().length, 1);
    assert.deepEqual(plain(width.subSaveCalls()[0].args[1]), [
      {kind: 'PARTNER', name: 'カードA'},
      {kind: 'PARTNER', name: 'カードＡ'},
      {kind: 'PARTNER', name: 'カードa'}
    ]);
  });

  // fcsu 3
  asyncTest('fcsu 3: 使用中のカードは外せず、外すと送る一覧から消える', async () => {
    const w = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金／使用中カード', '未払金／外すカード'],
        subCards: [
          subCard('PARTNER', '使用中カード', '使用中フォルダ'),
          subCard('ITEM', '外すカード')
        ]
      }))
    });
    await w.freee();
    await w.choose('K9001');
    const inUseButton = w.subRemove('使用中カード');
    assert.equal(inUseButton.disabled, true);
    assert.ok(w.subRow('使用中カード').textContent.indexOf('「使用中フォルダ」で使用中') >= 0,
      w.subRow('使用中カード').textContent);
    assert.deepEqual(inUseButton.fire('click'), []);
    assert.equal(w.ids['confirm-dialog'].open, undefined);
    assert.equal(w.subSaveCalls().length, 0);

    const removeButton = w.subRemove('外すカード');
    assert.equal(removeButton.disabled, false);
    removeButton.fire('click');
    await settle();
    assert.equal(w.ids['confirm-dialog'].open, true);
    assert.equal(w.ids['confirm-title'].textContent, '補助科目のカード');
    assert.equal(w.ids['confirm-intro'].textContent,
      '「外すカード」の登録を外します。freee の取引先・品目は変わりません。');
    await w.cancelConfirm();
    assert.equal(w.subSaveCalls().length, 0);

    w.subRemove('外すカード').fire('click');
    await settle();
    assert.equal(w.ids['confirm-dialog'].open, true);
    await w.submitConfirm();
    assert.equal(w.subSaveCalls().length, 1);
    assert.deepEqual(plain(w.subSaveCalls()[0].args), [
      'K9001',
      [{kind: 'PARTNER', name: '使用中カード'}],
      3
    ]);
    assert.equal(w.notice(), '補助科目のカードを外しました。');
    assert.equal(w.noticeKind(), 'success');
  });

  // fcsu 4
  asyncTest('fcsu 4: 窓の間に顧客・版が変わったら送らず、作業中・未保存の変更では押せない', async () => {
    // 窓の間に顧客が変わった。
    const switched = world({
      webAppFreeeCardNamesStart: (customerId) => plain(customerId === 'K9002' ?
        startReply({customerId: 'K9002', customerName: '架空 花子', version: 9,
          candidates: [], subCards: []}) :
        startReply({subCards: []}))
    });
    await switched.freee();
    await switched.choose('K9001');
    switched.typeSub('見本カード');
    await switched.clickSubSave();
    assert.equal(switched.ids['confirm-dialog'].open, true);
    assert.equal(switched.ui.state.freeeCardMutating, false);
    await switched.choose('K9002');
    assert.equal(switched.ui.state.freeeCardCustomerId, 'K9002');
    await switched.submitConfirm();
    assert.equal(switched.subSaveCalls().length, 0, '窓の間に顧客が変わったのに送っている');
    assert.equal(switched.ui.state.freeeCardCustomerId, 'K9002');
    assert.equal(switched.ui.state.freeeCard.version, 9);
    assert.equal(switched.ui.state.freeeCardBusy, 0);
    assert.equal(switched.ui.state.freeeCardMutating, false);

    // 窓の間に版が変わった。
    let startCount = 0;
    const versioned = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return plain(startReply({version: startCount === 1 ? 3 : 9}));
      }
    });
    await versioned.freee();
    await versioned.choose('K9001');
    versioned.typeSub('見本カード');
    await versioned.clickSubSave();
    assert.equal(versioned.ids['confirm-dialog'].open, true);
    await versioned.choose('K9001');
    assert.equal(versioned.ui.state.freeeCard.version, 9);
    await versioned.submitConfirm();
    assert.equal(versioned.subSaveCalls().length, 0, '窓の間に版が変わったのに送っている');
    assert.equal(versioned.ui.state.freeeCard.version, 9);
    assert.equal(versioned.ui.state.freeeCardBusy, 0);
    assert.equal(versioned.ui.state.freeeCardMutating, false);

    // 下の表に未保存の変更があるときは押せない（送る時にも確かめる）。
    const unsaved = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金／見本カード'],
        subCards: [subCard('PARTNER', '見本カード')],
        folders: [
          {folderId: 'f-1', folderName: 'テストカード',
            savedAccountName: null, savedValid: false, suggestion: '架空カードA'}
        ]
      }))
    });
    await unsaved.freee();
    await unsaved.choose('K9001');
    const mapSelect = unsaved.mapSelects()[0];
    mapSelect.value = '未払金／見本カード';
    mapSelect.fire('change');
    await settle();
    assert.equal(unsaved.ids['freee-card-sub-save'].disabled, true);
    assert.equal(unsaved.subRemove('見本カード').disabled, true);
    assert.equal(unsaved.ids['freee-card-sub-hint'].textContent,
      '下の表に、まだ保存していない変更があります。先に［保存する］を押してください。');
    unsaved.ids['freee-card-sub-save'].disabled = false;
    unsaved.typeSub('新カード');
    unsaved.ids['freee-card-sub-save'].fire('click');
    await settle();
    assert.equal(Boolean(unsaved.ids['confirm-dialog'].open), false);
    assert.equal(unsaved.subSaveCalls().length, 0, '未保存の変更があるのに送っている');
    unsaved.subRemove('見本カード').disabled = false;
    unsaved.subRemove('見本カード').fire('click');
    await settle();
    assert.equal(Boolean(unsaved.ids['confirm-dialog'].open), false);
    assert.equal(unsaved.subSaveCalls().length, 0, '未保存の変更があるのに外している');

    // 窓の間に未保存の変更ができたら、確定しても送らない。
    const during = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金／見本カード'],
        subCards: [subCard('PARTNER', '見本カード')],
        folders: [
          {folderId: 'f-1', folderName: 'テストカード',
            savedAccountName: null, savedValid: false, suggestion: '架空カードA'}
        ]
      }))
    });
    await during.freee();
    await during.choose('K9001');
    during.typeSub('新カード');
    await during.clickSubSave();
    assert.equal(during.ids['confirm-dialog'].open, true);
    const duringSelect = during.mapSelects()[0];
    duringSelect.value = '未払金／見本カード';
    duringSelect.fire('change');
    await settle();
    await during.submitConfirm();
    assert.equal(during.subSaveCalls().length, 0, '窓の間の未保存の変更を確かめていない');
    assert.equal(during.ui.state.freeeCardBusy, 0);
    assert.equal(during.ui.state.freeeCardMutating, false);

    // 作業中は押せず、窓の間も作業中の印を付けない。送信中は押せない。
    const busy = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金／見本カード'],
        subCards: [subCard('PARTNER', '見本カード')]
      })),
      webAppFreeeCardNamesSaveSubCards: () => ({defer: true})
    });
    await busy.freee();
    await busy.choose('K9001');
    busy.typeSub('新カード');
    await busy.clickSubSave();
    assert.equal(busy.ids['confirm-dialog'].open, true);
    assert.equal(busy.ui.state.freeeCardBusy, 0, '窓の間も作業中のままになっている');
    assert.equal(busy.ui.state.freeeCardMutating, false);
    busy.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(busy.subSaveCalls().length, 1);
    assert.equal(busy.ui.state.freeeCardBusy, 1);
    assert.equal(busy.ui.state.freeeCardMutating, true);
    assert.equal(busy.ids['freee-card-sub-save'].disabled, true);
    assert.equal(busy.ids['freee-card-sub-input'].disabled, true);
    assert.equal(busy.ids['freee-card-sub-kind'].disabled, true);
    assert.equal(busy.subRemove('見本カード').disabled, true);
    assert.deepEqual(busy.ids['freee-card-sub-save'].fire('click'), []);
    await settle();
    assert.equal(busy.subSaveCalls().length, 1);
    busy.pending[0].reply(plain({ok: true, version: 4, changed: true, subCardCount: 2}));
    await settle();
    assert.equal(busy.ui.state.freeeCardBusy, 0);
    assert.equal(busy.ui.state.freeeCardMutating, false);
  });

  // fcsu 5
  asyncTest('fcsu 5: 失敗の文を全部出し、失敗では入力を残し、成功の後に読み直す', async () => {
    const base = world();
    const cardText = base.ui.TEXT.freeeCard;
    const sent = [
      {kind: 'PARTNER', name: '見本カード'},
      {kind: 'ITEM', name: '見本品目'}
    ];
    const cases = [
      ['NAME_INVALID', '「見本カード」の名前が空か、使えない文字を含んでいます。'],
      ['NAME_TOO_LONG', '「見本カード」の名前が長すぎます（取引先 255 文字・品目 30 文字まで）。'],
      ['NAME_UNUSABLE', '「見本カード」の名前は使えません（○を含む名前や、読み飛ばすフォルダと同じ名前）。'],
      ['DUPLICATE', '「見本カード」とよく似た名前が、もう一覧にあります。'],
      ['CONFLICT', '「見本カード」と同じ名前の勘定科目が CSV にあります。']
    ];
    cases.forEach(([reason, expected]) => {
      assert.equal(cardText.codeText('SUB_INVALID', {index: 0, reason}, sent), expected, reason);
    });
    assert.equal(cardText.codeText('SUB_INVALID', {index: 1, reason: 'NAME_TOO_LONG'}, []),
      '2 件目の名前が長すぎます（取引先 255 文字・品目 30 文字まで）。');
    assert.equal(cardText.codeText('SUB_INVALID', {index: null, reason: 'LIST_INVALID'}, sent),
      '補助科目のカードを登録できませんでした。');
    assert.equal(cardText.codeText('SUB_INVALID', {index: 0, reason: 'SOMETHING_NEW'}, sent),
      '補助科目のカードを登録できませんでした。');
    assert.equal(cardText.codeText('SUB_NO_PARENT'),
      '登録した勘定科目 CSV に「未払金」がないため、登録できません。');
    assert.equal(cardText.codeText('SUB_IN_USE',
      {name: '未払金／見本カード', folderName: '見本カード'}),
    '「未払金／見本カード」は「見本カード」で使っています。先に下の表で対応を変えて保存してください。');
    assert.equal(cardText.codeText('CSV_SUB_CONFLICT', {name: '未払金／見本カード'}),
      '新しい CSV の勘定科目「未払金／見本カード」が、補助科目のカードと同じ名前です。' +
      '先に補助科目のカードの登録を外してください。');
    assert.equal(cardText.codeText('CSV_SUB_PARENT_MISSING'),
      '新しい CSV に「未払金」がありません。補助科目のカードを使っているため、登録しませんでした。');

    // SUB_INVALID の失敗では、送った一覧の名前を出し、入力欄を残す。
    const failed = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金／既存カード'],
        subCards: [subCard('PARTNER', '既存カード')]
      })),
      webAppFreeeCardNamesSaveSubCards: plain({
        ok: false, code: 'SUB_INVALID', detail: {index: 1, reason: 'DUPLICATE'}
      })
    });
    await failed.freee();
    await failed.choose('K9001');
    failed.typeSub('見本カード');
    await failed.clickSubSave();
    await failed.submitConfirm();
    assert.equal(failed.subSaveCalls().length, 1);
    assert.equal(failed.notice(), '「見本カード」とよく似た名前が、もう一覧にあります。');
    assert.equal(failed.noticeKind(), 'error');
    assert.equal(failed.ids['freee-card-sub-input'].value, '見本カード');
    assert.equal(failed.startCalls().length, 1, '失敗なのに読み直している');
    assert.equal(failed.ui.state.freeeCardBusy, 0);
    assert.equal(failed.ui.state.freeeCardMutating, false);

    // 例外でも入力を残し、作業中の印を戻す。
    const rejected = world({
      webAppFreeeCardNamesStart: plain(startReply({subCards: []})),
      webAppFreeeCardNamesSaveSubCards: new Error('sub save failure')
    });
    await rejected.freee();
    await rejected.choose('K9001');
    rejected.typeSub('見本カード');
    await rejected.clickSubSave();
    await rejected.submitConfirm();
    assert.equal(rejected.subSaveCalls().length, 1);
    assert.equal(rejected.notice(), 'sub save failure');
    assert.equal(rejected.noticeKind(), 'error');
    assert.equal(rejected.ids['freee-card-sub-input'].value, '見本カード');
    assert.equal(rejected.ui.state.freeeCardBusy, 0);
    assert.equal(rejected.ui.state.freeeCardMutating, false);

    // 外すときの SUB_IN_USE の文。
    const inUse = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金／外すカード'],
        subCards: [subCard('ITEM', '外すカード')]
      })),
      webAppFreeeCardNamesSaveSubCards: plain({
        ok: false, code: 'SUB_IN_USE',
        detail: {name: '未払金／外すカード', folderName: '使用中フォルダ'}
      })
    });
    await inUse.freee();
    await inUse.choose('K9001');
    inUse.subRemove('外すカード').fire('click');
    await settle();
    await inUse.submitConfirm();
    assert.equal(inUse.notice(),
      '「未払金／外すカード」は「使用中フォルダ」で使っています。' +
      '先に下の表で対応を変えて保存してください。');
    assert.equal(inUse.noticeKind(), 'error');
    assert.equal(inUse.ui.state.freeeCardBusy, 0);
    assert.equal(inUse.ui.state.freeeCardMutating, false);

    // 成功の後は読み直し、入力欄を空にし、成功の知らせを出す。
    let startCount = 0;
    const success = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return plain(startCount === 1 ? startReply({subCards: []}) : startReply({
          candidates: ['架空カードA', '未払金／見本カード'],
          subCards: [subCard('PARTNER', '見本カード')],
          version: 4
        }));
      }
    });
    await success.freee();
    await success.choose('K9001');
    success.typeSub('見本カード');
    await success.clickSubSave();
    await success.submitConfirm();
    assert.equal(success.subSaveCalls().length, 1);
    assert.deepEqual(plain(success.subSaveCalls()[0].args), [
      'K9001', [{kind: 'PARTNER', name: '見本カード'}], 3
    ]);
    assert.equal(success.startCalls().length, 2, '成功の後に読み直していない');
    assert.deepEqual(plain(success.startCalls()[1].args), ['K9001']);
    assert.equal(success.notice(), '補助科目のカードを登録しました（1 件）。');
    assert.equal(success.noticeKind(), 'success');
    assert.equal(success.ids['freee-card-sub-input'].value, '');
    assert.equal(success.ui.state.freeeCard.version, 4);
    assert.ok(success.subRow('見本カード'), '読み直した一覧に出ていない');
    assert.equal(success.ui.state.freeeCardBusy, 0);
    assert.equal(success.ui.state.freeeCardMutating, false);

    // 読み直しに失敗しても、成功の知らせと読み直しの失敗の両方が残る。
    let failedStartCount = 0;
    const reloadFailed = world({
      webAppFreeeCardNamesStart: () => {
        failedStartCount += 1;
        return failedStartCount === 1 ? plain(startReply({subCards: []})) :
          {ok: false, code: 'NO_CSV'};
      }
    });
    await reloadFailed.freee();
    await reloadFailed.choose('K9001');
    reloadFailed.typeSub('見本カード');
    await reloadFailed.clickSubSave();
    await reloadFailed.submitConfirm();
    assert.equal(reloadFailed.startCalls().length, 2);
    assert.ok(reloadFailed.notice().indexOf('補助科目のカードを登録しました（1 件）。') >= 0,
      '成功の知らせが消えた: ' + reloadFailed.notice());
    assert.ok(reloadFailed.notice().indexOf('先に勘定科目 CSV を登録してください。') >= 0,
      '読み直しの失敗の知らせが消えた: ' + reloadFailed.notice());
    assert.equal(reloadFailed.ids['freee-card-sub-input'].value, '');
    assert.equal(reloadFailed.ui.state.freeeCardBusy, 0);
    assert.equal(reloadFailed.ui.state.freeeCardMutating, false);
  });

  // fcsu 6
  asyncTest('fcsu 6: フォルダの節はカード名で照合し、未払金を選べず、newFolderName を出す', async () => {
    const exists = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金', '未払金／見本カード'],
        subCards: [subCard('PARTNER', '見本カード')],
        folders: [
          {folderId: 'f-1', folderName: '見本カード',
            savedAccountName: null, savedValid: false, suggestion: null}
        ]
      }))
    });
    await exists.freee();
    await exists.choose('K9001');
    assert.equal(exists.folderCheck('未払金／見本カード').disabled, true);
    assert.equal(exists.folderNote('未払金／見本カード'), 'フォルダがあります');
    assert.equal(exists.folderCheck('未払金').disabled, true);
    assert.equal(exists.folderNote('未払金'), '補助科目のカードがあるので選べません');
    assert.equal(exists.folderCheck('架空カードA').disabled, false);
    exists.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.deepEqual(Array.from(exists.ui.state.freeeCardFolderPicks), ['架空カードA']);

    const w = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金', '未払金／見本カード'],
        subCards: [subCard('PARTNER', '見本カード')],
        folders: []
      })),
      webAppFreeeCardNamesFoldersPreview: plain(previewReply())
    });
    await w.freee();
    await w.choose('K9001');
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.deepEqual(Array.from(w.ui.state.freeeCardFolderPicks),
      ['架空カードA', '未払金／見本カード']);
    assert.equal(w.folderCheck('未払金').checked, false);
    w.ids['freee-card-folders-run'].fire('click');
    await settle();
    assert.equal(w.previewCalls().length, 1);
    assert.deepEqual(plain(w.previewCalls()[0].args[1]),
      ['架空カードA', '未払金／見本カード']);
    assert.equal(w.ids['confirm-dialog'].open, true);
    assert.equal(w.ids['confirm-title'].textContent, 'カードのフォルダを用意する');
    assert.equal(w.ids['confirm-intro'].textContent, [
      '架空 太郎の明細フォルダを、次のように変えます。顧客にも見えるフォルダです。',
      '',
      '名前を変える（1 件）',
      '・〇〇〇カード → 見本カード（freee：未払金／見本カード）',
      '新しく作る（1 件）',
      '・架空カードA',
      '',
      'freee のカード名の対応も一緒に保存します。',
      '初期名のまま残るフォルダ：1 個（消しません）'
    ].join('\n'));
    await w.cancelConfirm();
  });

  // fcsu 7
  asyncTest('fcsu 7: 対応の表に組の名前を出し、未払金を選んだ行に注意を出す', async () => {
    const w = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金', '未払金／見本カード', '架空カードA'],
        subCards: [subCard('PARTNER', '見本カード')],
        folders: [
          {folderId: 'f-1', folderName: '見本カード',
            savedAccountName: '未払金／見本カード', savedValid: true, suggestion: null},
          {folderId: 'f-2', folderName: '別フォルダ',
            savedAccountName: null, savedValid: false, suggestion: null}
        ]
      }))
    });
    await w.freee();
    await w.choose('K9001');
    const selects = w.mapSelects();
    assert.equal(selects.length, 2);
    assert.deepEqual(selects[0].options.map((option) => option.value),
      ['', '未払金', '未払金／見本カード', '架空カードA']);
    assert.deepEqual(selects[0].options.slice(1).map((option) => option.textContent),
      ['未払金', '未払金／見本カード', '架空カードA']);
    assert.equal(selects[0].value, '未払金／見本カード');
    assert.equal(w.mapRows()[0].children[2].textContent, '保存済み');

    const target = selects[1];
    target.value = '未払金';
    target.fire('change');
    await settle();
    assert.equal(w.mapRows()[1].children[2].textContent,
      'どのカードか分かりません。「未払金／（カード名）」を選んでください');
    assert.equal(w.ids['freee-card-save'].disabled, false, '注意だけで保存を止めている');
    await w.save();
    assert.equal(w.saveCalls().length, 1);
    assert.deepEqual(plain(w.saveCalls()[0].args[1]),
      [{folderName: '別フォルダ', accountName: '未払金'}]);

    // 補助のカードが無い顧客では、今までどおり「未払金」を注意しない。
    const plainReply = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['未払金', '架空カードA'],
        subCards: [],
        folders: [
          {folderId: 'f-1', folderName: '別フォルダ',
            savedAccountName: null, savedValid: false, suggestion: null}
        ]
      }))
    });
    await plainReply.freee();
    await plainReply.choose('K9001');
    const select = plainReply.mapSelects()[0];
    select.value = '未払金';
    select.fire('change');
    await settle();
    assert.equal(plainReply.mapRows()[0].children[2].textContent,
      '変更あり（まだ保存していません）');
  });

  // fcsu 8
  asyncTest('fcsu 8: freee 取込用の止めの文 3 つ', async () => {
    const w = world();
    const stopText = w.ui.freeeStopText;
    assert.equal(stopText({code: 'CARD_NAME_NEEDS_SUB'}),
      '入力用シートの B1 が「未払金」だけなので、どのカードか分かりません。' +
      '「未払金／（カード名）」の形にしてください。');
    assert.equal(stopText({
      code: 'CARD_SIDE_INVALID',
      count: 3,
      rows: [
        {importRow: 7, reason: 'CARD_SIDE_UNCLEAR'},
        {importRow: 12, reason: 'CARD_TAG_OCCUPIED'}
      ]
    }), 'カードの勘定科目と補助科目を分けられない行が 3 件あります（取込用の 7・12 行目）。' +
      '相手の勘定科目に「未払金／（カード名）」が入っていないか、' +
      '取込用シートの数式が変わっていないか確かめてください。');
    assert.equal(stopText({code: 'CARD_NAME_NOT_IN_FREEE', cardName: '見本カード', hasSubCards: true}),
      '入力用シートの B1（カード名）「見本カード」は、登録した勘定科目 CSV にも' +
      '補助科目のカードにもありません。freee の名前と同じにしてください（前後の空白・全角半角も同じに）。');
    assert.equal(stopText({code: 'CARD_NAME_NOT_IN_FREEE', cardName: '見本カード'}),
      '入力用シートの B1（カード名）「見本カード」は、登録した勘定科目 CSV にありません。' +
      'freee の勘定科目名と同じにしてください（前後の空白・全角半角も同じに）。');
  });

  // fcsu 9
  asyncTest('fcsu 9: 空の入力は「カード名を入れてください。」で、選んで元に戻すと未保存にならない', async () => {
    const empty = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金／見本カード'],
        subCards: [subCard('PARTNER', '見本カード')]
      }))
    });
    await empty.freee();
    await empty.choose('K9001');
    assert.equal(empty.ids['freee-card-sub-save'].disabled, false);
    await empty.clickSubSave();
    assert.equal(empty.notice(), 'カード名を入れてください。');
    assert.equal(empty.noticeKind(), 'info');
    assert.equal(Boolean(empty.ids['confirm-dialog'].open), false);
    assert.equal(empty.subSaveCalls().length, 0);
    empty.typeSub('   \n\n  ');
    await empty.clickSubSave();
    assert.equal(empty.notice(), 'カード名を入れてください。');
    assert.equal(empty.subSaveCalls().length, 0);

    const back = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金／見本カード', '未払金／別カード'],
        subCards: [subCard('PARTNER', '見本カード'), subCard('PARTNER', '別カード')],
        folders: [
          {folderId: 'f-1', folderName: 'テストカード',
            savedAccountName: '架空カードA', savedValid: true, suggestion: null}
        ]
      }))
    });
    await back.freee();
    await back.choose('K9001');
    assert.equal(back.mapSelects()[0].value, '架空カードA');
    assert.equal(back.ids['freee-card-sub-save'].disabled, false);
    assert.equal(back.subRemove('見本カード').disabled, false);
    const backPick = back.folderCheck('未払金／別カード');
    assert.equal(backPick.disabled, false);
    backPick.checked = true;
    backPick.fire('change');
    await settle();
    assert.equal(back.ids['freee-card-folders-run'].disabled, false);

    const backSelect = back.mapSelects()[0];
    backSelect.value = '未払金／見本カード';
    backSelect.fire('change');
    await settle();
    assert.equal(back.ids['freee-card-sub-save'].disabled, true);
    assert.equal(back.subRemove('見本カード').disabled, true);
    assert.equal(back.ids['freee-card-folders-run'].disabled, true);
    const resetSelect = back.mapSelects()[0];
    resetSelect.value = '架空カードA';
    resetSelect.fire('change');
    await settle();
    assert.equal(back.mapSelects()[0].value, '架空カードA');
    assert.equal(back.ids['freee-card-sub-save'].disabled, false, '元に戻しただけなのに押せない');
    assert.equal(back.subRemove('見本カード').disabled, false);
    assert.equal(back.ids['freee-card-folders-run'].disabled, false, '元に戻しただけなのに押せない');
    assert.equal(back.ids['freee-card-sub-hint'].textContent, '');

    const suggest = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['架空カードA', '未払金／見本カード', '未払金／別カード'],
        subCards: [subCard('PARTNER', '見本カード'), subCard('PARTNER', '別カード')],
        folders: [
          {folderId: 'f-1', folderName: 'テストカード',
            savedAccountName: null, savedValid: false, suggestion: '架空カードA'},
          {folderId: 'f-2', folderName: '別フォルダ',
            savedAccountName: null, savedValid: false, suggestion: null}
        ]
      }))
    });
    await suggest.freee();
    await suggest.choose('K9001');
    assert.equal(suggest.mapSelects()[0].value, '架空カードA');
    assert.equal(suggest.ids['freee-card-sub-save'].disabled, false);
    assert.equal(suggest.subRemove('見本カード').disabled, false);
    const suggestPick = suggest.folderCheck('未払金／別カード');
    suggestPick.checked = true;
    suggestPick.fire('change');
    await settle();
    assert.equal(suggest.ids['freee-card-folders-run'].disabled, false);
    const suggestSelect = suggest.mapSelects()[0];
    suggestSelect.value = '';
    suggestSelect.fire('change');
    await settle();
    assert.equal(suggest.ids['freee-card-sub-save'].disabled, false,
      '提案を（未設定）にしただけで未保存にしている');
    assert.equal(suggest.subRemove('見本カード').disabled, false);
    assert.equal(suggest.ids['freee-card-folders-run'].disabled, false);
    assert.equal(suggest.ids['freee-card-sub-hint'].textContent, '');

    const noParent = world({
      webAppFreeeCardNamesStart: plain(startReply({
        subParentAvailable: false,
        candidates: ['未払金／見本カード'],
        subCards: [subCard('PARTNER', '見本カード')]
      }))
    });
    await noParent.freee();
    await noParent.choose('K9001');
    assert.equal(noParent.ids['freee-card-sub-save'].disabled, true);
    assert.equal(noParent.subRemove('見本カード').disabled, false,
      '親の科目が CSV に無いと使っていないカードも外せない');
  });

  // fcsu 10
  asyncTest('fcsu 10: 対応の保存・CSV の差し替えの後に入力が残り、顧客を変えたときと登録成功の後は空になる', async () => {
    const w = world({
      webAppFreeeCardNamesStart: (customerId) => plain(customerId === 'K9002' ?
        startReply({customerId: 'K9002', customerName: '架空 花子', candidates: [], subCards: []}) :
        startReply({
          candidates: ['架空カードA', '未払金／見本カード'],
          subCards: [subCard('PARTNER', '見本カード')],
          folders: [
            {folderId: 'f-1', folderName: 'テストカード',
              savedAccountName: null, savedValid: false, suggestion: '架空カードA'}
          ]
        }))
    });
    await w.freee();
    await w.choose('K9001');
    w.typeSub('見本カード');
    await w.chooseSubKind('ITEM');
    const select = w.mapSelects()[0];
    select.value = '未払金／見本カード';
    select.fire('change');
    await settle();
    await w.save();
    assert.equal(w.saveCalls().length, 1);
    assert.equal(w.ids['freee-card-sub-input'].value, '見本カード', '対応の保存で入力が消えた');
    assert.equal(w.ids['freee-card-sub-kind'].value, 'ITEM', '対応の保存で種類が戻った');

    w.ids['freee-card-csv-file'].files = [{
      name: '新しい勘定科目.csv', size: 32,
      content: '勘定科目,表示名（決算書）\n架空カードA,未払金\n'
    }];
    w.ids['freee-card-csv-file'].fire('change');
    w.ids['freee-card-csv-upload'].fire('click');
    await settle();
    assert.equal(w.ids['confirm-dialog'].open, true);
    w.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(w.namedCalls('webAppFreeeCardNamesUploadCsv').length, 1);
    assert.equal(w.ids['freee-card-sub-input'].value, '見本カード', 'CSV の差し替えで入力が消えた');
    assert.equal(w.ids['freee-card-sub-kind'].value, 'ITEM', 'CSV の差し替えで種類が戻った');

    await w.choose('K9002');
    assert.equal(w.ids['freee-card-sub-input'].value, '', '顧客を変えても入力が残っている');
    assert.equal(w.ids['freee-card-sub-kind'].value, 'PARTNER', '顧客を変えても種類が残っている');

    let startCount = 0;
    const success = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return plain(startCount === 1 ? startReply({subCards: []}) : startReply({
          candidates: ['架空カードA', '未払金／見本カード'],
          subCards: [subCard('ITEM', '見本カード')],
          version: 4
        }));
      }
    });
    await success.freee();
    await success.choose('K9001');
    success.typeSub('見本カード');
    await success.chooseSubKind('ITEM');
    await success.clickSubSave();
    await success.submitConfirm();
    assert.equal(success.subSaveCalls().length, 1);
    assert.equal(success.ids['freee-card-sub-input'].value, '', '登録の成功後も入力が残っている');
    assert.equal(success.ids['freee-card-sub-kind'].value, 'PARTNER', '登録の成功後も種類が残っている');
  });

  // fcsu 11
  asyncTest('fcsu 11: ［外す］の窓の間に顧客・版が変わったら送らない', async () => {
    const switched = world({
      webAppFreeeCardNamesStart: (customerId) => plain(customerId === 'K9002' ?
        startReply({customerId: 'K9002', customerName: '架空 花子', version: 9,
          candidates: [], subCards: []}) :
        startReply({
          candidates: ['未払金／外すカード'],
          subCards: [subCard('ITEM', '外すカード')]
        }))
    });
    await switched.freee();
    await switched.choose('K9001');
    switched.subRemove('外すカード').fire('click');
    await settle();
    assert.equal(switched.ids['confirm-dialog'].open, true);
    await switched.choose('K9002');
    await switched.submitConfirm();
    assert.equal(switched.subSaveCalls().length, 0, '窓の間に顧客が変わったのに外している');
    assert.equal(switched.ui.state.freeeCardCustomerId, 'K9002');
    assert.equal(switched.ui.state.freeeCardBusy, 0);
    assert.equal(switched.ui.state.freeeCardMutating, false);

    let startCount = 0;
    const versioned = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return plain(startReply({
          version: startCount === 1 ? 3 : 9,
          candidates: ['未払金／外すカード'],
          subCards: [subCard('ITEM', '外すカード')]
        }));
      }
    });
    await versioned.freee();
    await versioned.choose('K9001');
    versioned.subRemove('外すカード').fire('click');
    await settle();
    assert.equal(versioned.ids['confirm-dialog'].open, true);
    await versioned.choose('K9001');
    assert.equal(versioned.ui.state.freeeCard.version, 9);
    await versioned.submitConfirm();
    assert.equal(versioned.subSaveCalls().length, 0, '窓の間に版が変わったのに外している');
    assert.equal(versioned.ui.state.freeeCardBusy, 0);
    assert.equal(versioned.ui.state.freeeCardMutating, false);
  });

  // fcsu 12
  asyncTest('fcsu 12: 顧客 A で入力したまま顧客 B を登録して続けて freee のカード名を開くと入力が空で種類が取引先', async () => {
    const w = world({
      webAppRegistrationStart: plain({
        ready: true,
        missing: [],
        categories: [{key: 'INDIVIDUAL', label: '個人', enabled: true},
          {key: 'CORPORATE', label: '法人', enabled: false}],
        customerFolders: [
          {folderId: 'reg-folder-2', folderName: '【代※現金シート】架空 花子',
            displayName: '架空 花子', registered: false}
        ]
      }),
      webAppRegistrationInspect: plain({
        status: 'READY',
        path: ['☆資料共有フォルダ', '令和8年分', '経費', 'クレジットカード支払い分'],
        statementFolderId: 'stmt-2',
        yearFolderId: 'year-2',
        reiwaYear: 8,
        fiscalYear: 2026,
        cardFolders: ['テストカード'],
        proposedName: '架空 花子',
        nameProblem: null,
        folderProblem: null,
        contract: {
          status: 'MATCHED',
          tabName: 'R8.契約内容',
          matchedCustomerId: 'K9002',
          entries: [{customerId: 'K9002', name: '架空 花子', usable: true, problem: null}]
        }
      }),
      webAppRegisterCustomer: plain({
        ok: true, customerId: 'K9002', customerName: '架空 花子',
        rowNumber: 4, alreadyRegistered: false
      }),
      webAppFreeeCardNamesStart: (customerId) => plain(customerId === 'K9002' ?
        startReply({customerId: 'K9002', customerName: '架空 花子',
          candidates: [], subCards: []}) :
        startReply({subCards: []}))
    });
    await w.freee();
    await w.choose('K9001');
    w.typeSub('見本カード');
    await w.chooseSubKind('ITEM');
    assert.equal(w.ids['freee-card-sub-input'].value, '見本カード');
    assert.equal(w.ids['freee-card-sub-kind'].value, 'ITEM');

    w.ids['settings-view-registration'].fire('click');
    await settle();
    const folderButton = w.ids['registration-folder-list'].children
      .filter((child) => child.tagName === 'BUTTON')
      .find((button) => button.textContent.indexOf('架空 花子') >= 0);
    assert.ok(folderButton, '顧客 B のフォルダが一覧に無い');
    folderButton.fire('click');
    await settle();
    assert.equal(w.ids['registration-submit'].disabled, false, '顧客 B を登録できない');
    w.ids['registration-submit'].fire('click');
    await settle();
    assert.equal(w.ids['confirm-dialog'].open, true, '確認の窓が出ていない');
    w.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(w.ui.state.registrationNextCustomerId, 'K9002');
    assert.equal(w.ids['registration-next'].hidden, false);
    w.ids['registration-next-freee-card'].fire('click');
    await settle();

    assert.equal(w.ui.state.settingsView, 'freee-card');
    assert.equal(w.ui.state.freeeCardCustomerId, 'K9002');
    assert.deepEqual(plain(w.startCalls()[w.startCalls().length - 1].args), ['K9002']);
    assert.equal(w.ids['freee-card-sub-input'].value, '',
      '顧客が変わったのに入力欄が残っている');
    assert.equal(w.ids['freee-card-sub-kind'].value, 'PARTNER',
      '顧客が変わったのに種類が残っている');
  });

  // fcsu 13
  asyncTest('fcsu 13: 入力と品目のまま別のカードを外すと入力と種類が残り、NAME_HAS_PARENT の文を出す', async () => {
    const base = world();
    const cardText = base.ui.TEXT.freeeCard;
    const sent = [{kind: 'PARTNER', name: '見本カード'}];
    assert.equal(cardText.codeText('SUB_INVALID', {index: 0, reason: 'NAME_HAS_PARENT'}, sent),
      '「見本カード」は「未払金／」を付けずに、カード名だけを入れてください。');
    assert.equal(cardText.codeText('SUB_INVALID', {index: 1, reason: 'NAME_HAS_PARENT'}, []),
      '2 件目は「未払金／」を付けずに、カード名だけを入れてください。');

    let startCount = 0;
    const w = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return plain(startCount === 1 ? startReply({
          candidates: ['未払金／外すカード', '未払金／残すカード'],
          subCards: [subCard('PARTNER', '外すカード'), subCard('ITEM', '残すカード')]
        }) : startReply({
          candidates: ['未払金／残すカード'],
          subCards: [subCard('ITEM', '残すカード')],
          version: 4
        }));
      },
      webAppFreeeCardNamesSaveSubCards: plain({
        ok: true, version: 4, changed: true, subCardCount: 1
      })
    });
    await w.freee();
    await w.choose('K9001');
    w.typeSub('見本カード');
    await w.chooseSubKind('ITEM');
    assert.equal(w.ids['freee-card-sub-kind'].value, 'ITEM');
    w.subRemove('外すカード').fire('click');
    await settle();
    assert.equal(w.ids['confirm-dialog'].open, true);
    await w.submitConfirm();
    assert.equal(w.subSaveCalls().length, 1);
    assert.equal(w.startCalls().length, 2, '外した後に読み直していない');
    assert.equal(w.ids['freee-card-sub-input'].value, '見本カード',
      '外しただけで入力が消えた');
    assert.equal(w.ids['freee-card-sub-kind'].value, 'ITEM',
      '外しただけで種類が戻った');
    assert.equal(w.ui.state.freeeCardSubKind, 'ITEM');
  });
};

if (require.main === module) {
  const tests = [];
  module.exports({assert: require('node:assert/strict'), test: (name, fn) => tests.push(fn)});
  Promise.resolve().then(() => tests[0]()).then(() => console.log('CASE_DONE'))
    .catch((error) => { console.error(error.stack); process.exitCode = 1; });
}
