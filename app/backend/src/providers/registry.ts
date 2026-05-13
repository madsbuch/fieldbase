/**
 * Adapter registry. Adapters self-register at import time so the wiring stays
 * declarative — index.ts imports each adapter module for its side effect.
 */
import type { ProviderAdapter, ProviderKind, ProviderKindMeta } from "./types.ts";

const adapters = new Map<ProviderKind, ProviderAdapter>();

export function registerProvider(adapter: ProviderAdapter): void {
  if (adapters.has(adapter.meta.kind)) {
    throw new Error(`Provider kind already registered: ${adapter.meta.kind}`);
  }
  adapters.set(adapter.meta.kind, adapter);
}

export function getProvider(kind: ProviderKind): ProviderAdapter {
  const a = adapters.get(kind);
  if (a === undefined) throw new Error(`Unknown provider kind: ${kind}`);
  return a;
}

export function tryGetProvider(kind: ProviderKind): ProviderAdapter | null {
  return adapters.get(kind) ?? null;
}

export function listProviderKinds(): ProviderKindMeta[] {
  return Array.from(adapters.values()).map((a) => a.meta);
}
