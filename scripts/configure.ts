import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

type Environment = Record<string, string>;

const examplePath = '.env.example';
const localPath = '.env.local';

function parseEnv(contents: string): Environment {
  return Object.fromEntries(
    contents
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/))
      .filter((match): match is RegExpMatchArray => match !== null)
      .map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, '')]),
  );
}

function renderEnv(example: string, values: Environment): string {
  return example
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
      if (!match || values[match[1]] === undefined) return line;
      return `${match[1]}=${values[match[1]]}`;
    })
    .join('\n')
    .replace(/\n*$/, '\n');
}

function positiveInteger(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function suggestedJobLimit(values: Environment): number {
  const llmCallsPerJob = 40;
  const searchCreditsPerJob = 20 * positiveInteger(values.SEARCH_CREDITS_PER_QUERY || '1');
  const llmBudget = Math.floor(
    positiveInteger(values.LLM_DAILY_REQUEST_LIMIT) / llmCallsPerJob,
  );
  const searchBudget = Math.floor(
    Math.min(
      positiveInteger(values.SEARCH_DAILY_LIMIT),
      Math.floor(positiveInteger(values.SEARCH_MONTHLY_LIMIT) / 30),
    ) / searchCreditsPerJob,
  );
  return Math.max(0, Math.min(llmBudget, searchBudget));
}

async function main(): Promise<void> {
  if (!existsSync(examplePath)) {
    throw new Error(`Missing ${examplePath}`);
  }

  const prompts = createInterface({ input, output });
  const target = (
    await prompts.question('Target (local/deployed) [local]: ')
  ).trim().toLowerCase() || 'local';
  if (target !== 'local' && target !== 'deployed') {
    prompts.close();
    throw new Error('Target must be local or deployed.');
  }

  const example = readFileSync(examplePath, 'utf8');
  const existing = existsSync(localPath)
    ? parseEnv(readFileSync(localPath, 'utf8'))
    : {};
  const values = { ...parseEnv(example), ...existing, DEPLOYMENT_MODE: 'free' };

  if (target === 'local') {
    values.APP_ENV = 'development';
    values.DATABASE_URL ||= 'postgresql://e2ecg:e2ecg@localhost:5432/e2ecg';
    values.DATABASE_URL_DIRECT ||= values.DATABASE_URL;
    values.S3_ENDPOINT ||= 'http://localhost:9000';
    values.S3_FORCE_PATH_STYLE ||= 'true';
  } else {
    values.APP_ENV = 'production';
    values.S3_FORCE_PATH_STYLE ||= 'false';
  }

  const suggested = suggestedJobLimit(values);
  values.MAX_JOBS_PER_DAY = String(suggested);
  const outputPath = target === 'deployed' ? '.env.production' : localPath;
  writeFileSync(outputPath, renderEnv(example, values), 'utf8');
  prompts.close();

  const missing = [
    'LLM_PRIMARY_API_KEY',
    'VISION_API_KEY',
    'SEARCH_API_KEY',
    'FACTCHECK_API_KEY',
    'PEXELS_API_KEY',
    'DATABASE_URL',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
  ].filter((key) => !values[key]);

  console.log(`Wrote ${outputPath} without replacing unrelated values.`);
  console.log(`Suggested MAX_JOBS_PER_DAY: ${suggested}`);
  if (missing.length > 0) {
    console.log(`Still required before provider checks: ${missing.join(', ')}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Configuration failed.');
  process.exitCode = 1;
});
