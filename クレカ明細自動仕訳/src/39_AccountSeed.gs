'use strict';

/**
 * 相手科目コードの種（仕様 §13）。
 *
 * 顧客名・明細の値は入れない。freee の標準の科目名と、一般の言葉だけである。
 * 既にある行を変えない・消さないため、この表は凍結した読み取り専用の材料で
 * ある（`opsSeedAccountMasters` が `toAdd` だけを足す）。
 */

var ACCOUNT_SEED_ACCOUNTS_ = Object.freeze([
  {code: 152, name: '売掛金', category: '共通'},
  {code: 183, name: '仮払金', category: '共通'},
  {code: 294, name: '事業主貸', category: '個人だけ'},
  {code: 312, name: '買掛金', category: '共通'},
  {code: 314, name: '未払金', category: '共通'},
  {code: 318, name: '預り金', category: '共通'},
  {code: 612, name: '売上高', category: '共通'},
  {code: 712, name: '仕入高', category: '共通'},
  {code: 832, name: '給料手当', category: '共通'},
  {code: 834, name: '賞与', category: '共通'},
  {code: 836, name: '法定福利費', category: '共通'},
  {code: 837, name: '福利厚生費', category: '共通'},
  {code: 841, name: '外注費', category: '共通'},
  {code: 842, name: '旅費交通費', category: '共通'},
  {code: 843, name: '通信費', category: '共通'},
  {code: 844, name: '交際費', category: '共通'},
  {code: 845, name: '減価償却費', category: '共通'},
  {code: 846, name: '賃借料', category: '共通'},
  {code: 847, name: '保険料', category: '共通'},
  {code: 848, name: '修繕費', category: '共通'},
  {code: 849, name: '水道光熱費', category: '共通'},
  {code: 851, name: '車両費', category: '共通'},
  {code: 852, name: '消耗品費', category: '共通'},
  {code: 853, name: '租税公課', category: '共通'},
  {code: 854, name: '荷造運賃', category: '共通'},
  {code: 856, name: '事務用品費', category: '共通'},
  {code: 857, name: '広告宣伝費', category: '共通'},
  {code: 858, name: '支払手数料', category: '共通'},
  {code: 859, name: '諸会費', category: '共通'},
  {code: 861, name: '新聞図書費', category: '共通'},
  {code: 863, name: 'リース料', category: '共通'},
  {code: 864, name: '研修費', category: '共通'},
  {code: 865, name: '会議費', category: '共通'},
  {code: 866, name: '地代家賃', category: '共通'},
  {code: 869, name: '雑費', category: '共通'},
  {code: 914, name: '雑収入', category: '共通'},
  {code: 921, name: '支払利息', category: '共通'},
  {code: 941, name: '専従者給与', category: '個人だけ'},
  {code: 362, name: '役員借入金', category: '法人だけ'}
]);

/**
 * 店名で相手科目コード（C 列）を決める規則（`work/spec_account_by_merchant.md`
 * §2）。凍結した読み取り専用の材料である。
 *
 * `merchant` は店名の全体（§3.1 の鍵で同じときだけ当たる）。`codes` は顧客の
 * 区分ごとのコード。`withoutPartner` が true なら取引先を立てない。
 * 鍵が同じ規則を 2 つ以上置かない（テスト mca 9 が見る）。
 */
var MERCHANT_ACCOUNT_RULES_ = Object.freeze([
  Object.freeze({
    merchant: 'ｍａｊｉｃａチャージ',
    codes: Object.freeze({INDIVIDUAL: 294, CORPORATE: 362}),
    withoutPartner: true
  }),
  Object.freeze({
    merchant: '楽天キャッシュ　チャージ',
    codes: Object.freeze({INDIVIDUAL: 294, CORPORATE: 362}),
    withoutPartner: true
  })
]);

/** 仕入れの言葉と一緒なら仕入れに譲る優先の言葉（金券系。利用者の決定 2026-11-21）。 */
var ACCOUNT_YIELD_TO_PURCHASE_WORDS_ = Object.freeze([
  '金券', 'ギフトカード', 'ギフト券', '商品券', 'QUOカード', 'クオカード'
]);
/** 仕入高のコード。 */
var ACCOUNT_PURCHASE_CODE_ = 712;

// (B) で勝つ言い方。発送代は入れない（「仕入れ（発送代含む）」を仕入高のままにする）。
var ACCOUNT_STRONG_PHRASES_ = Object.freeze([
  '高速代', '高速費', '高速料', '高速利用料', '高速道路', '有料道路', 'ETC代', 'ETC料', 'ETC利用',
  '駐車代', '駐車料', '駐車場', 'パーキング', 'タクシー', '電車代', '電車賃', '新幹線代', '新幹線料',
  '航空券', '交通費', '宿泊', 'ホテル代', 'ガソリン代', 'ガソリン料', '給油', '事務手数料', '出張費'
]);
// 仕入の言葉と一緒のときだけ使う言い方（仕様 1.5 §13.2）。
var ACCOUNT_PURCHASE_ONLY_PHRASES_ = Object.freeze(['出張費']);
// 直後が「文の終わり・代・料・費・利用・(・)・・・、・,・行キ・帰リ・往復」の
// ときだけ使う言い方（仕様 1.3 §11.3）。
var ACCOUNT_BOUNDED_PHRASES_ = Object.freeze([
  '駐車場', 'パーキング', 'タクシー', '宿泊', '給油', '高速道路', '有料道路'
]);
// 上の直後の条件に加えて、文脈の言葉との間に「タメ・為・際・時・行ク・行ツ・
// 向カ」があるときだけ使う言い方（仕様 1.3 §11.3）。
var ACCOUNT_CONNECTED_PHRASES_ = Object.freeze(['電車', '新幹線', 'ホテル', '高速']);
// (B) で負ける言葉。答えがこの言葉だけで決まっていたときだけ (B) を見る。
var ACCOUNT_CONTEXT_WORDS_ = Object.freeze([
  '仕入', '携帯', 'スマホ', '電話', '仕入レ', '携帯電話', 'スマートフォン'
]);
// (A) の弱い言葉。ほかに当たる言葉があれば譲る。
var ACCOUNT_WEAK_WORDS_ = Object.freeze([
  '大会参加', '大会に必要', '大会費', '大会エントリー', '大会の参加', '大会出場',
  '住民票', '印鑑証明', '印鑑登録証明', '戸籍', '納税証明', '課税証明', '所得証明',
  'オンラインサロン', 'オンランサロン', 'コワーキング', 'コーワーキング'
]);
// 弱い言葉も、この 3 つには譲らない（「住民票の発行手数料」「大会参加手数料」）。
var ACCOUNT_FEE_WORDS_ = Object.freeze(['手数料', '事務手数料', '年会費']);
// 仕入れの文脈の言葉と手数料だけなら譲らないサロン・コワーキングの言葉（仕様 1.5 §13.4）。
var ACCOUNT_KEEP_OVER_PURCHASE_WORDS_ = Object.freeze([
  'オンラインサロン', 'オンランサロン', 'コワーキング', 'コーワーキング'
]);
// 役所の証明書の言葉（仕様 1.3 §11.4 の 4）。
var ACCOUNT_CERTIFICATE_WORDS_ = Object.freeze([
  '住民票', '印鑑証明', '印鑑登録証明', '戸籍', '納税証明', '課税証明', '所得証明'
]);

var ACCOUNT_SEED_WORDS_ = Object.freeze([
  // 共通・優先なし（88 行）
  {word: '仕入', code: 712, category: '共通', priority: false},
  {word: '仕入代', code: 712, category: '共通', priority: false},
  {word: '商品代', code: 712, category: '共通', priority: false},
  {word: '材料費', code: 712, category: '共通', priority: false},
  {word: '高速', code: 842, category: '共通', priority: false},
  {word: 'ETC', code: 842, category: '共通', priority: false},
  {word: '有料道路', code: 842, category: '共通', priority: false},
  {word: '駐車', code: 842, category: '共通', priority: false},
  {word: 'パーキング', code: 842, category: '共通', priority: false},
  {word: 'タクシー', code: 842, category: '共通', priority: false},
  {word: '電車', code: 842, category: '共通', priority: false},
  {word: '交通費', code: 842, category: '共通', priority: false},
  {word: '新幹線', code: 842, category: '共通', priority: false},
  {word: '航空券', code: 842, category: '共通', priority: false},
  {word: '宿泊', code: 842, category: '共通', priority: false},
  {word: 'ホテル', code: 842, category: '共通', priority: false},
  {word: '出張', code: 842, category: '共通', priority: false},
  {word: 'スマホ', code: 843, category: '共通', priority: false},
  {word: '携帯', code: 843, category: '共通', priority: false},
  {word: '電話', code: 843, category: '共通', priority: false},
  {word: 'ネット代', code: 843, category: '共通', priority: false},
  {word: 'インターネット', code: 843, category: '共通', priority: false},
  {word: 'プロバイダ', code: 843, category: '共通', priority: false},
  {word: 'WIFI', code: 843, category: '共通', priority: false},
  {word: 'WI-FI', code: 843, category: '共通', priority: false},
  {word: '通信費', code: 843, category: '共通', priority: false},
  {word: 'ツール代', code: 843, category: '共通', priority: false},
  {word: '送料', code: 854, category: '共通', priority: false},
  {word: '配送', code: 854, category: '共通', priority: false},
  {word: '荷造', code: 854, category: '共通', priority: false},
  {word: '宅配', code: 854, category: '共通', priority: false},
  {word: '接待', code: 844, category: '共通', priority: false},
  {word: '交際費', code: 844, category: '共通', priority: false},
  {word: '会食', code: 844, category: '共通', priority: false},
  {word: '手土産', code: 844, category: '共通', priority: false},
  {word: 'お中元', code: 844, category: '共通', priority: false},
  {word: 'お歳暮', code: 844, category: '共通', priority: false},
  {word: '打ち合わせ', code: 865, category: '共通', priority: false},
  {word: '打合せ', code: 865, category: '共通', priority: false},
  {word: '会議', code: 865, category: '共通', priority: false},
  {word: '消耗品', code: 852, category: '共通', priority: false},
  {word: '備品', code: 852, category: '共通', priority: false},
  {word: '資材代', code: 852, category: '共通', priority: false},
  {word: '文房具', code: 856, category: '共通', priority: false},
  {word: '事務用品', code: 856, category: '共通', priority: false},
  {word: '手数料', code: 858, category: '共通', priority: false},
  {word: '書籍', code: 861, category: '共通', priority: false},
  {word: '雑誌', code: 861, category: '共通', priority: false},
  {word: '新聞', code: 861, category: '共通', priority: false},
  {word: '広告', code: 857, category: '共通', priority: false},
  {word: '宣伝', code: 857, category: '共通', priority: false},
  {word: '電気代', code: 849, category: '共通', priority: false},
  {word: 'ガス代', code: 849, category: '共通', priority: false},
  {word: '水道代', code: 849, category: '共通', priority: false},
  {word: '光熱費', code: 849, category: '共通', priority: false},
  {word: '家賃', code: 866, category: '共通', priority: false},
  {word: '印紙', code: 853, category: '共通', priority: false},
  {word: 'セミナー', code: 864, category: '共通', priority: false},
  {word: '研修', code: 864, category: '共通', priority: false},
  {word: 'コンサル代', code: 864, category: '共通', priority: false},
  {word: '修理', code: 848, category: '共通', priority: false},
  {word: '利息', code: 921, category: '共通', priority: false},
  {word: '年会費', code: 859, category: '共通', priority: false},
  {word: 'ガソリン', code: 851, category: '共通', priority: false},
  {word: '燃料', code: 851, category: '共通', priority: false},
  {word: '給油', code: 851, category: '共通', priority: false},
  {word: '梱包', code: 852, category: '共通', priority: false},
  {word: '事務手数料', code: 869, category: '共通', priority: false},
  {word: '大会参加', code: 869, category: '共通', priority: false},
  {word: '大会に必要', code: 869, category: '共通', priority: false},
  {word: '大会費', code: 869, category: '共通', priority: false},
  {word: '大会エントリー', code: 869, category: '共通', priority: false},
  {word: '大会の参加', code: 869, category: '共通', priority: false},
  {word: '大会出場', code: 869, category: '共通', priority: false},
  {word: 'オンラインサロン', code: 864, category: '共通', priority: false},
  {word: 'オンランサロン', code: 864, category: '共通', priority: false},
  {word: 'コワーキング', code: 846, category: '共通', priority: false},
  {word: 'コーワーキング', code: 846, category: '共通', priority: false},
  {word: '発送代', code: 854, category: '共通', priority: false},
  {word: '発送費', code: 854, category: '共通', priority: false},
  {word: '発送料', code: 854, category: '共通', priority: false},
  {word: '住民票', code: 853, category: '共通', priority: false},
  {word: '印鑑証明', code: 853, category: '共通', priority: false},
  {word: '印鑑登録証明', code: 853, category: '共通', priority: false},
  {word: '戸籍', code: 853, category: '共通', priority: false},
  {word: '納税証明', code: 853, category: '共通', priority: false},
  {word: '課税証明', code: 853, category: '共通', priority: false},
  {word: '所得証明', code: 853, category: '共通', priority: false},
  // 個人だけ・優先（16 行）
  {word: '私用', code: 294, category: '個人だけ', priority: true},
  {word: '私的', code: 294, category: '個人だけ', priority: true},
  {word: 'プライベート', code: 294, category: '個人だけ', priority: true},
  {word: '家事', code: 294, category: '個人だけ', priority: true},
  {word: '税金支払い', code: 294, category: '個人だけ', priority: true},
  {word: '市民税', code: 294, category: '個人だけ', priority: true},
  {word: '県民税', code: 294, category: '個人だけ', priority: true},
  {word: '住民税', code: 294, category: '個人だけ', priority: true},
  {word: '所得税', code: 294, category: '個人だけ', priority: true},
  {word: '投資信託', code: 294, category: '個人だけ', priority: true},
  {word: '金券', code: 294, category: '個人だけ', priority: true},
  {word: 'ギフトカード', code: 294, category: '個人だけ', priority: true},
  {word: 'ギフト券', code: 294, category: '個人だけ', priority: true},
  {word: '商品券', code: 294, category: '個人だけ', priority: true},
  {word: 'QUOカード', code: 294, category: '個人だけ', priority: true},
  {word: 'クオカード', code: 294, category: '個人だけ', priority: true},
  // 法人だけ・優先（16 行）
  {word: '私用', code: 362, category: '法人だけ', priority: true},
  {word: '私的', code: 362, category: '法人だけ', priority: true},
  {word: 'プライベート', code: 362, category: '法人だけ', priority: true},
  {word: '家事', code: 362, category: '法人だけ', priority: true},
  {word: '税金支払い', code: 362, category: '法人だけ', priority: true},
  {word: '市民税', code: 362, category: '法人だけ', priority: true},
  {word: '県民税', code: 362, category: '法人だけ', priority: true},
  {word: '住民税', code: 362, category: '法人だけ', priority: true},
  {word: '所得税', code: 362, category: '法人だけ', priority: true},
  {word: '投資信託', code: 362, category: '法人だけ', priority: true},
  {word: '金券', code: 362, category: '法人だけ', priority: true},
  {word: 'ギフトカード', code: 362, category: '法人だけ', priority: true},
  {word: 'ギフト券', code: 362, category: '法人だけ', priority: true},
  {word: '商品券', code: 362, category: '法人だけ', priority: true},
  {word: 'QUOカード', code: 362, category: '法人だけ', priority: true},
  {word: 'クオカード', code: 362, category: '法人だけ', priority: true}
]);
