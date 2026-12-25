export const TEST_DATE = '2026-12-25';
export const SHA_BASE = 'a'.repeat(40);
export const SHA_HEAD = 'b'.repeat(40);

export function event(from, to, overrides = {}) {
  return {
    from,
    to,
    at: TEST_DATE,
    by: 'orchestrator',
    reason: `${from} -> ${to}`,
    ref: 'test',
    ...overrides,
  };
}

export function makePackage(id, overrides = {}) {
  const base = {
    id,
    milestone: 'M0',
    title: `Package ${id}`,
    type: 'foundation',
    status: 'backlog',
    depends_on: [],
    goal: 'Test goal',
    scope_in: ['scope in'],
    scope_out: ['scope out'],
    deliverables: ['deliverable'],
    write_scope: ['src/'],
    acceptance: ['acceptance'],
    tests: ['test'],
    evidence: ['evidence'],
    risk: 'test risk',
    owner: 'orchestrator',
    critical: false,
    human_gate: false,
    blocked_reason: null,
    history: [],
    review: {
      required: true,
      reviewer: null,
      verdict: null,
      base_sha: null,
      head_sha: null,
      approved_sha: null,
      ci_run: null,
    },
  };

  const pkg = {
    ...base,
    ...overrides,
    depends_on: [...(overrides.depends_on ?? [])],
    history: (overrides.history ?? []).map((item) => ({ ...item })),
    review: { ...base.review, ...(overrides.review ?? {}) },
  };
  if (overrides.inputs === undefined) {
    delete pkg.inputs;
  } else {
    pkg.inputs = [...overrides.inputs];
  }
  return pkg;
}

export function makeBoard(packages = [], overrides = {}) {
  return {
    schema: 1,
    project: 'fixture',
    state: 'active',
    updated_at: TEST_DATE,
    current_milestone: 'M0',
    rules: ['docs/INDEX.md'],
    milestones: [
      {
        id: 'M0',
        title: 'Foundation',
        status: 'active',
        human_gate: true,
        goal: 'Milestone goal',
        exit_criteria: ['Milestone done'],
      },
      {
        id: 'M1',
        title: 'Next',
        status: 'planned',
        human_gate: true,
        goal: 'Next goal',
        exit_criteria: ['Next done'],
      },
    ],
    packages,
    ...overrides,
  };
}

export function ownerDecision(overrides = {}) {
  return makePackage('T0-00', {
    type: 'decision',
    status: 'done',
    owner: 'owner',
    decider: 'owner',
    human_gate: true,
    evidence: ['Owner accepted the decision.'],
    history: [
      event('backlog', 'done', {
        by: 'owner',
        reason: 'owner accepted',
        ref: 'chat',
      }),
    ],
    review: { required: false },
    ...overrides,
  });
}

export function reviewedDone(overrides = {}) {
  return makePackage('T0-01', {
    type: 'foundation',
    status: 'done',
    depends_on: ['T0-00'],
    inputs: ['docs/INDEX.md'],
    evidence: ['CI run 1'],
    history: [
      event('backlog', 'ready'),
      event('ready', 'in_progress'),
      event('in_progress', 'in_review'),
      event('in_review', 'approved', { by: 'reviewer-1', reason: 'APPROVE' }),
      event('approved', 'merged'),
      event('merged', 'done'),
    ],
    review: {
      required: true,
      reviewer: 'reviewer-1',
      verdict: 'APPROVE',
      base_sha: SHA_BASE,
      head_sha: SHA_HEAD,
      approved_sha: SHA_HEAD,
      ci_run: 'CI run 1',
    },
    ...overrides,
  });
}

export function validBoard() {
  return makeBoard([
    ownerDecision(),
    reviewedDone(),
    makePackage('T0-02', {
      type: 'feature',
      status: 'ready',
      depends_on: ['T0-01'],
      history: [event('backlog', 'ready')],
    }),
    makePackage('T0-03', {
      type: 'feature',
      status: 'in_progress',
      depends_on: ['T0-01'],
      inputs: ['docs/INDEX.md'],
      history: [event('backlog', 'ready'), event('ready', 'in_progress')],
    }),
    makePackage('T0-04', {
      type: 'research',
      status: 'backlog',
      depends_on: ['T0-00'],
    }),
    makePackage('T0-05', {
      type: 'ops',
      status: 'backlog',
      depends_on: ['T0-03'],
    }),
  ]);
}

export function findPackage(board, id) {
  const pkg = board.packages.find((candidate) => candidate.id === id);
  if (!pkg) throw new Error(`Fixture package not found: ${id}`);
  return pkg;
}

export function cloneBoard(board) {
  return JSON.parse(JSON.stringify(board));
}
