/**
 * ESC/POS ticket formatting (OPS-09/TEC-04). Deliberately small and
 * transport-free so the byte layout is unit-testable without a printer.
 */
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export interface KotLine {
  name: string;
  qty: number;
  station: string;
  notes?: string | null;
  allergyCallout?: string | null;
}

export interface KotTicket {
  kind: 'new' | 'add' | 'reprint';
  orderNo: string;
  tableLabel: string | null;
  channel: string;
  placedAt: string;
  items: KotLine[];
  allergyFlags: string[];
}

function text(value: string): Buffer {
  return Buffer.from(`${value.replace(/\r?\n/g, ' ')}\n`, 'utf8');
}

function command(...bytes: number[]): Buffer {
  return Buffer.from(bytes);
}

function line(value = ''): Buffer {
  return text(value);
}

function wrap(value: string, width = 42): string[] {
  if (value.length <= width) return [value];
  const words = value.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (current.length === 0) {
      current = word;
    } else if (`${current} ${word}`.length <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function buildKotTicket(ticket: KotTicket): Buffer {
  const parts: Buffer[] = [
    command(ESC, 0x40), // initialize
    command(ESC, 0x61, 0x01), // center
    command(ESC, 0x45, 0x01), // bold on
    line(ticket.kind === 'new' ? 'NEW ORDER' : ticket.kind === 'add' ? 'ADD TO ORDER' : 'REPRINT'),
    command(ESC, 0x45, 0x00),
    line(ticket.orderNo),
    line(ticket.tableLabel ? `Table ${ticket.tableLabel}` : 'Takeaway / counter'),
    line(`${ticket.channel.toUpperCase()}  ${ticket.placedAt}`),
    command(ESC, 0x61, 0x00),
    line('------------------------------------------'),
  ];

  if (ticket.allergyFlags.length > 0) {
    parts.push(
      command(ESC, 0x45, 0x01),
      line(`ALLERGY: ${ticket.allergyFlags.join(', ').toUpperCase()}`),
      command(ESC, 0x45, 0x00),
    );
  }

  for (const item of ticket.items) {
    parts.push(command(ESC, 0x45, 0x01), line(`${item.qty}x ${item.name}`));
    parts.push(command(ESC, 0x45, 0x00), line(`   station: ${item.station}`));
    if (item.allergyCallout) parts.push(line(`   !! ${item.allergyCallout}`));
    if (item.notes) {
      for (const wrapped of wrap(`   note: ${item.notes}`)) parts.push(line(wrapped));
    }
  }

  parts.push(
    line('------------------------------------------'),
    command(ESC, 0x64, 0x03), // feed 3 lines
    command(GS, 0x56, 0x00), // cut
    Buffer.from([LF]),
  );
  return Buffer.concat(parts);
}

export function formatQuantity(value: string): string {
  return value.replace(/^\+/, '');
}
