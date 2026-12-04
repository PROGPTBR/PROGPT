declare module 'zip-stream' {
  import { Transform, Readable } from 'node:stream';

  export default class ZipStream extends Transform {
    constructor(options: { forceZip64: boolean; zlib: { level: number } });
    entry(
      source: Buffer | Readable,
      options: { name: string; date: Date; store?: boolean },
      callback: (error?: Error | null) => void,
    ): void;
    finalize(): void;
  }
}
