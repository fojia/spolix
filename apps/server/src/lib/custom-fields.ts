import type { CustomField } from '@app/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { customFields, issueFieldValues } from '../db/schema.ts';
import { AppError } from './errors.ts';

export type CustomFieldRow = typeof customFields.$inferSelect;
export type FieldValue = string | number | boolean | string[] | null;

/** Normalizes a client value for storage; returns null when the value should be cleared. */
export function normalizeFieldValue(field: CustomFieldRow, value: unknown): FieldValue {
  const empty =
    value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
  if (empty) return null;
  switch (field.type) {
    case 'text': {
      if (typeof value !== 'string' || value.length > 2000) invalid(field.name);
      const v = value.trim();
      return v === '' ? null : v;
    }
    case 'number': {
      const n = typeof value === 'string' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 1e12) invalid(field.name);
      return n;
    }
    case 'checkbox':
      if (typeof value !== 'boolean') invalid(field.name);
      return value;
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(field.name);
      const d = new Date(`${value}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) invalid(field.name);
      return value;
    }
    case 'select': {
      if (typeof value !== 'string') invalid(field.name);
      const option = field.options?.find((o) => o.id === value);
      if (!option) invalid(field.name);
      return option.id;
    }
    case 'multi_select': {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) invalid(field.name);
      const ids = [...new Set(value as string[])];
      const known = new Set((field.options ?? []).map((o: { id: string }) => o.id));
      if (ids.some((id) => !known.has(id))) invalid(field.name);
      return ids.length ? ids : null;
    }
    default:
      return invalid(field.name);
  }
}

function invalid(name: string): never {
  throw new AppError('INVALID_REFERENCE', { field: `customFields.${name}` });
}

/** Validates a `customValues` patch against the project's fields; returns normalized values + field defs. */
export async function normalizeCustomValues(
  tx: Tx,
  projectId: string,
  input: Record<string, unknown> | undefined,
): Promise<{ values: Map<string, FieldValue>; fields: Map<string, CustomFieldRow> }> {
  const values = new Map<string, FieldValue>();
  const fields = new Map<string, CustomFieldRow>();
  const entries = Object.entries(input ?? {});
  if (!entries.length) return { values, fields };
  const rows = await tx.select().from(customFields).where(eq(customFields.projectId, projectId));
  const byId = new Map(rows.map((f) => [f.id, f]));
  for (const [fieldId, raw] of entries) {
    const field = byId.get(fieldId);
    if (!field) throw new AppError('INVALID_REFERENCE', { field: `customFields.${fieldId}` });
    fields.set(fieldId, field);
    values.set(fieldId, normalizeFieldValue(field, raw));
  }
  return { values, fields };
}

/** Replaces stored values for the given fields (others untouched). */
export async function storeFieldValues(
  tx: Tx,
  issueId: string,
  values: Map<string, FieldValue>,
  fields: Map<string, CustomFieldRow>,
) {
  for (const [fieldId, value] of values) {
    if (value === null) {
      await tx
        .delete(issueFieldValues)
        .where(and(eq(issueFieldValues.issueId, issueId), eq(issueFieldValues.fieldId, fieldId)));
      continue;
    }
    const type = fields.get(fieldId)!.type;
    const columns =
      type === 'text' || type === 'select'
        ? { textVal: value as string }
        : type === 'number'
          ? { numVal: value as number }
          : type === 'checkbox'
            ? { flagVal: value as boolean }
            : type === 'date'
              ? { dayVal: value as string }
              : { listVal: value as string[] };
    await tx
      .insert(issueFieldValues)
      .values({
        issueId,
        fieldId,
        textVal: null,
        numVal: null,
        flagVal: null,
        dayVal: null,
        listVal: null,
        ...columns,
      })
      .onConflictDoUpdate({
        target: [issueFieldValues.issueId, issueFieldValues.fieldId],
        set: columns,
      });
  }
}

/** Loads custom values for a set of issues as {issueId: {fieldId: value}}. */
export async function loadFieldValues(db: Db | Tx, issueIds: string[]) {
  const map = new Map<string, Record<string, FieldValue>>();
  if (!issueIds.length) return map;
  const rows = await db.select().from(issueFieldValues).where(inArray(issueFieldValues.issueId, issueIds));
  for (const row of rows) {
    const value = row.textVal ?? row.numVal ?? row.flagVal ?? row.dayVal ?? row.listVal ?? null;
    const issue = map.get(row.issueId) ?? {};
    issue[row.fieldId] = value;
    map.set(row.issueId, issue);
  }
  return map;
}

export async function projectFields(db: Db | Tx, projectId: string) {
  return db
    .select()
    .from(customFields)
    .where(eq(customFields.projectId, projectId))
    .orderBy(customFields.position);
}

export function toFieldDto(row: CustomFieldRow): CustomField {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    options: row.options ?? null,
    position: row.position,
  };
}
