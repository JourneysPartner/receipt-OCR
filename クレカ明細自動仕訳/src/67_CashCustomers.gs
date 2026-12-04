'use strict';

/**
 * 現金だけの顧客（クレカの明細フォルダが無い顧客）と、出納帳の印
 * （仕様 `spec_cash_stage2.md` §4.2・§4.6・§4.8）。
 *
 * **顧客マスターには 1 マスも書かない。** 現金だけの顧客は「現金レシート」
 * タブの N〜Q に持つ（§2・D1）。
 *
 * **画面から来た ID を信じない。** 顧客フォルダ・経費のフォルダ・現金の
 * フォルダは、サーバーで列挙して確かめ直す（D3）。
 *
 * **監査を先に書く。** 書けなければ、行も・写しも・共有も・印も書かない（C8）。
 */

/** 「現金レシート」タブの N〜Q（§4.2）。 */
var CASH_ONLY_HEADERS_ = Object.freeze(['区分', '顧客名', '経費フォルダID', '顧客フォルダID']);
var CASH_ROW_WIDTH_ = 17;
var CASH_ONLY_KIND_ = 'CASH_ONLY';
var CASH_ONLY_CONTRACT_ID_PATTERN_ = /^[0-9A-Za-z][0-9A-Za-z_-]{0,31}$/;
var CASH_ONLY_STAGE_PATTERN_ = /現金/;

var CASH_ONLY_OPERATION_ = Object.freeze({
  REGISTER: 'WEBAPP:現金だけの顧客の登録',
  INSPECT_OPS: 'OPS:顧客登録の下調べ（現金）',
  REGISTER_OPS: 'OPS:現金だけの顧客の登録',
  LINK_OPS: 'OPS:出納帳の印の確かめ',
  PREPARE_OPS: 'OPS:現金だけの列の準備'
});

var CASH_LINK_STATE_ = Object.freeze({
  OK: 'OK', UNMARKED: 'UNMARKED', MISMATCH: 'MISMATCH', NAME_MISMATCH: 'NAME_MISMATCH',
  SHARED: 'SHARED', UNREADABLE: 'UNREADABLE'
});

/** N1〜Q1 が「現金だけ」の見出しか（§4.6.2）。 */
function cashOnlyColumnsReady_(header) {
  var values = padRowValues_(header || [], CASH_ROW_WIDTH_);
  for (var index = 0; index < CASH_ONLY_HEADERS_.length; index += 1) {
    if (registrationTrim_(registrationNfkc_(values[13 + index])) !== CASH_ONLY_HEADERS_[index]) {
      return false;
    }
  }
  return true;
}

/** 顧客マスターの全行の A（正規化した小文字）。検証はしない（D2）。 */
function cashMasterIdKeys_() {
  var keys = Object.create(null);
  customerMasterRows_().forEach(function(row) {
    var key = registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase();
    if (key) keys[key] = true;
  });
  return keys;
}

/**
 * 顧客 ID から顧客を引く（§4.6.1）。顧客マスターに ID があれば今までどおり
 * クレカの顧客、無ければ「現金レシート」タブの N=CASH_ONLY の行から組み立てる。
 * D6: 両方にあるときは顧客マスターが勝ち、経費のフォルダが違えば止める。
 */
function cashCustomerFor_(customerId) {
  var wanted = registrationTrim_(registrationNfkc_(customerId)).toLowerCase();
  if (!wanted) return {ok: false, code: 'CASH_NOT_REGISTERED'};
  var keys;
  try {
    keys = cashMasterIdKeys_();
  } catch (error) {
    return {ok: false, code: 'CASH_NOT_READY'};
  }
  if (keys[wanted]) {
    var customer;
    try {
      customer = getCustomerById(String(customerId));
    } catch (error) {
      return {ok: false, code: 'CASH_NOT_READY'};
    }
    var masterRow;
    try {
      masterRow = cashRowFor_(customerId);
    } catch (error) {
      return {ok: false, code: 'CASH_TAB_INVALID'};
    }
    if (masterRow && masterRow.cashOnly === true) {
      var masterP = registrationTrim_(registrationNfkc_(masterRow.values[15]));
      var accounting;
      try {
        accounting = cashAccountingFolder_(customer);
      } catch (error) {
        return {ok: false, code: 'CASH_CUSTOMER_CONFLICT'};
      }
      if (!masterP || String(accounting.getId()) !== masterP) {
        return {ok: false, code: 'CASH_CUSTOMER_CONFLICT'};
      }
    }
    return {ok: true, customer: customer};
  }

  var row;
  try {
    row = cashRowFor_(customerId);
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  if (!row || row.cashOnly !== true) return {ok: false, code: 'CASH_NOT_REGISTERED'};
  var values = padRowValues_(row.values, CASH_ROW_WIDTH_);
  // 名前は打った字のまま（前後の空白だけを落とす）。クレカの顧客の B と同じ（§4.6.1）。
  var name = registrationTrim_(values[14]);
  var folderId = registrationTrim_(registrationNfkc_(values[15]));
  var customerFolderId = registrationTrim_(registrationNfkc_(values[16]));
  var fiscalYear = Number(values[4]);
  if (!name || name.length > 50 ||
      !CASH_ID_PATTERN_.test(folderId) || !CASH_ID_PATTERN_.test(customerFolderId) ||
      !isFinite(fiscalYear) || Math.floor(fiscalYear) !== fiscalYear ||
      fiscalYear < 2000 || fiscalYear > 2999) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  return {ok: true, customer: {
    customerId: registrationTrim_(registrationNfkc_(values[0])),
    customerName: name,
    customerCategory: CUSTOMER_CATEGORY.INDIVIDUAL,
    fiscalYear: fiscalYear,
    isActive: true,
    sourceFolderId: '',
    cashOnly: true,
    accountingFolderId: folderId,
    customerFolderId: customerFolderId
  }};
}

/** 現金だけの行を Q（顧客フォルダ）ごとに集める。 */function cashOnlyRowsByFolder_(rows) {
  var byFolder = Object.create(null);
  (rows || []).forEach(function(row) {
    if (!row || row.cashOnly !== true) return;
    var folderId = registrationTrim_(registrationNfkc_(row.values[16]));
    if (!folderId) return;
    if (!byFolder[folderId]) byFolder[folderId] = [];
    byFolder[folderId].push(row);
  });
  return byFolder;
}

/** 現金だけの顧客の名前の確かめ（§4.6.2・D5）。 */
function cashOnlyNameProblem_(name, masterRows, cashRows, customerFolderId) {
  var base = registrationNameProblem_(name, masterRows);
  if (base) return base;
  var key = registrationNameKey_(name);
  var wantedFolder = String(customerFolderId);
  var duplicate = (cashRows || []).some(function(row) {
    if (!row || row.cashOnly !== true) return false;
    if (registrationTrim_(registrationNfkc_(row.values[16])) === wantedFolder) return false;
    return registrationNameKey_(row.values[14]) === key;
  });
  return duplicate ? 'NAME_DUPLICATE' : null;
}

/**
 * D2: 顧客マスターの D（明細フォルダ）が、経費のフォルダの直下・経費の
 * フォルダ・顧客フォルダ・上の段のどれかと重ならないか。
 */
function cashOnlyCardFolderProblem_(accountingFolder, customerFolderId, pathIds, masterRows) {
  var children;
  try {
    children = registrationChildren_(accountingFolder);
  } catch (error) {
    return 'FOLDER_STRUCTURE';
  }
  var ids = Object.create(null);
  ids[String(accountingFolder.getId())] = true;
  ids[String(customerFolderId)] = true;
  (pathIds || []).forEach(function(id) { ids[String(id)] = true; });
  children.forEach(function(folder) { ids[String(folder.getId())] = true; });
  var overlap = (masterRows || []).some(function(row) {
    var value = registrationTrim_(registrationNfkc_(row.values[3]));
    return value !== '' && ids[value] === true;
  });
  return overlap ? 'CASH_ONLY_HAS_CARD_FOLDER' : null;
}

/**
 * 経費のフォルダから親をたどり、「経費 → 年 →（資料共有）→ 顧客フォルダ
 * → 個人 → 共通」の形を確かめる（§4.6.3・D3）。
 */
function cashOnlyTraverseAccounting_(accountingFolderId) {
  var rootId = registrationTrim_(registrationProperty_(REGISTRATION_KEY_PROPERTIES_.ROOT_FOLDER));
  if (!rootId) return {ok: false, code: 'CASH_NOT_READY'};
  var folder;
  try {
    folder = DriveApp.getFolderById(String(accountingFolderId));
  } catch (error) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var chain = [];
  var current = folder;
  var guard = 0;
  var reachedRoot = false;
  while (guard < 12) {
    guard += 1;
    var parents = [];
    try {
      var iterator = current.getParents();
      while (iterator.hasNext()) parents.push(iterator.next());
    } catch (error) {
      return {ok: false, code: 'FOLDER_STRUCTURE'};
    }
    if (parents.length !== 1) return {ok: false, code: 'FOLDER_STRUCTURE'};
    var parent = parents[0];
    chain.push(parent);
    if (String(parent.getId()) === rootId) {
      reachedRoot = true;
      break;
    }
    current = parent;
  }
  if (!reachedRoot) return {ok: false, code: 'FOLDER_STRUCTURE'};

  var year = null;
  var shared = null;
  var customer = null;
  var individual = null;
  if (chain.length === 5) {
    year = chain[0];
    shared = chain[1];
    customer = chain[2];
    individual = chain[3];
  } else if (chain.length === 4) {
    year = chain[0];
    customer = chain[1];
    individual = chain[2];
  } else {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  if (registrationNameKey_(individual.getName()) !== '個人') {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  if (shared && !REGISTRATION_STAGE_PATTERNS_.shared.test(registrationNameKey_(shared.getName()))) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var yearMatch = REGISTRATION_STAGE_PATTERNS_.year.exec(registrationNameKey_(year.getName()));
  if (!yearMatch) return {ok: false, code: 'FOLDER_STRUCTURE'};
  // **深さの取り違えを止める。** 経費の段に明細フォルダ・現金のフォルダが
  // 入っていたら、1 段深いものを経費として渡されている。
  var ownName = registrationNfkc_(folder.getName());
  if (REGISTRATION_STAGE_PATTERNS_.statement.test(registrationNameKey_(ownName)) ||
      CASH_ONLY_STAGE_PATTERN_.test(ownName)) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var pathIds = [String(accountingFolderId)];
  chain.forEach(function(item) { pathIds.push(String(item.getId())); });
  return {
    ok: true,
    customerFolderId: String(customer.getId()),
    fiscalYear: Number(yearMatch[1]) + 2018,
    reiwaYear: Number(yearMatch[1]),
    pathIds: pathIds
  };
}

/** 現金だけの顧客の経費のフォルダ（起動のたびに通る＝D3）。 */
function cashOnlyAccountingFolder_(customer) {
  var traverse;
  try {
    traverse = cashOnlyTraverseAccounting_(customer.accountingFolderId);
  } catch (error) {
    throw cashError_('FOLDER_STRUCTURE');
  }
  if (!traverse.ok || traverse.customerFolderId !== String(customer.customerFolderId)) {
    throw cashError_('FOLDER_STRUCTURE');
  }
  try {
    return DriveApp.getFolderById(String(customer.accountingFolderId));
  } catch (error) {
    throw cashError_('FOLDER_STRUCTURE');
  }
}

/**
 * 顧客フォルダから「資料共有」「年」「経費」の 3 段だけを選ぶ（§4.6.3）。
 * `registrationResolveStatementFolder_` と同じ規則・同じコード。
 */
function cashOnlyResolveAccounting_(customerFolder, picks) {
  var options = picks || {};
  var path = [];
  var pathIds = [];
  var current = customerFolder;

  var sharedPick = options.shared;
  var shared = registrationStageChoice_(current, 'shared', options);
  if (sharedPick !== null && sharedPick !== undefined && String(sharedPick) !== '') {
    if (!shared.chosen || shared.matched.indexOf(shared.chosen) < 0) {
      return {status: 'STOPPED', code: 'FOLDER_STRUCTURE', path: path};
    }
  }
  if (shared.chosen) {
    current = shared.chosen;
    path.push(String(current.getName()));
    pathIds.push(String(current.getId()));
  } else if (!sharedPick && shared.matched.length > 1) {
    return registrationNeedChoice_('shared', path, shared.matched);
  } else if (!sharedPick && shared.matched.length === 0 && !shared.children.length) {
    return {status: 'STOPPED', code: 'NO_CHILD_FOLDERS', path: path, childNames: []};
  }

  var year = registrationStageChoice_(current, 'year', options);
  if (year.chosen === null) {
    if (!year.children.length) {
      return {status: 'STOPPED', code: 'NO_CHILD_FOLDERS', path: path, childNames: []};
    }
    if (String(options.year || '') !== '') {
      return {status: 'STOPPED', code: 'FOLDER_STRUCTURE', path: path};
    }
    if (!year.matched.length) {
      return {status: 'STOPPED', code: 'YEAR_FOLDER_NOT_FOUND', path: path,
        childNames: year.children.map(function(folder) { return String(folder.getName()); })};
    }
    return registrationNeedChoice_('year', path, year.matched);
  }
  if (String(options.year || '') !== '' && year.matched.indexOf(year.chosen) < 0) {
    return {status: 'STOPPED', code: 'FOLDER_STRUCTURE', path: path};
  }
  var yearMatch = REGISTRATION_STAGE_PATTERNS_.year.exec(registrationNameKey_(year.chosen.getName()));
  if (!yearMatch) return {status: 'STOPPED', code: 'FOLDER_STRUCTURE', path: path};
  var reiwaYear = Number(yearMatch[1]);
  current = year.chosen;
  path.push(String(current.getName()));
  pathIds.push(String(current.getId()));

  var accounting = registrationStageChoice_(current, 'accounting', options);
  if (accounting.chosen === null) {
    if (!accounting.children.length) {
      return {status: 'STOPPED', code: 'NO_CHILD_FOLDERS', path: path, childNames: []};
    }
    if (String(options.accounting || '') !== '') {
      return {status: 'STOPPED', code: 'FOLDER_STRUCTURE', path: path};
    }
    return registrationNeedChoice_('accounting', path, accounting.children);
  }
  current = accounting.chosen;
  path.push(String(current.getName()));
  pathIds.push(String(current.getId()));

  return {
    status: 'READY',
    path: path,
    pathIds: pathIds,
    accountingFolder: current,
    reiwaYear: reiwaYear,
    fiscalYear: reiwaYear + 2018
  };
}

/** 現金のフォルダを探すための仮の顧客（§4.6.4）。 */
function cashOnlyPseudoCustomer_(customerId, accountingFolderId, customerFolderId) {
  return {
    customerId: customerId,
    customerName: '',
    customerCategory: 'INDIVIDUAL',
    fiscalYear: 0,
    isActive: true,
    sourceFolderId: '',
    cashOnly: true,
    accountingFolderId: accountingFolderId,
    customerFolderId: customerFolderId
  };
}

/** 現金だけの顧客の準備（§4.6.5）。 */
function cashOnlyReadiness_() {
  var base = cashReadiness_();
  var missing = base.missing.slice();
  var rootId = registrationTrim_(registrationProperty_(REGISTRATION_KEY_PROPERTIES_.ROOT_FOLDER));
  if (!rootId) missing.push('CUSTOMER_ROOT_FOLDER_ID');
  try {
    if (!registrationCategoryFolder_().folder) missing.push('CATEGORY_FOLDER');
  } catch (error) {
    missing.push('CATEGORY_FOLDER');
  }
  if (!registrationTrim_(registrationProperty_(REGISTRATION_KEY_PROPERTIES_.CONTRACT))) {
    missing.push('CUSTOMER_ID_SOURCE_SPREADSHEET_ID');
  }
  var sheet = cashSheet_();
  if (!sheet) {
    missing.push('CASH_TAB_INVALID');
  } else {
    try {
      var values = sheet.getDataRange().getValues();
      if (!values.length || !cashHeaderMatches_(values[0])) {
        missing.push('CASH_TAB_INVALID');
      } else if (!cashOnlyColumnsReady_(values[0])) {
        missing.push('CASH_ONLY_COLUMNS');
      }
    } catch (error) {
      missing.push('CASH_TAB_INVALID');
    }
  }
  return {ready: missing.length === 0, missing: missing};
}

/** `cashOnlyRegistrationInspect_` の別表の後処理（59 の物は変えない）。 */
function cashOnlyContractProcessed_(contract, rows, ownId) {
  var used = Object.create(null);
  (rows || []).forEach(function(row) {
    var id = registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase();
    if (id) used[id] = true;
  });
  var ownKey = registrationTrim_(registrationNfkc_(ownId)).toLowerCase();
  var entries = (contract.entries || []).map(function(entry) {
    var copy = {
      customerId: entry.customerId,
      name: entry.name,
      usable: entry.usable,
      problem: entry.problem
    };
    if (copy.problem === 'ID_DUPLICATE') copy.problem = 'CASH_ONLY_IN_MASTER';
    if (copy.usable) {
      var key = registrationTrim_(registrationNfkc_(copy.customerId)).toLowerCase();
      if (used[key]) {
        if (ownKey && key === ownKey) {
          copy.registeredHere = true;
        } else {
          copy.usable = false;
          copy.problem = 'CASH_ALREADY_REGISTERED';
        }
      }
    }
    return copy;
  });
  var matchedCustomerId = contract.matchedCustomerId || null;
  var status = contract.status;
  if (matchedCustomerId) {
    var wanted = registrationTrim_(registrationNfkc_(matchedCustomerId)).toLowerCase();
    var matched = null;
    entries.forEach(function(entry) {
      if (registrationTrim_(registrationNfkc_(entry.customerId)).toLowerCase() === wanted) {
        matched = entry;
      }
    });
    if (!matched || !matched.usable) {
      matchedCustomerId = null;
      status = 'NONE';
    }
  }
  return {
    status: status,
    tabName: contract.tabName,
    matchedCustomerId: matchedCustomerId,
    entries: entries
  };
}

/**
 * クレカの `READY` に足す現金の部分（§4.6.6）。何も書かない・投げない。
 */
function cashRegistrationCash_(customerFolder, card, picks) {
  try {
    var readiness = cashReadiness_();
    if (!readiness.ready) return {status: 'NOT_READY', missing: readiness.missing};
    var rows;
    try {
      rows = cashRows_();
    } catch (error) {
      return {status: 'STOPPED', code: 'CASH_TAB_INVALID'};
    }
    var folderId = String(customerFolder.getId());
    var byFolder = cashOnlyRowsByFolder_(rows)[folderId] || [];
    if (byFolder.length > 1) {
      return {status: 'STOPPED', code: 'CASH_ONLY_ALREADY_REGISTERED'};
    }
    if (byFolder.length === 1) {
      var row = byFolder[0];
      var registered = cashTruthy_(row.values[1]) &&
        registrationTrim_(registrationNfkc_(row.values[2])) !== '' &&
        registrationTrim_(registrationNfkc_(row.values[3])) !== '';
      if (!registered) {
        return {status: 'STOPPED', code: 'CASH_ONLY_ALREADY_REGISTERED'};
      }
      // **登録済みでも、経費のフォルダが今の明細フォルダの親と同じかを確かめる**（D6）。
      // 違う・読めないときは、この顧客の現金としては扱わない。
      var rowP = registrationTrim_(registrationNfkc_(row.values[15]));
      var accounting;
      try {
        accounting = cashAccountingFolder_({sourceFolderId: card.statementFolderId});
      } catch (error) {
        return {status: 'STOPPED', code: 'CASH_CUSTOMER_CONFLICT'};
      }
      if (!rowP || String(accounting.getId()) !== rowP) {
        return {status: 'STOPPED', code: 'CASH_CUSTOMER_CONFLICT'};
      }
      var cashFolderName = '';
      try {
        cashFolderName = String(DriveApp.getFolderById(
          registrationTrim_(registrationNfkc_(row.values[2]))).getName());
      } catch (error) {
        cashFolderName = '';
      }
      return {status: 'REGISTERED',
        registeredCustomerId: registrationTrim_(registrationNfkc_(row.values[0])),
        cashFolderName: cashFolderName};
    }
    var pseudo = {
      customerId: '',
      sourceFolderId: card.statementFolderId,
      customerCategory: 'INDIVIDUAL',
      isActive: true
    };
    var resolved = cashResolveFolder_(pseudo, picks && picks.cash ? picks.cash : null);
    if (resolved.status === 'READY') {
      return {status: 'FOUND', cashFolderId: resolved.cashFolderId, name: resolved.name,
        monthFolders: (resolved.monthFolders || []).slice()};
    }
    if (resolved.status === 'NEED_CHOICE') {
      return {status: 'NEED_CHOICE', choices: (resolved.choices || []).slice()};
    }
    if (resolved.code === 'CASH_FOLDER_NOT_FOUND') return {status: 'NONE'};
    return {status: 'STOPPED', code: resolved.code};
  } catch (error) {
    return {status: 'STOPPED',
      code: error && error.code ? String(error.code) : 'CASH_TAB_INVALID'};
  }
}

/**
 * 明細の段で止まったとき、現金だけの顧客か見る（§4.6.7）。null は
 * 「現金だけの顧客ではない＝今の返す値のまま」。
 */
function cashOnlyRegistrationInspect_(customerFolder, picks) {
  try {
    var options = picks || {};
    var acc = cashOnlyResolveAccounting_(customerFolder, options);
    if (acc.status !== 'READY') return null;
    var children;
    try {
      children = registrationSortedFolders_(registrationChildren_(acc.accountingFolder));
    } catch (error) {
      return null;
    }
    var statementMatched = children.filter(function(folder) {
      return REGISTRATION_STAGE_PATTERNS_.statement.test(
        registrationNameKey_(folder.getName()));
    });
    var cashMatched = children.filter(function(folder) {
      return CASH_ONLY_STAGE_PATTERN_.test(registrationNfkc_(folder.getName()));
    });
    if (statementMatched.length > 0) return null;
    if (cashMatched.length === 0) return null;

    var readiness = cashOnlyReadiness_();
    if (!readiness.ready) {
      return {status: 'STOPPED', code: 'CASH_NOT_READY', missing: readiness.missing,
        cashOnly: true, path: acc.path};
    }
    var traverse = cashOnlyTraverseAccounting_(String(acc.accountingFolder.getId()));
    if (!traverse.ok || traverse.customerFolderId !== String(customerFolder.getId())) {
      return {status: 'STOPPED', code: 'FOLDER_STRUCTURE', cashOnly: true, path: acc.path};
    }
    var rows = cashRows_();
    var masterRows = registrationMasterRows_();
    var byFolder = cashOnlyRowsByFolder_(rows)[String(customerFolder.getId())] || [];
    var ownId = byFolder.length === 1 ?
      registrationTrim_(registrationNfkc_(byFolder[0].values[0])) : '';
    var cash = cashResolveFolder_(cashOnlyPseudoCustomer_(ownId,
      String(acc.accountingFolder.getId()), String(customerFolder.getId())),
      options.cash || null);
    if (cash.status === 'NEED_CHOICE') {
      return {status: 'NEED_CHOICE', stage: 'cash', stageLabel: '現金', cashOnly: true,
        path: acc.path, choices: (cash.choices || []).slice()};
    }
    if (cash.status !== 'READY') {
      return {status: 'STOPPED', code: cash.code, cashOnly: true, path: acc.path,
        childNames: (cash.childNames || []).slice()};
    }

    var folderProblem = cashOnlyCardFolderProblem_(acc.accountingFolder,
      String(customerFolder.getId()), traverse.pathIds, masterRows);
    var accountingId = String(acc.accountingFolder.getId());
    var cashFolderId = String(cash.cashFolderId);
    if (!folderProblem && byFolder.length >= 2) folderProblem = 'CASH_ONLY_ALREADY_REGISTERED';
    if (!folderProblem && byFolder.length === 1) {
      var only = byFolder[0];
      if (registrationTrim_(registrationNfkc_(only.values[15])) !== accountingId ||
          registrationTrim_(registrationNfkc_(only.values[2])) !== cashFolderId) {
        folderProblem = 'CASH_ONLY_ALREADY_REGISTERED';
      }
    }
    if (!folderProblem) {
      var sharedAccounting = rows.some(function(row) {
        if (!row || row.cashOnly !== true) return false;
        if (registrationTrim_(registrationNfkc_(row.values[16])) === String(customerFolder.getId())) {
          return false;
        }
        return registrationTrim_(registrationNfkc_(row.values[15])) === accountingId;
      });
      if (sharedAccounting) folderProblem = 'CASH_ONLY_ALREADY_REGISTERED';
    }
    var alreadyRegistered = byFolder.length === 1 &&
      registrationTrim_(registrationNfkc_(byFolder[0].values[15])) === accountingId &&
      registrationTrim_(registrationNfkc_(byFolder[0].values[2])) === cashFolderId &&
      cashTruthy_(byFolder[0].values[1]) &&
      registrationTrim_(registrationNfkc_(byFolder[0].values[3])) !== '';

    var proposedName = registrationDisplayName_(customerFolder.getName());
    // **登録の途中の行（B が false）は、打った名前（O）をそのまま案にする**（§4.6.7）。
    if (byFolder.length === 1 && !cashTruthy_(byFolder[0].values[1])) {
      var storedName = registrationTrim_(byFolder[0].values[14]);
      if (storedName) proposedName = storedName;
    }
    var nameProblem = alreadyRegistered ? null :
      cashOnlyNameProblem_(proposedName, masterRows, rows, String(customerFolder.getId()));
    var contract = registrationContractEntries_(traverse.reiwaYear,
      registrationNameKey_(customerFolder.getName()));
    var processedContract = cashOnlyContractProcessed_(contract, rows, ownId);
    var statementChoices = children.filter(function(folder) {
      return cashMatched.indexOf(folder) < 0;
    }).map(function(folder) {
      return {id: String(folder.getId()), name: String(folder.getName())};
    });

    return {
      status: 'READY',
      cashOnly: true,
      path: acc.path,
      pathIds: acc.pathIds,
      accountingFolderId: accountingId,
      statementFolderId: '',
      reiwaYear: traverse.reiwaYear,
      fiscalYear: traverse.fiscalYear,
      statementChoices: statementChoices,
      proposedName: proposedName,
      nameProblem: nameProblem,
      folderProblem: folderProblem,
      alreadyRegistered: alreadyRegistered,
      contract: processedContract,
      cash: {status: 'FOUND', cashFolderId: cashFolderId, name: cash.name,
        monthFolders: (cash.monthFolders || []).slice()}
    };
  } catch (error) {
    return null;
  }
}

/**
 * 現金だけの顧客を登録する（§4.6.8）。失敗は `{ok:false, code}`。監査が
 * 書けないときだけ `REQUIRED_LOG_WRITE_FAILED` を投げる（C8）。
 */
function registerCashOnlyCustomer_(request, operation) {
  var auth = authorizeOwner(operation || CASH_ONLY_OPERATION_.REGISTER);
  loadSettingsFromProperties();
  var readiness = cashOnlyReadiness_();
  if (!readiness.ready) return {ok: false, code: 'CASH_NOT_READY', missing: readiness.missing};
  if (!request || typeof request !== 'object' ||
      typeof request.customerFolderId !== 'string' ||
      typeof request.accountingFolderId !== 'string' ||
      typeof request.cashFolderId !== 'string' ||
      typeof request.customerName !== 'string' ||
      !CASH_ID_PATTERN_.test(request.customerFolderId) ||
      !CASH_ID_PATTERN_.test(request.accountingFolderId) ||
      !CASH_ID_PATTERN_.test(request.cashFolderId)) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  if (typeof request.customerId !== 'string' ||
      !CASH_ONLY_CONTRACT_ID_PATTERN_.test(
        registrationTrim_(registrationNfkc_(request.customerId)))) {
    return {ok: false, code: 'ID_FORMAT'};
  }

  var customerFolder = registrationFindCustomerFolder_(request.customerFolderId);
  if (!customerFolder) return {ok: false, code: 'FOLDER_STRUCTURE'};
  var traverse = cashOnlyTraverseAccounting_(request.accountingFolderId);
  if (!traverse.ok) return {ok: false, code: traverse.code};
  if (traverse.customerFolderId !== String(request.customerFolderId)) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var accountingFolder;
  try {
    accountingFolder = DriveApp.getFolderById(request.accountingFolderId);
  } catch (error) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var children;
  try {
    children = registrationChildren_(accountingFolder);
  } catch (error) {
    return {ok: false, code: 'FOLDER_STRUCTURE'};
  }
  var hasStatement = children.some(function(folder) {
    return REGISTRATION_STAGE_PATTERNS_.statement.test(
      registrationNameKey_(folder.getName()));
  });
  if (hasStatement) return {ok: false, code: 'FOLDER_STRUCTURE'};
  var cashChild = children.filter(function(folder) {
    return String(folder.getId()) === request.cashFolderId;
  })[0] || null;
  if (!cashChild) return {ok: false, code: 'CASH_FOLDER_OUTSIDE'};

  var masterRows;
  var rows;
  try {
    masterRows = registrationMasterRows_();
  } catch (error) {
    return {ok: false, code: 'CASH_NOT_READY'};
  }
  try {
    rows = cashRows_();
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  var wantedKey = registrationTrim_(registrationNfkc_(request.customerId)).toLowerCase();
  var usedByOther = rows.some(function(row) {
    if (registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === wantedKey) {
      return false;
    }
    return registrationTrim_(registrationNfkc_(row.values[2])) === request.cashFolderId;
  });
  if (usedByOther) return {ok: false, code: 'CASH_FOLDER_IN_USE'};

  var name = registrationTrim_(request.customerName);
  var nameProblem = cashOnlyNameProblem_(name, masterRows, rows, request.customerFolderId);
  if (nameProblem) return {ok: false, code: nameProblem};
  var cardProblem = cashOnlyCardFolderProblem_(accountingFolder,
    request.customerFolderId, traverse.pathIds, masterRows);
  if (cardProblem) return {ok: false, code: cardProblem};

  var contract = registrationContractEntries_(traverse.reiwaYear,
    registrationNameKey_(customerFolder.getName()));
  if (contract.status === 'CONTRACT_UNREADABLE' ||
      contract.status === 'CONTRACT_TAB_NOT_FOUND' ||
      contract.status === 'CONTRACT_HEADER_NOT_FOUND') {
    return {ok: false, code: contract.status};
  }
  var wantedId = registrationTrim_(registrationNfkc_(request.customerId));
  var entry = null;
  (contract.entries || []).forEach(function(candidate) {
    if (candidate.customerId === wantedId) entry = candidate;
  });
  if (!entry) {
    var loose = (contract.entries || []).filter(function(candidate) {
      return registrationTrim_(registrationNfkc_(candidate.customerId)).toLowerCase() ===
        wantedId.toLowerCase();
    });
    if (loose.length === 1) entry = loose[0];
  }
  if (!entry) return {ok: false, code: 'ID_NOT_IN_CONTRACT'};
  if (entry.problem === 'ID_DUPLICATE') return {ok: false, code: 'CASH_ONLY_IN_MASTER'};
  if (entry.problem) return {ok: false, code: entry.problem};

  var templateId = cashProperty_(CASH_PROPERTIES_.TEMPLATE);
  var folderId = cashProperty_(CASH_PROPERTIES_.CASHBOOK_FOLDER);
  if (!CASH_ID_PATTERN_.test(templateId) || !CASH_ID_PATTERN_.test(folderId)) {
    return {ok: false, code: 'CASH_NOT_READY'};
  }
  var conflict = cashTemplateGuard_(templateId, folderId);
  if (conflict) return {ok: false, code: conflict};

  var entryKey = registrationTrim_(registrationNfkc_(entry.customerId)).toLowerCase();
  var inputSheetName = cashInputSheetName_();
  return withScriptLock_(function() {
    var masterFresh;
    try {
      masterFresh = registrationMasterRowsFresh_();
    } catch (error) {
      return {ok: false, code: 'CASH_NOT_READY'};
    }
    var idInMaster = masterFresh.rows.some(function(row) {
      return registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === entryKey;
    });
    if (idInMaster) return {ok: false, code: 'CASH_ONLY_IN_MASTER'};
    var freshCardProblem = cashOnlyCardFolderProblem_(accountingFolder,
      request.customerFolderId, traverse.pathIds, masterFresh.rows);
    if (freshCardProblem) return {ok: false, code: freshCardProblem};

    var fresh;
    try {
      fresh = cashRowsFresh_();
    } catch (error) {
      return {ok: false, code: 'CASH_TAB_INVALID'};
    }
    for (var index = 0; index < fresh.rows.length; index += 1) {
      var row = fresh.rows[index];
      if (!row.cashOnly || !row.values) continue;
      if (registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === entryKey) continue;
      if (registrationTrim_(registrationNfkc_(row.values[16])) === request.customerFolderId ||
          registrationTrim_(registrationNfkc_(row.values[15])) === request.accountingFolderId) {
        return {ok: false, code: 'CASH_ONLY_ALREADY_REGISTERED'};
      }
    }
    for (var nameIndex = 0; nameIndex < fresh.rows.length; nameIndex += 1) {
      var nameRow = fresh.rows[nameIndex];
      if (!nameRow.cashOnly || !nameRow.values) continue;
      if (registrationTrim_(registrationNfkc_(nameRow.values[0])).toLowerCase() === entryKey) continue;
      if (registrationNameKey_(nameRow.values[14]) === registrationNameKey_(name)) {
        return {ok: false, code: 'NAME_DUPLICATE'};
      }
    }

    var customer = {
      customerId: entry.customerId,
      customerName: name,
      customerCategory: 'INDIVIDUAL',
      fiscalYear: traverse.fiscalYear,
      isActive: true,
      sourceFolderId: '',
      cashOnly: true,
      accountingFolderId: request.accountingFolderId,
      customerFolderId: request.customerFolderId
    };
    var result = cashRegisterLocked_(auth, customer, request.cashFolderId, templateId, folderId,
      inputSheetName, {name: name, accountingFolderId: request.accountingFolderId,
        customerFolderId: request.customerFolderId});
    if (result && typeof result === 'object') result.customerId = entry.customerId;
    return result;
  });
}

/**
 * 「現金レシート」タブに N〜Q の見出しを足す（§4.6.9）。既定は見るだけ。
 */
function opsPrepareCashOnlyColumns(apply) {
  var auth = authorizeOwner(CASH_ONLY_OPERATION_.PREPARE_OPS);
  loadSettingsFromProperties();
  return withScriptLock_(function() {
    var sheet = cashSheet_();
    if (!sheet) return {plan: 'TAB_MISSING', applied: false};
    var values;
    try {
      values = sheet.getDataRange().getValues();
    } catch (error) {
      return {plan: 'INVALID', applied: false};
    }
    if (!values.length || !cashHeaderMatches_(values[0])) {
      return {plan: 'INVALID', applied: false};
    }
    var header = padRowValues_(values[0], CASH_ROW_WIDTH_);
    var exists = true;
    for (var index = 0; index < CASH_ONLY_HEADERS_.length; index += 1) {
      if (registrationTrim_(registrationNfkc_(header[13 + index])) !== CASH_ONLY_HEADERS_[index]) {
        exists = false;
        break;
      }
    }
    if (exists) return {plan: 'EXISTS', applied: false};

    var occupied = false;
    for (var rowIndex = 0; rowIndex < values.length && !occupied; rowIndex += 1) {
      var row = padRowValues_(values[rowIndex], CASH_ROW_WIDTH_);
      for (var column = 13; column < CASH_ROW_WIDTH_; column += 1) {
        var cell = registrationTrim_(registrationNfkc_(row[column]));
        if (cell !== '') {
          occupied = true;
          break;
        }
      }
    }
    if (occupied) return {plan: 'INVALID', applied: false};
    if (apply !== true) return {plan: 'ADD', applied: false};

    try {
      appendAuditRowsUnlocked_([{
        type: 'CASH_PREPARE',
        actor: auth.userEmail,
        targetType: 'SETTING',
        targetId: 'CASH_ONLY_COLUMNS',
        before: '',
        after: {columns: 'N:Q'},
        reason: 'PREPARE_CASH_ONLY_COLUMNS'
      }]);
      SpreadsheetApp.flush();
    } catch (auditError) {
      throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
    }
    ensureSheetWidth_(sheet, CASH_ROW_WIDTH_);
    SpreadsheetApp.flush();
    var spreadsheetId = String(masterSpreadsheet_().getId());
    var range = quoteSheetName_(CASH_SHEET_NAME_) + '!N1:Q1';
    Sheets.Spreadsheets.Values.update({values: [CASH_ONLY_HEADERS_], majorDimension: 'ROWS'},
      spreadsheetId, range, {valueInputOption: 'RAW'});
    var readBack;
    try {
      readBack = cashReadValues_(spreadsheetId, 1, 14, 17);
    } catch (error) {
      return {plan: 'ADD', applied: false, code: 'WRITE_VERIFY_FAILED'};
    }
    var same = readBack && readBack.length === CASH_ONLY_HEADERS_.length;
    if (same) {
      for (var verifyIndex = 0; verifyIndex < CASH_ONLY_HEADERS_.length; verifyIndex += 1) {
        if (registrationTrim_(registrationNfkc_(readBack[verifyIndex])) !==
            CASH_ONLY_HEADERS_[verifyIndex]) {
          same = false;
          break;
        }
      }
    }
    if (!same) return {plan: 'ADD', applied: false, code: 'WRITE_VERIFY_FAILED'};
    return {plan: 'ADD', applied: true};
  });
}

// ---------------------------------------------------------------------------
// 出納帳の印（§4.8）
// ---------------------------------------------------------------------------

/**
 * 出納帳がこの顧客のものかを読むだけで確かめる（§4.8.1）。何も書かない。
 * Drive の呼び出しは `Drive.Files.get` の 1 回だけ。
 */
function cashCashbookLink_(customer, rows, rowValues, cashbookId) {
  var id = registrationTrim_(registrationNfkc_(customer.customerId)).toLowerCase();
  var bookId = String(cashbookId);
  var shared = (rows || []).some(function(row) {
    if (!row || !row.values) return false;
    if (registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === id) return false;
    return registrationTrim_(registrationNfkc_(row.values[3])) === bookId;
  });
  if (shared) return {state: CASH_LINK_STATE_.SHARED};

  var file;
  try {
    file = Drive.Files.get(bookId, {fields: 'id,name,mimeType,trashed,appProperties',
      supportsAllDrives: true});
  } catch (error) {
    return {state: CASH_LINK_STATE_.UNREADABLE};
  }
  if (!file || file.trashed === true ||
      String(file.mimeType) !== 'application/vnd.google-apps.spreadsheet') {
    return {state: CASH_LINK_STATE_.UNREADABLE};
  }
  var marker = cashCustomerMarker_(file);
  if (marker !== '') {
    return {state: marker.toLowerCase() === id ? CASH_LINK_STATE_.OK : CASH_LINK_STATE_.MISMATCH};
  }
  var values = padRowValues_(rowValues || [], CASH_ROW_WIDTH_);
  var baseName = registrationTrim_(values[14]);
  if (!baseName) baseName = String(customer.customerName);
  var expected = baseName + '_現金出納帳_' + String(values[4]);
  return {state: String(file.name) === expected ?
    CASH_LINK_STATE_.UNMARKED : CASH_LINK_STATE_.NAME_MISMATCH};
}

/** 印を付けた後の失敗の監査（書けなくても元の失敗を返す）。 */
function cashLinkMarkFailureAudit_(auth, customer, cashbookId, reason) {
  try {
    appendAuditRowsUnlocked_([{
      type: 'CASH_LINK_MARK',
      actor: auth.userEmail,
      targetType: 'CUSTOMER',
      targetId: customer.customerId,
      customerId: customer.customerId,
      before: '',
      after: {failed: 'CASHBOOK_LINK_UNVERIFIED'},
      reason: String(reason) + '_FAILED'
    }]);
  } catch (ignored) {
    // 失敗の監査が書けなくても、元の失敗を返す。
  }
}

/**
 * 印の無い出納帳に、この顧客の印を付ける（§4.8.2）。`cashStartLocked_` の
 * 中からだけ呼ぶ。**監査を先に**書く（D8・C8）。
 */
function cashMarkCashbook_(auth, customer, cashbookId, reason) {
  var id = String(customer.customerId);
  try {
    appendAuditRowsUnlocked_([{
      type: 'CASH_LINK_MARK',
      actor: auth.userEmail,
      targetType: 'CUSTOMER',
      targetId: id,
      customerId: id,
      before: '',
      after: {cashbook: 'MARKED'},
      reason: String(reason)
    }]);
    SpreadsheetApp.flush();
  } catch (auditError) {
    throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
  }
  try {
    Drive.Files.update({appProperties: {cashCustomerId: id}}, String(cashbookId), null,
      {supportsAllDrives: true, fields: 'id,appProperties'});
  } catch (error) {
    cashLinkMarkFailureAudit_(auth, customer, cashbookId, reason);
    return {ok: false, code: 'CASHBOOK_LINK_UNVERIFIED'};
  }
  var file;
  try {
    file = Drive.Files.get(String(cashbookId), {fields: 'id,name,mimeType,trashed,appProperties',
      supportsAllDrives: true});
  } catch (error) {
    cashLinkMarkFailureAudit_(auth, customer, cashbookId, reason);
    return {ok: false, code: 'CASHBOOK_LINK_UNVERIFIED'};
  }
  if (!file || !cashMarkerMatches_(file, id)) {
    cashLinkMarkFailureAudit_(auth, customer, cashbookId, reason);
    return {ok: false, code: 'CASHBOOK_LINK_UNVERIFIED'};
  }
  return {ok: true};
}

/** 顧客マスターの 1 行を `SpreadsheetApp` で読む（数えで Sheets API を呼ばない）。 */
function cashMasterRowForLink_(customerId) {
  var sheet = masterSpreadsheet_().getSheetByName(CONFIG.SHEET_NAMES.CUSTOMER_MASTER);
  if (!sheet) return null;
  var values = sheet.getDataRange().getValues();
  var wanted = registrationTrim_(registrationNfkc_(customerId)).toLowerCase();
  var found = null;
  for (var index = 0; index < values.length; index += 1) {
    if (registrationTrim_(registrationNfkc_(values[index][0])).toLowerCase() !== wanted) continue;
    if (found) return {ambiguous: true};
    found = values[index];
  }
  if (!found) return null;
  return {
    // **B は打った字のまま**（`getCustomerById` の `customerName` と同じ＝§4.8.1）。
    name: String(found[1] || ''),
    statementFolderId: registrationTrim_(registrationNfkc_(found[3]))
  };
}

/**
 * 数えのための顧客。`cashCustomerFor_` と同じ D6 の確かめをするが、顧客
 * マスターは `SpreadsheetApp` で読む（数えは Sheets API を呼ばない＝C11）。
 */
function cashLinkCustomer_(row) {
  var values = padRowValues_(row.values, CASH_ROW_WIDTH_);
  var id = registrationTrim_(registrationNfkc_(values[0]));
  var master = cashMasterRowForLink_(id);
  if (master && master.ambiguous) return {ok: false, code: 'CASH_NOT_READY'};
  if (master) {
    if (row.cashOnly === true) {
      var masterP = registrationTrim_(registrationNfkc_(values[15]));
      var accounting;
      try {
        accounting = cashAccountingFolder_({sourceFolderId: master.statementFolderId});
      } catch (error) {
        return {ok: false, code: 'CASH_CUSTOMER_CONFLICT'};
      }
      if (!masterP || String(accounting.getId()) !== masterP) {
        return {ok: false, code: 'CASH_CUSTOMER_CONFLICT'};
      }
    }
    return {ok: true, customer: {
      customerId: id,
      customerName: registrationTrim_(values[14]) || master.name
    }};
  }
  if (row.cashOnly !== true) return {ok: false, code: 'CASH_NOT_REGISTERED'};
  // 名前は打った字のまま（前後の空白だけを落とす）。クレカの顧客の B と同じ。
  var name = registrationTrim_(values[14]);
  var folderId = registrationTrim_(registrationNfkc_(values[15]));
  var customerFolderId = registrationTrim_(registrationNfkc_(values[16]));
  var fiscalYear = Number(values[4]);
  if (!name || !CASH_ID_PATTERN_.test(folderId) ||
      !CASH_ID_PATTERN_.test(customerFolderId) ||
      !isFinite(fiscalYear) || Math.floor(fiscalYear) !== fiscalYear ||
      fiscalYear < 2000 || fiscalYear > 2999) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  return {ok: true, customer: {customerId: id, customerName: name, cashOnly: true}};
}

/**
 * 数え（`cashOverview_`）と同じ道で、出納帳の結び付きだけを返す（§4.4 の 3）。
 * 途中で投げたら `UNREADABLE`。印は付けない。
 */
function cashOverviewLink_(customerId) {
  try {
    var row = cashRowFor_(customerId);
    if (!row) return {link: 'UNREADABLE'};
    var customerResult = cashLinkCustomer_(row);
    if (!customerResult.ok) {
      if (customerResult.code === 'CASH_CUSTOMER_CONFLICT') {
        return {link: 'MISMATCH', conflict: 'CASH_CUSTOMER_CONFLICT'};
      }
      return {link: 'UNREADABLE'};
    }
    var rows = cashRows_();
    var state = cashCashbookLink_(customerResult.customer, rows, row.values,
      registrationTrim_(registrationNfkc_(row.values[3])));
    if (state.state === CASH_LINK_STATE_.OK) return {link: 'OK'};
    if (state.state === CASH_LINK_STATE_.UNMARKED) return {link: 'UNMARKED'};
    if (state.state === CASH_LINK_STATE_.UNREADABLE) return {link: 'UNREADABLE'};
    return {link: 'MISMATCH'};
  } catch (error) {
    return {link: 'UNREADABLE'};
  }
}

// ---------------------------------------------------------------------------
// `clasp run-function` からの入口（§4.6.10）
// ---------------------------------------------------------------------------

function opsCashOnlyInspect(customerFolderId, picks) {
  authorizeOwner(CASH_ONLY_OPERATION_.INSPECT_OPS);
  loadSettingsFromProperties();
  var customerFolder = registrationFindCustomerFolder_(String(customerFolderId));
  if (!customerFolder) return {status: 'STOPPED', code: 'FOLDER_STRUCTURE'};
  var result = cashOnlyRegistrationInspect_(customerFolder, picks || {});
  return result === null ? {status: 'NOT_CASH_ONLY'} : result;
}

function opsRegisterCashOnly(request) {
  return registerCashOnlyCustomer_(request, CASH_ONLY_OPERATION_.REGISTER_OPS);
}

function opsCashLinkCheck(customerId) {
  authorizeOwner(CASH_ONLY_OPERATION_.LINK_OPS);
  loadSettingsFromProperties();
  return cashOverviewLink_(String(customerId));
}
