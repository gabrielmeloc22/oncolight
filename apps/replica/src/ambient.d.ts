// Minimal ambient declaration for node:crypto's webcrypto export, to avoid needing @types/node for one import.
declare module "node:crypto" {
  const webcrypto: Crypto;

  export { webcrypto };
}
