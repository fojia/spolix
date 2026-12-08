import type { AutomationAction, AutomationRule, UpdateIssueInput } from '@app/shared';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { automationRules, type ProjectRow } from '../db/schema.ts';
import type { IssueRecord } from './dto.ts';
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
    .where(and(eq(automationRules.projectId, project.id), eq(automationRules.enabled, true)));
  for (const rule of rules) {
    if (rule.triggerEvent !== event) continue;
    if (rule.triggerField) {
      const tf = rule.triggerField;
      const matched = tf.startsWith('cf:') ? cfFieldIds.has(tf.slice(3)) : changedFields.has(tf);
      if (!matched) continue;
    }
    let current = issue;
    for (const action of rule.actions as AutomationAction[]) {
      const patch = actionToPatch(action, current);
      if (!patch) continue;
      const updated = await updateIssue(tx, project, actorId, current, patch as UpdateIssueInput, {
        depth: depth + 1,
      });
      if (updated.id === current.id) current = updated;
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
  };
}
