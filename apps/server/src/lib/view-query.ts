import {
  customFieldIdOf,
  isCustomFieldRef,
  type CustomFieldType,
  type FilterCondition,
  type FilterNode,
  type IssueLevel,
  PRIORITY_ORDER,
  type SprintState,
  type StatusCategory,
  type ViewQuery,
} from '@app/shared';
import {
  and,
  asc,
  type Column,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { issueFieldValues, issueLabels, issues, issueTypes, sprints, statuses } from '../db/schema.ts';
import type { CustomFieldRow } from './custom-fields.ts';
import { AppError } from './errors.ts';
import { addDays, dayKey, startOfDay } from './tz.ts';

export type QueryContext = {
  userId: string;
  now?: Date;
  fields?: Map<string, CustomFieldRow>;
  timeZone?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(condition: FilterCondition, reason: string): never {
  throw new AppError('VALIDATION_ERROR', { filter: condition, reason });
}

const asList = (c: FilterCondition): string[] => {
  const v = c.value;
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [v];
  return fail(c, 'value required');
};

const asOne = (c: FilterCondition): string => {
  if (typeof c.value !== 'string') fail(c, 'single value required');
  return c.value;
};

/** eq / neq / in / nin / isEmpty / isNotEmpty for a (nullable) column; NULL counts as "not equal". */
function setCondition(
  c: FilterCondition,
  column: Column,
  values: (c: FilterCondition) => string[],
  nullable: boolean,
): SQL {
  switch (c.op) {
    case 'eq':
    case 'in': {
      const list = values(c);
      return list.length ? inArray(column, list) : sql`false`;
    }
    case 'neq':
    case 'nin': {
      const list = values(c);
      if (!list.length) return sql`true`;
      return nullable ? or(isNull(column), not(inArray(column, list)))! : not(inArray(column, list));
    }
    case 'isEmpty':
      return isNull(column);
    case 'isNotEmpty':
      return isNotNull(column);
    default:
      return fail(c, 'unsupported operator');
  }
}

/** Subquery-based condition: "issue column IN (select id from <table> where <predicate>)". */
function inSubquery(column: Column, subquery: SQL, negate: boolean) {
  const condition = inArray(column, subquery);
  return negate ? not(condition) : condition;
}

const enumValues =
  (allowed: readonly string[]) =>
  (c: FilterCondition): string[] => {
    const list = asList(c);
    if (list.some((v) => !allowed.includes(v))) fail(c, 'unknown value');
    return list;
  };

function idValues(ctx: QueryContext, extra: Record<string, string> = {}) {
  return (c: FilterCondition): string[] =>
    asList(c).map((v) => {
      if (v === '@me') return ctx.userId;
      if (v in extra) return extra[v]!;
      if (!UUID.test(v)) fail(c, 'invalid id');
      return v;
    });
}

const DAY = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})/;

function calendarDate(key: string): boolean {
  const date = new Date(`${key}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === key;
}

/** Resolves a filter value to a calendar day ('YYYY-MM-DD') in the workspace time zone. */
function resolveDateOnly(c: FilterCondition, now: Date, tz: string): string {
  const v = asOne(c);
  if (v === 'today') return dayKey(now, tz);
  const relative = /^([+-]?\d{1,4})d$/.exec(v);
  if (relative) return addDays(dayKey(now, tz), Number(relative[1]));
  const match = DATE_ONLY.exec(v);
  if (match && calendarDate(match[1]!)) return match[1]!;
  fail(c, 'invalid date');
}

/** Resolves a filter value to an instant for timestamp columns. */
function resolveInstant(c: FilterCondition, now: Date, tz: string): Date {
  const v = asOne(c);
  if (v === 'today') return startOfDay(dayKey(now, tz), tz);
  const relative = /^([+-]?\d{1,4})d$/.exec(v);
  if (relative) return new Date(now.getTime() + Number(relative[1]) * DAY);
  if (DATE_ONLY.test(v) && v.length === 10 && calendarDate(v)) return startOfDay(v, tz);
  const date = new Date(v);
  if (Number.isNaN(date.getTime())) fail(c, 'invalid date');
  return date;
}

function dateCondition(c: FilterCondition, column: Column, now: Date, tz: string, isDateOnly = false): SQL {
  if (c.op === 'isEmpty') return isNull(column);
  if (c.op === 'isNotEmpty') return isNotNull(column);
  if (c.op !== 'lt' && c.op !== 'gt') fail(c, 'unsupported operator');
  const value = isDateOnly ? resolveDateOnly(c, now, tz) : resolveInstant(c, now, tz).toISOString();
  return c.op === 'lt' ? sql`${column} < ${value}` : sql`${column} > ${value}`;
}

const CF_COLUMNS: Record<CustomFieldType, string> = {
  text: 'v.text_val',
  select: 'v.text_val',
  number: 'v.num_val',
  checkbox: 'v.flag_val',
  date: 'v.day_val',
  multi_select: 'v.list_val',
};

/** SQL literal for a normalized custom-field value. */
function cfLiteral(v: string | number | boolean): SQL {
  return typeof v === 'string' ? sql`${v}` : sql`${v}`;
}

/** Conditions on `issue_field_values` via EXISTS, mirroring the label pattern. */
function customFieldCondition(c: FilterCondition, ctx: QueryContext): SQL {
  const fieldId = customFieldIdOf(c.field);
  const field = ctx.fields?.get(fieldId);
  if (!field) fail(c, 'unknown custom field');
  const type = field.type;
  const colExpr = (alias: string) => sql.raw(`${alias}.${CF_COLUMNS[type].split('.')[1]}`);
  const hasRow = sql`exists (select 1 from ${issueFieldValues} v where v.issue_id = ${issues.id} and v.field_id = ${fieldId})`;

  if (c.op === 'isEmpty') return sql`not ${hasRow}`;
  if (c.op === 'isNotEmpty') return hasRow;
  if (c.op === 'contains' && type !== 'text') fail(c, 'unsupported operator');
  if ((c.op === 'lt' || c.op === 'gt') && type !== 'number' && type !== 'date')
    fail(c, 'unsupported operator');

  const values = asListOrEmpty(c).map((v) => cfValue(type, v, c, ctx));
  /** EXISTS predicate body (without the outer exists). */
  const match = (pred: SQL) =>
    sql`exists (select 1 from ${issueFieldValues} v where v.issue_id = ${issues.id} and v.field_id = ${fieldId} and ${pred})`;

  switch (c.op) {
    case 'eq':
    case 'in': {
      if (!values.length) return sql`false`;
      if (type === 'multi_select') {
        return match(
          sql`(${sql.join(
            values.map((v) => sql`v.list_val @> ${JSON.stringify([v])}::jsonb`),
            sql` or `,
          )})`,
        );
      }
      return match(sql`${colExpr('v')} in (${sql.join(values.map(cfLiteral), sql`, `)})`);
    }
    case 'neq':
    case 'nin': {
      if (!values.length) return sql`true`;
      const inner =
        type === 'multi_select'
          ? sql`(${sql.join(
              values.map((v) => sql`v.list_val @> ${JSON.stringify([v])}::jsonb`),
              sql` or `,
            )})`
          : sql`${colExpr('v')} in (${sql.join(values.map(cfLiteral), sql`, `)})`;
      return sql`not ${match(inner)}`;
    }
    case 'contains': {
      const text = asOne(c).trim();
      if (!text) return sql`true`;
      const pattern = `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      return match(sql`v.text_val ilike ${pattern}`);
    }
    case 'lt':
    case 'gt': {
      const v = cfValue(type, asOne(c), c, ctx);
      return match(sql`${colExpr('v')} ${sql.raw(c.op === 'lt' ? '<' : '>')} ${cfLiteral(v)}`);
    }
    default:
      return fail(c, 'unsupported operator');
  }
}

function cfValue(
  type: CustomFieldType,
  raw: string,
  c: FilterCondition,
  ctx: QueryContext,
): string | number | boolean {
  if (type === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) fail(c, 'invalid number');
    return n;
  }
  if (type === 'checkbox') {
    if (raw !== 'true' && raw !== 'false') fail(c, 'invalid boolean');
    return raw === 'true';
  }
  if (type === 'date') {
    const now = ctx.now ?? new Date();
    return resolveDateOnly({ ...c, value: raw }, now, ctx.timeZone ?? 'UTC');
  }
  return raw;
}

const activeSprint = sql`(select ${sprints.id} from ${sprints} where ${sprints.projectId} = ${issues.projectId} and ${sprints.state} = 'active')`;

function compileCondition(c: FilterCondition, ctx: QueryContext): SQL {
  const now = ctx.now ?? new Date();
  const tz = ctx.timeZone ?? 'UTC';
  if (isCustomFieldRef(c.field)) return customFieldCondition(c, ctx);
  const negated = c.op === 'neq' || c.op === 'nin';
  switch (c.field) {
    case 'status':
      return setCondition(c, issues.statusId, idValues(ctx), false);
    case 'type':
      return setCondition(c, issues.typeId, idValues(ctx), false);
    case 'assignee':
      return setCondition(c, issues.assigneeId, idValues(ctx), true);
    case 'reporter':
      return setCondition(c, issues.reporterId, idValues(ctx), true);
    case 'parent':
      return setCondition(c, issues.parentId, idValues(ctx), true);
    case 'priority':
      return setCondition(c, issues.priority, enumValues(Object.keys(PRIORITY_ORDER)), false);
    case 'statusCategory': {
      if (!['eq', 'neq', 'in', 'nin'].includes(c.op)) fail(c, 'unsupported operator');
      const list = enumValues(['todo', 'in_progress', 'done'])(c);
      return inSubquery(
        issues.statusId,
        sql`(select ${statuses.id} from ${statuses} where ${inArray(statuses.category, list as StatusCategory[])})`,
        negated,
      );
    }
    case 'level': {
      if (!['eq', 'neq', 'in', 'nin'].includes(c.op)) fail(c, 'unsupported operator');
      const list = enumValues(['epic', 'standard', 'subtask'])(c);
      return inSubquery(
        issues.typeId,
        sql`(select ${issueTypes.id} from ${issueTypes} where ${inArray(issueTypes.level, list as IssueLevel[])})`,
        negated,
      );
    }
    case 'sprintState': {
      if (!['eq', 'neq', 'in', 'nin'].includes(c.op)) fail(c, 'unsupported operator');
      const list = enumValues(['planned', 'active', 'closed'])(c);
      const inStates = inArray(
        issues.sprintId,
        sql`(select ${sprints.id} from ${sprints} where ${inArray(sprints.state, list as SprintState[])})`,
      );
      return negated ? or(isNull(issues.sprintId), not(inStates))! : inStates;
    }
    case 'sprint': {
      const values = asListOrEmpty(c);
      if (values.includes('@active') && (c.op === 'eq' || c.op === 'in')) {
        const rest = values.filter((v) => v !== '@active');
        const active = eq(issues.sprintId, activeSprint);
        return rest.length
          ? or(active, setCondition({ ...c, value: rest }, issues.sprintId, idValues(ctx), true))!
          : active;
      }
      if (values.includes('@active')) {
        const rest = values.filter((v) => v !== '@active');
        const notActive = or(
          isNull(issues.sprintId),
          sql`${issues.sprintId} is distinct from ${activeSprint}`,
        )!;
        return rest.length
          ? and(notActive, setCondition({ ...c, value: rest }, issues.sprintId, idValues(ctx), true))!
          : notActive;
      }
      return setCondition(c, issues.sprintId, idValues(ctx), true);
    }
    case 'label': {
      const any = sql`exists (select 1 from ${issueLabels} where ${issueLabels.issueId} = ${issues.id})`;
      if (c.op === 'isEmpty') return not(any);
      if (c.op === 'isNotEmpty') return any;
      if (!['eq', 'neq', 'in', 'nin'].includes(c.op)) fail(c, 'unsupported operator');
      const list = idValues(ctx)(c);
      if (!list.length) return negated ? sql`true` : sql`false`;
      const has = sql`exists (select 1 from ${issueLabels} where ${issueLabels.issueId} = ${issues.id} and ${inArray(issueLabels.labelId, list)})`;
      return negated ? not(has) : has;
    }
    case 'dueDate':
      return dateCondition(c, issues.dueDate, now, tz, true);
    case 'createdAt':
      return dateCondition(c, issues.createdAt, now, tz);
    case 'completedAt':
      return dateCondition(c, issues.completedAt, now, tz);
    case 'estimate': {
      if (c.op === 'isEmpty') return isNull(issues.estimate);
      if (c.op === 'isNotEmpty') return isNotNull(issues.estimate);
      const n = Number(asOne(c));
      if (!Number.isFinite(n)) fail(c, 'invalid number');
      switch (c.op) {
        case 'eq':
          return sql`${issues.estimate} = ${n}`;
        case 'neq':
          return or(isNull(issues.estimate), sql`${issues.estimate} <> ${n}`)!;
        case 'lt':
          return sql`${issues.estimate} < ${n}`;
        case 'gt':
          return sql`${issues.estimate} > ${n}`;
        default:
          return fail(c, 'unsupported operator');
      }
    }
    case 'text': {
      if (c.op !== 'contains') fail(c, 'unsupported operator');
      const text = asOne(c).trim();
      if (!text) return sql`true`;
      const pattern = `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      const number = /^(?:[A-Za-z][A-Za-z0-9]*-)?(\d{1,9})$/.exec(text);
      const byTitle = sql`${issues.title} ilike ${pattern}`;
      return number ? or(byTitle, eq(issues.number, Number(number[1])))! : byTitle;
    }
    default:
      return fail(c, 'unknown filter field');
  }
}

function asListOrEmpty(c: FilterCondition): string[] {
  return c.op === 'isEmpty' || c.op === 'isNotEmpty' ? [] : asList(c);
}

export function compileFilter(node: FilterNode | undefined, ctx: QueryContext): SQL | undefined {
  if (!node) return undefined;
  if ('and' in node) return and(...node.and.map((n) => compileFilter(n, ctx)));
  if ('or' in node) return node.or.length ? or(...node.or.map((n) => compileFilter(n, ctx))) : undefined;
  return compileCondition(node, ctx);
}

const priorityOrder = sql`case ${issues.priority} ${sql.join(
  Object.entries(PRIORITY_ORDER).map(([p, i]) => sql`when ${p} then ${i}`),
  sql` `,
)} end`;

export function compileSort(sort: ViewQuery['sort'], ctx?: QueryContext): SQL[] {
  const cfColumn = (field: string): SQL => {
    const fieldId = customFieldIdOf(field);
    const f = ctx?.fields?.get(fieldId);
    if (!f) throw new AppError('VALIDATION_ERROR', { filter: field, reason: 'unknown custom field' });
    if (f.type === 'multi_select')
      throw new AppError('VALIDATION_ERROR', { filter: field, reason: 'unsupported sort' });
    const col = CF_COLUMNS[f.type].split('.')[1]!;
    return sql`(select v.${sql.raw(col)} from ${issueFieldValues} v where v.issue_id = ${issues.id} and v.field_id = ${fieldId})`;
  };
  const columns = {
    rank: issues.rank,
    createdAt: issues.createdAt,
    updatedAt: issues.updatedAt,
    priority: priorityOrder,
    dueDate: issues.dueDate,
    number: issues.number,
    title: issues.title,
  };
  const order = (sort ?? []).map((s) => {
    if (isCustomFieldRef(s.field)) {
      const column = cfColumn(s.field);
      return sql`${column} ${sql.raw(s.dir === 'asc' ? 'asc nulls last' : 'desc nulls last')}`;
    }
    const column = columns[s.field as keyof typeof columns];
    if (!column) throw new AppError('VALIDATION_ERROR', { filter: s.field, reason: 'unknown sort field' });
    return s.dir === 'asc' ? asc(column) : desc(column);
  });
  return [...order, asc(issues.rank), asc(issues.id)];
}
