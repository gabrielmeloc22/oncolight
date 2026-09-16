import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { webcrypto } from "node:crypto";
import { cleanup } from "@testing-library/react";
import "fake-indexeddb/auto";
import { afterEach } from "vitest";

// jsdom lacks crypto.subtle; the vault depends on it.
if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}

// jsdom's Blob lacks arrayBuffer()/text() — the drafts store hashes blob content with arrayBuffer().
if (!("arrayBuffer" in globalThis.Blob.prototype)) {
  Object.defineProperty(globalThis, "Blob", { value: NodeBlob, configurable: true });
}

// Same gap for File (a Blob subclass) — userEvent.upload hands it to <input type="file">, and Photos hashes it via putBlob too.
if (!("arrayBuffer" in globalThis.File.prototype)) {
  Object.defineProperty(globalThis, "File", { value: NodeFile, configurable: true });
}

// jsdom lacks URL.createObjectURL/revokeObjectURL; Photos uses it to render a stored blob, never dereferenced here, only asserted on.
if (!("createObjectURL" in globalThis.URL)) {
  let counter = 0;
  Object.defineProperty(globalThis.URL, "createObjectURL", {
    value: () => `blob:mock-${++counter}`,
    configurable: true,
  });
  Object.defineProperty(globalThis.URL, "revokeObjectURL", {
    value: () => {},
    configurable: true,
  });
}

// Without test.globals, testing-library's auto-cleanup doesn't register — two render() calls per file would accumulate DOM.
afterEach(() => {
  cleanup();
});
