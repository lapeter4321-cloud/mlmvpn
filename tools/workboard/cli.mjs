import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

import {
  WorkboardParseError,
  WorkboardValidationError,
  checkStatusText,
  generateStatus,
  parseWorkboard,
  validateWorkboard,
} from './workboard.mjs';

const DEFAULT_BOARD = 'docs/WORKBOARD.yaml';
const DEFAULT_STATUS = 'docs/STATUS.md';

const USAGE = [
  'Использование:',
  '  node tools/workboard/cli.mjs validate [--board <путь>]',
  '  node tools/workboard/cli.mjs generate [--board <путь>] [--status <путь>]',
  '  node tools/workboard/cli.mjs check [--board <путь>] [--status <путь>]',
  '',
  `По умолчанию: --board ${DEFAULT_BOARD}, --status ${DEFAULT_STATUS}.`,
].join('\n');

function parseArguments(argv) {
  const args = [...argv];
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    return { help: true };
  }

  const command = args.shift();
  if (!['validate', 'generate', 'check'].includes(command)) {
    return { error: `неизвестная команда "${command}"` };
  }

  const options = {};
  while (args.length > 0) {
    const argument = args.shift();
    let name = argument;
    let value;
    if (argument.startsWith('--board=') || argument.startsWith('--status=')) {
      const separator = argument.indexOf('=');
      name = argument.slice(0, separator);
      value = argument.slice(separator + 1);
    } else if (argument === '--board' || argument === '--status') {
      value = args.shift();
    } else {
      return { error: `неизвестный аргумент "${argument}"` };
    }
    if (value === undefined || value === '') {
      return { error: `для ${name} требуется путь` };
    }
    options[name.slice(2)] = value;
  }

  return { command, options };
}

function printValidationErrors(errors) {
  process.stderr.write(`WORKBOARD INVALID: найдено ошибок: ${errors.length}:\n`);
  for (const error of errors) {
    process.stderr.write(`  - ${error}\n`);
  }
}

function readBoard(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`не удалось прочитать board ${path}: ${detail}`, { cause: error });
  }
  return parseWorkboard(text);
}

function runValidate(board, boardPath) {
  const result = validateWorkboard(board);
  if (!result.valid) {
    printValidationErrors(result.errors);
    return 1;
  }
  process.stdout.write(
    `WORKBOARD OK: ${board.milestones.length} milestones, ${board.packages.length} packages ` +
      `(${boardPath}).\n`,
  );
  return 0;
}

function runGenerate(board, boardPath, statusPath) {
  const result = validateWorkboard(board);
  if (!result.valid) {
    printValidationErrors(result.errors);
    return 1;
  }
  const output = generateStatus(board);
  try {
    writeFileSync(statusPath, output, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`STATUS WRITE ERROR: не удалось записать ${statusPath}: ${detail}\n`);
    return 1;
  }
  process.stdout.write(`STATUS generated: ${statusPath} (from ${boardPath}).\n`);
  return 0;
}

function runCheck(board, boardPath, statusPath) {
  const result = validateWorkboard(board);
  if (!result.valid) {
    printValidationErrors(result.errors);
    return 1;
  }
  let statusText;
  try {
    statusText = readFileSync(statusPath, 'utf8');
  } catch {
    process.stderr.write(
      `STATUS CHECK FAILED: не удалось прочитать ${statusPath}. ` +
        'Выполните pnpm status:generate.\n',
    );
    return 1;
  }
  const check = checkStatusText(board, statusText, statusPath);
  if (!check.valid) {
    process.stderr.write('STATUS CHECK FAILED:\n');
    for (const error of check.errors) {
      process.stderr.write(`  - ${error}\n`);
    }
    return 1;
  }
  process.stdout.write(`STATUS OK: ${statusPath} соответствует ${boardPath}.\n`);
  return 0;
}

function main(argv) {
  const parsed = parseArguments(argv);
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (parsed.error) {
    process.stderr.write(`Ошибка аргументов: ${parsed.error}\n\n${USAGE}\n`);
    return 2;
  }

  const boardPath = parsed.options.board ?? DEFAULT_BOARD;
  const statusPath = parsed.options.status ?? DEFAULT_STATUS;

  try {
    const board = readBoard(boardPath);
    if (parsed.command === 'validate') return runValidate(board, boardPath);
    if (parsed.command === 'generate') return runGenerate(board, boardPath, statusPath);
    return runCheck(board, boardPath, statusPath);
  } catch (error) {
    if (error instanceof WorkboardParseError) {
      process.stderr.write(`WORKBOARD PARSE ERROR: ${error.message}\n`);
      return 1;
    }
    if (error instanceof WorkboardValidationError) {
      printValidationErrors(error.errors);
      return 1;
    }
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Ошибка: ${detail}\n`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
