import { createConnection } from 'node:net';

export interface PrinterTarget {
  host: string;
  port: number;
  raw: string;
}

export interface PrinterTransport {
  send(target: PrinterTarget, bytes: Buffer): Promise<void>;
}

/** Parse `tcp://host:9100,tcp://host2:9100` from PRINTER_ENDPOINTS. */
export function parsePrinterEndpoints(value: string): PrinterTarget[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((raw) => {
      const match = /^tcp:\/\/([^:/]+):(\d{1,5})$/.exec(raw);
      if (!match || !match[1] || !match[2]) {
        throw new Error(`invalid PRINTER_ENDPOINTS entry: ${raw}`);
      }
      const port = Number(match[2]);
      if (port < 1 || port > 65_535) throw new Error(`invalid printer port: ${raw}`);
      return { host: match[1], port, raw };
    });
}

/** Direct LAN/BT thermal printer socket (port 9100 by convention). */
export class TcpPrinterTransport implements PrinterTransport {
  constructor(private readonly timeoutMs = 2_000) {}

  send(target: PrinterTarget, bytes: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: target.host, port: target.port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`printer ${target.raw} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      socket.once('connect', () => {
        socket.write(bytes, (error) => {
          if (error) {
            clearTimeout(timer);
            socket.destroy();
            reject(error);
            return;
          }
          socket.end();
        });
      });
      socket.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      });
    });
  }
}

/** Test/dry-run transport: records bytes without a network printer. */
export class RecordingPrinterTransport implements PrinterTransport {
  readonly sent: Array<{ target: PrinterTarget; bytes: Buffer }> = [];

  send(target: PrinterTarget, bytes: Buffer): Promise<void> {
    this.sent.push({ target, bytes: Buffer.from(bytes) });
    return Promise.resolve();
  }
}
