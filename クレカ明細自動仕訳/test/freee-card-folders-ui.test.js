'use strict';

/**
 * 「設定」の「カードのフォルダを用意する」画面（仕様 1.0 の §9・§10.3 の fcfu 1〜10）。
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

  const CANDIDATES = ['架空カードA', 'テストカード', 'visaカード'];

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
      candidates: CANDIDATES.slice(),
      folders: [],
      orphans: [],
      version: 3
    }, overrides || {});
  }

  function previewReply(overrides) {
    return Object.assign({
      ok: true,
      version: 3,
      token: 'tok-fake-1',
      renameCount: 1,
      createCount: 1,
      skipCount: 1,
      placeholdersLeft: 2,
      items: [
        {accountName: '架空カードA', action: 'RENAME', folderName: '〇〇〇カード', reason: null},
        {accountName: 'テストカード', action: 'CREATE', folderName: null, reason: null},
        {accountName: 'visaカード', action: 'SKIP', folderName: '別フォルダ', reason: 'MAPPED_ELSEWHERE'}
      ]
    }, overrides || {});
  }

  function runReply(overrides) {
    return Object.assign({
      ok: true,
      items: [
        {accountName: '架空カードA', action: 'RENAME', status: 'DONE', reason: null, folderName: '〇〇〇カード'},
        {accountName: 'テストカード', action: 'CREATE', status: 'DONE', reason: null, folderName: null},
        {accountName: 'visaカード', action: 'SKIP', status: 'SKIPPED', reason: 'MAPPED_ELSEWHERE', folderName: '別フォルダ'}
      ],
      mapping: {status: 'SAVED', changed: 2},
      placeholdersLeft: 2,
      auditIncomplete: false
    }, overrides || {});
  }

  function world(extra, options) {
    const responses = Object.assign({
      webAppBootstrap: plain(BOOTSTRAP),
      webAppFreeeCardNamesStart: plain(startReply()),
      webAppFreeeCardNamesUploadCsv: {ok: true, version: 4, csv: startReply().csv, invalidMappings: []},
      webAppFreeeCardNamesSave: {ok: true, changed: 1, version: 4},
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
    w.previewCalls = () => w.namedCalls('webAppFreeeCardFoldersPreview');
    w.runCalls = () => w.namedCalls('webAppFreeeCardFoldersRun');
    w.notice = () => w.ids.notice.textContent;
    w.noticeKind = () => w.ids.notice.className.split(/\s+/).filter(Boolean).pop();
    w.noticeItems = () => w.ids.notice.children
      .filter((child) => child.tagName === 'UL')
      .reduce((items, list) => items.concat(list.children.map((item) => item.textContent)), []);
    w.open = async () => { w.ids['nav-settings'].fire('click'); await tick(); };
    w.freee = async () => {
      await w.open();
      w.ids['settings-view-freee-card'].fire('click');
      await tick();
    };
    w.choose = async (customerId) => {
      w.ids['freee-card-customer'].value = customerId;
      w.ids['freee-card-customer'].fire('change');
      await settle();
    };
    w.folderLabels = () => w.ui.el['freee-card-folders-list'].children
      .filter((child) => child.tagName === 'LABEL');
    w.folderNames = () => w.folderLabels().map((label) => label.children[1].textContent);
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
    w.toggle = async (name, checked) => {
      const check = w.folderCheck(name);
      check.checked = checked;
      check.fire('change');
      await settle();
    };
    w.clickRun = async () => {
      w.ids['freee-card-folders-run'].fire('click');
      await settle();
    };
    w.submitConfirm = async () => {
      w.ids['confirm-submit'].fire('click');
      await settle();
    };
    return w;
  }

  function allTags(node, out) {
    node.children.forEach((child) => { out.push(child.tagName); allTags(child, out); });
    return out;
  }

  // fcfu 1
  asyncTest('fcfu 1: CSV が無い・候補 0 件では節を出さず、候補を順に全部チェックなしで出し最初は押せない', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    assert.ok(source.indexOf('id="freee-card-folders-section"') >= 0);
    assert.ok(source.indexOf('id="freee-card-folders-heading"') >= 0);
    assert.ok(source.indexOf('id="freee-card-folders-all"') >= 0);
    assert.ok(source.indexOf('id="freee-card-folders-none"') >= 0);
    assert.ok(source.indexOf('id="freee-card-folders-list"') >= 0);
    assert.ok(source.indexOf('id="freee-card-folders-hint"') >= 0);
    assert.ok(source.indexOf('id="freee-card-folders-run"') >= 0);
    assert.ok(source.indexOf('4. カードのフォルダを用意する') >= 0);
    assert.ok(source.indexOf('5. カードフォルダと freee のカード名') >= 0);
    assert.equal(source.indexOf('4. カードフォルダと freee のカード名'), -1);
    const csvAt = source.indexOf('id="freee-card-csv-section"');
    const foldersAt = source.indexOf('id="freee-card-folders-section"');
    const mapAt = source.indexOf('id="freee-card-map-section"');
    assert.ok(csvAt >= 0 && foldersAt > csvAt && mapAt > foldersAt,
      '節の並びが CSV → カードのフォルダ → 対応表 になっていない');

    const noCsv = world({
      webAppFreeeCardNamesStart: plain(startReply({csv: null, candidates: [], folders: []}))
    });
    await noCsv.freee();
    await noCsv.choose('K9001');
    assert.equal(noCsv.ui.el['freee-card-folders-section'].hidden, true);

    const noCandidates = world({
      webAppFreeeCardNamesStart: plain(startReply({candidates: [], folders: []}))
    });
    await noCandidates.freee();
    await noCandidates.choose('K9001');
    assert.equal(noCandidates.ui.el['freee-card-folders-section'].hidden, true);
    assert.equal(noCandidates.folderLabels().length, 0);

    const w = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['visaカード', '架空カードA', 'テストカード'], folders: []
      }))
    });
    await w.freee();
    await w.choose('K9001');
    assert.equal(w.ui.el['freee-card-folders-section'].hidden, false);
    assert.deepEqual(w.folderNames(), ['visaカード', '架空カードA', 'テストカード']);
    w.folderNames().forEach((name) => {
      assert.equal(w.folderCheck(name).type, 'checkbox');
      assert.equal(w.folderCheck(name).checked, false, name + ' が最初から選ばれている');
      assert.equal(w.folderCheck(name).disabled, false);
      assert.equal(w.folderNote(name), '');
    });
    assert.equal(w.ids['freee-card-folders-run'].disabled, true);
    assert.equal(w.ids['freee-card-folders-hint'].textContent, 'カードを選んでください。');
  });

  // fcfu 2
  asyncTest('fcfu 2: フォルダがある候補・対応済みの候補は選べず理由を出し、すべて選ぶは選べる行だけを選ぶ', async () => {
    const reply = startReply({
      candidates: ['架空カードA', 'テストカード', 'VISAカード', '架空経費'],
      folders: [
        {folderId: 'f-1', folderName: '架空 カードA',
          savedAccountName: null, savedValid: false, suggestion: null},
        {folderId: 'f-2', folderName: '既存カード',
          savedAccountName: 'テストカード', savedValid: true, suggestion: null},
        {folderId: 'f-3', folderName: 'visaカード',
          savedAccountName: null, savedValid: false, suggestion: null}
      ]
    });
    const w = world({webAppFreeeCardNamesStart: plain(reply)});
    await w.freee();
    await w.choose('K9001');
    assert.equal(w.folderCheck('架空カードA').disabled, true);
    assert.equal(w.folderCheck('架空カードA').checked, false);
    assert.equal(w.folderNote('架空カードA'), 'フォルダがあります');
    assert.equal(w.folderCheck('テストカード').disabled, true);
    assert.equal(w.folderCheck('テストカード').checked, false);
    assert.equal(w.folderNote('テストカード'), '「既存カード」に対応済みです');
    assert.equal(w.folderCheck('VISAカード').disabled, true);
    assert.equal(w.folderNote('VISAカード'), 'フォルダがあります');
    assert.equal(w.folderCheck('架空経費').disabled, false);
    assert.equal(w.folderNote('架空経費'), '');

    assert.deepEqual(w.folderCheck('架空カードA').fire('change'), []);
    assert.equal(w.ui.state.freeeCardFolderPicks.size, 0);

    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.equal(w.ui.state.freeeCardFolderPicks.size, 1);
    assert.equal(w.ui.state.freeeCardFolderPicks.has('架空経費'), true);
    assert.equal(w.folderCheck('架空経費').checked, true);
    assert.equal(w.folderCheck('架空カードA').checked, false);
    assert.equal(w.folderCheck('テストカード').checked, false);
    assert.equal(w.folderCheck('VISAカード').checked, false);
    assert.equal(w.ids['freee-card-folders-hint'].textContent, '1 件を選んでいます。');
    assert.equal(w.ids['freee-card-folders-run'].disabled, false);

    w.ids['freee-card-folders-none'].fire('click');
    await settle();
    assert.equal(w.ui.state.freeeCardFolderPicks.size, 0);
    assert.equal(w.ids['freee-card-folders-run'].disabled, true);
    assert.equal(w.ids['freee-card-folders-hint'].textContent, 'カードを選んでください。');

    // 顧客を選び直すと選んだものは残らない（loadFreeeCardStart で空にする）。
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.equal(w.ui.state.freeeCardFolderPicks.size, 1);
    const switching = world({
      webAppFreeeCardNamesStart: (customerId) => plain(startReply({
        customerId,
        customerName: customerId === 'K9002' ? '架空 花子' : '架空 太郎',
        candidates: ['架空経費'],
        folders: []
      }))
    });
    await switching.freee();
    await switching.choose('K9001');
    switching.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.equal(switching.ui.state.freeeCardFolderPicks.size, 1);
    await switching.choose('K9002');
    assert.equal(switching.ui.state.freeeCardFolderPicks.size, 0);
    assert.equal(switching.folderCheck('架空経費').checked, false);

    // 顧客を空にすると resetFreeeCardState でも空になる。
    switching.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.equal(switching.ui.state.freeeCardFolderPicks.size, 1);
    switching.ids['freee-card-customer'].value = '';
    switching.ids['freee-card-customer'].fire('change');
    await settle();
    assert.equal(switching.ui.state.freeeCardFolderPicks.size, 0);
    assert.equal(switching.ui.el['freee-card-folders-section'].hidden, true);
  });

  // fcfu 3
  asyncTest('fcfu 3: 下見は 3 つ・実行は 4 つの引数で候補の順に送り、確認の窓の文を §9.3 のとおりにする', async () => {
    const w = world();
    await w.freee();
    await w.choose('K9001');
    await w.toggle('visaカード', true);
    await w.toggle('テストカード', true);
    await w.toggle('架空カードA', true);
    assert.equal(w.ids['freee-card-folders-hint'].textContent, '3 件を選んでいます。');
    await w.clickRun();

    const previews = w.previewCalls();
    assert.equal(previews.length, 1);
    assert.equal(previews[0].args.length, 3);
    assert.equal(previews[0].args[0], 'K9001');
    assert.deepEqual(plain(previews[0].args[1]), ['架空カードA', 'テストカード', 'visaカード']);
    assert.equal(typeof previews[0].args[2], 'number');
    assert.equal(previews[0].args[2], 3);
    assert.equal(w.ids['confirm-dialog'].open, true);
    assert.equal(w.ids['confirm-title'].textContent, 'カードのフォルダを用意する');
    assert.equal(w.ids['confirm-intro'].textContent, [
      '架空 太郎の明細フォルダを、次のように変えます。顧客にも見えるフォルダです。',
      '',
      '名前を変える（1 件）',
      '・〇〇〇カード → 架空カードA',
      '新しく作る（1 件）',
      '・テストカード',
      '変えない（1 件）',
      '・visaカード：「別フォルダ」に対応済みです',
      '',
      'freee のカード名の対応も一緒に保存します。',
      '初期名のまま残るフォルダ：2 個（消しません）'
    ].join('\n'));
    assert.equal(w.ui.state.freeeCardBusy, 0, '窓の間も作業中のままになっている');
    assert.equal(w.ui.state.freeeCardMutating, false);
    assert.equal(w.runCalls().length, 0, '確定の前に実行を呼んでいる');

    await w.submitConfirm();
    const runs = w.runCalls();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].args.length, 4);
    assert.equal(runs[0].args[0], 'K9001');
    assert.deepEqual(plain(runs[0].args[1]), ['架空カードA', 'テストカード', 'visaカード']);
    assert.equal(typeof runs[0].args[2], 'number');
    assert.equal(runs[0].args[2], 3);
    assert.equal(runs[0].args[3], 'tok-fake-1');

    // 0 件の見出しは出さない。
    const onlyRename = world({
      webAppFreeeCardFoldersPreview: plain(previewReply({
        renameCount: 1,
        createCount: 0,
        skipCount: 0,
        placeholdersLeft: 1,
        items: [
          {accountName: '架空カードA', action: 'RENAME', folderName: '〇〇〇カード', reason: null}
        ]
      }))
    });
    await onlyRename.freee();
    await onlyRename.choose('K9001');
    await onlyRename.toggle('架空カードA', true);
    await onlyRename.clickRun();
    assert.equal(onlyRename.ids['confirm-intro'].textContent, [
      '架空 太郎の明細フォルダを、次のように変えます。顧客にも見えるフォルダです。',
      '',
      '名前を変える（1 件）',
      '・〇〇〇カード → 架空カードA',
      '',
      'freee のカード名の対応も一緒に保存します。',
      '初期名のまま残るフォルダ：1 個（消しません）'
    ].join('\n'));
  });

  // fcfu 4
  asyncTest('fcfu 4: 確認の窓で取り消したら実行を呼ばず、窓の間に顧客が変わっても呼ばない', async () => {
    const cancelled = world();
    await cancelled.freee();
    await cancelled.choose('K9001');
    await cancelled.toggle('架空カードA', true);
    await cancelled.clickRun();
    assert.equal(cancelled.previewCalls().length, 1);
    assert.equal(cancelled.ids['confirm-dialog'].open, true);
    cancelled.ids['confirm-cancel'].fire('click');
    await settle();
    assert.equal(cancelled.runCalls().length, 0, '取り消したのに実行を呼んでいる');
    assert.equal(cancelled.ui.state.freeeCardBusy, 0);
    assert.equal(cancelled.ui.state.freeeCardMutating, false);
    assert.equal(cancelled.ids['confirm-dialog'].open, false);

    const switched = world({
      webAppFreeeCardNamesStart: (customerId) => plain(customerId === 'K9002' ?
        startReply({customerId: 'K9002', customerName: '架空 花子', version: 9}) :
        startReply())
    });
    await switched.freee();
    await switched.choose('K9001');
    await switched.toggle('架空カードA', true);
    await switched.clickRun();
    assert.equal(switched.ids['confirm-dialog'].open, true);
    assert.equal(switched.ui.state.freeeCardBusy, 0);
    assert.equal(switched.ui.state.freeeCardMutating, false);
    switched.ids['freee-card-customer'].value = 'K9002';
    switched.ids['freee-card-customer'].fire('change');
    await settle();
    assert.equal(switched.ui.state.freeeCardCustomerId, 'K9002');
    assert.equal(switched.ui.state.freeeCard.version, 9);
    await switched.submitConfirm();
    assert.equal(switched.runCalls().length, 0, '窓の間に顧客が変わったのに実行を呼んでいる');
    assert.equal(switched.ui.state.freeeCardCustomerId, 'K9002');
    assert.equal(switched.ui.state.freeeCard.version, 9);
    assert.equal(switched.ui.state.freeeCardBusy, 0);
    assert.equal(switched.ui.state.freeeCardMutating, false);
  });

  // fcfu 5
  asyncTest('fcfu 5: 成功の知らせは読み直しの後に出し、取込・記帳で同じ顧客なら一覧も読み直す', async () => {
    const successText = 'カードのフォルダを用意しました（名前の変更 1 件・新しく作成 1 件）。' +
      'freee のカード名の対応も保存しました。';
    let startCount = 0;
    const w = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return startCount === 1 ? plain(startReply()) : {defer: true};
      }
    });
    w.ui.state.selectedCustomerId = 'K9001';
    await w.freee();
    await w.choose('K9001');
    w.ui.state.selectedCustomerId = 'K9001';
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    await w.clickRun();
    assert.equal(w.ids['confirm-dialog'].open, true);
    w.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(w.runCalls().length, 1);
    assert.equal(w.startCalls().length, 2, '実行の後に読み直していない');
    assert.deepEqual(plain(w.startCalls()[1].args), ['K9001']);
    assert.equal(w.ui.state.freeeCardBusy, 2, '読み直しの間、作業中になっていない');
    assert.equal(w.notice().indexOf(successText), -1, '読み直しの前に知らせを出している');
    assert.equal(w.namedCalls('webAppListFolder').length, 0, '読み直しの前に一覧を読み直している');

    w.pending[0].reply(plain(startReply()));
    await settle();
    assert.equal(w.ui.state.freeeCardBusy, 0);
    assert.equal(w.ui.state.freeeCardMutating, false);
    assert.equal(w.ui.state.freeeCardFolderPicks.size, 0);
    assert.equal(w.notice(), successText);
    assert.equal(w.noticeKind(), 'success');
    const folderCalls = w.namedCalls('webAppListFolder');
    assert.equal(folderCalls.length, 1, '取込・記帳で同じ顧客なのに一覧を読み直していない');
    assert.deepEqual(plain(folderCalls[0].args), ['K9001', '']);

    // 取込・記帳で別の顧客を選んでいれば読み直さない。
    const other = world();
    other.ui.state.selectedCustomerId = 'K9002';
    await other.freee();
    await other.choose('K9001');
    other.ui.state.selectedCustomerId = 'K9002';
    other.ids['freee-card-folders-all'].fire('click');
    await settle();
    await other.clickRun();
    await other.submitConfirm();
    assert.equal(other.notice(), successText);
    assert.equal(other.namedCalls('webAppListFolder').length, 0,
      '取込・記帳で別の顧客なのに一覧を読み直している');

    // 現金だけの顧客は読み直さない。
    const cashOnly = world();
    await cashOnly.freee();
    await cashOnly.choose('K9001');
    cashOnly.ui.state.customers = [
      {customerId: 'K9001', customerName: '架空 太郎', canImport: true, cashOnly: true},
      {customerId: 'K9002', customerName: '架空 花子', canImport: true}
    ];
    cashOnly.ui.state.selectedCustomerId = 'K9001';
    cashOnly.ids['freee-card-folders-all'].fire('click');
    await settle();
    await cashOnly.clickRun();
    await cashOnly.submitConfirm();
    assert.equal(cashOnly.notice(), successText);
    assert.equal(cashOnly.namedCalls('webAppListFolder').length, 0,
      '現金だけの顧客なのに一覧を読み直している');

    // 読み直しが失敗しても、実行の結果は隠さない。
    let failedStartCount = 0;
    const reloadFailed = world({
      webAppFreeeCardNamesStart: () => {
        failedStartCount += 1;
        return failedStartCount === 1 ? plain(startReply()) : {ok: false, code: 'NO_CSV'};
      }
    });
    await reloadFailed.freee();
    await reloadFailed.choose('K9001');
    reloadFailed.ids['freee-card-folders-all'].fire('click');
    await settle();
    await reloadFailed.clickRun();
    await reloadFailed.submitConfirm();
    assert.equal(reloadFailed.startCalls().length, 2);
    assert.ok(reloadFailed.notice().indexOf(successText) >= 0,
      '読み直しに失敗すると実行の結果が隠れる: ' + reloadFailed.notice());
    assert.ok(reloadFailed.notice().indexOf('先に勘定科目 CSV を登録してください。') >= 0,
      '読み直しの失敗が隠れる: ' + reloadFailed.notice());
  });

  // fcfu 6
  asyncTest('fcfu 6: 途中までの知らせに理由・対応の失敗・監査の失敗を出し、計画どおりの SKIP は数えない', async () => {
    const allSelected = async (w) => {
      w.ids['freee-card-folders-all'].fire('click');
      await settle();
      await w.clickRun();
      await w.submitConfirm();
    };

    const partial = world({
      webAppFreeeCardFoldersRun: plain(runReply({
        items: [
          {accountName: '架空カードA', action: 'RENAME', status: 'DONE', reason: null, folderName: '〇〇〇カード'},
          {accountName: 'テストカード', action: 'CREATE', status: 'FAILED', reason: 'VERIFY_FAILED', folderName: null},
          {accountName: 'visaカード', action: 'SKIP', status: 'SKIPPED', reason: 'MAPPED_ELSEWHERE', folderName: '別フォルダ'}
        ],
        mapping: {status: 'SAVED', changed: 1}
      }))
    });
    await partial.freee();
    await partial.choose('K9001');
    await allSelected(partial);
    assert.equal(partial.noticeKind(), 'warning');
    assert.equal(partial.notice(),
      'カードのフォルダの用意が、途中までになりました（済み 1 件・できなかったもの 1 件）。' +
      'テストカード：変わったかを確かめられませんでした');
    assert.deepEqual(partial.noticeItems(), ['テストカード：変わったかを確かめられませんでした']);

    // SKIPPED でも計画の SKIP でなければ「できなかったもの」に数える。
    const skippedRename = world({
      webAppFreeeCardFoldersRun: plain(runReply({
        items: [
          {accountName: '架空カードA', action: 'RENAME', status: 'SKIPPED', reason: 'NOT_EMPTY', folderName: '〇〇〇カード'},
          {accountName: 'テストカード', action: 'CREATE', status: 'DONE', reason: null, folderName: null},
          {accountName: 'visaカード', action: 'SKIP', status: 'SKIPPED', reason: 'MAPPED_ELSEWHERE', folderName: '別フォルダ'}
        ],
        mapping: {status: 'SAVED', changed: 1}
      }))
    });
    await skippedRename.freee();
    await skippedRename.choose('K9001');
    await allSelected(skippedRename);
    assert.equal(skippedRename.noticeKind(), 'warning');
    assert.ok(skippedRename.notice().indexOf('（済み 1 件・できなかったもの 1 件）') >= 0,
      skippedRename.notice());
    assert.deepEqual(skippedRename.noticeItems(), ['架空カードA：フォルダにファイルが入っていました']);

    const mappingFailed = world({
      webAppFreeeCardFoldersRun: plain(runReply({mapping: {status: 'FAILED', code: 'STALE'}}))
    });
    await mappingFailed.freee();
    await mappingFailed.choose('K9001');
    await allSelected(mappingFailed);
    assert.equal(mappingFailed.noticeKind(), 'warning');
    assert.ok(mappingFailed.notice().indexOf('（済み 2 件・できなかったもの 0 件）') >= 0,
      mappingFailed.notice());
    assert.deepEqual(mappingFailed.noticeItems(),
      ['対応を保存できませんでした。下の表を確かめて［保存する］を押してください。']);

    const auditFailed = world({
      webAppFreeeCardFoldersRun: plain(runReply({auditIncomplete: true}))
    });
    await auditFailed.freee();
    await auditFailed.choose('K9001');
    await allSelected(auditFailed);
    assert.equal(auditFailed.noticeKind(), 'warning');
    assert.ok(auditFailed.notice().indexOf('（済み 2 件・できなかったもの 0 件）') >= 0,
      auditFailed.notice());
    assert.deepEqual(auditFailed.noticeItems(), ['監査ログの終わりの記録を書けませんでした。']);

    // §9.4 の理由の文。
    const reason = partial.ui.TEXT.freeeCard.folderReason;
    assert.equal(reason('AMBIGUOUS_NAME', null), 'よく似た名前の勘定科目が 2 つ以上あります');
    assert.equal(reason('NAME_UNUSABLE', null), 'フォルダの名前に使えません');
    assert.equal(reason('FOLDER_EXISTS', null), '同じ名前のフォルダがもうあります');
    assert.equal(reason('MAPPED_ELSEWHERE', '架空フォルダ'), '「架空フォルダ」に対応済みです');
    assert.equal(reason('TARGET_CHANGED', null), 'フォルダの名前が先に変わっていました');
    assert.equal(reason('NOT_EMPTY', null), 'フォルダにファイルが入っていました');
    assert.equal(reason('FILLED_DURING_RENAME', null),
      '名前を変えている間にファイルが入りました。中のファイルがこのカードのものかを確かめるまで、下の表の対応を保存しないでください');
    assert.equal(reason('CHECK_FAILED', null),
      '中にファイルが無いことを確かめられませんでした。中を確かめてください');
    assert.equal(reason('VERIFY_FAILED', null), '変わったかを確かめられませんでした');
    assert.equal(reason('LOCK_BUSY', null),
      'ほかの処理が動いていました。少し待ってから、もう一度選んで押してください');
    assert.equal(reason('DRIVE_ERROR', null), 'Google ドライブの操作に失敗しました');
    assert.equal(reason('TIME_BUDGET', null), 'まだ行っていません。もう一度選んで押してください');
    assert.equal(reason('STOPPED', null), 'まだ行っていません。もう一度選んで押してください');
    assert.equal(reason('SOMETHING_NEW', null), 'できませんでした（コード：SOMETHING_NEW）');
    assert.equal(reason(null, null), 'できませんでした（コード：UNKNOWN）');
  });

  // fcfu 7
  asyncTest('fcfu 7: 下の表に未保存の変更があれば押せず、自動の提案だけなら押せる', async () => {
    const suggested = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: CANDIDATES.slice(),
        folders: [
          {folderId: 'f-a', folderName: '架空カードA',
            savedAccountName: null, savedValid: false, suggestion: '架空カードA'}
        ]
      }))
    });
    await suggested.freee();
    await suggested.choose('K9001');
    await suggested.toggle('テストカード', true);
    assert.equal(suggested.ui.freeeCardChanges().length, 1, '提案が変更として出ていない');
    assert.equal(suggested.ids['freee-card-folders-run'].disabled, false,
      '自動の提案だけで押せなくなっている');
    assert.equal(suggested.ids['freee-card-folders-hint'].textContent, '1 件を選んでいます。');

    const mapSelect = suggested.ui.el['freee-card-map'].querySelectorAll('select')[0];
    assert.ok(mapSelect, '対応表の選択が無い');
    mapSelect.value = 'visaカード';
    mapSelect.fire('change');
    await settle();
    assert.equal(suggested.ids['freee-card-folders-run'].disabled, true,
      '未保存の変更があるのに押せる');
    assert.equal(suggested.ids['freee-card-folders-hint'].textContent,
      '下の表に、まだ保存していない変更があります。先に［保存する］を押してください。');
    await suggested.clickRun();
    assert.equal(suggested.previewCalls().length, 0);

    const removal = world({
      webAppFreeeCardNamesStart: plain(startReply({
        orphans: [{folderName: '架空カードZ', accountName: 'テストカード', valid: true}]
      }))
    });
    await removal.freee();
    await removal.choose('K9001');
    await removal.toggle('テストカード', true);
    assert.equal(removal.ids['freee-card-folders-run'].disabled, false);
    const orphanCheck = removal.ui.el['freee-card-orphans-list'].querySelectorAll('input')[0];
    assert.ok(orphanCheck, 'orphans のチェックが無い');
    orphanCheck.checked = true;
    orphanCheck.fire('change');
    await settle();
    assert.equal(removal.ids['freee-card-folders-run'].disabled, true,
      'orphans を外す未保存の変更があるのに押せる');
    assert.equal(removal.ids['freee-card-folders-hint'].textContent,
      '下の表に、まだ保存していない変更があります。先に［保存する］を押してください。');
    await removal.clickRun();
    assert.equal(removal.previewCalls().length, 0);
  });

  // fcfu 8
  asyncTest('fcfu 8: 作業中は全部押せず、失敗・例外の後は戻り、例外の後は読み直す', async () => {
    const deferred = world({webAppFreeeCardFoldersPreview: () => ({defer: true})});
    await deferred.freee();
    await deferred.choose('K9001');
    await deferred.toggle('架空カードA', true);
    deferred.ids['freee-card-folders-run'].fire('click');
    await settle();
    assert.equal(deferred.previewCalls().length, 1);
    assert.equal(deferred.ui.state.freeeCardBusy, 1);
    assert.equal(deferred.ui.state.freeeCardMutating, true);
    deferred.folderNames().forEach((name) => {
      assert.equal(deferred.folderCheck(name).disabled, true, name + ' が作業中に押せる');
    });
    assert.equal(deferred.ids['freee-card-folders-all'].disabled, true);
    assert.equal(deferred.ids['freee-card-folders-none'].disabled, true);
    assert.equal(deferred.ids['freee-card-folders-run'].disabled, true);
    deferred.pending[0].reply(plain(previewReply()));
    await settle();
    assert.equal(deferred.ui.state.freeeCardBusy, 0);
    assert.equal(deferred.ui.state.freeeCardMutating, false);
    assert.equal(deferred.ids['confirm-dialog'].open, true);
    assert.equal(deferred.ids['freee-card-folders-all'].disabled, false);
    assert.equal(deferred.ids['freee-card-folders-none'].disabled, false);
    deferred.ids['confirm-cancel'].fire('click');
    await settle();

    // 下見の ok: false と例外。
    const nothing = world({
      webAppFreeeCardFoldersPreview: plain({ok: false, code: 'NOTHING_TO_DO', detail: {items: []}})
    });
    await nothing.freee();
    await nothing.choose('K9001');
    await nothing.toggle('架空カードA', true);
    await nothing.clickRun();
    assert.equal(nothing.runCalls().length, 0);
    assert.equal(nothing.notice(), nothing.ui.TEXT.freeeCard.codes.NOTHING_TO_DO);
    assert.equal(nothing.noticeKind(), 'error');
    assert.equal(nothing.ui.state.freeeCardBusy, 0);
    assert.equal(nothing.ui.state.freeeCardMutating, false);
    assert.equal(nothing.ids['freee-card-folders-run'].disabled, false);
    assert.equal(nothing.ui.TEXT.freeeCard.codes.NOTHING_TO_DO,
      '用意するフォルダがありません（選んだカードは、もうフォルダがあるか、作れない名前です）。');
    assert.equal(nothing.ui.TEXT.freeeCard.codes.SELECTION_INVALID,
      '選んだカードを確かめられませんでした。顧客を選び直してください。');
    assert.equal(nothing.ui.TEXT.freeeCard.codes.CHANGED_SINCE_PREVIEW,
      '確認の後に明細フォルダの中が変わったため、何も変えませんでした。もう一度押してください。');

    const selectionInvalid = world({
      webAppFreeeCardFoldersPreview: plain({ok: false, code: 'SELECTION_INVALID'})
    });
    await selectionInvalid.freee();
    await selectionInvalid.choose('K9001');
    await selectionInvalid.toggle('架空カードA', true);
    await selectionInvalid.clickRun();
    assert.equal(selectionInvalid.notice(),
      '選んだカードを確かめられませんでした。顧客を選び直してください。');
    assert.equal(selectionInvalid.ui.state.freeeCardBusy, 0);
    assert.equal(selectionInvalid.ui.state.freeeCardMutating, false);

    const previewReject = world({
      webAppFreeeCardFoldersPreview: new Error('preview connection lost')
    });
    await previewReject.freee();
    await previewReject.choose('K9001');
    await previewReject.toggle('架空カードA', true);
    await previewReject.clickRun();
    assert.equal(previewReject.notice(), 'preview connection lost');
    assert.equal(previewReject.noticeKind(), 'error');
    assert.equal(previewReject.ui.state.freeeCardBusy, 0);
    assert.equal(previewReject.ui.state.freeeCardMutating, false);
    assert.equal(Boolean(previewReject.ids['confirm-dialog'].open), false);
    assert.equal(previewReject.ids['freee-card-folders-run'].disabled, false);

    // 実行の ok: false。
    const changed = world({
      webAppFreeeCardFoldersRun: plain({ok: false, code: 'CHANGED_SINCE_PREVIEW'})
    });
    await changed.freee();
    await changed.choose('K9001');
    await changed.toggle('架空カードA', true);
    await changed.clickRun();
    assert.equal(changed.ids['confirm-dialog'].open, true);
    await changed.submitConfirm();
    assert.equal(changed.runCalls().length, 1);
    assert.equal(changed.notice(), changed.ui.TEXT.freeeCard.codes.CHANGED_SINCE_PREVIEW);
    assert.equal(changed.noticeKind(), 'error');
    assert.equal(changed.ui.state.freeeCardBusy, 0);
    assert.equal(changed.ui.state.freeeCardMutating, false);
    assert.equal(changed.startCalls().length, 1, 'ok: false で読み直している');

    // 実行の間も押せない。
    const busyRun = world({webAppFreeeCardFoldersRun: () => ({defer: true})});
    await busyRun.freee();
    await busyRun.choose('K9001');
    await busyRun.toggle('架空カードA', true);
    await busyRun.clickRun();
    busyRun.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(busyRun.runCalls().length, 1);
    assert.equal(busyRun.ui.state.freeeCardBusy, 1);
    assert.equal(busyRun.ui.state.freeeCardMutating, true);
    busyRun.folderNames().forEach((name) => {
      assert.equal(busyRun.folderCheck(name).disabled, true);
    });
    assert.equal(busyRun.ids['freee-card-folders-all'].disabled, true);
    assert.equal(busyRun.ids['freee-card-folders-none'].disabled, true);
    assert.equal(busyRun.ids['freee-card-folders-run'].disabled, true);
    busyRun.pending[0].reply(plain(runReply({
      items: [
        {accountName: '架空カードA', action: 'RENAME', status: 'DONE', reason: null, folderName: '〇〇〇カード'},
        {accountName: 'visaカード', action: 'SKIP', status: 'SKIPPED', reason: 'MAPPED_ELSEWHERE', folderName: '別フォルダ'}
      ],
      mapping: {status: 'SAVED', changed: 1}
    })));
    await settle();
    assert.equal(busyRun.ui.state.freeeCardBusy, 0);
    assert.equal(busyRun.ui.state.freeeCardMutating, false);

    // 実行の例外の後は読み直してから知らせる。
    let startCount = 0;
    const runReject = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return startCount === 1 ? plain(startReply()) : {defer: true};
      },
      webAppFreeeCardFoldersRun: new Error('run connection lost')
    });
    await runReject.freee();
    await runReject.choose('K9001');
    await runReject.toggle('架空カードA', true);
    await runReject.clickRun();
    runReject.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(runReject.runCalls().length, 1);
    assert.equal(runReject.startCalls().length, 2, '例外の後に読み直していない');
    assert.equal(runReject.startCalls()[1].args[0], 'K9001');
    assert.equal(runReject.ui.state.freeeCardBusy, 2);
    assert.equal(runReject.ui.state.freeeCardMutating, true,
      '読み直しの間、顧客を選べる状態に戻している');
    assert.equal(runReject.notice().indexOf('run connection lost'), -1,
      '読み直しの前に知らせを出している');
    runReject.pending[0].reply(plain(startReply()));
    await settle();
    assert.equal(runReject.ui.state.freeeCardBusy, 0);
    assert.equal(runReject.notice(), 'run connection lost');
    assert.equal(runReject.noticeKind(), 'error');
  });

  // fcfu 9
  asyncTest('fcfu 9: 候補・フォルダ名・理由の名前を HTML として解釈しない', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', '81_WebAppUi.html'), 'utf8');
    assert.equal(source.includes('innerHTML'), false);

    const w = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: [evil + 'カード', 'テストカード'],
        folders: []
      })),
      webAppFreeeCardFoldersPreview: plain(previewReply({
        renameCount: 1,
        createCount: 1,
        skipCount: 0,
        placeholdersLeft: 0,
        items: [
          {accountName: evil + 'カード', action: 'RENAME', folderName: '〇〇〇カード', reason: null},
          {accountName: 'テストカード', action: 'CREATE', folderName: null, reason: null}
        ]
      })),
      webAppFreeeCardFoldersRun: plain(runReply({
        items: [
          {accountName: evil + 'カード', action: 'RENAME', status: 'FAILED', reason: 'VERIFY_FAILED', folderName: '〇〇〇カード'},
          {accountName: 'テストカード', action: 'CREATE', status: 'DONE', reason: null, folderName: null}
        ],
        mapping: {status: 'SAVED', changed: 1}
      }))
    });
    await w.freee();
    await w.choose('K9001');
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.ok(w.ui.el['freee-card-folders-list'].textContent.indexOf(evil + 'カード') >= 0);
    assert.equal(allTags(w.root, []).indexOf('IMG'), -1);
    assert.equal(allTags(w.root, []).indexOf('SCRIPT'), -1);

    await w.clickRun();
    assert.ok(w.ids['confirm-intro'].textContent.indexOf(evil + 'カード') >= 0);
    assert.equal(allTags(w.root, []).indexOf('IMG'), -1);
    await w.submitConfirm();
    assert.ok(w.notice().indexOf(evil + 'カード：変わったかを確かめられませんでした') >= 0,
      w.notice());
    assert.equal(allTags(w.root, []).indexOf('IMG'), -1);
    assert.equal(allTags(w.root, []).indexOf('SCRIPT'), -1);

    const noted = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: ['テストカード'],
        folders: [
          {folderId: 'f-evil', folderName: evil + 'フォルダ',
            savedAccountName: 'テストカード', savedValid: true, suggestion: null}
        ]
      }))
    });
    await noted.freee();
    await noted.choose('K9001');
    assert.equal(noted.folderNote('テストカード'),
      '「' + evil + 'フォルダ」に対応済みです');
    assert.equal(allTags(noted.root, []).indexOf('IMG'), -1);
  });

  // fcfu 10
  asyncTest('fcfu 10: 51 件選ぶと押せず 50 件に戻すと押せる', async () => {
    const names = Array.from({length: 51}, (_, index) =>
      '架空カード' + String(index + 1).padStart(2, '0'));
    const w = world({
      webAppFreeeCardNamesStart: plain(startReply({
        candidates: names,
        folders: [],
        csv: Object.assign({}, startReply().csv, {candidateCount: 51})
      }))
    });
    await w.freee();
    await w.choose('K9001');
    assert.equal(w.folderNames().length, 51);
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    assert.equal(w.ui.state.freeeCardFolderPicks.size, 51);
    assert.equal(w.ids['freee-card-folders-hint'].textContent,
      '1 回に選べるのは 50 件までです。');
    assert.equal(w.ids['freee-card-folders-run'].disabled, true);
    await w.clickRun();
    assert.equal(w.previewCalls().length, 0);

    await w.toggle(names[50], false);
    assert.equal(w.ui.state.freeeCardFolderPicks.size, 50);
    assert.equal(w.ids['freee-card-folders-hint'].textContent, '50 件を選んでいます。');
    assert.equal(w.ids['freee-card-folders-run'].disabled, false);
  });

  // fcfu 11
  asyncTest('fcfu 11: 実行の後の読み直しの間も顧客を選べず、知らせが必ず出て、読み直しの失敗後も作業中が 0 に戻る', async () => {
    const successText = 'カードのフォルダを用意しました（名前の変更 1 件・新しく作成 1 件）。' +
      'freee のカード名の対応も保存しました。';
    let startCount = 0;
    const w = world({
      webAppFreeeCardNamesStart: () => {
        startCount += 1;
        return startCount === 1 ? plain(startReply()) : {defer: true};
      }
    });
    await w.freee();
    await w.choose('K9001');
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    await w.clickRun();
    assert.equal(w.ids['confirm-dialog'].open, true);
    w.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(w.runCalls().length, 1);
    assert.equal(w.startCalls().length, 2);
    assert.equal(w.ui.state.freeeCardBusy, 2, '読み直しの間、作業中でない');
    assert.equal(w.ui.state.freeeCardMutating, true, '読み直しの間、顧客を選べる状態に戻している');
    assert.equal(w.ids['freee-card-customer'].disabled, true, '読み直しの間に顧客を選べる');
    assert.equal(w.ids['freee-card-customer'].value, 'K9001');
    w.ids['freee-card-customer'].value = 'K9002';
    w.ids['freee-card-customer'].fire('change');
    await settle();
    assert.equal(w.ui.state.freeeCardCustomerId, 'K9001', '読み直しの間に顧客が変わった');
    assert.equal(w.startCalls().length, 2, '読み直しの間に別の顧客を読み込んだ');
    w.ids['freee-card-customer'].value = 'K9001';
    w.pending[0].reply(plain(startReply()));
    await settle();
    assert.equal(w.ui.state.freeeCardBusy, 0);
    assert.equal(w.ui.state.freeeCardMutating, false);
    assert.equal(w.ids['freee-card-customer'].disabled, false);
    assert.equal(w.ui.state.freeeCardFolderPhase, '');
    assert.equal(w.notice(), successText, '知らせが無い: ' + w.notice());
    assert.equal(w.noticeKind(), 'success');

    // 読み直しが失敗しても、作業中が 0 に戻り知らせが出る。
    let failedCount = 0;
    const reloadFailed = world({
      webAppFreeeCardNamesStart: () => {
        failedCount += 1;
        return failedCount === 1 ? plain(startReply()) : {ok: false, code: 'NO_CSV'};
      }
    });
    await reloadFailed.freee();
    await reloadFailed.choose('K9001');
    reloadFailed.ids['freee-card-folders-all'].fire('click');
    await settle();
    await reloadFailed.clickRun();
    await reloadFailed.submitConfirm();
    assert.equal(reloadFailed.ui.state.freeeCardBusy, 0,
      '読み直しの失敗後に作業中が 0 に戻らない');
    assert.equal(reloadFailed.ui.state.freeeCardMutating, false);
    assert.equal(reloadFailed.ids['freee-card-customer'].disabled, false);
    assert.ok(reloadFailed.notice().indexOf(successText) >= 0,
      '読み直しが失敗すると知らせが消える: ' + reloadFailed.notice());

    // 読み直しの間に世代が変わっても、知らせは顧客名付きで必ず出る。
    let switchCount = 0;
    const switched = world({
      webAppFreeeCardNamesStart: (customerId) => {
        switchCount += 1;
        if (switchCount === 1) return plain(startReply());
        if (switchCount === 2) return {defer: true};
        return plain(startReply({
          customerId: customerId,
          customerName: customerId === 'K9002' ? '架空 花子' : '架空 太郎'
        }));
      }
    });
    await switched.freee();
    await switched.choose('K9001');
    switched.ids['freee-card-folders-all'].fire('click');
    await settle();
    await switched.clickRun();
    switched.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(switched.ui.state.freeeCardBusy, 2);
    // 画面からは変えられないが、世代が進んだ場合を直接作る。
    switched.ui.loadFreeeCardStart('K9002');
    await settle();
    switched.pending[0].reply(plain(startReply()));
    await settle();
    assert.ok(switched.notice().indexOf('（架空 太郎）：' + successText) >= 0,
      '知らせに顧客名が付かない、または知らせが無い: ' + switched.notice());
  });

  // fcfu 12
  asyncTest('fcfu 12: 読み直した結果に未保存の提案があれば warning と明細、例外の後も同じ、無ければ success', async () => {
    const successText = 'カードのフォルダを用意しました（名前の変更 1 件・新しく作成 1 件）。' +
      'freee のカード名の対応も保存しました。';
    const unsavedLine =
      '下の表に、まだ保存していない対応があります。確かめてから［保存する］を押してください。';
    const suggestionReply = startReply({
      folders: [{folderId: 'f-a', folderName: '架空カードA',
        savedAccountName: null, savedValid: false, suggestion: '架空カードA'}]
    });
    let count = 0;
    const w = world({
      webAppFreeeCardNamesStart: () => {
        count += 1;
        return count === 1 ? plain(startReply()) : plain(suggestionReply);
      }
    });
    await w.freee();
    await w.choose('K9001');
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    await w.clickRun();
    await w.submitConfirm();
    assert.equal(w.noticeKind(), 'warning', '未保存の提案があるのに success');
    assert.equal(w.notice(), successText + unsavedLine);
    assert.deepEqual(w.noticeItems(), [unsavedLine]);

    // 提案が無ければ success。
    const plainWorld = world();
    await plainWorld.freee();
    await plainWorld.choose('K9001');
    plainWorld.ids['freee-card-folders-all'].fire('click');
    await settle();
    await plainWorld.clickRun();
    await plainWorld.submitConfirm();
    assert.equal(plainWorld.noticeKind(), 'success');
    assert.equal(plainWorld.notice(), successText);
    assert.deepEqual(plainWorld.noticeItems(), []);

    // 例外の後も同じ明細を足し、前に「どこまで進んだか」を足す。
    let errorCount = 0;
    const failed = world({
      webAppFreeeCardNamesStart: () => {
        errorCount += 1;
        return errorCount === 1 ? plain(startReply()) : plain(suggestionReply);
      },
      webAppFreeeCardFoldersRun: new Error('run connection lost')
    });
    await failed.freee();
    await failed.choose('K9001');
    failed.ids['freee-card-folders-all'].fire('click');
    await settle();
    await failed.clickRun();
    await failed.submitConfirm();
    assert.equal(failed.noticeKind(), 'error');
    assert.equal(failed.notice(),
      'run connection lost' + 'どこまで進んだかは、下の表で確かめてください。' + unsavedLine);
    assert.deepEqual(failed.noticeItems(),
      ['どこまで進んだかは、下の表で確かめてください。', unsavedLine]);

    // mapping.status === 'FAILED' のときは、同じ意味の文を重ねない。
    let mappingCount = 0;
    const mappingFailed = world({
      webAppFreeeCardNamesStart: () => {
        mappingCount += 1;
        return mappingCount === 1 ? plain(startReply()) : plain(suggestionReply);
      },
      webAppFreeeCardFoldersRun: plain(runReply({mapping: {status: 'FAILED', code: 'STALE'}}))
    });
    await mappingFailed.freee();
    await mappingFailed.choose('K9001');
    mappingFailed.ids['freee-card-folders-all'].fire('click');
    await settle();
    await mappingFailed.clickRun();
    await mappingFailed.submitConfirm();
    assert.equal(mappingFailed.noticeKind(), 'warning');
    assert.deepEqual(mappingFailed.noticeItems(),
      ['対応を保存できませんでした。下の表を確かめて［保存する］を押してください。']);
  });

  // fcfu 13
  asyncTest('fcfu 13: 一覧の読み直しが失敗しても結果の知らせが残り、下見・実行の間は hint を作業中用にする', async () => {
    const successText = 'カードのフォルダを用意しました（名前の変更 1 件・新しく作成 1 件）。' +
      'freee のカード名の対応も保存しました。';
    const w = world({webAppListFolder: new Error('folder list failed')});
    w.ui.state.selectedCustomerId = 'K9001';
    await w.freee();
    await w.choose('K9001');
    w.ui.state.selectedCustomerId = 'K9001';
    w.ids['freee-card-folders-all'].fire('click');
    await settle();
    await w.clickRun();
    await w.submitConfirm();
    assert.equal(w.namedCalls('webAppListFolder').length, 1);
    assert.equal(w.noticeKind(), 'success');
    assert.equal(w.notice(), successText, '一覧の失敗の知らせに上書きされた: ' + w.notice());

    // 下見の間の hint。
    const previewPending = world({webAppFreeeCardFoldersPreview: () => ({defer: true})});
    await previewPending.freee();
    await previewPending.choose('K9001');
    await previewPending.toggle('架空カードA', true);
    previewPending.ids['freee-card-folders-run'].fire('click');
    await settle();
    assert.equal(previewPending.ui.state.freeeCardFolderPhase, 'PREVIEW');
    assert.equal(previewPending.ids['freee-card-folders-hint'].textContent,
      'フォルダを調べています…');
    previewPending.pending[0].reply(plain(previewReply()));
    await settle();
    assert.equal(previewPending.ids['confirm-dialog'].open, true);
    assert.equal(previewPending.ids['freee-card-folders-hint'].textContent,
      '1 件を選んでいます。');
    previewPending.ids['confirm-cancel'].fire('click');
    await settle();

    // 実行の間の hint。
    const runPending = world({webAppFreeeCardFoldersRun: () => ({defer: true})});
    await runPending.freee();
    await runPending.choose('K9001');
    await runPending.toggle('架空カードA', true);
    await runPending.clickRun();
    assert.equal(runPending.ids['confirm-dialog'].open, true);
    runPending.ids['confirm-submit'].fire('click');
    await settle();
    assert.equal(runPending.ui.state.freeeCardBusy, 1);
    assert.equal(runPending.ui.state.freeeCardFolderPhase, 'RUN');
    assert.equal(runPending.ids['freee-card-folders-hint'].textContent,
      'フォルダを用意しています。数分かかることがあります。このままお待ちください。');
    assert.equal(runPending.ids['freee-card-customer'].disabled, true);
    runPending.pending[0].reply(plain(runReply()));
    await settle();
    assert.equal(runPending.ui.state.freeeCardBusy, 0);
    assert.equal(runPending.ui.state.freeeCardFolderPhase, '');
    assert.equal(runPending.noticeKind(), 'success');
    assert.equal(runPending.notice(), successText);
  });
};

if (require.main === module) {
  const tests = [];
  module.exports({assert: require('node:assert/strict'), test: (name, fn) => tests.push(fn)});
  Promise.resolve().then(() => tests[0]()).then(() => console.log('CASE_DONE'))
    .catch((error) => { console.error(error.stack); process.exitCode = 1; });
}
