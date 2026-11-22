import { describe, expect, it } from 'vitest';
import { parsePrinterEndpoints, RecordingPrinterTransport } from './printer.js';

describe('printer transport', () => {
  it('parses tcp endpoints and rejects invalid entries', () => {
    expect(parsePrinterEndpoints('tcp://192.168.1.50:9100,tcp://printer-2:9100')).toEqual([
      { host: '192.168.1.50', port: 9100, raw: 'tcp://192.168.1.50:9100' },
      { host: 'printer-2', port: 9100, raw: 'tcp://printer-2:9100' },
    ]);
    expect(parsePrinterEndpoints('')).toEqual([]);
    expect(() => parsePrinterEndpoints('192.168.1.50:9100')).toThrow();
  });

  it('records bytes without a network printer', async () => {
    const transport = new RecordingPrinterTransport();
    const target = { host: '127.0.0.1', port: 9100, raw: 'tcp://127.0.0.1:9100' };
    await transport.send(target, Buffer.from('ticket'));
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.bytes.toString()).toBe('ticket');
  });
});
