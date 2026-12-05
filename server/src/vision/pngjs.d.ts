/** Minimal typings for pngjs 7.0.0 (the package ships none; the subset used by server/src/vision and its tests). */
declare module 'pngjs' {
  export interface PNGOptions { width?: number; height?: number; colorType?: number; inputHasAlpha?: boolean }
  export class PNG {
    constructor(options?: PNGOptions);
    width: number;
    height: number;
    /** RGBA, 4 bytes per pixel, row-major. */
    data: Buffer;
    static sync: {
      read(buffer: Buffer, options?: { skipRescale?: boolean }): PNG;
      write(png: PNG, options?: PNGOptions): Buffer;
    };
  }
}
