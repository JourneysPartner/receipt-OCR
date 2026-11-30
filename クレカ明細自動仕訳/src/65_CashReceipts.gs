'use strict';

/**
 * 現金レシートの登録（仕様 `spec_cash_integration.md` §5.3〜§5.5・§5.7）。
 *
 * **画面から来た値は信じない。** 顧客 ID と現金レシートのフォルダ ID は、
 * 経費の段の直下の子をサーバーで列挙して確かめ直す（C14）。要求の ID を
 * そのまま `DriveApp.getFolderById` へ渡さない。
 *
 * **監査を先に書く。** 監査が書けなければ、タブの行も・出納帳の写しも・
 * 共有も・プロパティも書かない（C8）。
 *
 * **1 顧客 1 冊。** 同じ名前の出納帳が置き場にあればそれを引き継ぎ、
 * 2 冊以上あれば止める（C10）。`有効`（B 列）は最後にだけ true にする。
 *
 * **ログ・例外・準備の報告に ID・メールアドレスを出さない（C13）。**
 */

/** マスターの「現金レシート」タブ（§5.1）。顧客マスターの列は足さない。 */
var CASH_SHEET_NAME_ = '現金レシート';

var CASH_HEADERS_ = Object.freeze([
  '顧客ID', '有効', '現金フォルダID', '出納帳ID', '年度', '登録者', '登録日時',
  'requestId', 'execution', '起動日時', '状態', '結果', '終了日時'
]);

/** 登録に使うスクリプトプロパティ（§5.2）。SETTINGS には足さない。 */
var CASH_PROPERTIES_ = Object.freeze({
  TEMPLATE: 'CASH_TEMPLATE_INDIVIDUAL_ID',
  CASHBOOK_FOLDER: 'CASH_CASHBOOK_FOLDER_ID',
  JOB_RESOURCE: 'CASH_JOB_RESOURCE',
  SERVICE_ACCOUNT: 'CASH_SERVICE_ACCOUNT_EMAIL',
  INPUT_SHEET: 'CASH_INPUT_SHEET_NAME'
});

/** ジョブの `cashbook_data_start_row` の既定と同じ（§5.7 の 2）。 */
var CASH_DATA_START_ROW_ = 5;
var CASH_LOG_TABS_ = Object.freeze(['処理管理', 'AI詳細ログ']);
var CASH_ID_PATTERN_ = /^[A-Za-z0-9_-]{10,100}$/;
var CASH_JOB_RESOURCE_PATTERN_ = /^projects\/[^\/]+\/locations\/[^\/]+\/jobs\/[^\/]+$/;
var CASH_DEFAULT_INPUT_SHEET_ = '入力用';

var CASH_OPERATION_ = Object.freeze({
  REGISTER: 'WEBAPP:現金レシートの登録',
  RESOLVE: 'OPS:現金レシートのフォルダ確認',
  REGISTER_OPS: 'OPS:現金レシートの登録'
});

/** 前後の空白を落とした文字列。無ければ空。 */
function cashProperty_(name) {
  var value = PropertiesService.getScriptProperties().getProperty(String(name));
  return value === null || value === undefined ? '' : String(value).trim();
}

function cashInputSheetName_() {
  return cashProperty_(CASH_PROPERTIES_.INPUT_SHEET) || CASH_DEFAULT_INPUT_SHEET_;
}

function cashError_(code) {
  var error = new Error(String(code));
  error.name = 'CashReceiptsError';
  error.code = String(code);
  return error;
}

function cashTruthy_(value) {
  return value === true || String(value === null || value === undefined ? '' : value).toLowerCase() === 'true';
}

function cashOptionString_(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

/** 準備ができているか（§5.5）。足りないものは全部返す。 */
function cashReadiness_() {
  var missing = [];
  var templateId = cashProperty_(CASH_PROPERTIES_.TEMPLATE);
  if (!templateId || !CASH_ID_PATTERN_.test(templateId)) {
    missing.push(CASH_PROPERTIES_.TEMPLATE);
  }
  var folderId = cashProperty_(CASH_PROPERTIES_.CASHBOOK_FOLDER);
  if (!folderId || !CASH_ID_PATTERN_.test(folderId)) {
    missing.push(CASH_PROPERTIES_.CASHBOOK_FOLDER);
  }
  var jobResource = cashProperty_(CASH_PROPERTIES_.JOB_RESOURCE);
  if (!jobResource || !CASH_JOB_RESOURCE_PATTERN_.test(jobResource)) {
    missing.push(CASH_PROPERTIES_.JOB_RESOURCE);
  }
  if (!cashProperty_(CASH_PROPERTIES_.SERVICE_ACCOUNT)) {
    missing.push(CASH_PROPERTIES_.SERVICE_ACCOUNT);
  }
  return {ready: missing.length === 0, missing: missing};
}

function cashSheet_() {
  return masterSpreadsheet_().getSheetByName(CASH_SHEET_NAME_);
}

function cashHeaderMatches_(header) {
  var values = padRowValues_(header || [], CASH_HEADERS_.length);
  for (var index = 0; index < CASH_HEADERS_.length; index += 1) {
    if (registrationTrim_(registrationNfkc_(values[index])) !== CASH_HEADERS_[index]) {
      return false;
    }
  }
  return true;
}

/** タブの全行（`SpreadsheetApp` で 1 回だけ読む＝C11）。見出しが違えば止める。 */
function cashRows_() {
  var sheet = cashSheet_();
  if (!sheet) return [];
  var values = sheet.getDataRange().getValues();
  if (!values.length || !cashHeaderMatches_(values[0])) {
    throw cashError_('CASH_TAB_INVALID');
  }
  var rows = [];
  for (var index = 1; index < values.length; index += 1) {
    var padded = padRowValues_(values[index], CASH_HEADERS_.length);
    if (registrationTrim_(registrationNfkc_(padded[0])) === '') continue;
    rows.push({rowNumber: index + 1, values: padded});
  }
  return rows;
}

function cashRowFor_(customerId) {
  var wanted = String(customerId).toLowerCase();
  var matches = cashRows_().filter(function(row) {
    return registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === wanted;
  });
  if (matches.length > 1) throw cashError_('CASH_TAB_INVALID');
  return matches.length ? matches[0] : null;
}

/** 顧客マスター D の親（経費の段）。親がちょうど 1 つでなければ止める（C14）。 */
function cashAccountingFolder_(customer) {
  var folder;
  try {
    folder = DriveApp.getFolderById(String(customer.sourceFolderId));
  } catch (error) {
    throw cashError_('FOLDER_STRUCTURE');
  }
  var parents = [];
  try {
    var iterator = folder.getParents();
    while (iterator.hasNext()) parents.push(iterator.next());
  } catch (error) {
    throw cashError_('FOLDER_STRUCTURE');
  }
  if (parents.length !== 1) throw cashError_('FOLDER_STRUCTURE');
  return parents[0];
}

/** ほかの顧客の「現金レシート」タブ C 列にあるフォルダ（§5.3）。 */
function cashOtherCashFolderIds_(customerId) {
  var wanted = String(customerId).toLowerCase();
  var used = [];
  cashRows_().forEach(function(row) {
    if (registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === wanted) return;
    var id = registrationTrim_(registrationNfkc_(row.values[2]));
    if (id) used.push(id);
  });
  return used;
}

function cashMonthFolders_(folder) {
  return registrationSortedFolders_(registrationChildren_(folder)).filter(function(child) {
    return /^\d{1,2}月$/.test(registrationNfkc_(child.getName()));
  }).map(function(child) {
    return String(child.getName());
  });
}

function cashReadyFolder_(folder) {
  var months = [];
  try {
    months = cashMonthFolders_(folder);
  } catch (error) {
    months = [];
  }
  return {status: 'READY', cashFolderId: String(folder.getId()),
    name: String(folder.getName()), monthFolders: months};
}

/**
 * 経費の段の直下の子から現金レシートのフォルダを決める（§5.3・C14）。
 * `pick` は直下の子に限り、型に当たらない名前でも受ける。
 */
function cashResolveFolder_(customer, pick) {
  var accounting;
  try {
    accounting = cashAccountingFolder_(customer);
  } catch (error) {
    return {status: 'STOPPED', code: 'FOLDER_STRUCTURE'};
  }
  var children;
  try {
    children = registrationSortedFolders_(registrationChildren_(accounting));
  } catch (error) {
    return {status: 'STOPPED', code: 'FOLDER_STRUCTURE'};
  }
  var usedIds = [String(customer.sourceFolderId)];
  try {
    usedIds = usedIds.concat(cashOtherCashFolderIds_(customer.customerId));
  } catch (error) {
    return {status: 'STOPPED', code: error && error.code ? String(error.code) : 'CASH_TAB_INVALID'};
  }
  var pickId = pick === null || pick === undefined ? '' : String(pick).trim();
  if (pickId) {
    var picked = children.filter(function(child) {
      return String(child.getId()) === pickId;
    })[0] || null;
    if (!picked) return {status: 'STOPPED', code: 'CASH_FOLDER_OUTSIDE'};
    if (usedIds.indexOf(pickId) >= 0) return {status: 'STOPPED', code: 'CASH_FOLDER_IN_USE'};
    return cashReadyFolder_(picked);
  }
  var matched = children.filter(function(child) {
    return /現金/.test(registrationNfkc_(child.getName()));
  });
  if (matched.length === 0) {
    return {status: 'STOPPED', code: 'CASH_FOLDER_NOT_FOUND',
      childNames: children.map(function(child) { return String(child.getName()); })};
  }
  if (matched.length === 1) {
    var onlyId = String(matched[0].getId());
    if (usedIds.indexOf(onlyId) >= 0) return {status: 'STOPPED', code: 'CASH_FOLDER_IN_USE'};
    return cashReadyFolder_(matched[0]);
  }
  var usable = matched.filter(function(child) {
    return usedIds.indexOf(String(child.getId())) < 0;
  });
  if (usable.length === 0) return {status: 'STOPPED', code: 'CASH_FOLDER_IN_USE'};
  if (usable.length === 1) return cashReadyFolder_(usable[0]);
  return {status: 'NEED_CHOICE', stage: 'cash', choices: usable.map(function(child) {
    return {id: String(child.getId()), name: String(child.getName())};
  })};
}

/**
 * 要求をサーバーで確かめ直す（§5.7 の 10・C7・C14）。
 * **要求のフォルダ ID は開かない。** 経費の段の直下の子を列挙して探す。
 */
function cashVerifyRequest_(request) {
  if (!request || typeof request !== 'object') {
    return {ok: false, code: 'CASH_FOLDER_OUTSIDE'};
  }
  if (typeof request.customerId !== 'string' || request.customerId === '') {
    return {ok: false, code: 'CASH_FOLDER_OUTSIDE'};
  }
  if (typeof request.cashFolderId !== 'string' || !CASH_ID_PATTERN_.test(request.cashFolderId)) {
    return {ok: false, code: 'CASH_FOLDER_OUTSIDE'};
  }
  var customer;
  try {
    customer = getCustomerById(request.customerId);
  } catch (error) {
    return {ok: false, code: 'CASH_NOT_READY'};
  }
  if (!customer.isActive) return {ok: false, code: 'CASH_NOT_READY'};
  if (customer.customerCategory !== CUSTOMER_CATEGORY.INDIVIDUAL) {
    return {ok: false, code: 'CASH_CORPORATE_UNSUPPORTED'};
  }
  var accounting;
  try {
    accounting = cashAccountingFolder_(customer);
  } catch (error) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var children;
  try {
    children = registrationChildren_(accounting);
  } catch (error) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var chosen = children.filter(function(child) {
    return String(child.getId()) === request.cashFolderId;
  })[0] || null;
  if (!chosen) return {ok: false, code: 'CASH_FOLDER_OUTSIDE'};
  if (request.cashFolderId === String(customer.sourceFolderId)) {
    return {ok: false, code: 'CASH_FOLDER_IN_USE'};
  }
  var used;
  try {
    used = cashOtherCashFolderIds_(customer.customerId);
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  if (used.indexOf(request.cashFolderId) >= 0) {
    return {ok: false, code: 'CASH_FOLDER_IN_USE'};
  }
  return {ok: true, customer: customer, cashFolderId: request.cashFolderId,
    name: String(chosen.getName()), accountingFolder: accounting};
}

/**
 * 雛形に前の記録が残っていないか（§5.7 の 5・C15）。
 * セルの中身は返さず、数だけ返す。
 */
function cashTemplateClean_(spreadsheet, inputSheetName) {
  var logRows = {};
  CASH_LOG_TABS_.forEach(function(name) {
    var sheet = spreadsheet.getSheetByName(name);
    var lastRow = sheet ? Number(sheet.getLastRow()) : 0;
    logRows[name] = Math.max(0, lastRow - 1);
  });
  var inputRows = 0;
  var input = spreadsheet.getSheetByName(inputSheetName);
  if (input) {
    var lastRow = Number(input.getLastRow());
    var dataRows = Math.max(0, lastRow - CASH_DATA_START_ROW_ + 1);
    if (dataRows > 0) {
      var values = input.getRange(CASH_DATA_START_ROW_, 1, dataRows, 3).getValues();
      inputRows = values.filter(function(row) {
        return row.some(function(value) {
          return value !== '' && value !== null && value !== undefined;
        });
      }).length;
    }
  }
  var clean = inputRows === 0 && CASH_LOG_TABS_.every(function(name) {
    return logRows[name] === 0;
  });
  return {clean: clean, logRows: logRows, inputRows: inputRows};
}

/** クレカの雛形の ID（プロファイル 2 つと顧客マスター F 列）。読めなければ ok=false。 */
function cashCreditTemplateIds_() {
  var ids = [];
  var raws = [
    registrationTrim_(registrationProperty_(REGISTRATION_KEY_PROPERTIES_.PROFILE)),
    registrationTrim_(registrationProperty_(REGISTRATION_KEY_PROPERTIES_.PROFILE_CORPORATE))
  ];
  for (var index = 0; index < raws.length; index += 1) {
    if (!raws[index]) continue;
    var profile;
    try {
      profile = JSON.parse(raws[index]);
    } catch (error) {
      return {ok: false, ids: []};
    }
    if (!profile || typeof profile !== 'object' || typeof profile.templateId !== 'string' ||
        !profile.templateId) {
      return {ok: false, ids: []};
    }
    if (ids.indexOf(profile.templateId) < 0) ids.push(profile.templateId);
  }
  var rows;
  try {
    rows = customerMasterRows_();
  } catch (error) {
    return {ok: false, ids: []};
  }
  rows.forEach(function(row) {
    var value = registrationTrim_(registrationNfkc_(row.values[5]));
    if (value && ids.indexOf(value) < 0) ids.push(value);
  });
  return {ok: true, ids: ids};
}

function cashFileParent_(fileId) {
  try {
    return registrationFileParent_(DriveApp.getFileById(String(fileId)));
  } catch (error) {
    return null;
  }
}

/**
 * 現金の雛形と置き場がクレカの雛形・置き場と重ならないか（C9）。
 * プロファイルが読めないとき・クレカの雛形の親が読めないときも止める（fail-closed）。
 */
function cashTemplateGuard_(cashTemplateId, cashbookFolderId) {
  var credit = cashCreditTemplateIds_();
  if (!credit.ok) return 'CASH_TEMPLATE_CONFLICT';
  if (!cashTemplateId || credit.ids.indexOf(cashTemplateId) >= 0) {
    return 'CASH_TEMPLATE_CONFLICT';
  }
  for (var index = 0; index < credit.ids.length; index += 1) {
    var parent = cashFileParent_(credit.ids[index]);
    if (!parent) return 'CASH_TEMPLATE_CONFLICT';
    if (String(parent.getId()) === String(cashbookFolderId)) return 'CASH_TEMPLATE_CONFLICT';
  }
  return null;
}

/** C9 と、雛形のタブ・C15 をまとめて確かめる。 */
function cashCheckTemplate_(templateId, cashbookFolderId, inputSheetName) {
  var conflict = cashTemplateGuard_(templateId, cashbookFolderId);
  if (conflict) return {ok: false, code: conflict};
  var spreadsheet;
  try {
    spreadsheet = SpreadsheetApp.openById(String(templateId));
  } catch (error) {
    return {ok: false, code: 'CASH_TEMPLATE_CONFLICT'};
  }
  if (!spreadsheet.getSheetByName(inputSheetName)) {
    return {ok: false, code: 'CASH_TEMPLATE_TAB_MISSING'};
  }
  var clean = cashTemplateClean_(spreadsheet, inputSheetName);
  if (!clean.clean) return {ok: false, code: 'CASH_TEMPLATE_NOT_CLEAN'};
  return {ok: true, spreadsheet: spreadsheet, clean: clean};
}

function cashbookName_(customer) {
  return String(customer.customerName) + '_現金出納帳_' + String(customer.fiscalYear);
}

function cashFolderFiles_(folderId) {
  var folder = DriveApp.getFolderById(String(folderId));
  var files = [];
  var iterator = folder.getFiles();
  while (iterator.hasNext()) files.push(iterator.next());
  return files;
}

/** 置き場の直下で名前が完全に一致するファイルの ID（§5.4 の 4.4・C10）。 */
function cashNamedFiles_(folderId, name) {
  var wanted = String(name);
  return cashFolderFiles_(folderId).filter(function(file) {
    return String(file.getName()) === wanted;
  }).map(function(file) {
    return String(file.getId());
  });
}

/** 監査行を書く（失敗は元の失敗を隠さない）。 */
function cashAuditFailure_(auth, customer, code) {
  try {
    appendAuditRowsUnlocked_([{
      type: 'CASH_REGISTER',
      actor: auth.userEmail,
      targetType: 'CUSTOMER',
      targetId: customer.customerId,
      customerId: customer.customerId,
      before: '',
      after: {failed: String(code)},
      reason: 'WEBAPP_FAILED'
    }]);
  } catch (ignored) {
    // 監査が書けなくても、元の失敗は返す。
  }
}

/**
 * 作った出納帳だけをサービスアカウントと共有する（§5.4）。
 * 共有を足す前に監査 1 行（reason `SHARE_ADD`）を書く。
 */
function cashEnsureShared_(auth, customer, cashbookId) {
  var email = cashProperty_(CASH_PROPERTIES_.SERVICE_ACCOUNT);
  if (!email) return {ok: false, code: 'CASH_NOT_READY'};
  var file;
  try {
    file = DriveApp.getFileById(String(cashbookId));
  } catch (error) {
    return {ok: false, code: 'CASHBOOK_SHARE_FAILED'};
  }
  var wanted = normalizeAuthorizationEmail_(email);
  var editors = [];
  try {
    var list = typeof file.getEditors === 'function' ? file.getEditors() : [];
    editors = (list || []).map(function(user) {
      return normalizeAuthorizationEmail_(user && typeof user.getEmail === 'function' ? user.getEmail() : '');
    });
  } catch (error) {
    return {ok: false, code: 'CASHBOOK_SHARE_FAILED'};
  }
  if (editors.indexOf(wanted) >= 0) return {ok: true, added: false};
  try {
    appendAuditRowsUnlocked_([{
      type: 'CASH_REGISTER',
      actor: auth.userEmail,
      targetType: 'CUSTOMER',
      targetId: customer.customerId,
      customerId: customer.customerId,
      before: '',
      after: {sharedWithServiceAccount: true},
      reason: 'SHARE_ADD'
    }]);
    SpreadsheetApp.flush();
  } catch (auditError) {
    throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
  }
  try {
    file.addEditor(email);
  } catch (error) {
    return {ok: false, code: 'CASHBOOK_SHARE_FAILED'};
  }
  return {ok: true, added: true};
}

function cashWriteValues_(spreadsheetId, rowNumber, firstColumn, values) {
  var range = quoteSheetName_(CASH_SHEET_NAME_) + '!' + columnLetter_(firstColumn) + rowNumber +
    ':' + columnLetter_(firstColumn + values.length - 1) + rowNumber;
  Sheets.Spreadsheets.Values.update({values: [values]}, spreadsheetId, range,
    {valueInputOption: 'RAW'});
  return range;
}

function cashReadValues_(spreadsheetId, rowNumber, firstColumn, lastColumn) {
  var range = quoteSheetName_(CASH_SHEET_NAME_) + '!' + columnLetter_(firstColumn) + rowNumber +
    ':' + columnLetter_(lastColumn) + rowNumber;
  return sheetsReadWithRetry_(function() {
    var response = registrationValuesGet_(spreadsheetId, range, {
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER',
      majorDimension: 'ROWS'
    });
    return response && response.values && response.values[0] ? response.values[0] : [];
  });
}

/**
 * 登録（§5.4）。失敗は `{ok:false, code}` で返し、例外にしない。
 * ただし監査が書けないときは `REQUIRED_LOG_WRITE_FAILED` を投げる（C8）。
 */
function registerCashReceipts_(request) {
  var auth = authorizeOwner(CASH_OPERATION_.REGISTER);
  loadSettingsFromProperties();
  var readiness = cashReadiness_();
  if (!readiness.ready) return {ok: false, code: 'CASH_NOT_READY', missing: readiness.missing};
  if (!cashSheet_()) return {ok: false, code: 'CASH_TAB_INVALID'};
  try {
    cashRows_();
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  var verified = cashVerifyRequest_(request);
  if (!verified.ok) return {ok: false, code: verified.code};
  var customer = verified.customer;
  var templateId = cashProperty_(CASH_PROPERTIES_.TEMPLATE);
  var folderId = cashProperty_(CASH_PROPERTIES_.CASHBOOK_FOLDER);
  if (!CASH_ID_PATTERN_.test(templateId) || !CASH_ID_PATTERN_.test(folderId)) {
    return {ok: false, code: 'CASH_NOT_READY'};
  }
  var conflict = cashTemplateGuard_(templateId, folderId);
  if (conflict) return {ok: false, code: conflict};

  var inputSheetName = cashInputSheetName_();
  // 押し直しで今ある出納帳を使う道では、雛形の C15 を確かめない（§5.7 の 5）。
  var needsTemplate = true;
  try {
    var preview = cashRowFor_(customer.customerId);
    if (preview) {
      var previewC = registrationTrim_(registrationNfkc_(preview.values[2]));
      var previewD = registrationTrim_(registrationNfkc_(preview.values[3]));
      if (previewC === verified.cashFolderId && previewD !== '') needsTemplate = false;
    }
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  if (needsTemplate) {
    var checked = cashCheckTemplate_(templateId, folderId, inputSheetName);
    if (!checked.ok) return {ok: false, code: checked.code};
  }

  return withScriptLock_(function() {
    return cashRegisterLocked_(auth, customer, verified.cashFolderId, templateId, folderId,
      inputSheetName);
  });
}

function cashRegisterLocked_(auth, customer, cashFolderId, templateId, folderId, inputSheetName) {
  var master = masterSpreadsheet_();
  var spreadsheetId = String(master.getId());
  var rows;
  try {
    rows = cashRows_();
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  var wanted = String(customer.customerId).toLowerCase();
  var matches = rows.filter(function(row) {
    return registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === wanted;
  });
  if (matches.length > 1) return {ok: false, code: 'CASH_TAB_INVALID'};
  var existingRow = matches.length ? matches[0] : null;
  var existingC = existingRow ? registrationTrim_(registrationNfkc_(existingRow.values[2])) : '';
  var existingD = existingRow ? registrationTrim_(registrationNfkc_(existingRow.values[3])) : '';
  if (existingRow) {
    if (existingC !== '' && existingC !== cashFolderId) {
      return {ok: false, code: 'CASH_ALREADY_REGISTERED'};
    }
    if (existingC === cashFolderId && existingD !== '' &&
        cashTruthy_(existingRow.values[1])) {
      return {ok: true, alreadyRegistered: true};
    }
  }
  var year = customer.fiscalYear;
  var cashbookName = cashbookName_(customer);
  function failed(code) {
    cashAuditFailure_(auth, customer, code);
    return {ok: false, code: code};
  }

  // **監査を先に書く。** 書けなければ 1 マスも書かない（C8）。
  try {
    appendAuditRowsUnlocked_([{
      type: 'CASH_REGISTER',
      actor: auth.userEmail,
      targetType: 'CUSTOMER',
      targetId: customer.customerId,
      customerId: customer.customerId,
      before: '',
      after: {cashFolderId: cashFolderId, fiscalYear: year},
      reason: 'WEBAPP'
    }]);
    SpreadsheetApp.flush();
  } catch (auditError) {
    throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
  }

  try {
    var rowNumber;
    if (!existingRow) {
      rowNumber = rows.length ? rows[rows.length - 1].rowNumber + 1 : 2;
      ensureRowExists_(requireSheet_(master, CASH_SHEET_NAME_), rowNumber);
      var newRow = padRowValues_([], CASH_HEADERS_.length);
      newRow[0] = customer.customerId;
      newRow[1] = false;
      newRow[2] = cashFolderId;
      newRow[3] = '';
      newRow[4] = year;
      newRow[5] = auth.userEmail;
      newRow[6] = nowIso_();
      cashWriteValues_(spreadsheetId, rowNumber, 1, newRow);
      var created = padRowValues_(cashReadValues_(spreadsheetId, rowNumber, 1,
        CASH_HEADERS_.length), CASH_HEADERS_.length);
      if (String(created[0]) !== String(customer.customerId) ||
          String(created[2]) !== String(cashFolderId)) {
        return failed('WRITE_VERIFY_FAILED');
      }
    } else {
      rowNumber = existingRow.rowNumber;
    }

    var cashbookId = null;
    if (existingRow && existingD !== '') {
      // 途中で止まった登録の続き（§5.7 の 7）。置き場の直下・名前を確かめる。
      cashbookId = existingD;
      var named = cashNamedFiles_(folderId, cashbookName);
      if (named.length !== 1 || named[0] !== cashbookId) {
        return failed('CASHBOOK_AMBIGUOUS');
      }
    } else {
      var files;
      try {
        files = cashNamedFiles_(folderId, cashbookName);
      } catch (error) {
        return failed('CASH_NOT_READY');
      }
      if (files.length > 1) return failed('CASHBOOK_AMBIGUOUS');
      if (files.length === 1) {
        cashbookId = files[0];
      } else {
        var checked = cashCheckTemplate_(templateId, folderId, inputSheetName);
        if (!checked.ok) return failed(checked.code);
        var copy;
        try {
          copy = Drive.Files.copy({
            name: cashbookName,
            parents: [String(folderId)],
            mimeType: 'application/vnd.google-apps.spreadsheet'
          }, String(templateId), {supportsAllDrives: true});
        } catch (error) {
          return failed('CASH_NOT_READY');
        }
        cashbookId = copy && copy.id ? String(copy.id) : '';
        if (!cashbookId) return failed('CASH_NOT_READY');
      }
    }

    var cashbook;
    try {
      cashbook = SpreadsheetApp.openById(String(cashbookId));
    } catch (error) {
      return failed('CASHBOOK_AMBIGUOUS');
    }
    if (!cashbook.getSheetByName(inputSheetName)) {
      return failed('CASH_TEMPLATE_TAB_MISSING');
    }

    var share = cashEnsureShared_(auth, customer, cashbookId);
    if (!share.ok) return failed(share.code);

    // D（と、行が古くて C が空なら C）を書いて読み返す。
    if (existingC === '' || !existingRow) {
      cashWriteValues_(spreadsheetId, rowNumber, 3, [String(cashFolderId), String(cashbookId)]);
    } else {
      cashWriteValues_(spreadsheetId, rowNumber, 4, [String(cashbookId)]);
    }
    var dRead = cashReadValues_(spreadsheetId, rowNumber, 4, 4);
    var dValue = dRead && dRead.length ? String(dRead[0]) : '';
    if (dValue !== String(cashbookId)) return failed('WRITE_VERIFY_FAILED');

    // **B は最後にだけ true にする。**
    cashWriteValues_(spreadsheetId, rowNumber, 2, [true]);
    var bRead = cashReadValues_(spreadsheetId, rowNumber, 2, 2);
    if (!bRead || bRead[0] !== true) return failed('WRITE_VERIFY_FAILED');
    return {ok: true, alreadyRegistered: false};
  } catch (error) {
    if (error && error.code === 'REQUIRED_LOG_WRITE_FAILED') throw error;
    return failed('WRITE_VERIFY_FAILED');
  }
}

// ---------------------------------------------------------------------------
// §5.5 準備の関数
// ---------------------------------------------------------------------------

function cashEmptyPrepareReport_() {
  return {
    applied: false,
    stoppedBy: null,
    tab: {state: null, headerMatches: false},
    template: {
      name: null, tabs: [], takeInColumnCount: 0, inputSheetName: null,
      inputTabPresent: false, readable: false, clean: false,
      logRows: {'処理管理': 0, 'AI詳細ログ': 0}, inputRows: 0
    },
    cashbookFolder: {readable: false, fileCount: 0},
    sharing: {folderHasServiceAccount: false, templateHasServiceAccount: false},
    conflicts: {profileReadable: true, templateMatchesCreditTemplate: false,
      templateParentMatchesFolder: false, creditTemplateReadable: true},
    jobResource: {shapeOk: false},
    plan: {template: null, cashbookFolder: null, jobResource: null,
      serviceAccount: null, inputSheetName: null, tab: null},
    changes: 0,
    manualChecks: ['SAME_FOLDER_IN_MENU_MASTER']
  };
}

function cashPlanValue_(key, value, valid) {
  var current = cashProperty_(key);
  if (!value || !valid(value)) return 'CONFLICT';
  if (!current) return 'SET';
  return current === value ? 'ALREADY_SET' : 'CONFLICT';
}

function cashCanOpenSpreadsheet_(id) {
  try {
    return Boolean(SpreadsheetApp.openById(String(id)));
  } catch (error) {
    return false;
  }
}

function cashCanOpenFolder_(id) {
  try {
    return Boolean(DriveApp.getFolderById(String(id)));
  } catch (error) {
    return false;
  }
}

function cashEditorsInclude_(getObject, email) {
  if (!email) return false;
  var wanted = normalizeAuthorizationEmail_(email);
  try {
    var object = getObject();
    if (!object || typeof object.getEditors !== 'function') return false;
    var list = object.getEditors() || [];
    for (var index = 0; index < list.length; index += 1) {
      var user = list[index];
      var value = user && typeof user.getEmail === 'function' ? user.getEmail() : '';
      if (normalizeAuthorizationEmail_(value) === wanted) return true;
    }
  } catch (error) {
    return false;
  }
  return false;
}

function cashLogPrepareReport_(report) {
  Logger.log(JSON.stringify(report));
  return report;
}

/**
 * 準備の関数（§5.5・§5.7 の 11）。既定は見るだけ。`apply === true` で書く。
 * 報告に ID・メールアドレスは入れない（名前・数・真偽だけ＝C13）。
 */
function opsPrepareCashReceipts(options, apply) {
  loadSettingsFromProperties();
  var opts = options || {};
  var actor = activeUserEmail_();
  var report = cashEmptyPrepareReport_();
  var templateId = cashOptionString_(opts.templateId);
  var folderId = cashOptionString_(opts.cashbookFolderId);
  var jobResource = cashOptionString_(opts.jobResource);
  var serviceEmail = cashOptionString_(opts.serviceAccountEmail);
  var inputSheetName = cashOptionString_(opts.inputSheetName) || CASH_DEFAULT_INPUT_SHEET_;
  report.template.inputSheetName = inputSheetName;

  report.plan.template = cashPlanValue_(CASH_PROPERTIES_.TEMPLATE, templateId, function(value) {
    return CASH_ID_PATTERN_.test(value) && cashCanOpenSpreadsheet_(value);
  });
  report.plan.cashbookFolder = cashPlanValue_(CASH_PROPERTIES_.CASHBOOK_FOLDER, folderId,
    function(value) {
      return CASH_ID_PATTERN_.test(value) && cashCanOpenFolder_(value);
    });
  report.plan.jobResource = cashPlanValue_(CASH_PROPERTIES_.JOB_RESOURCE, jobResource,
    function(value) {
      return CASH_JOB_RESOURCE_PATTERN_.test(value);
    });
  report.plan.serviceAccount = cashPlanValue_(CASH_PROPERTIES_.SERVICE_ACCOUNT, serviceEmail,
    function(value) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    });
  report.plan.inputSheetName = cashPlanValue_(CASH_PROPERTIES_.INPUT_SHEET, inputSheetName,
    function(value) {
      return value !== '';
    });
  report.jobResource.shapeOk = CASH_JOB_RESOURCE_PATTERN_.test(jobResource);

  var template = null;
  if (templateId) {
    try {
      template = SpreadsheetApp.openById(String(templateId));
    } catch (error) {
      template = null;
    }
  }
  if (template) {
    report.template.readable = true;
    report.template.name = String(template.getName());
    var tabs = template.getSheets().map(function(sheet) {
      return String(sheet.getName());
    });
    report.template.tabs = tabs;
    report.template.inputTabPresent = tabs.indexOf(inputSheetName) >= 0;
    var takeIn = template.getSheetByName('取込用');
    report.template.takeInColumnCount = takeIn ? Number(takeIn.getLastColumn()) : 0;
    if (report.template.inputTabPresent) {
      var clean = cashTemplateClean_(template, inputSheetName);
      report.template.clean = clean.clean;
      report.template.logRows = clean.logRows;
      report.template.inputRows = clean.inputRows;
    }
  }

  var folder = null;
  if (folderId) {
    try {
      folder = DriveApp.getFolderById(String(folderId));
    } catch (error) {
      folder = null;
    }
  }
  if (folder) {
    report.cashbookFolder.readable = true;
    try {
      report.cashbookFolder.fileCount = cashFolderFiles_(folderId).length;
      report.sharing.folderHasServiceAccount = cashEditorsInclude_(function() {
        return folder;
      }, serviceEmail);
    } catch (error) {
      report.cashbookFolder.readable = false;
    }
  }
  if (template) {
    report.sharing.templateHasServiceAccount = cashEditorsInclude_(function() {
      return DriveApp.getFileById(String(templateId));
    }, serviceEmail);
  }

  var credit = cashCreditTemplateIds_();
  if (!credit.ok) {
    report.conflicts.profileReadable = false;
  } else {
    report.conflicts.templateMatchesCreditTemplate =
      templateId !== '' && credit.ids.indexOf(templateId) >= 0;
    for (var index = 0; index < credit.ids.length; index += 1) {
      var parent = cashFileParent_(credit.ids[index]);
      if (!parent) {
        report.conflicts.creditTemplateReadable = false;
        report.conflicts.templateParentMatchesFolder = true;
        break;
      }
      if (folderId !== '' && String(parent.getId()) === folderId) {
        report.conflicts.templateParentMatchesFolder = true;
      }
    }
  }

  var cashSheet = cashSheet_();
  if (!cashSheet) {
    report.tab.state = 'CREATE';
    report.plan.tab = 'CREATE';
  } else {
    var header = [];
    try {
      header = cashSheet.getDataRange().getValues()[0] || [];
    } catch (error) {
      header = [];
    }
    report.tab.headerMatches = cashHeaderMatches_(header);
    report.tab.state = report.tab.headerMatches ? 'EXISTS' : 'INVALID';
    report.plan.tab = report.tab.state;
  }

  var conflicts = Object.keys(report.plan).filter(function(key) {
    return report.plan[key] === 'CONFLICT';
  });
  var invalid = Object.keys(report.plan).filter(function(key) {
    return report.plan[key] === 'INVALID';
  });
  if (report.conflicts.profileReadable === false ||
      report.conflicts.templateMatchesCreditTemplate ||
      report.conflicts.templateParentMatchesFolder ||
      report.conflicts.creditTemplateReadable === false) {
    report.stoppedBy = 'CASH_TEMPLATE_CONFLICT';
  }
  if (!report.stoppedBy && (!report.template.readable || !report.template.inputTabPresent)) {
    report.stoppedBy = 'CASH_TEMPLATE_TAB_MISSING';
  }
  if (!report.stoppedBy && report.template.readable && !report.template.clean) {
    report.stoppedBy = 'CASH_TEMPLATE_NOT_CLEAN';
  }
  if (!report.stoppedBy && report.plan.tab === 'INVALID') {
    report.stoppedBy = 'CASH_TAB_INVALID';
  }
  if (!report.stoppedBy && conflicts.length) report.stoppedBy = 'CONFLICT';
  if (!report.stoppedBy && invalid.length) report.stoppedBy = 'INVALID';

  if (apply !== true || report.stoppedBy) return cashLogPrepareReport_(report);

  // **書く前に監査 1 行。** 書けなければ何も書かない（C8）。
  try {
    appendAudit({
      type: 'CASH_PREPARE',
      actor: actor,
      targetType: 'SETTING',
      targetId: 'CASH_RECEIPTS',
      before: '',
      after: {tab: report.plan.tab},
      reason: 'PREPARE_CASH_RECEIPTS'
    });
  } catch (auditError) {
    throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
  }

  var props = PropertiesService.getScriptProperties();
  var changes = 0;
  [
    [CASH_PROPERTIES_.TEMPLATE, templateId, report.plan.template],
    [CASH_PROPERTIES_.CASHBOOK_FOLDER, folderId, report.plan.cashbookFolder],
    [CASH_PROPERTIES_.JOB_RESOURCE, jobResource, report.plan.jobResource],
    [CASH_PROPERTIES_.SERVICE_ACCOUNT, serviceEmail, report.plan.serviceAccount],
    [CASH_PROPERTIES_.INPUT_SHEET, inputSheetName, report.plan.inputSheetName]
  ].forEach(function(item) {
    if (item[2] !== 'SET') return;
    props.setProperty(item[0], item[1]);
    changes += 1;
  });
  if (report.plan.tab === 'CREATE') {
    var sheet = masterSpreadsheet_().insertSheet(CASH_SHEET_NAME_);
    ensureSheetWidth_(sheet, CASH_HEADERS_.length);
    Sheets.Spreadsheets.Values.update({values: [CASH_HEADERS_.slice()]},
      String(masterSpreadsheet_().getId()),
      quoteSheetName_(CASH_SHEET_NAME_) + '!A1:M1',
      {valueInputOption: 'RAW'});
    report.tab.state = 'EXISTS';
    report.tab.headerMatches = true;
    changes += 1;
  }
  report.changes = changes;
  report.applied = changes > 0;
  return cashLogPrepareReport_(report);
}

// ---------------------------------------------------------------------------
// §5.7 の 12: `clasp run-function` からの入口（中で authorizeOwner を通る）
// ---------------------------------------------------------------------------

function cashPublicResolve_(result) {
  if (result.status === 'READY') {
    return {status: 'READY', name: result.name,
      monthFolders: (result.monthFolders || []).slice()};
  }
  if (result.status === 'NEED_CHOICE') {
    return {status: 'NEED_CHOICE', stage: result.stage,
      choices: (result.choices || []).map(function(choice) { return choice.name; })};
  }
  var stopped = {status: 'STOPPED', code: result.code};
  if (result.childNames) stopped.childNames = result.childNames.slice();
  return stopped;
}

/** 見るだけ。返す値から ID を除く。 */
function opsCashResolveFolder(customerId) {
  authorizeOwner(CASH_OPERATION_.RESOLVE);
  loadSettingsFromProperties();
  var customer;
  try {
    customer = getCustomerById(String(customerId));
  } catch (error) {
    return {status: 'STOPPED', code: 'CASH_NOT_READY'};
  }
  if (!customer.isActive) return {status: 'STOPPED', code: 'CASH_NOT_READY'};
  if (customer.customerCategory !== CUSTOMER_CATEGORY.INDIVIDUAL) {
    return {status: 'STOPPED', code: 'CASH_CORPORATE_UNSUPPORTED'};
  }
  return cashPublicResolve_(cashResolveFolder_(customer, null));
}

/** `cashFolderId` が空なら `cashResolveFolder_` が READY のときだけその 1 つを使う。 */
function opsRegisterCashReceipts(customerId, cashFolderId) {
  authorizeOwner(CASH_OPERATION_.REGISTER_OPS);
  loadSettingsFromProperties();
  var wanted = cashOptionString_(cashFolderId);
  var customer;
  try {
    customer = getCustomerById(String(customerId));
  } catch (error) {
    return {ok: false, code: 'CASH_NOT_READY'};
  }
  if (!customer.isActive) return {ok: false, code: 'CASH_NOT_READY'};
  if (customer.customerCategory !== CUSTOMER_CATEGORY.INDIVIDUAL) {
    return {ok: false, code: 'CASH_CORPORATE_UNSUPPORTED'};
  }
  if (!wanted) {
    var resolved = cashResolveFolder_(customer, null);
    if (resolved.status !== 'READY') {
      var result = {ok: false, code: resolved.code ||
        (resolved.status === 'NEED_CHOICE' ? 'CASH_FOLDER_NOT_FOUND' : 'CASH_NOT_READY')};
      if (resolved.choices) {
        result.choices = resolved.choices.map(function(choice) { return choice.name; });
      }
      if (resolved.childNames) result.childNames = resolved.childNames.slice();
      return result;
    }
    wanted = resolved.cashFolderId;
  }
  return registerCashReceipts_({customerId: String(customerId), cashFolderId: String(wanted)});
}
