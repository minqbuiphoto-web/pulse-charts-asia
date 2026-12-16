export type Segment={start:number;end:number;mud:number;edge:number;air:number;cuts:number;deEss:number;reference?:number};
export type Master={input:AudioBuffer;output:AudioBuffer;blob:Blob;before:number;after:number;peak:number;width?:number;sections:Segment[]};
export function remasterFile(file:File,options:Record<string,number|boolean|string>):Promise<Master>;
export function compareMatch(file:File,blob:Blob):Promise<Master>;
