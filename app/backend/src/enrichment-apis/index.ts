/**
 * Surface exposed to user-authored enrichment scripts running inside the
 * QuickJS sandbox. The script's `instance` global is built from these
 * functions; new APIs added here become available to all rules.
 */
import { geocode, type GeocodeResult } from "./geocode.ts";

export interface ProposePayload {
  readonly updates: ReadonlyArray<{
    readonly fieldName: string;
    readonly old?: string | number;
    readonly new: string | number;
  }>;
}

export interface InstanceAPIs {
  readonly getRow: () => Record<string, unknown>;
  readonly propose: (payload: ProposePayload) => Promise<{ crId: number }>;
  readonly geocode: (address: string) => Promise<GeocodeResult | null>;
  readonly log: (message: string) => void;
}

export function buildInstanceAPIs(
  row: Record<string, unknown>,
  _table: string,
  _rowId: number,
  onPropose: (
    fields: ReadonlyArray<{ fieldName: string; old?: string | number; new: string | number }>
  ) => Promise<{ crId: number }>,
  onLog: (message: string) => void
): InstanceAPIs {
  return {
    getRow: () => row,
    propose: (payload) => onPropose(payload.updates),
    geocode,
    log: onLog,
  };
}

export function listAvailableAPIs(): string[] {
  return ["getRow", "propose", "geocode", "log"];
}
