import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

import {
  checkStatusText,
  generateStatus,
  parseWorkboard,
} from '../tools/workboard/workboard.mjs';
import {
  cloneBoard,
  findPackage,
  validBoard,
} from './workboard.fixtures.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const boardPath = join(rootDir, 'docs', 'WORKBOARD.yaml');
const cliPath = join(rootDir, 'tools', 'workboard', 'cli.mjs');

function currentBoard() {
  return parseWorkboard(readFileSync(boardPath, 'utf8'));
}

describe('STATUS generator', () => {
  test('is deterministic and independent of package ordering', () => {
    const board = validBoard();
    const first = generateStatus(board);
    expect(generateStatus(cloneBoard(board))).toBe(first);
    expect(generateStatus({ ...board, packages: [...board.packages].reverse() })).toBe(first);
  });

  test('renders warning, summary, package table and required lists', () => {
    const board = validBoard();
    const status = generateStatus(board);

    expect(status).toContain('НЕ РЕДАКТИРОВАТЬ ВРУЧНУЮ');
    expect(status).toContain('Не редактировать вручную');
    expect(status).toContain('updated_at: 2026-12-25');
    expect(status).toContain('## Сводка по статусам');
    expect(status).toContain('| backlog | 2 |');
    expect(status).toContain('| ready | 1 |');
    expect(status).toContain('| in_progress | 1 |');
    expect(status).toContain('| done | 2 |');
    expect(status).toContain('| T0-01 | M0 | Package T0-01 | done | T0-00 | APPROVE |');
    expect(status).toContain('## В работе (in_progress)');
    expect(status).toContain(
      '- T0-03 — Package T0-03 (owner: orchestrator; с 2026-12-25)',
    );
    expect(status).toContain('## На ревью (in_review)');
    expect(status).toContain('## Заблокировано (blocked)');
    expect(status).toContain('## Следующие eligible пакеты');

    const eligibleSection = status.slice(status.indexOf('## Следующие eligible пакеты'));
    expect(eligibleSection).toContain('- T0-02 — Package T0-02 (ready)');
    expect(eligibleSection).toContain(
      '- T0-04 — Package T0-04 (backlog; зависимости выполнены)',
    );
    expect(eligibleSection).not.toContain('T0-05');
    expect(eligibleSection).not.toContain('T0-01');
  });

  test('generates STATUS from the current board and accepts it', () => {
    const board = currentBoard();
    const status = generateStatus(board);
    expect(status).toContain('НЕ РЕДАКТИРОВАТЬ ВРУЧНУЮ');
    expect(checkStatusText(board, status)).toEqual({ valid: true, errors: [] });
  });
});

describe('STATUS drift check', () => {
  test('normalizes line endings and detects drift', () => {
    const board = validBoard();
    const status = generateStatus(board);

    expect(checkStatusText(board, status)).toEqual({ valid: true, errors: [] });
    expect(checkStatusText(board, status.replace(/\n/g, '\r\n'))).toEqual({
      valid: true,
      errors: [],
    });

    const stale = status.replace('| ready | 1 |', '| ready | 0 |');
    const drift = checkStatusText(board, stale);
    expect(drift.valid).toBe(false);
    expect(drift.errors.join('\n')).toMatch(/drift/);

    const extra = checkStatusText(board, `${status}лишняя строка\n`);
    expect(extra.valid).toBe(false);
  });

  test('reports missing STATUS text', () => {
    const result = checkStatusText(validBoard(), null);
    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toMatch(/STATUS\.md/);
  });

  test('validates the board before comparing STATUS', () => {
    const board = validBoard();
    findPackage(board, 'T0-04').status = 'mystery';
    const result = checkStatusText(board, 'anything');
    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toMatch(/T0-04[^\n]*mystery/);
  });
});

describe('workboard CLI', () => {
  test('supports --board/--status, detects drift and rejects invalid boards', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'mlmvpn-workboard-'));
    try {
      const boardFile = join(tempDir, 'WORKBOARD.yaml');
      const statusFile = join(tempDir, 'STATUS.md');
      const board = validBoard();
      writeFileSync(boardFile, stringify(board), 'utf8');

      const expected = generateStatus(validBoard());
      const generated = spawnSync(
        process.execPath,
        [cliPath, 'generate', '--board', boardFile, '--status', statusFile],
        { encoding: 'utf8' },
      );
      expect(generated.status).toBe(0);
      expect(readFileSync(statusFile, 'utf8')).toBe(expected);

      const validated = spawnSync(
        process.execPath,
        [cliPath, 'validate', `--board=${boardFile}`],
        { encoding: 'utf8' },
      );
      expect(validated.status).toBe(0);
      expect(validated.stdout).toContain('WORKBOARD OK');

      const checked = spawnSync(
        process.execPath,
        [cliPath, 'check', '--board', boardFile, '--status', statusFile],
        { encoding: 'utf8' },
      );
      expect(checked.status).toBe(0);
      expect(checked.stdout).toContain('STATUS OK');

      writeFileSync(statusFile, `${expected}ручная правка\n`, 'utf8');
      const drifted = spawnSync(
        process.execPath,
        [cliPath, 'check', '--board', boardFile, '--status', statusFile],
        { encoding: 'utf8' },
      );
      expect(drifted.status).toBe(1);
      expect(drifted.stderr).toContain('STATUS CHECK FAILED');
      expect(drifted.stderr).toContain('drift');

      const invalidBoard = validBoard();
      findPackage(invalidBoard, 'T0-04').status = 'mystery';
      const invalidBoardFile = join(tempDir, 'INVALID.yaml');
      writeFileSync(invalidBoardFile, stringify(invalidBoard), 'utf8');
      const invalid = spawnSync(
        process.execPath,
        [cliPath, 'validate', '--board', invalidBoardFile],
        { encoding: 'utf8' },
      );
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain('WORKBOARD INVALID');
      expect(invalid.stderr).toContain('mystery');

      const missingStatus = spawnSync(
        process.execPath,
        [
          cliPath,
          'check',
          '--board',
          boardFile,
          '--status',
          join(tempDir, 'MISSING.md'),
        ],
        { encoding: 'utf8' },
      );
      expect(missingStatus.status).toBe(1);
      expect(missingStatus.stderr).toContain('STATUS CHECK FAILED');

      const usage = spawnSync(process.execPath, [cliPath], { encoding: 'utf8' });
      expect(usage.status).toBe(0);
      expect(usage.stdout).toContain('Использование');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
