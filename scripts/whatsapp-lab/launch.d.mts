export function ownedListeners(root:{pid:number;start:string}):Promise<{pid:number;address:string;port:number;family:string}[]>;
export function launch(input?:Record<string,string|undefined>):Promise<{pid:number;env:Record<string,string|undefined>;stop():Promise<void>}>;
export function validateOwnedListeners(sockets:{address:string;port:number}[],host:string,port:number):boolean;
