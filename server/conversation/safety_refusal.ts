/** This envelope travels over the existing command reply wire event. */
const MARKER = '\n[Headroom safety refusal] ';
const PREFIX = 'The safety check blocked ';
export interface SafetyRefusal {
  tool_call_id: string;
  tool_name: string;
  reason: string | null;
}
export function encode_safety_refusal(value: SafetyRefusal): string {
  const sentence = `${PREFIX}${value.tool_name}.${value.reason ? ` ${value.reason}` : ''}`;
  return sentence + MARKER + JSON.stringify(value);
}
export function parse_safety_refusal(text: string): SafetyRefusal | null {
  if (!text.startsWith(PREFIX)) return null;
  const marker = text.lastIndexOf(MARKER);
  if (marker < 0) return null;
  try {
    const value: unknown = JSON.parse(text.slice(marker + MARKER.length));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const fields = value as Record<string, unknown>;
    if (
      typeof fields.tool_call_id !== 'string' ||
      typeof fields.tool_name !== 'string' ||
      !(typeof fields.reason === 'string' || fields.reason === null)
    )
      return null;
    return {
      tool_call_id: fields.tool_call_id,
      tool_name: fields.tool_name,
      reason: fields.reason,
    };
  } catch {
    return null;
  }
}
