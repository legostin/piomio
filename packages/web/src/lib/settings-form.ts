// The Settings form, the parts that only compute: what differs from what the hub holds.

/** Keys whose JSON differs between two settings objects. */
export function changedKeys(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/** Whether the form holds something the hub does not: a changed field, or a number still being typed (`nums`, as text). */
export function hasUnsaved(orig: Record<string, unknown>, form: Record<string, unknown>, nums: Record<string, string>): boolean {
  if (changedKeys(orig, form).length) return true;
  return Object.entries(nums).some(([k, v]) => v !== String(orig[k]));
}
