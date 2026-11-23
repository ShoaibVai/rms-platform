/** Money never touches a float (AGENTS §6): parse the decimal string, format the string. */

export function formatMoney(
  amount: string,
  options: { currency?: string; locale?: string } = {},
): string {
  const currency = options.currency ?? 'BDT';
  const locale = options.locale ?? 'en';
  const [whole = '0', fraction = '00'] = amount.split('.');
  const negative = whole.startsWith('-');
  const digits = (negative ? whole.slice(1) : whole).replace(/\D/g, '') || '0';

  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const minor = (fraction.replace(/\D/g, '') + '00').slice(0, 2);
  const body = `${grouped}.${minor}`;

  const symbols: Record<string, string> = { BDT: '৳', USD: '$', EUR: '€', INR: '₹', GBP: '£' };
  const symbol = symbols[currency.toUpperCase()];
  const rendered = `${negative ? '-' : ''}${symbol ? symbol : `${currency} `}${body}`;

  // TEC-10: Bengali UI uses Bengali numerals; the value itself is unchanged.
  if (locale === 'bn') {
    const bengali = '০১২৩৪৫৬৭৮৯';
    return rendered.replace(/[0-9]/g, (digit) => bengali[Number(digit)] ?? digit);
  }
  return rendered;
}

/** Sum decimal strings without floating point. */
export function addMoney(...amounts: string[]): string {
  let minor = 0;
  for (const amount of amounts) {
    const negative = amount.trim().startsWith('-');
    const [whole = '0', fraction = ''] = amount.replace('-', '').split('.');
    const digits = Number(`${whole}${(fraction + '00').slice(0, 2)}`.replace(/\D/g, '') || '0');
    minor += negative ? -digits : digits;
  }
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function multiplyMoney(amount: string, quantity: number): string {
  const sign = amount.startsWith('-') ? '-' : '';
  const [whole = '0', fraction = ''] = amount.replace('-', '').split('.');
  const minor = Number(`${whole}${(fraction + '00').slice(0, 2)}`.replace(/\D/g, '') || '0');
  const total = Math.round(minor * quantity);
  return `${sign}${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}`;
}
