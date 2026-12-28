/**
 * Minimal Modbus TCP client for the iPotisEdge communication dongle.
 *
 * Two things matter for this device and they are the reason this is not a
 * generic library:
 *
 *  1. The dongle serves exactly ONE Modbus TCP client at a time.  While we hold
 *     a connection it stops talking to the cloud, which means the vendor app
 *     stops updating.  Every read therefore opens a socket, does the minimum
 *     number of requests and closes again.  Never keep a connection open.
 *
 *  2. Only function code 3 (read holding registers) works.  FC4 (read input
 *     registers) is not implemented by the dongle - it never answers and just
 *     hangs the socket.
 *
 * The dongle rejects the whole request if ANY address in the range is invalid,
 * so reads are coalesced into runs of consecutive addresses.
 */
import net from 'node:net';

export const FC_HOLDING = 3;
export const FC_WRITE_SINGLE = 6;
export const FC_WRITE_MULTIPLE = 16;

/**
 * How many requests may be spent splitting up a rejected range before we give
 * up on the rest of it.  Without this, a whole table disappearing would cost one
 * request per register.
 */
const BISECT_BUDGET = 8;

export class ModbusException extends Error {
  constructor(
    readonly code: number,
    readonly address?: number,
  ) {
    super(
      `Modbus exception ${code}${
        address === undefined ? '' : ` at address 0x${address.toString(16)}`
      }`,
    );
  }
}

export class ModbusTimeout extends Error {
  constructor(message = 'Modbus request timed out') {
    super(message);
  }
}

/** Signed 16 bit helpers - the dongle uses two's complement for powers. */
export function toSigned16(value: number): number {
  return value >= 0x8000 ? value - 0x10000 : value;
}

/**
 * Signed 32 bit helper, for the registers that are pairs of 16 bit words.
 *
 * The inverter's own L1 power (`0x1003`/`0x1004`) is a signed 32 bit value in
 * tenths of a watt, and it reads 0xFFFF/E333 (-7373, i.e. -737.3 W) while
 * power is flowing in.
 */
export function toSigned32(value: number): number {
  const unsigned = value >>> 0;
  return unsigned >= 0x80000000 ? unsigned - 0x100000000 : unsigned;
}

/**
 * Group a list of addresses into the smallest set of consecutive ranges.
 * `maxGap` merges ranges that are close together, trading a few extra
 * registers for fewer requests.
 */
export function coalesce(addresses: number[], maxGap = 8): Array<[number, number]> {
  const sorted = [...new Set(addresses)].sort((a, b) => a - b);
  const ranges: Array<[number, number]> = [];
  for (const address of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && address - last[1] <= maxGap) {
      last[1] = address;
    } else {
      ranges.push([address, address]);
    }
  }
  return ranges;
}

interface RawResponse {
  unitId: number;
  functionCode: number;
  payload: Buffer;
}

/** Send one Modbus request on an already connected socket. */
function request(
  socket: net.Socket,
  unitId: number,
  functionCode: number,
  address: number,
  count: number,
  timeoutMs: number,
): Promise<RawResponse> {
  const pdu = Buffer.alloc(5);
  pdu.writeUInt8(functionCode, 0);
  pdu.writeUInt16BE(address, 1);
  pdu.writeUInt16BE(count, 3);
  return requestRaw(socket, unitId, pdu, timeoutMs);
}

/** Send a Modbus request with a PDU of our own making. */
function requestRaw(
  socket: net.Socket,
  unitId: number,
  pdu: Buffer,
  timeoutMs: number,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    // MBAP: transaction id, protocol id, length (unit id + PDU), unit id
    const mbap = Buffer.alloc(7);
    mbap.writeUInt16BE(0, 0);
    mbap.writeUInt16BE(0, 2);
    mbap.writeUInt16BE(pdu.length + 1, 4);
    mbap.writeUInt8(unitId, 6);

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(new ModbusTimeout());
    }, timeoutMs);

    // A Modbus TCP response is a MBAP header followed by a PDU, and the header
    // carries the total length.  TCP gives no guarantee that one 'data' event
    // contains one whole frame - it can be split across several, or several
    // frames can arrive together - so accumulate and parse the length.
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      if (settled) return;
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 7) {
        const length = buffer.readUInt16BE(4);
        const total = 6 + length; // MBAP header (6) + unit id + PDU
        if (buffer.length < total) return; // wait for the rest
        const frame = buffer.subarray(0, total);
        buffer = buffer.subarray(total);
        const body = frame.subarray(7); // skip the MBAP header and the unit id
        settled = true;
        cleanup();
        resolve({
          unitId: frame.readUInt8(6),
          functionCode: body.readUInt8(0),
          payload: body.subarray(1),
        });
        return;
      }
    };

    const onError = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ModbusTimeout('connection closed before a reply arrived'));
    };

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
    socket.write(Buffer.concat([mbap, pdu]));
  });
}

export interface ModbusOptions {
  host: string;
  port?: number;
  unitId?: number;
  timeoutMs?: number;
  maxCount?: number;
  /** how far apart two addresses may be and still share one request */
  maxGap?: number;
  /** how many times to retry a refused connection */
  connectRetries?: number;
  /** how long to wait for a write to be passed on to the inverter */
  writeTimeoutMs?: number;
  /** how long a TCP connect attempt may take before it is abandoned */
  connectTimeoutMs?: number;
  /** base delay between connection retries */
  connectRetryDelayMs?: number;
}

/**
 * A table that the dongle will only answer from its base address.
 *
 * The 0x1600 meter table is the important one: a request for `0x162F` on its own
 * comes back as "illegal data address", and so does a request for `0x1620` with
 * any count - but a request for `0x1600` returns the whole table (the dongle
 * always answers with the complete table, whatever count was asked for).
 *
 * The registers we want out of such a table are therefore read as part of one
 * request at the base address, and are never requested individually.
 */
export interface TableRead {
  /** the address the request has to start at */
  base: number;
  /** the addresses we want out of this table */
  addresses: number[];
}

/**
 * Reads registers from the dongle, one short-lived connection per call.
 */
export class ModbusClient {
  private readonly host: string;
  private readonly port: number;
  private readonly unitId: number;
  private readonly timeoutMs: number;
  private readonly maxCount: number;
  private readonly maxGap: number;
  private readonly connectRetries: number;
  private readonly connectRetryDelayMs: number;
  private readonly writeTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  /**
   * The dongle serves one Modbus TCP client at a time.  Polls and commands
   * share this client instance, so every operation runs one after the other:
   * issuing a read and a write on two sockets at once makes the dongle refuse
   * or drop one of them.
   */
  private operationTail: Promise<void> = Promise.resolve();

  constructor(options: ModbusOptions) {
    this.host = options.host;
    this.port = options.port ?? 502;
    this.unitId = options.unitId ?? 1;
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.maxCount = options.maxCount ?? 100;
    this.maxGap = options.maxGap ?? 20;
    this.connectRetries = options.connectRetries ?? 6;
    this.connectRetryDelayMs = options.connectRetryDelayMs ?? 2000;
    // a write is passed on to the inverter over RS485, which can take a while
    this.writeTimeoutMs = options.writeTimeoutMs ?? 20000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5000;
  }

  /** Run one Modbus operation at a time, in the order they were requested. */
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationTail;
    let release!: () => void;
    this.operationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous.then(async () => {
      try {
        return await operation();
      } finally {
        release();
      }
    });
  }

  /**
   * Read a list of addresses, returning a map of address -> raw value.
   *
   * ONE connection is used for the whole read and closed again immediately
   * afterwards.  The dongle refuses new connections for a second or two after a
   * client disconnects, so opening a connection per request would make a poll
   * take tens of seconds and hold the dongle (and the vendor app) hostage.
   *
   * `deadline` is an absolute time after which no further requests are made.  It
   * matters because the dongle fetches uncached values live from the inverter over
   * RS485, and if the inverter is slow to answer that request can block for
   * seconds - during which the dongle is not talking to the cloud and its WiFi
   * link is busy.  Bounding the poll keeps the dongle responsive.
   *
   * `tables` lists the registers that can only be reached through a table's
   * base address; they are read first and are then excluded from the ordinary
   * per-address reads, so a request that the dongle would reject is never sent.
   */
  async read(
    addresses: number[],
    deadline?: number,
    tables: TableRead[] = [],
    ranges: Array<[number, number]> = [],
  ): Promise<Map<number, number>> {
    return this.serialize(() => this.readNow(addresses, deadline, tables, ranges));
  }

  private async readNow(
    addresses: number[],
    deadline?: number,
    tables: TableRead[] = [],
    ranges: Array<[number, number]> = [],
  ): Promise<Map<number, number>> {
    const result = new Map<number, number>();
    if (addresses.length === 0 && tables.length === 0) return result;

    const socket = await this.connectWithRetry();
    try {
      // Tables first: one request at the base address brings back the whole
      // table, however many registers were asked for.
      const handled = new Set<number>();
      for (const table of tables) {
        for (const address of table.addresses) handled.add(address);
        if (deadline !== undefined && Date.now() > deadline) {
          throw new ModbusTimeout('poll deadline exceeded');
        }
        try {
          const values = await this.readRange(socket, table.base, 1);
          for (let i = 0; i < values.length; i++) {
            result.set(table.base + i, values[i]);
          }
        } catch (error) {
          if (!(error instanceof ModbusException)) throw error;
          // The table is not on the bus right now.  Its registers simply stay
          // missing; the entities that depend on them report "unavailable".
        }
      }

      // Ranges that have to be read exactly as they are, because the dongle
      // rejects a request that has an invalid address in it and these blocks
      // have gaps in them.
      for (const [start, count] of ranges) {
        if (deadline !== undefined && Date.now() > deadline) {
          throw new ModbusTimeout('poll deadline exceeded');
        }
        try {
          const values = await this.readRange(socket, start, count);
          for (let i = 0; i < values.length; i++) {
            result.set(start + i, values[i]);
          }
        } catch (error) {
          if (!(error instanceof ModbusException)) throw error;
        }
      }

      const rest = addresses.filter(
        (address) => !handled.has(address) && !ranges.some(
          ([start, count]) => address >= start && address < start + count,
        ),
      );
      for (const [start, end] of coalesce(rest, this.maxGap)) {
        let offset = start;
        while (offset <= end) {
          const count = Math.min(this.maxCount, end - offset + 1);
          if (deadline !== undefined && Date.now() > deadline) {
            throw new ModbusTimeout('poll deadline exceeded');
          }
          try {
            const values = await this.readRange(socket, offset, count);
            for (let i = 0; i < values.length; i++) {
              result.set(offset + i, values[i]);
            }
            offset += count;
          } catch (error) {
            if (!(error instanceof ModbusException)) throw error;
            // The dongle rejects the WHOLE request if any address in it is
            // invalid, and the register map is dynamic - a table can appear or
            // disappear between polls.  Bisect the range rather than probing
            // every address in it: one bad register in a 20-register block would
            // otherwise cost 20 requests instead of 2.
            offset = await this.readRangeBisected(
              socket,
              offset,
              count,
              result,
              BISECT_BUDGET,
            );
          }
        }
      }
    } finally {
      socket.destroy();
    }
    return result;
  }

  /**
   * Read a range that the dongle rejected, by bisecting it.
   *
   * A rejected range means at least one address in it is invalid.  Splitting in
   * half finds the valid half in one request and the invalid one in another,
   * instead of paying one request per address.
   */
  private async readRangeBisected(
    socket: net.Socket,
    start: number,
    count: number,
    result: Map<number, number>,
    budget: number,
  ): Promise<number> {
    if (count === 1) return start + 1; // this single address is invalid
    if (budget <= 0) {
      // give up on the rest of this range rather than spending the whole poll
      // finding out that a whole table has gone away
      return start + count;
    }
    const half = Math.floor(count / 2);
    for (const [from, length] of [
      [start, half],
      [start + half, count - half],
    ]) {
      try {
        const values = await this.readRange(socket, from, length);
        for (let i = 0; i < values.length; i++) {
          result.set(from + i, values[i]);
        }
        budget--;
      } catch (error) {
        if (!(error instanceof ModbusException)) throw error;
        await this.readRangeBisected(socket, from, length, result, budget - 1);
      }
    }
    return start + count;
  }

  /**
   * Write one register.
   *
   * Function code 6 (write single register) is the only way to set the
   * inverter's work mode, and the dongle passes it on to the inverter over
   * RS485 - which can take a while, so the timeout is generous.
   */
  async write(address: number, value: number): Promise<void> {
    return this.serialize(() => this.writeNow(address, value));
  }

  private async writeNow(address: number, value: number): Promise<void> {
    const socket = await this.connectWithRetry();
    try {
      const body = await request(
        socket,
        this.unitId,
        FC_WRITE_SINGLE,
        address,
        value,
        this.writeTimeoutMs,
      );
      if (body.functionCode & 0x80) {
        throw new ModbusException(body.payload.readUInt8(0), address);
      }
    } finally {
      socket.destroy();
    }
  }

  /**
   * Write several consecutive registers.
   *
   * Function code 16 (write multiple registers).
   */
  async writeMany(address: number, values: number[]): Promise<void> {
    if (values.length === 0) return;
    return this.serialize(() => this.writeManyNow(address, values));
  }

  private async writeManyNow(address: number, values: number[]): Promise<void> {
    const socket = await this.connectWithRetry();
    try {
      const data = Buffer.alloc(values.length * 2);
      values.forEach((value, index) => data.writeUInt16BE(value & 0xffff, index * 2));
      const pdu = Buffer.concat([
        Buffer.from([
          FC_WRITE_MULTIPLE,
          (address >> 8) & 0xff,
          address & 0xff,
          (values.length >> 8) & 0xff,
          values.length & 0xff,
          data.length & 0xff,
        ]),
        data,
      ]);
      const body = await requestRaw(
        socket,
        this.unitId,
        pdu,
        this.writeTimeoutMs,
      );
      if (body.functionCode & 0x80) {
        throw new ModbusException(body.payload.readUInt8(0), address);
      }
    } finally {
      socket.destroy();
    }
  }

  /**
   * Read one contiguous range of registers over an open socket.
   */
  private async readRange(
    socket: net.Socket,
    address: number,
    count: number,
  ): Promise<number[]> {
    const response = await request(
      socket,
      this.unitId,
      FC_HOLDING,
      address,
      count,
      this.timeoutMs,
    );
    if (response.functionCode & 0x80) {
      throw new ModbusException(response.payload.readUInt8(0), address);
    }
    const byteCount = response.payload.readUInt8(0);
    const values: number[] = [];
    for (let i = 0; i < byteCount / 2; i++) {
      values.push(response.payload.readUInt16BE(1 + i * 2));
    }
    return values;
  }

  /**
   * The dongle refuses new connections while it is busy (it is polling the
   * inverter over RS485, or recovering from the previous client).  It typically
   * frees up within a few seconds, so retry with a short backoff rather than
   * treating the refusal as fatal.
   */
  private async connectWithRetry(): Promise<net.Socket> {
    let lastError: unknown;
    for (let attempt = 0; attempt < this.connectRetries; attempt++) {
      try {
        return await this.connect();
      } catch (error) {
        lastError = error;
        await new Promise((resolve) =>
          setTimeout(resolve, this.connectRetryDelayMs * (attempt + 1)),
        );
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('could not connect to the dongle');
  }

  private connect(): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      socket.setNoDelay(true);
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          // do not leak the socket on a failed connection attempt
          socket.destroy();
          reject(error);
        } else {
          resolve(socket);
        }
      };
      const timer = setTimeout(
        () => finish(new ModbusTimeout('connection timed out')),
        this.connectTimeoutMs,
      );
      socket.once('connect', () => finish());
      socket.once('error', (error) => finish(error));
      socket.connect(this.port, this.host);
    });
  }
}
