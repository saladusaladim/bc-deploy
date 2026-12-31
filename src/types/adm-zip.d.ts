// adm-zip 0.5.x ships without type definitions, and the published @types package is an empty stub.
declare module 'adm-zip' {
  export interface ZipEntry {
    entryName: string;
    isDirectory: boolean;
    getData(): Buffer;
  }

  export default class AdmZip {
    constructor(fileName?: string);
    getEntries(): ZipEntry[];
  }
}
