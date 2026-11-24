/** i18n runtime (TEC-10): bn/en first. Text on the wire is JSONB `{ en, bn }`. */
export type Locale = 'en' | 'bn';
export type I18nText = { en?: string; bn?: string };

const DICTIONARY = {
  'common.retry': { en: 'Try again', bn: 'আবার চেষ্টা করুন' },
  'common.loading': { en: 'Loading…', bn: 'লোড হচ্ছে…' },
  'common.offline': { en: 'Offline — changes are queued', bn: 'অফলাইন — পরিবর্তন সংরক্ষিত' },
  'common.pending': { en: 'waiting to sync', bn: 'সিঙ্কের অপেক্ষায়' },
  'common.empty': { en: 'Nothing here yet', bn: 'এখনো কিছু নেই' },
  'menu.add': { en: 'Add', bn: 'যোগ করুন' },
  'menu.soldout': { en: 'Sold out', bn: 'শেষ' },
  'cart.title': { en: 'Your order', bn: 'আপনার অর্ডার' },
  'cart.place': { en: 'Place order', bn: 'অর্ডার দিন' },
  'cart.subtotal': { en: 'Subtotal', bn: 'সাবটোটাল' },
  'cart.tax': { en: 'Tax', bn: 'কর' },
  'cart.service': { en: 'Service charge', bn: 'সার্ভিস চার্জ' },
  'cart.total': { en: 'Total', bn: 'মোট' },
  'order.placed': { en: 'Order placed', bn: 'অর্ডার হয়েছে' },
  'order.timeline': { en: 'Progress', bn: 'অগ্রগতি' },
  'kds.bump': { en: 'Bump', bn: 'নিষ্পন্ন' },
  'kds.bumped': { en: 'Ready', bn: 'প্রস্তুত' },
  'kds.empty': { en: 'No tickets on the line', bn: 'লাইনে কোনো টিকেট নেই' },
  'staff.floor': { en: 'Floor', bn: 'ফ্লোর' },
  'staff.login': { en: 'Sign in', bn: 'প্রবেশ করুন' },
  'staff.email': { en: 'Email', bn: 'ইমেইল' },
  'staff.password': { en: 'Password', bn: 'পাসওয়ার্ড' },
  'admin.branches': { en: 'Branches', bn: 'শাখা' },
  'admin.menu': { en: 'Menu', bn: 'মেনু' },
  'admin.publish': { en: 'Publish menu', bn: 'মেনু প্রকাশ' },
} as const;

export type TranslationKey = keyof typeof DICTIONARY;

export function t(locale: Locale, key: TranslationKey): string {
  return DICTIONARY[key][locale] ?? DICTIONARY[key].en;
}

export function pickI18n(value: I18nText | null | undefined, locale: Locale): string {
  if (!value) return '';
  return value[locale] ?? value.en ?? '';
}

/** TEC-10: locale direction. bn/en are LTR; the hook is here for RTL locales. */
export function directionFor(locale: string): 'ltr' | 'rtl' {
  return ['ar', 'he', 'fa', 'ur'].includes(locale.toLowerCase()) ? 'rtl' : 'ltr';
}
