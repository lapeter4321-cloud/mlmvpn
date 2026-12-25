import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REQUIRED_PACKAGE_FIELDS,
  parseWorkboard,
  validateWorkboard,
} from '../tools/workboard/workboard.mjs';
import {
  SHA_BASE,
  SHA_HEAD,
  cloneBoard,
  event,
  findPackage,
  makeBoard,
  makePackage,
  validBoard,
} from './workboard.fixtures.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const boardPath = join(rootDir, 'docs', 'WORKBOARD.yaml');

function currentBoard() {
  return parseWorkboard(readFileSync(boardPath, 'utf8'));
}

function errorsFor(board) {
  return validateWorkboard(board).errors;
}

function expectInvalid(board, pattern) {
  const result = validateWorkboard(board);
  expect(result.valid).toBe(false);
  expect(result.errors.join('\n')).toMatch(pattern);
}

describe('WORKBOARD validator', () => {
  test('accepts the current docs/WORKBOARD.yaml', () => {
    expect(validateWorkboard(currentBoard())).toEqual({ valid: true, errors: [] });
  });

  test('accepts the synthetic valid board', () => {
    expect(validateWorkboard(validBoard())).toEqual({ valid: true, errors: [] });
  });

  test('accepts M0-00 owner decision without technical review', () => {
    const board = currentBoard();
    const decision = findPackage(board, 'M0-00');
    expect(decision.type).toBe('decision');
    expect(decision.review.required).toBe(false);
    expect(validateWorkboard({ ...board, packages: [decision] })).toEqual({
      valid: true,
      errors: [],
    });
  });

  test('requires every mandatory package field', () => {
    for (const field of REQUIRED_PACKAGE_FIELDS) {
      const board = makeBoard([makePackage('P1')]);
      delete board.packages[0][field];
      const errors = errorsFor(board);
      expect(
        errors.some(
          (error) => error.startsWith('packages[0]') && error.includes(`.${field}`),
        ),
      ).toBe(true);
    }
  });

  test('requires core board fields', () => {
    for (const field of ['schema', 'project', 'state', 'updated_at', 'current_milestone']) {
      const board = validBoard();
      delete board[field];
      const errors = errorsFor(board);
      expect(errors.some((error) => error.startsWith(`${field}:`))).toBe(true);
    }
  });

  test('requires milestone fields', () => {
    for (const field of ['id', 'title', 'status', 'human_gate', 'goal', 'exit_criteria']) {
      const board = makeBoard([]);
      delete board.milestones[0][field];
      const errors = errorsFor(board);
      expect(
        errors.some(
          (error) => error.startsWith('milestones[0]') && error.includes(`.${field}`),
        ),
      ).toBe(true);
    }
  });

  test('requires a single active current milestone and valid references', () => {
    const missing = validBoard();
    missing.current_milestone = 'M9';
    expectInvalid(missing, /current_milestone[^\n]*M9/);

    const inactive = validBoard();
    inactive.milestones[0].status = 'planned';
    expectInvalid(inactive, /current_milestone[^\n]*active/);

    const twoActive = validBoard();
    twoActive.milestones[1].status = 'active';
    expectInvalid(twoActive, /active milestone[^\n]*не более одного/);

    const noGate = validBoard();
    noGate.milestones[0].human_gate = false;
    expectInvalid(noGate, /M0[^\n]*human_gate/);

    const unknownReference = validBoard();
    findPackage(unknownReference, 'T0-04').milestone = 'M9';
    expectInvalid(unknownReference, /T0-04[^\n]*неизвестный milestone[^\n]*M9/);
  });

  test('requires all packages of a done milestone to be done', () => {
    const unfinished = makeBoard([
      makePackage('P1', { milestone: 'M1', status: 'backlog' }),
    ]);
    unfinished.milestones[1].status = 'done';
    expectInvalid(unfinished, /M1[^\n]*status "done"[^\n]*P1/);

    const finished = makeBoard([
      makePackage('P1', {
        milestone: 'M1',
        type: 'decision',
        decider: 'owner',
        human_gate: true,
        status: 'done',
        owner: 'owner',
        evidence: ['owner accepted'],
        review: { required: false },
        history: [event('backlog', 'done', { by: 'owner' })],
      }),
    ]);
    finished.milestones[1].status = 'done';
    expect(errorsFor(finished)).toEqual([]);
  });

  test('rejects duplicate package and milestone ids', () => {
    expectInvalid(
      makeBoard([makePackage('P1'), makePackage('P1')]),
      /дублирующийся id "P1"/,
    );

    const board = validBoard();
    board.milestones.push({ ...board.milestones[1], id: 'M0' });
    expectInvalid(board, /дублирующийся id "M0"/);
  });

  test('rejects an unknown package status', () => {
    const board = validBoard();
    findPackage(board, 'T0-04').status = 'mystery';
    expectInvalid(board, /T0-04[^\n]*status[^\n]*mystery/);
  });

  test('rejects an unknown package type', () => {
    const board = validBoard();
    findPackage(board, 'T0-04').type = 'mystery';
    expectInvalid(board, /T0-04[^\n]*type[^\n]*mystery/);
  });

  test('rejects an unknown dependency', () => {
    const board = validBoard();
    findPackage(board, 'T0-04').depends_on.push('T9-99');
    expectInvalid(board, /T0-04[^\n]*неизвестная зависимость[^\n]*T9-99/);
  });

  test('rejects a self-dependency', () => {
    const board = validBoard();
    findPackage(board, 'T0-04').depends_on.push('T0-04');
    expectInvalid(board, /T0-04[^\n]*не может зависеть от себя/);
  });

  test('rejects a dependency cycle', () => {
    const board = makeBoard([
      makePackage('P1'),
      makePackage('P2', { depends_on: ['P1'] }),
    ]);
    findPackage(board, 'P1').depends_on.push('P2');
    expectInvalid(board, /цикл зависимостей[^\n]*P1[^\n]*P2[^\n]*P1/);
  });

  test('rejects started packages with unfinished dependencies', () => {
    const board = makeBoard([
      makePackage('P1', {
        status: 'in_progress',
        inputs: ['input'],
        history: [event('backlog', 'ready'), event('ready', 'in_progress')],
        depends_on: ['P2'],
      }),
      makePackage('P2', { status: 'backlog' }),
    ]);
    expectInvalid(board, /P1[^\n]*P2[^\n]*требуется "done"/);
  });

  test('rejects an invalid history transition', () => {
    const board = makeBoard([
      makePackage('P1', {
        status: 'in_review',
        inputs: ['input'],
        history: [event('backlog', 'ready'), event('ready', 'in_review')],
      }),
    ]);
    expectInvalid(
      board,
      /P1[^\n]*history\[1\][^\n]*недопустимый переход[^\n]*ready[^\n]*in_review/,
    );
  });

  test('rejects backlog -> done for non-decision packages', () => {
    const board = makeBoard([
      makePackage('P1', {
        status: 'done',
        inputs: ['input'],
        history: [event('backlog', 'done')],
        review: {
          required: true,
          reviewer: 'reviewer-1',
          verdict: 'APPROVE',
          base_sha: SHA_BASE,
          head_sha: SHA_HEAD,
          approved_sha: SHA_HEAD,
          ci_run: 'CI run 1',
        },
      }),
    ]);
    expectInvalid(
      board,
      /P1[^\n]*недопустимый переход[^\n]*backlog[^\n]*done/,
    );
  });

  test('allows backlog -> done only for owner-gated decision', () => {
    const board = makeBoard([
      makePackage('D1', {
        type: 'decision',
        decider: 'owner',
        human_gate: true,
        status: 'done',
        owner: 'owner',
        evidence: ['technical review passed'],
        history: [event('backlog', 'done')],
        review: {
          required: true,
          reviewer: 'reviewer-1',
          verdict: 'APPROVE',
          base_sha: SHA_BASE,
          head_sha: SHA_HEAD,
          approved_sha: SHA_HEAD,
          ci_run: 'CI run 1',
        },
      }),
    ]);
    expectInvalid(
      board,
      /D1[^\n]*недопустимый переход[^\n]*backlog[^\n]*done/,
    );
  });

  test('accepts blocked with a reason and rejects blocked without one', () => {
    const board = makeBoard([
      makePackage('P1', {
        type: 'research',
        status: 'blocked',
        blocked_reason: 'waiting for access',
        history: [event('backlog', 'blocked')],
      }),
    ]);
    expect(errorsFor(board)).toEqual([]);

    const withoutReason = cloneBoard(board);
    findPackage(withoutReason, 'P1').blocked_reason = null;
    expectInvalid(withoutReason, /P1[^\n]*blocked_reason/);
  });

  test('returns from blocked only to the state before blocking', () => {
    const fromBacklog = makeBoard([
      makePackage('P1', {
        status: 'backlog',
        history: [event('backlog', 'blocked'), event('blocked', 'backlog')],
      }),
    ]);
    expect(errorsFor(fromBacklog)).toEqual([]);

    const fromReady = makeBoard([
      makePackage('P1', {
        status: 'ready',
        history: [
          event('backlog', 'ready'),
          event('ready', 'blocked'),
          event('blocked', 'ready'),
        ],
      }),
    ]);
    expect(errorsFor(fromReady)).toEqual([]);

    const fromInProgress = makeBoard([
      makePackage('P1', {
        status: 'in_progress',
        inputs: ['input'],
        history: [
          event('backlog', 'ready'),
          event('ready', 'in_progress'),
          event('in_progress', 'blocked'),
          event('blocked', 'in_progress'),
        ],
      }),
    ]);
    expect(errorsFor(fromInProgress)).toEqual([]);

    const reviewEvidence = {
      required: true,
      reviewer: 'reviewer-1',
      verdict: 'APPROVE',
      base_sha: SHA_BASE,
      head_sha: SHA_HEAD,
      approved_sha: SHA_HEAD,
      ci_run: 'CI run 1',
    };

    const blockedThenMerged = makeBoard([
      makePackage('P1', {
        status: 'merged',
        inputs: ['input'],
        review: reviewEvidence,
        history: [event('backlog', 'blocked'), event('blocked', 'merged')],
      }),
    ]);
    expectInvalid(
      blockedThenMerged,
      /P1[^\n]*history\[1\][^\n]*blocked[^\n]*merged/,
    );

    const readyBlockedApproved = makeBoard([
      makePackage('P1', {
        status: 'approved',
        inputs: ['input'],
        review: reviewEvidence,
        history: [
          event('backlog', 'ready'),
          event('ready', 'blocked'),
          event('blocked', 'approved'),
        ],
      }),
    ]);
    expectInvalid(
      readyBlockedApproved,
      /P1[^\n]*history\[2\][^\n]*blocked[^\n]*approved/,
    );

    const returnToApproved = makeBoard([
      makePackage('P1', {
        status: 'approved',
        inputs: ['input'],
        review: reviewEvidence,
        history: [
          event('backlog', 'ready'),
          event('ready', 'in_progress'),
          event('in_progress', 'in_review'),
          event('in_review', 'approved', { by: 'reviewer-1' }),
          event('approved', 'blocked'),
          event('blocked', 'approved'),
        ],
      }),
    ]);
    expect(errorsFor(returnToApproved)).toEqual([]);
  });

  test.each([
    ['missing reviewer', (pkg) => { pkg.review.reviewer = null; }, /T0-01[^\n]*review\.reviewer/],
    [
      'non-APPROVE verdict',
      (pkg) => { pkg.review.verdict = 'CHANGES_REQUESTED'; },
      /T0-01[^\n]*verdict[^\n]*APPROVE/,
    ],
    ['missing approved_sha', (pkg) => { pkg.review.approved_sha = null; }, /T0-01[^\n]*approved_sha/],
    ['invalid approved_sha', (pkg) => { pkg.review.approved_sha = 'abc'; }, /T0-01[^\n]*approved_sha/],
    ['invalid base_sha', (pkg) => { pkg.review.base_sha = 'not-a-sha'; }, /T0-01[^\n]*base_sha/],
    ['invalid head_sha', (pkg) => { pkg.review.head_sha = 'not-a-sha'; }, /T0-01[^\n]*head_sha/],
    ['empty ci_run', (pkg) => { pkg.review.ci_run = '   '; }, /T0-01[^\n]*ci_run/],
    ['missing review object', (pkg) => { delete pkg.review; }, /T0-01[^\n]*review/],
    ['empty evidence', (pkg) => { pkg.evidence = []; }, /T0-01[^\n]*evidence/],
  ])('rejects done package with %s', (_label, mutate, pattern) => {
    const board = validBoard();
    mutate(findPackage(board, 'T0-01'));
    expectInvalid(board, pattern);
  });

  test('rejects done without technical review for a non-decision package', () => {
    const board = validBoard();
    const pkg = findPackage(board, 'T0-01');
    pkg.review = {
      required: false,
      reviewer: null,
      verdict: null,
      base_sha: null,
      head_sha: null,
      approved_sha: null,
      ci_run: null,
    };
    expectInvalid(board, /T0-01[^\n]*review\.required[^\n]*owner-gated decision/);
  });

  test('rejects owner decision done without owner records', () => {
    const noOwnerHistory = validBoard();
    findPackage(noOwnerHistory, 'T0-00').history[0].by = 'orchestrator';
    expectInvalid(noOwnerHistory, /T0-00[^\n]*history[^\n]*owner/);

    const noDecider = validBoard();
    findPackage(noDecider, 'T0-00').decider = 'orchestrator';
    expectInvalid(noDecider, /T0-00[^\n]*decider/);

    const noEvidence = validBoard();
    findPackage(noEvidence, 'T0-00').evidence = [];
    expectInvalid(noEvidence, /T0-00[^\n]*evidence/);
  });

  test.each(['approved', 'merged'])(
    'rejects non-decision %s package with review.required=false',
    (status) => {
      const history = [
        event('backlog', 'ready'),
        event('ready', 'in_progress'),
        event('in_progress', 'in_review'),
        event('in_review', 'approved'),
      ];
      if (status === 'merged') history.push(event('approved', 'merged'));

      const board = makeBoard([
        makePackage('P1', {
          type: 'feature',
          status,
          inputs: ['input'],
          evidence: ['owner evidence'],
          history,
          review: {
            required: false,
            reviewer: null,
            verdict: null,
            base_sha: null,
            head_sha: null,
            approved_sha: null,
            ci_run: null,
          },
        }),
      ]);
      expectInvalid(
        board,
        /P1[^\n]*review\.required[^\n]*owner-gated decision/,
      );
    },
  );

  test.each(['approved', 'merged'])(
    'requires full review evidence for non-decision %s package',
    (status) => {
      const history = [
        event('backlog', 'ready'),
        event('ready', 'in_progress'),
        event('in_progress', 'in_review'),
        event('in_review', 'approved'),
      ];
      if (status === 'merged') history.push(event('approved', 'merged'));

      const board = makeBoard([
        makePackage('P1', {
          type: 'feature',
          status,
          inputs: ['input'],
          history,
          review: {
            required: true,
            reviewer: null,
            verdict: null,
            base_sha: null,
            head_sha: null,
            approved_sha: null,
            ci_run: null,
          },
        }),
      ]);
      const result = validateWorkboard(board);
      expect(result.valid).toBe(false);
      const text = result.errors.join('\n');
      expect(text).toMatch(/P1[^\n]*review\.reviewer/);
      expect(text).toMatch(/P1[^\n]*review\.verdict/);
      expect(text).toMatch(/P1[^\n]*review\.approved_sha/);
      expect(text).toMatch(/P1[^\n]*review\.ci_run/);
    },
  );

  test('accepts owner-gated decision without technical review at final statuses', () => {
    const approvedHistory = [
      event('backlog', 'ready'),
      event('ready', 'in_progress'),
      event('in_progress', 'in_review'),
      event('in_review', 'approved', { by: 'owner' }),
    ];
    const build = (status, history) =>
      makeBoard([
        makePackage('D1', {
          type: 'decision',
          decider: 'owner',
          human_gate: true,
          status,
          owner: 'owner',
          evidence: ['owner accepted'],
          history,
          review: { required: false },
        }),
      ]);

    expect(errorsFor(build('approved', approvedHistory))).toEqual([]);
    expect(
      errorsFor(build('merged', [...approvedHistory, event('approved', 'merged')])),
    ).toEqual([]);
    expect(
      errorsFor(
        build('done', [
          ...approvedHistory,
          event('approved', 'merged'),
          event('merged', 'done'),
        ]),
      ),
    ).toEqual([]);
  });

  test('requires owner evidence and owner approval for owner-gated decision', () => {
    const approvedHistory = [
      event('backlog', 'ready'),
      event('ready', 'in_progress'),
      event('in_progress', 'in_review'),
      event('in_review', 'approved', { by: 'owner' }),
    ];
    const build = (overrides) =>
      makeBoard([
        makePackage('D1', {
          type: 'decision',
          decider: 'owner',
          human_gate: true,
          status: 'approved',
          owner: 'owner',
          evidence: ['owner accepted'],
          history: approvedHistory,
          review: { required: false },
          ...overrides,
        }),
      ]);

    expectInvalid(build({ evidence: [] }), /D1[^\n]*evidence/);

    const noOwnerApproval = build({});
    findPackage(noOwnerApproval, 'D1').history[3].by = 'orchestrator';
    expectInvalid(noOwnerApproval, /D1[^\n]*history\[3\][^\n]*owner/);
  });

  test('cross-checks review evidence against SHAs and approval history', () => {
    const mismatch = validBoard();
    findPackage(mismatch, 'T0-01').review.head_sha = SHA_BASE;
    expectInvalid(mismatch, /T0-01[^\n]*approved_sha[^\n]*head_sha/);

    const wrongReviewer = validBoard();
    const wrongReviewerPkg = findPackage(wrongReviewer, 'T0-01');
    const approvalIndex = wrongReviewerPkg.history.findIndex(
      (item) => item.to === 'approved',
    );
    wrongReviewerPkg.history[approvalIndex].by = 'someone-else';
    expectInvalid(
      wrongReviewer,
      new RegExp(`T0-01[^\\n]*history\\[${approvalIndex}\\]\\.by[^\\n]*reviewer`),
    );

    const badVerdict = validBoard();
    const badVerdictPkg = findPackage(badVerdict, 'T0-01');
    const badVerdictIndex = badVerdictPkg.history.findIndex(
      (item) => item.to === 'approved',
    );
    badVerdictPkg.history[badVerdictIndex].verdict = 'CHANGES_REQUESTED';
    expectInvalid(
      badVerdict,
      new RegExp(`T0-01[^\\n]*history\\[${badVerdictIndex}\\]\\.verdict[^\\n]*APPROVE`),
    );

    const goodVerdict = validBoard();
    const goodVerdictPkg = findPackage(goodVerdict, 'T0-01');
    goodVerdictPkg.history.find((item) => item.to === 'approved').verdict = 'APPROVE';
    expect(errorsFor(goodVerdict)).toEqual([]);
  });

  test.each(['at', 'by', 'reason', 'ref'])(
    'rejects a history event without %s',
    (field) => {
      const board = validBoard();
      const history = findPackage(board, 'T0-01').history;
      delete history[0][field];
      expectInvalid(board, new RegExp(`T0-01[^\\n]*history\\[0\\]\\.${field}`));
    },
  );

  test('rejects discontinuous history and a wrong final status', () => {
    const noStart = makeBoard([
      makePackage('P1', {
        status: 'ready',
        history: [event('ready', 'ready')],
      }),
    ]);
    expectInvalid(noStart, /P1[^\n]*история должна начинаться с "backlog"/);

    const broken = makeBoard([
      makePackage('P1', {
        status: 'in_review',
        inputs: ['input'],
        history: [event('backlog', 'ready'), event('in_progress', 'in_review')],
      }),
    ]);
    expectInvalid(broken, /P1[^\n]*разрыв истории/);

    const wrongEnd = makeBoard([
      makePackage('P1', {
        status: 'ready',
        history: [event('backlog', 'ready'), event('ready', 'in_progress')],
      }),
    ]);
    expectInvalid(wrongEnd, /P1[^\n]*последний "to"[^\n]*ready/);
  });

  test('requires inputs for non-decision packages from in_progress onward', () => {
    const withoutInputs = makeBoard([
      makePackage('P1', {
        status: 'in_progress',
        history: [event('backlog', 'ready'), event('ready', 'in_progress')],
      }),
    ]);
    expectInvalid(withoutInputs, /P1[^\n]*inputs/);

    const decision = makeBoard([
      makePackage('P1', {
        type: 'decision',
        decider: 'owner',
        status: 'in_progress',
        history: [event('backlog', 'ready'), event('ready', 'in_progress')],
      }),
    ]);
    expect(errorsFor(decision)).toEqual([]);
  });
});
