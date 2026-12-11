/** POST routes that read JSON bodies without command or write admission. */
const BODY_READ_PATHS = new Set([
  '/api/measures/read',
  '/api/datasets/read',
  '/api/navigation/view/snapshot',
]);

export function is_body_read(method: string, path: string): boolean {
  return method === 'POST' && BODY_READ_PATHS.has(path);
}
