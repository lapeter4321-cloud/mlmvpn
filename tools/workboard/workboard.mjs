import { parseDocument } from 'yaml';

export const PACKAGE_STATUSES = Object.freeze([
  'backlog',
  'ready',
  'in_progress',
  'in_review',
  'changes_requested',
  'approved',
  'merged',
  'done',
  'blocked',
]);

export const STATUS_SUMMARY_ORDER = Object.freeze([
  'backlog',
  'blocked',
  'ready',
  'in_progress',
  'in_review',
  'changes_requested',
  'approved',
  'merged',
  'done',
]);

export const PACKAGE_TYPES = Object.freeze([
  'decision',
  'research',
  'spike',
  'foundation',
  'feature',
  'hardening',
  'ops',
]);

export const MILESTONE_STATUSES = Object.freeze(['planned', 'active', 'done']);

export const REQUIRED_PACKAGE_FIELDS = Object.freeze([
  'id',
  'milestone',
  'title',
  'type',
  'status',
  'depends_on',
  'goal',
  'scope_in',
  'scope_out',
  'deliverables',
  'write_scope',
  'acceptance',
  'tests',
  'evidence',
  'risk',
  'owner',
  'critical',
  'human_gate',
  'blocked_reason',
  'history',
  'review',
]);

export const REQUIRED_HISTORY_FIELDS = Object.freeze(['from', 'to', 'at', 'by', 'reason', 'ref']);

export const REVIEW_FIELDS = Object.freeze([
  'required',
  'reviewer',
  'verdict',
  'base_sha',
  'head_sha',
  'approved_sha',
  'ci_run',
]);

const REVIEW_VERDICTS = Object.freeze(['APPROVE', 'CHANGES_REQUESTED']);
const DEPENDENCY_DONE_STATUSES = new Set([
  'ready',
  'in_progress',
  'in_review',
  'changes_requested',
  'approved',
  'merged',
  'done',
]);
const INPUTS_REQUIRED_STATUSES = new Set([
  'in_progress',
  'in_review',
  'changes_requested',
  'approved',
  'merged',
  'done',
]);
const REVIEW_EVIDENCE_STATUSES = new Set(['approved', 'merged', 'done']);
const BASE_TRANSITIONS = Object.freeze({
  backlog: Object.freeze(['ready', 'blocked']),
  ready: Object.freeze(['in_progress', 'blocked']),
  in_progress: Object.freeze(['in_review', 'blocked']),
  in_review: Object.freeze(['approved', 'changes_requested', 'blocked']),
  changes_requested: Object.freeze(['in_progress', 'blocked']),
  approved: Object.freeze(['merged', 'blocked']),
  merged: Object.freeze(['done', 'blocked']),
  blocked: Object.freeze([]),
  done: Object.freeze([]),
});

export class WorkboardParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WorkboardParseError';
  }
}

export class WorkboardValidationError extends Error {
  constructor(errors) {
    super(`WORKBOARD невалиден: найдено ошибок: ${errors.length}`);
    this.name = 'WorkboardValidationError';
    this.errors = errors;
  }
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

function isNonEmptyStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

function isSha(value) {
  return typeof value === 'string' && value.length === 40 && /^[0-9a-f]+$/i.test(value);
}

function isOwnerGatedDecision(pkg) {
  if (!isObject(pkg)) return false;
  const review = isObject(pkg.review) ? pkg.review : null;
  return (
    pkg.type === 'decision' &&
    pkg.decider === 'owner' &&
    pkg.human_gate === true &&
    review !== null &&
    review.required === false
  );
}

function describeValue(value) {
  if (typeof value === 'string') return `"${value}"`;
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object') return Array.isArray(value) ? 'массив' : 'объект';
  return String(value);
}

function packageLabel(pkg, index) {
  return isObject(pkg) && isNonEmptyString(pkg.id)
    ? `packages[${index}](${pkg.id})`
    : `packages[${index}]`;
}

function milestoneLabel(milestone, index) {
  return isObject(milestone) && isNonEmptyString(milestone.id)
    ? `milestones[${index}](${milestone.id})`
    : `milestones[${index}]`;
}

export function parseWorkboard(text) {
  if (typeof text !== 'string') {
    throw new WorkboardParseError('содержимое WORKBOARD должно быть строкой');
  }
  const document = parseDocument(text, { prettyErrors: true });
  if (document.errors.length > 0) {
    const details = document.errors.map((error) => error.message).join('\n');
    throw new WorkboardParseError(`не удалось разобрать YAML:\n${details}`);
  }
  let value;
  try {
    value = document.toJS();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new WorkboardParseError(`не удалось преобразовать YAML: ${detail}`);
  }
  if (!isObject(value)) {
    throw new WorkboardParseError('корень WORKBOARD должен быть YAML-объектом');
  }
  return value;
}

function validateMilestones(board, errors) {
  const milestoneById = new Map();
  if (!Array.isArray(board.milestones)) {
    errors.push('milestones: обязательный массив');
    return milestoneById;
  }

  let activeMilestones = 0;
  board.milestones.forEach((milestone, index) => {
    const label = milestoneLabel(milestone, index);
    if (!isObject(milestone)) {
      errors.push(`${label}: должен быть объектом`);
      return;
    }

    if (!isNonEmptyString(milestone.id)) {
      errors.push(`${label}.id: обязательное непустое поле`);
    } else if (milestoneById.has(milestone.id)) {
      errors.push(`${label}.id: дублирующийся id "${milestone.id}"`);
    } else {
      milestoneById.set(milestone.id, milestone);
    }

    if (!isNonEmptyString(milestone.title)) {
      errors.push(`${label}.title: обязательное непустое поле`);
    }
    if (!MILESTONE_STATUSES.includes(milestone.status)) {
      errors.push(
        `${label}.status: недопустимый статус ${describeValue(milestone.status)} ` +
          `(допустимо: ${MILESTONE_STATUSES.join(', ')})`,
      );
    }
    if (milestone.status === 'active') activeMilestones += 1;
    if (typeof milestone.human_gate !== 'boolean') {
      errors.push(`${label}.human_gate: обязательное булево поле`);
    } else if (milestone.human_gate !== true) {
      errors.push(`${label}.human_gate: milestone должен иметь human_gate: true`);
    }
    if (!isNonEmptyString(milestone.goal)) {
      errors.push(`${label}.goal: обязательное непустое поле`);
    }
    if (!isNonEmptyStringArray(milestone.exit_criteria)) {
      errors.push(`${label}.exit_criteria: обязательный непустой массив строк`);
    }
  });

  if (activeMilestones > 1) {
    errors.push(`milestones: найдено ${activeMilestones} active milestone; допустим не более одного`);
  }
  if (isNonEmptyString(board.current_milestone)) {
    const current = milestoneById.get(board.current_milestone);
    if (!current) {
      errors.push(`current_milestone: milestone "${board.current_milestone}" не найден`);
    } else if (current.status !== 'active') {
      errors.push(
        `current_milestone: milestone "${board.current_milestone}" должен быть active ` +
          `(сейчас ${describeValue(current.status)})`,
      );
    }
  }
  return milestoneById;
}

function validateMilestoneCompletion(board, errors) {
  if (!Array.isArray(board.milestones) || !Array.isArray(board.packages)) return;
  board.milestones.forEach((milestone, index) => {
    if (
      !isObject(milestone) ||
      milestone.status !== 'done' ||
      !isNonEmptyString(milestone.id)
    ) {
      return;
    }
    const unfinished = board.packages.filter(
      (pkg) => isObject(pkg) && pkg.milestone === milestone.id && pkg.status !== 'done',
    );
    if (unfinished.length > 0) {
      const details = unfinished
        .map((pkg) => {
          const id = isNonEmptyString(pkg.id) ? pkg.id : '?';
          return `${id} (${describeValue(pkg.status)})`;
        })
        .join(', ');
      errors.push(
        `milestones[${index}](${milestone.id}): milestone в status "done" ` +
          `содержит пакеты не в "done": ${details}`,
      );
    }
  });
}

function validateReviewShape(review, label, errors) {
  if (!isObject(review)) {
    errors.push(`${label}.review: обязательный объект`);
    return;
  }
  for (const field of REVIEW_FIELDS) {
    if (!Object.hasOwn(review, field)) {
      errors.push(`${label}.review.${field}: обязательное поле отсутствует`);
    }
  }
  if (Object.hasOwn(review, 'required') && typeof review.required !== 'boolean') {
    errors.push(`${label}.review.required: обязательное булево поле`);
  }
  if (
    Object.hasOwn(review, 'reviewer') &&
    review.reviewer !== null &&
    !isNonEmptyString(review.reviewer)
  ) {
    errors.push(`${label}.review.reviewer: должно быть непустой строкой или null`);
  }
  if (
    Object.hasOwn(review, 'verdict') &&
    review.verdict !== null &&
    !REVIEW_VERDICTS.includes(review.verdict)
  ) {
    errors.push(
      `${label}.review.verdict: недопустимый вердикт ${describeValue(review.verdict)} ` +
        `(допустимо: ${REVIEW_VERDICTS.join(', ')})`,
    );
  }
  for (const field of ['base_sha', 'head_sha', 'approved_sha']) {
    if (
      Object.hasOwn(review, field) &&
      review[field] !== null &&
      !isSha(review[field])
    ) {
      errors.push(`${label}.review.${field}: должен быть 40-hex SHA или null`);
    }
  }
  if (
    Object.hasOwn(review, 'ci_run') &&
    review.ci_run !== null &&
    !isNonEmptyString(review.ci_run)
  ) {
    errors.push(`${label}.review.ci_run: должно быть непустой строкой или null`);
  }
}

function validatePackageShape(pkg, index, milestoneById, packageById, errors) {
  const label = packageLabel(pkg, index);

  for (const field of REQUIRED_PACKAGE_FIELDS) {
    if (!Object.hasOwn(pkg, field)) {
      errors.push(`${label}.${field}: обязательное поле отсутствует`);
    }
  }

  if (Object.hasOwn(pkg, 'id')) {
    if (!isNonEmptyString(pkg.id)) {
      errors.push(`${label}.id: обязательное непустое поле`);
    } else if (packageById.has(pkg.id)) {
      errors.push(`${label}.id: дублирующийся id "${pkg.id}"`);
    } else {
      packageById.set(pkg.id, pkg);
    }
  }

  if (Object.hasOwn(pkg, 'milestone')) {
    if (!isNonEmptyString(pkg.milestone)) {
      errors.push(`${label}.milestone: обязательное непустое поле`);
    } else if (!milestoneById.has(pkg.milestone)) {
      errors.push(`${label}.milestone: неизвестный milestone "${pkg.milestone}"`);
    }
  }

  if (Object.hasOwn(pkg, 'title') && !isNonEmptyString(pkg.title)) {
    errors.push(`${label}.title: обязательное непустое поле`);
  }
  if (Object.hasOwn(pkg, 'type') && !PACKAGE_TYPES.includes(pkg.type)) {
    errors.push(
      `${label}.type: недопустимый тип ${describeValue(pkg.type)} ` +
        `(допустимо: ${PACKAGE_TYPES.join(', ')})`,
    );
  }
  if (Object.hasOwn(pkg, 'status') && !PACKAGE_STATUSES.includes(pkg.status)) {
    errors.push(
      `${label}.status: недопустимый статус ${describeValue(pkg.status)} ` +
        `(допустимо: ${PACKAGE_STATUSES.join(', ')})`,
    );
  }
  if (Object.hasOwn(pkg, 'goal') && !isNonEmptyString(pkg.goal)) {
    errors.push(`${label}.goal: обязательное непустое поле`);
  }
  if (Object.hasOwn(pkg, 'risk') && !isNonEmptyString(pkg.risk)) {
    errors.push(`${label}.risk: обязательное непустое поле`);
  }
  if (Object.hasOwn(pkg, 'owner') && !isNonEmptyString(pkg.owner)) {
    errors.push(`${label}.owner: обязательное непустое поле`);
  }
  if (Object.hasOwn(pkg, 'depends_on') && !isStringArray(pkg.depends_on)) {
    errors.push(`${label}.depends_on: должен быть массивом непустых строк`);
  }
  for (const field of ['scope_in', 'scope_out', 'deliverables', 'acceptance', 'tests']) {
    if (Object.hasOwn(pkg, field) && !isNonEmptyStringArray(pkg[field])) {
      errors.push(`${label}.${field}: обязательный непустой массив строк`);
    }
  }
  for (const field of ['write_scope', 'evidence']) {
    if (Object.hasOwn(pkg, field) && !isStringArray(pkg[field])) {
      errors.push(`${label}.${field}: должен быть массивом непустых строк`);
    }
  }
  if (Object.hasOwn(pkg, 'inputs') && !isStringArray(pkg.inputs)) {
    errors.push(`${label}.inputs: должен быть массивом непустых строк`);
  }
  for (const field of ['critical', 'human_gate']) {
    if (Object.hasOwn(pkg, field) && typeof pkg[field] !== 'boolean') {
      errors.push(`${label}.${field}: обязательное булево поле`);
    }
  }
  if (
    Object.hasOwn(pkg, 'blocked_reason') &&
    pkg.blocked_reason !== null &&
    !isNonEmptyString(pkg.blocked_reason)
  ) {
    errors.push(`${label}.blocked_reason: должно быть непустой строкой или null`);
  }
  if (Object.hasOwn(pkg, 'history') && !Array.isArray(pkg.history)) {
    errors.push(`${label}.history: обязательный массив`);
  }
  if (Object.hasOwn(pkg, 'review')) {
    validateReviewShape(pkg.review, label, errors);
  }

  if (pkg.type === 'decision' && pkg.decider !== 'owner') {
    errors.push(`${label}.decider: для type "decision" требуется decider: "owner"`);
  } else if (
    Object.hasOwn(pkg, 'decider') &&
    pkg.decider !== null &&
    !isNonEmptyString(pkg.decider)
  ) {
    errors.push(`${label}.decider: должно быть непустой строкой или null`);
  }
}

function isAllowedTransition(from, to, pkg, blockedReturnStatus) {
  if (from === 'backlog' && to === 'done') return isOwnerGatedDecision(pkg);
  if (from === 'blocked') return blockedReturnStatus !== null && to === blockedReturnStatus;
  const allowed = BASE_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

function validatePackageHistory(pkg, label, errors) {
  if (!Array.isArray(pkg.history)) return;
  const history = pkg.history;

  if (history.length === 0) {
    if (pkg.status !== 'backlog') {
      errors.push(
        `${label}.history: пустая история допустима только для status "backlog" ` +
          `(сейчас ${describeValue(pkg.status)})`,
      );
    }
    return;
  }

  let previous = 'backlog';
  let blockedReturnStatus = null;
  history.forEach((event, index) => {
    const eventLabel = `${label}.history[${index}]`;
    if (!isObject(event)) {
      errors.push(`${eventLabel}: должен быть объектом`);
      previous = null;
      return;
    }

    for (const field of REQUIRED_HISTORY_FIELDS) {
      if (!isNonEmptyString(event[field])) {
        errors.push(`${eventLabel}.${field}: обязательное непустое поле`);
      }
    }

    const { from, to } = event;
    const fromValid = PACKAGE_STATUSES.includes(from);
    const toValid = PACKAGE_STATUSES.includes(to);
    if (!fromValid && isNonEmptyString(from)) {
      errors.push(`${eventLabel}.from: недопустимый статус ${describeValue(from)}`);
    }
    if (!toValid && isNonEmptyString(to)) {
      errors.push(`${eventLabel}.to: недопустимый статус ${describeValue(to)}`);
    }
    if (index === 0) {
      if (isNonEmptyString(from) && from !== 'backlog') {
        errors.push(
          `${eventLabel}.from: история должна начинаться с "backlog" ` +
            `(получено ${describeValue(from)})`,
        );
      }
    } else if (previous !== null && isNonEmptyString(from) && from !== previous) {
      errors.push(
        `${eventLabel}.from: разрыв истории: ожидалось ${describeValue(previous)}, ` +
          `получено ${describeValue(from)}`,
      );
    }
    if (fromValid && toValid && !isAllowedTransition(from, to, pkg, blockedReturnStatus)) {
      if (from === 'blocked') {
        errors.push(
          `${eventLabel}: недопустимый переход ${describeValue(from)} → ${describeValue(to)} ` +
            '(возврат из "blocked" возможен только в состояние до блокировки ' +
            `${describeValue(blockedReturnStatus)})`,
        );
      } else {
        errors.push(
          `${eventLabel}: недопустимый переход ${describeValue(from)} → ${describeValue(to)} ` +
            `для type ${describeValue(pkg.type)}`,
        );
      }
    }
    if (to === 'blocked') {
      blockedReturnStatus = from;
    } else if (from === 'blocked') {
      blockedReturnStatus = null;
    }
    if (to === 'approved') {
      if (from !== 'blocked') {
        const review = isObject(pkg.review) ? pkg.review : null;
        if (review && review.required === true) {
          if (!isNonEmptyString(review.reviewer) || event.by !== review.reviewer) {
            errors.push(
              `${eventLabel}.by: переход в "approved" должен быть выполнен reviewer ` +
                `${describeValue(review.reviewer)} (by = ${describeValue(event.by)})`,
            );
          }
        } else if (review && review.required === false && isOwnerGatedDecision(pkg)) {
          if (event.by !== 'owner') {
            errors.push(
              `${eventLabel}.by: для owner-gated decision переход в "approved" ` +
                `должен иметь by: "owner" (сейчас ${describeValue(event.by)})`,
            );
          }
        }
      }
      if (Object.hasOwn(event, 'verdict') && event.verdict !== 'APPROVE') {
        errors.push(
          `${eventLabel}.verdict: для перехода в "approved" допустим только "APPROVE" ` +
            `(сейчас ${describeValue(event.verdict)})`,
        );
      }
    }
    previous = to;
  });

  const lastEvent = history[history.length - 1];
  if (isObject(lastEvent) && lastEvent.to !== pkg.status) {
    errors.push(
      `${label}.history: последний "to" ${describeValue(lastEvent.to)} должен совпадать ` +
        `со status ${describeValue(pkg.status)}`,
    );
  }
}

function validatePackageReview(pkg, label, errors) {
  const review = isObject(pkg.review) ? pkg.review : null;
  if (!review) return;

  if (review.required === false) {
    if (!isOwnerGatedDecision(pkg)) {
      errors.push(
        `${label}.review.required: review.required=false допустим только для ` +
          'owner-gated decision (type "decision", decider "owner", human_gate: true)',
      );
    }
    for (const field of ['reviewer', 'verdict', 'base_sha', 'head_sha', 'approved_sha', 'ci_run']) {
      if (review[field] !== null && review[field] !== undefined) {
        errors.push(
          `${label}.review.${field}: для review.required=false должно быть null`,
        );
      }
    }
  }

  const finalStatus = REVIEW_EVIDENCE_STATUSES.has(pkg.status);

  if (finalStatus && review.required === true) {
    if (!isNonEmptyString(review.reviewer)) {
      errors.push(
        `${label}.review.reviewer: обязателен reviewer для status ` +
          `${describeValue(pkg.status)} при review.required=true`,
      );
    }
    if (review.verdict !== 'APPROVE') {
      errors.push(
        `${label}.review.verdict: для status ${describeValue(pkg.status)} требуется ` +
          `verdict "APPROVE" (сейчас ${describeValue(review.verdict)})`,
      );
    }
    for (const field of ['base_sha', 'head_sha', 'approved_sha']) {
      if (!isSha(review[field])) {
        errors.push(
          `${label}.review.${field}: требуется 40-hex SHA для status ` +
            `${describeValue(pkg.status)} при review.required=true`,
        );
      }
    }
    if (!isNonEmptyString(review.ci_run)) {
      errors.push(
        `${label}.review.ci_run: обязателен непустой ci_run для status ` +
          `${describeValue(pkg.status)} при review.required=true`,
      );
    }
  }

  if (
    review.approved_sha !== null &&
    review.approved_sha !== undefined &&
    review.head_sha !== null &&
    review.head_sha !== undefined &&
    review.approved_sha !== review.head_sha
  ) {
    errors.push(`${label}.review.approved_sha: должен совпадать с head_sha`);
  }

  if (pkg.status === 'done' && !isNonEmptyStringArray(pkg.evidence)) {
    errors.push(`${label}.evidence: для status "done" требуется непустой evidence`);
  }

  if (finalStatus && review.required === false) {
    if (pkg.status !== 'done' && !isNonEmptyStringArray(pkg.evidence)) {
      errors.push(
        `${label}.evidence: для status ${describeValue(pkg.status)} с review.required=false ` +
          'требуется непустой evidence владельца',
      );
    }
    const ownerRecord =
      Array.isArray(pkg.history) &&
      pkg.history.some((event) => {
        if (!isObject(event) || event.by !== 'owner') return false;
        if (event.to === 'approved') return true;
        return pkg.status === 'done' && event.to === 'done';
      });
    if (!ownerRecord) {
      errors.push(
        `${label}.history: для status ${describeValue(pkg.status)} с review.required=false ` +
          'требуется запись owner: событие с by: "owner" и to: "approved"' +
          (pkg.status === 'done' ? ' или "done"' : ''),
      );
    }
  }
}

function detectDependencyCycles(edges, packageById, errors) {
  const state = new Map();
  const stack = [];

  const visit = (id) => {
    const current = state.get(id) ?? 0;
    if (current === 2) return;
    if (current === 1) {
      const start = stack.indexOf(id);
      if (start !== -1) {
        const cycle = [...stack.slice(start), id];
        errors.push(`depends_on: цикл зависимостей: ${cycle.join(' → ')}`);
      }
      return;
    }
    state.set(id, 1);
    stack.push(id);
    for (const dependency of edges.get(id) ?? []) {
      if (packageById.has(dependency)) visit(dependency);
    }
    stack.pop();
    state.set(id, 2);
  };

  for (const id of packageById.keys()) visit(id);
}

function validatePackageRelations(pkg, index, packageById, edges, errors) {
  const label = packageLabel(pkg, index);
  const id = isNonEmptyString(pkg.id) ? pkg.id : null;
  const dependencies = [];

  if (Array.isArray(pkg.depends_on)) {
    pkg.depends_on.forEach((dependency, dependencyIndex) => {
      if (!isNonEmptyString(dependency)) return;
      if (id !== null && dependency === id) {
        errors.push(
          `${label}.depends_on[${dependencyIndex}]: пакет не может зависеть от себя ` +
            `("${dependency}")`,
        );
        return;
      }
      if (!packageById.has(dependency)) {
        errors.push(
          `${label}.depends_on[${dependencyIndex}]: неизвестная зависимость "${dependency}"`,
        );
        return;
      }
      dependencies.push(dependency);
    });
  }

  if (id !== null) edges.set(id, dependencies);

  if (DEPENDENCY_DONE_STATUSES.has(pkg.status)) {
    for (const dependency of dependencies) {
      const target = packageById.get(dependency);
      if (target && target.status !== 'done') {
        errors.push(
          `${label}.depends_on: зависимость "${dependency}" в статусе ` +
            `${describeValue(target.status)}, требуется "done" для status ` +
            `${describeValue(pkg.status)}`,
        );
      }
    }
  }

  if (INPUTS_REQUIRED_STATUSES.has(pkg.status) && pkg.type !== 'decision') {
    if (!isNonEmptyStringArray(pkg.inputs)) {
      errors.push(
        `${label}.inputs: обязателен непустой массив inputs для type ` +
          `${describeValue(pkg.type)} в status ${describeValue(pkg.status)}`,
      );
    }
  }

  if (pkg.status === 'blocked' && !isNonEmptyString(pkg.blocked_reason)) {
    errors.push(
      `${label}.blocked_reason: обязателен непустой blocked_reason для status "blocked"`,
    );
  }
}

export function validateWorkboard(board) {
  const errors = [];

  if (!isObject(board)) {
    return { valid: false, errors: ['WORKBOARD: корень должен быть объектом'] };
  }

  if (board.schema !== 1) {
    errors.push(`schema: ожидается 1, получено ${describeValue(board.schema)}`);
  }
  for (const field of ['project', 'state', 'updated_at', 'current_milestone']) {
    if (!isNonEmptyString(board[field])) {
      errors.push(`${field}: обязательное непустое поле`);
    }
  }
  if (board.rules !== undefined && !isStringArray(board.rules)) {
    errors.push('rules: должен быть массивом непустых строк');
  }

  const milestoneById = validateMilestones(board, errors);

  if (!Array.isArray(board.packages)) {
    errors.push('packages: обязательный массив');
    return { valid: false, errors };
  }

  const packageById = new Map();
  board.packages.forEach((pkg, index) => {
    if (!isObject(pkg)) {
      errors.push(`packages[${index}]: должен быть объектом`);
      return;
    }
    validatePackageShape(pkg, index, milestoneById, packageById, errors);
  });

  validateMilestoneCompletion(board, errors);

  const edges = new Map();
  board.packages.forEach((pkg, index) => {
    if (!isObject(pkg)) return;
    validatePackageRelations(pkg, index, packageById, edges, errors);
    validatePackageHistory(pkg, packageLabel(pkg, index), errors);
    validatePackageReview(pkg, packageLabel(pkg, index), errors);
  });

  detectDependencyCycles(edges, packageById, errors);

  return { valid: errors.length === 0, errors };
}

export function generateStatus(board) {
  const validation = validateWorkboard(board);
  if (!validation.valid) {
    throw new WorkboardValidationError(validation.errors);
  }
  return renderStatus(board);
}

function oneLine(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

function tableCell(value) {
  return oneLine(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

function sortedPackages(board) {
  return [...board.packages].sort((left, right) => {
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });
}

function lastHistoryDate(pkg) {
  const last = pkg.history[pkg.history.length - 1];
  return last && isNonEmptyString(last.at) ? last.at : '—';
}

function pushList(lines, heading, packages, formatItem) {
  lines.push('', heading, '');
  if (packages.length === 0) {
    lines.push('- нет');
    return;
  }
  for (const pkg of packages) {
    lines.push(formatItem(pkg));
  }
}

function renderStatus(board) {
  const packages = sortedPackages(board);
  const milestones = new Map(board.milestones.map((milestone) => [milestone.id, milestone]));
  const currentMilestone = milestones.get(board.current_milestone);

  const counts = new Map(STATUS_SUMMARY_ORDER.map((status) => [status, 0]));
  for (const pkg of packages) {
    counts.set(pkg.status, (counts.get(pkg.status) ?? 0) + 1);
  }

  const lines = [
    '<!-- СГЕНЕРИРОВАНО из docs/WORKBOARD.yaml командой `pnpm status:generate`. НЕ РЕДАКТИРОВАТЬ ВРУЧНУЮ. -->',
    '# mlmvpn — STATUS',
    '',
    `> Сгенерировано из \`docs/WORKBOARD.yaml\` (updated_at: ${oneLine(board.updated_at)}). ` +
      'Не редактировать вручную: измените board и выполните `pnpm status:generate`.',
    '',
    `- Проект: ${oneLine(board.project)}`,
    `- Состояние: ${oneLine(board.state)}`,
    `- Текущий milestone: ${oneLine(currentMilestone.id)} — ${oneLine(currentMilestone.title)} ` +
      `(${oneLine(currentMilestone.status)})`,
    `- Пакетов: ${packages.length}`,
    '',
    '## Сводка по статусам',
    '',
    '| Статус | Пакетов |',
    '| --- | ---: |',
  ];

  for (const status of STATUS_SUMMARY_ORDER) {
    lines.push(`| ${status} | ${counts.get(status)} |`);
  }
  lines.push(`| Итого | ${packages.length} |`);

  lines.push(
    '',
    '## Пакеты',
    '',
    '| ID | Milestone | Title | Status | Зависимости | Review verdict |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const pkg of packages) {
    const dependencies =
      pkg.depends_on.length === 0 ? '—' : pkg.depends_on.map(tableCell).join(', ');
    const verdict = pkg.review.verdict ?? '—';
    lines.push(
      `| ${tableCell(pkg.id)} | ${tableCell(pkg.milestone)} | ${tableCell(pkg.title)} | ` +
        `${tableCell(pkg.status)} | ${dependencies} | ${tableCell(verdict)} |`,
    );
  }

  pushList(
    lines,
    '## В работе (in_progress)',
    packages.filter((pkg) => pkg.status === 'in_progress'),
    (pkg) =>
      `- ${oneLine(pkg.id)} — ${oneLine(pkg.title)} ` +
      `(owner: ${oneLine(pkg.owner)}; с ${oneLine(lastHistoryDate(pkg))})`,
  );

  pushList(
    lines,
    '## На ревью (in_review)',
    packages.filter((pkg) => pkg.status === 'in_review'),
    (pkg) =>
      `- ${oneLine(pkg.id)} — ${oneLine(pkg.title)} ` +
      `(owner: ${oneLine(pkg.owner)}; с ${oneLine(lastHistoryDate(pkg))})`,
  );

  pushList(
    lines,
    '## Заблокировано (blocked)',
    packages.filter((pkg) => pkg.status === 'blocked'),
    (pkg) =>
      `- ${oneLine(pkg.id)} — ${oneLine(pkg.title)} ` +
      `(причина: ${oneLine(pkg.blocked_reason)})`,
  );

  const activeMilestoneIds = new Set(
    board.milestones
      .filter((milestone) => milestone.status === 'active')
      .map((milestone) => milestone.id),
  );
  const doneIds = new Set(
    packages.filter((pkg) => pkg.status === 'done').map((pkg) => pkg.id),
  );
  const eligible = packages.filter((pkg) => {
    if (!activeMilestoneIds.has(pkg.milestone)) return false;
    if (pkg.status === 'ready') return true;
    if (pkg.status !== 'backlog') return false;
    return pkg.depends_on.every((dependency) => doneIds.has(dependency));
  });

  pushList(
    lines,
    '## Следующие eligible пакеты',
    eligible,
    (pkg) =>
      pkg.status === 'ready'
        ? `- ${oneLine(pkg.id)} — ${oneLine(pkg.title)} (ready)`
        : `- ${oneLine(pkg.id)} — ${oneLine(pkg.title)} (backlog; зависимости выполнены)`,
  );

  return `${lines.join('\n')}\n`;
}

function normalizeText(text) {
  let result = text;
  if (result.charCodeAt(0) === 0xfeff) result = result.slice(1);
  return result.replace(/\r\n/g, '\n');
}

function truncate(value, maxLength = 120) {
  if (value === undefined) return '<конец файла>';
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

function firstDifference(actual, expected) {
  const actualLines = actual.split('\n');
  const expectedLines = expected.split('\n');
  const total = Math.max(actualLines.length, expectedLines.length);
  for (let index = 0; index < total; index += 1) {
    if (actualLines[index] === expectedLines[index]) continue;
    const lineNumber = index + 1;
    if (expectedLines[index] === undefined) {
      return `лишняя строка ${lineNumber}: "${truncate(actualLines[index])}"`;
    }
    if (actualLines[index] === undefined) {
      return (
        `отсутствует строка ${lineNumber}: ожидалось ` +
        `"${truncate(expectedLines[index])}"`
      );
    }
    return (
      `строка ${lineNumber}: ожидалось "${truncate(expectedLines[index])}", ` +
      `получено "${truncate(actualLines[index])}"`
    );
  }
  return 'содержимое отличается';
}

export function checkStatusText(board, statusText, statusLabel = 'docs/STATUS.md') {
  const validation = validateWorkboard(board);
  if (!validation.valid) {
    return { valid: false, errors: validation.errors };
  }
  if (typeof statusText !== 'string') {
    return { valid: false, errors: [`${statusLabel}: файл отсутствует или не прочитан`] };
  }
  const expected = normalizeText(renderStatus(board));
  const actual = normalizeText(statusText);
  if (actual === expected) {
    return { valid: true, errors: [] };
  }
  return {
    valid: false,
    errors: [
      `${statusLabel} не совпадает с генерацией из WORKBOARD (drift): ` +
        `${firstDifference(actual, expected)}. Выполните pnpm status:generate.`,
    ],
  };
}
