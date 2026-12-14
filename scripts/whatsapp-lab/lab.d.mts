export interface Lab {
 run: string; database: string; roles: Record<"owner"|"runtime"|"receiver"|"dispatcher"|"harness",string>;
 connections: Record<"owner"|"runtime"|"receiver"|"dispatcher"|"harness",string>; env: Record<string,string>; drop():Promise<void>;
}
export function createLab(adminUrl:string):Promise<Lab>;
