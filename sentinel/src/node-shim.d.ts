declare const __dirname: string

declare const process: {
  version: string
  argv: string[]
  stdout: { write(value: string): void }
  stderr: { write(value: string): void }
  exit(code: number): never
}

declare function require(name: string): any

declare module "crypto" {
  export function createHash(algorithm: string): {
    update(value: string): { digest(encoding: "hex"): string }
  }
  export function randomBytes(size: number): { toString(encoding: "hex"): string }
}

declare module "fs" {
  export function existsSync(file: string): boolean
  export function readFileSync(file: string, encoding: "utf8"): string
  export function writeFileSync(file: string, data: string): void
  export function openSync(file: string, flags: string): number
  export function writeSync(fd: number, data: string): number
  export function fsyncSync(fd: number): void
  export function closeSync(fd: number): void
  export function mkdirSync(file: string, options: { recursive: boolean }): void
  export function renameSync(source: string, dest: string): void
  export function mkdtempSync(prefix: string): string
  export function readdirSync(file: string): string[]
  export function statSync(file: string): { isDirectory(): boolean; mtimeMs: number }
  export function lstatSync(file: string): { isSymbolicLink(): boolean; isDirectory(): boolean }
  export function realpathSync(file: string): string
  export function cpSync(source: string, dest: string, options: { recursive: boolean }): void
  export function rmSync(file: string, options: { recursive: boolean; force: boolean }): void
}

declare module "path" {
  export const sep: string
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function basename(file: string): string
  export function relative(from: string, to: string): string
  export function isAbsolute(file: string): boolean
  export function dirname(file: string): string
}

declare module "os" {
  export function tmpdir(): string
}
