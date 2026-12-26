/**
 * Web アプリから呼ぶ関数だけは Apps Script の制約により末尾に `_` を付けない。
 *
 * 次の 1 値はまだ実機で測れていない（受入 11。取込が 6 分に当たって
 * 完走しなかった ── K-W11）。
 * - WEBAPP_IMPORT_BASE_TRIPS_
 *
 * 複数ファイル取込の安全値：
 * - WEBAPP_MAX_FILES_PER_IMPORT_ 1回で触る候補を6本に制限する。
 * - WEBAPP_IMPORT_FILE_FLOOR_MS_ 軽いファイルでも次の所要を60秒と見積もる。
 * - WEBAPP_IMPORT_FILE_FACTOR_ 見積所要の2倍を残して次のファイルを始める。
 */
// 要確認の一覧・1 押下・1 呼出しの上限（spec_webapp_bulk_reviews、2026-10-03）。
// 新しいカードの初回取込で 1 顧客 250 件超が実際に立ったので、その倍を 1 画面に
// 収める。確定はファイルごとにまとめ確定（55）へ渡し、時間は 55 の門が守るので、
// 以前の「1 件 74 往復 × 単価」の見積と 1 呼出し 8 件・1 ファイルの制限はやめた。
// **一覧と 1 押下の上限は同じ値にする** ── 画面に出ていない件は選べない。
var WEBAPP_MAX_DECISIONS_ = 500;
var WEBAPP_MAX_PER_CALL_ = 500;
var WEBAPP_REVIEW_LIST_LIMIT_ = 500;
// 2026-11-16 freee のカード名：複製に 3 往復（表の読取 1・B1 の書込 1・読み返し 1）。
var WEBAPP_IMPORT_BASE_TRIPS_ = 167;
var WEBAPP_IMPORT_TRIPS_PER_REVIEW_ = 7;
var WEBAPP_CLONE_TRIPS_ = 3;
var WEBAPP_TRIP_WORST_MS_ = 400;
var WEBAPP_DEADLINE_MS_ = 300000;
var WEBAPP_MAX_FILES_PER_IMPORT_ = 6;
// 「その他の要確認」をサーバー側でまとめて確定できる操作。
// 計上の 2 つは部品 55、対象外の 2 つは部品 57 へ渡す（下の EXCLUDE の表で分ける）。
var WEBAPP_OTHER_BATCH_CODES_ = ['POST_PRIOR_YEAR', 'POST_ZERO_AMOUNT',
  'EXCLUDE_PRIOR_YEAR', 'EXCLUDE'];
// 対象外の 2 つ。この 2 つだけが部品 57 の経路（`resolveReview` の `EXCLUDE`）を通る。
var WEBAPP_OTHER_EXCLUDE_CODES_ = ['EXCLUDE_PRIOR_YEAR', 'EXCLUDE'];
// 1へ戻すと従来の順次取込になる。3本以上は読取の枠が天井なので2本まで。
// 2026-10-17 の実機の受入で、2本は1本ずつより速くならなかった（呼出しごとの
// 頭の読取を2本ぶん払い、枠が天井になる。spec_parallel_import §6）ので1に戻した。
var WEBAPP_IMPORT_LANES_ = 1;
var WEBAPP_IMPORT_FILE_FLOOR_MS_ = 60000;
var WEBAPP_IMPORT_FILE_FACTOR_ = 2;
var WEBAPP_FORMAT_FILE_WORST_MS_ = 20000;
var WEBAPP_FORMAT_SIBLING_LIMIT_ = 6;
var WEBAPP_FORMAT_REQUEUE_LIMIT_ = 6;
var WEBAPP_FORMAT_PREVIEW_ROWS_ = 50;
var WEBAPP_FORMAT_GRID_ROWS_ = 30;
var WEBAPP_FORMAT_GRID_COLUMNS_ = 26;
function webAppFormatNowMs_() { return Date.now(); }

function webAppFormatContext_(customerId, folderId, fileId, operation) {
  var scope = authorize(ROLE.SYSTEM_ADMIN, customerId, {operation: 'WEBAPP:' + operation});
  var customer = scope.customers[0];
  var folder = webAppDirectChildFolder_(customer, folderId);
  var files = webAppCardFolderFiles_(folder);
  var file = files.filter(function(item) {
    return String(item.getId()) === String(fileId);
  })[0];
  if (!file) throw new AuthorizationError('選択されたファイルはこのフォルダにありません。');
  var review = openReviews({fileId: String(fileId), reviewType: 'FORMAT_UNKNOWN'})
    .filter(function(item) { return String(item.customerId) === String(customerId); })[0];
  if (!review) return {ok: false, code: 'NOT_FORMAT_UNKNOWN'};
  return {ok: true, customer: customer, customerId: String(customerId), folder: folder,
    file: file, fileId: String(fileId), fileName: String(file.getName()),
    review: review, actor: scope.userEmail};
}

function webAppExplainUnknownFile(customerId, folderId, fileId, baseFormatId) {
  return webAppInvoke_(function() {
    var context = webAppFormatContext_(customerId, folderId, fileId, '形式診断');
    return context.ok ? formatExplainUnknown_(context, baseFormatId) : context;
  });
}

function webAppPreviewFormat(customerId, folderId, fileId, answers) {
  return webAppInvoke_(function() {
    var context = webAppFormatContext_(customerId, folderId, fileId, '形式試し読み');
    return context.ok ? formatPreview_(context, answers || {}).response : context;
  });
}

function webAppSaveFormat(customerId, folderId, fileId, answers, previewHash) {
  return webAppInvoke_(function() {
    var startedAt = webAppFormatNowMs_();
    var context = webAppFormatContext_(customerId, folderId, fileId, '形式保存');
    return context.ok ? formatSave_(context, answers || {}, previewHash, startedAt) : context;
  });
}

function webAppRequeueFormatFiles(customerId, folderId, fileIds) {
  return webAppInvoke_(function() {
    var startedAt = webAppFormatNowMs_();
    var scope = authorize(ROLE.SYSTEM_ADMIN, customerId, {operation: 'WEBAPP:再検査へ戻す'});
    var folder = webAppDirectChildFolder_(scope.customers[0], folderId);
    var files = webAppCardFolderFiles_(folder);
    var byId = Object.create(null);
    files.forEach(function(file) { byId[String(file.getId())] = file; });
    var ids = Array.isArray(fileIds) ? fileIds.map(String) : [];
    var selected = ids.slice(0, WEBAPP_FORMAT_REQUEUE_LIMIT_);
    var requeued = [], skipped = [], remaining = ids.slice(WEBAPP_FORMAT_REQUEUE_LIMIT_);
    var defs = formatActiveDefinitions_();
    for (var index = 0; index < selected.length; index += 1) {
      var id = selected[index];
      if (webAppFormatNowMs_() - startedAt + WEBAPP_FORMAT_FILE_WORST_MS_ >
          WEBAPP_DEADLINE_MS_) {
        remaining = selected.slice(index).concat(remaining); break;
      }
      var file = byId[id];
      try {
      var review = openReviews({fileId: id, reviewType: 'FORMAT_UNKNOWN'})
        .filter(function(item) { return String(item.customerId) === String(customerId); })[0];
      if (!file || !review) {
        skipped.push({fileId: id, code: 'NOT_FORMAT_UNKNOWN'}); continue;
      }
      var fileName = String(file.getName());
      var read = readFile(id, fileName,
        {expectedKeywords: detectionKeywordUnion_(defs)});
      var verdict = formatDetectRead_(defs, read, fileName, id);
      if (verdict.status !== 'RESOLVED') {
        skipped.push({fileId: id, code: verdict.status === 'UNKNOWN_CARD_FORMAT' ?
          'STILL_UNKNOWN' : 'AMBIGUOUS'}); continue;
      }
      resolveFileReview(review.reviewId, 'REGISTER_FORMAT',
        {role: ROLE.SYSTEM_ADMIN, actor: scope.userEmail});
      rewindFileForReimport_(id);
      appendAudit({type: 'FORMAT_REQUEUE', actor: scope.userEmail,
        targetType: 'FILE', targetId: id, customerId: String(customerId),
        before: {fileState: 'VALIDATING'},
        after: {fileState: 'DISCOVERED', formatId: verdict.formatId}, reason: 'WEBAPP'});
      requeued.push({fileId: id, fileName: fileName, formatId: verdict.formatId});
      } catch (error) {
        skipped.push({fileId: id, code: 'REQUEUE_FAILED'});
      }
    }
    return {requeued: requeued, skipped: skipped, remaining: remaining};
  });
}

function webAppReturnFileToCustomer(customerId, folderId, fileId, reason, note) {
  return webAppInvoke_(function() {
    var context = webAppFormatContext_(customerId, folderId, fileId, '要修正へ回す');
    if (!context.ok) return context;
    var allowed = ['PURPOSE_COLUMN_MISSING', 'PURPOSE_HEADER_VALUE',
      'PURPOSE_IN_ISSUER_COLUMN', 'OTHER'];
    if (allowed.indexOf(String(reason)) < 0) throw new TypeError('Invalid reason');
    var detail = String(note || '');
    if (detail.length > 200) throw new TypeError('Note exceeds 200 characters');
    resolveFileReview(context.review.reviewId, 'RETURN_TO_CUSTOMER',
      {role: ROLE.SYSTEM_ADMIN, actor: context.actor});
    recordError(context.fileId, {code: 'SOURCE_REQUIRES_CUSTOMER_FIX',
      detail: String(reason) + (detail ? ': ' + detail : '')});
    return {returned: true, fileId: context.fileId,
      nextState: 'CUSTOMER_FIX_REQUIRED'};
  });
}

function webAppRecheckCustomerFixFile(customerId, folderId, fileId) {
  return webAppInvoke_(function() {
    var selected = webAppAuthorizeCustomer_(customerId, 'WEBAPP:要修正を取込待ちへ戻す');
    var folder = webAppDirectChildFolder_(selected.customer, folderId);
    fileId = String(fileId);
    var file = webAppCardFolderFiles_(folder).filter(function(item) {
      return String(item.getId()) === fileId;
    })[0];
    if (!file) throw new AuthorizationError('選択されたファイルはこのフォルダにありません。');
    menuAssertNoLease_(fileId, activeLeases_);
    var state = getFileState(fileId);
    var fileName = String(file.getName());
    if (state !== FILE_STATE.CUSTOMER_FIX_REQUIRED) {
      return {ok: false, code: 'STATE_CHANGED', fileId: fileId, fileName: fileName,
        state: state, stateLabel: menuFileStateLabel_(state)};
    }
    rewindFileForReimportAudited_(fileId, selected.scope.userEmail,
      {from: FILE_STATE.CUSTOMER_FIX_REQUIRED, operation: 'RECHECK',
        customerId: String(customerId), reason: 'WEBAPP'});
    // ショートカットなら指す先の最後の更新者で待ちを決める（§6.3）。
    var waitLookupId = String(file.getMimeType()) === DRIVE_SHORTCUT_MIME_ ?
      (String(file.getTargetId() || '') || null) : fileId;
    return {ok: true, fileId: fileId, fileName: fileName, nextState: FILE_STATE.DISCOVERED,
      waitMinutes: webAppWaitMinutesForFile_(file.getLastUpdated().getTime(), Date.now(),
        waitLookupId)};
  });
}

function webAppRecoverStuckFile(customerId, folderId, fileId) {
  return webAppInvoke_(function() {
    var scope = authorize(ROLE.SYSTEM_ADMIN, String(customerId),
      {operation: 'WEBAPP:止まったファイルを取込待ちへ戻す'});
    var customer = scope.customers[0];
    var folder = webAppDirectChildFolder_(customer, folderId);
    fileId = String(fileId);
    var file = webAppCardFolderFiles_(folder).filter(function(item) {
      return String(item.getId()) === fileId;
    })[0];
    if (!file) throw new AuthorizationError('選択されたファイルはこのフォルダにありません。');
    var fileName = String(file.getName());
    var row = permanentIndexRowsForScan_().filter(function(item) {
      return String(item.fileId) === fileId;
    })[0];
    if (!row) return {ok: false, code: 'STATE_CHANGED', fileId: fileId,
      fileName: fileName, state: null, stateLabel: '未登録'};
    if (String(row.customerId) !== String(customerId))
      throw new AuthorizationError('選択されたファイルはこのフォルダにありません。');
    var state = getFileState(fileId);
    if ([FILE_STATE.VALIDATING, FILE_STATE.WRITING, FILE_STATE.FAILED].indexOf(state) < 0)
      return {ok: false, code: 'STATE_CHANGED', fileId: fileId, fileName: fileName,
        state: state, stateLabel: menuFileStateLabel_(state)};
    var leases = activeLeases_().filter(function(lease) { return String(lease.fileId) === fileId; });
    if (state === FILE_STATE.FAILED) {
      if (leases.length) throw leaseConflict_('Lease owned by ' + leases[0].owner +
        ' since ' + leases[0].acquiredAt);
    } else {
      var minimumSeconds = leaseForceReleaseMinSeconds_();
      var nowMs = Date.now();
      var youngestSeconds = Math.min.apply(null, leases.map(function(lease) {
        return (nowMs - new Date(lease.lastHeartbeat).getTime()) / 1000;
      }));
      if (youngestSeconds <= minimumSeconds)
        return {ok: false, code: 'STILL_RUNNING', fileId: fileId, fileName: fileName,
          waitMinutes: Math.max(1, Math.ceil((minimumSeconds - youngestSeconds) / 60))};
      leases.forEach(function(lease) {
        forceReleaseLease(lease.leaseId, 'WEBAPP_STUCK_RECOVERY', scope.userEmail);
      });
    }
    var outcome = recoverStuckFile_({fileId: fileId, customerId: String(customerId),
      state: state, originalFileName: row.originalFileName}, scope.userEmail,
      {runId: 'RUN_' + Utilities.getUuid(), audit: {customerId: String(customerId), reason: 'WEBAPP'}});
    if (outcome.rewound === true) {
      // ショートカットなら指す先の最後の更新者で待ちを決める（§6.3）。
      var waitLookupId = String(file.getMimeType()) === DRIVE_SHORTCUT_MIME_ ?
        (String(file.getTargetId() || '') || null) : fileId;
      return {ok: true, fileId: fileId, fileName: fileName,
        nextState: FILE_STATE.DISCOVERED, recovered: (outcome.recovered || []).length,
        waitMinutes: webAppWaitMinutesForFile_(file.getLastUpdated().getTime(), Date.now(),
          waitLookupId)};
    }
    if (outcome.code === 'STATE_CHANGED') return {ok: false, code: 'STATE_CHANGED',
      fileId: fileId, fileName: fileName, state: outcome.currentState,
      stateLabel: menuFileStateLabel_(outcome.currentState)};
    var code = outcome.code || 'RECOVERY_FAILED';
    return {ok: false, code: code, fileId: fileId, fileName: fileName,
      label: ERROR_CATALOG[code] ? ERROR_CATALOG[code].message : null};
  });
}

/** 管理者がカードのファイルを取り込み直すときの、入口の認可とフォルダ・ファイルの確かめ（§6.1）。 */
function webAppReimportContext_(customerId, folderId, fileId, operation, startedAt) {
  var scope = authorize(ROLE.SYSTEM_ADMIN, String(customerId), {operation: operation});
  var customer = scope.customers[0];
  var folder = webAppDirectChildFolder_(customer, folderId);
  var file = webAppCardFolderFiles_(folder).filter(function(item) {
    return String(item.getId()) === String(fileId);
  })[0];
  if (!file) throw new AuthorizationError('選択されたファイルはこのフォルダにありません。');
  return {customer: customer, actor: scope.userEmail, role: scope.role,
    startedAt: startedAt, file: file};
}

function webAppPreviewReimport(customerId, folderId, fileId) {
  var startedAt = partnerBatchClockNow_();
  return webAppInvoke_(function() {
    var ctx = webAppReimportContext_(customerId, folderId, fileId,
      'WEBAPP:取り込み直しの確認', startedAt);
    return reimportPreview_(String(customerId), String(fileId), ctx);
  });
}

function webAppReimportFile(customerId, folderId, fileId, request) {
  var startedAt = partnerBatchClockNow_();
  return webAppInvoke_(function() {
    var ctx = webAppReimportContext_(customerId, folderId, fileId,
      'WEBAPP:取り込み直し', startedAt);
    var result = reimportRun_(String(customerId), String(fileId), ctx, {
      token: request && typeof request.token === 'string' ? request.token : '',
      notImportedToFreee: Boolean(request && request.notImportedToFreee === true)
    });
    if (result && result.ok === true) {
      // ショートカットなら指す先の最後の更新者で待ちを決める（§6.3）。
      var waitLookupId = String(ctx.file.getMimeType()) === DRIVE_SHORTCUT_MIME_ ?
        (String(ctx.file.getTargetId() || '') || null) : String(fileId);
      result.waitMinutes = webAppWaitMinutesForFile_(ctx.file.getLastUpdated().getTime(),
        Date.now(), waitLookupId);
    }
    return result;
  });
}

function webAppWithdrawFormat(customerId, formatId) {
  return webAppInvoke_(function() {
    var scope = authorize(ROLE.SYSTEM_ADMIN, customerId, {operation: 'WEBAPP:形式取消し'});
    var rows = loadFormatDefinitions({formatId: String(formatId)});
    if (rows.length && !rows.some(function(row) {
      return row.answers && row.answers.origin === 'WEBAPP';
    })) return {withdrawn: false, code: 'NOT_WEBAPP_FORMAT'};
    if (!rows.some(function(row) { return row.enabled; }))
      return {withdrawn: false, code: 'NOT_ACTIVE'};
    disableCardFormat_(String(formatId), 'WITHDRAWN_BY_OPERATOR', scope.userEmail);
    return {withdrawn: true, formatId: String(formatId)};
  });
}

/** Web アプリの HTML を返す。 */
function doGet(e) {
  return webAppInvoke_(function() {
    return HtmlService.createTemplateFromFile('81_WebAppUi').evaluate();
  });
}

/** 顧客一覧と実行者を返す。 */
function webAppBootstrap() {
  return webAppInvoke_(function() {
    var scope = authorize(ROLE.REVIEWER, null, {operation: 'WEBAPP:一覧'});
    var importableById = Object.create(null);
    getAuthorizedCustomers(scope.userEmail).forEach(function(customer) {
      importableById[String(customer.customerId)] = true;
    });
    // 現金レシートの登録状態（「現金レシート」タブを 1 回だけ読む＝§6.8 の 11）。
    // タブが無い・見出しが違う・読めないときは全員 `registered:false` にして、
    // 今の画面のまま動かす。ID・execution・結果の文は入れない。
    // 鍵は `cashRowFor_` と同じ正規化の小文字（§6.9 の 8）。同じ顧客の行が
    // 2 つ以上あれば、その顧客は登録なしとして扱う。
    var cashById = Object.create(null);
    var cashDuplicateById = Object.create(null);
    var cashRowList = [];
    var cashReadOk = false;
    try {
      cashRowList = cashRows_();
      cashReadOk = true;
      cashRowList.forEach(function(row) {
        var key = registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase();
        if (!key) return;
        if (cashById[key]) {
          cashDuplicateById[key] = true;
          return;
        }
        cashById[key] = {
          registered: cashTruthy_(row.values[1]) &&
            String(row.values[2] === null || row.values[2] === undefined ? '' :
              row.values[2]).trim() !== '' &&
            String(row.values[3] === null || row.values[3] === undefined ? '' :
              row.values[3]).trim() !== '',
          state: String(row.values[10] === null || row.values[10] === undefined ? '' :
            row.values[10])
        };
      });
    } catch (ignored) {
      cashById = Object.create(null);
      cashDuplicateById = Object.create(null);
      cashRowList = [];
      cashReadOk = false;
    }
    var customers = scope.customers.map(function(customer) {
      var cashKey = registrationTrim_(registrationNfkc_(customer.customerId)).toLowerCase();
      return {
        customerId: customer.customerId,
        customerName: customer.customerName,
        customerCategory: customer.customerCategory,
        canImport: Boolean(importableById[String(customer.customerId)]),
        cash: cashDuplicateById[cashKey] ? {registered: false, state: ''} :
          (cashById[cashKey] || {registered: false, state: ''})
      };
    });
    // **現金だけの顧客はオーナーにだけ出す**（D10・D11）。顧客マスターに同じ
    // ID があれば出さない（クレカの顧客が勝つ＝D6）。同じ ID の行が 2 つ以上
    // なら出さない。顧客マスターが読めなければ 1 人も足さない。
    if (scope.isOwner === true && cashReadOk) {
      var masterKeys = null;
      try {
        masterKeys = cashMasterIdKeys_();
      } catch (ignored) {
        masterKeys = null;
      }
      if (masterKeys) {
        var cashOnlyById = Object.create(null);
        cashRowList.forEach(function(row) {
          if (row.cashOnly !== true) return;
          if (!cashTruthy_(row.values[1])) return;
          var cashFolder = String(row.values[2] === null || row.values[2] === undefined ? '' :
            row.values[2]).trim();
          var cashbookId = String(row.values[3] === null || row.values[3] === undefined ? '' :
            row.values[3]).trim();
          if (!cashFolder || !cashbookId) return;
          var key = registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase();
          if (!key) return;
          if (!cashOnlyById[key]) cashOnlyById[key] = [];
          cashOnlyById[key].push(row);
        });
        Object.keys(cashOnlyById).forEach(function(key) {
          if (masterKeys[key]) return;
          // 同じ ID の行が 2 つ以上あれば出さない（クレカの側と同じ考え）。
          if (cashDuplicateById[key]) return;
          if (cashOnlyById[key].length !== 1) return;
          var row = cashOnlyById[key][0];
          customers.push({
            customerId: registrationTrim_(registrationNfkc_(row.values[0])),
            // 名前は打った字のまま（前後の空白だけ）。クレカの顧客の B と同じ。
            customerName: registrationTrim_(row.values[14]),
            customerCategory: 'INDIVIDUAL',
            canImport: false,
            cashOnly: true,
            cash: {registered: true,
              state: String(row.values[10] === null || row.values[10] === undefined ? '' :
                row.values[10])}
          });
        });
      }
    }
    customers.sort(function(a, b) {
      if (a.customerName !== b.customerName) return a.customerName < b.customerName ? -1 : 1;
      return a.customerId < b.customerId ? -1 : (a.customerId > b.customerId ? 1 : 0);
    });
    var result = {
      actor: scope.userEmail,
      isOwner: scope.isOwner,
      customers: customers,
      importLanes: WEBAPP_IMPORT_LANES_,
      maxFilesPerImport: WEBAPP_MAX_FILES_PER_IMPORT_,
      version: VERSIONS.CODE
    };
    // 口座明細（freee）の 2 つのプロパティがそろっているときだけ、オーナーに
    // 印を足す（G9）。読めない・そろっていないときは今の返事のまま。
    if (scope.isOwner === true) {
      try {
        if (freeeBankConfigured_()) result.freeeBank = {configured: true};
      } catch (ignored) {
        // プロパティが読めないときは鍵を足さない。
      }
    }
    return result;
  });
}

/**
 * 「設定」タブの顧客登録。オーナーだけが使える。
 * 何も書かない（準備の不足を返すだけ）。拒否の監査は既存のとおり。
 */
function webAppRegistrationStart() {
  return webAppInvoke_(function() {
    authorizeOwner('WEBAPP:顧客登録の一覧');
    loadSettingsFromProperties();
    var readiness = registrationReadiness_();
    var folders = readiness.ready ? registrationCustomerFolders_() : [];
    var registeredFolders = Object.create(null);
    try {
      cashRows_().forEach(function(row) {
        if (row.cashOnly !== true || !cashTruthy_(row.values[1])) return;
        var folderId = registrationTrim_(registrationNfkc_(row.values[16]));
        if (folderId) registeredFolders[folderId] = true;
      });
    } catch (ignored) {
      registeredFolders = Object.create(null);
    }
    folders.forEach(function(item) {
      item.cashOnlyRegistered = registeredFolders[String(item.folderId)] === true;
    });
    return {
      ready: readiness.ready,
      missing: readiness.missing,
      categories: [
        {key: 'INDIVIDUAL', label: '個人', enabled: true},
        {key: 'CORPORATE', label: '法人', enabled: false}
      ],
      customerFolders: folders
    };
  });
}

/**
 * 顧客フォルダを選んだ後の下調べ。Drive と別表を読むだけで、何も書かない。
 */
function webAppRegistrationInspect(customerFolderId, picks) {
  return webAppInvoke_(function() {
    authorizeOwner('WEBAPP:顧客登録の下調べ');
    loadSettingsFromProperties();
    var readiness = registrationReadiness_();
    if (!readiness.ready) {
      return {status: 'STOPPED', code: 'NOT_READY', missing: readiness.missing};
    }
    var customerFolder = registrationFindCustomerFolder_(String(customerFolderId));
    if (!customerFolder) {
      return {status: 'STOPPED', code: 'FOLDER_STRUCTURE'};
    }
    var resolved = registrationResolveStatementFolder_(customerFolder, picks || {});
    if (resolved.status !== 'READY') {
      // 明細の段で止まり、明細をまだ選んでいないとき、「現金だけ」の顧客か見る。
      if (resolved.status === 'NEED_CHOICE' && resolved.stage === 'statement' &&
          !(picks && String(picks.statement || '') !== '')) {
        var cashOnly;
        try {
          cashOnly = cashOnlyRegistrationInspect_(customerFolder, picks || {});
        } catch (ignored) {
          cashOnly = null;
        }
        // **登録できる形（READY）か、現金のフォルダを選ぶ段（NEED_CHOICE）のときだけ**
        // 現金だけの結果を使う。準備不足（STOPPED）などでは今の返す値のまま（§4.5 の 5）。
        if (cashOnly !== null &&
            (cashOnly.status === 'READY' || cashOnly.status === 'NEED_CHOICE')) {
          return cashOnly;
        }
      }
      return resolved;
    }
    var masterRows = registrationMasterRows_();
    var proposedName = registrationDisplayName_(customerFolder.getName());
    var nameProblem = registrationNameProblem_(proposedName, masterRows);
    // **下調べでも登録と同じ道の確かめをする（F2）。** ここを通さないと、
    // 下調べは READY なのに登録で FOLDER_STRUCTURE になることがある。
    var folderProblem = null;
    var traverse = registrationTraverseStatementFolder_(resolved.statementFolderId);
    if (!traverse.ok || traverse.customerFolderId !== String(customerFolder.getId())) {
      folderProblem = 'FOLDER_STRUCTURE';
    } else {
      folderProblem = registrationFolderProblem_(resolved.statementFolderId,
        traverse.pathIds, masterRows);
    }
    resolved.proposedName = proposedName;
    resolved.nameProblem = nameProblem;
    resolved.folderProblem = folderProblem;
    resolved.contract = registrationContractEntries_(resolved.reiwaYear,
      registrationNameKey_(customerFolder.getName()));
    // **現金の部分は、失敗してもクレカの結果を変えない**（D14）。中で投げない
    // つくりだが、万一投げても `cash` を付けて今の値をそのまま返す。
    try {
      resolved.cash = cashRegistrationCash_(customerFolder,
        {statementFolderId: resolved.statementFolderId}, picks || {});
    } catch (error) {
      resolved.cash = {status: 'STOPPED',
        code: error && error.code ? String(error.code) : 'CASH_TAB_INVALID'};
    }
    return resolved;
  });
}

/**
 * 顧客マスターへ 1 行を足す。要求はサーバーで全部確かめ直す。
 * `{ok:false, code}` は例外にしない（画面がコードで文言を出す）。
 */
function webAppRegisterCustomer(request) {
  return webAppInvoke_(function() {
    authorizeOwner('WEBAPP:顧客の登録');
    return registerCustomer_(request);
  });
}

/**
 * 現金レシートの登録の下調べ（§6.8 の 11）。Drive を読むだけで何も書かない。
 * `cashFolderId` は次の登録の要求に要るが、登録はサーバーで確かめ直す。
 */
function webAppCashRegistrationInspect(customerId, pick) {
  return webAppInvoke_(function() {
    authorizeOwner('WEBAPP:現金レシートの下調べ');
    loadSettingsFromProperties();
    var readiness = cashReadiness_();
    if (!readiness.ready) {
      return {status: 'STOPPED', code: 'CASH_NOT_READY', missing: readiness.missing};
    }
    var customerResult = cashCustomerFor_(String(customerId));
    if (!customerResult.ok) return {status: 'STOPPED', code: customerResult.code};
    var customer = customerResult.customer;
    if (customer.isActive !== true) {
      return {status: 'STOPPED', code: 'CASH_NOT_READY'};
    }
    if (customer.customerCategory !== CUSTOMER_CATEGORY.INDIVIDUAL) {
      return {status: 'STOPPED', code: 'CASH_CORPORATE_UNSUPPORTED'};
    }
    var resolved = cashResolveFolder_(customer, pick === undefined ? null : pick);
    if (resolved.status === 'READY') {
      var registered = false;
      try {
        var row = cashRowFor_(String(customerId));
        registered = Boolean(row && cashTruthy_(row.values[1]) &&
          String(row.values[2] === null || row.values[2] === undefined ? '' :
            row.values[2]).trim() !== '' &&
          String(row.values[3] === null || row.values[3] === undefined ? '' :
            row.values[3]).trim() !== '');
      } catch (ignored) {
        registered = false;
      }
      return {status: 'READY', cashFolderId: resolved.cashFolderId, name: resolved.name,
        monthFolders: (resolved.monthFolders || []).slice(),
        cashbookName: cashbookName_(customer), alreadyRegistered: registered};
    }
    if (resolved.status === 'NEED_CHOICE') {
      return {status: 'NEED_CHOICE', choices: (resolved.choices || []).map(function(choice) {
        return {id: choice.id, name: choice.name};
      })};
    }
    return {status: 'STOPPED', code: resolved.code,
      childNames: (resolved.childNames || []).slice()};
  });
}

/** 現金レシートの登録。中で `authorizeOwner` を通る。 */
function webAppRegisterCashReceipts(request) {
  return webAppInvoke_(function() {
    return registerCashReceipts_(request);
  });
}

/** 現金だけの顧客の登録。中で `authorizeOwner` を通る（§4.5 の 6）。 */
function webAppRegisterCashOnly(request) {
  return webAppInvoke_(function() {
    return registerCashOnlyCustomer_(request, CASH_ONLY_OPERATION_.REGISTER);
  });
}

/** 現金レシートの一覧（数え）。現金の入口はオーナーだけ（§4.5 の 2）。 */
function webAppCashOverview(customerId) {
  return webAppInvoke_(function() {
    authorizeOwner(CASH_RUN_OPERATION_.OVERVIEW);
    return cashOverview_(String(customerId));
  });
}

/**
 * 現金レシートの記帳の状態。**Sheets API を呼ばない**（C11）。今使うのは
 * オーナーだけなので `authorizeOwner` で認可する（§6.9 の 3。K-W1 でスタッフに
 * 開くとき見直す）。
 */
function webAppCashStatus(customerId) {
  return webAppInvoke_(function() {
    authorizeOwner(CASH_RUN_OPERATION_.STATUS);
    return cashStatus_(String(customerId));
  });
}

/**
 * 現金レシートの記帳を始める。**引数は顧客 ID だけ**（フォルダ・出納帳・ジョブ名を
 * 受け取らない＝C7）。中で `authorizeOwner` を通る。
 */
function webAppStartCashRun(customerId) {
  return webAppInvoke_(function() {
    return startCashRun_(String(customerId));
  });
}

/** 口座明細（freee）の一覧（§4.10。本体は 68）。 */
function webAppFreeeBankOverview() {
  return webAppInvoke_(function() {
    return freeeBankOverview_();
  });
}

/** 口座明細（freee）の依頼（§4.8。本体は 68）。 */
function webAppFreeeBankStart(request) {
  return webAppInvoke_(function() {
    return freeeBankEnqueue_(request);
  });
}

/** 口座明細（freee）の状態（§4.9。本体は 68）。Sheets API を呼ばない。 */
function webAppFreeeBankStatus(requestId) {
  return webAppInvoke_(function() {
    authorizeOwner(FREEE_BANK_OPERATION_.STATUS);
    return freeeBankStatus_(String(requestId));
  });
}

/** 「設定」→「freee のカード名」の 3 つの入口（本体は 47）。 */
function webAppFreeeCardNamesStart(customerId) {
  return webAppInvoke_(function() {
    var auth = authorizeOwner('WEBAPP:freeeカード名');
    loadSettingsFromProperties();
    var customer = getCustomerById(String(customerId));
    if (customer.isActive !== true) return {ok: false, code: 'CUSTOMER_INACTIVE'};
    try {
      return freeeCardNamesStart_(auth, customer);
    } catch (error) {
      if (error && error.code === 'FREEE_CARD_TABLE_INVALID') {
        return {ok: false, code: 'TABLE_INVALID'};
      }
      throw error;
    }
  });
}

function webAppFreeeCardNamesUploadCsv(customerId, fileName, base64, expectedVersion) {
  return webAppInvoke_(function() {
    var auth = authorizeOwner('WEBAPP:freeeカード名');
    loadSettingsFromProperties();
    var customer = getCustomerById(String(customerId));
    if (customer.isActive !== true) return {ok: false, code: 'CUSTOMER_INACTIVE'};
    try {
      return freeeCardNamesUploadCsv_(auth, customer, fileName, base64, expectedVersion);
    } catch (error) {
      if (error && error.code === 'FREEE_CARD_TABLE_INVALID') {
        return {ok: false, code: 'TABLE_INVALID'};
      }
      throw error;
    }
  });
}

function webAppFreeeCardNamesSave(customerId, changes, expectedVersion) {
  return webAppInvoke_(function() {
    var auth = authorizeOwner('WEBAPP:freeeカード名');
    loadSettingsFromProperties();
    var customer = getCustomerById(String(customerId));
    if (customer.isActive !== true) return {ok: false, code: 'CUSTOMER_INACTIVE'};
    try {
      return freeeCardNamesSave_(auth, customer, changes, expectedVersion);
    } catch (error) {
      if (error && error.code === 'FREEE_CARD_TABLE_INVALID') {
        return {ok: false, code: 'TABLE_INVALID'};
      }
      throw error;
    }
  });
}

function webAppFreeeCardNamesSaveSubCards(customerId, subCards, expectedVersion) {
  return webAppInvoke_(function() {
    var auth = authorizeOwner('WEBAPP:freeeカード名');
    loadSettingsFromProperties();
    var customer = getCustomerById(String(customerId));
    if (customer.isActive !== true) return {ok: false, code: 'CUSTOMER_INACTIVE'};
    try {
      return freeeCardNamesSaveSubCards_(auth, customer, subCards, expectedVersion);
    } catch (error) {
      if (error && error.code === 'FREEE_CARD_TABLE_INVALID') {
        return {ok: false, code: 'TABLE_INVALID'};
      }
      throw error;
    }
  });
}

/** カードフォルダを用意する下見（本体は 49）。 */
function webAppFreeeCardFoldersPreview(customerId, accountNames, expectedVersion) {
  return webAppInvoke_(function() {
    var auth = authorizeOwner('WEBAPP:freeeカード名');
    loadSettingsFromProperties();
    var customer = getCustomerById(String(customerId));
    if (customer.isActive !== true) return {ok: false, code: 'CUSTOMER_INACTIVE'};
    try {
      return freeeCardFoldersPreview_(auth, customer, accountNames, expectedVersion);
    } catch (error) {
      if (error && error.code === 'FREEE_CARD_TABLE_INVALID') {
        return {ok: false, code: 'TABLE_INVALID'};
      }
      throw error;
    }
  });
}

/** カードフォルダを用意する実行（本体は 49）。 */
function webAppFreeeCardFoldersRun(customerId, accountNames, expectedVersion, token) {
  return webAppInvoke_(function() {
    var auth = authorizeOwner('WEBAPP:freeeカード名');
    loadSettingsFromProperties();
    var customer = getCustomerById(String(customerId));
    if (customer.isActive !== true) return {ok: false, code: 'CUSTOMER_INACTIVE'};
    try {
      return freeeCardFoldersRun_(auth, customer, accountNames, expectedVersion, token);
    } catch (error) {
      if (error && error.code === 'FREEE_CARD_TABLE_INVALID') {
        return {ok: false, code: 'TABLE_INVALID'};
      }
      throw error;
    }
  });
}

/** 顧客直下のカードフォルダ、または選択したカードフォルダのファイルを返す。 */
function webAppListFolder(customerId, folderId) {
  return webAppInvoke_(function() {
    var selected = webAppAuthorizeCustomer_(customerId, 'WEBAPP:一覧');
    var customer = selected.customer;
    if (folderId === null || folderId === undefined || String(folderId) === '') {
      var folders = webAppIteratorToArray_(
        DriveApp.getFolderById(customer.sourceFolderId).getFolders()
      ).filter(function(folder) {
        return !isIgnoredSourceFolderName_(folder.getName());
      }).map(function(folder) {
        return {folderId: String(folder.getId()), folderName: String(folder.getName() || '')};
      });
      folders.sort(function(a, b) {
        if (a.folderName !== b.folderName) return a.folderName < b.folderName ? -1 : 1;
        return a.folderId < b.folderId ? -1 : (a.folderId > b.folderId ? 1 : 0);
      });
      return {kind: 'FOLDERS', folders: folders, files: []};
    }

    var folder = webAppDirectChildFolder_(customer, folderId);
    var stateByFileId = Object.create(null);
    permanentIndexRowsForScan_().forEach(function(row) {
      stateByFileId[String(row.fileId)] = row.state;
    });
    var nowMs = Date.now();
    var entries = webAppCardFolderEntries_(folder);
    var files = entries.map(function(entry) {
      var item = webAppFolderFile_(entry.file, stateByFileId, nowMs);
      item.subFolderPath = entry.subFolderPath;
      return item;
    });
    var recoveryFiles = files.filter(function(file) {
      return [FILE_STATE.VALIDATING, FILE_STATE.WRITING, FILE_STATE.FAILED].indexOf(file.state) >= 0;
    });
    if (recoveryFiles.length) {
      try {
        var leases = activeLeases_();
        var minimumSeconds = leaseForceReleaseMinSeconds_();
        recoveryFiles.forEach(function(file) {
          var fileLeases = leases.filter(function(lease) { return String(lease.fileId) === file.fileId; });
          if (file.state === FILE_STATE.FAILED) {
            file.recoverable = fileLeases.length === 0;
          } else if (fileLeases.every(function(lease) {
            return (nowMs - new Date(lease.lastHeartbeat).getTime()) / 1000 > minimumSeconds;
          })) {
            file.recoverable = true;
            file.stuck = true;
            file.stuckAfterMinutes = Math.ceil(minimumSeconds / 60);
            file.stateLabel = '処理中のまま止まっています (' + file.state + ')';
          }
        });
      } catch (error) {
        recoveryFiles.forEach(function(file) {
          file.recoverable = false;
          file.leaseUnavailable = true;
        });
      }
    }
    var reviewsByFile = Object.create(null);
    if (files.some(function(file) { return file.state === FILE_STATE.REVIEW_WAIT; })) {
      openReviews({reviewType: 'FORMAT_UNKNOWN'}).forEach(function(review) {
        if (String(review.customerId) === String(customerId) &&
            (review.status === 'OPEN' || review.status === 'IN_PROGRESS')) {
          reviewsByFile[String(review.fileId)] = review.reviewId;
        }
      });
    }
    files.forEach(function(file) {
      file.formatReviewId = reviewsByFile[file.fileId] || null;
    });
    var isAdmin = hasRole(selected.scope.role, ROLE.SYSTEM_ADMIN);
    var pending = null;
    try {
      pending = reimportPendingFileIds_();
    } catch (error) {
      pending = null;
    }
    files.forEach(function(file) {
      file.reimportPending = Boolean(isAdmin && pending !== null && pending[file.fileId] === true);
      file.canReimport = Boolean(isAdmin && pending !== null && !file.reimportPending &&
        (file.state === FILE_STATE.REVIEW_WAIT || file.state === FILE_STATE.COMPLETED) &&
        !file.formatReviewId);
    });
    var reasonFiles = files.filter(function(file) {
      return file.state === FILE_STATE.CUSTOMER_FIX_REQUIRED || file.state === FILE_STATE.FAILED;
    });
    if (reasonFiles.length) {
      try {
        var errorRowsByFile = findRowsByColumnValues_(processLogSheet_(),
          PROCESS_FIELD_COLUMNS_.fileId,
          reasonFiles.map(function(file) { return file.fileId; }), PROCESS_LOG_WIDTH_);
        reasonFiles.forEach(function(file) {
          var rows = errorRowsByFile[file.fileId] || [];
          var failed = file.state === FILE_STATE.FAILED;
          file[failed ? 'failReason' : 'fixReason'] = rows.length === 1 ?
            (failed ? webAppFailedFileReason_ : webAppCustomerFixReason_)(
              rows[0].values[PROCESS_FIELD_COLUMNS_.errors - 1]) : {source: 'NONE'};
        });
      } catch (error) {
        reasonFiles.forEach(function(file) {
          file[file.state === FILE_STATE.FAILED ? 'failReason' : 'fixReason'] = {source: 'UNAVAILABLE'};
        });
      }
    }
    files.sort(function(a, b) {
      var aPath = a.subFolderPath === null || a.subFolderPath === undefined ? null : String(a.subFolderPath);
      var bPath = b.subFolderPath === null || b.subFolderPath === undefined ? null : String(b.subFolderPath);
      var aNull = aPath === null;
      var bNull = bPath === null;
      if (aNull !== bNull) return aNull ? -1 : 1;
      if (!aNull && aPath !== bPath) return aPath < bPath ? -1 : 1;
      if (a.fileName !== b.fileName) return a.fileName < b.fileName ? -1 : 1;
      return a.fileId < b.fileId ? -1 : (a.fileId > b.fileId ? 1 : 0);
    });
    return {kind: 'FILES', folders: [], files: files};
  });
}

/** カード内の取引ログから転記先を引き、一覧では重いシート読取を行わない。 */
function webAppListDestinations(customerId, folderId) {
  return webAppInvoke_(function() {
    var customer = webAppAuthorizeCustomer_(customerId, 'WEBAPP:一覧').customer;
    var folder = webAppDirectChildFolder_(customer, folderId);
    var fileIds = webAppCardFolderFiles_(folder).map(function(file) {
      return String(file.getId());
    });
    var result = {destinations: [], legacyTransactionCount: 0, unavailableCount: 0};
    if (!fileIds.length) return result;

    var recordsByFile = findRowsByColumnValues_(transactionLogSheet_(), 5, fileIds, TRANSACTION_LOG_WIDTH_);
    var byDestination = Object.create(null);
    var statuses = [TX_STATUS.COMMITTED, TX_STATUS.REVIEW_REQUIRED, TX_STATUS.PREPARED, TX_STATUS.WRITING];
    fileIds.forEach(function(fileId) {
      (recordsByFile[fileId] || []).forEach(function(record) {
        var tx;
        try { tx = txLogFromRecord_(record); } catch (error) { return; }
        if (!tx || tx.active !== true || statuses.indexOf(tx.transactionStatus) < 0) return;
        var destination = recordedDestinationOf_(tx, customer);
        if (!destination || destination.spreadsheetId === String(customer.destinationSpreadsheetId)) {
          result.legacyTransactionCount += 1;
          return;
        }
        var id = destination.spreadsheetId;
        if (!byDestination[id]) {
          byDestination[id] = {destinationSpreadsheetId: id, transactionCount: 0, reviewCount: 0, fileIds: []};
        }
        var group = byDestination[id];
        group.transactionCount += 1;
        if (tx.transactionStatus === TX_STATUS.REVIEW_REQUIRED) group.reviewCount += 1;
        if (group.fileIds.indexOf(fileId) < 0) group.fileIds.push(fileId);
      });
    });

    var ids = Object.keys(byDestination);
    if (!ids.length) return result;
    var templateParentId = null;
    try {
      var parents = webAppIteratorToArray_(DriveApp.getFileById(customer.destinationSpreadsheetId).getParents());
      if (parents.length === 1) templateParentId = String(parents[0].getId());
    } catch (error) {
      // 雛形の場所が分からなければ、どの転記先も確かめたことにはしない。
    }
    var prefix = String(customer.customerName) + '_';
    ids.forEach(function(id) {
      var group = byDestination[id];
      try {
        if (templateParentId === null) throw new Error('雛形の保存場所を確かめられません。');
        var file = DriveApp.getFileById(id);
        var name = String(file.getName() || '');
        var stamp = name.slice(prefix.length);
        if (name.indexOf(prefix) !== 0 || !/^\d{8}-\d{4}$/.test(stamp)) {
          throw new Error('転記先の名前が規則に合いません。');
        }
        var destinationParents = webAppIteratorToArray_(file.getParents());
        if (destinationParents.length !== 1 || String(destinationParents[0].getId()) !== templateParentId) {
          throw new Error('転記先の保存場所が正しくありません。');
        }
        group.name = name;
        group.createdLabel = stamp.slice(0, 4) + '/' + stamp.slice(4, 6) + '/' + stamp.slice(6, 8) +
          ' ' + stamp.slice(9, 11) + ':' + stamp.slice(11, 13);
        result.destinations.push(group);
      } catch (error) {
        result.unavailableCount += 1;
      }
    });
    result.destinations.sort(function(a, b) {
      if (a.name !== b.name) return a.name > b.name ? -1 : 1;
      return a.destinationSpreadsheetId < b.destinationSpreadsheetId ? -1 :
        (a.destinationSpreadsheetId > b.destinationSpreadsheetId ? 1 : 0);
    });
    return result;
  });
}

/** 例外の本文には転記先の ID などが入るため、最後のコードと固定の語彙だけを返す。 */
function webAppFailedFileReason_(errorsCell) {
  var errors;
  try { errors = jsonCell_(errorsCell, null); }
  catch (error) { return {source: 'NONE'}; }
  if (!Array.isArray(errors)) return {source: 'NONE'};
  for (var index = errors.length - 1; index >= 0; index -= 1) {
    var entry = errors[index];
    if (!entry || entry.truncated || typeof entry.code !== 'string' || entry.code === '') continue;
    return {source: 'ERROR', code: String(entry.code),
      label: ERROR_CATALOG[entry.code] ? ERROR_CATALOG[entry.code].message : null};
  }
  return {source: 'NONE'};
}

/** 処理ログの診断情報だけを画面向けに整え、古い切詰め印は理由として扱わない。 */
function webAppCustomerFixReason_(errorsCell) {
  var errors;
  try {
    errors = jsonCell_(errorsCell, null);
  } catch (error) {
    return {source: 'NONE'};
  }
  if (!Array.isArray(errors)) return {source: 'NONE'};

  var record = null;
  for (var index = errors.length - 1; index >= 0; index -= 1) {
    var entry = errors[index];
    if (entry && entry.truncated) continue;
    if (entry && entry.code === 'SOURCE_REQUIRES_CUSTOMER_FIX') {
      record = entry;
      break;
    }
  }
  if (!record) return {source: 'NONE'};

  if (Array.isArray(record.reasons)) {
    return {
      source: 'IMPORT',
      occurredAt: typeof record.occurredAt === 'string' ? record.occurredAt : null,
      sheetName: typeof record.sheetName === 'string' && record.sheetName !== '' ? record.sheetName : null,
      transactionCount: Number.isFinite(record.transactionCount) ? record.transactionCount : 0,
      reasons: record.reasons.map(function(reason) {
        reason = reason || {};
        var rows = Array.isArray(reason.rows) ? reason.rows.filter(function(row) {
          return Number.isInteger(row) && row >= 1;
        }).slice(0, CUSTOMER_FIX_ROWS_LIMIT_) : [];
        return {
          kind: String(reason.kind),
          count: Number.isFinite(reason.count) ? reason.count : 0,
          rows: rows
        };
      })
    };
  }

  if (typeof record.detail === 'string' && /^(COUNT_TOTAL_MISMATCH|INPUT_LIMIT)$/.test(record.detail)) {
    return {source: 'REVIEW_RETURN', returnReason: record.detail};
  }
  var formatDetail = typeof record.detail === 'string' ?
    /^(PURPOSE_COLUMN_MISSING|PURPOSE_HEADER_VALUE|PURPOSE_IN_ISSUER_COLUMN|OTHER)(?:: ([\s\S]*))?$/.exec(record.detail) : null;
  if (formatDetail) {
    return {source: 'FORMAT_REVIEW', returnReason: formatDetail[1], note: formatDetail[2] || ''};
  }
  return {source: 'NONE'};
}

/** メニューと同じ操作判定・実行を使うため、要確認を共通の形にそろえる。 */
function webAppOtherReviewItem_(review) {
  return {kind: isTransactionScopedReviewType(review.reviewType) ? 'TRANSACTION' : 'FILE',
    reviewType: String(review.reviewType), customerId: String(review.customerId),
    customerName: review.customerName, merchantOriginal: review.merchantOriginal, reviews: [review]};
}

/** 取引先の採用と形式登録は専用画面で扱うため、その操作だけを候補から外す。 */
function webAppOtherReviewOptions_(item, role, live) {
  if (item.reviewType === 'INTEGRITY' || item.reviewType === 'FILE_CHANGED') return [];
  return resolveOptionsFor_(item, role, live).filter(function(option) {
    if (item.reviewType === 'PARTNER') return option.code === 'EXCLUDE';
    if (item.reviewType === 'FORMAT_UNKNOWN') return option.code !== 'REGISTER_FORMAT';
    return true;
  });
}

/** 既存の取引先一覧に、メニューと同じ操作を選べる要確認を添える。 */
function webAppListReviews(customerId, limit, offset) {
  return webAppInvoke_(function() {
    var selected = webAppAuthorizeCustomer_(customerId, 'WEBAPP:一覧');
    var role = selected.scope.rolesByCustomerId[selected.customer.customerId];
    var wantedCustomerId = String(customerId);
    var customer = getCustomerById(wantedCustomerId);
    var otherCounts = {};
    var partnerReviews = [];
    var otherCandidates = [];
    var unsupportedCounts = {integrity: 0, fileChanged: 0};

    openReviews({}).forEach(function(review) {
      if (String(review.customerId) !== wantedCustomerId) return;
      if (review.reviewType === REVIEW_TYPE.PARTNER) {
        partnerReviews.push(review);
        return;
      }
      var type = String(review.reviewType || 'UNKNOWN');
      otherCounts[type] = Number(otherCounts[type] || 0) + 1;
      if (type === 'INTEGRITY') unsupportedCounts.integrity += 1;
      else if (type === 'FILE_CHANGED') unsupportedCounts.fileChanged += 1;
      else otherCandidates.push(review);
    });
    partnerReviews.sort(function(a, b) {
      var left = String(a.reviewId);
      var right = String(b.reviewId);
      return left < right ? -1 : (left > right ? 1 : 0);
    });

    var actualLimit = Math.floor(Number(limit) || WEBAPP_REVIEW_LIST_LIMIT_);
    if (actualLimit < 1) actualLimit = WEBAPP_REVIEW_LIST_LIMIT_;
    actualLimit = Math.min(actualLimit, WEBAPP_REVIEW_LIST_LIMIT_);
    var actualOffset = Math.max(0, Math.floor(Number(offset) || 0));
    if (partnerReviews.length && actualOffset >= partnerReviews.length) actualOffset = 0;
    if (!partnerReviews.length) actualOffset = 0;

    otherCandidates.sort(function(a, b) {
      var scopeOrder = Number(!isTransactionScopedReviewType(a.reviewType)) -
        Number(!isTransactionScopedReviewType(b.reviewType));
      if (scopeOrder) return scopeOrder;
      var dateOrder = menuDateMilliseconds_(a.registeredAt) - menuDateMilliseconds_(b.registeredAt);
      if (dateOrder) return dateOrder;
      return String(a.reviewId) < String(b.reviewId) ? -1 : String(a.reviewId) > String(b.reviewId) ? 1 : 0;
    });
    var otherPage = otherCandidates.slice(0, WEBAPP_REVIEW_LIST_LIMIT_);
    var pageReviews = partnerReviews.slice(actualOffset, actualOffset + actualLimit);
    var cardFolderNames = webAppCardFolderNamesByFileId_(customer,
      pageReviews.concat(otherPage).map(function(review) { return review.fileId; }));
    var otherTransactions = otherPage.filter(function(review) {
      return isTransactionScopedReviewType(review.reviewType);
    });
    var transactionsById = webAppTransactionsById_(
      pageReviews.concat(otherTransactions).map(function(review) {
        return review.fullTxId;
      }));
    var fileIds = [];
    otherPage.forEach(function(review) {
      if (!isTransactionScopedReviewType(review.reviewType) && fileIds.indexOf(String(review.fileId)) < 0)
        fileIds.push(String(review.fileId));
    });
    var liveCounts = Object.create(null);
    if (fileIds.length) {
      var recordsByFile = findRowsByColumnValues_(transactionLogSheet_(), 5, fileIds, TRANSACTION_LOG_WIDTH_);
      fileIds.forEach(function(fileId) {
        liveCounts[fileId] = 0;
        (recordsByFile[fileId] || []).forEach(function(record) {
          try {
            var tx = txLogFromRecord_(record);
            if (tx.active === true && [TX_STATUS.PREPARED, TX_STATUS.WRITING,
                TX_STATUS.COMMITTED, TX_STATUS.REVIEW_REQUIRED].indexOf(tx.transactionStatus) >= 0)
              liveCounts[fileId] += 1;
          } catch (ignored) {
            // 読めない行を転記なしとみなすと、取消しを選べてしまう。
            liveCounts[fileId] += 1;
          }
        });
      });
    }
    var otherRows = otherPage.map(function(review) {
      var item = webAppOtherReviewItem_(review);
      var isTransaction = item.kind === 'TRANSACTION';
      var tx = isTransaction ? transactionsById[String(review.fullTxId)] : null;
      var planned = tx && tx.planned;
      var missing = isTransaction && !tx;
      return {
        reviewId: review.reviewId, reviewType: String(review.reviewType),
        typeLabel: MENU_REVIEW_TYPE_LABELS_[review.reviewType] || String(review.reviewType),
        scope: item.kind, fileId: String(review.fileId),
        cardFolderName: cardFolderNames[String(review.fileId)] || null,
        fileName: menuDisplayFileName_(review) || '（ファイル名不明）', sourceRow: review.sourceRow || null,
        usageDate: planned ? planned.b : null, amount: planned ? planned.m : null,
        purpose: planned ? planned.i : null,
        merchantOriginal: isTransaction ? webAppDisplayMerchant_(review.merchantOriginal ||
          (tx && tx.originalMerchant) || (planned && planned.k) || '') : null,
        originalDate: review.originalDate || null, originalAmount: review.originalAmount || null,
        options: missing ? [] : webAppOtherReviewOptions_(item, role,
          isTransaction ? tx : {liveTransactionCount: liveCounts[String(review.fileId)] || 0}),
        problem: missing ? 'TRANSACTION_MISSING' : null
      };
    });
    var rows = pageReviews.map(function(review) {
      var tx = transactionsById[String(review.fullTxId)] || null;
      var planned = tx && tx.planned ? tx.planned : null;
      var exclude = tx ? webAppOtherReviewOptions_(webAppOtherReviewItem_(review), role, tx)
        .filter(function(option) { return option.code === 'EXCLUDE'; })[0] :
        {enabled: false, disabledReason: '（取引ログで取引を特定できません。管理者へ）'};
      if (!exclude) exclude =
        {enabled: false, disabledReason: '（この取引は画面から対象外にできません。管理者へ）'};
      var learnBlockedBy = null;
      if (!review.merchantNormalized) {
        learnBlockedBy = 'EMPTY_MERCHANT';
      } else if (isCardNamePartnerPurpose(customer, planned ? planned.i : '')) {
        learnBlockedBy = 'CARD_NAME_PURPOSE';
      }
      return {
        reviewId: review.reviewId,
        fileId: review.fileId,
        cardFolderName: cardFolderNames[String(review.fileId)] || null,
        fileName: menuDisplayFileName_(review) || '（ファイル名不明）',
        sourceRow: review.sourceRow,
        merchantOriginal: webAppDisplayMerchant_(review.merchantOriginal),
        merchantNormalized: review.merchantNormalized,
        candidates: webAppUniquePartners_(menuReviewCandidates_(review)),
        usageDate: planned ? planned.b : null,
        amount: planned ? planned.m : null,
        purpose: planned ? planned.i : null,
        learnBlockedBy: learnBlockedBy,
        exclude: {enabled: exclude.enabled, disabledReason: exclude.disabledReason}
      };
    });
    return {
      reviews: rows,
      partnerTotal: partnerReviews.length,
      otherCounts: otherCounts,
      otherReviews: otherRows,
      otherTotal: otherCandidates.length,
      unsupportedCounts: unsupportedCounts,
      offset: actualOffset,
      limit: actualLimit
    };
  });
}

/** Webの候補表示に使う顧客別の正式名と廃止名を返す。 */
function webAppPartnerNames(customerId) {
  return webAppInvoke_(function() {
    webAppAuthorizeCustomer_(customerId, 'WEBAPP:取引先名');
    var wantedCustomerId = String(customerId);
    var masters = readPartnerResolutionMasters_(['partnerListRows', 'commonPartnerRows']);
    var records = customerPartnerRecords_(masters.partnerListRows).filter(function(record) {
      return record.customerId === wantedCustomerId;
    });
    var activeByName = Object.create(null);
    var retiredByName = Object.create(null);
    records.forEach(function(record) {
      if (record.active) {
        if (!activeByName[record.partnerName]) activeByName[record.partnerName] = record;
      } else if (!retiredByName[record.partnerName]) {
        retiredByName[record.partnerName] = record;
      }
    });
    commonPartnerRowsFromRecords_(masters.commonPartnerRows).forEach(function(record) {
      var name = String(record.partnerName || '').trim();
      if (name) activeByName[name] = record;
    });
    Object.keys(retiredByName).forEach(function(name) { delete activeByName[name]; });
    var active = Object.keys(activeByName).sort(function(left, right) {
      return left.localeCompare(right, 'ja');
    }).map(function(name) { return {name: name, key: partnerNameKey_(name)}; });
    var retired = Object.keys(retiredByName).sort(function(left, right) {
      return left.localeCompare(right, 'ja');
    }).map(function(name) { return {name: name, key: partnerNameKey_(name),
      canonical: retiredByName[name].canonicalName || ''}; });
    return {active: active, retired: retired};
  });
}

/** 一覧に必要な取引行をまとめて読み、一意に有効な行だけを表示に使う。 */
function webAppTransactionsById_(ids) {
  var wanted = [];
  var seen = Object.create(null);
  (ids || []).forEach(function(id) {
    var key = String(id === null || id === undefined ? '' : id);
    if (!key || seen[key]) return;
    seen[key] = true;
    wanted.push(key);
  });

  var byId = Object.create(null);
  wanted.forEach(function(id) { byId[id] = []; });
  var recordsById = findRowsByColumnValues_(transactionLogSheet_(), 1, wanted,
    TRANSACTION_LOG_WIDTH_);
  wanted.forEach(function(id) {
    (recordsById[id] || []).forEach(function(record) {
      try {
        var tx = txLogFromRecord_(record);
        if (tx.active === true) byId[id].push(tx);
      } catch (ignored) {
        // 壊れた1行で一覧全体を落とさず、その取引だけ表示値を空にする。
      }
    });
    if (byId[id].length !== 1) byId[id] = null;
    else byId[id] = byId[id][0];
  });
  return byId;
}

/**
 * 選択したカードフォルダから、時間の許す限り複数のファイルを取り込む。
 *
 * 次のファイルを始めるかは `runImport` の門が決める（71、`fileStartGate`）。
 * 呼出しの頭で前の呼出しの読取時刻を窓へ引き継ぎ（01）、終わりに残す ──
 * 窓は実行ごとに空から始まるので、引き継がないと呼出しの頭で読取の上限
 * （60回/分）を越えて20秒の罰を受ける。
 *
 * 呼出しごとに `IMPORT_CALL` を1行ログへ出す（段階ごとの時間と読取回数）。
 * 速さの話を推測から始めないための計器であり、明細の内容は入れない。
 */
function webAppRunImport(customerId, folderId, options) {
  return webAppImportCall_(customerId, folderId, options, false);
}

/** 複製と前検査は押下に1回だけ。準備からはファイルの処理へ進まない。 */
function webAppPrepareImport(customerId, folderId) {
  return webAppImportCall_(customerId, folderId, {}, true);
}

function webAppImportCall_(customerId, folderId, options, prepare) {
  var opts = options || {};
  var isLane = !prepare && opts.lane !== null && opts.lane !== undefined;
  var windowOpened = false;
  var assignedCandidates = [];
  var startLock = {count: apiScriptLockWaits_.count, ms: apiScriptLockWaits_.ms,
    worstMs: apiScriptLockWaits_.worstMs};
  // 合計の寿命は実行全体のまま、最悪値だけ呼出し区間で測って最後に戻す。
  if (prepare || isLane) apiScriptLockWaits_.worstMs = 0;
  var startedAt = importClockNow_();
  var startReads = Number(apiReadCount_) || 0;
  var startPacedMs = Number(apiReadPacedTotalMs_) || 0;
  var startBackoffMs = Number(apiBackoffTotalMs_) || 0;
  var startQuotaHits = Number(apiQuotaHitCount_) || 0;
  var startWindowErrors = Number(apiSharedReadWindowErrors_) || 0;
  var loaded = 0;
  var saved = 0;
  var stages = [];
  var report = null;
  var finalResult = null;
  var waitingFiles = null;
  var loggedError = null;
  function measureStage(name, fn) {
    var at = importClockNow_();
    var readsAt = Number(apiReadCount_) || 0;
    try {
      return fn();
    } finally {
      stages.push({name: name, ms: importClockNow_() - at,
        reads: (Number(apiReadCount_) || 0) - readsAt});
    }
  }

  try {
    if (!isLane) {
      loaded = prepare ? loadSharedReadWindowAll_(WEBAPP_IMPORT_LANES_) : loadSharedReadWindow_();
      windowOpened = true;
    }
    finalResult = webAppInvoke_(function() {
      if (isLane) {
        if (WEBAPP_IMPORT_LANES_ < 2 || !Number.isInteger(opts.lane) ||
            opts.lane < 0 || opts.lane >= WEBAPP_IMPORT_LANES_ || !opts.destinationSpreadsheetId ||
            !Array.isArray(opts.fileIds) || !opts.fileIds.length ||
            opts.fileIds.length > WEBAPP_MAX_FILES_PER_IMPORT_ || opts.fileIds.some(function(id, index) {
              return typeof id !== 'string' || id.length === 0 || opts.fileIds.indexOf(id) !== index;
            })) {
          throw new AuthorizationError('取込の割り振りが正しくありません。画面を開き直してから（F5）もう一度押してください。');
        }
        setReadLane_(opts.lane, WEBAPP_IMPORT_LANES_);
        loaded = loadSharedReadWindow_();
        windowOpened = true;
      }
      var now = new Date(startedAt);
      var selected = measureStage('authorize', function() {
        return webAppAuthorizeCustomer_(customerId, 'WEBAPP:記帳');
      });
      var customer = selected.customer;
      var suppliedDestinationId = opts.destinationSpreadsheetId === null ||
        opts.destinationSpreadsheetId === undefined || opts.destinationSpreadsheetId === '' ?
        null : String(opts.destinationSpreadsheetId);

      if (suppliedDestinationId) {
        measureStage('destination', function() {
          return webAppValidateDestination_(customer, suppliedDestinationId);
        });
      }

      var importAuthorized = measureStage('authorize', function() {
        return getAuthorizedCustomers(selected.scope.userEmail).some(function(candidate) {
          return String(candidate.customerId) === String(customer.customerId);
        });
      });
      if (!importAuthorized) {
        return webAppImportResult_(0, 0, suppliedDestinationId, [],
          'NO_AUTHORIZED_CUSTOMER', null);
      }
      if (prepare && WEBAPP_IMPORT_LANES_ < 2) {
        return webAppImportResult_(0, 0, null, [], 'PARALLEL_DISABLED', null);
      }

      var folderData = measureStage('folder', function() {
        var folder = webAppDirectChildFolder_(customer, folderId);
        var directFileIds = Object.create(null);
        webAppCardFolderFiles_(folder).forEach(function(file) {
          directFileIds[String(file.getId())] = true;
        });
        return {folder: folder, directFileIds: directFileIds};
      });
      var directFileIds = folderData.directFileIds;
      if (!prepare && !Object.keys(directFileIds).length) {
        return webAppImportResult_(0, 0, suppliedDestinationId, [], null, null);
      }
      var candidatesBeforeLease = measureStage('scan', function() {
        var waiting = [];
        var scanOptions = {now: now};
        if (!prepare && !isLane) scanOptions.waiting = waiting;
        var scanned = scanUnprocessedFiles(customer.customerId, scanOptions)
          .filter(function(candidate) {
            return Boolean(directFileIds[String(candidate.fileId)]) &&
              (!isLane || opts.fileIds.indexOf(String(candidate.fileId)) >= 0);
          });
        if (!prepare && !isLane) {
          var directWaiting = waiting.filter(function(item) {
            return Boolean(directFileIds[String(item.fileId)]);
          });
          if (directWaiting.length) {
            // 全部が取り込めるようになる時刻（いちばん遅い readyAt）を返す。
            var latestReadyAt = directWaiting.reduce(function(latest, item) {
              var at = Date.parse(item.readyAt);
              return at > latest ? at : latest;
            }, -Infinity);
            waitingFiles = {
              count: directWaiting.length,
              readyAt: toIso8601(new Date(latestReadyAt)),
              serverNow: toIso8601(new Date(startedAt))
            };
          }
        }
        return scanned;
      });

      var candidateData = measureStage('leases', function() {
        var leaseByFileId = Object.create(null);
        var importInProgress = false;
        activeLeases_().forEach(function(lease) {
          leaseByFileId[String(lease.fileId)] = lease;
          if (prepare && lease.purpose === 'PROCESS' &&
              String(lease.customerId) === String(customer.customerId) &&
              Number.isFinite(new Date(lease.lastHeartbeat).getTime()) &&
              startedAt - new Date(lease.lastHeartbeat).getTime() < LIVE_LEASE_MAX_AGE_SECONDS_ * 1000) {
            importInProgress = true;
          }
        });
        return {leaseByFileId: leaseByFileId, importInProgress: importInProgress,
          candidates: candidatesBeforeLease.filter(function(candidate) {
            return !leaseByFileId[String(candidate.fileId)];
          })};
      });
      var candidates = candidateData.candidates;
      assignedCandidates = candidates.map(function(candidate) { return String(candidate.fileId); });
      if (candidateData.importInProgress) {
        return webAppImportResult_(0, 0, null, [], 'IMPORT_IN_PROGRESS', null);
      }
      if (!candidates.length) {
        var emptyResult = webAppImportResult_(0, 0, suppliedDestinationId, [],
          candidatesBeforeLease.length ? 'LEASE_CONFLICT' : null, null);
        // 待ちが無いときは鍵そのものを付けない（画面は鍵の無いことを待ち無しとして扱う）。
        if (!prepare && !isLane && waitingFiles) emptyResult.waitingFiles = waitingFiles;
        return emptyResult;
      }

      var total = candidates.length;
      if (prepare) {
        report = measureStage('runImport', function() {
          return runImport({customerIds: [String(customer.customerId)], fileIds: assignedCandidates,
            prepareOnly: true, verifyAuditChain: true, precheckExcludesLeasedFiles: true, now: now});
        });
        var preparationCustomer = (report.customers || [])[0];
        var preparationStop = report.stoppedBy || preparationCustomer && preparationCustomer.skipped || null;
        var prepared = !preparationStop && preparationCustomer && preparationCustomer.prepared || [];
        var preparationResult = webAppImportResult_(0, prepared.length, null, [], preparationStop, null);
        if (prepared.length) {
          var preparedClone = measureStage('clone', function() {
            return webAppCloneDestination_(customer, now,
              webAppCardFolderNameSafe_(folderData.folder));
          });
          preparationResult.schemaValidation = preparedClone.schemaValidation;
          if (!preparedClone.schemaValidation.ok) {
            preparationResult.stoppedBy = preparedClone.schemaValidation.code || 'DESTINATION_SCHEMA_MISMATCH';
            prepared = [];
          } else {
            preparationResult.destinationSpreadsheetId = preparedClone.destinationSpreadsheetId;
            // §3.8 準備の道も、複製したときだけ `cardName` を返す（記帳は止めない）。
            preparationResult.cardName = preparedClone.cardName;
          }
        }
        preparationResult.fileIds = prepared;
        preparationResult.total = prepared.length;
        preparationResult.remaining = prepared.length;
        return preparationResult;
      }
      var elapsed = importClockNow_() - startedAt;
      if (elapsed + WEBAPP_IMPORT_BASE_TRIPS_ * WEBAPP_TRIP_WORST_MS_ >
          WEBAPP_DEADLINE_MS_) {
        return webAppImportResult_(0, total, suppliedDestinationId, [],
          'TIME_BUDGET', null);
      }

      var destinationSpreadsheetId = suppliedDestinationId;
      var schemaValidation = null;
      var cardName = null;
      if (!destinationSpreadsheetId) {
        var clone = measureStage('clone', function() {
          return webAppCloneDestination_(customer, now,
            webAppCardFolderNameSafe_(folderData.folder));
        });
        schemaValidation = clone.schemaValidation;
        if (!schemaValidation.ok) {
          return webAppImportResult_(0, total, undefined, [],
            schemaValidation.code || 'DESTINATION_SCHEMA_MISMATCH', schemaValidation);
        }
        destinationSpreadsheetId = clone.destinationSpreadsheetId;
        cardName = clone.cardName;
      }

      report = measureStage('runImport', function() {
        var importOptions = {
          customerIds: [String(customer.customerId)],
          fileIds: candidates.map(function(candidate) { return String(candidate.fileId); }),
          maxFilesPerCustomer: WEBAPP_MAX_FILES_PER_IMPORT_,
          fileStartGate: {startedAt: startedAt, deadlineMs: WEBAPP_DEADLINE_MS_,
            floorMs: WEBAPP_IMPORT_FILE_FLOOR_MS_, factor: WEBAPP_IMPORT_FILE_FACTOR_},
          destinationSpreadsheetId: destinationSpreadsheetId,
          // 監査ログ連鎖の検証は**1押下につき1回**にする。呼出しごとにやると
          // 41 秒（500行のSHA-256。2026-09-20 実測）を呼出しの数だけ払う。
          // 押下の2回目以降はクライアントが前回の転記先を渡してくるので、
          // それを「同じ押下の続き」の印として使う（§7.3.1）。**押下ごとには必ず走る。**
          verifyAuditChain: !suppliedDestinationId,
          now: now
        };
        if (isLane) {
          importOptions.verifyAuditChain = false;
          importOptions.retryRenames = false;
          importOptions.precheckExcludesLeasedFiles = true;
        }
        return runImport(importOptions);
      });
      var fileResults = [];
      (report.customers || []).forEach(function(customerReport) {
        (customerReport.files || []).forEach(function(fileResult) {
          if (fileResult.outcome !== 'DEFERRED_TIME_BUDGET') fileResults.push(fileResult);
        });
      });
      var done = fileResults.filter(function(fileResult) {
        return fileResult.outcome === 'WRITTEN' || fileResult.outcome === 'NO_WRITE';
      }).length;

      var stoppedBy = null;
      (report.customers || []).some(function(customerReport) {
        if (!customerReport.skipped) return false;
        stoppedBy = String(customerReport.skipped);
        return true;
      });
      if (report.stoppedBy) stoppedBy = String(report.stoppedBy);
      // **失敗したファイルがあれば押下を止める。**1呼出し1ファイルの頃は
      // `done === 0` で画面が止まって「処理中のまま止まっています」を出せた。
      // 複数ファイルで `done > 0` だと画面は次の呼出しへ進み、失敗した
      // ファイルを黙って飛ばしてしまう。
      if (fileResults.some(function(fileResult) {
        return fileResult.outcome === 'FAILED';
      })) {
        stoppedBy = 'FILE_FAILED';
      }
      if (fileResults.some(function(fileResult) {
        return fileResult.outcome === 'LEASE_CONFLICT';
      })) {
        stoppedBy = 'LEASE_CONFLICT';
      }
      var importResult = webAppImportResult_(done, total, destinationSpreadsheetId,
        fileResults, stoppedBy, schemaValidation);
      // §3.8 この呼出しで複製したときだけ。転記先を渡された呼出し・並列の道には付けない。
      if (!prepare && !isLane && !suppliedDestinationId && cardName) {
        importResult.cardName = cardName;
      }
      if (!prepare && !isLane && waitingFiles) importResult.waitingFiles = waitingFiles;
      return importResult;
    });
    if (prepare) {
      if (!finalResult.fileIds) finalResult.fileIds = [];
      finalResult.lanes = WEBAPP_IMPORT_LANES_;
      finalResult.maxFilesPerCall = WEBAPP_MAX_FILES_PER_IMPORT_;
    } else if (isLane) {
      var startedIds = finalResult.fileResults.map(function(file) { return String(file.fileId); });
      finalResult.notStarted = assignedCandidates.filter(function(id) { return startedIds.indexOf(id) < 0; });
      finalResult.skipped = opts.fileIds.filter(function(id) { return assignedCandidates.indexOf(id) < 0; });
      finalResult.lane = opts.lane;
    }
    return finalResult;
  } catch (error) {
    loggedError = String((error && error.code) || (error && error.name) || 'Error');
    throw error;
  } finally {
    if (windowOpened) {
      try { saved = prepare ? saveSharedReadWindowSplit_(WEBAPP_IMPORT_LANES_) : saveSharedReadWindow_(); }
      catch (ignoredSave) { }
    }
    try {
      var customerReport = report && (report.customers || []).length ? report.customers[0] : null;
      var fileResults = finalResult && Array.isArray(finalResult.fileResults) ?
        finalResult.fileResults : [];
      var precheck = customerReport && customerReport.integrity ? {
        findings: (customerReport.integrity.findings || []).length,
        stop: Boolean(customerReport.integrity.stop),
        indexesBuilt: Number(customerReport.integrity.indexesBuilt) || 0
      } : null;
      var record = {
        runId: report && report.runId || null,
        continuation: Boolean(opts.destinationSpreadsheetId),
        stages: stages,
        run: report && Array.isArray(report.stages) ? report.stages : [],
        precheck: precheck,
        files: fileResults.map(function(fileResult) {
          var waits = fileResult.waits || {};
          var waitMs = Object.keys(waits).reduce(function(total, name) {
            return total + (Number(waits[name]) || 0);
          }, 0);
          return {ms: Number(fileResult.elapsedMs) || 0,
            reads: Number(fileResult.reads) || 0, waitMs: waitMs,
            outcome: fileResult.outcome || null};
        }),
        gate: customerReport && customerReport.gate || null,
        sharedWindow: {loaded: loaded, saved: saved,
          errors: (Number(apiSharedReadWindowErrors_) || 0) - startWindowErrors},
        totalMs: importClockNow_() - startedAt,
        totalReads: (Number(apiReadCount_) || 0) - startReads,
        pacedMs: (Number(apiReadPacedTotalMs_) || 0) - startPacedMs,
        backoffMs: (Number(apiBackoffTotalMs_) || 0) - startBackoffMs,
        quotaHits: (Number(apiQuotaHitCount_) || 0) - startQuotaHits,
        done: finalResult ? Number(finalResult.done) || 0 : 0,
        total: finalResult ? Number(finalResult.total) || 0 : 0,
        stoppedBy: finalResult && finalResult.stoppedBy || null
      };
      // 待ちが無いときは waiting の鍵も付けない（既存の IMPORT_CALL の鍵の並びを保つ）。
      if (!prepare && !isLane && waitingFiles) {
        record.waiting = waitingFiles.count;
      }
      if (prepare || isLane) {
        record.prepare = Boolean(prepare);
        record.lane = prepare ? null : opts.lane;
        record.budget = apiReadBudget_;
        record.lock = {count: apiScriptLockWaits_.count - startLock.count,
          ms: apiScriptLockWaits_.ms - startLock.ms, worstMs: apiScriptLockWaits_.worstMs};
        if (precheck) precheck.excluded = Number(customerReport.integrity.excludedLeasedFiles) || 0;
        if (isLane) {
          record.notStarted = finalResult ? finalResult.notStarted.length : 0;
          record.skipped = finalResult ? finalResult.skipped.length : 0;
        }
      }
      if (loggedError) record.error = loggedError;
      Logger.log('IMPORT_CALL ' + JSON.stringify(record));
    } catch (ignoredLog) { }
    if (prepare || isLane) apiScriptLockWaits_.worstMs = Math.max(startLock.worstMs, apiScriptLockWaits_.worstMs);
    if (isLane) clearReadLane_();
  }
}

/**
 * 選択された PARTNER 要確認を、時間の許す限り確定する。
 *
 * 件ごとの読取（要確認・認可・取引）をやめ、要確認は頭で 1 回、認可は
 * （操作, 顧客）ごとに 1 回、取引はファイルごとに 1 回だけ読む。確定そのものは
 * ファイルごとにまとめ確定（55）へ渡し、ファイルを始める前に 55 の門を通す。
 * 戻り値の鍵と勘定の恒等式は以前と同じ（画面の繰り返しがそれで残りを決める）。
 */
function webAppResolveReviews(customerId, decisions, options) {
  return webAppInvoke_(function() {
    var startedAt = partnerBatchClockNow_();
    var opts = options || {};
    var batchId = opts.batchId === null || opts.batchId === undefined ? '' :
      String(opts.batchId);
    var operation = 'WEBAPP:要確認を確定' + (batchId ? ':' + batchId : '');
    authorize(ROLE.REVIEWER, String(customerId), {operation: operation});
    var wantedCustomerId = String(customerId);
    var customer = getCustomerById(wantedCustomerId);
    // 税の 2 つの表（§6.2）。§2.3 の顧客で 2 つのタブがあれば、今の 1 回の
    // 読取に鍵を足す（往復を増やさない）。§2.3 でない顧客は今とまったく同じ。
    var taxConfigured = taxCategoryConfigured_(customer);
    var taxKeys = taxConfigured ? taxTableMasterKeys_(customer) : [];
    var partnerMasterKeys = ['partnerListRows', 'commonPartnerRows', 'commonDictionaryRows'];
    taxKeys.forEach(function(key) { partnerMasterKeys.push(key); });
    var partnerMasters = readPartnerResolutionMasters_(partnerMasterKeys);
    var taxTablesForBatch;
    if (taxConfigured) {
      // タブが無ければ `present: false`（§5 の 2 → 確定では G に触らない。
      // `taxCategoryRecomputed_` が `TABLES_MISSING` を `changed: false` にする）。
      taxTablesForBatch = taxTablesFromMasterRows_(partnerMasters, taxKeys);
    }
    var partnerListRows = partnerMasters.partnerListRows;
    var reviewsById = Object.create(null);
    allReviewRecords_().forEach(function(review) {
      if (!Object.prototype.hasOwnProperty.call(reviewsById, String(review.reviewId))) {
        reviewsById[String(review.reviewId)] = review;
      }
    });

    var source = Array.isArray(decisions) ? decisions : [];
    var outcome = webAppResolveOutcome_();
    var prepared = [];
    for (var overflow = WEBAPP_MAX_DECISIONS_; overflow < source.length; overflow += 1) {
      var overflowDecision = source[overflow] || {};
      webAppDecisionError_(outcome, overflowDecision.reviewId,
        'TOO_MANY_DECISIONS', '一度に確定できるのは ' +
        WEBAPP_MAX_DECISIONS_ + ' 件までです。');
    }

    var authorizationCache = Object.create(null);
    var acceptedCount = Math.min(source.length, WEBAPP_MAX_DECISIONS_);
    for (var index = 0; index < acceptedCount; index += 1) {
      var decision = source[index] || {};
      var reviewId = decision.reviewId === null || decision.reviewId === undefined ? '' :
        String(decision.reviewId);
      var review = reviewsById[reviewId];
      if (!review) {
        webAppDecisionError_(outcome, reviewId, 'REVIEW_NOT_FOUND',
          'この要確認は見つかりませんでした。他の担当者が確定したか、取り消された可能性があります。画面を再読み込みしてください。');
        continue;
      }

      var partnerName = decision.partnerName === null || decision.partnerName === undefined ? '' :
        String(decision.partnerName).trim();
      // 取引先欄の「取引先不明」は名前ではなく、I列へ印を残して確定する指示である
      // （§15 の 2）。判定はサーバーで行う ── 古い画面が名前として送ってきても、
      // F列と辞書に実在しない取引先を入れない。
      var code = isPartnerUnknownLabel(partnerName) ? 'RESOLVE_PARTNER_UNKNOWN' :
        (partnerName ? 'ADOPT_EXISTING_PARTNER' : 'RESOLVE_WITHOUT_PARTNER');
      var reviewCustomerId = String(review.customerId);
      var authKey = JSON.stringify([code, reviewCustomerId]);
      var authEntry;
      if (Object.prototype.hasOwnProperty.call(authorizationCache, authKey)) {
        authEntry = authorizationCache[authKey];
      } else {
        try {
          authEntry = {value: authorizeOperation(code, reviewCustomerId, {})};
        } catch (authorizationError) {
          authEntry = {error: authorizationError};
        }
        authorizationCache[authKey] = authEntry;
      }
      if (authEntry.error) {
        var authorizationFailure = authEntry.error;
        webAppDecisionError_(outcome, reviewId,
          authorizationFailure && authorizationFailure.code || 'RESOLVE_FAILED',
          menuOperationErrorMessage_(authorizationFailure));
        continue;
      }
      if (reviewCustomerId !== wantedCustomerId) {
        webAppDecisionError_(outcome, reviewId, 'REVIEW_CUSTOMER_MISMATCH',
          'この要確認は選択中の顧客のものではありません。画面を再読み込みしてからやり直してください。');
        continue;
      }
      if (review.status !== 'OPEN' && review.status !== 'IN_PROGRESS') {
        webAppDecisionError_(outcome, reviewId, 'ALREADY_SETTLED',
          'この要確認はすでに確定済みです。画面を再読み込みしてください。');
        continue;
      }
      prepared.push({decision: decision, review: review, reviewId: reviewId,
        partnerName: partnerName, code: code, auth: authEntry.value});
    }

    var filesById = Object.create(null);
    var fileGroups = [];
    prepared.forEach(function(item) {
      var fileId = String(item.review.fileId);
      if (!Object.prototype.hasOwnProperty.call(filesById, fileId)) {
        filesById[fileId] = {fileId: fileId, items: []};
        fileGroups.push(filesById[fileId]);
      }
      filesById[fileId].items.push(item);
    });

    var commonNamesForClick = prepared.filter(function(item) {
      return item.code === 'ADOPT_EXISTING_PARTNER' && item.decision.scope === 'COMMON';
    }).map(function(item) { return item.partnerName; });
    var attemptedCount = 0;
    if (fileGroups.length) {
      try {
        var transactionsByFile = findRowsByColumnValues_(transactionLogSheet_(), 5,
          fileGroups.map(function(group) { return group.fileId; }), TRANSACTION_LOG_WIDTH_);
        fileGroups.forEach(function(group) {
          group.txsById = Object.create(null);
          transactionsByFile[group.fileId].map(txLogFromRecord_).forEach(function(tx) {
            if (!tx.active) return;
            var key = String(tx.fullTxId);
            if (!group.txsById[key]) group.txsById[key] = [];
            group.txsById[key].push(tx);
          });
        });
      } catch (transactionReadError) {
        var readCode = transactionReadError && transactionReadError.code || 'RESOLVE_FAILED';
        fileGroups.forEach(function(group) {
          group.items.forEach(function(item) {
            webAppDecisionError_(outcome, item.reviewId, readCode,
              menuOperationErrorMessage_(transactionReadError));
          });
          attemptedCount += group.items.length;
        });
        outcome.remaining = outcome.notAttempted;
        return outcome;
      }
    }

    var maxBatchMs = 0;
    var perCallLimit = Math.max(0, Math.floor(Number(WEBAPP_MAX_PER_CALL_) || 0));
    function deferUnstartedFiles(firstIndex) {
      for (var deferredIndex = firstIndex; deferredIndex < fileGroups.length; deferredIndex += 1) {
        var deferredCount = fileGroups[deferredIndex].items.length;
        outcome.notAttempted += deferredCount;
        outcome.deferredByFile += deferredCount;
      }
    }

    var stopAfterFile = false;
    for (var fileIndex = 0; fileIndex < fileGroups.length; fileIndex += 1) {
      var fileGroup = fileGroups[fileIndex];
      if (attemptedCount >= perCallLimit) {
        deferUnstartedFiles(fileIndex);
        break;
      }

      var fileId = fileGroup.fileId;
      var queue = fileGroup.items.slice();
      var txsById = fileGroup.txsById;
      var fileStartedAt = null;
      var fileTouched = false;
      var leaseConflict = false;
      var leaseErrorReported = false;
      var followUpKnown = true;
      var orphanCandidates = null;

      while (queue.length) {
        var gateMaxBatchMs = maxBatchMs;
        if (fileStartedAt !== null) {
          gateMaxBatchMs = Math.max(gateMaxBatchMs, partnerBatchClockNow_() - fileStartedAt);
        }
        if (!partnerBatchMayStart_({startedAt: startedAt, deadlineMs: WEBAPP_DEADLINE_MS_,
            floorMs: PARTNER_BATCH_FLOOR_MS_, factor: PARTNER_BATCH_FACTOR_,
            maxBatchMs: gateMaxBatchMs})) {
          outcome.notAttempted += queue.length;
          if (fileStartedAt === null) outcome.deferredByFile += queue.length;
          stopAfterFile = true;
          break;
        }

        if (fileStartedAt === null) {
          fileStartedAt = partnerBatchClockNow_();
        }

        var available = perCallLimit - attemptedCount;
        if (available < 1) {
          outcome.notAttempted += queue.length;
          stopAfterFile = true;
          break;
        }
        var sendCount = Math.min(queue.length, available);
        var sentItems = queue.slice(0, sendCount);
        var laterItems = queue.slice(sendCount);
        var batchDecisions = sentItems.map(function(item) {
          var transactions = txsById[String(item.review.fullTxId || '')] || [];
          var tx = transactions.length === 1 ? transactions[0] : null;
          var learn = item.code === 'ADOPT_EXISTING_PARTNER' &&
            Boolean(item.review.merchantNormalized) &&
            !isCardNamePartnerPurpose(customer, tx && tx.planned ? tx.planned.i : '') &&
            !Boolean(item.decision.sameMerchantConflict);
          return {reviewId: item.reviewId, operation: item.code,
            partnerName: item.partnerName, learn: learn, scope: item.decision.scope};
        });

        var componentResult;
        try {
          // 税の表は §2.3 の顧客だけ渡す（§2.3 でない顧客は今と同じ鍵・同じ読取）。
          var partnerBatchOptions = {actor: sentItems[0].auth.userEmail, customer: customer,
            partnerListRows: partnerListRows, commonPartnerRows: partnerMasters.commonPartnerRows,
            commonDictionaryRows: partnerMasters.commonDictionaryRows, commonNamesForClick: commonNamesForClick};
          if (taxConfigured) partnerBatchOptions.taxTables = taxTablesForBatch;
          componentResult = resolvePartnerReviewsBatch(wantedCustomerId, fileId, batchDecisions,
            partnerBatchOptions);
        } catch (componentError) {
          followUpKnown = false;
          var componentCode = componentError && componentError.code || 'RESOLVE_FAILED';
          sentItems.forEach(function(item) {
            webAppDecisionError_(outcome, item.reviewId, componentCode,
              menuOperationErrorMessage_(componentError));
          });
          attemptedCount += sentItems.length;
          fileTouched = true;
          queue = laterItems;
          continue;
        }

        var followUp = componentResult.followUp;
        if (followUp && Number.isInteger(followUp.orphanCandidates) &&
            followUp.orphanCandidates >= 0) {
          orphanCandidates = followUp.orphanCandidates;
        } else {
          followUpKnown = false;
        }

        var returnedNotAttempted = componentResult.notAttemptedReviewIds || [];
        var processedNow = Math.max(0, sentItems.length - returnedNotAttempted.length);
        (componentResult.resolvedReviewIds || []).forEach(function(reviewId) {
          outcome.resolved += 1;
          outcome.resolvedReviewIds.push(String(reviewId));
        });
        outcome.committed += (componentResult.committedReviewIds || []).length;
        (componentResult.unmet || []).forEach(function(item) { outcome.unmet.push(item); });
        (componentResult.errors || []).forEach(function(error) {
          var itemReview = reviewsById[String(error.reviewId)];
          var errorCode = error && error.code || 'RESOLVE_FAILED';
          webAppDecisionError_(outcome, error && error.reviewId, errorCode,
            webAppResolveErrorMessage_(errorCode, error && error.message,
              itemReview, txsById));
        });

        var skippedIds = (componentResult.skippedByLeaseReviewIds || []).map(String);
        if (componentResult.leaseConflict) {
          var leasePendingIds = skippedIds.concat(returnedNotAttempted.map(String))
            .concat(laterItems.map(function(item) { return item.reviewId; }));
          if (!leaseErrorReported && leasePendingIds.length) {
            webAppDecisionError_(outcome, leasePendingIds[0], 'LEASE_CONFLICT',
              menuLeaseConflictText_(null));
            leaseErrorReported = true;
            leasePendingIds.shift();
          }
          outcome.skippedByLease += leasePendingIds.length;
          outcome.skippedByLeaseReviewIds =
            outcome.skippedByLeaseReviewIds.concat(leasePendingIds);
          attemptedCount += processedNow;
          fileTouched = fileTouched || processedNow > 0;
          leaseConflict = true;
          queue = [];
          break;
        }

        outcome.skippedByLease += skippedIds.length;
        outcome.skippedByLeaseReviewIds = outcome.skippedByLeaseReviewIds.concat(skippedIds);
        attemptedCount += processedNow;
        fileTouched = fileTouched || processedNow > 0;
        queue = sentItems.slice(processedNow).concat(laterItems);
        if (!processedNow && queue.length) {
          outcome.notAttempted += queue.length;
          if (!fileTouched) outcome.deferredByFile += queue.length;
          queue = [];
          stopAfterFile = true;
          break;
        }
      }

      if (fileTouched && !leaseConflict) {
        if (!(followUpKnown && orphanCandidates === 0)) {
          try {
            var committed = commitSettledTransactions_(fileId);
            outcome.deferredCommits += Number(committed && committed.deferred || 0);
          } catch (commitError) {
            webAppFileError_(outcome, fileId, commitError);
          }
        }
        try {
          outcome.completedFiles.push(completeFileIfFullyResolved_(fileId,
            {readLeases: activeLeases_}));
        } catch (completeError) {
          webAppFileError_(outcome, fileId, completeError);
        }
      }
      if (fileStartedAt !== null) {
        maxBatchMs = Math.max(maxBatchMs, partnerBatchClockNow_() - fileStartedAt);
      }
      if (stopAfterFile) {
        deferUnstartedFiles(fileIndex + 1);
        break;
      }
    }

    outcome.remaining = outcome.notAttempted;
    return outcome;
  });
}

/** 一覧の表示後に状態が変わり得るため、実行直前に読み直してメニューの部品へ渡す。 */
function webAppResolveOtherReview(customerId, reviewId, code, inputs) {
  return webAppInvoke_(function() {
    var startedAt = Date.now();
    var selected = webAppAuthorizeCustomer_(customerId, 'WEBAPP:その他の要確認を確定');
    var role = selected.scope.rolesByCustomerId[selected.customer.customerId];
    var review = getReviewById(String(reviewId));
    if (!review) return {ok: false, code: 'REVIEW_NOT_FOUND'};
    if (String(review.customerId) !== String(customerId))
      return {ok: false, code: 'REVIEW_CUSTOMER_MISMATCH'};
    if (review.status !== 'OPEN' && review.status !== 'IN_PROGRESS')
      return {ok: false, code: 'ALREADY_SETTLED'};
    if (review.reviewType === 'INTEGRITY' || review.reviewType === 'FILE_CHANGED')
      return {ok: false, code: 'NOT_SUPPORTED'};
    var item = webAppOtherReviewItem_(review);
    var live;
    if (item.kind === 'FILE') {
      live = {liveTransactionCount: getTransactionsByStatus(String(review.fileId),
        [TX_STATUS.PREPARED, TX_STATUS.WRITING, TX_STATUS.COMMITTED, TX_STATUS.REVIEW_REQUIRED]).length};
    } else {
      live = webAppTransactionsById_([review.fullTxId])[String(review.fullTxId)];
      if (!live) return {ok: false, code: 'TRANSACTION_MISSING'};
    }
    code = String(code);
    var option = webAppOtherReviewOptions_(item, role, live).filter(function(candidate) {
      return candidate.code === code;
    })[0];
    if (!option) return {ok: false, code: 'OPERATION_NOT_OFFERED'};
    if (!option.enabled) return {ok: false, code: 'OPERATION_DISABLED', message: option.disabledReason};
    var decisionInputs = {reviewId: review.reviewId};
    if (code === 'FIX_DATE_AMOUNT') {
      var date = parseCorrectedDate_(inputs && inputs.correctedDate, new Date());
      var amount = parseCorrectedAmount_(inputs && inputs.correctedAmount);
      if (date === null) return {ok: false, code: 'INVALID_DATE'};
      if (amount === null) return {ok: false, code: 'INVALID_AMOUNT'};
      if (review.reviewType === 'DATE' && date === '') return {ok: false, code: 'DATE_REQUIRED'};
      if (review.reviewType === 'AMOUNT' && amount === '') return {ok: false, code: 'AMOUNT_REQUIRED'};
      if (date !== '') decisionInputs.correctedDate = date;
      if (amount !== '') decisionInputs.correctedAmount = amount;
    }
    var outcome = applyResolveDecision_(item, code, decisionInputs,
      {startedAt: startedAt, auditReason: 'WEBAPP'});
    if ((code === 'REJECT_COUNT_MISMATCH' || code === 'RESIZE_INPUT') && outcome.resolved === 1) {
      try {
        recordError(String(review.fileId),
          {code: 'SOURCE_REQUIRES_CUSTOMER_FIX', detail: String(review.reviewType)});
      } catch (error) {
        // 確定は済んでいるため、理由の記録だけが失敗したことを分けて伝える。
        outcome.errors.push({code: 'REASON_NOT_RECORDED',
          message: '差し戻しの理由を処理ログに残せませんでした（ファイルは【要修正】になっています）。'});
      }
    }
    return {ok: true, reviewId: review.reviewId, code: code, label: option.label,
      reviewType: String(review.reviewType),
      typeLabel: MENU_REVIEW_TYPE_LABELS_[review.reviewType] || String(review.reviewType),
      scope: item.kind, fileId: String(review.fileId), fileName: menuDisplayFileName_(review) || '（ファイル名不明）',
      resolved: outcome.resolved, committed: outcome.committed, unmetTexts: outcome.unmet.map(menuUnmetText_),
      completedFiles: outcome.completedFiles.filter(function(completed) {
        return completed && completed.completed;
      }).map(function(completed) {
        return {fileId: String(completed.fileId), stateLabel: menuFileStateLabel_(completed.state)};
      }),
      rewound: outcome.rewoundFiles.length > 0,
      errors: outcome.errors.map(function(error) {
        return {code: error.code || null, message: String(error.message || '')};
      }),
      compaction: (outcome.compactions || [])[0] || null,
      notAttempted: outcome.notAttempted, skippedByLease: outcome.skippedByLease};
  });
}

/**
 * 「その他の要確認」の計上（`POST_PRIOR_YEAR`・`POST_ZERO_AMOUNT`）を、
 * ファイルごとにサーバー側でまとめて確定する
 * （`work/spec_other_reviews_post_batch.md` §2.2）。
 *
 * 1 件ずつ `webAppResolveOtherReview` を呼ぶと 1 件で読取を 20 回前後使うため、
 * 1 分に 2〜3 件しか進まない。ここでは要確認を頭で 1 回・取引を 1 回読み、
 * 確定そのものはファイルごとに部品 55 へ渡す ── 読取は件数に依らない。
 *
 * **押せるかどうかは 1 件ずつの経路と同じ関数・同じ材料で決める**
 * （`webAppOtherReviewOptions_`）。判定を写すと片方だけ直す事故が起きる。
 * **対象外の 2 つ（`EXCLUDE_PRIOR_YEAR`・`EXCLUDE`）は部品 57
 * （`excludeOtherReviewsBatch`）へ渡す。**計上と同じく、押せるかの判定は
 * 件ごとにここで掛かる。役割（`REVIEWER` 以上）・取引の状態・freee 取込済み・
 * 種別はここで外れる。**役割を部品へ渡す理由**は、1 件ずつの経路が要確認行の
 * AE（役割）に書くからである（部品 57 が同じ列に書く）。
 *
 * 戻り値の勘定：受け取った ID は（同じ ID が 2 回あっても回ごとに）
 * `resolvedReviewIds`・`reviewId` のある `errors`・`skippedByLeaseReviewIds`・
 * `notAttemptedReviewIds` のどれか 1 つだけに入る。画面はこれで「残り」を決める。
 */
function webAppResolveOtherReviewsBatch(customerId, reviewIds, code) {
  return webAppInvoke_(function() {
    var startedAt = partnerBatchClockNow_();
    var readsAtStart = apiReadCount_;
    var authorized = webAppAuthorizeCustomer_(customerId, 'WEBAPP:その他の要確認をまとめて確定');
    var role = authorized.scope.rolesByCustomerId[authorized.customer.customerId];
    code = String(code);
    if (WEBAPP_OTHER_BATCH_CODES_.indexOf(code) < 0) {
      return {ok: false, code: 'OPERATION_NOT_BATCHABLE'};
    }
    if (!Array.isArray(reviewIds)) return {ok: false, code: 'INVALID_REQUEST'};
    // 1 件ずつの経路（`applyResolveDecision_`）と同じ認可と実行者。
    var auth = authorizeOperation(code, String(customerId), {});
    var actor = auth.userEmail;
    var wantedCustomerId = String(customerId);

    var result = {
      ok: true, code: code,
      label: (MENU_RESOLVE_OPERATIONS_[code] || {}).label || code,
      resolved: 0, committed: 0, resolvedReviewIds: [], unmetTexts: [], errors: [],
      skippedByLeaseReviewIds: [], leaseConflicts: [], notAttemptedReviewIds: [],
      completedFiles: [], deferredCommits: 0, compactions: []
    };
    var ids = reviewIds.map(function(id) {
      return id === null || id === undefined ? '' : String(id);
    });
    var filesPassed = 0;
    function finish() {
      // 数とコードだけ。明細の値・店名・ファイル名・取引先名は出さない。
      Logger.log('OTHER_REVIEWS_BATCH ' + JSON.stringify({code: code, items: ids.length,
        resolved: result.resolved, committed: result.committed,
        errors: result.errors.length,
        skippedByLease: result.skippedByLeaseReviewIds.length,
        notAttempted: result.notAttemptedReviewIds.length, files: filesPassed,
        completedFiles: result.completedFiles.length,
        ms: partnerBatchClockNow_() - startedAt, reads: apiReadCount_ - readsAtStart}));
      return result;
    }

    ids.slice(WEBAPP_MAX_DECISIONS_).forEach(function(id) {
      result.errors.push({reviewId: id, code: 'TOO_MANY_DECISIONS',
        message: '一度に確定できるのは ' + WEBAPP_MAX_DECISIONS_ + ' 件までです。'});
    });
    var accepted = ids.slice(0, WEBAPP_MAX_DECISIONS_);
    if (!accepted.length) return finish();

    // 要確認は頭で 1 回だけ読む（同じ ID が複数行なら最初の行）。
    var reviewsById = Object.create(null);
    allReviewRecords_().forEach(function(review) {
      var key = String(review.reviewId);
      if (!Object.prototype.hasOwnProperty.call(reviewsById, key)) reviewsById[key] = review;
    });
    var seenReviewIds = Object.create(null);
    var checked = [];
    accepted.forEach(function(reviewId) {
      if (seenReviewIds[reviewId]) {
        result.errors.push({reviewId: reviewId, code: 'DUPLICATE_DECISION',
          message: partnerBatchMessage_('DUPLICATE_DECISION')});
        return;
      }
      seenReviewIds[reviewId] = true;
      var review = reviewsById[reviewId];
      var failure = null;
      if (!review) failure = {code: 'REVIEW_NOT_FOUND', message: ''};
      else if (String(review.customerId || '') !== wantedCustomerId) {
        failure = {code: 'REVIEW_CUSTOMER_MISMATCH', message: ''};
      } else if (review.status !== 'OPEN' && review.status !== 'IN_PROGRESS') {
        failure = {code: 'ALREADY_SETTLED', message: ''};
      } else if (String(review.reviewType) === 'INTEGRITY' ||
          String(review.reviewType) === 'FILE_CHANGED') {
        failure = {code: 'NOT_SUPPORTED', message: ''};
      } else if (!isTransactionScopedReviewType(review.reviewType)) {
        failure = {code: 'OPERATION_NOT_OFFERED', message: ''};
      } else if (!String(review.fileId || '')) {
        failure = {code: 'REVIEW_FILE_MISSING',
          message: '要確認の元ファイルが分かりません。管理者へ連絡してください。'};
      }
      if (failure) {
        result.errors.push({reviewId: reviewId, code: failure.code, message: failure.message});
        return;
      }
      checked.push({reviewId: reviewId, review: review, failed: false});
    });

    if (!checked.length) return finish();
    // 残った件の取引を 1 回だけ読む。押せるかの判定は 1 件ずつの経路と同じ材料。
    var txsById = Object.create(null);
    var byFullTxId = webAppTransactionsById_(checked.map(function(item) {
      return item.review.fullTxId;
    }));
    checked.forEach(function(item) {
      var key = String(item.review.fullTxId || '');
      var tx = byFullTxId[key] || null;
      txsById[key] = tx ? [tx] : [];
      if (!tx) {
        item.failed = true;
        result.errors.push({reviewId: item.reviewId, code: 'TRANSACTION_MISSING', message: ''});
        return;
      }
      var option = webAppOtherReviewOptions_(webAppOtherReviewItem_(item.review), role, tx)
        .filter(function(candidate) { return candidate.code === code; })[0];
      if (!option) {
        item.failed = true;
        result.errors.push({reviewId: item.reviewId, code: 'OPERATION_NOT_OFFERED', message: ''});
        return;
      }
      if (!option.enabled) {
        item.failed = true;
        result.errors.push({reviewId: item.reviewId, code: 'OPERATION_DISABLED',
          message: String(option.disabledReason || '')});
        return;
      }
      item.tx = tx;
    });

    var ready = checked.filter(function(item) { return !item.failed; });
    if (!ready.length) return finish();
    var customer = getCustomerById(wantedCustomerId);
    var fileGroups = [];
    var groupsByFile = Object.create(null);
    ready.forEach(function(item) {
      var fileId = String(item.review.fileId);
      if (!Object.prototype.hasOwnProperty.call(groupsByFile, fileId)) {
        groupsByFile[fileId] = {fileId: fileId,
          fileName: menuDisplayFileName_(item.review) || '（ファイル名不明）', items: []};
        fileGroups.push(groupsByFile[fileId]);
      }
      groupsByFile[fileId].items.push(item);
    });

    var maxBatchMs = 0;
    var stopAll = false;
    function deferItems(items) {
      items.forEach(function(item) { result.notAttemptedReviewIds.push(item.reviewId); });
    }
    function deferFiles(fromIndex) {
      for (var index = fromIndex; index < fileGroups.length; index += 1) {
        deferItems(fileGroups[index].items);
      }
    }

    for (var fileIndex = 0; fileIndex < fileGroups.length && !stopAll; fileIndex += 1) {
      var group = fileGroups[fileIndex];
      var fileId = group.fileId;
      var fileName = group.fileName;
      var queue = group.items.slice();
      var fileStartedAt = null;
      var fileTouched = false;
      var filePassed = false;
      var leaseConflict = false;
      var followUpKnown = true;
      var orphanCandidates = null;

      while (queue.length && !stopAll) {
        // まとまりを始める前に毎回、門を通す（`webAppResolveReviews` と同じ掛け方。
        // `maxBatchMs` はこの呼出しで済んだファイルの所要の最大値）。
        var gateMaxBatchMs = maxBatchMs;
        if (fileStartedAt !== null) {
          gateMaxBatchMs = Math.max(gateMaxBatchMs, partnerBatchClockNow_() - fileStartedAt);
        }
        if (!partnerBatchMayStart_({startedAt: startedAt, deadlineMs: WEBAPP_DEADLINE_MS_,
            floorMs: PARTNER_BATCH_FLOOR_MS_, factor: PARTNER_BATCH_FACTOR_,
            maxBatchMs: gateMaxBatchMs})) {
          deferItems(queue);
          deferFiles(fileIndex + 1);
          stopAll = true;
          break;
        }
        if (fileStartedAt === null) fileStartedAt = partnerBatchClockNow_();
        if (!filePassed) {
          filePassed = true;
          fileTouched = true;
          filesPassed += 1;
        }
        var sent = queue.slice();
        var componentResult;
        try {
          // **関数は呼ぶ時に名前で引く**（テストが包めるように。読み込み時に
          // 変数へ控えない）。対象外は部品 57、計上は部品 55 へ渡す。
          var isExclude = WEBAPP_OTHER_EXCLUDE_CODES_.indexOf(code) >= 0;
          componentResult = isExclude ?
            excludeOtherReviewsBatch(wantedCustomerId, fileId,
              sent.map(function(item) { return {reviewId: item.reviewId, operation: code}; }),
              {actor: actor, role: role || null, customer: customer}) :
            resolvePartnerReviewsBatch(wantedCustomerId, fileId,
              sent.map(function(item) { return {reviewId: item.reviewId, operation: code}; }),
              {actor: actor, customer: customer});
        } catch (componentError) {
          // 想定外の失敗の後で他のファイルへ進まない（そのファイルの後始末だけ）。
          var componentCode = String(componentError && componentError.code || 'RESOLVE_FAILED');
          sent.forEach(function(item) {
            result.errors.push({reviewId: item.reviewId, code: componentCode,
              message: menuOperationErrorMessage_(componentError)});
          });
          deferFiles(fileIndex + 1);
          stopAll = true;
          break;
        }

        // 部品の `errors` は、リース衝突の判定より**前**に写す（`webAppResolveReviews`
        // と同じ順）。部品はリースを取る前の手順 2 で弾いた件（`ALREADY_SETTLED`・
        // `REVIEW_NOT_FOUND`・`DUPLICATE_TRANSACTION` など）を `errors` に入れて返すので、
        // リース衝突のときに写さないとその件が戻り値のどこにも入らず、勘定が合わなくなる。
        (componentResult.errors || []).forEach(function(error) {
          var errorCode = String(error && error.code || 'RESOLVE_FAILED');
          result.errors.push({reviewId: String(error && error.reviewId || ''), code: errorCode,
            message: webAppResolveErrorMessage_(errorCode, error && error.message,
              reviewsById[String(error && error.reviewId || '')], txsById)});
        });

        if (componentResult.leaseConflict) {
          // このファイルだけ手を付けずに次のファイルへ（他のファイルは空いているかも）。
          var leaseIds = [];
          (componentResult.skippedByLeaseReviewIds || []).forEach(function(id) {
            if (leaseIds.indexOf(String(id)) < 0) leaseIds.push(String(id));
          });
          (componentResult.notAttemptedReviewIds || []).forEach(function(id) {
            if (leaseIds.indexOf(String(id)) < 0) leaseIds.push(String(id));
          });
          leaseIds.forEach(function(id) { result.skippedByLeaseReviewIds.push(id); });
          result.leaseConflicts.push({fileId: fileId, fileName: fileName,
            message: menuLeaseConflictText_(null)});
          leaseConflict = true;
          queue = [];
          break;
        }

        var followUp = componentResult.followUp;
        if (followUp && Number.isInteger(followUp.orphanCandidates) &&
            followUp.orphanCandidates >= 0) {
          orphanCandidates = followUp.orphanCandidates;
        } else {
          followUpKnown = false;
        }
        (componentResult.resolvedReviewIds || []).forEach(function(id) {
          result.resolvedReviewIds.push(String(id));
        });
        result.resolved = result.resolvedReviewIds.length;
        result.committed += (componentResult.committedReviewIds || []).length;
        (componentResult.unmet || []).forEach(function(item) {
          result.unmetTexts.push(menuUnmetText_(item));
        });
        (componentResult.skippedByLeaseReviewIds || []).forEach(function(id) {
          result.skippedByLeaseReviewIds.push(String(id));
        });
        (componentResult.compactions || []).forEach(function(compaction) {
          result.compactions.push(compaction);
        });

        var returnedNotAttempted = (componentResult.notAttemptedReviewIds || []).map(String);
        var processedNow = Math.max(0, sent.length - returnedNotAttempted.length);
        if (processedNow < 1) {
          // 1 件も進まなかったまとまり。残りは次の呼出しに回す。
          deferItems(sent);
          deferFiles(fileIndex + 1);
          stopAll = true;
          queue = [];
          break;
        }
        queue = sent.slice(processedNow);
      }

      // 後始末はファイルごとに 1 回（リース衝突で終わらなかったファイルだけ）。
      if (fileTouched && !leaseConflict) {
        if (!(followUpKnown && orphanCandidates === 0)) {
          try {
            var settled = commitSettledTransactions_(fileId);
            result.deferredCommits += Number(settled && settled.deferred || 0);
          } catch (commitError) {
            webAppFileError_(result, fileId, commitError);
          }
        }
        try {
          var completion = completeFileIfFullyResolved_(fileId, {readLeases: activeLeases_});
          if (completion && completion.completed) {
            result.completedFiles.push({fileId: fileId, fileName: fileName,
              stateLabel: menuFileStateLabel_(completion.state)});
          }
        } catch (completeError) {
          webAppFileError_(result, fileId, completeError);
        }
      }
      if (fileStartedAt !== null) {
        maxBatchMs = Math.max(maxBatchMs, partnerBatchClockNow_() - fileStartedAt);
      }
    }

    return finish();
  });
}

function webAppResolveErrorMessage_(code, message, review, txsById) {
  if (code === 'STATE_TRANSITION') {
    var transactions = review && txsById[String(review.fullTxId || '')] || [];
    var status = transactions.length === 1 ? transactions[0].transactionStatus : '不明';
    return 'この取引は既に取り消されたか除外されています（状態 ' +
      (status || '不明') + '）。画面を再読み込みしてください。';
  }
  if (code === 'LEASE_CONFLICT') return menuLeaseConflictText_(null);
  if (message) return String(message);
  return 'この要確認は確定できませんでした（' + code +
    '）。管理者へ連絡してください。';
}


/**
 * 前の呼出しが残した詰める処理の印を、取引 ID の位置から直す（§2.3）。
 * **例外は飲み込む。**印だけが読めない・直せないときも、この関数は例外を出さないので
 * `fn()` へ進む。プロパティ全体が読めないときは、その前の
 * `loadSettingsFromProperties()` で止まる。直せなければ書込は門が止める。
 */
function repairPendingDestinationCompaction_() {
  try {
    var marker = readDestinationCompactionMarker_();
    if (!marker) return;
    withScriptLock_(function() {
      var fresh = readDestinationCompactionMarker_();
      if (!fresh) return;
      settleDestinationCompaction_(fresh, activeUserEmail_());
    });
  } catch (ignored) {
    // 印だけが読めない・直せないときも、この関数は例外を出さないので `fn()` へ
    // 進む。プロパティ全体が読めないときは、その前の `loadSettingsFromProperties()`
    // で止まる。
  }
}

/** 公開関数の例外を、既存メニューと同じ日本語へ変換する。 */
function webAppInvoke_(fn) {
  try {
    // GAS は実行ごとにグローバルを作り直し、`SETTINGS` は既定へ戻る。画面の入口は
    // すべてここを通るので、スクリプトのプロパティの設定をここで 1 回だけ読む。
    // プロパティを読めないときは既定のまま進まず、この呼出しを止める（fail-closed）。
    loadSettingsFromProperties();
    repairPendingDestinationCompaction_();
    return fn();
  } catch (error) {
    var classified = classifyMenuError_(error);
    var lines = classified && Array.isArray(classified.lines) ? classified.lines : [];
    var originalMessage = String(error && error.message || error || '');
    var message = lines.length ? lines.join('\n') :
      '想定していないエラーです: ' + originalMessage;
    var wrapped = new Error(message);
    wrapped.name = error && error.name;
    wrapped.code = error && error.code;
    wrapped.reason = error && error.reason;
    throw wrapped;
  }
}

/** 顧客 ID を認可へ渡し、認可済みの顧客レコードを返す。 */
function webAppAuthorizeCustomer_(customerId, operation) {
  var wanted = String(customerId);
  var scope = authorize(ROLE.REVIEWER, wanted, {operation: operation});
  return {scope: scope, customer: scope.customers[0]};
}

/** Apps Script の反復子を配列へ移す。 */
function webAppIteratorToArray_(iterator) {
  var values = [];
  while (iterator.hasNext()) values.push(iterator.next());
  return values;
}

/** 顧客ルート直下にちょうど 1 段だけあるフォルダを引く。 */
function webAppDirectChildFolder_(customer, folderId) {
  var wanted = String(folderId === null || folderId === undefined ? '' : folderId);
  var folders = DriveApp.getFolderById(customer.sourceFolderId).getFolders();
  while (folders.hasNext()) {
    var folder = folders.next();
    if (String(folder.getId()) !== wanted) continue;
    // 読まない名前のフォルダは、カードフォルダとして選べない（直下に無いのと同じ扱い）。
    // 名前が読めないときは今までどおり返す（S10 と同じく、Drive の一時的な失敗で
    // 記帳を止めない。読める名前が「インポートシート」のときだけ止める）。
    var name = null;
    try { name = folder.getName(); } catch (ignored) { name = null; }
    if (isIgnoredSourceFolderName_(name)) break;
    return folder;
  }
  throw new AuthorizationError('選択されたフォルダはこの顧客の直下にありません。');
}

/**
 * カードフォルダのファイル。中のフォルダ（読まない名前を除く）もたどる。
 * @param {!Folder} folder カードフォルダ（根の直下のフォルダ）
 * @return {!Array<{file: !File, subFolderPath: (string|null)}>}
 *   subFolderPath はカードフォルダの直下なら null、
 *   中のフォルダなら名前を ' / ' でつないだ文字列（例：'家族カード'、'家族カード / 旧'）。
 */
function webAppCardFolderEntries_(folder) {
  var queue = [{folder: folder, path: [], depth: 0}];
  var visited = Object.create(null);
  var seenFolders = [];
  var seenFiles = Object.create(null);
  var entries = [];
  while (queue.length) {
    var current = queue.shift();
    // 同じフォルダを 2 回たどらない。ID が読めない Folder 風の物は、物の同一性で見る。
    if (seenFolders.indexOf(current.folder) >= 0) continue;
    seenFolders.push(current.folder);
    if (typeof current.folder.getId === 'function') {
      var id = String(current.folder.getId());
      if (visited[id]) continue;
      visited[id] = true;
    }
    webAppIteratorToArray_(current.folder.getFiles()).forEach(function(file) {
      var fileId = String(file.getId());
      if (seenFiles[fileId]) return;
      seenFiles[fileId] = true;
      entries.push({
        file: file,
        subFolderPath: current.path.length ? current.path.join(' / ') : null
      });
    });
    if (current.depth >= SOURCE_FOLDER_MAX_DEPTH_) continue;
    // テストの差し替えで `getFolders` を持たない Folder 風の物が渡ることがある。
    // 本物の Folder には必ずあるので、無いときは子が無いものとして扱う。
    if (typeof current.folder.getFolders !== 'function') continue;
    var children = webAppIteratorToArray_(current.folder.getFolders()).filter(function(child) {
      return !isIgnoredSourceFolderName_(child.getName());
    }).map(function(child) {
      return {folder: child, name: String(child.getName() || ''), id: String(child.getId())};
    });
    children.sort(function(left, right) {
      if (left.name !== right.name) return left.name < right.name ? -1 : 1;
      return left.id < right.id ? -1 : (left.id > right.id ? 1 : 0);
    });
    children.forEach(function(child) {
      queue.push({folder: child.folder, path: current.path.concat([child.name]),
        depth: current.depth + 1});
    });
  }
  return entries;
}

/** webAppCardFolderEntries_ の file だけの配列。 */
function webAppCardFolderFiles_(folder) {
  return webAppCardFolderEntries_(folder).map(function(entry) { return entry.file; });
}

/**
 * カードフォルダの名前を、例外を外へ出さずに読む（§S10）。
 * Drive がここで例外を出しても記帳を止めないため、読めなければ `null` を返す。
 * フォルダ名はログに書かない。
 */
function webAppCardFolderNameSafe_(folder) {
  try {
    if (!folder || typeof folder.getName !== 'function') return null;
    return folder.getName();
  } catch (error) {
    return null;
  }
}

/** カード名が引けなくても要確認を止めないよう、表示分だけをファイル単位で補う。 */
function webAppCardFolderNamesByFileId_(customer, fileIds) {
  var names = Object.create(null);
  var ids = fileIds.map(String).filter(function(fileId) {
    if (!fileId || Object.prototype.hasOwnProperty.call(names, fileId)) return false;
    names[fileId] = null;
    return true;
  });
  if (!ids.length) return names;

  var folderNames = Object.create(null);
  try {
    var folders = DriveApp.getFolderById(customer.sourceFolderId).getFolders();
    while (folders.hasNext()) {
      var folder = folders.next();
      // 読まない名前のフォルダはカードフォルダとして扱わない。
      if (isIgnoredSourceFolderName_(folder.getName())) continue;
      folderNames[String(folder.getId())] = String(folder.getName() || '');
    }
  } catch (ignored) {
    return names;
  }
  var rootId = String(customer.sourceFolderId);
  ids.forEach(function(fileId) {
    try {
      var parents = DriveApp.getFileById(fileId).getParents();
      var frontier = [];
      var visited = Object.create(null);
      var resolved = false;
      while (parents.hasNext()) {
        var parent = parents.next();
        var parentId = String(parent.getId());
        if (Object.prototype.hasOwnProperty.call(folderNames, parentId)) {
          names[fileId] = folderNames[parentId] || null;
          resolved = true;
          break;
        }
        if (parentId !== rootId && !visited[parentId]) {
          visited[parentId] = true;
          frontier.push(parent);
        }
      }
      // 直下で見つからなかったときだけ、カードフォルダまで上へたどる。
      for (var depth = 1; !resolved && depth <= SOURCE_FOLDER_MAX_DEPTH_ &&
          frontier.length; depth += 1) {
        var next = [];
        for (var index = 0; index < frontier.length; index += 1) {
          var ancestors = frontier[index].getParents();
          while (ancestors.hasNext()) {
            var ancestor = ancestors.next();
            var ancestorId = String(ancestor.getId());
            if (Object.prototype.hasOwnProperty.call(folderNames, ancestorId)) {
              names[fileId] = folderNames[ancestorId] || null;
              resolved = true;
              break;
            }
            if (ancestorId !== rootId && !visited[ancestorId]) {
              visited[ancestorId] = true;
              next.push(ancestor);
            }
          }
          if (resolved) break;
        }
        frontier = next;
      }
    } catch (ignored) {
      names[fileId] = null;
    }
  });
  return names;
}

/** 戻したファイルも未登録と同じ待ち時間で案内し、取込候補とのずれを防ぐ。 */
function webAppStableWaitMinutes_(updatedMs, nowMs) {
  if (updatedMs <= nowMs - 10 * 60 * 1000) return 0;
  return Math.max(1,
    Math.ceil((10 * 60 * 1000 - (nowMs - updatedMs)) / (60 * 1000)));
}

/**
 * 待ちの分。**最後に更新したのがこの呼出しをしている本人なら 0**（§6.3）。
 * `lookupId` が無いとき（ショートカットの指す先の日時を読めなかったとき）は
 * Drive を呼ばずに今のまま待つ。呼出しが失敗したときも今のまま待つ
 * （例外は外へ出さない）。`webAppStableWaitMinutes_` そのものは変えない。
 */
function webAppWaitMinutesForFile_(updatedMs, nowMs, lookupId) {
  var minutes = webAppStableWaitMinutes_(updatedMs, nowMs);
  if (minutes === 0 || !lookupId) return minutes;
  try {
    var meta = Drive.Files.get(String(lookupId),
      {fields: 'lastModifyingUser(me)', supportsAllDrives: true});
    if (driveModifiedByMe_(meta)) return 0;
  } catch (error) { /* 読めなければ今のまま待つ */ }
  return minutes;
}

/** ファイル一覧 1 行を作る。 */
function webAppFolderFile_(file, stateByFileId, nowMs) {
  var fileId = String(file.getId());
  var fileName = String(file.getName() || '');
  var updated = file.getLastUpdated();
  var updatedMs = updated instanceof Date ? updated.getTime() : new Date(updated).getTime();
  var mime = file.getMimeType();
  // 待ちを外してよいかは、ショートカットなら指す先の最後の更新者で見る。
  // 指す先の日時が読めないときは null にして、Drive を呼ばずに今のまま待つ。
  var waitLookupId = fileId;
  if (mime === DRIVE_SHORTCUT_MIME_) {
    try {
      updated = DriveApp.getFileById(file.getTargetId()).getLastUpdated();
      updatedMs = updated instanceof Date ? updated.getTime() : new Date(updated).getTime();
      waitLookupId = String(file.getTargetId() || '') || null;
    } catch (error) {
      waitLookupId = null; /* 指す先が読めなければ、走査と同じく自身の日時で待つ */
    }
  }
  var supported = mime === DRIVE_SHORTCUT_MIME_ ?
    isImportableDriveFile(fileName, mime, file.getTargetMimeType()) : isImportableDriveFile(fileName, mime);
  var registered = Object.prototype.hasOwnProperty.call(stateByFileId, fileId);
  var state = registered ? stateByFileId[fileId] : null;
  // 最後の更新者を Drive に見に行くのは、取り込める未登録・DISCOVERED のファイルだけ
  // （§15.3）。それ以外は結果が変わらないので、今までの待ちの分をそのまま使う。
  var minutes = supported && (!registered || state === FILE_STATE.DISCOVERED) ?
    webAppWaitMinutesForFile_(updatedMs, nowMs, waitLookupId) :
    webAppStableWaitMinutes_(updatedMs, nowMs);
  var stable = minutes === 0;
  var stateLabel;
  if (registered) {
    stateLabel = state === FILE_STATE.DISCOVERED && supported && !stable ?
      '取込待ち（あと ' + minutes + ' 分）' : menuFileStateLabel_(state);
  } else if (!supported) {
    stateLabel = '対象外';
  } else if (stable) {
    stateLabel = '取込可能';
  } else {
    stateLabel = '取込待ち（あと ' + minutes + ' 分）';
  }
  return {
    fileId: fileId,
    fileName: fileName,
    lastUpdated: toIso8601(updated),
    size: Number(file.getSize()),
    state: state,
    stateLabel: stateLabel,
    recoverable: false,
    importable: supported && stable && (!registered || state === FILE_STATE.DISCOVERED)
  };
}

/** 制御文字だけの店名を表へ生で出さない。 */
function webAppDisplayMerchant_(merchant) {
  var raw = String(merchant === null || merchant === undefined ? '' : merchant);
  var visible = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return visible ? raw : '（店名を表示できません）';
}

/**
 * 候補を取引先名で一意にする。**表示のためだけの重複排除である。**
 *
 * `merchantCandidates_` は一致した辞書の行を
 * 1行1候補にして返す。同じ取引先名の行が辞書に何行あっても、担当者に
 * 見せるべき選択肢は1つである ── 2026-09-16 の実機で、1件の要確認に
 * 同一の「Amazon」が30個並んだ。
 *
 * K-W17 第2段で `learnFromResolution` は同等行の再学習を防ぎ、
 * 積もった行は運用関数で無効化できる。
 * 推測（STEP5）で同名の規則が複数当たる場合にも同じ形になるので、
 * 辞書を直した後もこの重複排除は要る。
 *
 * 先頭を残す ── `sortMerchantRules_` が優先度順に並べた後なので、
 * 残るのは最も優先される行である。
 */
function webAppUniquePartners_(candidates) {
  var seen = Object.create(null);
  return (candidates || []).filter(function(candidate) {
    var name = String(candidate && candidate.partnerName);
    if (seen[name]) return false;
    seen[name] = true;
    return true;
  });
}

/** クライアントが渡した既存転記先を 4 条件で検証する。 */
function webAppValidateDestination_(customer, destinationSpreadsheetId) {
  var destinationId = String(destinationSpreadsheetId);
  if (destinationId === String(customer.destinationSpreadsheetId)) {
    throw new AuthorizationError('雛形スプレッドシートへ直接書き込むことはできません。');
  }
  var templateFile = DriveApp.getFileById(customer.destinationSpreadsheetId);
  var destinationFile = DriveApp.getFileById(destinationId);
  var templateParents = webAppIteratorToArray_(templateFile.getParents());
  var destinationParents = webAppIteratorToArray_(destinationFile.getParents());
  if (templateParents.length !== 1 || destinationParents.length !== 1 ||
      String(templateParents[0].getId()) !== String(destinationParents[0].getId())) {
    throw new AuthorizationError('指定された転記先の保存場所が正しくありません。');
  }
  var prefix = String(customer.customerName) + '_';
  var fileName = String(destinationFile.getName() || '');
  if (fileName.indexOf(prefix) !== 0 ||
      !/^\d{8}-\d{4}$/.test(fileName.slice(prefix.length))) {
    throw new AuthorizationError('指定された転記先の名前が規則に合いません。');
  }
  var spreadsheet = SpreadsheetApp.openById(destinationId);
  if (!spreadsheet.getSheetByName(customer.destinationSheetName)) {
    throw new AuthorizationError('指定された転記先に必要なシートがありません。');
  }
  return destinationId;
}

/** 雛形を同じフォルダへ複製し、システム所有の列（6 列、空き判定が見るなら相手税区分も）だけを空にする。 */
function webAppCloneDestination_(customer, now, cardFolderName) {
  var templateFile = DriveApp.getFileById(customer.destinationSpreadsheetId);
  var parents = webAppIteratorToArray_(templateFile.getParents());
  if (parents.length !== 1) {
    throw new AuthorizationError('雛形スプレッドシートの保存場所を一意に決められません。');
  }
  var name = String(customer.customerName) + '_' +
    Utilities.formatDate(now, SYSTEM_TIMEZONE, 'yyyyMMdd-HHmm');
  var copy = templateFile.makeCopy(name, parents[0]);
  var destinationSpreadsheetId = String(copy.getId());
  var spreadsheet = SpreadsheetApp.openById(destinationSpreadsheetId);
  var sheet = spreadsheet.getSheetByName(customer.destinationSheetName);
  if (!sheet) {
    return {
      schemaValidation: {
        ok: false,
        code: 'DESTINATION_SHEET_MISSING',
        problems: [schemaProblem_(1, 'SHEET_NOT_FOUND', customer.destinationSheetName)],
        warnings: []
      }
    };
  }
  var firstDataRow = Number(customer.headerRow) + 1;
  var lastRow = Number(sheet.getLastRow());
  // 相手税区分（G）もシステムが書く列である（カード会社からの返金に「対象外」）。
  // ただし雛形がこの列に既定値を持つ顧客もある ── その列は行の空き判定から
  // 外してある（`rowScanExcludedColumns`）。**空き判定が見る列なら、雛形の
  // データ行では空のはず**なので、値があれば以前の取込の書き残しである。
  // 消さないと複製のたびに「対象外」だけの行が残り、その行は使用中と見なされて
  // 飛ばされ、ダウンロードした Excel に出る（2026-10-03、ドコモの取込の転記先の
  // 47・56 行目。雛形に初期の取込のキャッシュバック行が残っていた）。
  var owned = ['B', 'F', 'I', 'K', 'M', 'txId'];
  if (customer.columnMapping.L) owned.push('L');
  if (customer.columnMapping.C) owned.push('C');
  var taxColumn = Number(customer.columnMapping.G);
  if (Number.isInteger(taxColumn) && taxColumn >= 1 &&
      (customer.rowScanExcludedColumns || []).map(Number).indexOf(taxColumn) < 0) {
    owned.push('G');
  }
  if (lastRow >= firstDataRow) {
    owned.forEach(function(key) {
      sheet.getRange(firstDataRow, Number(customer.columnMapping[key]),
        lastRow - firstDataRow + 1, 1).clearContent();
    });
  }
  var newCustomer = Object.assign({}, customer,
    {destinationSpreadsheetId: destinationSpreadsheetId});
  var schemaValidation = validateDestinationSchema(newCustomer,
    buildIndex(newCustomer, {}));
  if (!schemaValidation.ok) {
    return {schemaValidation: schemaValidation};
  }
  // §3.7 この呼出しで複製した転記シートの B1 にだけ書く（雛形には書かない）。
  // `customer` は引数そのもの（雛形の ID を持つもの）を渡す。
  var cardName = freeeCardWriteCardName_(customer, destinationSpreadsheetId, cardFolderName);
  return {
    destinationSpreadsheetId: destinationSpreadsheetId,
    schemaValidation: schemaValidation,
    cardName: cardName
  };
}

/**
 * **最終確認**（段階4 ダウンロードの手前）。
 *
 * このセッションの転記先シートに**実際に入っている行**と、明細との突き合わせを
 * 返す。ダウンロードはこのシートをそのまま xlsx にして渡すので、ここに出る行が
 * ダウンロードされる行そのものである ── Excel を開くまで何が書かれたか
 * 確かめられない、という状態をなくす（ko-ch さんの要望、2026-09-21）。
 *
 * **単位は転記先シートである。**取込も要確認の確定も同じシートへ書く
 * （確定は要確認行 M列が指すシートへ書く）。だから取込と確定の両方を含む。
 *
 * **全列を、計算後の値で出す。**システムが書くのは日付・取引先・摘要・金額・
 * メモの5列だけで、勘定科目・消費税・残高は雛形の数式が計算する。
 * 利用者が確かめたいのは Excel に出る値なので、数式ではなく結果を出す。
 *
 * @param {string} customerId
 * @param {string} destinationSpreadsheetId このセッションの転記先
 * @param {Array<string>=} fileIds このセッションで取り込んだファイル。
 *   シートに1行も書かれなかったファイルの漏れを拾うためにある
 *   （シートの行から辿るだけでは、全部漏れたファイルが見えない）。
 */
function webAppFinalReview(customerId, destinationSpreadsheetId, fileIds) {
  return webAppInvoke_(function() {
    webAppAuthorizeCustomer_(customerId, 'WEBAPP:最終確認');
    var base = getCustomerById(String(customerId));
    var destinationId = webAppValidateDestination_(base, destinationSpreadsheetId);
    var customer = Object.assign({}, base, {destinationSpreadsheetId: destinationId});
    var sheet = finalReviewSheet_(customer);
    var reconciliation = finalReviewReconcile_(customer, sheet.rows, fileIds || []);
    // 行ごとの状態（確定済み／要確認）を付ける。表の各行で見分けられるように。
    sheet.rows.forEach(function(row) {
      var status = reconciliation.statusByTxId[row.txId];
      row.status = status || null;
    });
    delete reconciliation.statusByTxId;
    return {
      destinationSpreadsheetId: destinationId,
      headers: sheet.headers,
      amountColumnIndex: sheet.amountColumnIndex,
      incomeColumnIndex: sheet.incomeColumnIndex,
      rows: sheet.rows,
      reconciliation: reconciliation
    };
  });
}

/**
 * **freee 取込用 Excel を作る**（サーバーの入口）。
 *
 * 認可と転記先の確かめが通るまで、転記シートを読まない（§3.1・S11）。
 * 本体は `46_FreeeExport.gs` の `freeeExportCreate_`。認可・顧客・転記先の
 * 確かめを含む中身全体を `try` で包み、一時的な Google 側の失敗だけを
 * 日本語の止め（GOOGLE_TEMPORARY）にし、それ以外は同じ誤りを投げる。
 *
 * @param {string} customerId
 * @param {string} destinationSpreadsheetId このセッションの転記先
 * @param {Array<string>=} fileIds このセッションで取り込んだファイル
 * @param {{acceptUnbalanced: boolean}=} options 不一致を承知したときだけ `true`
 */
function webAppCreateFreeeExport(customerId, destinationSpreadsheetId, fileIds, options) {
  return webAppInvoke_(function() {
    var destinationId = String(destinationSpreadsheetId === undefined ||
      destinationSpreadsheetId === null ? '' : destinationSpreadsheetId);
    try {
      webAppAuthorizeCustomer_(customerId, 'WEBAPP:freee取込用');
      var base = getCustomerById(String(customerId));
      destinationId = webAppValidateDestination_(base, destinationSpreadsheetId);
      var customer = Object.assign({}, base, {destinationSpreadsheetId: destinationId});
      return freeeExportCreate_(customer, destinationId,
        Array.isArray(fileIds) ? fileIds : [],
        Boolean(options && options.acceptUnbalanced === true));
    } catch (error) {
      var stopped = freeeTemporaryStop_(error, destinationId);
      if (stopped !== null && stopped !== undefined) return stopped;
      throw error;
    }
  });
}

/**
 * 転記先シートの見出しと、システムが書いた行（取引IDを持つ行）を読む。
 *
 * 表示用（`FORMATTED_VALUE`）と計算用（`UNFORMATTED_VALUE`）で2回読む。
 * 描画指定は要求ごとにしか選べないので1回にはまとまらない。1画面1回の
 * 読取なので、取込の往復予算（読取クォータ）には関わらない。
 */
function finalReviewSheet_(customer) {
  var headerRow = Number(customer.headerRow);
  var lastColumn = Number(customer.rowScanLastColumn);
  var range = quoteSheetName_(customer.destinationSheetName) + '!A' + headerRow + ':' +
    columnLetter_(lastColumn);
  var shown = destinationRangeValues_(customer.destinationSpreadsheetId, range, 'FORMATTED_VALUE');
  var raw = destinationRangeValues_(customer.destinationSpreadsheetId, range, 'UNFORMATTED_VALUE');

  var headers = [];
  var headerCells = shown[0] || [];
  for (var column = 0; column < lastColumn; column += 1) {
    var label = headerCells[column];
    headers.push(label === undefined || label === null ? '' : String(label));
  }

  var txIdIndex = Number(customer.columnMapping.txId) - 1;
  // 表示はシートのまま、照合に渡す金額は入金を負に戻す。ログの予定値と
  // 同じ符号でなければ、返品のあるファイルの合計が合わなくなる。
  var amountIndex = Number(customer.columnMapping.M) - 1;
  var incomeIndex = customer.columnMapping.L ? Number(customer.columnMapping.L) - 1 : null;
  var rows = [];
  for (var offset = 1; offset < raw.length; offset += 1) {
    var rawRow = raw[offset] || [];
    var txId = rawRow[txIdIndex];
    if (txId === undefined || txId === null || String(txId) === '') continue;
    var shownRow = shown[offset] || [];
    var cells = [];
    for (var index = 0; index < lastColumn; index += 1) {
      var cell = shownRow[index];
      cells.push(cell === undefined || cell === null ? '' : String(cell));
    }
    var amount = signedDestinationAmount_(customer, rawRow);
    rows.push({
      rowNumber: headerRow + offset,
      txId: String(txId),
      cells: cells,
      amount: typeof amount === 'number' ? amount : null
    });
  }
  return {headers: headers, rows: rows, amountColumnIndex: amountIndex, incomeColumnIndex: incomeIndex};
}

/** 転記されているはずの状態。`PREPARED`・`WRITING` が残っていれば書き損じである。 */
var FINAL_REVIEW_WRITTEN_STATUSES_ = [
  TX_STATUS.COMMITTED, TX_STATUS.REVIEW_REQUIRED, TX_STATUS.PREPARED, TX_STATUS.WRITING
];
/** 転記しないと決めた状態。明細にはあるが、シートに無くて正しい。 */
var FINAL_REVIEW_EXCLUDED_STATUSES_ = [TX_STATUS.CANCELED, TX_STATUS.DELETED_ACCEPTED];

/**
 * **明細とシートの突き合わせ。**
 *
 * ファイルごとに次が成り立てば、漏れも重複もない：
 *
 *     明細の利用金額の合計 − 除外した分 ＋ 金額修正の差 − 転記した金額の合計 ＝ 0
 *
 * 「転記した金額が明細の合計と一致すること」が、漏れなく重複なく転記された
 * 指標の1つになる（ko-ch さんの説明、2026-09-20）。ただし**正しく除外した
 * 取引**と**担当者が直した金額**の分は、合わなくて正しい。それを差し引いて
 * 残りが0かを見る。残りが0でなければ、取引ごとの検査のどれかが理由を
 * 名指しする。
 *
 * - 明細の利用金額：取引ログ Q列（`originalAmount`）。取り込んだ時の明細の値で、
 *   後から変わらない。**読めない値は0円として計算し、必ず問題として出す**
 *   （黙って外すと過少計上を見逃す。30 の件数・合計の照合と同じ扱い）。
 * - 転記した金額：いまシートにある金額列の値。
 * - 金額修正の差：取引ログ W列（`planned.m`、担当者の修正を反映した予定金額）と
 *   明細の値の差。
 */
function finalReviewReconcile_(customer, rows, requestedFileIds) {
  var problems = [];
  var rowsByTxId = Object.create(null);
  rows.forEach(function(row) {
    if (!rowsByTxId[row.txId]) rowsByTxId[row.txId] = [];
    rowsByTxId[row.txId].push(row);
  });
  var txIds = Object.keys(rowsByTxId);

  // 1. 行が指す取引。そこからファイルを知る。
  var byId = txIds.length ? findRowsByColumnValues_(transactionLogSheet_(), 1, txIds,
    TRANSACTION_LOG_WIDTH_) : {};
  var fileIds = Object.create(null);
  txIds.forEach(function(txId) {
    var found = (byId[txId] || []).map(txLogFromRecord_).filter(function(tx) { return tx.active; });
    if (!found.length) {
      problems.push({kind: 'ORPHAN', txId: txId,
        rowNumbers: rowsByTxId[txId].map(function(row) { return row.rowNumber; })});
      return;
    }
    if (String(found[0].customerId) !== String(customer.customerId)) {
      problems.push({kind: 'FOREIGN_CUSTOMER', txId: txId,
        rowNumbers: rowsByTxId[txId].map(function(row) { return row.rowNumber; })});
      return;
    }
    fileIds[String(found[0].fileId)] = true;
  });
  // このセッションで取り込んだファイルも足す（1行も書かれなかったファイルの漏れを拾う）
  (requestedFileIds || []).forEach(function(fileId) {
    if (fileId !== undefined && fileId !== null && String(fileId) !== '') {
      fileIds[String(fileId)] = true;
    }
  });

  // 2. そのファイルの取引を全部。
  var fileIdList = Object.keys(fileIds);
  var byFile = fileIdList.length ? findRowsByColumnValues_(transactionLogSheet_(), 5, fileIdList,
    TRANSACTION_LOG_WIDTH_) : {};

  var statusByTxId = Object.create(null);
  var files = [];
  fileIdList.forEach(function(fileId) {
    var txs = (byFile[fileId] || []).map(txLogFromRecord_).filter(function(tx) {
      return tx.active && String(tx.customerId) === String(customer.customerId);
    });
    // **この顧客の取引が1件も無いファイルは出さない。**画面から渡された
    // ファイルIDに他の顧客のものが混ざると、取引は上で落ちてもファイル名は
    // 処理ログから引けてしまう ── 名前も明細の一部である。
    if (!txs.length) return;
    var summary = {fileId: fileId, fileName: '', transactions: txs.length,
      statement: 0, excluded: 0, corrected: 0, written: 0, writtenRows: 0, residual: 0};
    txs.forEach(function(tx) {
      statusByTxId[tx.fullTxId] = tx.transactionStatus;
      var original = finalReviewAmount_(tx.originalAmount);
      if (original === null) {
        problems.push({kind: 'UNREADABLE_AMOUNT', txId: tx.fullTxId, fileId: fileId,
          value: String(tx.originalAmount)});
        original = 0;
      }
      summary.statement += original;
      var excluded = FINAL_REVIEW_EXCLUDED_STATUSES_.indexOf(tx.transactionStatus) >= 0;
      var shouldBeWritten = FINAL_REVIEW_WRITTEN_STATUSES_.indexOf(tx.transactionStatus) >= 0;
      var present = rowsByTxId[tx.fullTxId] || [];
      if (excluded) {
        summary.excluded += original;
        if (present.length) {
          problems.push({kind: 'EXCLUDED_BUT_PRESENT', txId: tx.fullTxId, fileId: fileId,
            rowNumbers: present.map(function(row) { return row.rowNumber; })});
        }
        return;
      }
      if (!shouldBeWritten) return;
      var planned = finalReviewAmount_(tx.planned && tx.planned.m);
      if (planned !== null && planned !== original) summary.corrected += planned - original;
      if (!present.length) {
        problems.push({kind: 'MISSING', txId: tx.fullTxId, fileId: fileId,
          status: tx.transactionStatus, amount: planned === null ? original : planned});
        return;
      }
      if (present.length > 1) {
        problems.push({kind: 'DUPLICATE', txId: tx.fullTxId, fileId: fileId,
          rowNumbers: present.map(function(row) { return row.rowNumber; })});
      }
      present.forEach(function(row) {
        summary.writtenRows += 1;
        summary.written += row.amount === null ? 0 : row.amount;
        var expected = planned === null ? original : planned;
        if (row.amount === null || row.amount !== expected) {
          problems.push({kind: 'AMOUNT_MISMATCH', txId: tx.fullTxId, fileId: fileId,
            rowNumber: row.rowNumber, expected: expected, actual: row.amount});
        }
      });
    });
    summary.residual = summary.statement - summary.excluded + summary.corrected - summary.written;
    summary.balanced = summary.residual === 0;
    summary.fileName = finalReviewFileName_(fileId);
    files.push(summary);
  });

  var totals = files.reduce(function(sum, file) {
    ['statement', 'excluded', 'corrected', 'written', 'residual'].forEach(function(key) {
      sum[key] += file[key];
    });
    return sum;
  }, {statement: 0, excluded: 0, corrected: 0, written: 0, residual: 0});
  totals.balanced = totals.residual === 0 && problems.length === 0;

  return {files: files, totals: totals, problems: problems, statusByTxId: statusByTxId};
}

/** 金額を円の整数に。読めなければ null（呼出側が問題として出す）。 */
function finalReviewAmount_(value) {
  if (value === undefined || value === null || value === '') return null;
  try {
    return toJpyInteger(value);
  } catch (error) {
    return null;
  }
}

/** 表示用のファイル名。処理ログに無ければファイルIDのまま。 */
function finalReviewFileName_(fileId) {
  var record = getProcessLogRecord_(fileId);
  if (!record) return String(fileId);
  var name = record.values[PROCESS_FIELD_COLUMNS_.originalFileName - 1];
  return name ? String(name) : String(fileId);
}

/** Web 取込の固定した戻り値を作る。 */
function webAppImportResult_(done, total, destinationSpreadsheetId, fileResults,
    stoppedBy, schemaValidation) {
  var result = {
    done: Number(done || 0),
    total: Number(total || 0),
    remaining: Math.max(0, Number(total || 0) - Number(done || 0)),
    fileResults: fileResults || [],
    stoppedBy: stoppedBy || null
  };
  if (destinationSpreadsheetId !== undefined) {
    result.destinationSpreadsheetId = destinationSpreadsheetId || null;
  }
  if (schemaValidation) result.schemaValidation = schemaValidation;
  return result;
}

/** Web 一括確定の初期結果。 */
function webAppResolveOutcome_() {
  return {
    resolved: 0,
    committed: 0,
    unmet: [],
    completedFiles: [],
    rewoundFiles: [],
    deferredCommits: 0,
    skippedByLease: 0,
    notAttempted: 0,
    errors: [],
    maxPerCall: WEBAPP_MAX_PER_CALL_,
    remaining: 0,
    resolvedReviewIds: [],
    skippedByLeaseReviewIds: [],
    deferredByFile: 0
  };
}

/** 件ごとの失敗を結果へ積む。 */
function webAppDecisionError_(outcome, reviewId, code, message) {
  outcome.errors.push({
    reviewId: reviewId === null || reviewId === undefined ? '' : String(reviewId),
    code: code || 'RESOLVE_FAILED',
    message: String(message || '')
  });
}

/** 後始末のファイル単位エラーを結果へ積む。 */
function webAppFileError_(outcome, fileId, error) {
  outcome.errors.push({
    fileId: String(fileId),
    code: error && error.code || null,
    message: menuOperationErrorMessage_(error)
  });
}
