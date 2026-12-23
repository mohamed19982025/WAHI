const DEFAULT_SECURITY_SETTINGS = Object.freeze({
  startupPin: '3',
  adminPin: '119627',
  cashDrawerPin: '6900470'
});

const SECURITY_PASSWORD_FIELDS = Object.freeze([
  {
    key: 'startupPin',
    title: 'كلمة سر فتح النظام (الدخول)',
    description: 'تُطلب عند تشغيل البرنامج للدخول إلى شاشة الكاشير.'
  },
  {
    key: 'adminPin',
    title: 'كلمة سر الإدارة',
    description: 'تُطلب لفتح إدارة الوردية والأرشيف والإعدادات وإجراءات المدير.'
  },
  {
    key: 'cashDrawerPin',
    title: 'كلمة سر درج الكاش وإجمالي المبيعات',
    description: 'تُطلب في كشف الكاشير لعرض إجمالي المبيعات ومبلغ درج الكاش.'
  }
]);

function normalizePassword(value) {
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const easternDigits = '۰۱۲۳۴۵۶۷۸۹';
  return String(value ?? '')
    .trim()
    .replace(/[٠-٩]/g, digit => String(arabicDigits.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String(easternDigits.indexOf(digit)));
}

function isValidPasswordValue(value) {
  return /^\d{1,10}$/.test(normalizePassword(value));
}

function sanitizeSecuritySettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const result = {};
  for (const key of Object.keys(DEFAULT_SECURITY_SETTINGS)) {
    const normalized = normalizePassword(source[key]);
    result[key] = isValidPasswordValue(normalized)
      ? normalized
      : DEFAULT_SECURITY_SETTINGS[key];
  }
  return result;
}

module.exports = {
  DEFAULT_SECURITY_SETTINGS,
  SECURITY_PASSWORD_FIELDS,
  normalizePassword,
  isValidPasswordValue,
  sanitizeSecuritySettings
};
