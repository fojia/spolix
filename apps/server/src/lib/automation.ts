import type { AutomationAction, AutomationRule, UpdateIssueInput } from '@app/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { automationRules, type ProjectRow } from '../db/schema.ts';
import type { IssueRecord } from './dto.ts';
import { AppError } from './errors.ts';
import { updateIssue } from './issues.ts';

const MAX_DEPTH = 3;

export type AutomationEvent = 'issue.created' | 'issue.updated';

function coerceSetValue(field: string, raw: string): unknown {
  if (raw === '') return null;
  if (field === 'estimate') {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 1000 ? n : null;
  }
  return raw;
}

function actionToPatch(action: AutomationAction, current: IssueRecord): Partial<UpdateIssueInput> | null {
  switch (action.type) {
    case 'set':
      return { [action.field]: coerceSetValue(action.field, action.value) } as UpdateIssueInput;
    case 'set_custom':
      return { customValues: { [action.fieldId]: action.value } };
    case 'add_label':
      return current.labelIds.includes(action.labelId)
        ? null
        : { labelIds: [...current.labelIds, action.labelId] };
  }
}

/**
 * Best-effort diagnostic write on the rule row: a concurrent transaction holding the
 * row lock must never block or deadlock the user's own change, so contended rows are
 * skipped rather than waited for.
 */
async function writeRuleError(
  tx: Tx,
  ruleId: string,
  set: { lastError: string | null; lastErrorAt: Date | null },
) {
  await tx
    .update(automationRules)
    .set(set)
    .where(
      inArray(
        automationRules.id,
        tx
          .select({ id: automationRules.id })
          .from(automationRules)
          .where(eq(automationRules.id, ruleId))
          .for('update', { skipLocked: true }),
      ),
    );
}

/**
 * Evaluates enabled rules for `event` and applies their actions through `updateIssue`,
 * so validation, activity and notifications behave exactly like manual edits.
 * `changedFields` holds update keys (`statusId`, `cf:<fieldId>`, …); `cfFieldIds` the raw field ids.
 */
export async function runAutomation(
  tx: Tx,
  project: ProjectRow,
  actorId: string,
  issue: IssueRecord,
  event: AutomationEvent,
  changedFields: ReadonlySet<string>,
  cfFieldIds: ReadonlySet<string>,
  depth = 0,
) {
  if (depth >= MAX_DEPTH) return;
  const rules = await tx
    .select()
    .from(automationRules)
    .where(and(eq(automationRules.projectId, project.id), eq(automationRules.enabled, true)))
    .orderBy(asc(automationRules.createdAt), asc(automationRules.id));
  let current = issue;
  for (const rule of rules) {
    if (rule.triggerEvent !== event) continue;
    if (rule.triggerField) {
      const tf = rule.triggerField;
      const matched = tf.startsWith('cf:') ? cfFieldIds.has(tf.slice(3)) : changedFields.has(tf);
      if (!matched) continue;
    }
    try {
      // Each rule runs in a savepoint: a broken rule (deleted label, disabled
      // feature, …) must not fail the user's own change or block other rules.
      let next = current;
      await tx.transaction(async (sp) => {
        for (const action of rule.actions as AutomationAction[]) {
          const patch = actionToPatch(action, next);
          if (!patch) continue;
          const updated = await updateIssue(sp, project, actorId, next, patch as UpdateIssueInput, {
            depth: depth + 1,
          });
          if (updated.id === next.id) next = updated;
        }
      });
      // Only committed rules advance the carried state; a rolled-back rule reverts nothing else.
      current = next;
      if (rule.lastError) await writeRuleError(tx, rule.id, { lastError: null, lastErrorAt: null });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // The savepoint is rolled back; record the failure on the outer transaction.
      await writeRuleError(tx, rule.id, { lastError: error.code, lastErrorAt: new Date() });
    }
  }
}

export function toRuleDto(row: typeof automationRules.$inferSelect): AutomationRule {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    triggerEvent: row.triggerEvent,
    triggerField: row.triggerField,
    actions: row.actions,
    lastError: row.lastError,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
  };
}
