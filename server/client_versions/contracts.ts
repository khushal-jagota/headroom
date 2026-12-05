/** Version identity is diagnostic data, never an authentication credential. */
export const CLIENT_IDENTITY_HEADER = 'X-Panels-Client';
export type {
  ClientKind,
  ClientIdentity,
  ClientCompatibility,
  ReleaseParts,
  ClientVersionMeta,
} from './view_contracts.d.ts';
