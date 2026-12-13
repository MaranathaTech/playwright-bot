import { createRequire } from 'module';
import { Command } from 'commander';
import { exploreCommand } from './commands/explore.js';
import { initCommand } from './commands/init.js';
import { generateCommand } from './commands/generate.js';
import { generatePageCommand } from './commands/generate-page.js';
import { checkCommand } from './commands/check.js';
import { serveCommand } from './commands/serve.js';

export function createProgram(): Command {
  const program = new Command();

  program
    .name('playwright-bot')
    .description('AI-powered Playwright test generator')
    .version((createRequire(import.meta.url)('../package.json') as { version: string }).version);

  program
    .command('explore <url>')
    .description('Explore a website and generate Playwright tests')
    .option('--depth <depth>', 'Exploration depth: 1 or 2 (default: config file, else 1)')
    .option('--max-pages <n>', 'Maximum pages to explore (default: config file, else 20)')
    .option('--output <dir>', 'Output directory for test files (default: config file, else ./tests/generated)')
    .option('--provider <provider>', 'AI provider: anthropic, openai, ollama (default: config file, else anthropic)')
    .option('--model <model>', 'Override model name')
    .option('--headed', 'Show browser window')
    .option('--auth-state <path>', 'Path to storageState.json')
    .option('--include <patterns>', 'URL patterns to include (comma-separated)')
    .option('--exclude <patterns>', 'URL patterns to exclude (comma-separated)')
    .option('--dry-run', 'Explore without writing test files', false)
    .option('--run-tests', 'Run each generated test against the site and repair failures (executes real actions)', false)
    .option('--config <path>', 'Path to config file')
    .action(exploreCommand);

  program
    .command('init')
    .description('Scaffold a playwright-bot.config.ts configuration file')
    .action(initCommand);

  program
    .command('generate <report>')
    .description('Regenerate test files from a saved exploration report')
    .option('--output <dir>', 'Output directory for test files', './tests/generated')
    .option('--provider <provider>', 'AI provider', 'anthropic')
    .option('--model <model>', 'Override model name')
    .action(generateCommand);

  program
    .command('generate-page <url>')
    .description('Analyze a single URL and generate its test')
    .option('--depth <depth>', 'Exploration depth: 1 or 2 (default: config file, else 1)')
    .option('--output <dir>', 'Output directory for test files (default: config file, else ./tests/generated)')
    .option('--provider <provider>', 'AI provider: anthropic, openai, ollama (default: config file, else anthropic)')
    .option('--model <model>', 'Override model name')
    .option('--headed', 'Show browser window')
    .option('--auth-state <path>', 'Path to storageState.json')
    .option('--update', 'Overwrite existing test file', false)
    .option('--dry-run', 'Analyze without writing files', false)
    .option('--run-tests', 'Run the generated test against the site and repair failures (executes real actions)', false)
    .option('--config <path>', 'Path to config file')
    .action(generatePageCommand);

  program
    .command('check [url]')
    .description('Check test freshness against live ARIA snapshots')
    .option('--output <dir>', 'Output directory for test files', './tests/generated')
    .option('--provider <provider>', 'AI provider — used with --fix', 'anthropic')
    .option('--model <model>', 'Override model name')
    .option('--headed', 'Show browser window', false)
    .option('--auth-state <path>', 'Path to storageState.json')
    .option('--fix', 'Auto-regenerate stale tests', false)
    .option('--threshold <n>', 'Similarity threshold 0-1', '0.9')
    .option('--config <path>', 'Path to config file')
    .action(checkCommand);

  program
    .command('serve')
    .description('Start WebSocket server for the React dev panel')
    .option('--port <port>', 'Server port', '3100')
    .option('--host <host>', 'Interface to bind (use 0.0.0.0 only on trusted networks)', '127.0.0.1')
    .option('--allow-origin <origins>', 'Extra browser origins allowed to connect (comma-separated); localhost is always allowed')
    .action(serveCommand);

  return program;
}
